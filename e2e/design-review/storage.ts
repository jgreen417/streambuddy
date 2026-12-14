// Baseline and run storage for the design-review pipeline: schema validation, integrity hashing, atomic writes,
// recoverable previous baseline versions, scoped promotion from a run, and safe run cleanup. All generated state lives
// under a caller-supplied output root (defaults to e2e/.design-review); nothing here touches checked-in fixtures.
//
// Injection: createStorage({ root }) binds every read/write to one output root and is what the compare/CLI code should
// use for real runs and tests alike; createStorage() / defaultStorage target the real e2e/.design-review tree, and the
// module-level free functions are thin aliases of defaultStorage.
import { lstat, mkdir, readFile, readdir, rename, rm, writeFile } from "node:fs/promises"
import path from "node:path"
import { PNG } from "pngjs"
import {
	EXIT_CORRUPT,
	EXIT_INFRASTRUCTURE,
	EXIT_INVALID,
	EXIT_MISSING_BASELINE,
	VIEWPORT_NAMES,
	captureKey,
	isScope,
	isScenarioService,
	type BaselineCapture,
	type BaselineManifest,
	type CaptureManifestEntry,
	type EnvironmentFingerprint,
	type RunManifest,
	type Scope,
	type ViewportName,
	ReviewError,
} from "./model"
import { OUTPUT_ROOT, atomicWrite, listDirectory, nowIso, resolveInside, safeSegment } from "./paths"
import { sha256 } from "./provenance"

// ---------------------------------------------------------------------------------------------------------------------
// Public options and storage binding
// ---------------------------------------------------------------------------------------------------------------------

export interface ListBaselineEntry {
	name: string
	captures: number
	updatedAt: string
}

export interface ValidateBaselineOptions {
	knownScenario: (id: string, version: number) => boolean
	knownViewport: (viewport: string) => boolean
}

export interface CreateBaselineOptions {
	name: string
	replace?: boolean
	sourceRunId?: string
	/** The captured build's content fingerprint, so a later comparison can tell same-source capture noise apart. */
	sourceFingerprint?: string
	fixturesFingerprint?: string
	driverFingerprint?: string
	environment: EnvironmentFingerprint
	captures: { entry: CaptureManifestEntry; png: Buffer }[]
}

export interface PromoteBaselineOptions {
	runId: string
	scope?: Scope[]
	all?: boolean
	name?: string
}

export interface CleanRunsOptions {
	dryRun?: boolean
	keep?: number
}

export interface CleanRunsResult {
	deleted: string[]
	kept: string[]
	dryRun: boolean
	/** Entries under runs/ that were not owned runs (files, symlinks, foreign directories); never deleted. */
	skipped: string[]
}

export interface Storage {
	listBaselines(): Promise<ListBaselineEntry[]>
	readBaseline(name: string): Promise<BaselineManifest>
	validateBaseline(
		baseline: BaselineManifest,
		options: ValidateBaselineOptions,
	): Promise<{ ok: boolean; problems: string[] }>
	createBaseline(options: CreateBaselineOptions): Promise<BaselineManifest>
	promoteBaseline(options: PromoteBaselineOptions): Promise<{ baseline: BaselineManifest; promoted: string[] }>
	cleanRuns(options: CleanRunsOptions): Promise<CleanRunsResult>
}

interface StorageRoots {
	output: string
	baselines: string
	runs: string
	previous: string
}

function rootsFor(root: string): StorageRoots {
	const output = path.resolve(root)
	return {
		output,
		baselines: path.join(output, "baselines"),
		runs: path.join(output, "runs"),
		previous: path.join(output, "baselines", ".previous"),
	}
}

// ---------------------------------------------------------------------------------------------------------------------
// Small validation helpers. Storage never trusts JSON on disk: anything malformed is a corrupt (5) input.
// ---------------------------------------------------------------------------------------------------------------------

const isRecord = (value: unknown): value is Record<string, unknown> =>
	typeof value === "object" && value !== null && !Array.isArray(value)
const isString = (value: unknown): value is string => typeof value === "string" && value.length > 0
const isInteger = (value: unknown): value is number => typeof value === "number" && Number.isInteger(value)
const isPositiveInteger = (value: unknown): value is number => isInteger(value) && value > 0
const SHA256_PATTERN = /^[0-9a-f]{64}$/
const isSha256 = (value: unknown): value is string => typeof value === "string" && SHA256_PATTERN.test(value)
const isStringArray = (value: unknown): value is string[] =>
	Array.isArray(value) && value.every((item) => typeof item === "string")

const corrupt = (message: string): never => {
	throw new ReviewError(EXIT_CORRUPT, message)
}
const invalid = (message: string): never => {
	throw new ReviewError(EXIT_INVALID, message)
}

