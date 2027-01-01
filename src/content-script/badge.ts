// The rating badge on a card: drawn from a looked-up rating and the badge settings, then fitted into a corner of
// the card's artwork
import { blur, color, ease, font, motion, friendColors as FRIEND_DOT_COLORS, hexAlpha, shadow } from "@/design/tokens"
import { installPageFeatureStyle, type BadgeLook } from "@/utils/page-feature-styles"
import {
	RATING_SOURCES,
	formatScore,
	getRatingPercentile,
	getScoreBand,
	getScoreColor,
	hasScore,
	normalizeScore,
} from "@/utils/rating-sources"
import type { MovieInfo } from "./cache"
import type { PersonalStatus } from "./profile"
import type { BadgeHost, RatingsSite } from "./sites/types"
import type { FriendsStyle, settingsType } from "@/stores/storeTypes"
import { attachInspector } from "./inspector"

// TMDb is only the fallback: grey when too few people voted
export const TMDB_LOW_RATING = 5.5
function getTmdbColor(rating: number, lowVoteCount: boolean) {
	return !rating || lowVoteCount ? color.badgeUnrated : getScoreColor("tmdb", rating)
}
// the sites dim by colour band (the cut-off is picked in the popup); TMDb keeps the old threshold
export function isDimmed(data: MovieInfo, lowVoteCount: boolean, dimBelowBand: number) {
	if (data.source !== "tmdb" && hasScore(data.source, data.rating))
		return getScoreBand(data.source, data.rating) < dimBelowBand
	return !lowVoteCount && (!data.score || data.score <= TMDB_LOW_RATING)
}
function getTMDBUrl(id: string | number, media_type: string) {
	return `https://www.themoviedb.org/${media_type}/${id}`
}
// on a 0-10 scale so the dim-low-ratings thresholds work for every source
export function getNormalizedScore(data: MovieInfo) {
	if (data.source !== "tmdb" && hasScore(data.source, data.rating)) return normalizeScore(data.source, data.rating)
	return data.score
}
// a rough rank among popular streaming titles, 0-100, so scores from different sites sort fairly together
export function getRatingRank(data: MovieInfo) {
	if (data.source !== "tmdb" && hasScore(data.source, data.rating)) return getRatingPercentile(data.source, data.rating)
	return data.score && data.vote_count >= 50 ? getRatingPercentile("tmdb", data.score) : 0
}
export function getRatingVoteCount(data: MovieInfo) {
	return (data.source === "tmdb" ? data.vote_count : data.rating_count) || 0
}
// A smoked capsule: a dot coloured by how the score ranks among what's streaming, with a faint wash of that colour
// across the badge, then the score, then, smaller, friends' Letterboxd average and your own status (your rating,
// seen, or on your watchlist), labelled or as dots per the friendsStyle setting. The site is named only when the score
// stands in for the chosen one. The exact score and scale are in the tooltip; colour adds context, not the meaning.
// colours inside the badge go through variables so the Liquid Glass look can switch them to light-on-glass
const BADGE_LABEL = `var(--sb-badge-label, ${color.badgeLabel})`
const SOCIAL_LABEL = color.badgeSocialLabel
const BADGE_TEXT = `var(--sb-badge-ink, ${color.badgeInk})`
const BADGE_WATCHLIST = `var(--sb-badge-watchlist, ${color.badgeWatchlist})`
const BADGE_CHIP = `var(--sb-badge-bg, ${color.badgeBg})`
// The pieces inside a badge are an element of streamBuddy's own, not a <span>: a site's rules for its spans (Stan lays
// every span in its card over the artwork's foot) would otherwise pull the badge apart
const PART = "sb-part"
// the small column beside the score: friends/you lines, or the IMDb/TMDb source name
const LABEL_COLUMN_STYLE = { padding: "0 0.46em", fontSize: "max(10px, 0.72em)", fontWeight: "800" }
function addBadgeSegment(div: HTMLElement, text: string, color = BADGE_TEXT) {
	const segment = document.createElement(PART)
	Object.assign(segment.style, {
		display: "inline-flex",
		alignItems: "center",
		gap: "0.3em",
		padding: "0 0.5em 0 0.2em",
		fontSize: "max(11px, 0.8em)",
		fontWeight: "700",
		color,
		whiteSpace: "nowrap",
	})
	segment.append(text)
	div.appendChild(segment)
	return segment
}
// a little stack of faces: one per friend, coloured by name so the same friend keeps the same colour
function friendDots(colors: string[]) {
	const dots = document.createElement(PART)
	dots.style.display = "inline-flex"
	colors.forEach((color, i) => {
		const dot = document.createElement(PART)
		Object.assign(dot.style, {
			display: "block",
			width: "1.05em",
			height: "1.05em",
			boxSizing: "border-box",
			marginLeft: i ? "-0.35em" : "0",
			borderRadius: "50%",
			border: `0.15em solid ${BADGE_CHIP}`,
			background: color,
		})
		dots.appendChild(dot)
	})
	return dots
}
function friendColors(friends: { name: string }[], count: number) {
	const names = friends.length ? friends.map((friend) => friend.name) : Array.from({ length: count }, (_, i) => `${i}`)
	return names.slice(0, 3).map((name) => {
		const hash = [...name].reduce((sum, char) => sum + char.charCodeAt(0), 0)
		return FRIEND_DOT_COLORS[hash % FRIEND_DOT_COLORS.length]
	})
}
function friendsIcon(friends: { name: string }[], count: number, style: FriendsStyle) {
	if (style === "trio") return friendDots(FRIEND_DOT_COLORS.slice(0, 3))
	return friendDots(friendColors(friends, count))
}
// The default layout: a small column beside the score with a labelled line each for friends and you,
// so what each number means is written on the badge rather than left to the tooltip.
function addLabelLine(
	div: HTMLElement,
	column: HTMLElement | undefined,
	label: string,
	value: string,
	color = BADGE_TEXT,
) {
	if (!column) {
		column = document.createElement(PART)
		Object.assign(column.style, {
			...LABEL_COLUMN_STYLE,
			display: "inline-flex",
			flexDirection: "column",
			gap: "0.2em",
			lineHeight: "1",
			whiteSpace: "nowrap",
		})
		div.appendChild(column)
	}
	const line = document.createElement(PART)
	Object.assign(line.style, { display: "flex", justifyContent: "space-between", alignItems: "center", gap: "0.5em" })
	const name = document.createElement(PART)
	// the label steps back so the value beside it leads
	Object.assign(name.style, { color: SOCIAL_LABEL, fontWeight: "600" })
	name.append(label)
	const score = document.createElement(PART)
	score.style.color = color
	score.append(value)
	line.append(name, score)
	column.appendChild(line)
	return column
}
const formatCount = (count = 0) =>
	count >= 1e6 ? `${(count / 1e6).toFixed(1)}M` : count >= 1e3 ? `${Math.round(count / 1e3)}K` : String(count)
