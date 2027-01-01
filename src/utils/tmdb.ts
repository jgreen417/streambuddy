// TMDb ranks by relevance, which can put a remake, a namesake or a TV show first. Prefer an exact title match,
// and among exact matches (remakes) keep TMDb's top one unless another is clearly more watched (3x votes x popularity).
// Measured on 896 popular titles from UK Netflix/Prime/HBO Max: 93.3% -> 97.7% picked correctly.
type TMDBTitled = {
	title?: string
	original_title?: string
	name?: string
	original_name?: string
	vote_count?: number
	popularity?: number
	release_date?: string
	first_air_date?: string
}
const normalizeTitle = (title: string | undefined) =>
	(title ?? "")
		.normalize("NFKD")
		.replaceAll(/[\u0300-\u036f]/g, "")
		.toLowerCase()
		.replaceAll("&", "and")
		// "Accountant²" -> "accountant 2", same as "Accountant 2"
		.replaceAll(/([a-z])(\d)/g, "$1 $2")
		.replaceAll(/[^a-z0-9]+/g, " ")
		// "Titanic II" -> "titanic 2", same as "Titanic 2"
		.replaceAll(/\b(ii|iii|iv)\b/g, (numeral) => String({ ii: 2, iii: 3, iv: 4 }[numeral]))
		.trim()
const words = (title: string) => new Set(title.split(" ").filter(Boolean))
// the titles share at least two words, most of the shorter title, and a good part of the card's own title
// ("Star Wars" for "Star Wars: A New Hope" qualifies; a lone "Film" for "Brand New Film" doesn't)
function sharesMostWords(item: TMDBTitled, wanted: string) {
	const query = words(wanted)
	return [item.title, item.original_title, item.name, item.original_name].some((name) => {
		const other = words(normalizeTitle(name))
		const shorter = Math.min(query.size, other.size)
		if (!shorter) return false
		const common = [...other].filter((word) => query.has(word)).length
		return common >= 2 && common / shorter >= 0.6 && common / query.size >= 0.4
	})
}
// the same title, give or take punctuation, case, accents and a leading "The"
export function sameTitle(a: string | undefined, b: string | undefined) {
	const bare = (title: string | undefined) => normalizeTitle(title).replace(/^the /, "")
	return !!bare(a) && bare(a) === bare(b)
}
const REMAKE_OVERRIDE_RATIO = 3
const SUBTITLE_OVERRIDE_RATIO = 10
const reach = (item: TMDBTitled) => ((item.vote_count ?? 0) + 1) * (item.popularity ?? 0)
const releaseYear = (item: TMDBTitled) => Number((item.release_date || item.first_air_date || "").slice(0, 4))
const names = (item: TMDBTitled) => [item.title, item.original_title, item.name, item.original_name]
// a title without its subtitle: services list "DAHMER - Monster: The Jeffrey Dahmer Story" as "DAHMER"
const mainTitle = (name: string | undefined) => normalizeTitle(name?.split(/\s+[-–]\s+|:\s+/)[0])
const hasAllWords = (item: TMDBTitled, wanted: string) =>
	[item.title, item.name].some((name) => {
		const other = words(normalizeTitle(name))
		return [...words(wanted)].every((word) => other.has(word))
	})
