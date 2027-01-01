// How a title gets its rating, from the content script's side: TMDb finds the title, then the sites in scoreOrder
// (rating-sources.ts) are asked in turn until one has a score. The fetches run in the background (see
// background/index.ts), which holds the API key and isn't blocked by CORS.
import { sendMessage } from "webext-bridge/content-script"
import { logLookupFailure } from "./log"
import { filmOfSeries, pickBestMatch, releaseYearOf, sameTitle, searchableTitle, withoutBrackets } from "./tmdb"
import { isLastEpisode, type PlayingEpisode } from "./series-finale"
import { hasScore, isFallback, scoreOrder, type RatingSources } from "./rating-sources"
import type { ExternalRating, ImdbEpisodeRating, ImdbScores, LetterboxdFilm } from "./ratings"
import type { LookupError } from "./messages"

export type TMDBMovie = {
	adult: boolean
	backdrop_path: string
	genre_ids: Array<number>
	id: number
	original_language: string
	original_title: string
	original_name: string
	overview: string
	popularity: number
	poster_path: string
	release_date: string
	first_air_date: string
	title: string
	name: string
	video: boolean
	vote_average: number
	vote_count: number
	media_type: string
}
type TMDBResponse = {
	page: number
	results: Array<TMDBMovie>
	total_pages: number
	total_results: number
}
type TvDetails = {
	name?: string
	seasons?: Array<{ season_number?: number; episode_count?: number }>
	// "Miniseries" for a limited series, as TMDb's contributors tag it
	type?: string
	external_ids?: { imdb_id?: string | null }
}

export const isLookupError = (result: unknown): result is LookupError =>
	!!result && typeof result === "object" && "error" in result

// TMDb's JSON for path (under /3/), or a LookupError when TMDb is unreachable or not set up
async function tmdb<T>(path: string): Promise<T | null | LookupError> {
	const data = await sendMessage("fetch", { url: `https://api.themoviedb.org/3/${path}`, type: "tmdb" }, "background")
	return data as T | null | LookupError
}

// a lookup takes the sources setting as it was when it started, so a change mid-lookup can't mislabel its result

// TMDb's search results for a title, people left out; null when TMDb is unreachable or not set up
async function search(title: string, mediaType: string | null, year: string | null, locale: string) {
	const query = `search/${mediaType ?? "multi"}?query=${encodeURIComponent(title)}&include_adult=false&language=${locale}&page=1`
	const released = releaseYearOf(year)
	let data = await tmdb<TMDBResponse>(released ? `${query}&year=${released}` : query)
	// a service's year can be a year off TMDb's (a festival run, a late release here): search again without it
	if (released && data && !isLookupError(data) && !data.results?.length) data = await tmdb<TMDBResponse>(query)
	if (!data || isLookupError(data)) return null
	return data.results?.filter((item) => item.media_type?.toLowerCase() !== "person") ?? []
}

// the best TMDb match for a card's title; null when there's none or TMDb is unreachable
export async function searchTitle(
	cardTitle: string,
	mediaType: string | null,
	year: string | null,
	locale: string,
): Promise<TMDBMovie | null> {
	const title = searchableTitle(cardTitle)
	const results = await search(title, mediaType, year, locale)
	if (results === null) return null
	if (results.length) {
		const movie = pickBestMatch(results, title, year)
		return movie?.id ? movie : null
	}
	// TMDb found nothing: try without what the card may have added to its title
	const bare = withoutBrackets(title)
	if (bare !== title) return searchTitle(bare, mediaType, year, locale)
	// looser searches, where only a title matching exactly counts: the film's own title in "Bokuai Kimiai Movie: To
	// Every You I've Loved Before", and a title without the "The" TMDb leaves off ("The Battle for Castle Itter")
	for (const name of [filmOfSeries(title), /^the\s/i.test(title) ? title.slice(4) : undefined]) {
		if (!name) continue
		const exact = (await search(name, mediaType, year, locale))?.filter((item) =>
			[item.title, item.name].some((found) => sameTitle(found, name)),
		)
		if (exact?.length) return pickBestMatch(exact, name, year)
	}
	return null
}