function fillBadge(div: HTMLElement, data: MovieInfo, general: settingsType["General"], personal: PersonalStatus) {
	const votes = getRatingVoteCount(data)
	const main = document.createElement(PART)
	Object.assign(main.style, {
		display: "inline-flex",
		alignItems: "center",
		gap: "0.32em",
		padding: "0.28em 0.3em 0.28em 0.45em",
		fontSize: "1.15em",
		fontWeight: "800",
		letterSpacing: "-0.02em",
		whiteSpace: "nowrap",
		color: BADGE_TEXT,
	})
	const tooltip: string[] = []
	const rated = data.source !== "tmdb"
	const rating = (rated ? data.rating : data.score) ?? 0
	const band = rated ? getScoreColor(data.source, rating) : getTmdbColor(getNormalizedScore(data), votes < 50)
	const descriptor = RATING_SOURCES[data.source]
	const value = hasScore(data.source, rating) ? formatScore(data.source, rating) : ""
	const scale = descriptor.max === 100 ? (data.source === "rottentomatoes" ? "" : "/100") : `/${descriptor.max}`
	if (rated) {
		const count = votes
			? ` · ${formatCount(votes)} ${data.source === "letterboxd" || data.source === "imdb" ? "ratings" : "reviews"}`
			: ""
		tooltip.push(`${descriptor.name} ${data.source === "letterboxd" ? rating.toFixed(2) : value}${scale}${count}`)
	} else tooltip.push(`TMDb ${value}/10${data.fallback ? " (no rating from the chosen sites)" : ""}`)
	const dot = document.createElement(PART)
	Object.assign(dot.style, {
		flex: "none",
		width: "0.46em",
		height: "0.46em",
		borderRadius: "50%",
		background: band,
	})
	main.append(dot, value)
	div.appendChild(main)
	div.style.background = `linear-gradient(90deg, ${hexAlpha(band, 0.26)}, ${hexAlpha(band, 0.08)} 60%, ${hexAlpha(band, 0)}), ${BADGE_CHIP}`
	// a stand-in score says which site it's from
	if (data.fallback) {
		const source = document.createElement(PART)
		Object.assign(source.style, { ...LABEL_COLUMN_STYLE, color: BADGE_LABEL })
		source.append(descriptor.short)
		div.appendChild(source)
	}
	const friends = data.source === "letterboxd" && general.friendsRatings ? data.friends_rating : undefined
	if (friends) {
		const names = (data.friends ?? []).map((friend) => `${friend.name} ${friend.rating.toFixed(1)}`).join(", ")
		tooltip.push(
			`Friends ${friends.toFixed(1)} from ${data.friends_count}${names ? `: ${names}` : ""}${(data.friends_count ?? 0) > (data.friends?.length ?? 0) ? "…" : ""}`,
		)
	}
	if (personal.watched !== undefined)
		tooltip.push(personal.watched ? `You rated it ${personal.watched.toFixed(1)}` : "You've logged it")
	else if (personal.watchlist) tooltip.push("On your watchlist")
	div.title = tooltip.join("\n")
	div.setAttribute("aria-label", [data.title, ...tooltip].join(". "))
	// "Score only" stops here; the tooltip still carries friends and your status
	if (general.badgeDetail === "score") return
	const labelled = general.friendsStyle === "labels"
	let column: HTMLElement | undefined
	if (friends) {
		if (labelled) column = addLabelLine(div, column, "friends", friends.toFixed(1))
		else {
			const segment = addBadgeSegment(div, friends.toFixed(1))
			segment.prepend(friendsIcon(data.friends ?? [], data.friends_count ?? 1, general.friendsStyle))
		}
	}
	if (personal.watched !== undefined) {
		if (labelled) addLabelLine(div, column, "you", personal.watched ? personal.watched.toFixed(1) : "seen")
		else addBadgeSegment(div, personal.watched ? `✓ you ${personal.watched.toFixed(1)}` : "✓ seen")
	} else if (personal.watchlist) {
		if (labelled) addLabelLine(div, column, "you", "watchlist", BADGE_WATCHLIST)
		else addBadgeSegment(div, "watchlist", BADGE_WATCHLIST)
	}
}
// the capsule's round end needs a little room after the score, more after the labels
function padEnd(div: HTMLElement) {
	div.style.paddingRight = div.children.length > 1 ? "0.4em" : "0.2em"
}

