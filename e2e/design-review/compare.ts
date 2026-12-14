// The comparison pipeline behind `npm run visual:compare` (plus the standalone baseline/capture commands).
//
// Two sides, one driver: the current scenario/browser/capture/diff code runs against two different extension builds
// (a historical base ref and a target ref or the working tree), or against a named baseline and the working tree. The
// run directory, manifest, summaries and offline report are written exactly as the recovered specification describes.
import { readFile } from "node:fs/promises"
import path from "node:path"
import { assertDistinctSides, ensureExtensionBuild } from "./build"
import { captureSelection } from "./capture"
import { changedFiles, mapChangedToScopes, narrowMapping } from "./changed"
import { comparePngs } from "./diff"
import {
	EXIT_INVALID,
	EXIT_MISSING_BASELINE,
	EXIT_OK,
	EXIT_REGRESSION,
	VIEWPORT_NAMES,
	captureKey,
	ReviewError,
	type BaselineManifest,
	type BuildProvenance,
	type CaptureManifestEntry,
	type CaptureResult,
	type ComparisonEntry,
	type EnvironmentFingerprint,
	type RunManifest,
	type RunPaths,
	type ScenarioService,
	type Scope,
	type ReviewSummary,
	type ReviewTimings,
	type ViewportName,
} from "./model"
import {
	BASELINES_DIR,
	atomicWrite,
	newRunId,
	prepareRunDirectory,
	relativeToRepo,
	relativeToRun,
	runPaths,
	writeJsonAtomic,
} from "./paths"
import { driverFingerprint, environmentFingerprint, fixturesFingerprint, sha256 } from "./provenance"
import { allScenarios, registrySnapshot, scenarioKnown, selectScenarios, type SelectedScenario } from "./registry"
import { writeReport } from "./report"
import { defaultStorage } from "./storage"
import { buildSummary, writeSummaries } from "./summary"

export interface LogSink {
	info(line: string): void
	debug(line: string): void
	warn(line: string): void
}

export interface CompareRequest {
	baseline?: string
	baseRef?: string
	targetRef?: string
	scopes?: Scope[]
	services?: ScenarioService[]
	scenarioIds?: string[]
	viewports?: ViewportName[]
	all?: boolean
	changed?: boolean
	explain?: boolean
	workers?: number
	noCache?: boolean
	threshold?: number
	strict?: boolean
	budgetPercent?: number
	open?: boolean
	json?: boolean
	verbose?: boolean
	allowSameSource?: boolean
}

export interface CompareResult {
	paths?: RunPaths
	summary: ReviewSummary
	exitCode: number
}

const DEFAULT_BASELINE = "default"

function emptyTimings(): ReviewTimings {
	return { totalMs: 0, resolveMs: 0, buildsMs: 0, capturesMs: 0, comparisonsMs: 0, reportMs: 0 }
}

/** Builds the provenance entry for a side that comes from a named baseline rather than a built extension. */
function baselineProvenance(baseline: BaselineManifest): BuildProvenance {
	const content = sha256(
		JSON.stringify(baseline.captures.map((capture) => [capture.scenarioId, capture.viewport, capture.sha256])),
	)
	return {
		ref: `baseline:${baseline.name}`,
		sha: "",
		dirty: false,
		sourceFingerprint: content,
		extensionDir: "",
		buildMs: 0,
		cacheHit: true,
		buildFlags: {},
		warnings: [],
	}
}

