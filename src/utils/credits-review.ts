import { friendColors } from "@/design/tokens"
import { installPageFeatureStyle } from "./page-feature-styles"
import { BIDI_MARKS, type FeatureRating } from "./page-features"
import { getLetterboxdSlug } from "./ratings"
import { RATING_SOURCES, formatScore, getScoreColor, hasScore } from "./rating-sources"

// Who's watching, as far as the credits review needs to know.
export type ReviewViewer = {
	// Letterboxd username, "" when none is linked
	username: string
	// your diary rating for this film (0 = logged without a rating), undefined when it isn't in your diary
	watched?: number
	// friends' ratings are switched on
	friends: boolean
}

type ReviewState = "friends" | "nobody" | "logged" | "unlinked" | "plain"

const FRIENDS_IN_CARD = 4
const FACES_IN_PILL = 3

// How long the credits probably run, in seconds, when the service doesn't say: about 7% of the runtime, between 3 and
// 10 minutes (around 8 minutes for a 2-hour film). It errs a little early; the pill stays collapsed, so showing
// during the last scene of a film with short credits is fine.
export function creditsLength(duration: number) {
	return Math.min(10 * 60, Math.max(3 * 60, duration * 0.07))
}

// The title in the player's tab title ("The Batman • HBO Max", "Prime Video: Dune", "Glee | Disney+"), without the service's name or the
// invisible direction marks Max wraps it in; undefined when it's only the service's name
export function playerTitle(raw: string | null | undefined) {
	const title = raw
		?.replace(BIDI_MARKS, "")
		.replace(/^Prime Video:\s*/i, "")
		.split(/\s*[•·|]\s*/)[0]
		?.trim()
	return title && !/^(Netflix|Prime Video|HBO\s*Max|Disney\+)$/i.test(title) ? title : undefined
}

// anything shorter is a trailer, an extra or an episode, not a film
export const SHORTEST_FILM = 20 * 60

// where a player is in what it's playing: its <video>, or the player's own clock where the <video>'s isn't the title's
export type PlayerClock = Pick<HTMLVideoElement, "currentTime" | "duration" | "paused">

// a film long enough to be one, playing its credits. `length` is how long the service says they run, if it does.
export function inCredits(video: PlayerClock, length?: number) {
	return (
		Number.isFinite(video.duration) &&
		video.duration >= SHORTEST_FILM &&
		video.currentTime >= video.duration - (length ?? creditsLength(video.duration))
	)
}

// a film, or a show Letterboxd lists as a film (a limited series, offered at its last episode)
export function reviewable(data: FeatureRating) {
	return data.media_type === "movie" || (data.media_type === "tv" && data.source === "letterboxd")
}
export function reviewState(data: FeatureRating, viewer: ReviewViewer): ReviewState {
	if (!viewer.username) return "unlinked"
	if (viewer.watched !== undefined) return "logged"
	if (!viewer.friends) return "plain"
	if (data.friends_count) return "friends"
	// only when Letterboxd answered that none of them have: IMDb or TMDb results, or a failed friends lookup, say
	// nothing about your friends
	return data.source === "letterboxd" && data.friends_count === 0 ? "nobody" : "plain"
}

// 4.5 -> four filled stars, a half-filled one and none empty: always five stars, so ratings line up
export function starText(rating: number): { filled: string; half: boolean; empty: string } {
	const full = Math.floor(rating)
	const half = rating - full >= 0.5
	return { filled: "★".repeat(full), half, empty: "★".repeat(Math.max(0, 5 - full - (half ? 1 : 0))) }
}

function faceColor(name: string) {
	const hash = [...name].reduce((sum, char) => sum + char.charCodeAt(0), 0)
	return friendColors[hash % friendColors.length]
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className = "", text = "") {
	const element = document.createElement(tag)
	if (className) element.className = className
	if (text) element.textContent = text
	return element
}

function face(name: string) {
	const span = el("span", "sb-review-face", name.slice(0, 1).toUpperCase())
	span.style.background = faceColor(name)
	span.title = name
	return span
}

