// Changed-file impact selection: which visual scopes a diff can plausibly affect. The mapping is deliberately simple,
// rule-based and explainable — a reviewer can read the reasons and see exactly why a suite was (or was not) selected —
// and it errs towards widening when a file is shared or unknown, because a missed visual check is worse than a slow one.
import path from "node:path"
import { SCOPES, SCENARIO_SERVICES, type ScenarioService, type Scope } from "./model"
import { git, resolveCommit } from "./provenance"

/** The scenario fields the mapping needs; the registry snapshot's extra fields are ignored. */
export interface ChangedScenario {
	id: string
	scope: Scope
	service: ScenarioService
	/** Repo files the scenario depends on; a changed file matching one of them selects the scenario directly. */
	dependencies?: string[]
}

export interface ChangedMapping {
	scopes: Scope[]
	services: ScenarioService[]
	scenarioIds: string[]
	reasons: string[]
	/** Every changed file is documentation/test/tooling: nothing visual needs to run. */
	docsOnly: boolean
	/** A shared/design/unknown file forced the whole scope set open. */
	widened: boolean
}

interface RuleResult {
	name: string
	scopes: Scope[]
	services: ScenarioService[]
	/** No service restriction: every service's scenarios for these scopes apply. */
	allServices: boolean
	widen?: boolean
}

const ALL_SCOPES: Scope[] = [...SCOPES]

const TEST_ONLY_PREFIXES = ["src/tests/", "e2e/visual/", "e2e/sites/", "e2e/design-review/"]
const DESIGN_TOKEN_PREFIXES = ["src/design/", "src/assets/"]
const SHARED_PREFIXES = [
	"src/utils/",
	"src/composables/",
	"src/constants/",
	"src/types/",
	"src/locales/",
	"src/background/",
	"src/components/",
]
const SERVICE_ADAPTER_FILES: Record<string, ScenarioService | "unknown"> = {
	netflix: "netflix",
	prime: "prime",
	amazon: "prime",
	max: "max",
	hbo: "max",
	disney: "unknown",
	crunchyroll: "unknown",
	tubi: "unknown",
}
const CONFIG_FILE_PATTERN =
	/^(?:manifest(?:\.\w+)?\.config\.ts|vite(?:\.\w+)?\.config\.ts|define\.config\.mjs|tailwind\.config\.js|tsconfig(?:\.\w+)?\.json|package(?:-lock)?\.json|eslint\.config\.js|playwright\.config\.ts|vitest\.setup\.ts|\.prettierrc)$/

/** Repo-relative, forward-slash path with no leading "./". */
function normalizePath(value: string): string {
	return value
		.trim()
		.replaceAll("\\", "/")
		.replace(/^\.\/+/, "")
		.replace(/\/+$/, "")
}

const isUnder = (file: string, prefix: string): boolean => file === prefix.replace(/\/$/, "") || file.startsWith(prefix)

const allScopes = (): RuleResult => ({
	name: "widen-all",
	scopes: ALL_SCOPES,
	services: [],
	allServices: true,
	widen: true,
})