/** The selection after explicit filters, a changed-files mapping, and registry validation. */
async function resolveSelection(
	request: CompareRequest,
	log: LogSink,
): Promise<{
	selected: SelectedScenario[]
	reasons: string[]
	docsOnly: boolean
	files: string[]
}> {
	// the changed-file mapping wants each scenario's dependency list, which the report snapshot does not carry
	const snapshot = allScenarios().map((scenario) => ({
		id: scenario.id,
		scope: scenario.scope,
		service: scenario.service,
		dependencies: scenario.dependencies,
	}))
	if (request.changed) {
		const files = await changedFiles({ baseRef: request.baseRef })
		const mapped = mapChangedToScopes(files, snapshot)
		if (request.explain) {
			log.info(`changed files (${files.length}):`)
			for (const file of files) log.info(`  ${file}`)
			log.info("scope mapping reasons:")
			for (const reason of mapped.reasons) log.info(`  ${reason}`)
		}
		if (mapped.docsOnly || !mapped.scopes.length) {
			log.info("no relevant scenarios: the changed files are documentation/test-only")
			return { selected: [], reasons: mapped.reasons, docsOnly: true, files }
		}
		// explicit --scope/--service/--scenario narrow the changed-file mapping (AND between categories)
		const narrowed = narrowMapping(
			mapped,
			{ scopes: request.scopes, services: request.services, scenarioIds: request.scenarioIds },
			snapshot,
		)
		if (narrowed.docsOnly || !narrowed.scopes.length) {
			log.info("no relevant scenarios after applying the explicit filters")
			return { selected: [], reasons: narrowed.reasons, docsOnly: true, files }
		}
		const selected = selectScenarios({
			scopes: narrowed.scopes,
			services: narrowed.services.length ? narrowed.services : undefined,
			scenarioIds: narrowed.scenarioIds.length ? narrowed.scenarioIds : undefined,
			viewports: request.viewports,
		})
		return { selected, reasons: narrowed.reasons, docsOnly: false, files }
	}
	const selected = selectScenarios({
		scopes: request.all ? undefined : request.scopes,
		services: request.services,
		scenarioIds: request.scenarioIds,
		viewports: request.viewports,
	})
	return { selected, reasons: [], docsOnly: false, files: [] }
}

/** One capture entry written next to its PNG in the run directory. */
function captureEntry(capture: CaptureResult, relative: string): CaptureManifestEntry {
	return {
		scenarioId: capture.scenarioId,
		scenarioVersion: capture.scenarioVersion,
		viewport: capture.viewport,
		mode: capture.mode,
		png: relative,
		sha256: sha256(capture.png),
		width: capture.width,
		height: capture.height,
		geometryStatus: capture.geometry ? (capture.geometry.ok ? "pass" : "fail") : "skipped",
		behaviourStatus: capture.behaviour ? (capture.behaviour.ok ? "pass" : "fail") : "skipped",
		geometryProblems: capture.geometry?.problems ?? [],
		behaviourProblems: capture.behaviour?.problems ?? [],
		behaviourNotes: capture.behaviour?.notes ?? [],
		interactions: capture.interactions,
		warnings: capture.warnings,
	}
}

/**
 * The policy that turns one comparison's inputs into a review status and an exit-code-worthy regression flag.
 * A regression is something the target side introduced: more failing behaviour/placement checks on the target than on
 * the base. Failures both sides share are pre-existing product findings (reported in the geometry/semantic columns) and
 * are not regressions. Counts rather than messages, since a shared failure's message can carry different measurements.
 */
export function classifyComparison(input: {
	baseBehaviourProblems: number
	afterBehaviourProblems: number
	baseGeometryProblems: number
	afterGeometryProblems: number
	changed: boolean
	noiseOnly: boolean
}): {
	status: "failed" | "changed" | "unchanged"
	regression: boolean
	semanticRegression: boolean
	geometryRegression: boolean
} {
	const semanticRegression = input.afterBehaviourProblems > input.baseBehaviourProblems
	const geometryRegression = input.afterGeometryProblems > input.baseGeometryProblems
	const regression = semanticRegression || geometryRegression
	return {
		semanticRegression,
		geometryRegression,
		regression,
		status: regression ? "failed" : input.noiseOnly ? "unchanged" : input.changed ? "changed" : "unchanged",
	}
}

function noteDifferences(baseNotes: string[], targetNotes: string[]): string[] {
	const notes: string[] = []
	if (baseNotes.join("\n") !== targetNotes.join("\n")) {
		const before = baseNotes.length ? baseNotes.join(" | ") : "(none)"
		const after = targetNotes.length ? targetNotes.join(" | ") : "(none)"
		notes.push(`behaviour notes changed: ${before} → ${after}`)
	}
	return notes
}

