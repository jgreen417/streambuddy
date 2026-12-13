// The card inspector: a small, on-demand popover that makes the badge's hidden context readable — who rated it,
// how many people voted, and where else it is streaming. It lives in a shadow root so the site's CSS can't reach it.
import { sendMessage } from "webext-bridge/content-script"
import { searchOn, streamingServices, type StreamingService } from "@/constants/streamingServices"
import { color, cssDeclarations, friendColors } from "@/design/tokens"
import { installPageFont } from "@/utils/page-feature-styles"
import { RATING_SOURCES, getScoreColor } from "@/utils/rating-sources"
import { getLetterboxdSlug } from "@/utils/ratings"
import { deleteCached, type MovieInfo } from "./cache"
import { saveOverride } from "./overrides"
import { letterboxdUsername, type PersonalStatus } from "./profile"

export type ProviderKind = "flatrate" | "free" | "ads" | "rent" | "buy"
export type ProviderRow = { name: string; kind: ProviderKind }
export type Availability = { rows: ProviderRow[]; link?: string }

const KIND_ORDER: Record<ProviderKind, number> = { flatrate: 0, free: 1, ads: 2, rent: 3, buy: 4 }
const KIND_LABEL: Record<ProviderKind, string> = {
	flatrate: "Included",
	free: "Free",
	ads: "Free with ads",
	rent: "Rent",
	buy: "Buy",
}
// TMDb names, so the service the viewer is already on is not repeated as an "also on" row
// TMDb lists plan and store variants ("Netflix Standard with Ads", "Amazon Video") as their own providers; an
// "… Amazon Channel" or "… Apple TV Channel" is a paid add-on of its own, so it keeps its own row
const SERVICE_PROVIDER: Record<StreamingService, RegExp> = {
	Netflix: /^Netflix\b/i,
	Amazon: /^(Amazon )?Prime Video\b|^Amazon Video$/i,
	HBO: /^(HBO )?Max\b/i,
	Disney: /^Disney(\+| Plus)/i,
	Crunchyroll: /^Crunchyroll\b/i,
	Tubi: /^Tubi\b/i,
}

const providerCache = new Map<string, Promise<Availability | null>>()
// opened once, "Where to watch" stays open on later cards until the page reloads
let whereOpen = false

// TMDb's watch/providers for this title in the viewer's region; null means the request failed, an empty row list
// means the title is not listed there. Prices are not in TMDb, so the rows say Rent/Buy, never a made-up price.
export function parseProviders(json: unknown, region: string): Availability | null {
	const results = (json as { results?: Record<string, Record<string, unknown>> } | null)?.results
	if (!results) return null
	const entry = results[region]
	if (!entry) return { rows: [] }
	const rows = new Map<string, ProviderKind>()
	const add = (list: unknown, kind: ProviderKind) => {
		if (!Array.isArray(list)) return
		for (const item of list) {
			const name = (item as { provider_name?: unknown })?.provider_name
			if (typeof name !== "string" || !name) continue
			const existing = rows.get(name)
			if (!existing || KIND_ORDER[kind] < KIND_ORDER[existing]) rows.set(name, kind)
		}
	}
	add(entry.flatrate, "flatrate")
	add(entry.free, "free")
	add(entry.ads, "ads")
	add(entry.rent, "rent")
	add(entry.buy, "buy")
	return {
		rows: [...rows]
			.map(([name, kind]) => ({ name, kind }))
			.sort((a, b) => KIND_ORDER[a.kind] - KIND_ORDER[b.kind] || a.name.localeCompare(b.name)),
		link: typeof entry.link === "string" ? entry.link : undefined,
	}
}

// the first of the browser's languages that names a country; the panel says which one it used
function region(): string {
	for (const language of navigator.languages ?? [navigator.language]) {
		const country = /-([a-z]{2})$/i.exec(language)?.[1]
		if (country) return country.toUpperCase()
	}
	return "US"
}

function loadProviders(data: MovieInfo): Promise<Availability | null> {
	if (!data.id || (data.media_type !== "movie" && data.media_type !== "tv")) return Promise.resolve(null)
	const key = `${data.media_type}|${data.id}|${region()}`
	let pending = providerCache.get(key)
	if (!pending) {
		pending = sendMessage(
			"fetch",
			{
				url: `https://api.themoviedb.org/3/${data.media_type}/${data.id}/watch/providers`,
				type: "tmdb",
			},
			"background",
		)
			.then((json) => parseProviders(json, region()))
			.catch(() => null)
			.then((result) => {
				// a failed lookup is tried again next time rather than remembered
				if (!result) providerCache.delete(key)
				return result
			})
		providerCache.set(key, pending)
	}
	return pending
}

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, className = "", text = "") => {
	const node = document.createElement(tag)
	if (className) node.className = className
	if (text) node.textContent = text
	return node
}
const count = (value: number) =>
	value >= 1e6 ? `${(value / 1e6).toFixed(1)}M` : value >= 1e3 ? `${Math.round(value / 1e3)}K` : String(value)
