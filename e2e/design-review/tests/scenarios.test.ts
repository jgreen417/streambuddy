// Structural checks for the scenario registry. The capture pipeline trusts these arrays completely (it drives every
// scenario the same way for both revisions), so a malformed entry has to fail here rather than halfway through a run.
import { describe, expect, it } from "vitest"
import { COMPONENTS } from "../components"
import { SCENARIO_SERVICES, SCOPES, VIEWPORT_NAMES, captureKey } from "../model"
import { BADGES_SCENARIOS } from "../scenarios/badges"
import { CREDITS_SCENARIOS } from "../scenarios/credits"
import { EPISODES_SCENARIOS } from "../scenarios/episodes"
import { PLAYBACK_SCENARIOS } from "../scenarios/playback"

const MODULES = [
	{ name: "badges", scenarios: BADGES_SCENARIOS },
	{ name: "episodes", scenarios: EPISODES_SCENARIOS },
	{ name: "playback", scenarios: PLAYBACK_SCENARIOS },
	{ name: "credits", scenarios: CREDITS_SCENARIOS },
]

const ALL = MODULES.flatMap((module) => module.scenarios)
const SITE_HOSTS: Record<string, string> = {
	netflix: "netflix.com",
	prime: "primevideo.com",
	max: "max.com",
}

const isNonEmptyString = (value: unknown): value is string => typeof value === "string" && value.trim().length > 0

const isFilledList = (value: unknown): value is string[] =>
	Array.isArray(value) && value.length > 0 && value.every(isNonEmptyString)

describe("design-review scenario registry", () => {
	it("exports a non-empty scenario list for every module", () => {
		for (const module of MODULES) expect(module.scenarios.length, module.name).toBeGreaterThan(0)
	})

	it("uses unique scenario ids", () => {
		const owners = new Map<string, string>()
		const duplicates: string[] = []
		for (const module of MODULES)
			for (const scenario of module.scenarios) {
				const owner = owners.get(scenario.id)
				if (owner) duplicates.push(`${scenario.id} (${owner} and ${module.name})`)
				owners.set(scenario.id, module.name)
			}
		expect(duplicates).toEqual([])
	})

	// The task's stable ids use two shapes: site scopes name the service first (netflix.badges.…), while the
	// component/credits scopes name the scope first (playback.notice.…, credits.prompt.…).
	it("starts every id with its scope (or its service and scope) and keeps the segments stable", () => {
		const problems: string[] = []
		for (const scenario of ALL) {
			const scoped = scenario.id.startsWith(`${scenario.scope}.`)
			const serviceScoped = scenario.id.startsWith(`${scenario.service}.${scenario.scope}.`)
			if (!scoped && !serviceScoped)
				problems.push(
					`${scenario.id}: want an id starting "${scenario.scope}." or "${scenario.service}.${scenario.scope}."`,
				)
			if (!scenario.id.split(".").every(isNonEmptyString)) problems.push(`${scenario.id}: id has an empty segment`)
		}
		expect(problems).toEqual([])
	})

	it("declares a valid scope, service and viewport list", () => {
		const problems: string[] = []
		for (const scenario of ALL) {
			if (!(SCOPES as readonly string[]).includes(scenario.scope))
				problems.push(`${scenario.id}: unknown scope "${scenario.scope}"`)
			if (!(SCENARIO_SERVICES as readonly string[]).includes(scenario.service))
				problems.push(`${scenario.id}: unknown service "${scenario.service}"`)
			if (scenario.viewports.length === 0) problems.push(`${scenario.id}: no viewports`)
			for (const viewport of scenario.viewports)
				if (!(VIEWPORT_NAMES as string[]).includes(viewport))
					problems.push(`${scenario.id}: unknown viewport "${viewport}"`)
		}
		expect(problems).toEqual([])
	})

	it("carries a version, description, tags and dependencies", () => {
		const problems: string[] = []
		for (const scenario of ALL) {
			if (!Number.isInteger(scenario.version) || scenario.version < 1)
				problems.push(`${scenario.id}: version ${scenario.version} is not a positive integer`)
			if (!isNonEmptyString(scenario.description)) problems.push(`${scenario.id}: no description`)
			if (!isFilledList(scenario.tags)) problems.push(`${scenario.id}: tags are empty`)
			if (!isFilledList(scenario.dependencies)) problems.push(`${scenario.id}: dependencies are empty`)
		}
		expect(problems).toEqual([])
	})

	it("has the capture hooks the driver calls and a well-formed open", () => {
		const problems: string[] = []
		for (const scenario of ALL) {
			if (typeof scenario.assertReady !== "function") problems.push(`${scenario.id}: assertReady is not a function`)
			if (typeof scenario.captureTarget !== "function") problems.push(`${scenario.id}: captureTarget is not a function`)
			if (scenario.measure !== undefined && typeof scenario.measure !== "function")
				problems.push(`${scenario.id}: measure is not a function`)
			if (scenario.verify !== undefined && typeof scenario.verify !== "function")
				problems.push(`${scenario.id}: verify is not a function`)
			const { open } = scenario
			if (open.kind === "component") {
				if (!Object.hasOwn(COMPONENTS, open.component))
					problems.push(`${scenario.id}: unknown component "${open.component}"`)
				if (scenario.service !== "chrome")
					problems.push(`${scenario.id}: component scenario claims service "${scenario.service}", want "chrome"`)
			} else if (open.kind === "site") {
				if (!isNonEmptyString(open.url)) problems.push(`${scenario.id}: site open has no url`)
			}
		}
		expect(problems).toEqual([])
	})

	it("opens the fixture host named by its service", () => {
		const problems: string[] = []
		for (const scenario of ALL) {
			const { open } = scenario
			if (open.kind !== "site") continue
			const wanted = SITE_HOSTS[scenario.service]
			if (!wanted) {
				problems.push(`${scenario.id}: site scenario service "${scenario.service}" has no fixture host`)
				continue
			}
			if (!new URL(open.url).hostname.endsWith(wanted))
				problems.push(`${scenario.id}: opens ${open.url}, want a ${wanted} page`)
		}
		expect(problems).toEqual([])
	})

	it("keeps seeded settings to the extension's General and Video groups", () => {
		const problems: string[] = []
		for (const scenario of ALL) {
			if (!scenario.settings) continue
			for (const group of Object.keys(scenario.settings))
				if (group !== "General" && group !== "Video") problems.push(`${scenario.id}: unknown settings group "${group}"`)
		}
		expect(problems).toEqual([])
	})

	it("has no duplicate id and viewport capture key", () => {
		const keys = new Set<string>()
		const duplicates: string[] = []
		for (const scenario of ALL)
			for (const viewport of scenario.viewports) {
				const key = captureKey(scenario.id, viewport)
				if (keys.has(key)) duplicates.push(key)
				keys.add(key)
			}
		expect(duplicates).toEqual([])
	})

	it("only uses component captures and site captures where the pipeline supports them", () => {
		const problems: string[] = []
		for (const scenario of ALL) {
			if (scenario.open.kind === "component" && scenario.scope !== "playback")
				problems.push(`${scenario.id}: component capture outside the playback scope`)
			if (scenario.open.kind === "site" && !["badges", "episodes", "credits"].includes(scenario.scope))
				problems.push(`${scenario.id}: site capture outside a fixture-backed scope`)
		}
		expect(problems).toEqual([])
	})
})