function scorePill(source: FeatureRating["source"], rating: number) {
	const pill = el("span", "sb-review-score", formatScore(source, rating))
	pill.style.background = getScoreColor(source, rating)
	return pill
}

function stars(rating: number) {
	const { filled, half, empty } = starText(rating)
	const span = el("span", "sb-review-stars", filled)
	span.setAttribute("aria-label", `${rating} stars`)
	if (half) span.append(el("i", "sb-review-half", "★"))
	if (empty) span.append(el("s", "", empty))
	return span
}

const CHEVRON = `<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 6l4 4 4-4" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>`

// The friends' ratings fold behind a disclosure that keeps their faces in view while folded. Its open state lives on
// the button's aria-expanded; the section's hidden attribute follows it.
function friendsFold(section: HTMLElement, shown: { name: string }[], count: string) {
	const fold = el("button", "sb-review-fold")
	fold.type = "button"
	fold.setAttribute("aria-controls", section.id)
	const setOpen = (open: boolean) => {
		fold.setAttribute("aria-expanded", String(open))
		section.hidden = !open
		fold.replaceChildren()
		if (!open) {
			const stack = el("span", "sb-review-stack")
			stack.setAttribute("role", "img")
			stack.setAttribute("aria-label", shown.map((friend) => friend.name).join(", "))
			for (const friend of shown) {
				const dot = el("i", "", friend.name.slice(0, 1).toUpperCase())
				dot.style.background = faceColor(friend.name)
				stack.append(dot)
			}
			fold.append(stack)
		}
		fold.append(open ? "Hide ratings" : `See all ${count}`)
		fold.insertAdjacentHTML("beforeend", CHEVRON)
	}
	setOpen(false)
	fold.addEventListener("click", () => setOpen(fold.getAttribute("aria-expanded") !== "true"))
	return fold
}

function link(className: string, href: string, text: string) {
	const a = el("a", className, text)
	a.href = href
	a.target = "_blank"
	a.rel = "noopener noreferrer"
	return a
}

// The card's one-time ask for a store rating, due once a few films have been logged from it
export type CardRateAsk = {
	url: string
	due(): boolean
	loggedFilm(): void
	shown(): void
	opened(): void
}

// The end-of-film review: a pill over the player once a film's credits roll, which expands into a card with
// what your friends thought and a link to log it on Letterboxd. It never logs anything itself.
export class CreditsRatingPrompt {
	private prompted = new Set<string>()
	private current = ""
	constructor(
		private openSetup: () => void = () => {},
		private rateAsk?: CardRateAsk,
		// opens the page that makes an image of your rating; rating is yours from the diary, if logged
		private share?: (data: FeatureRating, rating?: number) => void,
	) {}

	get showing() {
		return !!document.querySelector(".sb-review")
	}

	private clear() {
		document.querySelectorAll(".sb-review").forEach((element) => element.remove())
	}

	tick(
		video: PlayerClock | null,
		data: FeatureRating | null,
		enabled: boolean,
		viewer: ReviewViewer = { username: "", friends: true },
		// how long the service says the credits run
		serviceCredits?: number,
	) {
		const key = data ? `${data.media_type}:${data.id}` : ""
		if (this.current !== key) this.clear()
		this.current = key
		if (!enabled || !video || !data || !reviewable(data) || !inCredits(video, serviceCredits)) {
			this.clear()
			return
		}
		if (this.prompted.has(key)) return
		this.prompted.add(key)
		installPageFeatureStyle()
		const container = document.fullscreenElement instanceof HTMLElement ? document.fullscreenElement : document.body
		container.append(this.render(data, viewer))
	}

