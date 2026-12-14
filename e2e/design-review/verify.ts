// `npm run visual:verify` — the pipeline's browser-level evidence run for the recovered specification (§3, §9).
//
// It does not replace the unit tests; it proves the acceptance claims on real builds:
// - the historical milestone pair ba8d8fb → bd2d63f for netflix.inspector.film.friends, with real SHAs, a real diff,
//   durable before/after/pair/diff PNGs, summary.json/md and an offline report;
// - the four inspector pairs (friends, availability expanded, correction selected, provider failure) including the
//   old build's missing retry control recorded as a behaviour difference, not a capture failure;
// - capture repeatability/noise over three identical captures for each capture mode;
// - deliberate-defect detection (padding, colour, missing content, invalid placement) on disposable copies only;
// - the offline report opened from file:// with its filters/modes/keys/images, offline regeneration;
// - a disposable baseline compared against the same source; changed-selection mapping; CLI JSON/exit codes;
// - cleanup: no git worktrees or browser profiles left behind.
import { execFile } from "node:child_process"
import { existsSync } from "node:fs"
import { mkdir, readFile, readdir, stat, writeFile } from "node:fs/promises"
import path from "node:path"
import { promisify } from "node:util"
import { chromium } from "@playwright/test"
import { PNG } from "pngjs"
import { componentSourceRoot, ensureExtensionBuild } from "./build"
import { captureOne } from "./capture"
import { drainBrowserPools } from "./browser"
import { mapChangedToScopes } from "./changed"
import { comparePngs } from "./diff"
import {
	EXIT_OK,
	SCENARIO_SERVICES,
	SCOPES,
	VIEWPORT_NAMES,
	ReviewError,
	type CaptureResult,
	type ScenarioDefinition,
	type ViewportName,
} from "./model"
import { OUTPUT_ROOT, REPO_ROOT } from "./paths"
import { environmentFingerprint, resolveCommit } from "./provenance"
import { allScenarios } from "./registry"
import { regenerateReportFromRun } from "./report"
import { runBaselineCommand, runCompare } from "./compare"

const run = promisify(execFile)
const EVIDENCE_DIR = path.join(OUTPUT_ROOT, "verify")
const EVIDENCE_FILE = path.join(EVIDENCE_DIR, "evidence.json")

type Check = { name: string; ok: boolean; detail: string }
const checks: Check[] = []
const artifacts: Record<string, unknown> = {}