/** Runs the whole comparison and returns the summary plus the process exit code the spec assigns. */
export async function runCompare(request: CompareRequest, log: LogSink): Promise<CompareResult> {
	const started = Date.now()
	const timings = emptyTimings()
	let exitCode: number = EXIT_OK

	// 1. selection -----------------------------------------------------------------------------------------------------
	const resolveStart = Date.now()
	const selection = await resolveSelection(request, log)
	if (selection.docsOnly || !selection.selected.length) {
		const summary = {
			schemaVersion: 1 as const,
			runId: "",
			mode: "capture" as const,
			baseline: request.baseRef ?? request.baseline ?? DEFAULT_BASELINE,
			status: "no-relevant-tests" as const,
			totals: { selected: 0, captured: 0, changed: 0, unchanged: 0, failed: 0, warnings: 0 },
			changes: [],
			failures: [],
			warnings: [`no relevant visual tests: ${selection.reasons.join("; ") || "docs-only changes"}`],
			timings: { ...emptyTimings(), totalMs: Date.now() - started },
			report: "",
		} satisfies ReviewSummary
		log.info(summary.warnings[0])
		timings.resolveMs = Date.now() - resolveStart
		return { summary, exitCode: EXIT_OK }
	}
	const captureCount = selection.selected.reduce((total, entry) => total + entry.viewports.length, 0)
	log.info(
		`selected ${selection.selected.length} scenario(s), ${captureCount} capture(s)` +
			(request.all ? " (all scopes)" : request.scopes?.length ? ` (scope ${request.scopes.join(",")})` : ""),
	)

	// 2. sides and builds ----------------------------------------------------------------------------------------------
	const baseIsBaseline = !request.baseRef
	const baselineName = request.baseline ?? DEFAULT_BASELINE
	let baseline: BaselineManifest | undefined
	let base: BuildProvenance
	let target: BuildProvenance
	const buildWarnings: string[] = []
	const buildsStart = Date.now()
	try {
		if (baseIsBaseline) {
			baseline = await defaultStorage.readBaseline(baselineName)
			const compatibility = await defaultStorage.validateBaseline(baseline, {
				knownScenario: scenarioKnown,
				knownViewport: (viewport: string) => VIEWPORT_NAMES.includes(viewport as ViewportName),
			})
			if (!compatibility.ok) {
				throw new ReviewError(
					EXIT_MISSING_BASELINE,
					`baseline "${baselineName}" is missing or incompatible with the current scenarios:\n- ${compatibility.problems.join("\n- ")}`,
				)
			}
			const missing = selection.selected.flatMap(({ scenario, viewports }) =>
				viewports
					.filter(
						(viewport) =>
							!baseline!.captures.some(
								(capture) => captureKey(capture.scenarioId, capture.viewport) === captureKey(scenario.id, viewport),
							),
					)
					.map((viewport) => `${scenario.id} @ ${viewport}`),
			)
			if (missing.length) {
				throw new ReviewError(
					EXIT_MISSING_BASELINE,
					`baseline "${baselineName}" has no capture for: ${missing.join(", ")}; run "npm run visual:baseline" for them`,
				)
			}
			base = baselineProvenance(baseline)
		} else {
			log.info(`building base ref ${request.baseRef}`)
			base = await ensureExtensionBuild({
				ref: request.baseRef!,
				mode: "ref",
				noCache: request.noCache,
				log: log.debug,
			})
		}
		log.info(request.targetRef ? `building target ref ${request.targetRef}` : "building the working tree")
		target = request.targetRef
			? await ensureExtensionBuild({ ref: request.targetRef, mode: "ref", noCache: request.noCache, log: log.debug })
			: await ensureExtensionBuild({ ref: "HEAD", mode: "worktree", noCache: request.noCache, log: log.debug })
		if (!request.allowSameSource) assertDistinctSides(base, target)
		else log.warn("--allow-same-source: both sides have the same source fingerprint; this is a diagnostic run only")
		buildWarnings.push(...base.warnings, ...target.warnings)
		timings.buildsMs = Date.now() - buildsStart
	} catch (error) {
		if (error instanceof ReviewError) throw error
		throw new ReviewError(
			3,
			`could not prepare the compared builds: ${error instanceof Error ? error.message : String(error)}`,
		)
	}
	const environment: EnvironmentFingerprint = await environmentFingerprint("chromium")
	const inputs = { fixtures: await fixturesFingerprint(), driver: await driverFingerprint() }
	timings.resolveMs = Math.max(0, Date.now() - started - timings.buildsMs)
	const warnings = [...buildWarnings]
	// A baseline captured from the same build inputs cannot "change" visually: any difference is capture noise. The
	// comparison still records it (and the report shows it) but it is not a review failure.
	const sameSourceBaseline =
		baseIsBaseline &&
		Boolean(baseline?.sourceFingerprint) &&
		baseline?.sourceFingerprint === target.sourceFingerprint &&
		baseline?.fixturesFingerprint === inputs.fixtures &&
		baseline?.driverFingerprint === inputs.driver
	if (sameSourceBaseline) {
		warnings.push(
			"the baseline and the comparison side have identical source, fixture and driver fingerprints: pixel differences are capture noise, not changes",
		)
	}
	if (baseline) {
		if (baseline.environment.badgeFont !== environment.badgeFont)
			warnings.push("baseline was captured with a different badge font hash: fonts may cause pixel noise")
		if (baseline.environment.deviceScaleFactor !== environment.deviceScaleFactor)
			warnings.push("baseline was captured at a different device scale factor: incompatible pixels")
		if (baseline.environment.browser !== environment.browser)
			warnings.push("baseline browser differs from the comparison browser: pixels may be noisy")
	}

	// 3. run directory + manifest --------------------------------------------------------------------------------------
	const runId = newRunId()
	const paths = runPaths(runId)
	await prepareRunDirectory(paths)
	// Manifests are handoff artefacts: internal absolute cache paths become repo-relative paths.
	const sanitizeProvenance = (provenance: BuildProvenance): BuildProvenance => ({
		...provenance,
		extensionDir: provenance.extensionDir ? relativeToRepo(provenance.extensionDir) : "",
	})
	const manifest: RunManifest = {
		schemaVersion: 1,
		runId,
		createdAt: new Date().toISOString(),
		mode: baseIsBaseline ? "baseline" : "historical",
		selection: {
			scopes: [...new Set(selection.selected.map((entry) => entry.scenario.scope))],
			services: [...new Set(selection.selected.map((entry) => entry.scenario.service))],
			scenarioIds: selection.selected.map((entry) => entry.scenario.id),
			viewports: [...new Set(selection.selected.flatMap((entry) => entry.viewports))],
		},
		base: sanitizeProvenance(base),
		target: sanitizeProvenance(target),
		environment,
		inputs,
		scenarios: registrySnapshot().filter((entry) =>
			selection.selected.some((selected) => selected.scenario.id === entry.id),
		),
		captures: [],
		baselineName: baseIsBaseline ? baselineName : undefined,
		timings,
		status: "running",
		warnings,
	}
	await writeJsonAtomic(paths.manifest, manifest)
	log.info(`run ${runId}: ${relativeToRun(paths.root, paths.root)}`)

	// 4. captures ------------------------------------------------------------------------------------------------------
	const capturesStart = Date.now()
	const failures: ReviewSummary["failures"] = []
	const beforeCaptures = new Map<
		string,
		{
			png: Buffer
			entry: CaptureManifestEntry
			capture: Awaited<ReturnType<typeof captureSelection>>["captures"][number]["capture"]
		}
	>()
	const afterCaptures = new Map<
		string,
		{
			png: Buffer
			entry: CaptureManifestEntry
			capture: (typeof beforeCaptures extends Map<string, infer T> ? T : never)["capture"]
		}
	>()

	if (baseIsBaseline && baseline) {
		for (const capture of baseline.captures) {
			const selected = selection.selected.find((entry) => entry.scenario.id === capture.scenarioId)
			if (!selected || !selected.viewports.includes(capture.viewport)) continue
			const absolute = path.isAbsolute(capture.png) ? capture.png : path.join(BASELINES_DIR, baseline.name, capture.png)
			let png: Buffer
			try {
				png = await readFile(absolute)
			} catch {
				throw new ReviewError(5, `baseline capture is unreadable: ${absolute}`)
			}
			if (sha256(png) !== capture.sha256) throw new ReviewError(5, `baseline capture hash mismatch: ${absolute}`)
			const key = captureKey(capture.scenarioId, capture.viewport)
			const relative = relativeToRun(paths.root, path.join(paths.before, `${key}.png`))
			await atomicWrite(path.join(paths.before, `${key}.png`), png)
			beforeCaptures.set(key, {
				png,
				entry: {
					scenarioId: capture.scenarioId,
					scenarioVersion: capture.scenarioVersion,
					viewport: capture.viewport,
					mode: capture.mode,
					png: relative,
					sha256: capture.sha256,
					width: capture.width,
					height: capture.height,
					geometryStatus: "skipped",
					behaviourStatus: "skipped",
					geometryProblems: [],
					behaviourProblems: [],
					behaviourNotes: [],
					interactions: [],
					warnings: [],
				},
				capture: {
					scenarioId: capture.scenarioId,
					scenarioVersion: capture.scenarioVersion,
					viewport: capture.viewport,
					mode: capture.mode,
					png,
					width: capture.width,
					height: capture.height,
					// restore the recorded geometry/behaviour outcome so "did the target regress?" compares like with like
					geometry:
						capture.geometryStatus === "skipped"
							? undefined
							: { ok: capture.geometryStatus === "pass", checks: 1, problems: capture.geometryProblems },
					behaviour:
						capture.behaviourStatus === "skipped"
							? undefined
							: {
									ok: capture.behaviourStatus === "pass",
									checks: [],
									problems: capture.behaviourProblems,
									notes: capture.behaviourNotes,
								},
					interactions: [],
					warnings: [],
				},
			})
		}
	} else {
		const baseRun = await captureSelection({
			selected: selection.selected,
			extensionDir: base.extensionDir,
			build: base,
			concurrency: request.workers ?? 2,
			log: log.debug,
			label: "before",
			onProgress: (done, total, label) => log.info(`[${done}/${total}] before ${label}`),
		})
		for (const failure of baseRun.failures) {
			failures.push({ id: `${failure.scenarioId}@${failure.viewport}`, kind: "capture", message: failure.message })
			await atomicWrite(
				path.join(paths.diagnostics, `before-${failure.scenarioId}.${failure.viewport}.log`),
				failure.diagnostics.join("\n"),
			)
		}
		for (const side of baseRun.captures) {
			const key = captureKey(side.scenarioId, side.viewport)
			const relative = relativeToRun(paths.root, path.join(paths.before, `${key}.png`))
			await atomicWrite(path.join(paths.before, `${key}.png`), side.capture.png)
			beforeCaptures.set(key, {
				png: side.capture.png,
				entry: captureEntry(side.capture, relative),
				capture: side.capture,
			})
		}
	}

	const afterRun = await captureSelection({
		selected: selection.selected,
		extensionDir: target.extensionDir || null,
		build: target,
		concurrency: request.workers ?? 2,
		log: log.debug,
		label: "after",
		onProgress: (done, total, label) => log.info(`[${done}/${total}] after ${label}`),
	})
	for (const failure of afterRun.failures) {
		failures.push({ id: `${failure.scenarioId}@${failure.viewport}`, kind: "capture", message: failure.message })
		await atomicWrite(
			path.join(paths.diagnostics, `after-${failure.scenarioId}.${failure.viewport}.log`),
			failure.diagnostics.join("\n"),
		)
	}
	for (const side of afterRun.captures) {
		const key = captureKey(side.scenarioId, side.viewport)
		const relative = relativeToRun(paths.root, path.join(paths.after, `${key}.png`))
		await atomicWrite(path.join(paths.after, `${key}.png`), side.capture.png)
		afterCaptures.set(key, {
			png: side.capture.png,
			entry: captureEntry(side.capture, relative),
			capture: side.capture,
		})
	}
	timings.capturesMs = Date.now() - capturesStart
	manifest.captures = [...afterCaptures.values()].map((entry) => entry.entry)
	await writeJsonAtomic(paths.manifest, manifest)

	// 5. comparisons ---------------------------------------------------------------------------------------------------
	const compareStart = Date.now()
	const comparisons: ComparisonEntry[] = []
	let regressions = 0
	for (const [key, after] of afterCaptures) {
		const id = after.capture.scenarioId
		const viewport = after.capture.viewport
		const before = beforeCaptures.get(key)
		if (!before) {
			failures.push({ id: key, kind: "comparison", message: "no before capture for this change" })
			continue
		}
		const diff = await comparePngs(before.png, after.png, {
			threshold: request.threshold ?? 0.1,
			caption: `${id} · ${viewport}`,
		})
		const pairName = `${key}.png`
		const diffName = `${key}.png`
		await atomicWrite(path.join(paths.pairs, pairName), diff.pair)
		await atomicWrite(path.join(paths.diff, diffName), diff.diff)
		const semanticProblems = [...(after.capture.behaviour?.problems ?? [])]
		const geometryProblems = [...(after.capture.geometry?.problems ?? [])]
		// a failed check with no message still counts as one problem
		const behaviourProblems = (behaviour?: { ok: boolean; problems: string[] }) =>
			behaviour && !behaviour.ok ? Math.max(1, behaviour.problems.length) : 0
		const changed = diff.differentPixels > 0
		const noiseOnly = sameSourceBaseline && changed
		const outcome = classifyComparison({
			baseBehaviourProblems: behaviourProblems(before.capture.behaviour),
			afterBehaviourProblems: behaviourProblems(after.capture.behaviour),
			baseGeometryProblems: before.capture.geometry?.problems.length ?? 0,
			afterGeometryProblems: after.capture.geometry?.problems.length ?? 0,
			changed,
			noiseOnly,
		})
		const problems = [...semanticProblems, ...geometryProblems.map((problem) => `placement: ${problem}`)]
		const notes = noteDifferences(before.capture.behaviour?.notes ?? [], after.capture.behaviour?.notes ?? [])
		if (outcome.regression) regressions++
		if (diff.before.width !== diff.after.width)
			notes.push(`canvas width differs: ${diff.before.width} → ${diff.after.width}`)
		if (diff.before.height !== diff.after.height)
			notes.push(`canvas height differs: ${diff.before.height} → ${diff.after.height}`)
		comparisons.push({
			id,
			scenarioId: id,
			viewport,
			mode: after.capture.mode,
			status: outcome.status,
			differencePercent: diff.percent,
			widthDelta: diff.after.width - diff.before.width,
			heightDelta: diff.after.height - diff.before.height,
			beforeSize: diff.before,
			afterSize: diff.after,
			differentPixels: diff.differentPixels,
			totalPixels: diff.totalPixels,
			ratio: diff.ratio,
			bounds: diff.bounds,
			semanticStatus: after.capture.behaviour ? (after.capture.behaviour.ok ? "pass" : "fail") : "skipped",
			geometryStatus: after.capture.geometry ? (geometryProblems.length ? "fail" : "pass") : "skipped",
			before: before.entry.png,
			after: after.entry.png,
			pair: `pairs/${pairName}`,
			diff: `diff/${diffName}`,
			beforeSha256: before.entry.sha256,
			afterSha256: after.entry.sha256,
			problems,
			warnings: [
				...after.entry.warnings,
				...(noiseOnly ? ["identical source: pixel difference is capture noise"] : []),
			],
			notes: noiseOnly
				? [
						...notes,
						`identical source but ${diff.percent}% pixels differ; re-run with --workers 1 for a quieter capture`,
					]
				: notes,
		})
		if (request.verbose || (request.json && request.explain))
			log.info(
				`${id} @ ${viewport}: ${diff.percent}% (${diff.differentPixels} px) ${comparisons[comparisons.length - 1].status}`,
			)
	}
	// measurements artifact: the geometry/behaviour readings behind the comparison, for later inspection
	const measurements = [...afterCaptures.entries()].map(([key, after]) => {
		const before = beforeCaptures.get(key)
		return {
			id: after.capture.scenarioId,
			viewport: after.capture.viewport,
			before: { geometry: before?.capture.geometry ?? null, behaviour: before?.capture.behaviour ?? null },
			after: { geometry: after.capture.geometry ?? null, behaviour: after.capture.behaviour ?? null },
		}
	})
	await writeJsonAtomic(path.join(paths.root, "measurements.json"), { schemaVersion: 1, runId, measurements })
	// captures that failed only on one side are failures; a full pair missing on both is a capture failure already
	timings.comparisonsMs = Date.now() - compareStart

	if (request.strict) {
		const budget = request.budgetPercent
		if (budget === undefined) throw new ReviewError(EXIT_INVALID, "--strict requires an explicit --budget-percent")
		const exceeded = comparisons.filter((entry) => entry.differencePercent > budget)
		if (exceeded.length) {
			regressions += exceeded.length
			failures.push({
				id: "strict-budget",
				kind: "comparison",
				message: `${exceeded.length} capture(s) exceeded the ${budget}% visual budget: ${exceeded.map((entry) => `${entry.id}@${entry.viewport} (${entry.differencePercent}%)`).join(", ")}`,
			})
		}
	}

	// 6. summaries + offline report ------------------------------------------------------------------------------------
	const status: ReviewSummary["status"] =
		failures.length || regressions
			? "failed"
			: comparisons.some((entry) => entry.status === "changed")
				? "changed"
				: "pass"
	timings.totalMs = Date.now() - started
	const provisional = buildSummary({ manifest, comparisons, failures, warnings, timings, status })
	const reportStart = Date.now()
	let report: { reportPath: string; bytes: number }
	try {
		report = await writeReport({ runRoot: paths.root, summary: provisional, manifest })
	} catch (error) {
		throw new ReviewError(
			3,
			`could not write the offline report: ${error instanceof Error ? error.message : String(error)}`,
		)
	}
	timings.reportMs = Date.now() - reportStart
	timings.totalMs = Date.now() - started
	const summary = buildSummary({ manifest, comparisons, failures, warnings, timings, status })
	const written = await writeSummaries(paths.root, summary)
	await writeReport({ runRoot: paths.root, summary, manifest }).catch(() => report)
	manifest.status = status
	manifest.timings = timings
	await writeJsonAtomic(paths.manifest, manifest)

	log.info(
		`status ${status}: ${summary.totals.changed} changed, ${summary.totals.unchanged} unchanged, ${summary.totals.failed} failed`,
	)
	log.info(`report: ${paths.report}`)
	log.info(`summary: ${written.jsonPath}`)
	if (request.open) {
		const { spawn } = await import("node:child_process")
		const opener = spawn(process.platform === "darwin" ? "open" : "xdg-open", [paths.report], { stdio: "ignore" })
		opener.on("error", () => log.warn("could not open the report in a browser"))
	}
	if (regressions) {
		exitCode = EXIT_REGRESSION
		log.warn(`${regressions} behavioural/geometry regression(s) detected`)
	} else if (failures.some((failure) => failure.kind === "capture")) {
		exitCode = 3
		log.warn("some captures failed; see the diagnostics in the run report")
	}
	return { paths, summary, exitCode }
}