/** A single filesystem path component with no separators or traversal; scenario ids/viewports are not lowercased. */
function assertPathSegment(value: unknown, what: string): string {
	if (typeof value !== "string") throw new ReviewError(EXIT_INVALID, `invalid ${what}: ${JSON.stringify(value)}`)
	if (
		value.length === 0 ||
		value.length > 160 ||
		value === "." ||
		value === ".." ||
		value.includes("/") ||
		value.includes("\\") ||
		value.includes("\0")
	) {
		throw new ReviewError(EXIT_INVALID, `invalid ${what}: ${JSON.stringify(value)}`)
	}
	return value
}

const captureFileName = (scenarioId: string, viewport: string): string =>
	`${assertPathSegment(scenarioId, "scenario id")}.${assertPathSegment(viewport, "viewport")}.png`

function validateEnvironmentOrCorrupt(value: unknown, context: string): EnvironmentFingerprint {
	if (!isRecord(value)) return corrupt(`${context}: environment must be an object`)
	for (const field of ["os", "arch", "node", "playwright", "browser", "locale", "timezone", "badgeFont"] as const) {
		if (!isString(value[field])) return corrupt(`${context}: environment.${field} must be a non-empty string`)
	}
	if (typeof value.deviceScaleFactor !== "number" || !Number.isFinite(value.deviceScaleFactor)) {
		return corrupt(`${context}: environment.deviceScaleFactor must be a number`)
	}
	return value as unknown as EnvironmentFingerprint
}

function validateCaptureEntryOrCorrupt(value: unknown, context: string): CaptureManifestEntry {
	if (!isRecord(value)) return corrupt(`${context}: capture entry must be an object`)
	if (!isString(value.scenarioId)) return corrupt(`${context}: scenarioId must be a non-empty string`)
	if (!isPositiveInteger(value.scenarioVersion))
		return corrupt(`${context}: scenarioVersion must be a positive integer`)
	if (!isString(value.viewport)) return corrupt(`${context}: viewport must be a non-empty string`)
	if (value.mode !== "extension" && value.mode !== "component") return corrupt(`${context}: invalid capture mode`)
	if (!isString(value.png)) return corrupt(`${context}: png path must be a non-empty string`)
	if (!isSha256(value.sha256)) return corrupt(`${context}: sha256 must be a 64 character hex digest`)
	if (!isPositiveInteger(value.width) || !isPositiveInteger(value.height)) {
		return corrupt(`${context}: width/height must be positive integers`)
	}
	for (const statusField of ["geometryStatus", "behaviourStatus"] as const) {
		const status = value[statusField]
		if (status !== "pass" && status !== "fail" && status !== "skipped") {
			return corrupt(`${context}: ${statusField} must be pass, fail or skipped`)
		}
	}
	for (const arrayField of [
		"geometryProblems",
		"behaviourProblems",
		"behaviourNotes",
		"interactions",
		"warnings",
	] as const) {
		if (!isStringArray(value[arrayField])) return corrupt(`${context}: ${arrayField} must be a string array`)
	}
	return value as unknown as CaptureManifestEntry
}

function validateBaselineCaptureOrCorrupt(value: unknown, context: string): BaselineCapture {
	if (!isRecord(value)) return corrupt(`${context}: capture must be an object`)
	if (!isString(value.scenarioId)) return corrupt(`${context}: scenarioId must be a non-empty string`)
	if (!isPositiveInteger(value.scenarioVersion))
		return corrupt(`${context}: scenarioVersion must be a positive integer`)
	if (!isString(value.viewport)) return corrupt(`${context}: viewport must be a non-empty string`)
	if (value.mode !== "extension" && value.mode !== "component") return corrupt(`${context}: invalid capture mode`)
	if (!isString(value.png)) return corrupt(`${context}: png path must be a non-empty string`)
	if (!isSha256(value.sha256)) return corrupt(`${context}: sha256 must be a 64 character hex digest`)
	if (!isPositiveInteger(value.width) || !isPositiveInteger(value.height)) {
		return corrupt(`${context}: width/height must be positive integers`)
	}
	if (!isString(value.sourceFingerprint)) return corrupt(`${context}: sourceFingerprint must be a non-empty string`)
	const status = (field: "geometryStatus" | "behaviourStatus"): "pass" | "fail" | "skipped" => {
		const given = value[field]
		if (given === undefined) return "skipped"
		if (given !== "pass" && given !== "fail" && given !== "skipped") {
			return corrupt(`${context}: ${field} must be pass, fail or skipped`)
		}
		return given
	}
	const strings = (field: "geometryProblems" | "behaviourProblems" | "behaviourNotes"): string[] => {
		const given = value[field]
		if (given === undefined) return []
		if (!isStringArray(given)) return corrupt(`${context}: ${field} must be a string array`)
		return given
	}
	return {
		...value,
		geometryStatus: status("geometryStatus"),
		behaviourStatus: status("behaviourStatus"),
		geometryProblems: strings("geometryProblems"),
		behaviourProblems: strings("behaviourProblems"),
		behaviourNotes: strings("behaviourNotes"),
	} as unknown as BaselineCapture
}

