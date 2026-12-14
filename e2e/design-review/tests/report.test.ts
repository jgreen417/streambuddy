// Contract tests for the report/summary slice: deterministic summaries, the offline self-contained report, the portable
// bundle, escaping of untrusted run data, offline regeneration, and the structural shape of the popup/settings
// scenario lists.
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { PNG } from "pngjs"
import { afterAll, describe, expect, it } from "vitest"
import {
	EXIT_CORRUPT,
	EXIT_INVALID,
	ReviewError,
	VIEWPORTS,
	type BuildProvenance,
	type ComparisonEntry,
	type EnvironmentFingerprint,
	type ReviewSummary,
	type ReviewTimings,
	type RunManifest,
	type ScenarioDefinition,
	type ViewportName,
} from "../model"
import { escapeHtml, regenerateReportFromRun, writeReport } from "../report"
import { POPUP_SCENARIOS } from "../scenarios/popup"
import { SETTINGS_SCENARIOS } from "../scenarios/settings"
import { buildSummary, deriveSummaryStatus, renderSummaryMarkdown, writeSummaries } from "../summary"

const RUN_ID = "20261014T200000Z-test01"
const ROOTS: string[] = []

async function tempRoot(prefix: string): Promise<string> {
	const root = await mkdtemp(path.join(tmpdir(), `sb-design-review-${prefix}-`))
	ROOTS.push(root)
	return root
}

afterAll(async () => {
	for (const root of ROOTS) await rm(root, { recursive: true, force: true })
})

// ---------------------------------------------------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------------------------------------------------

function timings(): ReviewTimings {
	return { totalMs: 12_340, resolveMs: 10, buildsMs: 5_000, capturesMs: 6_000, comparisonsMs: 1_000, reportMs: 330 }
}

function provenance(ref: string): BuildProvenance {
	return {
		ref,
		sha: "a".repeat(40),
		dirty: false,
		sourceFingerprint: "f".repeat(64),
		extensionDir: "/tmp/not-rendered/extension",
		buildMs: 1_500,
		cacheHit: true,
		buildFlags: { NODE_ENV: "production", RELEASE: "1" },
		warnings: [],
	}
}

function environment(): EnvironmentFingerprint {
	return {
		os: "darwin",
		arch: "arm64",
		node: "26.0.0",
		playwright: "1.56.1",
		browser: "Chromium 141",
		deviceScaleFactor: 1,
		locale: "en-US",
		timezone: "UTC",
		badgeFont: "d".repeat(16),
	}
}

const EVIL_ID = 'evil"><script>alert(1)</script>'
const EVIL_DESCRIPTION = '<img src=x onerror="alert(2)">'
const EVIL_WARNING = "<b>warning & payload</b>"

function makeManifest(overrides: Partial<RunManifest> = {}): RunManifest {
	return {
		schemaVersion: 1,
		runId: RUN_ID,
		createdAt: "2026-10-14T20:00:00.000Z",
		mode: "historical",
		selection: { scopes: ["popup", "settings"], services: ["chrome"], scenarioIds: [], viewports: ["desktop"] },
		base: provenance("HEAD~1"),
		target: provenance("HEAD"),
		environment: environment(),
		inputs: { fixtures: "fixtures-fingerprint", driver: "driver-fingerprint" },
		scenarios: [
			{ id: "popup.default", version: 1, scope: "popup", service: "chrome", description: "The toolbar popup." },
			{ id: EVIL_ID, version: 2, scope: "popup", service: "chrome", description: EVIL_DESCRIPTION },
		],
		captures: [],
		timings: timings(),
		status: "changed",
		warnings: [],
		...overrides,
	}
}

function makeComparison(
	id: string,
	viewport: ViewportName,
	index: number,
	overrides: Partial<ComparisonEntry> = {},
): ComparisonEntry {
	return {
		id,
		scenarioId: id,
		viewport,
		mode: "extension",
		status: "changed",
		differencePercent: 1.2345,
		widthDelta: 0,
		heightDelta: 0,
		beforeSize: { width: 4, height: 3 },
		afterSize: { width: 4, height: 3 },
		differentPixels: 3,
		totalPixels: 12,
		ratio: 0.25,
		bounds: { x: 1, y: 1, width: 1, height: 1 },
		semanticStatus: "pass",
		geometryStatus: "pass",
		before: `before/capture-${index}.png`,
		after: `after/capture-${index}.png`,
		pair: `pairs/capture-${index}.png`,
		diff: `diff/capture-${index}.png`,
		beforeSha256: "b".repeat(64),
		afterSha256: "c".repeat(64),
		problems: [],
		warnings: [],
		notes: [],
		...overrides,
	}
}