// The badge sits in a corner of the card's artwork: the same gap from both edges of that corner, and its corners
// follow the artwork's (the artwork's radius less the gap, and the score pill inside the same again, so the curves
// share a centre). The artwork often sits inset in the element the badge is attached to (Netflix pads its slots,
// Max its tiles), so the gap is measured from the artwork itself rather than from the badge's container.
const BADGE_INSET_PX = 6
const BADGE_PAD_PX = 2
type BadgeCorner = "top" | "bottom"
const badgeFits = new WeakMap<HTMLElement, { host: HTMLElement; corner: BadgeCorner; raise: number }>()
// the artwork: the biggest rounded box in the card (else its biggest image), skipping our own badge and overlays.
// The container itself is only a fallback, since its box includes the gutter around the artwork.
function findArtwork(host: HTMLElement) {
	const rounded: { el: HTMLElement; rect: DOMRect }[] = []
	let image: { el: HTMLElement; rect: DOMRect } | undefined
	const area = (rect: DOMRect) => rect.width * rect.height
	for (const el of Array.from(host.querySelectorAll<HTMLElement>("img, picture, div, span")).slice(0, 80)) {
		if (el.closest(".sb-card-rating")) continue
		const rect = el.getBoundingClientRect()
		if (!rect.width || !rect.height) continue
		const style = getComputedStyle(el)
		const radius =
			Number.parseFloat(style.borderTopRightRadius) || Number.parseFloat(style.borderBottomRightRadius) || 0
		if (radius > 0 && style.borderTopRightRadius.endsWith("px")) rounded.push({ el, rect })
		if (el.tagName === "IMG" && (!image || area(rect) > area(image.rect))) image = { el, rect }
	}
	// a rounded badge or progress bar is no artwork, so the rounded box has to be about as big as the biggest image,
	// and a focus ring drawn around the image (Max's tile outline) isn't either, so it can't reach outside it
	const inside = (rect: DOMRect, outer: DOMRect) =>
		rect.left >= outer.left - 0.5 &&
		rect.top >= outer.top - 0.5 &&
		rect.right <= outer.right + 0.5 &&
		rect.bottom <= outer.bottom + 0.5
	const artwork = rounded
		.filter(({ rect }) => !image || (area(rect) >= area(image.rect) * 0.8 && inside(rect, image.rect)))
		.sort((a, b) => area(b.rect) - area(a.rect))[0]
	return artwork ?? image ?? { el: host, rect: host.getBoundingClientRect() }
}
// raise: a bottom badge sits that fraction of the artwork's height higher (Prime's channel logo)
export function fitBadgeToCorner(div: HTMLElement, host: HTMLElement, corner: BadgeCorner, raise = 0) {
	badgeFits.set(div, { host, corner, raise })
	watchBadgeResizes()
	// a capsule, whatever the artwork's corners
	div.style.borderRadius = "999px"
	if (!pendingFits.size) queueMicrotask(fitPendingBadges)
	pendingFits.add(div)
}
// Badges drawn in one pass are fitted together, before the frame is drawn: every card is measured first, then every
// badge moved. Measuring each card right after the previous badge went in made the browser lay out the whole page
// again per badge, which on a long page (Crunchyroll's home) took a third of a second.
const pendingFits = new Set<HTMLElement>()
function fitPendingBadges() {
	const fits = Array.from(pendingFits, (div) => {
		const fit = badgeFits.get(div)
		if (!fit || !div.isConnected) return null
		// a host the site left unpositioned becomes the badge's containing block once it's made relative below
		const unpositioned = getComputedStyle(fit.host).position === "static"
		const box = unpositioned ? fit.host : (div.offsetParent as HTMLElement | null)
		if (!box) return null
		const border = getComputedStyle(box)
		return {
			div,
			...fit,
			unpositioned,
			art: findArtwork(fit.host).rect,
			outer: box.getBoundingClientRect(),
			borderTop: Number.parseFloat(border.borderTopWidth),
			borderRight: Number.parseFloat(border.borderRightWidth),
			borderBottom: Number.parseFloat(border.borderBottomWidth),
		}
	})
	pendingFits.clear()
	// absolute offsets are measured from the containing block's padding box; clientWidth and clientHeight round
	// to whole pixels, so take its edges from the fractional rect instead
	const px = (value: number) => `${value.toFixed(2)}px`
	for (const fit of fits) {
		if (!fit) continue
		const { div, corner, raise, art, outer } = fit
		if (fit.unpositioned) fit.host.style.position = "relative"
		div.style.right = px(outer.right - fit.borderRight - art.right + BADGE_INSET_PX)
		if (corner === "top") div.style.top = px(art.top - (outer.top + fit.borderTop) + BADGE_INSET_PX)
		else div.style.bottom = px(outer.bottom - fit.borderBottom - art.bottom + art.height * raise + BADGE_INSET_PX)
	}
}
// lifts the badges drawn inside root that sit lower than raise
export function raiseBadges(root: ParentNode, raise: number) {
	for (const div of Array.from(root.querySelectorAll<HTMLElement>(".sb-card-rating"))) {
		const fit = badgeFits.get(div)
		if (fit && fit.raise < raise) fitBadgeToCorner(div, fit.host, fit.corner, raise)
	}
}
// card sizes follow the window, so re-measure the badges on screen after a resize settles
let badgeResizeTimer: ReturnType<typeof setTimeout> | undefined
let watchingBadgeResizes = false
function watchBadgeResizes() {
	if (watchingBadgeResizes) return
	watchingBadgeResizes = true
	globalThis.addEventListener("resize", () => {
		clearTimeout(badgeResizeTimer)
		badgeResizeTimer = setTimeout(() => {
			for (const div of Array.from(document.querySelectorAll<HTMLElement>(".sb-card-rating"))) {
				const fit = badgeFits.get(div)
				if (fit && div.isConnected) fitBadgeToCorner(div, fit.host, fit.corner, fit.raise)
			}
		}, 200)
	})
}

