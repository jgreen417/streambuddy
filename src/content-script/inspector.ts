// The card inspector: a small, on-demand popover that makes the badge's hidden context readable — who rated it,
// how many people voted, and where else it is streaming. It lives in a shadow root so the site's CSS can't reach it.
import { sendMessage } from "webext-bridge/content-script"
import { searchOn, streamingServices, type StreamingService } from "@/constants/streamingServices"
import { color, cssDeclarations, ease, friendColors, motion } from "@/design/tokens"
import { installPageFont } from "@/utils/page-feature-styles"
import { RATING_SOURCES, formatScore, getScoreColor, hasScore } from "@/utils/rating-sources"
import { getAllScores, type AllScores } from "@/utils/lookup"
import type { ExternalRating, RatingSource } from "@/utils/ratings"
import { getLetterboxdSlug } from "@/utils/ratings"
import { deleteCached, type MovieInfo } from "./cache"
import { factsKey, loadFilmFacts, settledFacts, type FilmFacts } from "./film-page"
import { saveOverride } from "./overrides"
import { ratingSources } from "./settings"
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
const SERVICE_PROVIDER: Record<Exclude<StreamingService, "Beta">, RegExp> = {
	Netflix: /^Netflix\b/i,
	Amazon: /^(Amazon )?Prime Video\b|^Amazon Video$/i,
	HBO: /^(HBO )?Max\b/i,
	Disney: /^Disney(\+| Plus)/i,
	Crunchyroll: /^Crunchyroll\b/i,
	Tubi: /^Tubi\b/i,
}

// friends listed under the Friends row; "See all" links to the rest on Letterboxd
const FRIENDS_SHOWN = 3
const FRIENDS_ID = "sb-inspector-friends"

const providerCache = new Map<string, Promise<Availability | null>>()
const scoreCache = new Map<string, Promise<AllScores>>()
// scores already in, so a card opening again has its whole row from the first frame
const settledScores = new Map<string, AllScores>()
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

// every other site's score for this title, asked for the first time its card opens under the current settings
const scoresKey = (data: MovieInfo) => `${data.media_type}|${data.id}|${data.source}|${ratingSources()}`
function loadScores(data: MovieInfo): Promise<AllScores> {
	const key = scoresKey(data)
	let pending = scoreCache.get(key)
	if (!pending) {
		pending = getAllScores(
			{
				tmdbId: data.id,
				mediaType: data.media_type,
				title: data.title,
				name: data.title,
				year: Number(data.release_date?.slice(0, 4)) || null,
				ids: data.ids,
			},
			data.source,
		)
			.catch(() => ({ scores: {}, transient: true }))
			.then(({ scores, transient }) => {
				// a site failed for a moment: show what came back, and ask again next time the card opens
				if (transient) scoreCache.delete(key)
				else settledScores.set(key, scores)
				return scores
			})
		scoreCache.set(key, pending)
	}
	return pending
}

// the row of scores, in this order, after the poster's own
const SCORE_ORDER: ExternalRating["source"][] = ["letterboxd", "imdb", "rottentomatoes", "metacritic"]
const SCORE_CAPTION: Record<RatingSource, string> = {
	letterboxd: "Letterboxd",
	imdb: "IMDb",
	rottentomatoes: "Tomatometer",
	metacritic: "Metacritic",
	tmdb: "TMDb",
}
const SCORE_UNIT: Record<RatingSource, string> = {
	letterboxd: "/5",
	imdb: "/10",
	rottentomatoes: "%",
	metacritic: "",
	tmdb: "/10",
}

// Every site's score in one row: the poster's in its colour, the rest in plain ink so the row stays calm. Until the
// other sites answer, two shimmering cells hold their places; when they do, their scores rise in from the left.
const PENDING_CELLS = 2
function scoreStrip(data: MovieInfo, scores?: AllScores, arriving = false) {
	const rating = data.source === "tmdb" ? data.score : data.rating
	const votes = (data.source === "tmdb" ? data.vote_count : data.rating_count) || 0
	const strip = el("div", "scores")
	const cell = (source: RatingSource, value: number | undefined, votes: number, lead: boolean) => {
		const item = el("div", "cell")
		const known = hasScore(source, value)
		const number = el("div", "value", known ? formatScore(source, value).replace("%", "") : "—")
		if (known && SCORE_UNIT[source]) number.append(el("small", "", SCORE_UNIT[source]))
		if (lead && known)
			number.style.color = votes < 50 && source === "tmdb" ? color.badgeUnrated : getScoreColor(source, value)
		item.append(number, el("div", "caption", SCORE_CAPTION[source]))
		const noun = source === "letterboxd" || source === "imdb" || source === "tmdb" ? "ratings" : "reviews"
		item.title = known
			? `${RATING_SOURCES[source].scoreLabel} ${formatScore(source, value)}${votes ? ` · ${count(votes)} ${noun}` : ""}`
			: `No ${RATING_SOURCES[source].name} score yet`
		return item
	}
	strip.append(cell(data.source, rating, votes, true))
	for (const source of SCORE_ORDER) {
		const other = scores?.[source]
		if (source !== data.source && other) strip.append(cell(source, other.rating, other.rating_count, false))
	}
	if (!scores) {
		for (let index = 0; index < PENDING_CELLS; index++) {
			const item = el("div", "cell waiting")
			item.append(el("div", "value"), el("div", "caption"))
			item.setAttribute("aria-hidden", "true")
			strip.append(item)
		}
	}
	if (arriving)
		Array.from(strip.children as HTMLCollectionOf<HTMLElement>)
			.slice(1)
			.forEach((item, index) => {
				item.classList.add("arrive")
				item.style.animationDelay = `${index * Number.parseInt(motion.stagger)}ms`
			})
	strip.style.setProperty("--cells", String(strip.children.length))
	return strip
}

