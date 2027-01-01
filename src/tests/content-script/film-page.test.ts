import { describe, expect, it } from "vitest"
import { filmFacts } from "../../content-script/film-page"

const SHOW = {
	episode_run_time: [50],
	seasons: [
		{ season_number: 0, episode_count: 4 },
		{ season_number: 1, episode_count: 8 },
		{ season_number: 2, episode_count: 10 },
		{ season_number: 3, episode_count: 10 },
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
	it("says how many seasons a show has, leaving out the specials", () => {
		expect(filmFacts(SHOW, true).length).toBe("3 seasons")
	})
})
