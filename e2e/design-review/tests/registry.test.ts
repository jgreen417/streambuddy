// Registry contract: unique stable ids, valid scopes/services/viewports, OR-within/AND-between filtering, explicit
// empty/unknown selections, and baseline compatibility checks.
import { describe, expect, it } from "vitest"
import { EXIT_INVALID, ReviewError } from "../model"
import { allScenarios, parseList, scenarioKnown, scenarioViewportKnown, selectScenarios } from "../registry"

describe("scenario registry", () => {
	it("loads and validates every scope module", () => {
		const scenarios = allScenarios()
		expect(scenarios.length).toBeGreaterThanOrEqual(20)
		const ids = new Set(scenarios.map((scenario) => scenario.id))
		expect(ids.size).toBe(scenarios.length)
		for (const scenario of scenarios) {
			expect(scenario.id.split(".").includes(scenario.scope)).toBe(true)
			expect(scenario.viewports.length).toBeGreaterThan(0)
			expect(scenario.description.length).toBeGreaterThan(10)
			expect(typeof scenario.assertReady).toBe("function")
			expect(typeof scenario.captureTarget).toBe("function")
		}
	})

	it("contains the milestone scenario as an inspector scenario", () => {
		const scenario = allScenarios().find((entry) => entry.id === "netflix.inspector.film.friends")
		expect(scenario).toBeDefined()
		expect(scenario!.scope).toBe("inspector")
		expect(scenario!.service).toBe("netflix")
		expect(scenarioKnown("netflix.inspector.film.friends", scenario!.version)).toBe(true)
		expect(scenarioKnown("netflix.inspector.film.friends", scenario!.version + 1)).toBe(false)
	})

	it("filters OR within a list and AND between lists", () => {
		const inspector = selectScenarios({ scopes: ["inspector"] })
		expect(inspector.length).toBeGreaterThan(0)
		expect(inspector.every((entry) => entry.scenario.scope === "inspector")).toBe(true)

		const both = selectScenarios({ scopes: ["inspector", "badges"] })
		expect(both.length).toBeGreaterThanOrEqual(inspector.length)
		expect(both.some((entry) => entry.scenario.scope === "badges")).toBe(true)

		const netflix = selectScenarios({ scopes: ["badges", "inspector"], services: ["netflix"] })
		expect(netflix.every((entry) => entry.scenario.service === "netflix")).toBe(true)

		const narrowed = selectScenarios({ scenarioIds: ["netflix.inspector.film.friends"] })
		expect(narrowed).toHaveLength(1)
		expect(narrowed[0].viewports).toEqual(["desktop"])
	})

	it("intersects viewport filters with the scenario's own viewports", () => {
		const selected = selectScenarios({ scopes: ["inspector"], viewports: ["narrow"] })
		expect(selected.length).toBeGreaterThan(0)
		for (const entry of selected) expect(entry.viewports.every((viewport) => viewport === "narrow")).toBe(true)
		expect(selected.some((entry) => entry.scenario.id === "netflix.inspector.viewport.left")).toBe(true)
	})

	it("rejects unknown and empty selections with exit code 2", () => {
		for (const run of [
			() => selectScenarios({ scenarioIds: ["nope.nope.nope"] }),
			() => selectScenarios({ scopes: ["inspector"], services: ["chrome"] }),
			() => selectScenarios({ scenarioIds: ["netflix.inspector.film.friends"], viewports: ["mobile"] }),
		]) {
			try {
				run()
				throw new Error("expected the selection to fail")
			} catch (error) {
				expect(error).toBeInstanceOf(ReviewError)
				expect((error as ReviewError).exitCode).toBe(EXIT_INVALID)
			}
		}
	})

	it("validates viewport/scenario compatibility for baselines", () => {
		const milestone = allScenarios().find((entry) => entry.id === "netflix.inspector.film.friends")!
		expect(scenarioViewportKnown(milestone.id, "desktop")).toBe(true)
		expect(scenarioViewportKnown(milestone.id, "mobile")).toBe(false)
		expect(scenarioViewportKnown("nope", "desktop")).toBe(false)
	})

	it("parses comma lists strictly", () => {
		expect(parseList("badges,inspector", ["badges", "inspector"], "scope")).toEqual(["badges", "inspector"])
		expect(parseList(undefined, ["badges"], "scope")).toBeUndefined()
		expect(() => parseList("badges,nope", ["badges"], "scope")).toThrow(ReviewError)
	})
})