function makePng(width: number, height: number, rgb: [number, number, number]): Buffer {
	const image = new PNG({ width, height })
	for (let pixel = 0; pixel < width * height; pixel++) {
		image.data[pixel * 4] = rgb[0]
		image.data[pixel * 4 + 1] = rgb[1]
		image.data[pixel * 4 + 2] = rgb[2]
		image.data[pixel * 4 + 3] = 255
	}
	return PNG.sync.write(image)
}

/** Writes the four PNGs a comparison references plus the run's manifest (the report only needs those files). */
async function writeRun(
	root: string,
	comparisons: ComparisonEntry[],
	manifest: RunManifest,
): Promise<{ before: Buffer; after: Buffer; pair: Buffer; diff: Buffer }> {
	for (const dir of ["before", "after", "pairs", "diff"]) await mkdir(path.join(root, dir), { recursive: true })
	const before = makePng(4, 3, [200, 60, 40])
	const after = makePng(4, 3, [200, 61, 40])
	const pair = makePng(9, 5, [30, 30, 30])
	const diff = makePng(4, 3, [0, 0, 0])
	for (const comparison of comparisons) {
		await writeFile(path.join(root, comparison.before), before)
		await writeFile(path.join(root, comparison.after), after)
		await writeFile(path.join(root, comparison.pair), pair)
		await writeFile(path.join(root, comparison.diff), diff)
	}
	await writeFile(path.join(root, "manifest.json"), `${JSON.stringify(manifest, null, "\t")}\n`)
	return { before, after, pair, diff }
}

function sampleComparisons(): ComparisonEntry[] {
	return [
		makeComparison("popup.default", "desktop", 0),
		makeComparison("popup.stats-empty", "desktop", 1, {
			status: "unchanged",
			differencePercent: 0,
		}),
		makeComparison("popup.connected", "desktop", 2, {
			status: "failed",
			semanticStatus: "fail",
			problems: ["friends rating label missing"],
			differencePercent: 0.5,
		}),
	]
}

async function expectReviewError(action: () => Promise<unknown>, exitCode: number): Promise<void> {
	try {
		await action()
	} catch (error) {
		expect(error).toBeInstanceOf(ReviewError)
		expect((error as ReviewError).exitCode).toBe(exitCode)
		return
	}
	throw new Error(`expected a ReviewError with exit code ${exitCode}`)
}

// ---------------------------------------------------------------------------------------------------------------------
// Summaries
// ---------------------------------------------------------------------------------------------------------------------

