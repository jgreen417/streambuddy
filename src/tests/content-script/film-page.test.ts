import { describe, expect, it } from "vitest"
import { filmFacts } from "../../content-script/film-page"
import { progressKey } from "../../utils/show-progress"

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
		expect(filmFacts(SHOW, true, { season: 3, episode: 10, at: 0 }).progress?.rest).toBe("All caught up")
	})
	it("counts only episodes that have aired, and says nothing when the player's numbering doesn't fit TMDb's", () => {
		const airing = { ...SHOW, last_episode_to_air: { season_number: 3, episode_number: 4 } }
		expect(filmFacts(airing, true, { season: 3, episode: 4, at: 0 }).progress?.rest).toBe("All caught up")
		expect(filmFacts(airing, true, { season: 2, episode: 10, at: 0 }).progress?.rest).toBe("4 episodes left · 3h 20m")
		expect(filmFacts(SHOW, true, { season: 2, episode: 30, at: 0 }).progress).toBeUndefined()
		expect(filmFacts(SHOW, true, { season: 5, episode: 1, at: 0 }).progress).toBeUndefined()
	})
	it("says how many seasons a show has, leaving out the specials", () => {
		expect(filmFacts(SHOW, true).length).toBe("3 seasons")
	})
})

describe("saved progress", () => {
	it("matches a show's name across accents and punctuation, but keeps marks that make other letters apart", () => {
		expect(progressKey("Pokémon: Horizons")).toBe(progressKey("pokemon horizons"))
		expect(progressKey("が")).not.toBe(progressKey("か"))
		expect(progressKey("कला")).not.toBe(progressKey("काली"))
		expect(progressKey("कला")).not.toBe(progressKey("कली"))
		expect(progressKey("क")).not.toBe(progressKey("का"))
		expect(progressKey("進撃の巨人")).toBe("進撃の巨人")
		expect(progressKey("❤️")).toBe("")
	})
})