function stars(rating: number) {
	const full = Math.floor(rating)
	const half = rating - full >= 0.5
	const span = el("span", "stars")
	span.setAttribute("aria-label", `${rating} out of 5`)
	span.append("★".repeat(full))
	if (half) span.append(el("i", "half", "★"))
	if (5 - full - (half ? 1 : 0) > 0) span.append(el("s", "", "★".repeat(5 - full - (half ? 1 : 0))))
	return span
}
const faceColor = (name: string) =>
	friendColors[[...name].reduce((sum, char) => sum + char.charCodeAt(0), 0) % friendColors.length]
function face(name: string) {
	const span = el("span", "face", name.slice(0, 1).toUpperCase())
	span.style.background = faceColor(name)
	span.title = name
	return span
}
export const providerService = (name: string) =>
	/ Channel$/i.test(name) ? undefined : streamingServices.find((service) => SERVICE_PROVIDER[service].test(name))
function head() {
	const bar = el("div", "head")
	const close = el("button", "close", "×")
	close.setAttribute("aria-label", "Close")
	bar.append(close)
	return bar
}

function updateAvailability(
	root: HTMLElement,
	data: MovieInfo,
	service: StreamingService,
	availability: Availability | null | undefined,
	showWhere: boolean,
) {
	const section = root.querySelector<HTMLElement>(".availability")!
	root.querySelector(".where-toggle")!.setAttribute("aria-expanded", String(showWhere))
	section.replaceChildren()
	if (showWhere) {
		const providers = el("p", "providers")
		if (availability === undefined) providers.append("Checking availability…")
		else if (availability === null) {
			const retry = el("button", "retry", "Try again")
			retry.type = "button"
			providers.append("Couldn’t load services. ", retry)
		} else {
			const shown = new Set<StreamingService>([service])
			// rows come best offer first, so a service's plan variants after its first row add nothing
			const others = availability.rows
				.filter((row) => {
					const provider = providerService(row.name)
					if (!provider) return true
					if (shown.has(provider)) return false
					shown.add(provider)
					return true
				})
				.slice(0, 5)
			if (!others.length) providers.append("No other services listed for this region.")

			others.forEach((row) => {
				const provider = providerService(row.name)
				const url = (provider && searchOn(provider, data.title)) || availability.link
				const name = url
					? Object.assign(el("a", "name", row.name), { href: url, target: "_blank", rel: "noopener noreferrer" })
					: el("span", "name", row.name)
				const offer = el("span", "offer")
				offer.append(name, el("span", "kind", KIND_LABEL[row.kind]))
				providers.append(offer)
			})
		}
		section.append(providers)
		if (availability) {
			const attrib = el("div", "attrib")
			attrib.append("Availability by JustWatch")
			section.append(attrib)
		}
	}
}

