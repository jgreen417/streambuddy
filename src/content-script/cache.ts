// Ratings already looked up, kept in local storage for up to three months so a title isn't looked up on every page
import { sendMessage } from "webext-bridge/content-script"
import { debugLog } from "@/utils/log"
import { getExternalRating, prefetchLetterboxd, searchTitle, type TitleIds } from "@/utils/lookup"
import { scoreOrder, type RatingSources } from "@/utils/rating-sources"
import type { FriendRating, RatingSource } from "@/utils/ratings"
import { settings } from "@/stores/settings"
import { locale, ratingSources } from "./settings"
import { overrideFor } from "./overrides"

export type MovieInfo = {
	id: number
	title: string
	score: number
	vote_count: number
	release_date: string
	media_type: string
	genres?: number[]
	poster_path: string | null
	date: string
	db: string
	// where the badge's number comes from; TMDb is only used when no site in the order has a rating
	source: RatingSource
	// the score stands in for the chosen site's, so the badge names where it's from
	fallback?: boolean
	rating?: number
	rating_count?: number
	rating_url?: string
	friends_rating?: number
	friends_count?: number
	friends?: FriendRating[]
	retryAfter?: number
	cacheVersion?: number
	// the poster-score settings this was looked up under (ratingSourcesKey)
	sources?: RatingSources
	// the title's IMDb id and the like, so a refresh or the hover card needn't ask TMDb for them again
	ids?: TitleIds
}
// bump when lookups change (and the seeded cacheVersion in e2e/visual/ratings.ts) so older entries (wrong matches, fallbacks saved during an outage) are refetched once
const CACHE_VERSION = 5
// cached under the current lookup rules and the current choice of sources
export const isCacheCurrent = (entry: MovieInfo | undefined) =>
	!entry?.retryAfter && entry?.cacheVersion === CACHE_VERSION && entry.sources === ratingSources()

// the cache dates entries by day (UTC)
export const today = () => new Date().toISOString().split("T")[0]
export function getDiffInDays(firstDate: string, secondDate: Date) {
	if (!firstDate || !secondDate) return 31
	return Math.round(Math.abs(new Date(secondDate).getTime() - new Date(firstDate).getTime()) / (1000 * 60 * 60 * 24))
}
// a rating this old is still drawn, then looked up again in the background (scan.ts)
export const REFRESH_DAYS = 30
// a rating not seen for this long is dropped, so the cache doesn't fill with titles that left the services
export const GCdiff = 90

type DBCacheType = {
	[title: string]: MovieInfo
}
let DBCache: DBCacheType = {}
export const cached = (title: string): MovieInfo | undefined => DBCache[title]

export async function loadCache() {
	const result = await browser.storage.local.get("DBCache")
	DBCache = result?.DBCache as DBCacheType
	if (typeof DBCache !== "object") {
		debugLog("DBCache not found, creating new one", DBCache)
		// best effort: a full or failing storage still leaves ratings running on the in-memory cache
		await browser.storage.local.set({ DBCache: {} }).catch(console.error)
		DBCache = {}
	}
	if (getDiffInDays(settings.value.General.GCdate, new Date()) >= REFRESH_DAYS) garbageCollection()

	browser.storage.onChanged.addListener(function (changes, areaName) {
		if (areaName === "local" && changes?.DBCache) DBCache = (changes.DBCache.newValue as DBCacheType | undefined) ?? {}
	})
}
// set DB Cache if cache size under 5MB
async function setDBCache() {
	const size = new TextEncoder().encode(JSON.stringify(DBCache)).length
	const kiloBytes = size / 1024
	const megaBytes = kiloBytes / 1024
	if (megaBytes < 5) {
		debugLog("updateDBCache size:", megaBytes.toFixed(4) + " MB")
		await browser.storage.local.set({ DBCache })
	} else {
		debugLog("DBCache cleared", megaBytes)
		DBCache = {}
		await browser.storage.local.set({ DBCache })
	}
}
let cacheSaveTimer: ReturnType<typeof setTimeout> | undefined
export function scheduleCacheSave() {
	cacheSaveTimer ??= setTimeout(() => {
		cacheSaveTimer = undefined
		setDBCache()
	}, 3000)
}