/** Structural validation of a baseline manifest; returns the typed manifest or throws EXIT_CORRUPT. */
function validateBaselineManifest(value: unknown, expectedName: string, directory: string): BaselineManifest {
	const context = `baseline ${expectedName}`
	if (!isRecord(value)) return corrupt(`${context}: baseline.json must contain an object`)
	if (value.schemaVersion !== 1) return corrupt(`${context}: unsupported schemaVersion ${String(value.schemaVersion)}`)
	if (value.name !== expectedName)
		return corrupt(`${context}: manifest name ${String(value.name)} does not match its directory`)
	if (!isString(value.createdAt) || !isString(value.updatedAt)) {
		return corrupt(`${context}: createdAt/updatedAt must be non-empty strings`)
	}
	if (value.sourceRunId !== undefined && !isString(value.sourceRunId)) {
		return corrupt(`${context}: sourceRunId must be a non-empty string when present`)
	}
	validateEnvironmentOrCorrupt(value.environment, context)
	if (!Array.isArray(value.captures)) return corrupt(`${context}: captures must be an array`)
	const seen = new Set<string>()
	for (const [index, rawCapture] of value.captures.entries()) {
		const capture = validateBaselineCaptureOrCorrupt(rawCapture, `${context}: capture ${index}`)
		const key = captureKey(capture.scenarioId, capture.viewport)
		if (seen.has(key)) return corrupt(`${context}: duplicate capture ${key}`)
		seen.add(key)
		try {
			resolveInside(directory, capture.png, `${context}: capture ${key} png`)
		} catch {
			return corrupt(`${context}: capture ${key} png escapes the baseline directory: ${capture.png}`)
		}
	}
	return value as unknown as BaselineManifest
}

async function pathExists(target: string): Promise<boolean> {
	try {
		await lstat(target)
		return true
	} catch {
		return false
	}
}

async function readJsonFile(file: string, context: string): Promise<unknown> {
	const raw = await readFile(file, "utf8")
	try {
		return JSON.parse(raw)
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error)
		return corrupt(`${context} is not valid JSON: ${message.split("\n")[0]}`)
	}
}

async function hashFileOrCorrupt(file: string, context: string): Promise<string> {
	try {
		return sha256(await readFile(file))
	} catch {
		return corrupt(`${context} is missing or unreadable: ${file}`)
	}
}

// ---------------------------------------------------------------------------------------------------------------------
// Public free helpers (not bound to a storage root)
// ---------------------------------------------------------------------------------------------------------------------

/** SHA-256 of a file's bytes; unreadable files are reported as infrastructure errors. */
export async function sha256File(file: string): Promise<string> {
	try {
		return sha256(await readFile(file))
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error)
		throw new ReviewError(EXIT_INFRASTRUCTURE, `cannot hash ${file}: ${message.split("\n")[0]}`)
	}
}

/** Copies a file with an atomic rename at the destination, creating parent directories as needed. */
export async function copyFileAtomic(source: string, destination: string): Promise<void> {
	let data: Buffer
	try {
		data = await readFile(source)
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error)
		throw new ReviewError(EXIT_INFRASTRUCTURE, `cannot copy ${source}: ${message.split("\n")[0]}`)
	}
	await atomicWrite(destination, data)
}

/** Absolute paths for a named baseline; captureFile resolves a manifest entry to the file on disk. */
export function baselinePaths(
	name: string,
	options: { root?: string } = {},
): { dir: string; manifest: string; captureFile(capture: BaselineCapture): string } {
	const roots = rootsFor(options.root ?? OUTPUT_ROOT)
	const safeName = safeSegment(name, "baseline name")
	const dir = path.join(roots.baselines, safeName)
	return {
		dir,
		manifest: path.join(dir, "baseline.json"),
		captureFile: (capture: BaselineCapture) => resolveInside(dir, capture.png, `baseline ${safeName} capture png`),
	}
}

// ---------------------------------------------------------------------------------------------------------------------
// Storage implementation
// ---------------------------------------------------------------------------------------------------------------------