// TMDb's genre ids, films' and shows' together; search results carry the ids, so the names need no request
const GENRES: Record<number, string> = {
	12: "Adventure",
	14: "Fantasy",
	16: "Animation",
	18: "Drama",
	27: "Horror",
	28: "Action",
	35: "Comedy",
	36: "History",
	37: "Western",
	53: "Thriller",
	80: "Crime",
	99: "Documentary",
	878: "Science Fiction",
	9648: "Mystery",
	10402: "Music",
	10749: "Romance",
	10751: "Family",
	10752: "War",
	10759: "Action & Adventure",
	10762: "Kids",
	10763: "News",
	10764: "Reality",
	10765: "Sci-Fi & Fantasy",
	10766: "Soap",
	10767: "Talk",
	10768: "War & Politics",
	10770: "TV Movie",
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
const CHEVRON = `<svg class="chevron" viewBox="0 0 16 16" aria-hidden="true"><path d="M4 6l4 4 4-4" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>`
function head(...extra: HTMLElement[]) {
	const bar = el("div", "head")
	const close = el("button", "close", "×")
	close.setAttribute("aria-label", "Close")
	bar.append(...extra, close)
	return bar
}
// The friends list's open state lives on its toggle's aria-expanded; the list's hidden attribute follows it.
export function setFriendsOpen(root: ParentNode, open: boolean) {
	const toggle = root.querySelector<HTMLButtonElement>(".friends .toggle")
	const people = root.querySelector<HTMLElement>(".people")
	if (!toggle || !people) return
	toggle.setAttribute("aria-expanded", String(open))
	people.hidden = !open
}
const friendsOpen = (root: ParentNode) =>
	root.querySelector(".friends .toggle")?.getAttribute("aria-expanded") === "true"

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
	scores?: AllScores,
	facts?: FilmFacts | null,
	// the card's own picture, blurred behind the still until it loads; null draws no still at all
	art: string | null = null,
): HTMLElement {
	const root = el("div", "sb-inspector")
	root.setAttribute("role", "dialog")
	root.setAttribute("aria-label", `${data.title} details`)
	root.tabIndex = -1

	const fix = el("button", "fix", "•••")
	fix.type = "button"
	fix.setAttribute("aria-label", "Not this title?")
	root.append(head(fix))

	const titleLines = [el("h2", "title", data.title), el("div", "meta", metaLine(data))]
	if (art === null) root.append(...titleLines)
	else {
		root.classList.add("has-still")
		const still = el("div", "still")
		const blurred = el("div", "art")
		if (art) blurred.style.backgroundImage = `url(${JSON.stringify(art)})`
		const pictures = el("div", "pictures")
		pictures.append(blurred)
		const over = el("div", "over")
		over.append(...titleLines)
		still.append(pictures, over)
		root.append(still)
	}

	const score = el("div", "score")
	// one chip per score, so the chips share a right edge
	const chip = (value: number | undefined, max: number, background?: string) => {
		const number = el("b", "big", value ? value.toFixed(1) : "—")
		if (background) number.style.background = background
		if (value) number.append(el("small", "", `/${max}`))
		return number
	}
	const summary = (label: HTMLElement, detail: string, number: HTMLElement) => {
		const group = el("div", "summary")
		group.append(label, el("span", "count", detail), number)
		return group
	}
	root.append(scoreStrip(data, scores))
	root.append(score)

	if (showFriends && data.friends_rating) {
		const total = data.friends_count ?? data.friends?.length ?? 0
		const shown = (data.friends ?? []).slice(0, FRIENDS_SHOWN)
		let label: HTMLElement = el("b", "", "Friends")
		if (shown.length) {
			const toggle = el("button", "toggle", "Friends")
			toggle.type = "button"
			toggle.setAttribute("aria-controls", FRIENDS_ID)
			toggle.insertAdjacentHTML("beforeend", CHEVRON)
			toggle.addEventListener("click", (event) => {
				setFriendsOpen(root, !friendsOpen(root))
				// a mouse click mustn't leave focus inside, or the panel stays open after the pointer leaves
				if (event.detail) toggle.blur()
			})
			label = toggle
		}
		const row = summary(
			label,
			total ? `${total} ${total === 1 ? "rating" : "ratings"}` : "Average",
			chip(data.friends_rating, 5),
		)
		row.classList.add("friends")
		score.append(row)

		if (shown.length) {
			const people = el("div", "people")
			people.id = FRIENDS_ID
			for (const friend of shown) {
				const line = el("div", "friend")
				line.append(face(friend.name), el("span", "name", friend.name), stars(friend.rating))
				people.append(line)
			}
			const slug = getLetterboxdSlug(data.rating_url)
			const username = letterboxdUsername()
			if (slug && username) {
				const more = el("div", "friend more")
				const rest = total - shown.length
				const circle = el("span", "face", rest > 0 ? `+${rest}` : "")
				circle.setAttribute("aria-hidden", "true")
				const link = el("a", "see-all", `See all ${total} ${total === 1 ? "friend" : "friends"} →`)
				link.href = `https://letterboxd.com/${username}/friends/film/${slug}/`
				link.target = "_blank"
				link.rel = "noopener noreferrer"
				more.append(circle, link)
				people.append(more)
			}
			root.append(people)
			setFriendsOpen(root, false)
		}
	}

	if (personal.watched !== undefined || personal.watchlist) {
		const mine = el("div", "personal")
		mine.append(el("b", "", "You"))
		if (personal.watched) mine.append(stars(personal.watched), chip(personal.watched, 5))
		else mine.append(el("span", "status", personal.watched === 0 ? "In your diary" : "On your watchlist"))
		root.append(mine)
	}

	root.append(el("div", "rule"))
	const where = el("button", "where-toggle")
	where.type = "button"
	where.append(el("span", "", `Where to watch in ${region()}`))
	where.insertAdjacentHTML("beforeend", CHEVRON)
	root.append(where)
	const section = el("div", "availability")
	section.setAttribute("aria-live", "polite")
	root.append(section)
	updateAvailability(root, data, service, availability, showWhere)

	const actions = el("div", "actions")
	const onSource = [
		"https://letterboxd.com/film/",
		"https://www.imdb.com/title/",
		"https://www.rottentomatoes.com/",
		"https://www.metacritic.com/",
	].some((page) => data.rating_url?.startsWith(page))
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
		root.append(actions)
	}
	if (facts) applyFacts(root, data, facts, false)
	return root
}