describe("buildSummary", () => {
	it("derives totals from comparisons and failures, sorts changes and keeps the report path", () => {
		const comparisons = [
			makeComparison("b.scenario", "mobile", 3, { differencePercent: 2 }),
			makeComparison("a.scenario", "desktop", 0, { status: "unchanged", differencePercent: 0 }),
			makeComparison("c.scenario", "desktop", 1, { status: "failed", semanticStatus: "fail" }),
			makeComparison("b.scenario", "desktop", 2, { differencePercent: 1, warnings: ["slow capture"] }),
		]
		const manifest = makeManifest({ scenarios: [] })
		const summary = buildSummary({
			manifest,
			comparisons,
			failures: [
				{ id: "d.scenario@desktop", kind: "capture", message: "capture timed out", log: "stack trace\nline 2" },
			],
			warnings: ["w1", "w2"],
			timings: timings(),
			status: "failed",
		})
		expect(summary.schemaVersion).toBe(1)
		expect(summary.report).toBe("report.html")
		expect(summary.changes.map((change) => `${change.id}@${change.viewport}`)).toEqual([
			"a.scenario@desktop",
			"b.scenario@desktop",
			"b.scenario@mobile",
			"c.scenario@desktop",
		])
		expect(summary.totals).toEqual({
			selected: 5,
			captured: 4,
			changed: 2,
			unchanged: 1,
			failed: 2,
			warnings: 3,
		})
		expect(summary.status).toBe("failed")
		expect(JSON.stringify(summary)).not.toContain("data:image")
		expect(JSON.stringify(summary)).not.toContain("iVBOR")
	})

	it("derives failed/changed/pass exactly and keeps the caller's no-relevant-tests status", () => {
		const pass = buildSummary({
			manifest: makeManifest(),
			comparisons: [makeComparison("x.scenario", "desktop", 0, { status: "unchanged", differencePercent: 0 })],
			failures: [],
			warnings: [],
			timings: timings(),
			status: "pass",
		})
		expect(pass.status).toBe("pass")
		expect(deriveSummaryStatus(pass.changes, [])).toBe("pass")

		const changed = buildSummary({
			manifest: makeManifest(),
			comparisons: [makeComparison("x.scenario", "desktop", 0)],
			failures: [],
			warnings: [],
			timings: timings(),
			status: "changed",
		})
		expect(changed.status).toBe("changed")
		expect(deriveSummaryStatus(changed.changes, [])).toBe("changed")

		// a target-side regression (compare marks the comparison failed) wins over a caller that said "changed"
		const failed = buildSummary({
			manifest: makeManifest(),
			comparisons: [makeComparison("x.scenario", "desktop", 0, { status: "failed", geometryStatus: "fail" })],
			failures: [],
			warnings: [],
			timings: timings(),
			status: "changed",
		})
		expect(failed.status).toBe("failed")
		expect(deriveSummaryStatus(failed.changes, [])).toBe("failed")

		// a placement failure both sides share is reported in the geometry column, not as a regression
		const shared = buildSummary({
			manifest: makeManifest(),
			comparisons: [makeComparison("x.scenario", "desktop", 0, { status: "unchanged", geometryStatus: "fail" })],
			failures: [],
			warnings: [],
			timings: timings(),
			status: "pass",
		})
		expect(shared.status).toBe("pass")
		expect(shared.changes[0].geometryStatus).toBe("fail")

		const docsOnly = buildSummary({
			manifest: makeManifest(),
			comparisons: [],
			failures: [],
			warnings: [],
			timings: timings(),
			status: "no-relevant-tests",
		})
		expect(docsOnly.status).toBe("no-relevant-tests")
	})

	it("truncates huge failure logs and messages instead of dumping them", () => {
		const summary = buildSummary({
			manifest: makeManifest(),
			comparisons: [],
			failures: [
				{
					id: "capture",
					kind: "capture",
					message: "m".repeat(10_000),
					log: "l".repeat(50_000),
				},
			],
			warnings: ["w".repeat(10_000)],
			timings: timings(),
			status: "failed",
		})
		expect(summary.failures[0].message.length).toBeLessThan(2_100)
		expect(summary.failures[0].log!.length).toBeLessThan(4_100)
		expect(summary.warnings[0].length).toBeLessThan(1_100)
	})
})

describe("renderSummaryMarkdown", () => {
	it("is a concise, escaped run summary with a table of meaningful entries", () => {
		const summary = buildSummary({
			manifest: makeManifest(),
			comparisons: sampleComparisons(),
			failures: [
				{ id: "popup.stats-empty@desktop", kind: "comparison", message: "no before capture\nfor this change" },
			],
			warnings: ["the popup fixture took longer than expected"],
			timings: timings(),
			status: "failed",
		})
		const markdown = renderSummaryMarkdown(summary)
		expect(markdown).toContain(`# streamBuddy visual review — failed`)
		expect(markdown).toContain(RUN_ID)
		expect(markdown).toContain("| id | viewport | difference | semantic | geometry | before | after |")
		expect(markdown).toContain("`popup.default`")
		expect(markdown).toContain("`popup.connected`")
		expect(markdown).toContain("report.html")
		expect(markdown).toContain("**Timings:**")
		expect(markdown).not.toContain("data:image")
		expect(markdown).not.toContain("iVBOR")
		// no raw newlines from a failure message break the markdown list
		expect(markdown).toContain("no before capture for this change")
		expect(markdown.length).toBeLessThan(8_000)
	})

	it("has a meaningful all-unchanged summary", () => {
		const summary = buildSummary({
			manifest: makeManifest(),
			comparisons: [
				makeComparison("popup.default", "desktop", 0, {
					status: "unchanged",
					differencePercent: 0,
					differentPixels: 0,
					beforeSha256: "d".repeat(64),
					afterSha256: "d".repeat(64),
				}),
			],
			failures: [],
			warnings: [],
			timings: timings(),
			status: "pass",
		})
		const markdown = renderSummaryMarkdown(summary)
		expect(markdown).toContain("No visual changes")
		expect(markdown).not.toContain("## Changed and failed captures")
	})
})