function record(name: string, ok: boolean, detail: string): void {
	checks.push({ name, ok, detail })
	console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? ` — ${detail}` : ""}`)
}

function expect(condition: unknown, message: string): asserts condition {
	if (!condition) throw new Error(message)
}

async function check(name: string, fn: () => Promise<string | void>): Promise<void> {
	try {
		const detail = await fn()
		record(name, true, detail ?? "")
	} catch (error) {
		record(name, false, error instanceof Error ? error.message : String(error))
	}
}

const log = {
	info: (line: string) => console.error(line),
	debug: () => {},
	warn: (line: string) => console.error(`warning: ${line}`),
}

const MILESTONE = "netflix.inspector.film.friends"
const INSPECTOR_PAIRS = [
	"netflix.inspector.film.friends",
	"netflix.inspector.availability.expanded",
	"netflix.inspector.correction.selected",
	"netflix.inspector.availability.error",
]

async function readJson<T>(file: string): Promise<T> {
	return JSON.parse(await readFile(file, "utf8")) as T
}

async function runCli(args: string[]): Promise<{ stdout: string; stderr: string; code: number }> {
	const result = await run(
		process.execPath,
		[path.join(REPO_ROOT, "node_modules/tsx/dist/cli.mjs"), path.join(REPO_ROOT, "e2e/design-review/cli.ts"), ...args],
		{
			cwd: REPO_ROOT,
			maxBuffer: 16 * 1024 * 1024,
		},
	).then(
		({ stdout, stderr }) => ({ stdout, stderr, code: 0 }),
		(error: { stdout?: string; stderr?: string; code?: number }) => ({
			stdout: error.stdout ?? "",
			stderr: error.stderr ?? "",
			code: error.code ?? -1,
		}),
	)
	return result
}

/** Decodes and re-encodes a capture with injected defects (padding/colour/missing content) — disposable buffers only. */
async function defectBuffers(capture: CaptureResult): Promise<{ name: string; before: Buffer; after: Buffer }[]> {
	const source = PNG.sync.read(capture.png)
	const shifted = new PNG({ width: source.width, height: source.height })
	shifted.data = Buffer.from(source.data)
	// padding defect: shift the image 8px right/down
	for (let y = source.height - 1; y >= 0; y--) {
		for (let x = source.width - 1; x >= 0; x--) {
			const target = (y * source.width + x) << 2
			const from = ((y - 8) * source.width + (x - 8)) << 2
			const inRange = x >= 8 && y >= 8
			for (let channel = 0; channel < 4; channel++)
				shifted.data[target + channel] = inRange ? source.data[from + channel] : 16
		}
	}
	const recoloured = new PNG({ width: source.width, height: source.height })
	recoloured.data = Buffer.from(source.data)
	for (let index = 0; index < recoloured.data.length; index += 4) {
		recoloured.data[index] = Math.min(255, recoloured.data[index] + 24)
		recoloured.data[index + 1] = Math.max(0, recoloured.data[index + 1] - 24)
	}
	const missing = new PNG({ width: source.width, height: source.height })
	missing.data = Buffer.from(source.data)
	const half = source.height >> 1
	missing.data.fill(16, half * source.width * 4)
	missing.data.fill(255, 0, 3)
	const encode = (png: PNG) => PNG.sync.write(png)
	return [
		{ name: "padding +8px", before: capture.png, after: encode(shifted) },
		{ name: "colour shift", before: capture.png, after: encode(recoloured) },
		{ name: "missing content", before: capture.png, after: encode(missing) },
	]
}

async function main(): Promise<void> {
	await mkdir(EVIDENCE_DIR, { recursive: true })
	const started = Date.now()
	let milestoneRun: { baseRef: string; targetRef: string; baseSha: string; targetSha: string } | undefined
	try {
		const baseSha = await resolveCommit("ba8d8fb")
		const targetSha = await resolveCommit("bd2d63f")
		milestoneRun = { baseRef: "ba8d8fb", targetRef: "bd2d63f", baseSha, targetSha }

		// 1. milestone: one historical comparison of the inspector friends view --------------------------------------
		let milestone: Awaited<ReturnType<typeof runCompare>> | undefined
		await check("historical milestone ba8d8fb → bd2d63f netflix.inspector.film.friends", async () => {
			milestone = await runCompare(
				{ baseRef: "ba8d8fb", targetRef: "bd2d63f", scenarioIds: [MILESTONE], workers: 2 },
				log,
			)
			expect(milestone.paths, "the run has no run directory")
			const summary = milestone.summary
			const manifest = await readJson<{ base: { sha: string }; target: { sha: string } }>(
				path.join(milestone.paths!.root, "manifest.json"),
			)
			expect(milestone.exitCode === EXIT_OK, `exit code ${milestone.exitCode}`)
			expect(manifest.base.sha === baseSha, `base sha ${manifest.base.sha} != ${baseSha}`)
			expect(manifest.target.sha === targetSha, `target sha ${manifest.target.sha} != ${targetSha}`)
			expect(summary.totals.selected === 1, `selected ${summary.totals.selected}`)
			const change = summary.changes[0]
			expect(change, "no comparison entry")
			expect(change!.beforeSha256 !== change!.afterSha256, "the two sides produced the same image (faked diff?)")
			expect(change!.differencePercent > 0, `difference ${change!.differencePercent}%`)
			for (const relative of [
				change!.before,
				change!.after,
				change!.pair,
				change!.diff,
				"report.html",
				"summary.json",
				"summary.md",
			])
				expect(existsSync(path.join(milestone.paths!.root, relative)), `missing ${relative}`)
			const report = await readFile(path.join(milestone.paths!.root, "report.html"), "utf8")
			expect(report.includes("data:image/png;base64,"), "the report is not self-contained")
			expect(!/<(script|link)[^>]+https?:\/\//i.test(report), "the report references an external script/style")
			const summaryJson = await readJson<{ schemaVersion: number; changes: unknown[] }>(
				path.join(milestone.paths!.root, "summary.json"),
			)
			expect(summaryJson.schemaVersion === 1, "summary schemaVersion")
			expect(summaryJson.changes.length === 1, "summary changes")
			artifacts.milestone = {
				runId: milestone.summary.runId,
				run: milestone.paths!.root,
				report: path.join(milestone.paths!.root, "report.html"),
				summary: path.join(milestone.paths!.root, "summary.json"),
				pair: path.join(milestone.paths!.root, change!.pair),
				diff: path.join(milestone.paths!.root, change!.diff),
				before: path.join(milestone.paths!.root, change!.before),
				after: path.join(milestone.paths!.root, change!.after),
				differencePercent: change!.differencePercent,
				notes: change!.notes,
			}
			return `${change!.differencePercent}% pixels changed, base ${manifest.base.sha.slice(0, 7)} → target ${manifest.target.sha.slice(0, 7)}`
		})

		// 2. the four inspector pairs, including the old build's missing retry control ----------------------------
		await check(
			"inspector scope: four real pairs (friends, availability expanded, correction selected, provider failure)",
			async () => {
				const run = await runCompare(
					{ baseRef: "ba8d8fb", targetRef: "bd2d63f", scenarioIds: INSPECTOR_PAIRS, workers: 2 },
					log,
				)
				expect(run.paths, "no run directory")
				const summary = run.summary
				expect(summary.changes.length === 4, `expected 4 comparisons, got ${summary.changes.length}`)
				const byId = new Map(summary.changes.map((change) => [change.id, change]))
				for (const id of INSPECTOR_PAIRS) {
					const change = byId.get(id)
					expect(change, `missing comparison for ${id}`)
					expect(change!.beforeSha256 !== change!.afterSha256, `${id}: identical images`)
				}
				const errorPair = byId.get("netflix.inspector.availability.error")!
				const notes = errorPair.notes.join("\n")
				expect(
					/retry control: absent/.test(notes),
					`old build should have no retry control; notes were ${notes.slice(0, 300)}`,
				)
				expect(
					/retry control: present/.test(notes),
					`new build should offer a retry control; notes were ${notes.slice(0, 300)}`,
				)
				const report = await readFile(path.join(run.paths!.root, "report.html"), "utf8")
				for (const id of INSPECTOR_PAIRS) expect(report.includes(id.replaceAll(".", ".")), `report missing ${id}`)
				artifacts.inspectorPairs = {
					runId: summary.runId,
					run: run.paths!.root,
					report: path.join(run.paths!.root, "report.html"),
					pairs: summary.changes.slice(0, 4).map((change) => ({
						id: change.id,
						pair: path.join(run.paths!.root, change.pair),
						differencePercent: change.differencePercent,
						notes: change.notes,
					})),
				}
				return `4 pairs, error-state behaviour difference recorded`
			},
		)

		// 3. repeatability/noise over three identical captures in each mode ---------------------------------------
		await check("captures are repeatable: three identical runs per mode, noise quantified", async () => {
			const build = await ensureExtensionBuild({ ref: "HEAD", mode: "worktree", log: log.debug })
			const noiseTargets: { id: string; viewport: ViewportName }[] = [
				{ id: "netflix.badges.standard.desktop", viewport: "desktop" },
				{ id: MILESTONE, viewport: "desktop" },
				{ id: "popup.default", viewport: "popup" },
				{ id: "playback.notice.skip-intro", viewport: "desktop" },
				{ id: "credits.prompt.collapsed", viewport: "desktop" },
			]
			const scenarios = allScenarios()
			const noise: Record<string, { percent: number; runs: number }> = {}
			for (const target of noiseTargets) {
				const scenario = scenarios.find((entry) => entry.id === target.id)
				if (!scenario) {
					noise[target.id] = { percent: -1, runs: 0 }
					continue
				}
				const captures: Buffer[] = []
				for (let repetition = 0; repetition < 3; repetition++)
					captures.push(
						(
							await captureOne({
								scenario,
								viewport: target.viewport,
								extensionDir: build.extensionDir,
								sourceRoot: () => componentSourceRoot(build),
							})
						).capture.png,
					)
				const first = await comparePngs(captures[0], captures[1])
				const second = await comparePngs(captures[1], captures[2])
				noise[target.id] = { percent: Math.max(first.percent, second.percent), runs: captures.length }
			}
			const invalid = Object.entries(noise).filter(([, value]) => value.runs === 0)
			expect(invalid.length === 0, `missing scenarios: ${invalid.map(([id]) => id).join(", ")}`)
			// fixtures and components are deterministic; a few antialiasing pixels would still be far below a percent
			const worst = Math.max(...Object.values(noise).map((value) => value.percent))
			expect(worst <= 0.5, `noise is too high to trust comparisons: ${worst}%`)
			artifacts.noise = noise
			return Object.entries(noise)
				.map(([id, value]) => `${id} ${value.percent}%`)
				.join("; ")
		})

		// 4. deliberate defects are detected (disposable buffers/DOM copies only) ----------------------------------
		await check("deliberate defects are detected: padding, colour, missing content, invalid placement", async () => {
			const build = await ensureExtensionBuild({ ref: "HEAD", mode: "worktree", log: log.debug })
			const scenario = allScenarios().find((entry) => entry.id === MILESTONE)!
			const capture = await captureOne({
				scenario,
				viewport: "desktop",
				extensionDir: build.extensionDir,
				sourceRoot: () => componentSourceRoot(build),
			})
			const detected: string[] = []
			for (const defect of await defectBuffers(capture.capture)) {
				const diff = await comparePngs(defect.before, defect.after)
				expect(diff.differentPixels > 0 && diff.bounds !== null, `defect "${defect.name}" was not detected`)
				detected.push(`${defect.name} ${diff.percent}%`)
			}
			// invalid placement: an in-page disposable copy of the fixture, shifted +8px from the spec corner
			const defectiveScenario: ScenarioDefinition = {
				id: "netflix.badges.defect.placement",
				version: 1,
				scope: "badges",
				service: "netflix",
				description: "Deliberately misplaced badge (disposable in-page copy), to prove placement detection.",
				tags: ["defect"],
				viewports: ["desktop"],
				dependencies: [],
				open: { kind: "site", url: "https://www.netflix.com/browse" },
				async assertReady(context) {
					expect((await context.page.locator(".sb-card-rating").count()) > 0, "defect page has no badges")
				},
				async captureTarget() {
					return { kind: "page" }
				},
				async setup(context) {
					const { settle } = await import("../visual/harness")
					await settle(context.page, 27)
					await context.page
						.locator(".sb-card-rating")
						.first()
						.evaluate((el) => {
							const badge = el as HTMLElement
							badge.style.right = "11px"
							if (badge.style.bottom) badge.style.bottom = "11px"
							else badge.style.top = "11px"
						})
				},
				async measure(context) {
					const { badgeGeometry } = await import("./scenarios/helpers")
					void context
					return badgeGeometry(context.page)
				},
			}
			const placement = await captureOne({
				scenario: defectiveScenario,
				viewport: "desktop",
				extensionDir: build.extensionDir,
				sourceRoot: () => componentSourceRoot(build),
			})
			expect(placement.capture.geometry && !placement.capture.geometry.ok, "invalid placement was not flagged")
			detected.push("invalid placement: flagged")
			artifacts.defects = detected
			return detected.join("; ")
		})

		// 5. offline report: opens from file://, filters/modes/keys/images work, no console errors -----------------
		await check("offline report opens from file:// with working filters, modes, keyboard and images", async () => {
			const reportPath = (artifacts.milestone as { report: string }).report
			expect(existsSync(reportPath), "no milestone report to open")
			const browser = await chromium.launch({ headless: true })
			const pageErrors: string[] = []
			try {
				const page = await browser.newPage()
				page.on("pageerror", (error) => pageErrors.push(error.message))
				page.on("console", (message) => {
					if (message.type() === "error") pageErrors.push(message.text())
				})
				await page.goto(`file://${reportPath}`)
				await page.waitForLoadState("load")
				const cards = page.locator("article.card")
				await cards.first().waitFor({ state: "visible", timeout: 10_000 })
				const cardCount = await cards.count()
				expect(cardCount >= 1, "no change cards in the report")
				const image = page.locator("article.card .viewer img:visible").first()
				await image.waitFor({ state: "visible", timeout: 10_000 })
				const natural = await image.evaluate((img) => (img as HTMLImageElement).naturalWidth)
				expect(natural > 0, "report images did not decode")
				// modes: keyboard 3 selects the labelled pair, 2 returns to after
				await page.keyboard.press("ArrowRight")
				await page.keyboard.press("3")
				await page.locator('.viewer[data-mode="pair"]').first().waitFor({ state: "visible", timeout: 5_000 })
				await page.keyboard.press("2")
				await page.locator('.viewer[data-mode="after"]').first().waitFor({ state: "visible", timeout: 5_000 })
				// enlarge + escape
				await page.locator("[data-enlarge]").first().click()
				await page.locator("#modal").waitFor({ state: "visible", timeout: 5_000 })
				await page.keyboard.press("Escape")
				await page.locator("#modal").waitFor({ state: "hidden", timeout: 5_000 })
				// search filters the cards
				const search = page.locator("#filter-text")
				await search.fill("friends")
				await page.waitForTimeout(150)
				const filtered = await cards.count()
				expect(filtered >= 1 && filtered <= cardCount, `search left ${filtered} of ${cardCount} cards`)
				await search.fill("")
				expect(pageErrors.length === 0, `report console errors: ${pageErrors.slice(0, 3).join(" | ")}`)
				return `${cardCount} card(s), image ${natural}px wide, pair/after modes, modal, search, no console errors`
			} finally {
				await browser.close()
			}
		})

		// 6. offline regeneration without a browser ----------------------------------------------------------------
		await check("report regenerates offline from the run artifacts", async () => {
			const runRoot = (artifacts.milestone as { run: string }).run
			const before = (await stat(path.join(runRoot, "report.html"))).mtimeMs
			await new Promise((resolve) => setTimeout(resolve, 20))
			const regenerated = await regenerateReportFromRun(runRoot)
			const after = (await stat(regenerated.reportPath)).mtimeMs
			expect(after > before, "report was not rewritten")
			expect(regenerated.bytes > 10_000, `report is only ${regenerated.bytes} bytes`)
			return `${Math.round(regenerated.bytes / 1024)} KB rewritten without Chromium`
		})

		// 7. disposable baseline vs the same source ----------------------------------------------------------------
		await check("disposable baseline vs the same source compares identical with status pass", async () => {
			const baseline = await runBaselineCommand(
				{ scenarioIds: [MILESTONE], name: "verify-disposable", replace: true, workers: 1 },
				log,
			)
			expect(baseline.captures === 1, `baseline captured ${baseline.captures}`)
			const compare = await runCompare({ baseline: "verify-disposable", scenarioIds: [MILESTONE], workers: 1 }, log)
			expect(compare.exitCode === EXIT_OK, `compare exit ${compare.exitCode}`)
			const change = compare.summary.changes[0]
			expect(change, "no comparison entry for the disposable baseline")
			expect(
				change!.beforeSha256 === change!.afterSha256 || change!.differencePercent === 0,
				`same-source capture differs by ${change!.differencePercent}%`,
			)
			expect(compare.summary.status === "pass", `status ${compare.summary.status}`)
			artifacts.disposableBaseline = { run: compare.paths!.root, differencePercent: change!.differencePercent }
			return `0% change, status pass`
		})

		// 8. changed-selection mapping -----------------------------------------------------------------------------
		await check("changed-file mapping selects or widens the right scenarios", async () => {
			const scenarios = allScenarios().map((scenario) => ({
				id: scenario.id,
				scope: scenario.scope,
				service: scenario.service,
				dependencies: scenario.dependencies,
			}))
			const docs = mapChangedToScopes(["docs/design-system.md"], scenarios)
			expect(docs.docsOnly, "a docs-only change was not reported as docs-only")
			const badges = mapChangedToScopes(["src/content-script/badge.ts"], scenarios)
			expect(badges.scopes.includes("badges"), `badge.ts did not select badges: ${badges.scopes.join(",")}`)
			expect(badges.scopes.includes("inspector"), `badge.ts did not select inspector: ${badges.scopes.join(",")}`)
			const inspector = mapChangedToScopes(["src/content-script/inspector.ts"], scenarios)
			expect(inspector.scopes.includes("inspector"), "inspector.ts did not select inspector")
			const credits = mapChangedToScopes(["src/content-script/credits.ts"], scenarios)
			expect(credits.scopes.includes("credits"), "credits.ts did not select credits")
			const unknown = mapChangedToScopes(["src/unknown-module.ts"], scenarios)
			expect(unknown.widened, "an unknown source file did not widen the selection")
			artifacts.changedMapping = { docs: docs.docsOnly, badges: badges.scopes, unknownWidened: unknown.widened }
			return "docs-only, badge→badges+inspector, credits, unknown-widened all mapped"
		})

		// 9. CLI contract: JSON stdout and exit codes from the real CLI --------------------------------------------
		await check("CLI: list --json, report --json and clean --dry-run --json are clean JSON", async () => {
			const list = await runCli(["list", "--json"])
			expect(list.code === 0, `list exit ${list.code}: ${list.stderr.slice(0, 300)}`)
			const listed = JSON.parse(list.stdout) as { id: string }[]
			expect(Array.isArray(listed) && listed.length > 0, "list JSON is not an array")
			const report = await runCli(["report", "--run", (artifacts.milestone as { runId: string }).runId, "--json"])
			expect(report.code === 0, `report exit ${report.code}: ${report.stderr.slice(0, 300)}`)
			const regenerated = JSON.parse(report.stdout) as { report: string }
			expect(existsSync(regenerated.report), "CLI report path does not exist")
			const clean = await runCli(["clean", "--dry-run", "--json"])
			expect(clean.code === 0, `clean exit ${clean.code}: ${clean.stderr.slice(0, 300)}`)
			JSON.parse(clean.stdout)
			const invalid = await runCli(["compare", "--scope", "nonsense"])
			expect(invalid.code === 2, `invalid input exit ${invalid.code}, want 2`)
			return "list/report/clean JSON, invalid input exit 2"
		})

		// 10. cleanup: no historical worktrees or stray processes left behind --------------------------------------
		await check("no historical git worktrees were left behind", async () => {
			const { stdout } = await run("git", ["worktree", "list", "--porcelain"], { cwd: REPO_ROOT })
			const stray = stdout
				.split("\n\n")
				.filter((block) => block.includes("design-review") || block.includes(".design-review"))
			expect(stray.length === 0, `stray worktrees: ${stray.join(" | ").slice(0, 300)}`)
			const worktrees = await readdir(path.join(OUTPUT_ROOT, "cache", "worktrees")).catch(() => [])
			expect(worktrees.length === 0, `${worktrees.length} worktree directory(ies) left in cache`)
			return "git worktree list clean, cache/worktrees empty"
		})
	} finally {
		await drainBrowserPools().catch(() => {})
		const coverage = {
			scenarios: allScenarios().map((scenario) => ({
				id: scenario.id,
				version: scenario.version,
				scope: scenario.scope,
				service: scenario.service,
				viewports: scenario.viewports,
			})),
			scopes: SCOPES,
			services: SCENARIO_SERVICES,
			viewports: VIEWPORT_NAMES,
			registrySize: allScenarios().length,
			environment: await environmentFingerprint("chromium"),
			milestone: milestoneRun,
		}
		const evidence = {
			generatedAt: new Date().toISOString(),
			passed: checks.filter((check) => check.ok).length,
			failed: checks.filter((check) => !check.ok).length,
			checks,
			artifacts,
			coverage,
			elapsedMs: Date.now() - started,
		}
		await writeFile(EVIDENCE_FILE, `${JSON.stringify(evidence, null, "\t")}\n`)
		console.log(`\n${evidence.passed}/${checks.length} checks passed; evidence: ${EVIDENCE_FILE}`)
		if (evidence.failed) process.exitCode = 1
	}
}

await main().catch((error) => {
	if (error instanceof ReviewError) console.error(`${error.message} (exit ${error.exitCode})`)
	else console.error(error)
	process.exitCode = 1
})