/** Classifies one file into the rule that explains its visual impact (first match wins). */
function classifyFile(file: string): RuleResult {
	const basename = path.posix.basename(file)
	const extension = path.posix.extname(file).toLowerCase()

	if (file.length === 0) return { name: "empty", scopes: [], services: [], allServices: false }
	// define.config.mjs bundles the changelog into the settings page and the popup's "New in" note
	if (file === "CHANGELOG.md")
		return { name: "settings", scopes: ["settings", "popup"], services: ["chrome"], allServices: false }
	if (isUnder(file, "docs/")) return { name: "docs", scopes: [], services: [], allServices: false }
	if (extension === ".md" && !isUnder(file, "src/") && !isUnder(file, "e2e/")) {
		return { name: "docs", scopes: [], services: [], allServices: false }
	}
	if (TEST_ONLY_PREFIXES.some((prefix) => isUnder(file, prefix))) {
		return { name: "test-only", scopes: [], services: [], allServices: false }
	}
	if (isUnder(file, "scripts/") || file.startsWith("dev/")) {
		return { name: "tooling", scopes: [], services: [], allServices: false }
	}
	if (
		DESIGN_TOKEN_PREFIXES.some((prefix) => isUnder(file, prefix)) ||
		file === "scripts/design-tokens.ts" ||
		file === "tailwind.config.js"
	) {
		return { ...allScopes(), name: "design-tokens" }
	}
	if (file === "src/utils/page-feature-styles.ts") {
		return {
			name: "page-feature-styles",
			scopes: ["badges", "inspector", "episodes", "playback", "credits"],
			services: [],
			allServices: true,
		}
	}
	if (file === "src/content-script/badge.ts" || isUnder(file, "src/constants/")) {
		return { name: "badges", scopes: ["badges", "inspector"], services: [], allServices: true }
	}
	if (
		file === "src/content-script/inspector.ts" ||
		file === "src/content-script/profile.ts" ||
		file === "src/content-script/cache.ts"
	) {
		return { name: "inspector", scopes: ["inspector"], services: [], allServices: true }
	}
	if (isUnder(file, "src/") && /credits/iu.test(file)) {
		return { name: "credits", scopes: ["credits"], services: [], allServices: true }
	}
	if (isUnder(file, "src/") && /(?:^|\/)(?:playback|overlay|engine)(?:\/|\.|$)/iu.test(file)) {
		return { name: "playback", scopes: ["playback"], services: [], allServices: true }
	}
	if (isUnder(file, "src/content-script/sites/") || isUnder(file, "src/content-script/page/")) {
		const service = SERVICE_ADAPTER_FILES[path.posix.basename(basename, extension)] ?? "unknown"
		if (service === "unknown") {
			return { name: "service-adapter-wide", scopes: ["badges"], services: [], allServices: true }
		}
		return { name: "service-adapter", scopes: ["badges"], services: [service], allServices: false }
	}
	const adapterKey = path.posix.basename(basename, extension)
	if (isUnder(file, "src/content-script/") && adapterKey in SERVICE_ADAPTER_FILES) {
		const service = SERVICE_ADAPTER_FILES[adapterKey]
		if (service === "unknown") {
			return { name: "service-adapter-wide", scopes: ["badges"], services: [], allServices: true }
		}
		return { name: "service-adapter", scopes: ["badges"], services: [service], allServices: false }
	}
	if (isUnder(file, "src/") && /action-popup|\/popup\//iu.test(file)) {
		return { name: "popup", scopes: ["popup"], services: ["chrome"], allServices: false }
	}
	if (isUnder(file, "src/") && /options-page|\/settings|settings\.|\/stores?\//iu.test(file)) {
		return { name: "settings", scopes: ["settings", "popup"], services: ["chrome"], allServices: false }
	}
	if (SHARED_PREFIXES.some((prefix) => isUnder(file, prefix))) {
		return { ...allScopes(), name: "shared-utils" }
	}
	if (isUnder(file, "src/")) {
		return { ...allScopes(), name: "unknown-src" }
	}
	if (CONFIG_FILE_PATTERN.test(file)) {
		return { ...allScopes(), name: "config" }
	}
	return { name: "unclassified", scopes: [], services: [], allServices: false }
}

function matchesDependency(file: string, dependency: string): boolean {
	const candidate = normalizePath(dependency)
	if (!candidate) return false
	if (file === candidate || file.startsWith(`${candidate}/`) || candidate.startsWith(`${file}/`)) return true
	// The brief's substring rule: an explicitly declared dependency also matches a changed sibling path fragment.
	if (candidate.length >= 8 && (file.includes(candidate) || candidate.includes(file))) return true
	return false
}

/** Lists every changed path (staged, unstaged, untracked, or since baseRef) as sorted, deduped, repo-relative posix paths. */
export async function changedFiles(options: { baseRef?: string } = {}): Promise<string[]> {
	const files: string[] = []
	if (options.baseRef) {
		const resolved = await resolveCommit(options.baseRef)
		files.push(...splitLines(await git(["diff", "--name-only", `${resolved}..HEAD`])))
	}
	files.push(...splitLines(await git(["diff", "--cached", "--name-only"])))
	files.push(...splitLines(await git(["diff", "--name-only"])))
	files.push(...splitLines(await git(["ls-files", "--others", "--exclude-standard"])))
	const normalized = files.map(normalizePath).filter((file) => file.length > 0)
	return [...new Set(normalized)].sort((a, b) => a.localeCompare(b))
}

const splitLines = (output: string): string[] => output.split("\n").filter((line) => line.trim().length > 0)

/**
 * Maps changed files to scopes/services/scenarios. Rules are applied in order (specific first, widening last), and every
 * reason names the rule that produced it. `docsOnly` means nothing visual needs testing.
 */