// "by 2025": a show that had begun by then, where the service dates a show by its latest season (Netflix)
export const begunBy = (year: number) => `by ${year}`
const BEGUN_BY = /^by (\d{4})$/
// a card year that is the title's own release year, as TMDb's search takes it
export const releaseYearOf = (year: string | null | undefined) => (year && !BEGUN_BY.test(year) ? year : null)
// year: the card's own, when the service names it; it tells a remake from the title it remakes
export function pickBestMatch<T extends TMDBTitled>(
	results: T[] | undefined,
	query: string,
	cardYear?: string | null,
): T {
	const wanted = normalizeTitle(query)
	const candidates = results ?? []
	const titled = candidates.filter((item) => names(item).some((name) => normalizeTitle(name) === wanted))
	// a title the card's language shows over one that only matches a foreign original ("Hamilton" the film, not the
	// Swedish series TMDb calls Agent Hamilton)
	const preferShown = (items: T[]) => {
		const shown = items.filter((item) => [item.title, item.name].some((name) => normalizeTitle(name) === wanted))
		return shown.length ? shown : items
	}
	let exact = preferShown(titled)
	const year = releaseYearOf(cardYear)
	const by = Number(BEGUN_BY.exec(cardYear ?? "")?.[1])
	if (by) {
		// the newest namesake that had begun by its latest season: Netflix's "Bad Boy" is the 2025 series, not 2010's
		const begun = titled.filter((item) => releaseYear(item) && releaseYear(item) <= by)
		const newest = Math.max(...begun.map(releaseYear))
		if (begun.length) exact = preferShown(begun.filter((item) => releaseYear(item) === newest))
	} else if (year) {
		const inYear = (item: T) => Math.abs(releaseYear(item) - Number(year)) <= 1
		// the card's year rules out the namesakes, before a foreign original is passed over for one; a title TMDb lists
		// with more words ("Marvel's Daredevil") still fits
		const sameYear = titled.filter(inYear)
		const longer = candidates.filter((item) => inYear(item) && hasAllWords(item, wanted))
		exact = sameYear.length ? preferShown(sameYear) : longer.length ? longer.slice(0, 1) : exact
	}
	// No exact title: TMDb's first result can be an unrated fan film or an unreleased show ("Cardboard Star Wars: A
	// New Hope" before Star Wars, the 2026 Harry Potter series before the film). Pass over an unrated first result only
	// for a rated one whose title shares most of its words with the card's, so a new release listed under another
	// title isn't swapped for something unrelated.
	if (!exact.length) {
		const first = candidates[0]
		if (!first || (first.vote_count ?? 0) > 0) return first
		return candidates.find((item) => (item.vote_count ?? 0) > 0 && sharesMostWords(item, wanted)) ?? first
	}
	const pick = exact.reduce((best, item) => (reach(item) > REMAKE_OVERRIDE_RATIO * reach(best) ? item : best))
	if (year) return pick
	// a far better known title that the card names without its subtitle, and that TMDb itself ranks higher, beats a
	// namesake ("DAHMER" is Netflix's series, not the 2002 film; "The Huntsman" stays the new film TMDb puts first)
	const subtitled = candidates
		.slice(0, candidates.indexOf(pick))
		.filter((item) => [item.title, item.name].some((name) => mainTitle(name) === wanted))
		.filter((item) => !by || (releaseYear(item) && releaseYear(item) <= by))
	return subtitled.reduce((best, item) => (reach(item) > SUBTITLE_OVERRIDE_RATIO * reach(best) ? item : best), pick)
}

// What services add to a title that TMDb doesn't have: trademark signs ("Spider-Man™") and a version tag in brackets,
// "Toy Story 5 (en Español)", "Undead Unluck (Eng)", "Night of the Living Dead (In Color)"
const VERSION_TAG =
	/\s*\((?:(?:english |eng |en )?(?:dub|dubbed|sub|subbed|subtitled)|eng|english|subtitulado|doblado|en espa[nñ]ol|in colou?r|colou?ri[sz]ed|shorts)\)\s*$/i
export const searchableTitle = (title: string) => title.replaceAll(/[™®©]/g, "").replace(VERSION_TAG, "").trim()
// a bracketed part at the end that may be a translation or a note rather than the title: "The Housemaid (La Sirvienta)"
export const withoutBrackets = (title: string) => title.replace(/\s*\([^()]*\)\s*$/, "").trim()
// a film series' own title before its film's: "Bokuai Kimiai Movie: To Every You I've Loved Before"
export const filmOfSeries = (title: string) => /\bMovie:\s+(.+)$/.exec(title)?.[1]

// A card labelled only "Season 1" (Prime lists seasons as their own cards) names no show, and searching TMDb for it
// matches whatever happens to be called "... Season 1".
const SEASON_ONLY = /^\s*(?:season|series|staffel|saison|temporada|stagione|seizoen|s)\s*-?\s*\d+\s*$/i
export function isSeasonOnlyTitle(title: string) {
	return SEASON_ONLY.test(title)
}

// Remembers which title each card was last checked for, so a card whose title has no rating isn't looked up and
// logged again on every tick. Prime recycles its cards, so a card showing a new title is checked again.
export class CheckedCards {
	private checked = new WeakMap<Element, { title: string; until: number }>()
	isChecked(card: Element, title: string, now = Date.now()) {
		const entry = this.checked.get(card)
		return !!entry && entry.title === title && entry.until > now
	}
	mark(card: Element, title: string, until = Number.POSITIVE_INFINITY) {
		this.checked.set(card, { title, until })
	}
	clear() {
		this.checked = new WeakMap()
	}
}
