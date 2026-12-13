// Capture driver: runs the selected scenarios against one side's extension build and returns PNG buffers plus the
// geometry/behaviour results. The same current scenario code drives every side; only the side's build and source differ.
import {
	captureScenarioRegion,
	closeScenarioSession,
	drainBrowserPools,
	openScenario,
	type ScenarioSession,
} from "./browser"
import { componentSourceRoot } from "./build"
import {
	VIEWPORTS,
	type CaptureMode,
	type CaptureResult,
	type GeometryResult,
	type BehaviourResult,
	type BuildProvenance,
	type ScenarioContext,
	type ScenarioDefinition,
	type ViewportName,
} from "./model"
import type { SelectedScenario } from "./registry"

export interface SideCapture {
	scenarioId: string
	viewport: ViewportName
	mode: CaptureMode
	capture: CaptureResult
}

export interface CaptureFailure {
	scenarioId: string
	viewport: ViewportName
	message: string
	diagnostics: string[]
}

export interface CaptureSideResult {
	captures: SideCapture[]
	failures: CaptureFailure[]
	ms: number
}

export interface CaptureSideOptions {
	selected: SelectedScenario[]
	extensionDir: string | null
	/** The build this side captures; component captures bundle its source. */
	build: BuildProvenance
	concurrency?: number
	log?: (line: string) => void
	onProgress?: (done: number, total: number, label: string) => void
	/** Fail fast mode is never used by compare: one broken scenario must not hide the others. */
	continueOnFailure?: boolean
	label?: string
}

/** A simple worker pool: bounded concurrency without a dependency, deterministic completion order. */
async function pool<T, R>(items: T[], concurrency: number, run: (item: T, index: number) => Promise<R>): Promise<R[]> {
	const results = new Array<R>(items.length)
	let next = 0
	const workers = Array.from({ length: Math.max(1, Math.min(concurrency, items.length)) }, async () => {
		while (next < items.length) {
			const index = next++
			results[index] = await run(items[index], index)
		}
	})
	await Promise.all(workers)
	return results
}

/** Opens one scenario, captures it and collects its geometry/behaviour results. Always closes the browser session. */
export async function captureOne(options: {
	scenario: ScenarioDefinition
	viewport: ViewportName
	extensionDir: string | null
	sourceRoot: () => Promise<string>
	headless?: boolean
	log?: (line: string) => void
}): Promise<SideCapture> {
	const { scenario, viewport, extensionDir, sourceRoot, headless = true, log } = options
	let session: ScenarioSession | undefined
	try {
		session = await openScenario({ scenario, viewport, extensionDir, sourceRoot, headless, log })
		const context: ScenarioContext = {
			page: session.page,
			service: scenario.service,
			mode: session.mode,
			viewportName: viewport,
			viewport: VIEWPORTS[viewport],
			log: log ?? (() => {}),
		}
		const target = await scenario.captureTarget(context)
		const shot = await captureScenarioRegion(session, target)
		const interactions = [...session.interactions, `capture:${target.kind}`]
		let geometry: GeometryResult | undefined
		if (scenario.measure) {
			geometry = await scenario.measure(context).catch((error: unknown) => ({
				ok: false,
				checks: 0,
				problems: [`measure threw: ${error instanceof Error ? error.message : String(error)}`],
			}))
		}
		let behaviour: BehaviourResult | undefined
		if (scenario.verify) {
			behaviour = await scenario.verify(context).catch((error: unknown) => ({
				ok: false,
				checks: [],
				problems: [`verify threw: ${error instanceof Error ? error.message : String(error)}`],
				notes: [],
			}))
		}
		return {
			scenarioId: scenario.id,
			viewport,
			mode: session.mode,
			capture: {
				scenarioId: scenario.id,
				scenarioVersion: scenario.version,
				viewport,
				mode: session.mode,
				png: shot.png,
				width: shot.width,
				height: shot.height,
				geometry,
				behaviour,
				interactions,
				warnings: [...session.warnings],
			},
		}
	} finally {
		if (session) await closeScenarioSession(session).catch(() => {})
	}
}

/** Captures every selected scenario/viewport for one side, keeping per-capture failures instead of aborting the run. */
export async function captureSelection(options: CaptureSideOptions): Promise<CaptureSideResult> {
	const started = Date.now()
	const jobs = options.selected.flatMap(({ scenario, viewports }) =>
		viewports.map((viewport) => ({ scenario, viewport })),
	)
	let resolvedRoot: Promise<string> | undefined
	const sourceRoot = () => (resolvedRoot ??= componentSourceRoot(options.build))
	let done = 0
	const outcomes = await pool(jobs, options.concurrency ?? 2, async ({ scenario, viewport }) => {
		const label = `${scenario.id} @ ${viewport}`
		options.log?.(`capture ${label}${options.label ? ` (${options.label})` : ""}`)
		try {
			const capture = await captureOne({
				scenario,
				viewport,
				extensionDir: options.extensionDir,
				sourceRoot,
				headless: true,
				log: options.log,
			})
			done++
			options.onProgress?.(done, jobs.length, label)
			return { ok: true as const, capture }
		} catch (error) {
			done++
			options.onProgress?.(done, jobs.length, label)
			const message = error instanceof Error ? error.message : String(error)
			return {
				ok: false as const,
				failure: {
					scenarioId: scenario.id,
					viewport,
					message,
					diagnostics: [
						`scenario: ${scenario.id} v${scenario.version}`,
						`viewport: ${viewport} (${VIEWPORTS[viewport].width}x${VIEWPORTS[viewport].height})`,
						`extension: ${options.extensionDir ?? "(component preview, no extension)"}`,
						`error: ${message}`,
					],
				},
			}
		}
	})
	const captures: SideCapture[] = []
	const failures: CaptureFailure[] = []
	for (const outcome of outcomes) {
		if (outcome.ok) captures.push(outcome.capture)
		else failures.push(outcome.failure)
	}
	// One side's captures share pooled contexts; release them before the next side/run so browsers do not accumulate.
	await drainBrowserPools()
	return { captures, failures, ms: Date.now() - started }
}