/** `visual:capture`: captures the current working tree only, for a run that is not a comparison. */
export async function runCaptureCommand(
	request: {
		scopes?: Scope[]
		services?: ScenarioService[]
		scenarioIds?: string[]
		viewports?: ViewportName[]
		all?: boolean
		workers?: number
		json?: boolean
	},
	log: LogSink,
): Promise<{ paths: RunPaths; summary: ReviewSummary; exitCode: number }> {
	const started = Date.now()
	const selected = selectScenarios({
		scopes: request.all ? undefined : request.scopes,
		services: request.services,
		scenarioIds: request.scenarioIds,
		viewports: request.viewports,
	})
	const target = await ensureExtensionBuild({ ref: "HEAD", mode: "worktree", log: log.debug })
	const environment = await environmentFingerprint("chromium")
	const runId = newRunId()
	const paths = runPaths(runId)
	await prepareRunDirectory(paths)
	const timings = { ...emptyTimings(), buildMs: undefined as never } as ReviewTimings
	const base: BuildProvenance = {
		...target,
		ref: "worktree",
	}
	const manifest: RunManifest = {
		schemaVersion: 1,
		runId,
		createdAt: new Date().toISOString(),
		mode: "capture",
		selection: {
			scopes: [...new Set(selected.map((entry) => entry.scenario.scope))],
			services: [...new Set(selected.map((entry) => entry.scenario.service))],
			scenarioIds: selected.map((entry) => entry.scenario.id),
			viewports: [...new Set(selected.flatMap((entry) => entry.viewports))],
		},
		base: { ...base, extensionDir: relativeToRepo(base.extensionDir) },
		target: { ...target, extensionDir: relativeToRepo(target.extensionDir) },
		environment,
		inputs: { fixtures: await fixturesFingerprint(), driver: await driverFingerprint() },
		scenarios: registrySnapshot().filter((entry) => selected.some((item) => item.scenario.id === entry.id)),
		captures: [],
		timings,
		status: "running",
		warnings: [],
	}
	await writeJsonAtomic(paths.manifest, manifest)
	const run = await captureSelection({
		selected,
		extensionDir: target.extensionDir,
		build: target,
		concurrency: request.workers ?? 2,
		log: log.debug,
		label: "capture",
		onProgress: (done, total, label) => log.info(`[${done}/${total}] ${label}`),
	})
	const failures: ReviewSummary["failures"] = run.failures.map((failure) => ({
		id: `${failure.scenarioId}@${failure.viewport}`,
		kind: "capture",
		message: failure.message,
	}))
	for (const failure of run.failures)
		await atomicWrite(
			path.join(paths.diagnostics, `${failure.scenarioId}.${failure.viewport}.log`),
			failure.diagnostics.join("\n"),
		)
	for (const side of run.captures) {
		const key = captureKey(side.scenarioId, side.viewport)
		const relative = relativeToRun(paths.root, path.join(paths.after, `${key}.png`))
		await atomicWrite(path.join(paths.after, `${key}.png`), side.capture.png)
		manifest.captures.push(captureEntry(side.capture, relative))
	}
	timings.totalMs = Date.now() - started
	const summary = buildSummary({
		manifest,
		comparisons: [],
		failures,
		warnings: [],
		timings,
		status: failures.length ? "failed" : "pass",
	})
	summary.totals.captured = run.captures.length
	await writeSummaries(paths.root, summary)
	manifest.status = summary.status === "no-relevant-tests" ? "pass" : summary.status
	await writeJsonAtomic(paths.manifest, manifest)
	log.info(`captured ${run.captures.length} capture(s) into ${paths.root}`)
	return { paths, summary, exitCode: failures.length ? 3 : EXIT_OK }
}