describe("writeSummaries", () => {
	it("writes summary.json and summary.md inside the run directory", async () => {
		const root = await tempRoot("summary")
		const summary = buildSummary({
			manifest: makeManifest(),
			comparisons: sampleComparisons(),
			failures: [],
			warnings: [],
			timings: timings(),
			status: "changed",
		})
		const written = await writeSummaries(root, summary)
		expect(written.jsonPath).toBe(path.join(root, "summary.json"))
		expect(written.mdPath).toBe(path.join(root, "summary.md"))
		const json = JSON.parse(await readFile(written.jsonPath, "utf8")) as ReviewSummary
		expect(json).toEqual(summary)
		const markdown = await readFile(written.mdPath, "utf8")
		expect(markdown).toContain(RUN_ID)
		expect(markdown).toContain("1 changed")
	})
})

// ---------------------------------------------------------------------------------------------------------------------
// The offline report
// ---------------------------------------------------------------------------------------------------------------------

describe("escapeHtml", () => {
	it("escapes text and attribute contexts including quotes", () => {
		expect(escapeHtml(`<script>alert("x")</script> & 'quoted'`)).toBe(
			"&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt; &amp; &#39;quoted&#39;",
		)
	})
})

describe("writeReport", () => {
	it("writes a self-contained offline report with embedded PNGs and escaped run data", async () => {
		const root = await tempRoot("self-contained")
		const comparisons = [
			makeComparison("popup.default", "desktop", 0),
			makeComparison(EVIL_ID, "desktop", 1, { warnings: [EVIL_WARNING] }),
		]
		const manifest = makeManifest()
		const { pair } = await writeRun(root, comparisons, manifest)
		const summary = buildSummary({
			manifest,
			comparisons,
			failures: [{ id: "failure.evil", kind: "infrastructure", message: "could <not> build\nbecause <reason>" }],
			warnings: [EVIL_WARNING],
			timings: timings(),
			status: "failed",
		})
		const result = await writeReport({ runRoot: root, summary, manifest })

		expect(result.reportPath).toBe(path.join(root, "report.html"))
		expect(result.selfContained).toBe(true)
		expect(result.assetsDir).toBeUndefined()
		const html = await readFile(result.reportPath, "utf8")
		expect(Buffer.byteLength(html)).toBe(result.bytes)
		expect(html.startsWith("<!doctype html>")).toBe(true)
		expect(html).toContain("<title>")
		expect(html).toContain("streamBuddy")
		// images are embedded, never linked
		const imageSources = [...html.matchAll(/<img[^>]*\ssrc="([^"]*)"/g)].map((match) => match[1])
		expect(imageSources.length).toBeGreaterThanOrEqual(8)
		expect(imageSources.every((source) => source.startsWith("data:image/png;base64,"))).toBe(true)
		expect(html).toContain(`data:image/png;base64,${pair.toString("base64").slice(0, 40)}`)
		// no external or remote resources at all
		expect(html).not.toMatch(/https?:\/\//i)
		expect(html).not.toMatch(/<script[^>]+src=/i)
		expect(html).not.toMatch(/<link[^>]+href=/i)
		expect(html).not.toMatch(/@import/i)
		// every untrusted string is escaped, never raw
		expect(html).not.toContain(`<script>alert(1)</script>`)
		expect(html).not.toContain(`<img src=x onerror="alert(2)">`)
		expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;")
		expect(html).toContain("&lt;img src=x onerror=&quot;alert(2)&quot;&gt;")
		expect(html).toContain("&lt;b&gt;warning &amp; payload&lt;/b&gt;")
		// the review UI is present
		expect(html).toContain('id="filter-text"')
		expect(html).toContain('id="only-changed"')
		expect(html).toContain('id="only-failures"')
		expect(html).toContain('id="hide-unchanged"')
		expect(html).toContain('data-mode="split"')
		expect(html).toContain("data-enlarge")
		expect(html).toContain('id="modal"')
		expect(html).toContain("popup.default")
	})

	it("bundles report assets beside the report in portable mode", async () => {
		const root = await tempRoot("portable")
		const comparisons = [makeComparison("popup.default", "desktop", 0)]
		const manifest = makeManifest()
		await writeRun(root, comparisons, manifest)
		const summary = buildSummary({
			manifest,
			comparisons,
			failures: [],
			warnings: [],
			timings: timings(),
			status: "changed",
		})
		const result = await writeReport({ runRoot: root, summary, manifest, mode: "portable" })
		expect(result.selfContained).toBe(false)
		expect(result.assetsDir).toBe(path.join(root, "report-assets"))
		const html = await readFile(result.reportPath, "utf8")
		const imageSources = [...html.matchAll(/<img[^>]*\ssrc="([^"]*)"/g)].map((match) => match[1])
		expect(imageSources.length).toBe(4)
		expect(imageSources.every((source) => source.startsWith("report-assets/"))).toBe(true)
		expect(html).not.toContain("data:image/png")
		for (const source of imageSources) {
			const asset = await readFile(path.join(root, source))
			expect(asset.length).toBeGreaterThan(0)
		}
		expect(html).toMatch(/<a class="png-link" data-png="before" href="report-assets\/before\/capture-0\.png"/)
	})

	it("rejects a summary that references a missing or invalid PNG", async () => {
		const root = await tempRoot("broken-png")
		const comparisons = [makeComparison("popup.default", "desktop", 0)]
		const manifest = makeManifest()
		await writeRun(root, comparisons, manifest)
		const summary = buildSummary({
			manifest,
			comparisons: [{ ...comparisons[0], before: "before/does-not-exist.png" }],
			failures: [],
			warnings: [],
			timings: timings(),
			status: "changed",
		})
		await expectReviewError(() => writeReport({ runRoot: root, summary, manifest }), EXIT_CORRUPT)

		await writeFile(path.join(root, "before/not-a-png.png"), "this is not a png")
		const invalid = buildSummary({
			manifest,
			comparisons: [{ ...comparisons[0], before: "before/not-a-png.png" }],
			failures: [],
			warnings: [],
			timings: timings(),
			status: "changed",
		})
		await expectReviewError(() => writeReport({ runRoot: root, summary: invalid, manifest }), EXIT_CORRUPT)
	})

	it("refuses a report path that escapes the run directory", async () => {
		const root = await tempRoot("escape")
		const comparisons = [makeComparison("popup.default", "desktop", 0)]
		const manifest = makeManifest()
		await writeRun(root, comparisons, manifest)
		const summary = buildSummary({
			manifest,
			comparisons,
			failures: [],
			warnings: [],
			timings: timings(),
			status: "changed",
		})
		summary.report = "../escaped.html"
		await expectReviewError(() => writeReport({ runRoot: root, summary, manifest }), EXIT_INVALID)
	})
})

// ---------------------------------------------------------------------------------------------------------------------
// Offline regeneration
// ---------------------------------------------------------------------------------------------------------------------

async function prepareRegenerableRun(root: string): Promise<{ manifest: RunManifest; summary: ReviewSummary }> {
	const comparisons = sampleComparisons()
	const manifest = makeManifest()
	await writeRun(root, comparisons, manifest)
	const summary = buildSummary({
		manifest,
		comparisons,
		failures: [],
		warnings: [],
		timings: timings(),
		status: "changed",
	})
	await writeSummaries(root, summary)
	return { manifest, summary }
}

describe("regenerateReportFromRun", () => {
	it("rewrites report.html offline from summary.json and manifest.json", async () => {
		const root = await tempRoot("regenerate")
		const { summary } = await prepareRegenerableRun(root)
		const result = await regenerateReportFromRun(root)
		expect(result.reportPath).toBe(path.join(root, "report.html"))
		expect(result.selfContained).toBe(true)
		const html = await readFile(result.reportPath, "utf8")
		expect(html).toContain(summary.runId)
		expect(html).toContain("popup.connected")
		// no browser, no external resources
		expect(html).not.toMatch(/https?:\/\//i)
	})

	it("rejects a missing summary/manifest as invalid (exit 2)", async () => {
		const empty = await tempRoot("missing")
		await expectReviewError(() => regenerateReportFromRun(empty), EXIT_INVALID)

		const root = await tempRoot("missing-summary")
		await prepareRegenerableRun(root)
		await rm(path.join(root, "summary.json"))
		await expectReviewError(() => regenerateReportFromRun(root), EXIT_INVALID)
	})

	it("rejects corrupt, wrong-schema and mismatched inputs as corrupt (exit 5)", async () => {
		const broken = await tempRoot("corrupt")
		await prepareRegenerableRun(broken)
		await writeFile(path.join(broken, "summary.json"), "{ not json")
		await expectReviewError(() => regenerateReportFromRun(broken), EXIT_CORRUPT)

		const wrongSchema = await tempRoot("schema")
		await prepareRegenerableRun(wrongSchema)
		const summary = JSON.parse(await readFile(path.join(wrongSchema, "summary.json"), "utf8")) as ReviewSummary
		await writeFile(path.join(wrongSchema, "summary.json"), JSON.stringify({ ...summary, schemaVersion: 2 }))
		await expectReviewError(() => regenerateReportFromRun(wrongSchema), EXIT_CORRUPT)

		const mismatched = await tempRoot("mismatch")
		await prepareRegenerableRun(mismatched)
		const otherSummary = JSON.parse(await readFile(path.join(mismatched, "summary.json"), "utf8")) as ReviewSummary
		await writeFile(path.join(mismatched, "summary.json"), JSON.stringify({ ...otherSummary, runId: "different-run" }))
		await expectReviewError(() => regenerateReportFromRun(mismatched), EXIT_CORRUPT)
	})

	it("regenerates a fail-only run without screenshots", async () => {
		const root = await tempRoot("failures-only")
		const manifest = makeManifest()
		await writeFile(path.join(root, "manifest.json"), JSON.stringify(manifest))
		const summary = buildSummary({
			manifest,
			comparisons: [],
			failures: [{ id: "popup.default@desktop", kind: "capture", message: "browser crashed" }],
			warnings: [],
			timings: timings(),
			status: "failed",
		})
		await writeSummaries(root, summary)
		const result = await regenerateReportFromRun(root)
		const html = await readFile(result.reportPath, "utf8")
		expect(html).toContain("browser crashed")
		expect(html).toContain("failure-card")
		// failure-only runs have nothing to embed: no assets directory is written
		expect(result.assetsDir).toBeUndefined()
	})
})

// ---------------------------------------------------------------------------------------------------------------------
// Scenario list shape
// ---------------------------------------------------------------------------------------------------------------------

describe("popup and settings scenario lists", () => {
	function expectValid(list: ScenarioDefinition[], scope: string) {
		const ids = new Set<string>()
		const keys = new Set<string>()
		for (const scenario of list) {
			expect(scenario.scope).toBe(scope)
			expect(scenario.service).toBe("chrome")
			expect(scenario.id.startsWith(`${scope}.`)).toBe(true)
			expect(ids.has(scenario.id)).toBe(false)
			ids.add(scenario.id)
			expect(scenario.viewports.length).toBeGreaterThan(0)
			for (const viewport of scenario.viewports) {
				expect(Object.keys(VIEWPORTS)).toContain(viewport)
				const capture = `${scenario.id}.${viewport}`
				expect(keys.has(capture)).toBe(false)
				keys.add(capture)
			}
			const open = scenario.open
			if (open.kind !== "extension") throw new Error(`${scenario.id} does not open an extension page`)
			expect(open.path.startsWith("src/ui/")).toBe(true)
			expect(open.fixedTime).toBe("2026-10-14T20:00:00Z")
			expect(typeof scenario.assertReady).toBe("function")
			expect(typeof scenario.captureTarget).toBe("function")
		}
	}

	it("keeps popup scenario ids unique with real extension paths", () => {
		expectValid(POPUP_SCENARIOS, "popup")
		const ids = POPUP_SCENARIOS.map((scenario) => scenario.id)
		for (const expected of [
			"popup.default",
			"popup.unsupported-site",
			"popup.connected",
			"popup.signed-out",
			"popup.stats-populated",
			"popup.stats-empty",
			"popup.narrow",
		]) {
			expect(ids).toContain(expected)
		}
		expect(
			POPUP_SCENARIOS.every(
				(scenario) => scenario.open.kind === "extension" && scenario.open.path === "src/ui/action-popup/index.html",
			),
		).toBe(true)
	})

	it("covers every real settings route without duplicates", () => {
		expectValid(SETTINGS_SCENARIOS, "settings")
		const paths = new Set(
			SETTINGS_SCENARIOS.map((scenario) =>
				scenario.open.kind === "extension" ? scenario.open.path.split("#/options-page/")[1] : "",
			),
		)
		for (const route of ["Experience", "Playback", "Account", "Backup", "Guide", "Changelog", "install"]) {
			expect(paths.has(route)).toBe(true)
		}
		// one full-size scenario per route (8), plus the expanded account state and the narrow playback state
		expect(SETTINGS_SCENARIOS.length).toBe(10)
		expect(SETTINGS_SCENARIOS.some((scenario) => scenario.viewports.includes("narrow"))).toBe(true)
		expect(SETTINGS_SCENARIOS.some((scenario) => scenario.id.includes("expanded"))).toBe(true)
	})

	it("has no duplicate ids between the popup and settings lists", () => {
		const ids = [...POPUP_SCENARIOS, ...SETTINGS_SCENARIOS].map((scenario) => scenario.id)
		expect(new Set(ids).size).toBe(ids.length)
	})
})