// start downloading the likely Letterboxd page while TMDb is searching; it's verified against TMDb's answer before use
export function prefetchLetterboxd(title: string, friends: boolean) {
	Promise.resolve(sendMessage("letterboxdPrefetch", { title, friends }, "background")).catch(() => {})
}

async function imdbIdFor(mediaType: string, tmdbId: number): Promise<string | null | LookupError> {
	const ids = await tmdb<{ imdb_id?: string }>(`${mediaType}/${tmdbId}/external_ids`)
	if (isLookupError(ids)) return ids
	return ids?.imdb_id || null
}
export type TitleIds = { imdbId: string | null; miniseries: boolean; englishTitle: string | null }
// a title's IMDb id, its English title (Rotten Tomatoes is searched in English), and for a show whether TMDb calls
// it a miniseries, in one request
async function titleIds(mediaType: string, tmdbId: number): Promise<TitleIds | LookupError> {
	const details = await tmdb<TvDetails & { title?: string }>(
		`${mediaType === "tv" ? "tv" : "movie"}/${tmdbId}?append_to_response=external_ids&language=en-US`,
	)
	if (isLookupError(details)) return details
	return {
		imdbId: details?.external_ids?.imdb_id || null,
		miniseries: mediaType === "tv" && details?.type === "Miniseries",
		englishTitle: details?.title || details?.name || null,
	}
}

// title: as the card wrote it (the Letterboxd guess is keyed by it); name: TMDb's, which other sites are searched by;
// ids: what an earlier lookup learned of the title (titleIds), which saves asking TMDb again
export type TitleRef = {
	tmdbId: number
	mediaType: string
	title: string
	name: string
	year: number | null
	ids?: TitleIds
}
// one score from one site, or null; a LookupError means the site failed for a moment
async function scoreFrom(
	source: ExternalRating["source"],
	ref: TitleRef,
	ids: () => Promise<TitleIds | LookupError>,
	imdb: () => Promise<ImdbScores | LookupError | null>,
	friends: boolean,
): Promise<ExternalRating | null | LookupError> {
	if (source === "letterboxd") {
		// Letterboxd's /tmdb/{id} only understands movie ids, a TV id would resolve to an unrelated film
		if (ref.mediaType === "movie")
			return sendMessage("letterboxdRating", { tmdbId: ref.tmdbId, friends, title: ref.title }, "background")
		const found = await ids()
		if (isLookupError(found)) return found
		return found.imdbId ? sendMessage("letterboxdSeries", { imdbId: found.imdbId, friends }, "background") : null
	}
	if (source === "rottentomatoes") {
		const found = await ids()
		if (isLookupError(found)) return found
		const title = found.englishTitle ?? ref.name
		return sendMessage("rottenTomatoes", { title, year: ref.year, mediaType: ref.mediaType }, "background")
	}
	const scores = await imdb()
	if (!scores || isLookupError(scores)) return scores
	return source === "imdb" ? scores.imdb : scores.metacritic
}
const once = <T>(load: () => Promise<T>) => {
	let pending: Promise<T> | undefined
	return () => (pending ??= load())
}

// transient: a provider failed for a moment, so the result mustn't be cached
export async function getExternalRating(
	ref: TitleRef,
	sources: RatingSources,
	friends: boolean,
): Promise<{ rating: ExternalRating | null; fallback: boolean; transient: boolean; ids?: TitleIds }> {
	let transient = false
	const { tmdbId, mediaType } = ref
	if (mediaType !== "movie" && mediaType !== "tv") return { rating: null, fallback: true, transient }
	let known = ref.ids
	try {
		const ids = once(async () => {
			if (known) return known
			const found = await titleIds(mediaType, tmdbId)
			if (!isLookupError(found)) known = found
			return found
		})
		const imdb = once(async () => {
			const found = await ids()
			if (isLookupError(found)) return found
			return found.imdbId ? sendMessage("imdbScores", { imdbId: found.imdbId }, "background") : null
		})
		// only a show TMDb calls a miniseries is looked up on Letterboxd
		const found = mediaType === "tv" ? await ids() : null
		if (found && isLookupError(found)) return { rating: null, fallback: true, transient: true }
		for (const source of scoreOrder(sources, mediaType, !!found?.miniseries)) {
			const rating = await scoreFrom(source, ref, ids, imdb, friends)
			if (isLookupError(rating)) transient = true
			else if (rating && hasScore(source, rating.rating)) {
				const partial = source === "letterboxd" && !!(rating as LetterboxdFilm).friends_unavailable
				return {
					rating,
					fallback: isFallback(sources, mediaType, source),
					transient: transient || partial,
					ids: known,
				}
			}
		}
		return { rating: null, fallback: isFallback(sources, mediaType, "tmdb"), transient, ids: known }
	} catch (error) {
		logLookupFailure("getExternalRating failed", error, tmdbId, mediaType)
		return { rating: null, fallback: true, transient: true }
	}
}