/** `visual:baseline`: captures the current working tree into a named, immutable baseline. */
export async function runBaselineCommand(
	request: {
		scopes?: Scope[]
		services?: ScenarioService[]
		scenarioIds?: string[]
		viewports?: ViewportName[]
		all?: boolean
		name?: string
		replace?: boolean
		workers?: number
		json?: boolean
	},
	log: LogSink,
): Promise<{ name: string; captures: number; exitCode: number }> {
	if (!request.all && !request.scopes?.length && !request.scenarioIds?.length) {
		throw new ReviewError(EXIT_INVALID, "visual:baseline needs --scope <scope> or --all")
	}
	const name = request.name ?? DEFAULT_BASELINE
	const selected = selectScenarios({
		scopes: request.all ? undefined : request.scopes,
		services: request.services,
		scenarioIds: request.scenarioIds,
		viewports: request.viewports,
	})
	const build = await ensureExtensionBuild({ ref: "HEAD", mode: "worktree", log: log.debug })
	const environment = await environmentFingerprint("chromium")
	const fixtures = await fixturesFingerprint()
	const driver = await driverFingerprint()
	const run = await captureSelection({
		selected,
		extensionDir: build.extensionDir,
		build,
		concurrency: request.workers ?? 2,
		log: log.debug,
		label: "baseline",
		onProgress: (done, total, label) => log.info(`[${done}/${total}] ${label}`),
	})
	if (run.failures.length) {
		for (const failure of run.failures)
			log.warn(`capture failed: ${failure.scenarioId}@${failure.viewport}: ${failure.message}`)
		throw new ReviewError(3, `${run.failures.length} baseline capture(s) failed; the baseline was not written`)
	}
	const captures = run.captures.map((side) => ({
		entry: captureEntry(side.capture, `captures/${captureKey(side.scenarioId, side.viewport)}.png`),
		png: side.capture.png,
	}))
	const baseline = await defaultStorage.createBaseline({
		name,
		replace: request.replace,
		environment,
		sourceFingerprint: build.sourceFingerprint,
		fixturesFingerprint: fixtures,
		driverFingerprint: driver,
		captures,
	})
	log.info(`baseline "${name}": ${baseline.captures.length} capture(s) at ${path.join(BASELINES_DIR, name)}`)
	return { name, captures: baseline.captures.length, exitCode: EXIT_OK }
}