export function mapChangedToScopes(files: string[], scenarios: ChangedScenario[]): ChangedMapping {
	const normalizedFiles = [...new Set(files.map(normalizePath).filter((file) => file.length > 0))]
	const scopes = new Set<Scope>()
	const services = new Set<ScenarioService>()
	const reasons: string[] = []
	const reasonByRule = new Map<string, string[]>()
	let widened = false
	let unrestrictedServices = false
	let hasVisualSource = false

	const addReason = (rule: string, file: string): void => {
		const existing = reasonByRule.get(rule) ?? []
		if (!existing.includes(file)) existing.push(file)
		reasonByRule.set(rule, existing)
	}

	for (const file of normalizedFiles) {
		const rule = classifyFile(file)
		addReason(`rule:${rule.name}`, file)
		if (rule.widen) widened = true
		if (rule.scopes.length > 0) {
			hasVisualSource = true
			for (const scope of rule.scopes) scopes.add(scope)
			if (rule.allServices) unrestrictedServices = true
			for (const service of rule.services) services.add(service)
		}
	}

	// Explicit scenario dependencies are the most precise signal: match them before the scope/service filter.
	const scenarioIds = new Set<string>()
	for (const scenario of scenarios) {
		const dependencies = scenario.dependencies ?? []
		if (dependencies.length === 0) continue
		const matched = normalizedFiles.find((file) =>
			dependencies.some((dependency) => matchesDependency(file, dependency)),
		)
		if (!matched) continue
		scenarioIds.add(scenario.id)
		scopes.add(scenario.scope)
		services.add(scenario.service)
		// A narrowed rule (e.g. a design token or shared util) applies to every service; a chrome-scenario dependency
		// match must not silently cancel that widening.
		addReason(`rule:dependency:${scenario.id}`, matched)
	}

	const selectedScopes = [...scopes].sort((a, b) => SCOPES.indexOf(a) - SCOPES.indexOf(b))
	// a widened rule (design token, shared util, unknown source, config) applies to every service by definition
	const selectedServices =
		unrestrictedServices || widened
			? []
			: [...services].sort((a, b) => SCENARIO_SERVICES.indexOf(a) - SCENARIO_SERVICES.indexOf(b))
	for (const scenario of scenarios) {
		if (!scopes.has(scenario.scope)) continue
		if (selectedServices.length > 0 && !selectedServices.includes(scenario.service)) continue
		scenarioIds.add(scenario.id)
	}

	for (const [rule, matchedFiles] of reasonByRule) {
		const shown = matchedFiles.slice(0, 3).join(", ")
		const suffix = matchedFiles.length > 3 ? `, +${matchedFiles.length - 3} more` : ""
		reasons.push(`${rule}: ${shown}${suffix}`)
	}
	const docsOnly = !hasVisualSource && scenarioIds.size === 0
	if (docsOnly) reasons.push("rule:none: no visual source files changed; documentation/test/tooling only")
	if (widened) reasons.push("rule:widened: shared, design or unknown files forced every scope and every service")

	return {
		scopes: selectedScopes,
		services: selectedServices,
		scenarioIds: [...scenarioIds].sort((a, b) => a.localeCompare(b)),
		reasons,
		docsOnly,
		widened,
	}
}

/** Narrows a changed-files mapping with the CLI's explicit filters (AND between categories, OR within one). */
export function narrowMapping(
	mapping: ChangedMapping,
	filter: { scopes?: Scope[]; services?: ScenarioService[]; scenarioIds?: string[] },
	scenarios: { id: string; scope: Scope; service: ScenarioService }[] = [],
): ChangedMapping {
	const scopeSet = filter.scopes?.length ? new Set(filter.scopes) : undefined
	const serviceSet = filter.services?.length ? new Set(filter.services) : undefined
	const scenarioSet = filter.scenarioIds?.length ? new Set(filter.scenarioIds) : undefined
	const scopes = mapping.scopes.filter((scope) => !scopeSet || scopeSet.has(scope))
	let services: ScenarioService[]
	if (serviceSet) {
		services = mapping.services.length ? mapping.services.filter((service) => serviceSet.has(service)) : [...serviceSet]
	} else {
		services = mapping.services
	}
	const scenarioById = new Map(scenarios.map((scenario) => [scenario.id, scenario]))
	const scenarioIds = mapping.scenarioIds.filter((id) => {
		if (scenarioSet && !scenarioSet.has(id)) return false
		const scenario = scenarioById.get(id)
		if (!scenario) return !scopeSet && !serviceSet
		if (scopeSet && !scopeSet.has(scenario.scope)) return false
		if (serviceSet && !serviceSet.has(scenario.service)) return false
		return true
	})
	return {
		...mapping,
		scopes,
		services,
		scenarioIds,
		docsOnly: scenarioSet ? false : mapping.docsOnly,
		reasons: [
			...mapping.reasons,
			...(scopeSet || serviceSet || scenarioSet ? ["rule:explicit-filters: narrowed the changed-file mapping"] : []),
		],
	}
}