async function garbageCollection() {
	// clear every rating older than GCdiff days
	// clear every rating where db != tmdb
	debugLog("garbageCollection started, deleting old ratings:")
	const keys = Object.keys(DBCache)
	for (const key of keys) {
		if (getDiffInDays(DBCache[key].date, new Date()) >= GCdiff || DBCache[key].db != "tmdb") {
			debugLog(DBCache[key].date, key)
			delete DBCache[key]
		}
	}
	settings.value.General.GCdate = today()
	setDBCache()
}

// The parts of a TMDb search result or details response that a lookup needs.
type MovieMatch = {
	id: number
	media_type?: string
	title?: string
	original_title?: string
	name?: string
	original_name?: string
	vote_average: number
	vote_count: number
	release_date?: string
	first_air_date?: string
	poster_path: string | null
	// search results carry ids; a title's details (a corrected match) carry { id, name } instead
	genre_ids?: number[]
	genres?: { id: number }[]
}

async function compileMovie(
	match: MovieMatch,
	mediaType: string,
	title: string,
	sources: RatingSources,
	friends: boolean,
): Promise<MovieInfo> {
	const release = match.release_date || match.first_air_date || ""
	const name = match.title || match.original_title || match.name || match.original_name || title
	const earlier = DBCache[title]
	// a missing IMDb id is asked for again, TMDb may have it by now
	const ids =
		earlier?.id === match.id && earlier.media_type === mediaType && earlier.ids?.imdbId ? earlier.ids : undefined
	const external = await getExternalRating(
		{ tmdbId: match.id, mediaType, title, name, year: Number(release.slice(0, 4)) || null, ids },
		sources,
		friends,
	)
	return {
		id: match.id,
		media_type: mediaType,
		score: match.vote_average,
		vote_count: match.vote_count,
		genres: (match.genre_ids ?? match.genres?.map(({ id }) => id))?.slice(0, 2),
		release_date: release,
		title: name,
		poster_path: match.poster_path ?? null,
		date: today(),
		db: "tmdb",
		source: external.rating?.source ?? "tmdb",
		fallback: external.fallback || undefined,
		rating: external.rating?.rating,
		rating_count: external.rating?.rating_count,
		rating_url: external.rating?.url,
		friends_rating: external.rating?.friends_rating,
		friends_count: external.rating?.friends_count,
		friends: external.rating?.friends,
		cacheVersion: CACHE_VERSION,
		retryAfter: external.transient ? Date.now() + 30_000 : undefined,
		sources,
		ids: external.ids,
	}
}

export function deleteCached(title: string) {
	if (!(title in DBCache)) return
	delete DBCache[title]
	scheduleCacheSave()
}

export async function lookupMovieInfo(
	title: string,
	media_type: string | null,
	year: string | null,
	sources: RatingSources = ratingSources(),
): Promise<MovieInfo | null> {
	const friends = settings.value.General.friendsRatings
	// a title the viewer corrected: ask TMDb for that exact id instead of searching again
	const override = overrideFor(title)
	if (override) {
		const details = (await sendMessage(
			"fetch",
			{
				url: `https://api.themoviedb.org/3/${override.media_type}/${override.id}?language=${locale()}`,
				type: "tmdb",
			},
			"background",
		)) as (MovieMatch & { error?: string }) | null
		if (!details || details.error) return null
		const compiledData = await compileMovie(
			{ ...details, id: override.id, media_type: override.media_type },
			override.media_type,
			title,
			sources,
			friends,
		)
		// a temporary Letterboxd/IMDb failure must not pin the corrected title to the fallback for a month
		if (!compiledData.retryAfter) {
			DBCache[title] = compiledData
			scheduleCacheSave()
		}
		return compiledData
	}
	if (media_type !== "tv" && scoreOrder(sources, "movie")[0] === "letterboxd") prefetchLetterboxd(title, friends)
	// no match, or TMDb unreachable: show nothing and leave the title uncached so the next visit retries
	const movie = await searchTitle(title, media_type, year, locale())
	if (!movie) return null
	const resolvedMediaType = media_type ?? movie.media_type
	const compiledData = await compileMovie(movie, resolvedMediaType, title, sources, friends)
	// a temporary Letterboxd/IMDb failure must not pin this title to the fallback for a month
	if (!compiledData.retryAfter) {
		DBCache[title] = compiledData
		scheduleCacheSave()
	}
	return compiledData
}