	private render(data: FeatureRating, viewer: ReviewViewer) {
		const state = reviewState(data, viewer)
		const filmUrl = data.rating_url?.startsWith("https://letterboxd.com/film/")
			? data.rating_url
			: `https://letterboxd.com/tmdb/${data.id}/`
		const slug = getLetterboxdSlug(data.rating_url)
		// the links that open the film to log it, as opposed to the friends list or the rating ask
		const filmLinks: HTMLAnchorElement[] = []
		const filmLink = (className: string, text: string) => {
			const a = link(className, filmUrl, text)
			filmLinks.push(a)
			return a
		}
		const friends = data.friends ?? []
		const friendsCount = data.friends_count ?? friends.length
		const score = data.source === "tmdb" ? (data.rating ?? data.score) : data.rating

		const root = el("aside", `sb-review sb-review-${state}`)
		root.setAttribute("aria-label", `Review ${data.title}`)
		const dismiss = () => root.remove()

		// the card's contents, which the pill grows to make room for
		const card = el("div", "sb-review-card")
		card.id = `sb-review-card-${data.media_type}-${data.id}`
		const inner = el("div", "sb-review-card-inner")
		card.append(inner)
		// the open card takes the pill's place, so its title says what the pill did
		const head = el("div", "sb-review-head")
		const heading = el("div", "sb-review-heading", data.title)
		head.append(heading)
		if (state === "friends" && data.friends_rating)
			head.append(el("span", "sb-review-heading-score", `friends ${data.friends_rating.toFixed(1)}`))
		// folds the card back into the pill, which leaves with the credits (or on Escape)
		const collapse = el("button", "sb-review-collapse", "×")
		collapse.type = "button"
		collapse.setAttribute("aria-label", "Hide details")
		head.append(collapse)
		inner.append(head)

		const section = el("div", "sb-review-section")
		if (state === "friends") {
			const shown = friends.slice(0, FRIENDS_IN_CARD)
			for (const friend of shown) {
				const row = el("div", "sb-review-friend")
				row.append(face(friend.name), el("span", "sb-review-name", friend.name), stars(friend.rating))
				section.append(row)
			}
			const count = `${friendsCount} ${friendsCount == 1 ? "friend" : "friends"}`
			// the rest of the list lives on Letterboxd
			if (friendsCount > shown.length) {
				if (slug)
					section.append(
						link(
							"sb-review-more",
							`https://letterboxd.com/${viewer.username}/friends/film/${slug}/`,
							`See all ${count}`,
						),
					)
				else section.append(el("span", "sb-review-more", `${count} rated it`))
			}
			if (shown.length) {
				section.id = `sb-review-friends-${data.media_type}-${data.id}`
				inner.append(friendsFold(section, shown, count))
			}
		} else {
			const line = el("div", "sb-review-average")
			if (hasScore(data.source, score)) line.append(scorePill(data.source, score))
			line.append(el("span", "", RATING_SOURCES[data.source].scoreLabel))
			section.append(line)
			if (state === "unlinked")
				section.append(el("p", "sb-review-note", "Link your Letterboxd to see what your friends thought."))
			if (state === "nobody") section.append(el("p", "sb-review-note", "None of your friends have rated it yet."))
			if (state === "logged") {
				const mine = el("div", "sb-review-friend")
				mine.append(el("span", "sb-review-name", viewer.watched ? "You rated it" : "In your diary"))
				if (viewer.watched) mine.append(stars(viewer.watched))
				section.append(mine)
			}
		}
		inner.append(section)

		const buttons = el("div", "sb-review-buttons")
		if (state === "unlinked") {
			const connect = el("button", "sb-review-primary", "Connect Letterboxd")
			connect.type = "button"
			connect.addEventListener("click", () => {
				this.openSetup()
				dismiss()
			})
			buttons.append(connect)
		} else buttons.append(filmLink("sb-review-primary", state === "logged" ? "Log again" : "Rate on Letterboxd"))
		if (this.share && state !== "unlinked") {
			const share = el("button", "sb-review-share", "Share")
			share.type = "button"
			share.addEventListener("click", () => this.share?.(data, viewer.watched || undefined))
			buttons.append(share)
		}
		inner.append(buttons)
		const rateLink = this.rateAsk?.due() ? link("", this.rateAsk.url, "Rate it") : undefined
		let rateLine: HTMLElement | undefined
		if (rateLink) {
			rateLine = el("p", "sb-review-rate", "Liking streamBuddy? ")
			rateLine.append(rateLink)
			inner.append(rateLine)
		}
		// asked once the card is opened, unless another card, the popup or settings got there first
		let rateAsked = false
		const askOnOpen = () => {
			if (!rateLine || rateAsked) return
			if (this.rateAsk?.due()) {
				rateAsked = true
				this.rateAsk.shown()
			} else {
				rateLine.remove()
				rateLine = undefined
			}
		}

		// the pill
		const pill = el("div", "sb-review-pill")
		const toggle = el("button", "sb-review-toggle")
		toggle.type = "button"
		const text = el("span", "sb-review-text")
		text.append(el("b", "", state === "logged" ? data.title : `Review ${data.title}`))
		const sub = el("span", "sb-review-sub")
		if (state === "friends") sub.textContent = `${friendsCount} ${friendsCount == 1 ? "friend" : "friends"} rated it`
		else if (state === "nobody") sub.textContent = "Be the first of your friends"
		else if (state === "unlinked") sub.textContent = "No Letterboxd linked"
		else if (state === "plain") sub.textContent = "Rate on Letterboxd"
		else if (viewer.watched) sub.append("You rated it ", stars(viewer.watched))
		else sub.textContent = "In your diary"
		text.append(sub)
		toggle.append(text)
		if (state === "friends") {
			const faces = el("span", "sb-review-faces")
			friends.slice(0, FACES_IN_PILL).forEach((friend) => faces.append(face(friend.name)))
			toggle.append(faces)
		}
		// logged and unlinked pills need the room for their button; the card shows the score
		const pillScore =
			state === "friends" ? data.friends_rating : state === "logged" || state === "unlinked" ? undefined : score
		const pillSource = state === "friends" ? "letterboxd" : data.source
		if (hasScore(pillSource, pillScore)) toggle.append(scorePill(pillSource, pillScore))
		pill.append(toggle)
		if (state === "logged") pill.append(filmLink("sb-review-action", "Log again"))
		if (state === "unlinked") {
			const connect = el("button", "sb-review-action sb-review-ghost", "Connect")
			connect.type = "button"
			connect.addEventListener("click", () => {
				this.openSetup()
				dismiss()
			})
			pill.append(connect)
		}
		const chevron = el("button", "sb-review-chevron")
		chevron.type = "button"
		chevron.setAttribute("aria-label", "Show details")
		chevron.insertAdjacentHTML(
			"beforeend",
			`<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 10l4-4 4 4" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
		)
		pill.append(chevron)

		const setOpen = (open: boolean) => {
			// kept in the page while closed so it can grow open; inert keeps it out of reach
			card.inert = !open
			card.setAttribute("aria-hidden", String(!open))
			root.classList.toggle("sb-review-open", open)
			for (const button of [toggle, chevron]) {
				button.setAttribute("aria-expanded", String(open))
				button.setAttribute("aria-controls", card.id)
			}
			if (open) askOnOpen()
		}
		setOpen(false)
		// the pill hides while the card is open, so focus moves to the card's own close button and back
		const expand = () => {
			setOpen(true)
			collapse.focus()
		}
		toggle.addEventListener("click", expand)
		chevron.addEventListener("click", expand)
		collapse.addEventListener("click", () => {
			setOpen(false)
			toggle.focus()
		})
		// following a link to Letterboxd is the end of it
		root.addEventListener("click", (event) => {
			const anchor = (event.target as Element).closest?.("a")
			if (!anchor) return
			if (anchor === rateLink) this.rateAsk?.opened()
			else if (filmLinks.includes(anchor)) this.rateAsk?.loggedFilm()
			dismiss()
		})
		root.addEventListener("keydown", (event) => {
			if (event.key !== "Escape") return
			event.preventDefault()
			if (!card.inert) {
				setOpen(false)
				toggle.focus()
			} else dismiss()
		})
		// one shape: the pill when closed, the card when open
		const shell = el("div", "sb-review-shell")
		shell.append(card, pill)
		root.append(shell)
		return root
	}
}
