import { begunBy } from "./tmdb"

// What Netflix says of a title on its own card: whether it's a film or a show, and when. A film's releaseYear is its
// release; a show's is its latest season, so it only says the show had begun by then.
export type NetflixFacts = { mediaType: "movie" | "tv" | null; year: string | null }
export function readNetflixFacts(type: string | undefined, releaseYear: number | undefined): NetflixFacts {
	if (type === "movie") return { mediaType: "movie", year: releaseYear ? String(releaseYear) : null }
	if (type === "show") return { mediaType: "tv", year: releaseYear ? begunBy(releaseYear) : null }
	return { mediaType: null, year: null }
}
