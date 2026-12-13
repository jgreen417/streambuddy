// Fictional ratings profiles for the visual lab. The seeded rating cache is rewritten so every title lands at the
// top or bottom of the colour scale ("high" / "low"), or is left exactly as the fixture pages authored it ("mixed"),
// so a developer can see how the badges look across the whole range without any live lookup.
import type { Seed } from "../../e2e/visual/ratings"
import { RATINGS_PROFILES, type RatingsProfile } from "./model"

/** The profiles the panel offers. Same list as the shared model, re-exported for convenience. */
export const PROFILES = RATINGS_PROFILES

type Targets = {
	/** Your own Letterboxd rating (letterboxd seeds). */
	letterboxdRating: number
	/** Your own IMDb rating (imdb seeds). */
	imdbRating: number
	/** The TMDb score and vote count (tmdb seeds). */
	tmdbScore: number
	tmdbVotes: number
	/** Every friend's rating on a letterboxd seed. */
	friendRating: number
}

const TARGETS: Record<Exclude<RatingsProfile, "mixed">, Targets> = {
	high: { letterboxdRating: 4.5, imdbRating: 9, tmdbScore: 9, tmdbVotes: 5000, friendRating: 4.5 },
	low: { letterboxdRating: 1.5, imdbRating: 4, tmdbScore: 3, tmdbVotes: 40, friendRating: 1.5 },
}

/** One seed rewritten for a profile; the input seed is never mutated. */
function applyToSeed(seed: Seed, targets: Targets): Seed {
	const next: Seed = { ...seed }
	if (seed.source === "letterboxd") next.rating = targets.letterboxdRating
	else if (seed.source === "imdb") next.rating = targets.imdbRating
	else if (seed.source === "tmdb") {
		next.score = targets.tmdbScore
		next.votes = targets.tmdbVotes
	}
	if (seed.friends) next.friends = seed.friends.map((friend) => ({ ...friend, rating: targets.friendRating }))
	return next
}

/**
 * Applies a ratings profile to a seeded rating cache.
 *
 * "mixed" returns a new object with the same seed values (a shallow clone of the input); "high" and "low" return a
 * new object whose seeds are rewritten per source, leaving every other key (media, friendsCount, ...) in place.
 */
export function applyProfile(seeds: Record<string, Seed>, profile: RatingsProfile): Record<string, Seed> {
	if (profile === "mixed") return { ...seeds }
	const targets = TARGETS[profile]
	return Object.fromEntries(Object.entries(seeds).map(([title, seed]) => [title, applyToSeed(seed, targets)]))
}
