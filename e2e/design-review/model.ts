// Shared types for the automated visual design-review pipeline (`npm run visual:*`). The lab (dev/visual-lab) is
// interactive infrastructure and stays as it is; this pipeline is the automated before/after review path: a typed
// scenario registry, historical builds of real revisions, paired captures, pixel comparison, an offline HTML report
// and concise JSON/markdown summaries.
import type { Page } from "@playwright/test"

// ---------------------------------------------------------------------------------------------------------------------
// Selection and views
// ---------------------------------------------------------------------------------------------------------------------

/** What part of the product a scenario covers. Scopes are OR'd within a category, AND'd between categories. */
export const SCOPES = ["badges", "inspector", "episodes", "playback", "credits", "popup", "settings"] as const
export type Scope = (typeof SCOPES)[number]

/** A scenario's site. "chrome" is the extension's own UI (popup, settings pages), not a streaming service. */
export const SCENARIO_SERVICES = ["netflix", "prime", "max", "chrome"] as const
export type ScenarioService = (typeof SCENARIO_SERVICES)[number]

export type ViewportName = "desktop" | "laptop" | "narrow" | "mobile" | "ultrawide" | "popup"
/** The representative viewports the spec names. Device scale factor is always 1. */
export const VIEWPORTS: Record<ViewportName, { width: number; height: number }> = {
	desktop: { width: 1440, height: 900 },
	laptop: { width: 1280, height: 800 },
	narrow: { width: 900, height: 900 },
	mobile: { width: 375, height: 812 },
	ultrawide: { width: 3440, height: 1440 },
	/** The toolbar popup's native size (the extension's own UI, not a streaming page). */
	popup: { width: 340, height: 600 },
}
export const VIEWPORT_NAMES = Object.keys(VIEWPORTS) as ViewportName[]

/**
 * How the extension's own boundaries can be made to fail in a capture. Everything else is answered by the existing
 * fixture router; only the external boundary under test is changed, so a provider failure does not turn into a
 * different page.
 */
export type RouteMode = "default" | "provider-error" | "provider-empty" | "search-error" | "search-empty"

// ---------------------------------------------------------------------------------------------------------------------
// Scenarios
// ---------------------------------------------------------------------------------------------------------------------

export type CaptureMode = "extension" | "component"

/** Actual-source component builds used by component captures and the preview command. */
export type ComponentId = "overlay" | "inspector"

export interface ScenarioOpenSite {
	kind: "site"
	url: string
	/** Fixed clock time, for pages whose content depends on today (the popup's stats). */
	fixedTime?: string
}
export interface ScenarioOpenExtension {
	kind: "extension"
	/** Path inside the extension, without the leading slash, e.g. "src/ui/action-popup/index.html". */
	path: string
	fixedTime?: string
}
export interface ScenarioOpenComponent {
	kind: "component"
	component: ComponentId
	fixedTime?: string
}
export type ScenarioOpen = ScenarioOpenSite | ScenarioOpenExtension | ScenarioOpenComponent

/** Extension settings seeded before the capture page opens (the extension's own General/Video settings). */
export interface ScenarioSettings {
	General?: Record<string, unknown>
	Video?: Record<string, unknown>
}

export interface ScenarioContext {
	page: Page
	service: ScenarioService
	mode: CaptureMode
	viewportName: ViewportName
	viewport: { width: number; height: number }
	log(line: string): void
}

/** What to capture: the whole viewport, or one element/region with margins around it. */
export type CaptureTarget =
	| { kind: "page" }
	| { kind: "element"; selector: string; margins?: number }
	| { kind: "element-union"; selectors: string[]; margins?: number }

export interface GeometryResult {
	ok: boolean
	checks: number
	problems: string[]
}

export interface BehaviourResult {
	ok: boolean
	checks: string[]
	problems: string[]
	notes?: string[]
}

/**
 * One deterministic before/after capture definition. Scenarios are data plus four small hooks, so the registry stays
 * a list (no giant switch) and every capture is described by the same driver code for both revisions.
 */
