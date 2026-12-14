// The scenario registry: one list assembled from the scope modules, validated once, filtered explicitly. Adding a
// scenario is adding an entry to a scope module; the capture driver and CLI never switch on scenario ids.
import { BADGES_SCENARIOS } from "./scenarios/badges"
import { CREDITS_SCENARIOS } from "./scenarios/credits"
import { EPISODES_SCENARIOS } from "./scenarios/episodes"
import { INSPECTOR_SCENARIOS } from "./scenarios/inspector"
import { PLAYBACK_SCENARIOS } from "./scenarios/playback"
import { POPUP_SCENARIOS } from "./scenarios/popup"
import { SETTINGS_SCENARIOS } from "./scenarios/settings"
import {
	EXIT_INVALID,
	isScenarioService,
	isScope,
	isViewportName,
	ReviewError,
	VIEWPORT_NAMES,
	VIEWPORTS,
	type ScenarioDefinition,
	type ScenarioService,
	type Scope,
	type ViewportName,
} from "./model"
import { COMPONENTS } from "./components"

let cached: ScenarioDefinition[] | undefined

export function allScenarios(): ScenarioDefinition[] {
	if (cached) return cached
	const scenarios = [
		...BADGES_SCENARIOS,
		...INSPECTOR_SCENARIOS,
		...EPISODES_SCENARIOS,
		...PLAYBACK_SCENARIOS,
		...CREDITS_SCENARIOS,
		...POPUP_SCENARIOS,
		...SETTINGS_SCENARIOS,
	]
	validate(scenarios)
	cached = scenarios
	return cached
}

function validate(scenarios: ScenarioDefinition[]): void {
	const ids = new Set<string>()
	const keys = new Set<string>()
	for (const scenario of scenarios) {
		if (!scenario || typeof scenario !== "object")
			throw new ReviewError(EXIT_INVALID, "registry contains a non-scenario entry")
		if (typeof scenario.id !== "string" || !scenario.id) throw new ReviewError(EXIT_INVALID, "scenario without an id")
		if (ids.has(scenario.id)) throw new ReviewError(EXIT_INVALID, `duplicate scenario id: ${scenario.id}`)
		ids.add(scenario.id)
		if (!isScope(scenario.scope)) throw new ReviewError(EXIT_INVALID, `${scenario.id}: invalid scope ${scenario.scope}`)
		if (!isScenarioService(scenario.service))
			throw new ReviewError(EXIT_INVALID, `${scenario.id}: invalid service ${scenario.service}`)
		if (!Number.isInteger(scenario.version) || scenario.version < 1)
			throw new ReviewError(EXIT_INVALID, `${scenario.id}: version must be a positive integer`)
		if (!scenario.description) throw new ReviewError(EXIT_INVALID, `${scenario.id}: description is required`)
		if (!Array.isArray(scenario.tags) || !scenario.tags.length)
			throw new ReviewError(EXIT_INVALID, `${scenario.id}: tags are required`)
		if (!Array.isArray(scenario.viewports) || !scenario.viewports.length)
			throw new ReviewError(EXIT_INVALID, `${scenario.id}: viewports are required`)
		for (const viewport of scenario.viewports) {
			if (!isViewportName(viewport)) throw new ReviewError(EXIT_INVALID, `${scenario.id}: invalid viewport ${viewport}`)
		}
		if (typeof scenario.assertReady !== "function")
			throw new ReviewError(EXIT_INVALID, `${scenario.id}: assertReady is required`)
		if (typeof scenario.captureTarget !== "function")
			throw new ReviewError(EXIT_INVALID, `${scenario.id}: captureTarget is required`)
		if (scenario.open?.kind === "component" && !COMPONENTS[scenario.open.component])
			throw new ReviewError(EXIT_INVALID, `${scenario.id}: unknown component ${scenario.open.component}`)
		if (!scenario.open || !["site", "extension", "component"].includes(scenario.open.kind))
			throw new ReviewError(EXIT_INVALID, `${scenario.id}: open is invalid`)
		for (const viewport of scenario.viewports) {
			const key = `${scenario.id}.${viewport}`
			if (keys.has(key)) throw new ReviewError(EXIT_INVALID, `duplicate scenario capture: ${key}`)
			keys.add(key)
		}
	}
}

