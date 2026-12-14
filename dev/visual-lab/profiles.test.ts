import { describe, expect, it } from "vitest"
import type { Seed } from "../../e2e/visual/ratings"
import { applyProfile, PROFILES } from "./profiles"

// The same shapes e2e/visual/ratings.ts seeds: one title per source kind, plus friends on the Letterboxd ones.
const seeds = (): Record<string, Seed> => ({
	"Past Lives": {
		source: "letterboxd",
		rating: 3.94,
		media: "movie",
		friends: [
			{ name: "sam", rating: 4.2 },
			{ name: "alex", rating: 3.1 },
			{ name: "priya", rating: 2 },
		],
		friendsCount: 7,
	},
	Wednesday: { source: "imdb", rating: 8.1, media: "tv" },
	"Quiet Archive": { source: "tmdb", score: 6.4, votes: 12 },
	"Rebel Moon": { source: "letterboxd", rating: 2.05 },
})

describe("applyProfile", () => {
	it("lists the profiles the panel offers", () => {
		expect(PROFILES).toEqual(["mixed", "high", "low"])
	})

	it("returns a shallow clone with the same totals for the mixed profile", () => {
		const input = seeds()
		const mixed = applyProfile(input, "mixed")
		expect(mixed).not.toBe(input)
		expect(mixed).toEqual(input)
		// A shallow clone: the seed values themselves are kept as they were.
		expect(mixed["Past Lives"]).toBe(input["Past Lives"])
		const total = (profile: Record<string, Seed>) =>
			Object.values(profile).reduce((sum, seed) => sum + (seed.rating ?? seed.score ?? 0), 0)
		expect(total(mixed)).toBe(total(input))
	})

	it("pushes every source kind to the top of the scale for the high profile", () => {
		const input = seeds()
		const high = applyProfile(input, "high")

		expect(high["Past Lives"].source).toBe("letterboxd")
		expect(high["Past Lives"].rating).toBe(4.5)
		expect(high["Past Lives"].media).toBe("movie")
		expect(high["Past Lives"].friendsCount).toBe(7)
		expect(high["Rebel Moon"].rating).toBe(4.5)

		expect(high.Wednesday).toEqual({ source: "imdb", rating: 9, media: "tv" })

		expect(high["Quiet Archive"]).toEqual({ source: "tmdb", score: 9, votes: 5000 })
	})

	it("pushes every source kind to the bottom of the scale for the low profile", () => {
		const input = seeds()
		const low = applyProfile(input, "low")

		expect(low["Past Lives"].source).toBe("letterboxd")
		expect(low["Past Lives"].rating).toBe(1.5)
		expect(low["Past Lives"].media).toBe("movie")
		expect(low["Past Lives"].friendsCount).toBe(7)
		expect(low["Rebel Moon"].rating).toBe(1.5)

		expect(low.Wednesday).toEqual({ source: "imdb", rating: 4, media: "tv" })

		expect(low["Quiet Archive"]).toEqual({ source: "tmdb", score: 3, votes: 40 })
	})

	it("updates every friend's rating, when a seed has friends", () => {
		const input = seeds()

		const high = applyProfile(input, "high")
		expect(high["Past Lives"].friends).toEqual([
			{ name: "sam", rating: 4.5 },
			{ name: "alex", rating: 4.5 },
			{ name: "priya", rating: 4.5 },
		])
		expect(high["Past Lives"].friends).not.toBe(input["Past Lives"].friends)

		const low = applyProfile(input, "low")
		expect(low["Past Lives"].friends?.map((friend) => friend.rating)).toEqual([1.5, 1.5, 1.5])
		expect(low.Wednesday.friends).toBeUndefined()
	})

	it("leaves the input object and its seeds untouched", () => {
		const input = seeds()
		const before = structuredClone(input)

		applyProfile(input, "high")
		applyProfile(input, "low")

		expect(input).toEqual(before)
		expect(input["Past Lives"].rating).toBe(3.94)
		expect(input["Past Lives"].friends?.[0].rating).toBe(4.2)
	})

	it("works on an empty rating cache", () => {
		expect(applyProfile({}, "mixed")).toEqual({})
		expect(applyProfile({}, "high")).toEqual({})
		expect(applyProfile({}, "low")).toEqual({})
	})
})