export interface ScenarioDefinition {
	/** Stable id: `scope.service.subject.state`, e.g. `netflix.inspector.film.friends`. */
	id: string
	/** Bump when the interaction or target changes: a baseline from another version is incompatible. */
	version: number
	scope: Scope
	service: ScenarioService
	description: string
	tags: string[]
	viewports: ViewportName[]
	/** Repo files the scenario depends on; a changed file widens to the scenario's scope. */
	dependencies: string[]
	settings?: ScenarioSettings
	/** Signed in to Letterboxd as the fixture profile; on by default. */
	signedIn?: boolean
	/** Extra extension local storage, e.g. the popup's viewing history. */
	local?: Record<string, unknown>
	/** Exact-page seeds for titles the fixtures do not carry. */
	seeds?: Record<
		string,
		{ source: "letterboxd" | "imdb" | "tmdb"; rating?: number; score?: number; votes?: number; media?: "movie" | "tv" }
	>
	route?: RouteMode
	open: ScenarioOpen
	/** Interactions that put the page into the state under test; runs after the page is open and ready to load. */
	setup?(context: ScenarioContext): Promise<void>
	/** Semantic readiness: throw/return only when the state under test is actually on screen. */
	assertReady(context: ScenarioContext): Promise<void>
	captureTarget(context: ScenarioContext): Promise<CaptureTarget>
	/** Placement/geometry checks (reuses e2e/visual/geometry.ts for badges). */
	measure?(context: ScenarioContext): Promise<GeometryResult>
	/** Behaviour checks; failures here are semantic, separate from pixel magnitude. */
	verify?(context: ScenarioContext): Promise<BehaviourResult>
}

// ---------------------------------------------------------------------------------------------------------------------
// Provenance and captures
// ---------------------------------------------------------------------------------------------------------------------

export interface EnvironmentFingerprint {
	os: string
	arch: string
	node: string
	playwright: string
	browser: string
	deviceScaleFactor: number
	locale: string
	timezone: string
	/** The badge font family is bundled, so its file hash goes in provenance too. */
	badgeFont: string
}

/** Where one side's extension came from. Both sides always run the same current driver code. */
export interface BuildProvenance {
	/** The git ref requested, or "worktree" for the local working tree. */
	ref: string
	/** Resolved commit SHA (HEAD for the working tree). */
	sha: string
	dirty: boolean
	/** Content hash of the build inputs: scenario cache key and provenance. */
	sourceFingerprint: string
	extensionDir: string
	buildMs: number
	cacheHit: boolean
	/** Non-secret build flags that affect the bundle. */
	buildFlags: Record<string, string>
	warnings: string[]
}

export interface CaptureResult {
	scenarioId: string
	scenarioVersion: number
	viewport: ViewportName
	mode: CaptureMode
	png: Buffer
	width: number
	height: number
	geometry?: GeometryResult
	behaviour?: BehaviourResult
	/** Interactions recorded for diagnostics, e.g. "hover badge", "open availability". */
	interactions: string[]
	warnings: string[]
}

export interface CaptureManifestEntry {
	scenarioId: string
	scenarioVersion: number
	viewport: ViewportName
	mode: CaptureMode
	/** Relative to the run directory, e.g. "after/netflix.inspector.film.friends.desktop.png". */
	png: string
	sha256: string
	width: number
	height: number
	geometryStatus: "pass" | "fail" | "skipped"
	behaviourStatus: "pass" | "fail" | "skipped"
	geometryProblems: string[]
	behaviourProblems: string[]
	behaviourNotes: string[]
	interactions: string[]
	warnings: string[]
}

// ---------------------------------------------------------------------------------------------------------------------
// Comparison and review
// ---------------------------------------------------------------------------------------------------------------------

export interface PngDiff {
	/** Dimensions of each original PNG. */
	before: { width: number; height: number }
	after: { width: number; height: number }
	/** Dimensions of the equal-scale padded canvas actually compared. */
	width: number
	height: number
	/** Pixels whose colour differs at the configured sensitivity. */
	differentPixels: number
	totalPixels: number
	/** differentPixels / totalPixels, 0 for identical images. */
	ratio: number
	/** ratio * 100, rounded to 4 decimal places for summaries. */
	percent: number
	/** Bounding box of differing pixels in the padded canvas, or null when identical. */
	bounds: { x: number; y: number; width: number; height: number } | null
	/** PNGs for the report: equal-scale padded before/after, high-contrast diff, and the labelled pair. */
	paddedBefore: Buffer
	paddedAfter: Buffer
	diff: Buffer
	pair: Buffer
}

export type ChangeStatus = "changed" | "unchanged" | "failed" | "warning"

export interface ComparisonEntry {
	id: string
	scenarioId: string
	viewport: ViewportName
	mode: CaptureMode
	status: ChangeStatus
	/** Pixel change magnitude (informational; not a failure). */
	differencePercent: number
	widthDelta: number
	heightDelta: number
	beforeSize: { width: number; height: number }
	afterSize: { width: number; height: number }
	/** Raw pixel statistics from the comparison (the same numbers the report's magnitude is derived from). */
	differentPixels: number
	totalPixels: number
	/** Different pixels / compared canvas pixels (0-1). */
	ratio: number
	/** Bounding box of the changed pixels on the compared canvas, or null when identical. */
	bounds: { x: number; y: number; width: number; height: number } | null
	semanticStatus: "pass" | "fail" | "skipped"
	geometryStatus: "pass" | "fail" | "skipped"
	/** Relative paths inside the run directory. */
	before: string
	after: string
	pair: string
	diff: string
	beforeSha256: string
	afterSha256: string
	problems: string[]
	warnings: string[]
	/** Behaviour differences that are expected between historical revisions (logged, not failures). */
	notes: string[]
}