export interface ScenarioFilter {
	scopes?: Scope[]
	services?: ScenarioService[]
	scenarioIds?: string[]
	viewports?: ViewportName[]
}

/** A selected scenario with the exact viewports to capture (the intersection of its own and the filter). */
export interface SelectedScenario {
	scenario: ScenarioDefinition
	viewports: ViewportName[]
}

/**
 * Applies the CLI's selection: scopes/services are OR within their list and AND between lists, explicit scenario ids
 * narrow further, and the viewport filter intersects the scenario's own viewports. An empty result is an explicit
 * error, never a silent pass.
 */
export function selectScenarios(filter: ScenarioFilter = {}): SelectedScenario[] {
	const scenarios = allScenarios()
	const ids = filter.scenarioIds?.length ? new Set(filter.scenarioIds) : undefined
	if (ids) {
		const unknown = [...ids].filter((id) => !scenarios.some((scenario) => scenario.id === id))
		if (unknown.length) throw new ReviewError(EXIT_INVALID, `unknown scenario id(s): ${unknown.join(", ")}`)
	}
	const serviceSet = filter.services?.length ? new Set(filter.services) : undefined
	const scopeSet = filter.scopes?.length ? new Set(filter.scopes) : undefined
	const viewportSet = filter.viewports?.length ? new Set(filter.viewports) : undefined
	const selected: SelectedScenario[] = []
	for (const scenario of scenarios) {
		if (ids && !ids.has(scenario.id)) continue
		if (scopeSet && !scopeSet.has(scenario.scope)) continue
		if (serviceSet && !serviceSet.has(scenario.service)) continue
		const viewports = scenario.viewports.filter((viewport) => !viewportSet || viewportSet.has(viewport))
		if (!viewports.length) continue
		selected.push({ scenario, viewports })
	}
	if (!selected.length) {
		throw new ReviewError(
			EXIT_INVALID,
			`no scenarios matched ${describeFilter(filter)}; run "npm run visual:list" to see the registry`,
		)
	}
	return selected
}

export function describeFilter(filter: ScenarioFilter): string {
	const parts: string[] = []
	if (filter.scopes?.length) parts.push(`scope=${filter.scopes.join(",")}`)
	if (filter.services?.length) parts.push(`service=${filter.services.join(",")}`)
	if (filter.scenarioIds?.length) parts.push(`scenario=${filter.scenarioIds.join(",")}`)
	if (filter.viewports?.length) parts.push(`viewport=${filter.viewports.join(",")}`)
	return parts.length ? parts.join(" ") : "an empty filter"
}

export function registrySnapshot() {
	return allScenarios().map((scenario) => ({
		id: scenario.id,
		version: scenario.version,
		scope: scenario.scope,
		service: scenario.service,
		description: scenario.description,
		viewports: [...scenario.viewports],
		tags: [...scenario.tags],
	}))
}

/** Compatibility test for baselines: a baseline entry is only usable with the same scenario version. */
export function scenarioKnown(id: string, version: number): boolean {
	return allScenarios().some((scenario) => scenario.id === id && scenario.version === version)
}

export function scenarioViewportKnown(id: string, viewport: ViewportName): boolean {
	if (!VIEWPORT_NAMES.includes(viewport) || !VIEWPORTS[viewport]) return false
	return allScenarios().some((scenario) => scenario.id === id && scenario.viewports.includes(viewport))
}

/** Filter helper for CLI: split a comma list and reject unknown values with the valid set. */
export function parseList<T extends string>(
	value: string | undefined,
	allowed: readonly T[],
	what: string,
): T[] | undefined {
	if (value === undefined) return undefined
	const entries = value
		.split(",")
		.map((entry) => entry.trim())
		.filter(Boolean)
	if (!entries.length) throw new ReviewError(EXIT_INVALID, `${what} must name at least one value`)
	const unknown = entries.filter((entry) => !allowed.includes(entry as T))
	if (unknown.length)
		throw new ReviewError(EXIT_INVALID, `unknown ${what}: ${unknown.join(", ")} (valid: ${allowed.join(", ")})`)
	return [...new Set(entries)] as T[]
}