function metaLine(data: MovieInfo, facts?: FilmFacts) {
	const genres = (data.genres ?? []).map((id) => GENRES[id]).filter(Boolean)
	// with a length to show as well, two genres keep the line to one row
	const shown = facts?.length ? genres.slice(0, 2) : genres
	return [data.release_date?.slice(0, 4), shown.join(", "), facts?.length].filter(Boolean).join(" · ")
}

const SVG = "http://www.w3.org/2000/svg"
// each season's rating as a line, its best season marked
function sparkline(arc: number[]) {
	const width = 280
	const height = 46
	const low = Math.min(...arc) - 0.4
	const high = Math.max(...arc) + 0.2
	const points = arc.map((score, index) => [
		8 + (index * (width - 16)) / (arc.length - 1),
		height - 6 - ((score - low) / (high - low)) * (height - 12),
	])
	const svg = document.createElementNS(SVG, "svg")
	svg.setAttribute("viewBox", `0 0 ${width} ${height}`)
	svg.setAttribute("preserveAspectRatio", "none")
	svg.setAttribute("aria-hidden", "true")
	const line = document.createElementNS(SVG, "path")
	line.setAttribute("d", points.map(([x, y], index) => `${index ? "L" : "M"}${x.toFixed(1)} ${y.toFixed(1)}`).join(" "))
	svg.append(line)
	const best = arc.indexOf(Math.max(...arc))
	points.forEach(([x, y], index) => {
		const dot = document.createElementNS(SVG, "circle")
		dot.setAttribute("cx", String(x))
		dot.setAttribute("cy", String(y))
		dot.setAttribute("r", index === best ? "4" : "3")
		if (index === best) dot.classList.add("best")
		svg.append(dot)
	})
	return svg
}