export function renderInspector(
	data: MovieInfo,
	personal: PersonalStatus,
	service: StreamingService,
	showFriends: boolean,
	availability: Availability | null | undefined,
	showWhere: boolean,
): HTMLElement {
	const root = el("div", "sb-inspector")
	root.setAttribute("role", "dialog")
	root.setAttribute("aria-label", `${data.title} details`)

	root.append(head())

	root.append(el("h2", "title", data.title))
	const year = data.release_date?.slice(0, 4)
	const type = data.media_type === "tv" ? "Series" : data.media_type === "movie" ? "Film" : ""
	root.append(el("div", "meta", [year, type].filter(Boolean).join(" · ")))

	const rating = data.source === "tmdb" ? data.score : data.rating
	const votes = (data.source === "tmdb" ? data.vote_count : data.rating_count) || 0
	const score = el("div", "score")
	const source = RATING_SOURCES[data.source]
	const summary = (label: string, value: number | undefined, max: number, detail: string, background?: string) => {
		const group = el("div", "summary")
		const number = el("b", "big", value ? value.toFixed(1) : "—")
		if (background) number.style.background = background
		if (value) number.append(el("small", "", ` / ${max}`))
		const copy = el("div", "copy")
		copy.append(el("b", "", label), el("span", "", detail))
		group.append(number, copy)
		return group
	}
	score.append(
		summary(
			source.name,
			rating,
			source.max,
			rating ? `${count(votes)} ${votes === 1 ? "rating" : "ratings"}` : "No rating yet",
			!rating || (votes < 50 && data.source === "tmdb") ? color.badgeUnrated : getScoreColor(data.source, rating),
		),
	)
	if (showFriends && data.friends_rating) {
		const n = data.friends_count ?? data.friends?.length
		score.append(summary("Friends", data.friends_rating, 5, n ? `${n} ${n === 1 ? "rating" : "ratings"}` : "Average"))
	}
	root.append(score)

	if (personal.watched !== undefined || personal.watchlist) {
		const mine = el("div", "personal")
		if (personal.watched !== undefined) {
			mine.append(el("span", "dot"))
			mine.append(personal.watched ? `You rated it ${personal.watched.toFixed(1)}` : "In your diary")
			if (personal.watched) mine.append(stars(personal.watched))
		} else {
			mine.append(el("span", "dot watch"), "On your watchlist")
		}
		root.append(mine)
	}

	if (showFriends && data.friends_rating && data.friends?.length) {
		const label = el("div", "label")
		label.append(el("span", "", "Friends’ ratings"))
		const slug = getLetterboxdSlug(data.rating_url)
		const username = letterboxdUsername()
		if (slug && username) {
			const link = el("a", "see-all", `See all ${data.friends_count ?? data.friends?.length ?? 0} →`)
			link.href = `https://letterboxd.com/${username}/friends/film/${slug}/`
			link.target = "_blank"
			link.rel = "noopener noreferrer"
			label.append(link)
		}
		root.append(label)
		for (const friend of (data.friends ?? []).slice(0, 3)) {
			const row = el("div", "friend")
			row.append(face(friend.name), el("span", "name", friend.name), stars(friend.rating))
			root.append(row)
		}
	}

	root.append(el("div", "rule"))
	const where = el("button", "label where-toggle")
	where.type = "button"

	where.append(el("span", "", `Where to watch in ${region()}`))
	where.insertAdjacentHTML(
		"beforeend",
		`<svg class="chevron" viewBox="0 0 16 16" aria-hidden="true"><path d="M4 6l4 4 4-4" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
	)
	root.append(where)
	const section = el("div", "availability")
	section.setAttribute("aria-live", "polite")
	root.append(section)
	updateAvailability(root, data, service, availability, showWhere)

	const actions = el("div", "actions")
	const onSource = ["https://letterboxd.com/film/", "https://www.imdb.com/title/"].some((page) =>
		data.rating_url?.startsWith(page),
	)
	const filmUrl = onSource
		? data.rating_url
		: data.media_type && data.id
			? `https://www.themoviedb.org/${data.media_type}/${data.id}`
			: ""
	if (filmUrl) {
		const open = el("a", "btn primary", onSource ? `Open on ${RATING_SOURCES[data.source].name}` : "Open on TMDb")
		open.href = filmUrl
		open.target = "_blank"
		open.rel = "noopener noreferrer"
		actions.append(open)
	}
	const fix = el("button", "btn secondary fix", "Not this title?")
	fix.type = "button"
	actions.append(fix)
	root.append(actions)
	return root
}

export type FixResult = {
	id: number
	media_type: "movie" | "tv"
	title: string
	year?: string
}
// TMDb ids are per media type: film 1399 and series 1399 are different titles
export const resultKey = (result: { id?: number; media_type?: string }) => `${result.media_type}/${result.id}`
export type FixState = {
	results: FixResult[]
	selected?: string
	current: string
	searching: boolean
	error: string
}
export type FixActions = {
	search: (query: string) => void
	pick: (key: string) => void
	apply: () => void
	cancel: () => void
}

// The correction view: search TMDb, pick the right title, save it for this card title.
function renderFix(cardTitle: string, actions: FixActions) {
	const root = el("div", "sb-inspector")
	root.setAttribute("role", "dialog")
	root.setAttribute("aria-label", "Fix the title match")
	root.append(head())
	root.append(el("h2", "title", "Which title is this?"))
	root.append(el("p", "note", "Search TMDb and choose the matching film or series."))
	const form = el("form", "search")
	const input = document.createElement("input")
	input.type = "search"
	input.value = cardTitle
	input.placeholder = "Search TMDb"
	input.required = true
	input.setAttribute("aria-label", "Search TMDb")
	const submit = el("button", "btn secondary", "Search")
	submit.type = "submit"
	form.append(input, submit)
	form.addEventListener("submit", (event) => {
		event.preventDefault()
		actions.search(input.value)
	})
	root.append(form)

	const results = el("div", "results")
	results.setAttribute("aria-live", "polite")
	root.append(results)
	root.append(el("p", "foot", `Applies to all “${cardTitle}” cards on this device.`))

	const buttons = el("div", "actions")
	const cancel = el("button", "btn secondary", "Cancel")
	cancel.type = "button"
	cancel.addEventListener("click", actions.cancel)
	const apply = el("button", "btn primary", "Use this title")
	apply.type = "button"
	apply.disabled = true
	apply.addEventListener("click", actions.apply)
	buttons.append(cancel, apply)
	root.append(buttons)
	const update = (state: FixState) => {
		results.replaceChildren()
		if (state.searching) results.append(el("div", "providers-state", "Searching…"))
		else if (state.error) results.append(el("div", "providers-state", state.error))
		else if (!state.results.length)
			results.append(el("div", "providers-state", "No matches. Try a shorter title or another spelling."))
		else
			for (const result of state.results) {
				const key = resultKey(result)
				const selected = state.selected === key
				const row = el("button", `result${selected ? " on" : ""}`)
				row.type = "button"
				row.setAttribute("aria-pressed", String(selected))
				const mini = el("span", "mini", selected ? "✓" : "")
				mini.setAttribute("aria-hidden", "true")
				const copy = el("span", "rt")
				copy.append(el("b", "", result.title))
				copy.append(
					el("span", "", [result.year, result.media_type === "tv" ? "Series" : "Film"].filter(Boolean).join(" · ")),
				)
				const pick = el("span", "pick", key === state.current ? "Current" : selected ? "Selected" : "Choose")
				row.append(mini, copy, pick)
				row.addEventListener("click", () => actions.pick(key))
				results.append(row)
			}

		apply.disabled = !state.selected || state.selected === state.current
	}
	return { root, input, update }
}

const STYLE = `
* { box-sizing: border-box; }
.sb-inspector { position: relative; width: 100%; max-height: min(640px, calc(100vh - 24px)); overflow-y: auto; padding: 16px; border: 1px solid var(--sb-line-glass); border-radius: 22px; background: var(--sb-glass-panel); -webkit-backdrop-filter: var(--sb-blur-panel); backdrop-filter: var(--sb-blur-panel); box-shadow: var(--sb-shadow-panel); color: var(--sb-text); font: 500 13px/1.35 var(--sb-font-page); scrollbar-width: thin; scrollbar-color: var(--sb-scrollbar) transparent; }
.sb-inspector .head { position: absolute; top: 10px; right: 10px; }
.sb-inspector .head + * { padding-right: 32px; }
.sb-inspector .close { all: unset; width: 32px; height: 32px; transition: background-color 120ms, color 120ms; display: flex; align-items: center; justify-content: center; border-radius: 50%; color: var(--sb-text-muted); font-size: 20px; cursor: pointer; }
.sb-inspector .close:hover { background: var(--sb-well-glass); color: var(--sb-text); }
.sb-inspector .title { overflow-wrap: anywhere; margin: 2px 0 2px; font-size: 21px; font-weight: 800; line-height: 1.08; letter-spacing: -.025em; }
.sb-inspector .meta { color: var(--sb-text-muted); font-size: 12px; }
.sb-inspector .score { display: flex; flex-wrap: wrap; gap: 10px; margin-top: 14px; font-variant-numeric: tabular-nums; }
.sb-inspector .summary { display: flex; flex: 1 1 144px; align-items: center; gap: 8px; }
.sb-inspector .big { display: inline-flex; align-items: baseline; gap: 3px; padding: 6px 8px; border-radius: 10px; background: var(--sb-accent-wash); color: var(--sb-accent); font-size: 18px; font-weight: 800; letter-spacing: -.03em; white-space: nowrap; }
.sb-inspector .summary:first-child .big { color: var(--sb-score-ink); }
.sb-inspector .big small { font-size: 11px; font-weight: 600; }
.sb-inspector .copy { display: flex; flex-direction: column; min-width: 0; }
.sb-inspector .copy b { font-size: 13px; font-weight: 700; }
.sb-inspector .copy span { color: var(--sb-text-soft); font-size: 11px; }
.sb-inspector .face { width: 24px; height: 24px; display: inline-flex; align-items: center; justify-content: center; border-radius: 50%; border: 2px solid var(--sb-bg); color: var(--sb-text-on-accent); font-size: 10px; font-weight: 800; }

.sb-inspector .personal { display: flex; align-items: center; gap: 7px; margin-top: 9px; color: var(--sb-text-soft); font-size: 12px; }
.sb-inspector .dot { width: 6px; height: 6px; border-radius: 50%; background: var(--sb-info); flex: none; }
.sb-inspector .dot.watch { background: var(--sb-badge-watchlist); }
.sb-inspector .personal .stars { margin-left: auto; }
.sb-inspector .label { display: flex; align-items: center; margin: 14px 0 7px; color: var(--sb-text); font-size: 12px; font-weight: 600; }
.sb-inspector .where-toggle { width: 100%; margin: 0; min-height: 30px; padding: 0; border: 0; background: none; font-family: inherit; cursor: pointer; }
.sb-inspector .where-toggle:hover { color: var(--sb-focus); }
.sb-inspector .where-toggle .chevron { width: 14px; height: 14px; margin-left: auto; transition: transform .2s; }
.sb-inspector .where-toggle[aria-expanded="true"] { margin-bottom: 7px; }
.sb-inspector .where-toggle[aria-expanded="true"] .chevron { transform: rotate(180deg); }
.sb-inspector .see-all { margin-left: auto; color: var(--sb-text-muted); font-size: 11px; font-weight: 500; letter-spacing: 0; text-transform: none; text-decoration: none; }
.sb-inspector .see-all:hover { color: var(--sb-text); }
.sb-inspector .friend { display: flex; align-items: center; gap: 9px; padding: 4px 0; font-size: 13px; }
.sb-inspector .friend .face { flex: none; width: 26px; height: 26px; border: 0; font-size: 11px; }
.sb-inspector .friend .name { overflow-wrap: anywhere; color: var(--sb-text); }
.sb-inspector .stars { margin-left: auto; color: var(--sb-accent); letter-spacing: .08em; font-size: 12px; white-space: nowrap; }
.sb-inspector .stars s { color: var(--sb-star-empty); text-decoration: none; }
.sb-inspector .half { font-style: normal; color: transparent; background: linear-gradient(90deg, var(--sb-accent) 50%, var(--sb-star-empty) 50%); -webkit-background-clip: text; background-clip: text; }
.sb-inspector .rule { height: 1px; margin: 12px 0; background: var(--sb-line-glass); }
.sb-inspector .providers { margin: 0; color: var(--sb-text-muted); font-size: 12px; line-height: 1.5; }
.sb-inspector .offer { display: flex; gap: 10px; align-items: baseline; padding: 5px 0; }
.sb-inspector .kind { margin-left: auto; color: var(--sb-text-soft); white-space: nowrap; }
.sb-inspector .retry { background: none; border: 0; padding: 5px; color: var(--sb-accent); font: inherit; font-weight: 700; cursor: pointer; }
.sb-inspector .providers .name { overflow-wrap: anywhere; color: var(--sb-text); font-weight: 600; }
.sb-inspector .providers a.name { text-decoration: underline; text-decoration-color: var(--sb-line-active); text-underline-offset: 2px; }
.sb-inspector .providers a.name:hover { text-decoration-color: currentColor; }
.sb-inspector .providers-state { padding: 9px 10px; color: var(--sb-text-muted); font-size: 11px; }
.sb-inspector .attrib { margin: 6px 0 0; color: var(--sb-text-muted); font-size: 10px; }
.sb-inspector .actions { display: flex; gap: 8px; margin-top: 13px; }
.sb-inspector .btn { display: inline-flex; align-items: center; justify-content: center; min-height: 38px; padding: 0 13px; border-radius: 11px; font-size: 12px; font-weight: 700; text-decoration: none; }
.sb-inspector .btn.primary { flex: 1; background: var(--sb-accent); color: var(--sb-text-on-accent); }
.sb-inspector .btn.primary:hover { background: var(--sb-accent); filter: brightness(1.06); }
.sb-inspector .note { margin: 8px 0 10px; color: var(--sb-text-muted); font-size: 12px; line-height: 1.45; }
.sb-inspector .search { display: flex; gap: 6px; }
.sb-inspector .search input { flex: 1; min-width: 0; height: 36px; padding: 0 10px; border: 1px solid var(--sb-line-field); border-radius: 9px; background: var(--sb-field); color: var(--sb-text); font: inherit; }
.sb-inspector .search .btn { min-height: 36px; padding: 0 12px; }
.sb-inspector .results { margin-top: 2px; }
.sb-inspector .result { display: flex; width: 100%; align-items: center; gap: 9px; padding: 8px; margin-top: 6px; border: 1px solid transparent; border-radius: var(--sb-radius-lg); background: transparent; color: var(--sb-text); text-align: left; cursor: pointer; }
.sb-inspector :focus-visible { outline: 2px solid var(--sb-accent); outline-offset: 2px; }
.sb-inspector .result:hover { background: var(--sb-surface); }
.sb-inspector .result.on { border-color: var(--sb-accent); background: var(--sb-accent-wash); }
.sb-inspector .result .mini { display: flex; align-items: center; justify-content: center; width: 18px; height: 18px; border: 1px solid var(--sb-line-field); border-radius: 50%; background: var(--sb-surface-raised); color: var(--sb-text-muted); font-size: 13px; font-weight: 700; flex: none; }
.sb-inspector .result.on .mini { background: var(--sb-accent); color: var(--sb-text-on-accent); }
.sb-inspector .result .rt { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
.sb-inspector .result .rt b { overflow-wrap: anywhere; font-size: 13px; font-weight: 600; }
.sb-inspector .result .rt span { color: var(--sb-text-muted); font-size: 11px; }
.sb-inspector .result .pick { margin-left: auto; color: var(--sb-accent); font-size: 11px; font-weight: 700; }
.sb-inspector .foot { overflow-wrap: anywhere; margin: 10px 0 0; color: var(--sb-text-muted); font-size: 11px; line-height: 1.4; }
.sb-inspector .btn.secondary { border: 1px solid var(--sb-line-hover); background: transparent; color: var(--sb-text); font-weight: 500; }
.sb-inspector .btn:disabled { opacity: .45; cursor: default; }
@media (prefers-reduced-motion: reduce) { .sb-inspector * { animation: none !important; transition: none !important; } }
`

type FixSearchResult = {
	id?: number
	media_type?: string
	title?: string
	name?: string
	original_title?: string
	original_name?: string
	release_date?: string
	first_air_date?: string
	vote_count?: number
}

const near = (element: Element, { clientX: x, clientY: y }: PointerEvent, pad: number) => {
	const box = element.getBoundingClientRect()
	return x >= box.left - pad && x <= box.right + pad && y >= box.top - pad && y <= box.bottom + pad
}

const HOVER_OPEN_MS = 450
const HOVER_CLOSE_MS = 220
// tabbing from one badge to the next shouldn't leave the first one's inspector open
let closeOpenInspector: (() => void) | null = null

// Wire the hover/focus behaviour onto one badge. Every badge gets its own listeners; only one popover is ever open.
export function attachInspector(
	badge: HTMLElement,
	data: MovieInfo,
	personal: PersonalStatus,
	service: StreamingService,
	showFriends: boolean,
	cardTitle: string,
) {
	if (!badge.matches("a[href], button")) badge.tabIndex = 0
	badge.setAttribute("aria-haspopup", "dialog")
	badge.setAttribute("aria-expanded", "false")
	let host: HTMLElement | null = null
	let shadow: ShadowRoot | null = null
	let openTimer: ReturnType<typeof setTimeout> | undefined
	let closeTimer: ReturnType<typeof setTimeout> | undefined
	let availability: Availability | null | undefined
	let loadingProviders = false
	let cleanup: (() => void)[] = []
	let fixView: ReturnType<typeof renderFix> | undefined
	let fixResults: FixResult[] = []
	let fixSelected: string | undefined
	// a newer search, or closing, makes an older search's answer stale
	let searchRun = 0
	let fixSearching = false
	let fixError = ""
	let pointerType = ""
	let refocusing = false

	const position = () => {
		if (!host) return
		const rect = badge.getBoundingClientRect()
		const width = Math.min(360, innerWidth - 16)
		host.style.width = `${width}px`
		const box = host.getBoundingClientRect()
		let left = rect.right - width
		left = Math.max(8, Math.min(left, innerWidth - width - 8))
		let top = rect.bottom + 8
		if (top + box.height > innerHeight - 8 && rect.top - box.height - 8 > 8) top = rect.top - box.height - 8
		// A panel taller than the space below and above still stays on screen; the CSS caps it at the viewport.
		top = Math.max(8, Math.min(top, innerHeight - box.height - 8))
		host.style.left = `${Math.round(left)}px`
		host.style.top = `${Math.round(top)}px`
	}
	const runSearch = async (query: string) => {
		const wanted = query.trim()
		if (!wanted) return
		const run = ++searchRun
		fixResults = []
		fixSelected = undefined
		fixSearching = true
		fixError = ""
		paint()
		let results: FixResult[] = []
		let error = ""
		try {
			const response = (await sendMessage(
				"fetch",
				{
					url: `https://api.themoviedb.org/3/search/multi?query=${encodeURIComponent(wanted)}&include_adult=false&language=${document.documentElement.lang || navigator.language || "en-US"}&page=1`,
					type: "tmdb",
				},
				"background",
			)) as { results?: FixSearchResult[]; error?: string } | null
			if (!response || response.error) throw new Error(response?.error ?? "unavailable")
			results = (response.results ?? [])
				.flatMap((item): FixResult[] => {
					const type = item.media_type
					const title = item.title || item.name || item.original_title || item.original_name
					if ((type !== "movie" && type !== "tv") || !title || typeof item.id !== "number") return []
					// a title nobody has rated would leave the card with no badge, and so no way back to this view
					if (!item.vote_count) return []
					const year = (item.release_date || item.first_air_date || "").slice(0, 4) || undefined
					return [{ id: item.id, media_type: type, title, year }]
				})
				.slice(0, 5)
		} catch {
			error = "TMDb could not be searched. Try again."
		}
		if (run !== searchRun) return
		fixResults = results
		fixError = error
		fixSearching = false
		if (host && fixView) paint()
	}
	const applyFix = async () => {
		const picked = fixResults.find((result) => resultKey(result) === fixSelected)
		if (!picked) return
		try {
			await saveOverride(cardTitle, {
				id: picked.id,
				media_type: picked.media_type,
				title: picked.title,
				year: picked.year,
			})
			deleteCached(cardTitle)
			close()
		} catch {
			fixError = "The fix could not be saved."
			paint()
		}
	}
	// asked for only once "Where to watch" is open
	const refreshProviders = () => {
		const content = shadow?.querySelector<HTMLElement>(".sb-inspector")
		if (!content || fixView) return
		updateAvailability(content, data, service, availability, whereOpen)
		requestAnimationFrame(position)
	}
	const loadAvailability = () => {
		if (loadingProviders || availability) return
		loadingProviders = true
		availability = undefined
		void loadProviders(data).then((next) => {
			loadingProviders = false
			availability = next
			if (whereOpen) refreshProviders()
		})
	}
	const paint = () => {
		if (!shadow) return
		if (fixView) {
			fixView.update({
				results: fixResults,
				selected: fixSelected,
				current: resultKey(data),
				searching: fixSearching,
				error: fixError,
			})
			requestAnimationFrame(position)
			return
		}

		shadow.querySelector(".sb-inspector")?.remove()
		const content = renderInspector(data, personal, service, showFriends, availability, whereOpen)
		content.querySelector(".close")?.addEventListener("click", dismiss)
		const toggle = content.querySelector<HTMLButtonElement>(".where-toggle")!
		content.querySelector(".availability")!.addEventListener("click", (event) => {
			if (!(event.target instanceof Element && event.target.matches(".retry"))) return
			toggle.focus({ preventScroll: true })
			loadAvailability()
			refreshProviders()
		})
		toggle.addEventListener("click", (event) => {
			whereOpen = !whereOpen
			if (whereOpen) loadAvailability()
			refreshProviders()
			// focus left by a mouse click would keep the card from closing when the pointer leaves
			if (event.detail) toggle.blur()
		})
		content.querySelector(".fix")?.addEventListener("click", () => {
			fixView = renderFix(cardTitle, {
				search: (query) => void runSearch(query),
				pick: (key) => {
					fixSelected = key
					paint()
					shadow?.querySelector<HTMLButtonElement>(".result.on")?.focus({ preventScroll: true })
				},
				apply: () => void applyFix(),
				cancel: () => {
					searchRun++
					fixView = undefined
					paint()
					shadow?.querySelector<HTMLButtonElement>(".fix")?.focus({ preventScroll: true })
				},
			})
			fixView.root.querySelector(".close")?.addEventListener("click", dismiss)
			content.replaceWith(fixView.root)
			void runSearch(cardTitle)
			fixView.input.focus({ preventScroll: true })
			fixView.input.select()
		})
		shadow.append(content)

		requestAnimationFrame(position)
	}
	const close = () => {
		clearTimeout(openTimer)
		clearTimeout(closeTimer)
		closeTimer = undefined
		cleanup.forEach((fn) => fn())
		cleanup = []
		badge.setAttribute("aria-expanded", "false")
		host?.remove()
		host = null
		shadow = null
		fixView = undefined
		fixResults = []
		fixSelected = undefined
		fixSearching = false
		fixError = ""
		searchRun++
		if (closeOpenInspector === close) closeOpenInspector = null
		const title = badge.dataset.inspectorTitle
		if (title) {
			badge.setAttribute("title", title)
			delete badge.dataset.inspectorTitle
		}
	}
	const restoreFocus = () => {
		refocusing = true
		badge.focus({ preventScroll: true })
		refocusing = false
	}
	const dismiss = (event: Event) => {
		event.stopPropagation()
		close()
		restoreFocus()
	}
	const open = () => {
		if (host || !badge.isConnected) return
		clearTimeout(openTimer)
		closeOpenInspector?.()
		closeOpenInspector = close
		installPageFont()
		host = document.createElement("div")
		host.setAttribute("data-sb-inspector", "")
		Object.assign(host.style, {
			position: "fixed",
			width: "360px",
			zIndex: "2147483400",
			pointerEvents: "auto",
		})
		shadow = host.attachShadow({ mode: "open" })
		const style = document.createElement("style")
		style.textContent = `:host { all: initial; ${cssDeclarations()} } ${STYLE}`
		shadow.append(style)
		// The dialog lives at the end of body. Resume the native tab order at its badge.
		host.addEventListener("keydown", (event) => {
			if (event.key !== "Tab" || !shadow) return
			const controls = shadow.querySelectorAll("button:enabled, input:enabled, a[href]")
			if (event.shiftKey && shadow.activeElement === controls[0]) {
				event.preventDefault()
				restoreFocus()
			} else if (!event.shiftKey && shadow.activeElement === controls[controls.length - 1]) {
				close()
				restoreFocus()
			}
		})
		const leave = (event: FocusEvent) => {
			if (event.target !== badge && event.target !== host) return close()
			// Focus can enter during the grace period after the pointer moved away.
			clearTimeout(closeTimer)
			closeTimer = undefined
		}
		document.addEventListener("focusin", leave, true)
		paint()
		document.body.append(host)
		badge.setAttribute("aria-expanded", "true")
		const title = badge.getAttribute("title")
		if (title) {
			badge.dataset.inspectorTitle = title
			badge.removeAttribute("title")
		}
		requestAnimationFrame(position)

		// Closes by distance, not pointerleave: Netflix and Prime grow a hover card over the one under the pointer, which
		// would count as leaving the badge while the pointer hasn't moved.
		const away = (event: PointerEvent) => {
			if (!host) return
			// typing a search in the fix view keeps it open wherever the pointer drifts
			if (near(badge, event, 24) || near(host, event, 8) || host.matches(":focus-within")) {
				clearTimeout(closeTimer)
				closeTimer = undefined
			} else closeTimer ??= setTimeout(close, HOVER_CLOSE_MS)
		}
		const outside = (event: PointerEvent) => {
			if (!host) return
			const path = event.composedPath()
			if (path.includes(host) || path.includes(badge)) return
			close()
		}
		const escape = (event: KeyboardEvent) => {
			if (event.key !== "Escape") return
			if (shadow?.activeElement) dismiss(event)
			else close()
		}
		const onScroll = (event: Event) => {
			if (event.composedPath().some((node) => node === host)) return
			close()
		}
		const onResize = () => position()
		const observer = new MutationObserver(() => {
			if (!badge.isConnected) close()
		})
		document.addEventListener("pointermove", away, true)
		document.addEventListener("pointerdown", outside, true)
		document.addEventListener("keydown", escape)
		globalThis.addEventListener("scroll", onScroll, true)
		globalThis.addEventListener("resize", onResize)
		observer.observe(document.body, { childList: true, subtree: true })
		cleanup = [
			() => document.removeEventListener("focusin", leave, true),
			() => document.removeEventListener("pointermove", away, true),
			() => document.removeEventListener("pointerdown", outside, true),
			() => document.removeEventListener("keydown", escape),
			() => globalThis.removeEventListener("scroll", onScroll, true),
			() => globalThis.removeEventListener("resize", onResize),
			() => observer.disconnect(),
		]

		if (whereOpen) {
			loadAvailability()
			refreshProviders()
		}
	}

	badge.addEventListener("pointerenter", (event) => {
		if (event.pointerType === "touch") return
		clearTimeout(openTimer)
		openTimer = setTimeout(() => {
			// Hovering another score must not erase an active correction.
			if (document.activeElement?.hasAttribute("data-sb-inspector")) return
			open()
		}, HOVER_OPEN_MS)
	})
	badge.addEventListener("pointerleave", () => clearTimeout(openTimer))
	badge.addEventListener("focus", () => {
		if (!refocusing) open()
	})
	// the inspector sits at the end of the page, so Tab from the badge goes into it rather than past it
	badge.addEventListener("keydown", (event) => {
		const first = shadow?.querySelector<HTMLElement>("button, a[href]")
		if (event.key !== "Tab" || event.shiftKey || !first) return
		event.preventDefault()
		first.focus()
	})
	badge.addEventListener("pointerdown", (event) => (pointerType = event.pointerType))
	badge.addEventListener("click", (event) => {
		// On touch there is no hover: the first tap opens the inspector instead of a new Letterboxd tab.
		if (pointerType !== "touch") return
		event.preventDefault()
		open()
	})
}
