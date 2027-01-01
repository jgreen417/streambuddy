// What the hover card says about a title beyond its scores: a still, its length, who made it and who's in it, and for
// a show how its seasons were rated and how much of it is left. One TMDb request per title, asked for while the
// pointer rests on the badge and kept for the rest of the visit.
import { sendMessage } from "webext-bridge/content-script"
import { showProgress, type ShowProgress } from "@/utils/show-progress"
import type { MovieInfo } from "./cache"

type Person = { name?: string; job?: string }
export type TitleDetails = {
	runtime?: number | null
	episode_run_time?: number[]
	backdrop_path?: string | null
	number_of_seasons?: number
	seasons?: Array<{ season_number?: number; episode_count?: number; vote_average?: number }>
	created_by?: Person[]
	last_episode_to_air?: { runtime?: number | null } | null
	credits?: { cast?: Person[]; crew?: Person[] }
}

export type FilmFacts = {
	still?: string
	// "1h 46m" for a film, "3 seasons" for a show
	length?: string
	// "Celine Song" or "Created by Phoebe Waller-Bridge", then the leads
	makers?: string
	cast?: string
	// each season's average rating, for a show with at least two rated seasons
	arc?: number[]
	verdict?: string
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

function verdictFor(arc: number[]) {
	const best = arc.indexOf(Math.max(...arc))
	if (Math.max(...arc) - Math.min(...arc) < 0.5) return "Steady all the way through"
	if (best === arc.length - 1) return "Gets better as it goes"
	if (best === 0) return "Strongest early on"
	return `Peaks in season ${best + 1}`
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
	facts.cast = names(details.credits?.cast, CAST_SHOWN) || undefined
	if (!series) {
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
	// specials (season 0) aren't part of the run
	const seasons = (details.seasons ?? []).filter((season) => season.season_number && season.episode_count)
	const count = details.number_of_seasons ?? seasons.length
	if (count) facts.length = `${count} ${count === 1 ? "season" : "seasons"}`
	const arc = seasons.map((season) => season.vote_average ?? 0)
	if (arc.length >= 2 && arc.every((score) => score > 0)) {
		facts.arc = arc.map((score) => Math.round(score * 10) / 10)
		facts.verdict = verdictFor(facts.arc)
	}
	if (progress) {
		const left = seasons.reduce((sum, season) => {
			const number = season.season_number!
			if (number < progress.season) return sum
			return (
				sum +
				(number === progress.season ? Math.max(0, season.episode_count! - progress.episode) : season.episode_count!)
			)
		}, 0)
		const runtime = details.episode_run_time?.[0] ?? details.last_episode_to_air?.runtime ?? 0
		const rest = left
			? [`${left} ${left === 1 ? "episode" : "episodes"} left`, runtime ? duration(left * runtime) : ""]
			: ["Last episode"]
		facts.progress = { at: `Up to S${progress.season} E${progress.episode}`, rest: rest.filter(Boolean).join(" · ") }
	}
	return facts
}

const detailsCache = new Map<string, Promise<FilmFacts | null>>()
// settled answers, so a card opening again draws them straight away instead of waiting a frame on the promise
export const settledFacts = new Map<string, FilmFacts>()
export const factsKey = (data: MovieInfo) => `${data.media_type}|${data.id}`

export function loadFilmFacts(data: MovieInfo): Promise<FilmFacts | null> {
	if (!data.id || (data.media_type !== "movie" && data.media_type !== "tv")) return Promise.resolve(null)
	const series = data.media_type === "tv"
	const key = factsKey(data)
	let pending = detailsCache.get(key)
	if (!pending) {
		pending = Promise.all([
			sendMessage(
				"fetch",
				{
					url: `https://api.themoviedb.org/3/${data.media_type}/${data.id}?append_to_response=credits&language=en-US`,
					type: "tmdb",
				},
				"background",
			),
			series ? showProgress(data.title) : undefined,
		])
			.then(([details, progress]) => {
				if (!details || typeof details !== "object" || "error" in details) return null
				const facts = filmFacts(details as TitleDetails, series, progress)
				settledFacts.set(key, facts)
				return facts
			})
			.catch(() => null)
			.then((facts) => {
				// a failed lookup is tried again next time rather than remembered
				if (!facts) detailsCache.delete(key)
				return facts
			})
		detailsCache.set(key, pending)
	}
	return pending
}