export interface ReviewTimings {
	totalMs: number
	resolveMs: number
	buildsMs: number
	capturesMs: number
	comparisonsMs: number
	reportMs: number
}

export interface ReviewSummary {
	schemaVersion: 1
	runId: string
	mode: "baseline" | "historical" | "capture"
	/** Baseline name for baseline mode, otherwise the base side's ref. */
	baseline: string
	status: "pass" | "changed" | "failed" | "no-relevant-tests"
	totals: {
		selected: number
		captured: number
		changed: number
		unchanged: number
		failed: number
		warnings: number
	}
	changes: ComparisonEntry[]
	failures: { id: string; kind: "capture" | "comparison" | "infrastructure"; message: string; log?: string }[]
	warnings: string[]
	timings: ReviewTimings
	/** Relative to the run directory. */
	report: string
}

// ---------------------------------------------------------------------------------------------------------------------
// Runs, baselines, CLI
// ---------------------------------------------------------------------------------------------------------------------

export interface RunManifest {
	schemaVersion: 1
	runId: string
	createdAt: string
	mode: "baseline" | "historical" | "capture"
	selection: {
		scopes: Scope[]
		services: ScenarioService[]
		scenarioIds: string[]
		viewports: ViewportName[]
	}
	base: BuildProvenance
	target: BuildProvenance
	environment: EnvironmentFingerprint
	/** Scenario registry snapshot used by the run, so a report can be regenerated later. */
	scenarios: { id: string; version: number; scope: Scope; service: ScenarioService; description: string }[]
	/** Every capture written for the target side, with its hash/relative path; visual:approve promotes these. */
	captures: CaptureManifestEntry[]
	baselineName?: string
	/** Capture-input fingerprints, so "identical source" can never hide a changed fixture or driver. */
	inputs: { fixtures: string; driver: string }
	timings: ReviewTimings
	status: "running" | "pass" | "changed" | "failed"
	warnings: string[]
}

export interface RunPaths {
	runId: string
	root: string
	manifest: string
	before: string
	after: string
	pairs: string
	diff: string
	diagnostics: string
	report: string
	summaryJson: string
	summaryMd: string
}

export interface BaselineCapture {
	scenarioId: string
	scenarioVersion: number
	viewport: ViewportName
	mode: CaptureMode
	png: string
	sha256: string
	width: number
	height: number
	sourceFingerprint: string
	/** The capture's semantic/geometry outcome, so a later comparison can tell a regression from a shared issue. */
	geometryStatus: "pass" | "fail" | "skipped"
	behaviourStatus: "pass" | "fail" | "skipped"
	geometryProblems: string[]
	behaviourProblems: string[]
	behaviourNotes: string[]
}

export interface BaselineManifest {
	schemaVersion: 1
	name: string
	createdAt: string
	updatedAt: string
	/** Promoted baselines record which run they came from. */
	sourceRunId?: string
	/** The build-input fingerprint the baseline was captured from; equal to the comparison side's means noise only. */
	sourceFingerprint?: string
	/** The fixture stack and capture-driver fingerprints the baseline was captured with. */
	fixturesFingerprint?: string
	driverFingerprint?: string
	environment: EnvironmentFingerprint
	captures: BaselineCapture[]
}

export const EXIT_OK = 0
export const EXIT_REGRESSION = 1
export const EXIT_INVALID = 2
export const EXIT_INFRASTRUCTURE = 3
export const EXIT_MISSING_BASELINE = 4
export const EXIT_CORRUPT = 5
export type ExitCode = 0 | 1 | 2 | 3 | 4 | 5

/** An error that carries the CLI exit code it should produce; the CLI never guesses. */
export class ReviewError extends Error {
	readonly exitCode: ExitCode
	readonly logPath?: string
	constructor(exitCode: ExitCode, message: string, logPath?: string) {
		super(message)
		this.name = "ReviewError"
		this.exitCode = exitCode
		this.logPath = logPath
	}
}

export const isScope = (value: string): value is Scope => (SCOPES as readonly string[]).includes(value)
export const isViewportName = (value: string): value is ViewportName => (VIEWPORT_NAMES as string[]).includes(value)
export const isScenarioService = (value: string): value is ScenarioService =>
	(SCENARIO_SERVICES as readonly string[]).includes(value)

/** A capture's stable key in a run or baseline: scenario id plus viewport. */
export const captureKey = (id: string, viewport: ViewportName) => `${id}.${viewport}`
