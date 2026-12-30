// Everything that differs between the places a score comes from: its scale, where its colour bands fall, and what
// it's called. Anything that colours, ranks, normalises or labels a score reads it from here.
import { scoreScale } from "@/design/tokens"
import type { RatingSource } from "./ratings"
import type { PosterSource, settingsType } from "@/stores/storeTypes"

type SourceDescriptor = {
	name: string
	// what the badge says when this score stands in for the chosen one
	short: string
	// what the credits pill calls this source's number
	scoreLabel: string
	max: number
	// Band edges picked so each colour covers a similar share of what's actually streaming
	// (popular titles on UK Netflix, Prime and HBO Max, Oct 2026): roughly 13/23/24/25/15%.
	bands: number[]
	// the scores the lowest- and highest-rated popular titles get, for ranking scores from different sources together
	floor: number
	ceiling: number
}

// Letterboxd films: median 3.3, only 15% reach 4.0. IMDb TV runs much higher: median 8.0.
const IMDB_BANDS = [7, 7.7, 8.2, 8.6]
export const RATING_SOURCES: Record<RatingSource, SourceDescriptor> = {
	letterboxd: {
		name: "Letterboxd",
		short: "Letterboxd",
		scoreLabel: "Letterboxd average",
		max: 5,
		bands: [2.5, 3, 3.5, 4],
		floor: 1,
		ceiling: 4.7,
	},
	imdb: {
		name: "IMDb",
		short: "IMDb",
		scoreLabel: "IMDb rating",
		max: 10,
		bands: IMDB_BANDS,
		floor: 5.5,
		ceiling: 9.5,
	},
	// The Tomatometer is the share of critics who liked it, so it piles up at both ends: popular streaming titles
	// sit mostly above 80, with a long tail of rotten ones. The bands are set wider at the top to keep five steps.
	rottentomatoes: {
		name: "Rotten Tomatoes",
		short: "RT",
		scoreLabel: "Tomatometer",
		max: 100,
		bands: [50, 70, 82, 92],
		floor: 15,
		ceiling: 99,
	},
	metacritic: {
		name: "Metacritic",
		short: "Metacritic",
		scoreLabel: "Metascore",
		max: 100,
		bands: [50, 60, 70, 80],
		floor: 35,
		ceiling: 92,
	},
	// TMDb is only the fallback, and out of 10 like IMDb, so it's coloured on IMDb's scale
	tmdb: {
		name: "TMDb",
		short: "TMDb",
		scoreLabel: "TMDb rating",
		max: 10,
		bands: IMDB_BANDS,
		floor: 5.5,
		ceiling: 9.5,
	},
}
// asked for only when someone turns Rotten Tomatoes on, so updating doesn't make everyone approve a new site
export const ROTTEN_TOMATOES_ORIGIN = "https://www.rottentomatoes.com/*"
export const formatScore = (source: RatingSource, rating: number) =>
	RATING_SOURCES[source].max === 100
		? `${Math.round(rating)}${source === "rottentomatoes" ? "%" : ""}`
		: rating.toFixed(1)

type ScoreSettings = Pick<
	settingsType["General"],
	"filmScore" | "seriesScore" | "miniseriesLetterboxd" | "rottenTomatoes"
>
// The poster-score settings as one string. A cached rating remembers the string it was looked up under, so changing
// any of them looks titles up again.
export type RatingSources = string
export const ratingSourcesKey = (general: ScoreSettings): RatingSources =>
	[
		general.filmScore,
		general.seriesScore,
		general.miniseriesLetterboxd ? "mini" : "",
		general.rottenTomatoes ? "rt" : "",
	].join("|")
function parseKey(sources: RatingSources) {
	const [film, series, mini, rt] = sources.split("|")
	return {
		film: film as PosterSource,
		series: series as PosterSource,
		miniseries: mini === "mini",
		rottenTomatoes: rt === "rt",
	}
}
type ExternalSource = Exclude<RatingSource, "tmdb">
// The sites asked for a title's poster score, in order. The chosen one leads; Letterboxd then IMDb fill in when it
// has none (critics' scores never do), and TMDb's own score comes last. A limited series Letterboxd lists leads with
// Letterboxd when that switch is on. Picking TMDb skips the rest.
export function scoreOrder(sources: RatingSources, mediaType: string, miniseries = false): ExternalSource[] {
	const { film, series, miniseries: useLetterboxd, rottenTomatoes } = parseKey(sources)
	const chosen = mediaType === "tv" ? series : film
	if (chosen === "tmdb") return []
	const order: ExternalSource[] =
		mediaType === "tv"
			? [...(useLetterboxd && miniseries ? (["letterboxd"] as const) : []), chosen, "imdb"]
			: [chosen, "letterboxd", "imdb"]
	return order.filter((source, i) => order.indexOf(source) === i && (source !== "rottentomatoes" || rottenTomatoes))
}
// whether a score is the one asked for, or a stand-in that the badge should name
export function isFallback(sources: RatingSources, mediaType: string, source: RatingSource) {
	const { film, series, miniseries } = parseKey(sources)
	const chosen = mediaType === "tv" ? series : film
	return source !== chosen && !(mediaType === "tv" && miniseries && source === "letterboxd")
}
// 0 means "not rated yet" on Letterboxd, IMDb and TMDb, but a 0% Tomatometer or a Metascore of 0 is a real score
export const hasScore = (source: RatingSource, rating: number | null | undefined): rating is number =>
	rating != null && (rating > 0 || RATING_SOURCES[source].max === 100)
// whether badges lead with Letterboxd, so the friends settings know if they apply: friends' ratings come with a
// Letterboxd score, which otherwise shows only as a fill-in
export const letterboxdInUse = (sources: RatingSources) =>
	scoreOrder(sources, "movie")[0] === "letterboxd" || scoreOrder(sources, "tv", true)[0] === "letterboxd"

// red, orange, yellow, light green, green (src/design/tokens.ts)
export const SCORE_COLORS = scoreScale
// 0 = red ... 4 = green
export function getScoreBand(source: RatingSource, rating: number): number {
	const { bands } = RATING_SOURCES[source]
	const band = bands.findIndex((edge) => rating < edge)
	return band == -1 ? bands.length : band
}
export function getScoreColor(source: RatingSource, rating: number): string {
	return SCORE_COLORS[getScoreBand(source, rating)]
}

// on a 0-10 scale, so scores from every source can be compared against one cut-off
export const normalizeScore = (source: RatingSource, rating: number) => (rating * 10) / RATING_SOURCES[source].max

// Rough percentile among popular streaming titles, so Letterboxd (/5) and IMDb (/10) can be ranked together:
// the share of titles below each band edge, and straight lines between them.
const BAND_PERCENTILES = [13, 36, 60, 85]
export function getRatingPercentile(source: RatingSource, rating: number): number {
	const { bands, floor, ceiling } = RATING_SOURCES[source]
	const anchors = [[floor, 0], ...bands.map((edge, i) => [edge, BAND_PERCENTILES[i]]), [ceiling, 100]]
	if (rating <= anchors[0][0]) return 0
	for (let i = 1; i < anchors.length; i++) {
		const [x0, y0] = anchors[i - 1]
		const [x1, y1] = anchors[i]
		if (rating <= x1) return y0 + ((rating - x0) / (x1 - x0)) * (y1 - y0)
	}
	return 100
}
