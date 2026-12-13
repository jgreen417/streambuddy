// Unit tests for changed-file impact selection. The mapping is pure, so most tests feed file lists directly; only the
// git-backed changedFiles() cases touch the repository (read-only) and never the design-review output tree.
import { describe, expect, it } from "vitest"
import { changedFiles, mapChangedToScopes, narrowMapping, type ChangedScenario } from "../changed"
import { EXIT_INVALID, SCOPES, ReviewError, type ScenarioService, type Scope } from "../model"

const scenario = (
	id: string,
	scope: Scope,
	service: ScenarioService,
	dependencies: string[] = [],
): ChangedScenario => ({
	id,
	scope,
	service,
	dependencies,
})

const scenarios: ChangedScenario[] = [
	scenario("netflix.badges.card", "badges", "netflix", ["src/content-script/badge.ts"]),
	scenario("prime.badges.card", "badges", "prime"),
	scenario("max.badges.card", "badges", "max"),
	scenario("netflix.inspector.film", "inspector", "netflix"),
	scenario("prime.inspector.film", "inspector", "prime"),
	scenario("netflix.playback.overlay", "playback", "netflix"),
	scenario("netflix.credits.film", "credits", "netflix"),
	scenario("max.episodes.list", "episodes", "max"),
	scenario("chrome.popup.home", "popup", "chrome"),
	scenario("chrome.settings.general", "settings", "chrome"),
]

const reasonText = (reasons: string[]): string => reasons.join("\n")

describe("badges and inspector rules", () => {
	it("maps the shared page feature styles to every page surface they style", () => {
		const mapped = mapChangedToScopes(["src/utils/page-feature-styles.ts"], scenarios)
		expect(mapped.scenarioIds).toEqual([
			"max.badges.card",
			"max.episodes.list",
			"netflix.badges.card",
			"netflix.credits.film",
			"netflix.inspector.film",
			"netflix.playback.overlay",
			"prime.badges.card",
			"prime.inspector.film",
		])
	})

	it("maps badge files to badges plus inspector across all services", () => {
		const mapped = mapChangedToScopes(["src/content-script/badge.ts"], scenarios)
		expect(mapped.scopes).toEqual(["badges", "inspector"])
		expect(mapped.services).toEqual([])
		expect(mapped.docsOnly).toBe(false)
		expect(mapped.widened).toBe(false)
		expect(mapped.scenarioIds).toEqual([
			"max.badges.card",
			"netflix.badges.card",
			"netflix.inspector.film",
			"prime.badges.card",
			"prime.inspector.film",
		])
		expect(reasonText(mapped.reasons)).toContain("rule:badges")
	})

	it("maps inspector-only files to the inspector scope", () => {
		const mapped = mapChangedToScopes(["src/content-script/inspector.ts"], scenarios)
		expect(mapped.scopes).toEqual(["inspector"])
		expect(mapped.scenarioIds).toEqual(["netflix.inspector.film", "prime.inspector.film"])
		expect(reasonText(mapped.reasons)).toContain("rule:inspector")
	})
})

describe("service adapter rules", () => {
	it("maps amazon.ts to prime, not netflix or max", () => {
		const mapped = mapChangedToScopes(["src/content-script/amazon.ts"], scenarios)
		expect(mapped.scopes).toEqual(["badges"])
		expect(mapped.services).toEqual(["prime"])
		expect(mapped.scenarioIds).toEqual(["prime.badges.card"])
		expect(reasonText(mapped.reasons)).toContain("rule:service-adapter")
	})

	it("maps site adapters by filename", () => {
		const mapped = mapChangedToScopes(["src/content-script/sites/netflix.ts"], scenarios)
		expect(mapped.services).toEqual(["netflix"])
		expect(mapped.scenarioIds).toEqual(["netflix.badges.card"])
	})

	it("widens services for adapters without a scenario service (disney/crunchyroll/tubi)", () => {
		const mapped = mapChangedToScopes(["src/content-script/disney.ts"], scenarios)
		expect(mapped.scopes).toEqual(["badges"])
		expect(mapped.services).toEqual([])
		expect(mapped.scenarioIds).toEqual(["max.badges.card", "netflix.badges.card", "prime.badges.card"])
		expect(reasonText(mapped.reasons)).toContain("rule:service-adapter-wide")
	})
})