// Fills in what TMDb's details add to the card: the still, the length, who made it, and a show's seasons. Called when
// the card is drawn with them, and again when they arrive after it opened, when the new lines fade in.
function applyFacts(root: HTMLElement, data: MovieInfo, facts: FilmFacts, arriving: boolean) {
	const entering = (node: HTMLElement) => {
		if (arriving) node.classList.add("arrive")
		return node
	}
	root.querySelector(".meta")!.textContent = metaLine(data, facts)
	const still = root.querySelector(".still")
	if (still && facts.still && !still.querySelector(".shot")) {
		const shot = el("img", "shot")
		shot.alt = ""
		shot.decoding = "async"
		shot.referrerPolicy = "no-referrer"
		// the page may not allow pictures from TMDb; the card's own picture stays then
		shot.addEventListener("error", () => shot.remove())
		shot.addEventListener("load", () => shot.classList.add("in"))
		shot.src = facts.still
		if (shot.complete && shot.naturalWidth) shot.classList.add("in", "now")
		still.querySelector(".pictures")!.append(shot)
	}
	if ((facts.makers || facts.cast) && !root.querySelector(".makers")) {
		const makers = entering(el("div", "makers"))
		if (facts.makers) makers.append(el("b", "", facts.makers))
		if (facts.makers && facts.cast) makers.append(" · ")
		if (facts.cast) makers.append(facts.cast)
		root.querySelector(".still, .meta")!.after(makers)
	}
	if ((facts.arc || facts.progress) && !root.querySelector(".season-arc, .left")) {
		const rule = root.querySelector(".rule")!
		if (facts.arc) {
			const arc = entering(el("div", "season-arc"))
			const top = el("div", "top")
			top.append(el("span", "verdict", facts.verdict), el("span", "cap", "TMDb by season"))
			const ticks = el("div", "ticks")
			// a long run keeps only its first and last season's labels
			const labelled = facts.arc.length <= 6
			facts.arc.forEach((score, index) => {
				const ends = index === 0 || index === facts.arc!.length - 1
				ticks.append(el("span", "", labelled ? `S${index + 1} · ${score.toFixed(1)}` : ends ? `S${index + 1}` : ""))
			})
			arc.append(top, sparkline(facts.arc), ticks)
			rule.before(arc)
		}
		if (facts.progress) {
			const left = entering(el("div", "left"))
			left.append(el("b", "", facts.progress.at), ` · ${facts.progress.rest}`)
			rule.before(left)
		}
	}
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
/* grows out of its score, its contents rising in just behind the glass; moving to the next poster swaps it in place */
:host([data-sb-grow]) { animation: sb-grow var(--sb-motion-morph) var(--sb-ease-morph); }
:host([data-sb-grow]) .sb-inspector > :not(.arrive, .late) { animation: sb-rise var(--sb-motion-enter) var(--sb-ease-enter) 90ms backwards; }
:host([data-sb-swap]) { animation: sb-swap var(--sb-motion-enter) var(--sb-ease-enter); }
@keyframes sb-grow { from { clip-path: var(--sb-grow-from); } to { clip-path: inset(0 round 22px); } }
@keyframes sb-swap { from { opacity: 0; translate: 0 4px; } }
@keyframes sb-rise { from { opacity: 0; translate: 0 6px; } }
@keyframes sb-shimmer { to { background-position: -200% 0; } }
@media (prefers-reduced-motion: reduce) { :host([data-sb-grow]), :host([data-sb-swap]) { animation: none; } }
.sb-inspector { position: relative; width: 100%; max-height: min(640px, calc(100vh - 24px)); overflow-y: auto; padding: 16px; border: 1px solid var(--sb-line-glass); border-radius: 22px; background: var(--sb-glass-panel); -webkit-backdrop-filter: var(--sb-blur-panel); backdrop-filter: var(--sb-blur-panel); box-shadow: var(--sb-shadow-glass-edge); color: var(--sb-text); font: 500 13px/1.35 var(--sb-font-page); scrollbar-width: thin; scrollbar-color: var(--sb-scrollbar) transparent;
	--sb-text-muted: var(--sb-glass-text-muted); --sb-text-soft: var(--sb-glass-text-soft); --sb-line-glass: var(--sb-line-glass-soft); }
.sb-inspector:focus { outline: none; }
.sb-inspector :is(.title, .meta, .count, .friend, .personal, .where-toggle) { text-shadow: var(--sb-shadow-glass-text); }
.sb-inspector .head { position: absolute; top: 14px; right: 4px; display: flex; align-items: center; }
.sb-inspector:not(.has-still) .head + * { padding-right: 50px; }
.sb-inspector .head button { display: grid; place-items: center; width: 30px; height: 30px; padding: 0; border: 0; border-radius: 50%; background: none; color: var(--sb-text-muted); font: inherit; font-size: 17px; line-height: 1; cursor: pointer; transition: background-color 120ms, color 120ms; }
.sb-inspector .head button:hover { background: var(--sb-surface-raised); color: var(--sb-text); }
.sb-inspector .head .fix { color: var(--sb-text); font-family: Arial, sans-serif; font-size: 13px; letter-spacing: -.5px; }
.sb-inspector .title { overflow-wrap: anywhere; margin: 2px 0 2px; font-size: 21px; font-weight: 800; line-height: 1.08; letter-spacing: -.025em; }
.sb-inspector .meta { color: var(--sb-text-muted); font-size: 12px; }
.sb-inspector .arrive { animation: sb-rise var(--sb-motion-enter) var(--sb-ease-enter) backwards; }
/* the still across the top: the card's own picture blurred until TMDb's still fades in over it, never waited for */
.sb-inspector .still { position: relative; height: 150px; margin: -16px -16px 0; overflow: hidden; border-radius: 21px 21px 0 0; }
.sb-inspector .still .pictures { position: absolute; inset: 0; overflow: hidden; -webkit-mask-image: linear-gradient(to bottom, black 35%, transparent); mask-image: linear-gradient(to bottom, black 35%, transparent); }
.sb-inspector .still :is(.art, .shot) { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; object-position: center 30%; }
.sb-inspector .still .art { background: var(--sb-surface-sunken) center / cover; filter: blur(22px) saturate(1.3); transform: scale(1.3); }
.sb-inspector .still .shot { opacity: 0; transition: opacity var(--sb-motion-enter) var(--sb-ease-enter); }
.sb-inspector .still .shot.in { opacity: 1; }
.sb-inspector .still .shot.now { transition: none; }
.sb-inspector .still .over { position: absolute; left: 16px; right: 16px; bottom: 10px; }
.sb-inspector .still .meta { margin-top: 3px; color: var(--sb-text-soft); }
.sb-inspector.has-still .head { top: 10px; right: 10px; z-index: 1; }
.sb-inspector.has-still .head button { background: var(--sb-glass-dark); color: var(--sb-text); }
.sb-inspector .makers { margin-top: 10px; color: var(--sb-text-soft); font-size: 12.5px; line-height: 1.4; text-shadow: var(--sb-shadow-glass-text); }
.sb-inspector .makers b { color: var(--sb-text); font-weight: 600; }
.sb-inspector .season-arc { margin: 2px 0 10px; padding: 10px 12px 8px; border-radius: 14px; background: var(--sb-surface-sunken); box-shadow: var(--sb-shadow-inset-line); }
.sb-inspector .season-arc .top { display: flex; justify-content: space-between; align-items: baseline; gap: 8px; }
.sb-inspector .season-arc .verdict { font-weight: 700; }
.sb-inspector .season-arc :is(.cap, .ticks) { color: var(--sb-text-muted); font-size: 10.5px; }
.sb-inspector .season-arc svg { display: block; width: 100%; height: 46px; margin-top: 6px; overflow: visible; }
.sb-inspector .season-arc path { fill: none; stroke: var(--sb-text); stroke-width: 2; stroke-linecap: round; stroke-linejoin: round; vector-effect: non-scaling-stroke; opacity: .85; }
.sb-inspector .season-arc circle { fill: var(--sb-text); }
.sb-inspector .season-arc circle.best { fill: var(--sb-up); }
.sb-inspector .season-arc .ticks { display: flex; justify-content: space-between; margin-top: 2px; font-variant-numeric: tabular-nums; }
.sb-inspector .left { margin: 0 0 10px; color: var(--sb-text-soft); font-size: 12px; }
.sb-inspector .left b { color: var(--sb-text); font-weight: 700; }
.sb-inspector .score { display: grid; margin-top: 9px; font-variant-numeric: tabular-nums; }
.sb-inspector .scores { display: grid; grid-template-columns: repeat(var(--cells, 1), minmax(0, 1fr)); margin: 16px 0 10px; }
.sb-inspector .scores .cell { text-align: center; min-width: 0; }
.sb-inspector .scores .value { font-size: 19px; font-weight: 800; line-height: 1.1; color: var(--sb-text); font-variant-numeric: tabular-nums; }
.sb-inspector .scores .value small { font-size: 0.55em; font-weight: 700; opacity: 0.55; margin-left: 1px; }
.sb-inspector .scores .caption { font-size: 10.5px; color: var(--sb-text-muted); margin-top: 4px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.sb-inspector .scores .waiting :is(.value, .caption) { height: 17px; width: 56%; margin: 2px auto 0; border-radius: 6px; background: linear-gradient(90deg, var(--sb-score-wash) 25%, var(--sb-surface-raised) 50%, var(--sb-score-wash) 75%) 0 0 / 200% 100%; animation: sb-shimmer 1.4s linear infinite; }
.sb-inspector .scores .waiting .caption { height: 9px; width: 70%; margin-top: 6px; border-radius: 4px; }
.sb-inspector .summary, .sb-inspector .personal { display: grid; grid-template-columns: minmax(0, 1fr) auto 56px; gap: 9px; align-items: center; min-height: 37px; font-size: 13px; }
.sb-inspector .summary > b:first-child, .sb-inspector .personal > b:first-child { font-weight: 700; }
.sb-inspector .count { color: var(--sb-text-count); font-size: 12px; font-weight: 400; }
.sb-inspector .big { grid-column: 3; display: inline-flex; align-items: baseline; justify-content: center; padding: 4px 0; border-radius: 8px; background: var(--sb-accent-wash); color: var(--sb-accent); font-size: 16px; font-weight: 800; letter-spacing: -.03em; white-space: nowrap; }
.sb-inspector .big small { display: inline-block; width: 12px; font-size: 10px; font-weight: 600; }
.sb-inspector .friends .big { background: var(--sb-score-wash); color: var(--sb-text); }
.sb-inspector .personal .big { background: color-mix(in srgb, var(--sb-info) 12%, transparent); color: var(--sb-info); }
.sb-inspector .personal .big small { font-weight: 500; opacity: .8; }
/* the whole Friends row toggles the list, with one focus ring around the row */
.sb-inspector .friends { position: relative; margin: 3px -6px; padding-inline: 6px; border-radius: 10px; }
.sb-inspector .friends:has(.toggle:hover) { background: var(--sb-hover); }
.sb-inspector .friends:has(.toggle:focus-visible) { outline: 2px solid var(--sb-focus); outline-offset: -1px; }
.sb-inspector .toggle { display: inline-flex; align-items: center; gap: 6px; padding: 0; border: 0; background: none; color: inherit; font: inherit; font-weight: 700; cursor: pointer; }
.sb-inspector .toggle::after { content: ""; position: absolute; inset: 0; border-radius: 10px; }
.sb-inspector .toggle:hover { color: var(--sb-focus); }
.sb-inspector .toggle:focus-visible { outline: none; }
.sb-inspector .toggle .chevron { width: 13px; height: 13px; }
.sb-inspector .toggle[aria-expanded="true"] .chevron { transform: rotate(180deg); }
.sb-inspector .people { display: flex; flex-direction: column; margin: 2px 0 4px; }
.sb-inspector .people[hidden] { display: none; }
.sb-inspector .face { display: inline-flex; align-items: center; justify-content: center; flex: none; width: 26px; height: 26px; border-radius: 50%; color: var(--sb-text-on-accent); font-size: 11px; font-weight: 800; }
.sb-inspector .friend { display: flex; align-items: center; gap: 9px; padding: 2px 0; font-size: 13px; }
.sb-inspector .friend .name { overflow-wrap: anywhere; color: var(--sb-text); }
.sb-inspector .more .face { background: var(--sb-surface-hover); color: var(--sb-text); font-weight: 700; }
.sb-inspector .see-all { color: var(--sb-text); text-decoration: none; }
.sb-inspector .personal { color: var(--sb-text-soft); }
.sb-inspector .personal .stars { margin-right: -1px; }
.sb-inspector .stars { margin-left: auto; color: var(--sb-accent); letter-spacing: .08em; font-size: 12px; white-space: nowrap; }
.sb-inspector .stars s { color: var(--sb-star-empty); text-decoration: none; }
.sb-inspector .half { font-style: normal; color: transparent; background: linear-gradient(90deg, var(--sb-accent) 50%, var(--sb-star-empty) 50%); -webkit-background-clip: text; background-clip: text; }
.sb-inspector .where-toggle { display: flex; align-items: center; gap: 6px; width: 100%; min-height: 30px; margin: 7px 0 0; padding: 0; border: 0; background: none; color: var(--sb-text); font: inherit; font-size: 13px; font-weight: 700; cursor: pointer; }
.sb-inspector .where-toggle:hover { color: var(--sb-focus); }
.sb-inspector .where-toggle .chevron { width: 13px; height: 13px; transition: transform .2s; }
.sb-inspector .where-toggle[aria-expanded="true"] { margin-bottom: 7px; }
.sb-inspector .where-toggle[aria-expanded="true"] .chevron { transform: rotate(180deg); }
.sb-inspector .rule { height: 1px; margin: 9px 0; background: var(--sb-line-glass); }
.sb-inspector .providers { margin: 0; color: var(--sb-text-muted); font-size: 12px; line-height: 1.5; }
.sb-inspector .offer { display: flex; gap: 10px; align-items: baseline; padding: 5px 0; }
.sb-inspector .kind { margin-left: auto; color: var(--sb-text-soft); white-space: nowrap; }
.sb-inspector .retry { background: none; border: 0; padding: 5px; color: var(--sb-accent); font: inherit; font-weight: 700; cursor: pointer; }
.sb-inspector .providers .name { overflow-wrap: anywhere; color: var(--sb-text); font-weight: 600; }
.sb-inspector .providers a.name { text-decoration: underline; text-decoration-color: var(--sb-line-active); text-underline-offset: 2px; }
.sb-inspector .providers a.name:hover { text-decoration-color: currentColor; }
.sb-inspector .providers-state { padding: 9px 10px; color: var(--sb-text-muted); font-size: 11px; }
.sb-inspector .attrib { margin: 6px 0 0; color: var(--sb-text-muted); font-size: 10px; }
.sb-inspector .actions { display: flex; gap: 8px; margin-top: 9px; }
.sb-inspector .btn { display: inline-flex; align-items: center; justify-content: center; min-height: 38px; padding: 0 13px; border-radius: 11px; font-size: 12px; font-weight: 700; text-decoration: none; }
/* a glass link rather than a solid button, so the scores stay the brightest thing in the panel */
.sb-inspector .btn.primary { flex: 1; min-height: 34px; border: 1px solid var(--sb-line-hover); background: var(--sb-hover); color: var(--sb-text); font-weight: 600; }
.sb-inspector .btn.primary:hover { background: var(--sb-surface-hover); }
.sb-inspector a.btn.primary::after { content: "↗"; margin-left: 6px; }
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

// the card the badge sits on: its positioned container, unless that is a whole row rather than one card
function cardBox(badge: HTMLElement) {
	const card = badge.offsetParent?.getBoundingClientRect()
	return card && card.width && card.width < innerWidth / 2 ? card : badge.getBoundingClientRect()
}

// the card's own picture, the largest on it, to stand in for the still until TMDb's arrives
function cardArt(badge: HTMLElement) {
	const card = badge.offsetParent
	if (!card || card.getBoundingClientRect().width >= innerWidth / 2) return ""
	let best: HTMLImageElement | undefined
	for (const image of Array.from(card.querySelectorAll("img")))
		if (image.currentSrc && (!best || image.width * image.height > best.width * best.height)) best = image
	return best?.currentSrc ?? ""
}

const PANEL_WIDTH = 328
const HOVER_OPEN_MS = 450
const HOVER_CLOSE_MS = 220
// once a card is open, or was a moment ago, the next poster's opens almost at once and swaps in place
const SWAP_OPEN_MS = 120
const SWAP_WINDOW_MS = 600
// how a card leaves: shrinking back into its score, fading as the next card takes its place, or at once (the page
// scrolled or the badge went away, so there's nothing to shrink back into)
type Leave = "shrink" | "fade" | "now"
// tabbing from one badge to the next shouldn't leave the first one's inspector open
let closeOpenInspector: ((leave?: Leave) => void) | null = null
let lastClosed = Number.NEGATIVE_INFINITY
const swapping = () => !!closeOpenInspector || performance.now() - lastClosed < SWAP_WINDOW_MS
const reducedMotion = () => matchMedia("(prefers-reduced-motion: reduce)").matches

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
	let scores: AllScores | undefined
	let facts: FilmFacts | null | undefined
	let art: string | null = null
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

	// grows out of its badge: the panel's corner sits on the badge's, opening away from the card's edge the badge is on,
	// and the other way when that side of the window has no room
	const position = () => {
		if (!host) return
		const rect = badge.getBoundingClientRect()
		const card = cardBox(badge)
		const width = Math.min(PANEL_WIDTH, innerWidth - 16)
		host.style.width = `${width}px`
		const { height } = host.getBoundingClientRect()
		const fitsBelow = rect.top + height <= innerHeight - 8
		const fitsAbove = rect.bottom - height >= 8
		const nearBottom = rect.top - card.top > card.bottom - rect.bottom
		const up = nearBottom ? fitsAbove || !fitsBelow : !fitsBelow && fitsAbove
		const left = Math.max(8, Math.min(rect.right - width, innerWidth - width - 8))
		// A panel taller than the space below and above still stays on screen; the CSS caps it at the viewport.
		const top = Math.max(8, Math.min(up ? rect.bottom - height : rect.top, innerHeight - height - 8))
		host.style.left = `${Math.round(left)}px`
		host.style.top = `${Math.round(top)}px`
		return { rect, left, top, width, height }
	}
	// the badge's outline, as a clip on the panel
	const badgeOutline = (panel: HTMLElement) => {
		const rect = badge.getBoundingClientRect()
		const { left, top, width, height } = panel.getBoundingClientRect()
		const x = rect.left - left
		const y = rect.top - top
		return `inset(${y}px ${width - x - rect.width}px ${height - y - rect.height}px ${x}px round ${rect.height / 2}px)`
	}
	// opens from the badge's own outline to the full panel, or swaps in place of the card that was just open
	const grow = (swap: boolean) => {
		if (!position() || !host) return
		if (swap) return host.setAttribute("data-sb-swap", "")
		host.style.setProperty("--sb-grow-from", badgeOutline(host))
		host.setAttribute("data-sb-grow", "")
	}
	const leaveHost = (leaving: HTMLElement, leave: Leave) => {
		const shown = () => {
			badge.style.opacity = "1"
		}
		if (leave === "now" || reducedMotion()) {
			leaving.remove()
			return shown()
		}
		leaving.style.pointerEvents = "none"
		leaving.removeAttribute("data-sb-grow")
		leaving.removeAttribute("data-sb-swap")
		let animation: Animation
		if (leave === "shrink") {
			leaving.shadowRoot
				?.querySelector(".sb-inspector")
				?.animate({ opacity: [1, 0] }, { duration: 110, easing: ease.exit, fill: "forwards" })
			animation = leaving.animate(
				{ clipPath: ["inset(0 round 22px)", badgeOutline(leaving)] },
				{ duration: Number.parseInt(motion.enter), easing: ease.morph },
			)
		} else {
			shown()
			animation = leaving.animate(
				{ opacity: [1, 0], translate: ["0 0", "0 4px"] },
				{ duration: Number.parseInt(motion.exit), easing: ease.exit, fill: "forwards" },
			)
		}
		animation.addEventListener("finish", () => {
			leaving.remove()
			// the badge is back where the card shrank into, unless the card opened again meanwhile
			if (!host) shown()
		})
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
			error = "Couldn’t reach TMDb. Try again in a moment."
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
			close("now")
		} catch {
			fixError = "Couldn’t save that. Try again."
			paint()
		}
	}
	// asked for only once "Where to watch" is open
	const refreshProviders = () => {
		const content = shadow?.querySelector<HTMLElement>(".sb-inspector")
		if (!content || fixView) return
		updateAvailability(content, data, service, availability, whereOpen)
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
			return
		}

		shadow.querySelector(".sb-inspector")?.remove()
		const content = renderInspector(data, personal, service, showFriends, availability, whereOpen, scores, facts, art)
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
	}
	const close = (leave: Leave = "shrink") => {
		clearTimeout(openTimer)
		clearTimeout(closeTimer)
		closeTimer = undefined
		cleanup.forEach((fn) => fn())
		cleanup = []
		badge.setAttribute("aria-expanded", "false")
		if (host) {
			leaveHost(host, leave)
			lastClosed = performance.now()
		}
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
		const swap = swapping()
		closeOpenInspector?.("fade")
		closeOpenInspector = close
		scores ??= settledScores.get(scoresKey(data))
		facts ??= settledFacts.get(factsKey(data))
		art = data.media_type === "movie" || data.media_type === "tv" ? cardArt(badge) || (facts?.still ? "" : null) : null
		installPageFont()
		host = document.createElement("div")
		host.setAttribute("data-sb-inspector", "")
		Object.assign(host.style, {
			position: "fixed",
			width: `${PANEL_WIDTH}px`,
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
			const atStart = shadow.activeElement === controls[0] || shadow.activeElement?.matches(".sb-inspector")
			if (event.shiftKey && atStart) {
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
		void loadScores(data).then((next) => {
			if (next === scores) return
			scores = next
			// only the row changes, so a control the keyboard is on keeps its focus
			const row = shadow?.querySelector(".scores")
			if (!row || fixView) return
			const strip = scoreStrip(data, next, true)
			strip.classList.add("late")
			row.replaceWith(strip)
		})
		void loadFilmFacts(data).then((next) => {
			if (!next || next === facts) return
			facts = next
			const content = shadow?.querySelector<HTMLElement>(".sb-inspector")
			if (content && !fixView) applyFacts(content, data, next, true)
		})
		badge.setAttribute("aria-expanded", "true")
		const title = badge.getAttribute("title")
		if (title) {
			badge.dataset.inspectorTitle = title
			badge.removeAttribute("title")
		}
		// the panel takes the badge's place, so the badge doesn't show through its glass
		badge.style.transition = "none"
		badge.style.opacity = "0"
		// once open, the way it opened is done with, so a row redrawn later doesn't rise in again
		const opened = host
		opened.addEventListener("animationend", ({ animationName }) => {
			if (animationName === "sb-grow" || animationName === "sb-swap") opened.removeAttribute(`data-${animationName}`)
		})
		requestAnimationFrame(() => grow(swap))

		// Closes by distance, not pointerleave: Netflix and Prime grow a hover card over the one under the pointer, which
		// would count as leaving the badge while the pointer hasn't moved.
		const away = (event: PointerEvent) => {
			if (!host) return
			// typing a search in the fix view keeps it open wherever the pointer drifts
			if (near(badge, event, 24) || near(host, event, 8) || host.matches(":focus-within")) {
				clearTimeout(closeTimer)
				closeTimer = undefined
			} else closeTimer ??= setTimeout(() => close("shrink"), HOVER_CLOSE_MS)
		}
		const outside = (event: PointerEvent) => {
			if (!host) return
			const path = event.composedPath()
			if (path.includes(host) || path.includes(badge)) return
			close()
		}
		// with focus inside, the first Escape folds an open friends list and the next closes the panel
		const escape = (event: KeyboardEvent) => {
			if (event.key !== "Escape") return
			const content = shadow?.querySelector<HTMLElement>(".sb-inspector")
			if (!content) return close()
			const focused = Boolean(shadow?.activeElement)
			if (friendsOpen(content)) {
				event.stopPropagation()
				setFriendsOpen(content, false)
				if (focused) content.querySelector<HTMLButtonElement>(".friends .toggle")?.focus()
			} else if (focused) dismiss(event)
			else close()
		}
		const onScroll = (event: Event) => {
			if (event.composedPath().some((node) => node === host)) return
			close("now")
		}
		const onResize = () => position()
		const observer = new MutationObserver(() => {
			if (!badge.isConnected) close("now")
		})
		// Anything that changes the panel's size (the friends list, where to watch, the fix view) re-fits it on screen.
		// Positioning on the next frame keeps a width change from re-entering the observer.
		const resized = new ResizeObserver(() => requestAnimationFrame(position))
		document.addEventListener("pointermove", away, true)
		document.addEventListener("pointerdown", outside, true)
		document.addEventListener("keydown", escape)
		globalThis.addEventListener("scroll", onScroll, true)
		globalThis.addEventListener("resize", onResize)
		observer.observe(document.body, { childList: true, subtree: true })
		resized.observe(host)
		cleanup = [
			() => document.removeEventListener("focusin", leave, true),
			() => document.removeEventListener("pointermove", away, true),
			() => document.removeEventListener("pointerdown", outside, true),
			() => document.removeEventListener("keydown", escape),
			() => globalThis.removeEventListener("scroll", onScroll, true),
			() => globalThis.removeEventListener("resize", onResize),
			() => observer.disconnect(),
			() => resized.disconnect(),
		]

		if (whereOpen) {
			loadAvailability()
			refreshProviders()
		}
	}

	badge.addEventListener("pointerenter", (event) => {
		if (event.pointerType === "touch") return
		clearTimeout(openTimer)
		// the other scores start loading now, during the open delay, so the card usually opens with them in
		void loadScores(data)
		void loadFilmFacts(data)
		openTimer = setTimeout(
			() => {
				// Hovering another score must not erase an active correction.
				if (document.activeElement?.hasAttribute("data-sb-inspector")) return
				open()
			},
			swapping() ? SWAP_OPEN_MS : HOVER_OPEN_MS,
		)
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
		shadow?.querySelector<HTMLElement>(".sb-inspector")?.focus({ preventScroll: true })
	})
}