export type BadgeOptions = {
	general: settingsType["General"]
	look: BadgeLook
	personal: PersonalStatus
	position: RatingsSite["badge"]
	// the service this page belongs to, which the hover card leaves out of where to watch
	service: RatingsSite["service"]
	// the title as read off the card, for the badge's alt text
	cardTitle: string
}
// the badge for a title that has a rating: a link to it, styled and filled in, not yet on the page
export function renderBadge(data: MovieInfo, { general, look, personal, position, service, cardTitle }: BadgeOptions) {
	let div: HTMLElement
	if (data.id) {
		const a = document.createElement("a")
		a.href = data.rating_url ?? getTMDBUrl(data.id, data.media_type)
		a.target = "_blank"
		a.rel = "noopener noreferrer"
		a.addEventListener("click", (event) => event.stopPropagation())
		div = a
	} else div = document.createElement("div")
	installPageFeatureStyle()
	div.classList.add("sb-card-rating")
	// which streamBuddy build drew this badge (handy for checking that a rebuild was picked up)
	div.dataset.sbBuild = __BUILD_ID__
	// smoked glass chip: score pill first, friends and your status beside it; wraps on narrow cards
	Object.assign(div.style, {
		position: "absolute",
		// what a site's rules for the links in its cards may set (Stan sizes them to the card and clips them), put back
		width: "max-content",
		height: "auto",
		minWidth: "0",
		minHeight: "0",
		maxHeight: "none",
		margin: "0",
		left: "auto",
		float: "none",
		overflow: "visible",
		border: "0",
		textTransform: "none",
		pointerEvents: "auto",
		top: "auto",
		bottom: "auto",
		[position.corner]: `${BADGE_INSET_PX}px`,
		right: position.right ?? `${BADGE_INSET_PX}px`,
		maxWidth: `calc(100% - ${2 * BADGE_INSET_PX}px)`,
		boxSizing: "border-box",
		display: "flex",
		flexWrap: "wrap",
		justifyContent: "flex-end",
		alignItems: "center",
		rowGap: "0.2em",
		color: BADGE_TEXT,
		textDecoration: "none",
		background: BADGE_CHIP,
		boxShadow: shadow.badge,
		textShadow: shadow.badgeText,
		backdropFilter: blur.badge,
		webkitBackdropFilter: blur.badge,
		borderRadius: "1.1em",
		opacity: "0",
		transform: "translateY(6px)",
		padding: `${BADGE_PAD_PX}px`,
		fontFamily: font.page,
		fontWeight: "700",
		fontVariantNumeric: "tabular-nums",
		lineHeight: "1",
		zIndex: position.zIndex,
		fontSize: /mobile/i.test(navigator.userAgent) ? "clamp(13px, 4vw, 19px)" : "clamp(13px, 0.95vw, 17px)",
	})

	look.apply(div)
	fillBadge(div, data, general, personal)
	padEnd(div)
	div.setAttribute(
		"alt",
		"Filtered title: " +
			cardTitle +
			", Fetched title: " +
			data.title +
			", media_type: " +
			data.media_type +
			", source: " +
			data.source +
			", Vote count: " +
			getRatingVoteCount(data),
	)
	attachInspector(div, data, personal, service, general.friendsRatings, cardTitle)
	return div
}