describe("credits, playback, popup and settings rules", () => {
	it("maps credits files to the credits scope", () => {
		const mapped = mapChangedToScopes(["src/utils/credits-review.ts"], scenarios)
		expect(mapped.scopes).toEqual(["credits"])
		expect(mapped.scenarioIds).toEqual(["netflix.credits.film"])
		expect(reasonText(mapped.reasons)).toContain("rule:credits")
	})

	it("maps playback/overlay/engine files to playback", () => {
		const mapped = mapChangedToScopes(["src/playback/overlay.ts"], scenarios)
		expect(mapped.scopes).toEqual(["playback"])
		expect(mapped.scenarioIds).toEqual(["netflix.playback.overlay"])
		expect(reasonText(mapped.reasons)).toContain("rule:playback")
	})

	it("maps the action popup to popup on Chrome", () => {
		const mapped = mapChangedToScopes(["src/ui/action-popup/app.vue"], scenarios)
		expect(mapped.scopes).toEqual(["popup"])
		expect(mapped.services).toEqual(["chrome"])
		expect(mapped.scenarioIds).toEqual(["chrome.popup.home"])
		expect(reasonText(mapped.reasons)).toContain("rule:popup")
	})

	it("maps options/settings/stores changes to settings plus popup", () => {
		const mapped = mapChangedToScopes(["src/ui/options-page/app.vue"], scenarios)
		expect(mapped.scopes).toEqual(["popup", "settings"])
		expect(mapped.services).toEqual(["chrome"])
		expect(mapped.scenarioIds).toEqual(["chrome.popup.home", "chrome.settings.general"])
		expect(reasonText(mapped.reasons)).toContain("rule:settings")
	})
})

describe("documentation, test and tooling changes", () => {
	it("treats documentation-only changes as no relevant tests", () => {
		const mapped = mapChangedToScopes(["docs/visual-review.md", "README.md"], scenarios)
		expect(mapped.scopes).toEqual([])
		expect(mapped.services).toEqual([])
		expect(mapped.scenarioIds).toEqual([])
		expect(mapped.docsOnly).toBe(true)
		expect(reasonText(mapped.reasons)).toContain("rule:docs")
		expect(reasonText(mapped.reasons)).toContain("rule:none")
	})

	it("treats test-only changes as no relevant tests when nothing else changed", () => {
		const mapped = mapChangedToScopes(["e2e/design-review/tests/diff.test.ts", "src/tests/unit.test.ts"], scenarios)
		expect(mapped.scopes).toEqual([])
		expect(mapped.docsOnly).toBe(true)
		expect(reasonText(mapped.reasons)).toContain("rule:test-only")
	})

	it("keeps documentation mixed with a real source change as relevant", () => {
		const mapped = mapChangedToScopes(["docs/notes.md", "src/content-script/badge.ts"], scenarios)
		expect(mapped.docsOnly).toBe(false)
		expect(mapped.scopes).toEqual(["badges", "inspector"])
	})

	it("returns no scopes for no changed files", () => {
		const mapped = mapChangedToScopes([], scenarios)
		expect(mapped.scopes).toEqual([])
		expect(mapped.docsOnly).toBe(true)
	})
})

describe("widening rules", () => {
	it("widens all scopes for unknown source files and says why", () => {
		const mapped = mapChangedToScopes(["src/unknown/feature.ts"], scenarios)
		expect(mapped.widened).toBe(true)
		expect(mapped.scopes).toEqual([...SCOPES])
		expect(mapped.scenarioIds).toHaveLength(scenarios.length)
		expect(reasonText(mapped.reasons)).toContain("rule:unknown-src")
		expect(reasonText(mapped.reasons)).toContain("rule:widened")
	})

	it("widens all scopes for design tokens and shared utilities", () => {
		for (const file of ["src/design/tokens.css", "src/utils/brand-new.ts", "tailwind.config.js"]) {
			const mapped = mapChangedToScopes([file], scenarios)
			expect(mapped.widened).toBe(true)
			expect(mapped.scopes).toEqual([...SCOPES])
		}
	})

	it("widens all scopes for build configuration changes", () => {
		const mapped = mapChangedToScopes(["manifest.config.ts"], scenarios)
		expect(mapped.widened).toBe(true)
		expect(mapped.scopes).toEqual([...SCOPES])
		expect(reasonText(mapped.reasons)).toContain("rule:config")
	})
})

