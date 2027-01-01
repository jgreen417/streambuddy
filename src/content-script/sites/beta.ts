// The beta adapter, for streaming sites streamBuddy has no adapter of its own for. It knows nothing about the site,
// so a card is any link or button wrapped around poster- or thumbnail-shaped artwork, and its title is read from what
// the site says about it for screen readers (the link's label, the artwork's alt text), else from the text inside.
// Ratings only: no episode chips, search sorting or review pill, which all need to know how the site is built.
import { generic } from "@/playback/sites/generic"
import type { MediaType, RatingsSite } from "./types"

const CARD = 'a[href], [role="link"], [role="button"], button'
// artwork smaller than this is a channel logo, an avatar or an icon
const MIN_WIDTH = 72
const MIN_HEIGHT = 40
// streamBuddy's own badge, a link with a label of its own, is never a card or a card's title
const OWN = ".sb-card-rating"
// links around artwork that lead somewhere other than a title: a viewer's review or a discussion of one (Plex), a live
// channel, a trailer (Plex's extras), a genre or collection page (Apple TV+'s rooms)
const NOT_A_TITLE_LINK =
	/(?<!\/(?:movies?|films?|shows?|series|tv|watch))\/(?:reviews?|discussions?|live-tv|channels?|trailers?|extras|clips?|rooms?|collections?|genres?)(?:[/?#]|$)|%2Fextras%2F/i
const CHROME = 'header, nav, footer, [role="banner"], [role="navigation"], [role="contentinfo"], [role="dialog"]'

// words that label artwork without naming the title
const NOT_A_TITLE =
	/^(?:image|img|poster|thumbnail|thumb|artwork|key ?art|hero|banner|logo|play|watch|watch now|more info|details|trailer|preview|new|live|featured|untitled|null|undefined|loading|placeholder|background|\d+)$/i
const GENRE =
	/^(?:action|adventure|animation|anime|comedy|crime|documentary|drama|family|fantasy|history|horror|kids|music|musical|mystery|reality|romance|sci-?fi|science fiction|sport|sports|thriller|war|western)$/i
// what sites wrap around a title in a label: "Watch The Bear", "The Bear poster", "The Bear - Season 2", "The Bear S2"
const PREFIX = /^(?:watch|play|stream|open|view|resume|continue watching|more info(?: about| on)?|go to)\s*:?\s+/i
const SUFFIX =
	/\s*(?:[-–|:,]\s*)?(?:(?:poster|thumbnail|key ?art|artwork|title ?(?:art|treatment|logo)|logo|image|tile|card|cover|hero|banner)(?:\s+image)?)$/i
const SEASON =
	/\s*(?:[-–|:,]\s*)?\b(?:(?:season|series|staffel|saison|temporada)\s*\d+|s\d+\s*:?\s*e\d+|s\d{1,2}$|episode\s*\d+|ep\.?\s*\d+)\b.*$/i
const YEAR = /\s*[([]((?:19|20)\d{2})[)\]]\s*$/

export type CardTitle = { title: string; year?: string }

// a label cut down to the title it names, or undefined when it doesn't name one
// A genre is only a title when the site says so outright (a link labelled "Watch War"); printed on artwork or in a
// card's text it's a row label (Apple TV+'s Top 10)
export function titleFromLabel(raw: string | null | undefined, explicit = false): CardTitle | undefined {
	let title = raw?.replace(/\s+/g, " ").trim()
	if (!title) return undefined
	// alt text that is the page's address slug: "back-to-the-future-iii"
	if (/^[a-z0-9]+(?:-[a-z0-9]+)+$/.test(title)) title = title.replaceAll("-", " ")
	title = title.replace(PREFIX, "").replace(SUFFIX, "").replace(SEASON, "").trim()
	const year = YEAR.exec(title)?.[1]
	if (year) title = title.replace(YEAR, "").trim()
	// a label that runs on past the title: "Dune · 2024 · PG-13", "Bridgerton •"
	title = title.split(/\s*[·•|]\s*/u)[0].trim()
	// or into a synopsis: "Dune: Part Two. Paul Atreides unites with the Fremen...", but not "Mr. Bean" or "Shaolin vs. Evil Dead"
	const synopsis = /\.\s+(?=\p{Lu}[^]{30,}$)/u.exec(title)
	if (synopsis) title = title.slice(0, synopsis.index).trim()
	if (title.length < 2 || title.length > 80 || NOT_A_TITLE.test(title) || (!explicit && GENRE.test(title)))
		return undefined
	// a sentence (a synopsis, "Start your free trial today.") rather than a name, which can end in "?" or "!"
	const words = title.split(" ").length
	if (words > 12 || (words > 4 && title.endsWith("."))) return undefined
	return year ? { title, year } : { title }
}

const ART = 'img, picture, [style*="background-image"]'

// poster- (2:3) to thumbnail-shaped (16:9) artwork big enough to be a title's, not a logo, an avatar or a full-width hero
function isArtwork(node: Element) {
	const rect = node.getBoundingClientRect()
	if (rect.width < MIN_WIDTH || rect.height < MIN_HEIGHT || rect.width > innerWidth * 0.55) return false
	const ratio = rect.width / rect.height
	return ratio >= 0.45 && ratio <= 2.2
}

// no bigger than its artwork with a title line or two under it: anything bigger is a row or a hero slide
function fitsArtwork(box: Element, art: Element) {
	const outer = box.getBoundingClientRect()
	const inner = art.getBoundingClientRect()
	return outer.width <= inner.width * 1.8 + 24 && outer.height <= inner.height * 3 + 24
}

function overlaps(a: DOMRect, b: DOMRect) {
	return a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom
}

// a 2:3-ish poster named by its alt text, which a site shows as a title even where it isn't a link (sign-up pages)
function isNamedPoster(art: HTMLElement) {
	const rect = art.getBoundingClientRect()
	const ratio = rect.width / rect.height
	return ratio >= 0.55 && ratio <= 0.8 && !!titleFromLabel((art.querySelector("img") ?? art).getAttribute("alt"))
}

// The card around a piece of artwork: the link or button it sits in, or, where the site lays an empty link over the
// artwork instead of wrapping it (Mubi), the smallest box that holds both, else a poster's own box
function cardFor(art: HTMLElement): HTMLElement | null {
	if (art.closest(OWN)) return null
	const wrapping = art.closest<HTMLElement>(CARD)
	if (wrapping) return fitsArtwork(wrapping, art) ? wrapping : null
	const artRect = art.getBoundingClientRect()
	let box = art.parentElement
	for (let depth = 0; box && box !== document.body && depth < 5; depth++, box = box.parentElement) {
		if (!fitsArtwork(box, art)) break
		const link = Array.from(box.querySelectorAll(CARD)).find(
			(candidate) => !candidate.closest(OWN) && overlaps(candidate.getBoundingClientRect(), artRect),
		)
		if (link) return box
	}
	return isNamedPoster(art) ? art.parentElement : null
}

// whether the page shows posters at all, from the size of its artwork alone: nothing it says is read
export function hasArtwork(minimum: number) {
	let count = 0
	for (const art of Array.from(document.querySelectorAll<HTMLElement>(ART)))
		if (art.parentElement?.tagName !== "PICTURE" && !art.closest(CHROME) && isArtwork(art) && ++count >= minimum)
			return true
	return false
}

// each card's artwork, and its link
const cards = new WeakMap<HTMLElement, { art: HTMLElement; link: Element }>()
export function findCards(root: ParentNode = document): HTMLElement[] {
	const found = new Set<HTMLElement>()
	for (const art of Array.from(root.querySelectorAll<HTMLElement>(ART))) {
		// a <picture> is the artwork, not the <img> inside it as well
		if (art.parentElement?.tagName === "PICTURE" || art.closest(CHROME) || !isArtwork(art)) continue
		const card = cardFor(art)
		if (!card || card.classList.contains("sb-seen") || found.has(card)) continue
		const link = card.matches(CARD) ? card : (card.querySelector(`:is(${CARD}):not(${OWN} *, ${OWN})`) ?? card)
		if (NOT_A_TITLE_LINK.test(link.getAttribute("href") ?? "")) continue
		// the largest artwork in a card is its own; a second, smaller one is a logo or a channel mark
		const known = cards.get(card)
		if (known && known.art !== art && known.art.isConnected) continue
		cards.set(card, { art, link })
		found.add(card)
	}
	return [...found]
}

// the separate pieces of text in an element, in order: a card's text runs its labels together ("WATCHMadrid")
function textPieces(element: Element | null | undefined, limit = 6): string[] {
	if (!element) return []
	const pieces: string[] = []
	const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT, (node) =>
		node.parentElement?.closest(OWN) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT,
	)
	for (let node = walker.nextNode(); node && pieces.length < limit; node = walker.nextNode()) {
		const text = node.textContent?.trim()
		if (text) pieces.push(text)
	}
	return pieces
}

// what the card says its title is, most deliberate label first
export function cardTitle(card: HTMLElement): CardTitle | undefined {
	const known = cards.get(card)
	const art = known?.art
	const link = known?.link ?? card
	const img = art instanceof HTMLImageElement ? art : art?.querySelector("img")
	const heading = card.querySelector(`:is(h1, h2, h3, h4, h5, h6, [class*="title" i]):not(${OWN} *)`)
	const labelledBy = link.getAttribute("aria-labelledby")
	const href = link.getAttribute("href")
	const explicit = [
		link.getAttribute("aria-label"),
		labelledBy && document.getElementById(labelledBy)?.textContent,
		link.getAttribute("title"),
	]
	const slug = titleFromSlug(href)
	const others = [
		img?.getAttribute("alt"),
		...textPieces(heading),
		art?.getAttribute("aria-label"),
		...textPieces(card),
		// last, the title's own address, where a card names it nowhere else (Apple TV+'s Top 10)
		slug,
	]
	const title =
		explicit.map((candidate) => titleFromLabel(candidate, true)).find(Boolean) ??
		others.map((candidate) => titleFromLabel(candidate)).find(Boolean)
	// a card can be named for something other than the title its link is for (Mubi's Twin Peaks poster is "Northwest
	// Passage", the pilot's working title; Plex labels Master of the Flying Guillotine by its English title): where the
	// two share no word, the address is the surer of them
	const fromSlug = title && title.title !== slug && titleFromLabel(slug)
	return fromSlug && !sharesWord(title.title, fromSlug.title)
		? { ...fromSlug, ...(title.year && { year: title.year }) }
		: title
}

// the title a page's address names: /au/show/slow-horses/umc..., /en-GB/movie/lionheart-1990, /watch/dune-2021.
// A one-word name only where more of the address follows it (Apple TV+'s /movie/jaws/umc...), as a last segment on
// its own is as likely to be a page's kind (/movies/video/ALVE...) as a title.
export function titleFromSlug(href: string | null | undefined) {
	const match =
		/\/(?:movies?|films?|shows?|series|tv|watch)\/([a-z0-9]+(?:-[a-z0-9]+)+|(?!(?:video|videos|watch|play|episodes?|seasons?|all|browse|details?)\/)[a-z0-9]+(?=\/[^?#]))(?:[/?#]|$)/i.exec(
			href ?? "",
		)?.[1]
	if (!match) return undefined
	// less the year and the count sites add to tell namesakes apart (chaos-2005-2, patience-1), but not a number that is
	// part of the title (toy-story-3, blade-runner-2049)
	const year = /-((?:19|20)\d{2})(?:-\d+)?$/.exec(match)
	if (year && Number(year[1]) <= new Date().getFullYear() + 3) return match.slice(0, year.index)
	return match.replace(/-1$/, "")
}

// whether two names for a title have a word in common, accents and plurals aside
function sharesWord(a: string, b: string) {
	const words = (text: string) =>
		new Set(
			text
				.normalize("NFKD")
				.replace(/\p{M}/gu, "")
				.toLowerCase()
				.match(/[a-z0-9]+/g)
				?.filter((word) => word.length > 2 || /\d/.test(word))
				.map((word) => word.replace(/s$/, "")),
		)
	const theirs = words(b)
	return [...words(a)].some((word) => theirs.has(word))
}

// a year at the end of a title's address: /watch/the-dukes-of-hazzard-2005
export function yearFromHref(href: string | null | undefined) {
	const year = /-((?:19|20)\d{2})\/?(?:[?#]|$)/.exec(href ?? "")?.[1]
	// not a title that ends in a year to come: blade-runner-2049
	return year && Number(year) <= new Date().getFullYear() + 3 ? year : undefined
}

// sites put the kind of title in their addresses more often than anywhere else
export function mediaTypeFromHref(href: string | null | undefined): MediaType {
	if (!href) return null
	const path = href.replace(/^[a-z]+:\/\/[^/]+/i, "").toLowerCase()
	if (/\/(?:movies?|films?|cinema)(?:\/|$|-)/.test(path)) return "movie"
	if (/\/(?:shows?|series|tv-shows?|tv|seasons?|episodes?)(?:\/|$|-)/.test(path)) return "tv"
	return null
}

export const betaSite: RatingsSite = {
	service: "Beta",
	badge: { corner: "top", zIndex: "3" },
	titleCards: () => [findCards()],
	seenMarker: (card) => card,
	cleanTitle: (card) => cardTitle(card)?.title,
	// artwork often arrives before its label: look again on the next pass
	titlePending: () => true,
	titleYear: (card) => cardTitle(card)?.year ?? yearFromHref(cards.get(card)?.link.getAttribute("href")),
	exactTitles: true,
	mediaType: (card) => mediaTypeFromHref(cards.get(card)?.link.getAttribute("href")),
	badgeHost(card) {
		const art = cards.get(card)?.art
		const host = art instanceof HTMLImageElement || art?.tagName === "PICTURE" ? art.parentElement : art
		if (!host) return null
		return { host, corner: "top" }
	},
	rowItem: (card) => card,
	searchGrids: () => [],
	isPlayerPage: () => generic.video() !== null,
	playingTitle: () => null,
	playingEpisode: () => null,
	endScreenShowing: () => false,
	placeReview: () => {},
}