// Scores streamBuddy already had are simply there with the page. A new one rises in, and scores arriving together
// come in along the row in reading order, one stagger apart, so a row fills from left to right rather than at random.
const waiting: HTMLElement[] = []
let frame = 0
let lastArrival = 0
const stagger = Number.parseInt(motion.stagger)
// a long burst (a whole page of new scores) shouldn't leave the last ones waiting
const LONGEST_WAIT_MS = 8 * stagger
function byRow(boxes: Map<HTMLElement, DOMRect>) {
	return (a: HTMLElement, b: HTMLElement) => {
		const first = boxes.get(a)!
		const second = boxes.get(b)!
		// one row is anything within half a badge's height of another
		return Math.abs(first.top - second.top) > first.height / 2 ? first.top - second.top : first.left - second.left
	}
}
export function revealBadge(div: HTMLElement, instant: boolean) {
	if (instant || matchMedia("(prefers-reduced-motion: reduce)").matches) return showBadge(div, 0, false)
	waiting.push(div)
	// measured together in the next frame, after the badges are fitted, so each new badge doesn't force a layout
	frame ||= requestAnimationFrame(() => {
		frame = 0
		const now = performance.now()
		const boxes = new Map(waiting.map((badge) => [badge, badge.getBoundingClientRect()]))
		const onScreen = (box: DOMRect) => box.bottom > 0 && box.right > 0 && box.top < innerHeight && box.left < innerWidth
		waiting.sort(byRow(boxes))
		for (const badge of waiting.splice(0)) {
			if (!onScreen(boxes.get(badge)!)) {
				showBadge(badge, 0, false)
				continue
			}
			lastArrival = Math.min(Math.max(now, lastArrival + stagger), now + LONGEST_WAIT_MS)
			showBadge(badge, lastArrival - now, true)
		}
	})
}
function showBadge(div: HTMLElement, delay: number, animate: boolean) {
	div.style.transition = animate
		? ["opacity", "transform"]
				.map((property) => `${property} ${motion.enter} ${ease.enter} ${Math.round(delay)}ms`)
				.join(", ")
		: "none"
	Object.assign(div.style, { opacity: "1", transform: "none" })
}

// puts the badge in its corner of the card, and the grey wash over the artwork when dimmed; returns what was added
export function placeBadge(div: HTMLElement, placement: BadgeHost | null, dimmed: boolean): HTMLElement[] {
	if (!placement) return []
	const { host, corner, raise = 0, fit = true } = placement
	if (raise) div.style.bottom = `calc(${(raise * 100).toFixed(1)}% + ${BADGE_INSET_PX}px)`
	host.appendChild(div)
	if (fit) fitBadgeToCorner(div, host, corner, raise)
	else if (getComputedStyle(host).position === "static") host.style.position = "relative"
	if (!dimmed) return [div]
	const greyOverlay = document.createElement("div")
	Object.assign(greyOverlay.style, {
		position: "absolute",
		top: 0,
		left: 0,
		right: 0,
		bottom: 0,
		background: color.dimOverlay,
		pointerEvents: "none",
		zIndex: 2,
	})
	host.appendChild(greyOverlay)
	return [div, greyOverlay]
}