describe("dependency matching and normalisation", () => {
	it("selects scenarios whose declared dependencies matched, even for otherwise unmapped files", () => {
		const custom = scenario("netflix.fixture.special", "badges", "netflix", ["e2e/fixtures/player.html"])
		const mapped = mapChangedToScopes(["e2e/fixtures/player.html"], [custom])
		expect(mapped.scenarioIds).toEqual(["netflix.fixture.special"])
		expect(mapped.scopes).toEqual(["badges"])
		expect(mapped.docsOnly).toBe(false)
		expect(reasonText(mapped.reasons)).toContain("rule:dependency:netflix.fixture.special")
	})

	it("matches a dependency directory prefix", () => {
		const custom = scenario("netflix.fixture.special", "credits", "netflix", ["src/utils/credits"])
		const mapped = mapChangedToScopes(["src/utils/credits/review.ts"], [custom])
		expect(mapped.scenarioIds).toEqual(["netflix.fixture.special"])
		expect(mapped.scopes).toContain("credits")
	})

	it("normalises Windows separators and leading ./", () => {
		const posix = mapChangedToScopes(["src/content-script/badge.ts"], scenarios)
		const windows = mapChangedToScopes([".\\src\\content-script\\badge.ts"], scenarios)
		const dotRelative = mapChangedToScopes(["./src/content-script/badge.ts"], scenarios)
		expect(windows).toEqual(posix)
		expect(dotRelative).toEqual(posix)
	})

	it("deduplicates repeated and blank entries", () => {
		const mapped = mapChangedToScopes(["src/content-script/badge.ts", " src/content-script/badge.ts ", ""], scenarios)
		expect(mapped.scopes).toEqual(["badges", "inspector"])
	})
})

describe("changedFiles", () => {
	it("rejects a baseRef that does not resolve to a commit", async () => {
		const error = await changedFiles({ baseRef: "definitely-not-a-real-ref-xyz" }).then(
			() => null,
			(raised: unknown) => raised,
		)
		expect(error).toBeInstanceOf(ReviewError)
		expect((error as ReviewError).exitCode).toBe(EXIT_INVALID)
	})

	it("returns sorted, unique, repo-relative posix paths for HEAD", async () => {
		const files = await changedFiles({ baseRef: "HEAD" })
		expect(Array.isArray(files)).toBe(true)
		expect(new Set(files).size).toBe(files.length)
		expect([...files].sort((a, b) => a.localeCompare(b))).toEqual(files)
		for (const file of files) {
			expect(file.startsWith("/")).toBe(false)
			expect(file.includes("\\")).toBe(false)
		}
	})
})

describe("changed-file widening and explicit filters", () => {
	const scenarios = [
		{
			id: "netflix.badges.standard.desktop",
			scope: "badges" as const,
			service: "netflix" as const,
			dependencies: ["src/content-script/badge.ts"],
		},
		{ id: "prime.badges.carousel", scope: "badges" as const, service: "prime" as const, dependencies: [] },
		{ id: "max.badges.poster", scope: "badges" as const, service: "max" as const, dependencies: [] },
		{
			id: "popup.default",
			scope: "popup" as const,
			service: "chrome" as const,
			dependencies: ["src/ui/action-popup/index.html"],
		},
		{
			id: "inspector.film.friends",
			scope: "inspector" as const,
			service: "netflix" as const,
			dependencies: ["src/content-script/inspector.ts"],
		},
	]

	it("a design-token change widens to every scope and leaves services unrestricted", () => {
		const mapping = mapChangedToScopes(["src/design/tokens.ts"], scenarios)
		expect(mapping.widened).toBe(true)
		expect(mapping.scopes).toEqual([...SCOPES])
		expect(mapping.services).toEqual([])
		const ids = new Set(mapping.scenarioIds)
		for (const scenario of scenarios) expect(ids.has(scenario.id)).toBe(true)
	})

	it("a shared style change keeps every service selected rather than restricting to chrome", () => {
		const mapping = mapChangedToScopes(["src/utils/page-feature-styles.ts"], scenarios)
		expect(mapping.scopes).toEqual(["badges", "inspector", "episodes", "playback", "credits"])
		expect(mapping.services).toEqual([])
		const ids = new Set(mapping.scenarioIds)
		for (const scenario of scenarios.filter((entry) => entry.scope === "badges" || entry.scope === "inspector"))
			expect(ids.has(scenario.id)).toBe(true)
		expect(ids.has("popup.default")).toBe(false)
	})

	it("explicit scope/service/scenario filters narrow a changed-file mapping (AND between categories)", () => {
		const mapping = mapChangedToScopes(["src/design/tokens.ts"], scenarios)
		const byScope = narrowMapping(mapping, { scopes: ["badges"] }, scenarios)
		expect(byScope.scopes).toEqual(["badges"])
		expect(byScope.scenarioIds.length).toBe(3)

		const byService = narrowMapping(mapping, { services: ["chrome"] }, scenarios)
		expect(byService.services).toEqual(["chrome"])
		expect(byService.scenarioIds).toEqual(["popup.default"])

		const byScenario = narrowMapping(mapping, { scenarioIds: ["max.badges.poster"] }, scenarios)
		expect(byScenario.scenarioIds).toEqual(["max.badges.poster"])
	})

	it("a service adapter narrows to that service without widening", () => {
		const mapping = mapChangedToScopes(["src/content-script/netflix.ts"], scenarios)
		expect(mapping.widened).toBe(false)
		expect(mapping.services).toEqual(["netflix"])
	})
})
