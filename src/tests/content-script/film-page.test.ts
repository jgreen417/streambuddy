import { describe, expect, it } from "vitest"
import { filmFacts } from "../../content-script/film-page"

const SHOW = {
	episode_run_time: [50],
	seasons: [
		{ season_number: 0, episode_count: 4, vote_average: 0 },
		{ season_number: 1, episode_count: 8, vote_average: 8.6 },
		{ season_number: 2, episode_count: 10, vote_average: 8.9 },
		{ season_number: 3, episode_count: 10, vote_average: 7.4 },
	],
}

describe("the hover card's film page", () => {
	it("counts what's left of a show from the episode being watched, leaving out the specials", () => {
		expect(filmFacts(SHOW, true, { season: 2, episode: 3, at: 0 }).progress).toEqual({
			at: "Up to S2 E3",
			rest: "17 episodes left · 14h 10m",
		})
		expect(filmFacts(SHOW, true, { season: 3, episode: 10, at: 0 }).progress?.rest).toBe("Last episode")
	})
	it("reads the seasons' ratings as an arc, and leaves it out while a season is unrated", () => {
		const facts = filmFacts(SHOW, true)
		expect(facts.arc).toEqual([8.6, 8.9, 7.4])
		expect(facts.verdict).toBe("Peaks in season 2")
		expect(facts.length).toBe("3 seasons")
		const unrated = { seasons: [...SHOW.seasons, { season_number: 4, episode_count: 8, vote_average: 0 }] }
		expect(filmFacts(unrated, true).arc).toBeUndefined()
	})
})