function createStorageImpl(roots: StorageRoots): Storage {
	async function listBaselines(): Promise<ListBaselineEntry[]> {
		const directoryNames = await readdir(roots.baselines, { withFileTypes: true }).catch(() => [])
		const baselines: ListBaselineEntry[] = []
		for (const entry of directoryNames) {
			if (!entry.isDirectory() || entry.name.startsWith(".")) continue
			const manifestFile = path.join(roots.baselines, entry.name, "baseline.json")
			try {
				const parsed = JSON.parse(await readFile(manifestFile, "utf8")) as unknown
				if (!isRecord(parsed) || parsed.schemaVersion !== 1) continue
				if (parsed.name !== entry.name || !Array.isArray(parsed.captures)) continue
				if (!isString(parsed.updatedAt)) continue
				baselines.push({ name: entry.name, captures: parsed.captures.length, updatedAt: parsed.updatedAt })
			} catch {
				// A broken baseline is surfaced by readBaseline; the listing stays resilient.
			}
		}
		return baselines.sort((a, b) => a.name.localeCompare(b.name))
	}

	async function readBaseline(name: string): Promise<BaselineManifest> {
		const safeName = safeSegment(name, "baseline name")
		const directory = path.join(roots.baselines, safeName)
		const manifestFile = path.join(directory, "baseline.json")
		let raw: string
		try {
			raw = await readFile(manifestFile, "utf8")
		} catch (error) {
			const code = (error as NodeJS.ErrnoException).code
			if (code === "ENOENT") throw new ReviewError(EXIT_MISSING_BASELINE, `baseline not found: ${safeName}`)
			const message = error instanceof Error ? error.message : String(error)
			throw new ReviewError(EXIT_INFRASTRUCTURE, `cannot read baseline ${safeName}: ${message.split("\n")[0]}`)
		}
		let parsed: unknown
		try {
			parsed = JSON.parse(raw)
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error)
			return corrupt(`baseline ${safeName} is not valid JSON: ${message.split("\n")[0]}`)
		}
		const manifest = validateBaselineManifest(parsed, safeName, directory)
		for (const capture of manifest.captures) {
			const file = resolveInside(directory, capture.png, `baseline ${safeName} capture png`)
			const actual = await hashFileOrCorrupt(file, `baseline ${safeName} integrity check`)
			if (actual !== capture.sha256) {
				return corrupt(
					`baseline ${safeName} integrity failure: ${capture.png} sha256 ${actual} does not match recorded ${capture.sha256}`,
				)
			}
		}
		return manifest
	}

	async function validateBaseline(
		baseline: BaselineManifest,
		options: ValidateBaselineOptions,
	): Promise<{ ok: boolean; problems: string[] }> {
		const problems: string[] = []
		let manifest: BaselineManifest
		try {
			const safeName = safeSegment(baseline.name, "baseline name")
			const directory = path.join(roots.baselines, safeName)
			manifest = validateBaselineManifest(baseline, safeName, directory)
			for (const capture of manifest.captures) {
				const key = captureKey(capture.scenarioId, capture.viewport)
				const file = resolveInside(directory, capture.png, `baseline ${safeName} capture png`)
				let actual: string
				try {
					actual = sha256(await readFile(file))
				} catch {
					problems.push(`capture ${key}: PNG is missing or unreadable (${capture.png})`)
					continue
				}
				if (actual !== capture.sha256) problems.push(`capture ${key}: sha256 does not match the recorded hash`)
				if (!options.knownScenario(capture.scenarioId, capture.scenarioVersion)) {
					problems.push(`capture ${key}: unknown scenario ${capture.scenarioId}@${capture.scenarioVersion}`)
				}
				if (!options.knownViewport(capture.viewport)) {
					problems.push(`capture ${key}: unknown viewport ${capture.viewport}`)
				}
			}
		} catch (error) {
			if (error instanceof ReviewError) {
				problems.push(error.message)
			} else {
				problems.push(error instanceof Error ? error.message : String(error))
			}
		}
		return { ok: problems.length === 0, problems }
	}

	async function writeBaselineAtomic(
		name: string,
		manifest: BaselineManifest,
		captures: { capture: BaselineCapture; png: Buffer }[],
	): Promise<BaselineManifest> {
		await mkdir(roots.baselines, { recursive: true })
		const directory = path.join(roots.baselines, name)
		const temporary = path.join(
			roots.baselines,
			`.tmp-${name}-${process.pid}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
		)
		const resolved: { capture: BaselineCapture; png: Buffer }[] = []
		try {
			await mkdir(path.join(temporary, "captures"), { recursive: true })
			for (const { capture, png } of captures) {
				const relative = path.posix.join("captures", captureFileName(capture.scenarioId, capture.viewport))
				await writeFile(path.join(temporary, relative.split("/").join(path.sep)), png)
				resolved.push({ capture: { ...capture, png: relative }, png })
			}
			const finalManifest: BaselineManifest = { ...manifest, name, captures: resolved.map(({ capture }) => capture) }
			await writeFile(path.join(temporary, "baseline.json"), `${JSON.stringify(finalManifest, null, "\t")}\n`)
			const existed = await pathExists(directory)
			if (existed) {
				const stamp = `${nowIso().replace(/[:.]/g, "-")}-${Math.random().toString(36).slice(2, 6)}`
				const previous = path.join(roots.previous, `${name}-${stamp}`)
				await mkdir(roots.previous, { recursive: true })
				await rename(directory, previous)
				try {
					await rename(temporary, directory)
				} catch (error) {
					// Put the previous version back so a failed replace never loses the baseline.
					await rename(previous, directory).catch(() => {})
					throw error
				}
			} else {
				await rename(temporary, directory)
			}
			return finalManifest
		} catch (error) {
			await rm(temporary, { recursive: true, force: true }).catch(() => {})
			if (error instanceof ReviewError) throw error
			const message = error instanceof Error ? error.message : String(error)
			throw new ReviewError(EXIT_INFRASTRUCTURE, `cannot write baseline ${name}: ${message.split("\n")[0]}`)
		}
	}

	async function createBaseline(options: CreateBaselineOptions): Promise<BaselineManifest> {
		const name = safeSegment(options.name, "baseline name")
		const environment = validateEnvironmentOrCorrupt(options.environment, `baseline ${name}`)
		const directory = path.join(roots.baselines, name)
		if ((await pathExists(directory)) && options.replace !== true) {
			throw new ReviewError(
				EXIT_INVALID,
				`baseline ${name} already exists; pass replace: true to overwrite it (the old version is kept under .previous)`,
			)
		}
		const captures: { capture: BaselineCapture; png: Buffer }[] = []
		const seen = new Set<string>()
		for (const [index, item] of options.captures.entries()) {
			const entry = validateCaptureEntryOrCorrupt(item.entry, `baseline ${name}: capture ${index}`)
			if (!Buffer.isBuffer(item.png) || item.png.length === 0) {
				throw new ReviewError(EXIT_CORRUPT, `baseline ${name}: capture ${entry.scenarioId} has no PNG bytes`)
			}
			const actualSha = sha256(item.png)
			if (actualSha !== entry.sha256) {
				return corrupt(
					`baseline ${name}: capture ${captureKey(entry.scenarioId, entry.viewport)} sha256 ${actualSha} does not match the manifest ${entry.sha256}`,
				)
			}
			const key = captureKey(entry.scenarioId, entry.viewport)
			if (seen.has(key)) invalid(`baseline ${name}: duplicate capture ${key}`)
			seen.add(key)
			captures.push({
				capture: {
					scenarioId: assertPathSegment(entry.scenarioId, "scenario id"),
					scenarioVersion: entry.scenarioVersion,
					viewport: assertPathSegment(entry.viewport, "viewport") as ViewportName,
					mode: entry.mode,
					png: "",
					sha256: actualSha,
					width: entry.width,
					height: entry.height,
					sourceFingerprint: options.sourceRunId ?? "local-worktree",
					geometryStatus: entry.geometryStatus,
					behaviourStatus: entry.behaviourStatus,
					geometryProblems: [...entry.geometryProblems],
					behaviourProblems: [...entry.behaviourProblems],
					behaviourNotes: [...entry.behaviourNotes],
				},
				png: item.png,
			})
		}
		let createdAt = nowIso()
		if (await pathExists(directory)) {
			try {
				const previous = await readBaseline(name)
				createdAt = previous.createdAt
			} catch {
				// Replacing a corrupt baseline is allowed with an explicit replace; its createdAt is simply not preserved.
			}
		}
		const now = nowIso()
		const manifest: BaselineManifest = {
			schemaVersion: 1,
			name,
			createdAt,
			updatedAt: now,
			sourceRunId: options.sourceRunId,
			sourceFingerprint: options.sourceFingerprint,
			fixturesFingerprint: options.fixturesFingerprint,
			driverFingerprint: options.driverFingerprint,
			environment,
			captures: [],
		}
		return writeBaselineAtomic(name, manifest, captures)
	}

	async function loadRunInput(runId: string): Promise<{
		runRoot: string
		manifest: RunManifest
		captures: CaptureManifestEntry[]
		pngs: Map<string, Buffer>
	}> {
		const safeRunId = safeSegment(runId, "run id")
		const runRoot = path.join(roots.runs, safeRunId)
		const manifestFile = path.join(runRoot, "manifest.json")
		if (!(await pathExists(runRoot))) throw new ReviewError(EXIT_INVALID, `run not found: ${safeRunId}`)
		let parsed: unknown
		try {
			parsed = JSON.parse(await readFile(manifestFile, "utf8"))
		} catch (error) {
			const code = (error as NodeJS.ErrnoException).code
			if (code === "ENOENT") throw new ReviewError(EXIT_INVALID, `run ${safeRunId} has no manifest.json`)
			return corrupt(`run ${safeRunId} manifest is not valid JSON`)
		}
		if (!isRecord(parsed)) return corrupt(`run ${safeRunId}: manifest.json must contain an object`)
		if (parsed.schemaVersion !== 1)
			return corrupt(`run ${safeRunId}: unsupported schemaVersion ${String(parsed.schemaVersion)}`)
		if (!isString(parsed.runId) || safeSegment(parsed.runId, "run id") !== safeRunId) {
			return corrupt(`run ${safeRunId}: manifest runId does not match its directory`)
		}
		if (parsed.mode !== "baseline" && parsed.mode !== "historical" && parsed.mode !== "capture") {
			return corrupt(`run ${safeRunId}: invalid mode`)
		}
		if (parsed.baselineName !== undefined && !isString(parsed.baselineName)) {
			return corrupt(`run ${safeRunId}: baselineName must be a non-empty string when present`)
		}
		validateEnvironmentOrCorrupt(parsed.environment, `run ${safeRunId}`)
		if (!isRecord(parsed.target) || !isString(parsed.target.sourceFingerprint)) {
			return corrupt(`run ${safeRunId}: target.sourceFingerprint is missing`)
		}
		if (!Array.isArray(parsed.scenarios)) return corrupt(`run ${safeRunId}: scenarios must be an array`)
		for (const scenario of parsed.scenarios) {
			if (!isRecord(scenario) || !isString(scenario.id) || !isPositiveInteger(scenario.version)) {
				return corrupt(`run ${safeRunId}: invalid scenario snapshot entry`)
			}
			if (!isString(scenario.scope) || !isScope(scenario.scope)) {
				return corrupt(`run ${safeRunId}: unknown scenario scope ${String(scenario.scope)}`)
			}
			if (!isString(scenario.service) || !isScenarioService(scenario.service)) {
				return corrupt(`run ${safeRunId}: unknown scenario service ${String(scenario.service)}`)
			}
		}
		if (parsed.status === "running" || parsed.status === "failed") {
			throw new ReviewError(EXIT_INVALID, `run ${safeRunId} is not promotable (status: ${parsed.status})`)
		}
		const manifest = parsed as unknown as RunManifest
		const captures = await loadRunCaptures(runRoot, manifest, parsed)
		const pngs = new Map<string, Buffer>()
		for (const entry of captures) {
			const key = captureKey(entry.scenarioId, entry.viewport)
			const file = resolveInside(runRoot, entry.png, `run ${safeRunId} capture png`)
			let bytes: Buffer
			try {
				bytes = await readFile(file)
			} catch {
				return corrupt(`run ${safeRunId}: capture ${key} PNG is missing (${entry.png})`)
			}
			const actual = sha256(bytes)
			if (actual !== entry.sha256) {
				return corrupt(
					`run ${safeRunId}: capture ${key} integrity failure, sha256 ${actual} does not match ${entry.sha256}`,
				)
			}
			pngs.set(key, bytes)
		}
		return { runRoot, manifest, captures, pngs }
	}

	async function loadRunCaptures(
		runRoot: string,
		manifest: RunManifest,
		parsed: Record<string, unknown>,
	): Promise<CaptureManifestEntry[]> {
		// Preferred: capture entries embedded in the run manifest (the capture writer's canonical record).
		if (Array.isArray(parsed.captures)) {
			return parsed.captures.map((entry, index) => validateCaptureEntryOrCorrupt(entry, `run capture ${index}`))
		}
		// Sidecar written by the capture step.
		const sidecar = path.join(runRoot, "captures.json")
		if (await pathExists(sidecar)) {
			const value = await readJsonFile(sidecar, "run captures.json")
			const list = Array.isArray(value)
				? value
				: isRecord(value) && Array.isArray(value.captures)
					? value.captures
					: null
			if (!list) return corrupt("run captures.json must be an array or { captures: [] }")
			return list.map((entry, index) => validateCaptureEntryOrCorrupt(entry, `run captures.json entry ${index}`))
		}
		const scenarioVersions = new Map(manifest.scenarios.map((scenario) => [scenario.id, scenario.version]))
		// Summary-driven: a completed compare run records after-paths and hashes in summary.json.
		const summaryFile = path.join(runRoot, "summary.json")
		if (await pathExists(summaryFile)) {
			const summary = await readJsonFile(summaryFile, "run summary.json")
			if (isRecord(summary) && Array.isArray(summary.changes) && summary.changes.length > 0) {
				const derived: CaptureManifestEntry[] = []
				for (const change of summary.changes) {
					if (
						!isRecord(change) ||
						!isString(change.scenarioId) ||
						!isString(change.after) ||
						!isSha256(change.afterSha256)
					) {
						continue
					}
					const viewport = isString(change.viewport) ? change.viewport : "desktop"
					const afterSize = isRecord(change.afterSize) ? change.afterSize : {}
					if (!isPositiveInteger(afterSize.width) || !isPositiveInteger(afterSize.height)) continue
					const mode = change.mode === "component" ? "component" : "extension"
					const status = (value: unknown): "pass" | "fail" | "skipped" =>
						value === "pass" || value === "fail" ? value : "skipped"
					derived.push({
						scenarioId: change.scenarioId,
						scenarioVersion: scenarioVersions.get(change.scenarioId) ?? 1,
						viewport: viewport as ViewportName,
						mode,
						png: change.after,
						sha256: change.afterSha256,
						width: afterSize.width,
						height: afterSize.height,
						geometryStatus: status(change.geometryStatus),
						behaviourStatus: status(change.semanticStatus),
						geometryProblems: [],
						behaviourProblems: isStringArray(change.problems) ? change.problems : [],
						behaviourNotes: isStringArray(change.notes) ? change.notes : [],
						interactions: [],
						warnings: isStringArray(change.warnings) ? change.warnings : [],
					})
				}
				if (derived.length > 0)
					return derived.sort((a, b) =>
						captureKey(a.scenarioId, a.viewport).localeCompare(captureKey(b.scenarioId, b.viewport)),
					)
			}
		}
		// Last resort: scan after/ for capture PNGs; all hashes/dimensions are computed here.
		const afterDirectory = path.join(runRoot, "after")
		const names = (await listDirectory(afterDirectory)).filter((name) => name.toLowerCase().endsWith(".png"))
		const scanned: CaptureManifestEntry[] = []
		for (const name of names) {
			const viewport = VIEWPORT_NAMES.find((candidate) => name.endsWith(`.${candidate}.png`))
			if (!viewport) return corrupt(`run capture ${name} does not include a known viewport`)
			const scenarioId = name.slice(0, -4 - viewport.length - 1)
			const bytes = await readFile(path.join(afterDirectory, name))
			let decoded: PNG
			try {
				decoded = PNG.sync.read(bytes)
			} catch {
				return corrupt(`run capture ${name} is not a decodable PNG`)
			}
			scanned.push({
				scenarioId,
				scenarioVersion: scenarioVersions.get(scenarioId) ?? 1,
				viewport,
				mode: "extension",
				png: path.posix.join("after", name),
				sha256: sha256(bytes),
				width: decoded.width,
				height: decoded.height,
				geometryStatus: "skipped",
				behaviourStatus: "skipped",
				geometryProblems: [],
				behaviourProblems: [],
				behaviourNotes: [],
				interactions: [],
				warnings: [],
			})
		}
		return scanned.sort((a, b) =>
			captureKey(a.scenarioId, a.viewport).localeCompare(captureKey(b.scenarioId, b.viewport)),
		)
	}

	async function promoteBaseline(
		options: PromoteBaselineOptions,
	): Promise<{ baseline: BaselineManifest; promoted: string[] }> {
		const all = options.all === true
		const requestedScopes = options.scope ?? []
		for (const scope of requestedScopes) {
			if (!isScope(scope)) throw new ReviewError(EXIT_INVALID, `unknown scope: ${JSON.stringify(scope)}`)
		}
		if (!all && requestedScopes.length === 0) {
			throw new ReviewError(EXIT_INVALID, "promote requires a scope selection or all: true")
		}
		const { manifest, captures, pngs } = await loadRunInput(options.runId)
		const name = safeSegment(
			options.name ?? manifest.baselineName ?? invalid(`run ${options.runId} has no baseline name; pass name`),
			"baseline name",
		)
		let existing: BaselineManifest | null = null
		try {
			existing = await readBaseline(name)
		} catch (error) {
			if (error instanceof ReviewError && error.exitCode === EXIT_MISSING_BASELINE) {
				if (manifest.mode === "baseline") {
					throw new ReviewError(
						EXIT_MISSING_BASELINE,
						`baseline ${name} referenced by run ${options.runId} does not exist; create it before promoting`,
					)
				}
			} else {
				throw error
			}
		}
		const scenarioScopes = new Map(manifest.scenarios.map((scenario) => [scenario.id, scenario.scope]))
		const selected = all
			? captures
			: captures.filter((entry) => {
					const scope = scenarioScopes.get(entry.scenarioId)
					return scope !== undefined && requestedScopes.includes(scope)
				})
		const promoted = selected.map((entry) => captureKey(entry.scenarioId, entry.viewport)).sort()
		if (promoted.length === 0) {
			throw new ReviewError(EXIT_INVALID, `no captures in run ${options.runId} matched the selected scope(s)`)
		}
		const merged = new Map<string, { capture: BaselineCapture; png: Buffer }>()
		if (existing) {
			const directory = path.join(roots.baselines, name)
			for (const capture of existing.captures) {
				const file = resolveInside(directory, capture.png, `baseline ${name} capture png`)
				const bytes = await readFile(file).catch(() => corrupt(`baseline ${name}: capture ${capture.png} is missing`))
				merged.set(captureKey(capture.scenarioId, capture.viewport), { capture: { ...capture }, png: bytes })
			}
		}
		for (const entry of selected) {
			const key = captureKey(entry.scenarioId, entry.viewport)
			const bytes = pngs.get(key)
			if (!bytes) return corrupt(`run ${options.runId}: capture ${key} PNG is missing`)
			merged.set(key, {
				capture: {
					scenarioId: entry.scenarioId,
					scenarioVersion: entry.scenarioVersion,
					viewport: entry.viewport,
					mode: entry.mode,
					png: "",
					sha256: sha256(bytes),
					width: entry.width,
					height: entry.height,
					sourceFingerprint: manifest.target.sourceFingerprint,
					geometryStatus: entry.geometryStatus,
					behaviourStatus: entry.behaviourStatus,
					geometryProblems: [...entry.geometryProblems],
					behaviourProblems: [...entry.behaviourProblems],
					behaviourNotes: [...entry.behaviourNotes],
				},
				png: bytes,
			})
		}
		// The baseline-wide fingerprints claim every capture came from these inputs (compare then treats differences as
		// noise), so they hold only when no retained capture came from different ones.
		const promotedKeys = new Set(promoted)
		const retainsOtherInputs =
			existing !== null &&
			existing.captures.some((capture) => !promotedKeys.has(captureKey(capture.scenarioId, capture.viewport))) &&
			(existing.sourceFingerprint !== manifest.target.sourceFingerprint ||
				existing.fixturesFingerprint !== manifest.inputs?.fixtures ||
				existing.driverFingerprint !== manifest.inputs?.driver)
		const now = nowIso()
		const baselineManifest: BaselineManifest = {
			schemaVersion: 1,
			name,
			createdAt: existing?.createdAt ?? now,
			updatedAt: now,
			sourceRunId: options.runId,
			sourceFingerprint: retainsOtherInputs ? undefined : manifest.target.sourceFingerprint,
			fixturesFingerprint: retainsOtherInputs ? undefined : manifest.inputs?.fixtures,
			driverFingerprint: retainsOtherInputs ? undefined : manifest.inputs?.driver,
			environment: existing?.environment ?? validateEnvironmentOrCorrupt(manifest.environment, `run ${options.runId}`),
			captures: [],
		}
		const baseline = await writeBaselineAtomic(name, baselineManifest, [...merged.values()])
		return { baseline, promoted }
	}

	async function cleanRuns(options: CleanRunsOptions): Promise<CleanRunsResult> {
		const dryRun = options.dryRun === true
		const keep = options.keep ?? 5
		if (!Number.isInteger(keep) || keep < 0) {
			throw new ReviewError(EXIT_INVALID, `keep must be a non-negative integer, got ${String(options.keep)}`)
		}
		const entries = await readdir(roots.runs, { withFileTypes: true }).catch(() => [])
		const owned: { name: string; createdAt: string; running: boolean }[] = []
		const skipped: string[] = []
		for (const entry of entries) {
			if (!entry.isDirectory() || entry.isSymbolicLink()) {
				skipped.push(entry.name)
				continue
			}
			const manifestFile = path.join(roots.runs, entry.name, "manifest.json")
			try {
				const parsed = JSON.parse(await readFile(manifestFile, "utf8")) as unknown
				if (
					!isRecord(parsed) ||
					parsed.schemaVersion !== 1 ||
					!isString(parsed.runId) ||
					safeSegment(parsed.runId, "run id") !== entry.name
				) {
					skipped.push(entry.name)
					continue
				}
				if (!isString(parsed.createdAt)) {
					skipped.push(entry.name)
					continue
				}
				owned.push({ name: entry.name, createdAt: parsed.createdAt, running: parsed.status === "running" })
			} catch {
				skipped.push(entry.name)
			}
		}
		owned.sort((a, b) =>
			a.createdAt === b.createdAt ? b.name.localeCompare(a.name) : b.createdAt.localeCompare(a.createdAt),
		)
		const deleted: string[] = []
		const kept: string[] = []
		for (const [index, run] of owned.entries()) {
			if (index < keep || run.running) {
				kept.push(run.name)
				continue
			}
			if (!dryRun) {
				const target = resolveInside(roots.runs, run.name, "run directory")
				await rm(target, { recursive: true, force: true })
			}
			deleted.push(run.name)
		}
		return { deleted, kept, dryRun, skipped: skipped.sort() }
	}

	return { listBaselines, readBaseline, validateBaseline, createBaseline, promoteBaseline, cleanRuns }
}

/** Binds the storage API to one output root; root defaults to the real e2e/.design-review tree. */
export function createStorage(options: { root?: string } = {}): Storage {
	return createStorageImpl(rootsFor(options.root ?? OUTPUT_ROOT))
}

/** Storage bound to the real e2e/.design-review output root. Prefer createStorage({ root }) outside real runs. */
export const defaultStorage: Storage = createStorage()

// Module-level aliases for the real output root. Tests and the compare/CLI code should use createStorage({ root }).

export async function listBaselines(): Promise<ListBaselineEntry[]> {
	return defaultStorage.listBaselines()
}

export async function readBaseline(name: string): Promise<BaselineManifest> {
	return defaultStorage.readBaseline(name)
}

export async function validateBaseline(
	baseline: BaselineManifest,
	options: ValidateBaselineOptions,
): Promise<{ ok: boolean; problems: string[] }> {
	return defaultStorage.validateBaseline(baseline, options)
}

export async function createBaseline(options: CreateBaselineOptions): Promise<BaselineManifest> {
	return defaultStorage.createBaseline(options)
}

export async function promoteBaseline(
	options: PromoteBaselineOptions,
): Promise<{ baseline: BaselineManifest; promoted: string[] }> {
	return defaultStorage.promoteBaseline(options)
}

export async function cleanRuns(options: CleanRunsOptions): Promise<CleanRunsResult> {
	return defaultStorage.cleanRuns(options)
}
