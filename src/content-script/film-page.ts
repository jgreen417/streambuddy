// What the hover card says about a title beyond its scores: a still, its length, who made it and who's in it, and for
// a show how much of it is left. One TMDb request per title, asked for when the pointer reaches the badge (like its
// other scores) and kept for the rest of the visit; what's left of a show is worked out afresh each time it opens.
import { sendMessage } from "webext-bridge/content-script"
import { showProgress, type ShowProgress } from "@/utils/show-progress"
import type { MovieInfo } from "./cache"

type Person = { name?: string; job?: string }
export type TitleDetails = {
	runtime?: number | null
	episode_run_time?: number[]
	backdrop_path?: string | null
	number_of_seasons?: number
	seasons?: Array<{ season_number?: number; episode_count?: number }>
	created_by?: Person[]
	last_episode_to_air?: { runtime?: number | null; season_number?: number; episode_number?: number } | null
	credits?: { cast?: Person[]; crew?: Person[] }
}

export type FilmFacts = {
	still?: string
	// "1h 46m" for a film, "3 seasons" for a show
	length?: string
	// "Celine Song" or "Created by Phoebe Waller-Bridge", then the leads
	makers?: string
	cast?: string
	// "Up to S2 E3 · 14 episodes left · 11h 40m", once streamBuddy has seen the viewer watch it
	progress?: { at: string; rest: string }
}

const STILL_SIZE = "w780"
const CAST_SHOWN = 2

export const duration = (minutes: number) => {
	const hours = Math.floor(minutes / 60)
	const rest = Math.round(minutes % 60)
	return hours ? (rest ? `${hours}h ${rest}m` : `${hours}h`) : `${rest}m`
}

export function filmFacts(details: TitleDetails, series: boolean, progress?: ShowProgress): FilmFacts {
	const names = (people: Person[] | undefined, count: number) =>
		(people ?? [])
			.map((person) => person.name)
			.filter(Boolean)
			.slice(0, count)
			.join(", ")
	const facts: FilmFacts = {}
	if (details.backdrop_path) facts.still = `https://image.tmdb.org/t/p/${STILL_SIZE}${details.backdrop_path}`
	if (!series) {
		facts.cast = names(details.credits?.cast, CAST_SHOWN) || undefined
		if (details.runtime) facts.length = duration(details.runtime)
		facts.makers =
			names(
				details.credits?.crew?.filter((person) => person.job === "Director"),
				2,
			) || undefined
		return facts
	}
	const creators = names(details.created_by, 2)
	if (creators) facts.makers = `Created by ${creators}`
	// creators who also star (South Park) are named once
	const makers = new Set(details.created_by?.map((person) => person.name))
	facts.cast =
		names(
			details.credits?.cast?.filter((person) => !makers.has(person.name)),
			CAST_SHOWN,
		) || undefined
	// specials (season 0) aren't part of the run
	const seasons = (details.seasons ?? []).filter((season) => season.season_number && season.episode_count)
	const count = details.number_of_seasons ?? seasons.length
	if (count) facts.length = `${count} ${count === 1 ? "season" : "seasons"}`
	// only what has aired counts as left, so a viewer caught up on a weekly show isn't told of episodes to come
	const aired = details.last_episode_to_air
	const episodesOut = (season: { season_number?: number; episode_count?: number }) =>
		!aired?.season_number || season.season_number! < aired.season_number
			? season.episode_count!
			: season.season_number === aired.season_number
				? Math.min(season.episode_count!, aired.episode_number ?? season.episode_count!)
				: 0
	const current = seasons.find((season) => season.season_number === progress?.season)
	// a player that numbers episodes across seasons (E30 of a 12-episode season) can't be placed in TMDb's seasons
	if (progress && current && progress.episode <= current.episode_count!) {
		const left = seasons
			.filter((season) => season.season_number! >= progress.season)
			.reduce((sum, season) => sum + Math.max(0, episodesOut(season) - (season === current ? progress.episode : 0)), 0)
		const runtime = details.episode_run_time?.[0] ?? details.last_episode_to_air?.runtime ?? 0
		const rest = left
			? [`${left} ${left === 1 ? "episode" : "episodes"} left`, runtime ? duration(left * runtime) : ""]
			: ["All caught up"]
		facts.progress = { at: `Up to S${progress.season} E${progress.episode}`, rest: rest.filter(Boolean).join(" · ") }
	}
	return facts
}

const detailsCache = new Map<string, Promise<TitleDetails | null>>()
// settled answers, so a card opening again draws them straight away instead of waiting a frame on the promise
export const settledFacts = new Map<string, FilmFacts>()
export const factsKey = (data: MovieInfo) => `${data.media_type}|${data.id}`

async function fetchDetails(data: MovieInfo): Promise<TitleDetails | null> {
	const details = await sendMessage(
		"fetch",
		{
			url: `https://api.themoviedb.org/3/${data.media_type}/${data.id}?append_to_response=credits&language=en-US`,
			type: "tmdb",
		},
		"background",
	)
	return details && typeof details === "object" && !("error" in details) ? details : null
}
function loadDetails(data: MovieInfo): Promise<TitleDetails | null> {
	const key = factsKey(data)
	let pending = detailsCache.get(key)
	if (!pending) {
		pending = fetchDetails(data)
			.catch(() => null)
			.then((details) => {
				// a failed lookup is tried again next time rather than remembered
				if (!details) detailsCache.delete(key)
				return details
			})
		detailsCache.set(key, pending)
	}
	return pending
}

// cardTitle: the title as the streaming site wrote it, which is what its player saved the show's progress under
export async function loadFilmFacts(data: MovieInfo, cardTitle: string): Promise<FilmFacts | null> {
	if (!data.id || (data.media_type !== "movie" && data.media_type !== "tv")) return null
	const series = data.media_type === "tv"
	const [details, progress] = await Promise.all([
		loadDetails(data),
		series ? showProgress(data.title).then((found) => found ?? showProgress(cardTitle)) : undefined,
	])
	if (!details) return null
	const facts = filmFacts(details, series, progress)
	settledFacts.set(factsKey(data), facts)
	return facts
}