// Every score the hover card shows, besides the one already on the poster. Asked for only when the card opens.
// transient: a site failed for a moment, so the scores may be incomplete and shouldn't be kept
export type AllScores = Partial<Record<ExternalRating["source"], ExternalRating>>
export async function getAllScores(
	ref: TitleRef,
	known: ExternalRating["source"] | "tmdb",
): Promise<{ scores: AllScores; transient: boolean }> {
	if (ref.mediaType !== "movie" && ref.mediaType !== "tv") return { scores: {}, transient: false }
	const found = ref.ids ?? (await titleIds(ref.mediaType, ref.tmdbId))
	if (isLookupError(found)) return { scores: {}, transient: true }
	const [imdb, rt, letterboxd] = await Promise.all([
		found.imdbId ? sendMessage("imdbScores", { imdbId: found.imdbId }, "background") : null,
		sendMessage(
			"rottenTomatoes",
			{ title: found.englishTitle ?? ref.name, year: ref.year, mediaType: ref.mediaType },
			"background",
		),
		known === "letterboxd"
			? null
			: ref.mediaType === "tv" && found.miniseries && found.imdbId
				? sendMessage("letterboxdSeries", { imdbId: found.imdbId, friends: false }, "background")
				: ref.mediaType === "movie"
					? sendMessage("letterboxdRating", { tmdbId: ref.tmdbId, friends: false, title: ref.title }, "background")
					: null,
	])
	const scores: AllScores = {}
	const imdbScores = imdb && !isLookupError(imdb) ? imdb : null
	for (const rating of [letterboxd, imdbScores?.imdb, rt, imdbScores?.metacritic])
		if (rating && !isLookupError(rating) && hasScore(rating.source, rating.rating)) scores[rating.source] = rating
	return { scores, transient: [imdb, rt, letterboxd].some(isLookupError) }
}

// A show's last episode gets the pill when Letterboxd has a page for the show, which it only has for limited series.
// TMDb's episode counts decide, even on Netflix, which marks the newest episode of a weekly release as its last.
export async function findSeriesFinale(
	{ show, season, episode }: PlayingEpisode,
	friends: boolean,
	locale: string,
): Promise<{ match: TMDBMovie; letterboxd: LetterboxdFilm } | null> {
	const match = await searchTitle(show, "tv", null, locale)
	if (!match) return null
	const details = await tmdb<TvDetails>(`tv/${match.id}?append_to_response=external_ids`)
	if (!details || isLookupError(details) || !isLastEpisode(details.seasons, season, episode)) return null
	const imdbId = details.external_ids?.imdb_id
	if (!imdbId) return null
	const letterboxd = await sendMessage("letterboxdSeries", { imdbId, friends }, "background")
	if (!letterboxd || isLookupError(letterboxd)) return null
	return { match, letterboxd }
}

// IMDb's ratings for each episode of a season; throws when they can't be had
export async function fetchEpisodeRatings(
	show: { id: number; rating_url?: string },
	season: number,
): Promise<ImdbEpisodeRating[]> {
	let imdbId = show.rating_url?.match(/imdb\.com\/title\/(tt\d+)/)?.[1] ?? null
	if (!imdbId) {
		const found = await imdbIdFor("tv", show.id)
		imdbId = isLookupError(found) ? null : found
	}
	if (!imdbId) throw new Error("IMDb series unavailable")
	const result = await sendMessage("imdbEpisodes", { imdbId, season }, "background")
	if (!Array.isArray(result)) throw new Error("Episode ratings unavailable")
	return result
}
