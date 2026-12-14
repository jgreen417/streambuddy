// Historical, cached extension builds for the automated visual design-review pipeline. A comparison is only honest if
// each side says which real source built it, so every build records its commit, dirty state, source fingerprint and
// the non-secret flags that shaped the bundle. Builds are content addressed: the same source and flags/resolve to the
// same cache directory, so a second run (or the same revision twice) reuses the extension instead of rebuilding it.
//
// Everything this module creates lives under e2e/.design-review/ (git-ignored): the extension cache, the historical
// git worktrees and the build logs. The checked-out repository, node_modules and package-lock.json are never touched;
// a historical revision is built from a detached worktree (or a git-archive copy) and that worktree is removed again.
import { spawn } from "node:child_process"
import { existsSync } from "node:fs"
import { mkdir, readFile, rename, rm, symlink } from "node:fs/promises"
import path from "node:path"
import { EXIT_INFRASTRUCTURE, EXIT_INVALID, ReviewError, type BuildProvenance } from "./model"
import {
	CACHE_DIR,
	EXTENSIONS_CACHE_DIR,
	LOGS_DIR,
	REPO_ROOT,
	WORKTREES_DIR,
	atomicWrite,
	relativeToRepo,
	writeJsonAtomic,
} from "./paths"
import {
	buildFlagsDigest,
	git,
	refFingerprint,
	sha256,
	sourceState,
	workingTreeFingerprint,
	type SourceState,
} from "./provenance"

const BUILD_CONFIG = "vite.chrome.config.ts"
const BUILD_TIMEOUT_MS = 300_000
const EXTRACT_TIMEOUT_MS = 120_000
const OUTPUT_TAIL_LINES = 40
const OUTPUT_TAIL_CHARS = 6_000
const MAX_CAPTURED_OUTPUT = 400_000
const MIN_FINGERPRINT_CHARS = 16
const DEFAULT_VITE_VERSION = "unknown"

/**
 * The non-secret flags the visual suite's store build uses (e2e/visual/global-setup.ts). The TMDb "key" is a stand-in
 * because the harness answers TMDb itself; no credential ever reaches a build.
 */
export const BUILD_FLAGS: Record<string, string> = {
	NODE_ENV: "production",
	RELEASE: "1",
	STREAMBUDDY_TMDB_KEY: "visual-built-in",
	LETTERBOXD_USERNAME: "",
}

/** What a validated cache entry records about the build that produced it. */
export interface BuildMeta {
	schemaVersion: 1
	/** The cache key: source fingerprint plus the flags/tool digest. */
	fingerprint: string
	/** A digest of the build inputs alone (src, manifests, configs, package.json/package-lock). */
	sourceFingerprint: string
	flagsDigest: string
	ref: string
	sha: string
	dirty: boolean
	buildFlags: Record<string, string>
	tools: Record<string, string>
	builtAt: string
}

interface ResolvedSide {
	source: SourceState
	/** Digest of the build inputs only. */
	sourceFingerprint: string
	flagsDigest: string
	tools: Record<string, string>
	/** Cache key: source fingerprint combined with the flags and tool versions. */
	fingerprint: string
}

interface SideRequest {
	ref: string
	mode: "ref" | "worktree"
	noCache?: boolean
}

interface ProcessResult {
	code: number
	signal: NodeJS.Signals | null
	output: string
	timedOut: boolean
}

/** Git worktrees this process created and has not removed yet (cleanupBuildResources removes the rest). */
const createdWorktrees = new Set<string>()
/** In-progress build directories this process created; removed on failure or by cleanupBuildResources. */
const temporaryBuildDirs = new Set<string>()

// ---------------------------------------------------------------------------------------------------------------------
// Pure helpers (unit-tested without a browser or a build)
// ---------------------------------------------------------------------------------------------------------------------

/** A filesystem-safe cache key: the first 16 hex characters of a full fingerprint. Deterministic by construction. */
export function extensionCacheKey(fingerprint: string): string {
	if (!/^[0-9a-f]{16,64}$/.test(fingerprint)) {
		throw new ReviewError(EXIT_INVALID, `not a build fingerprint: ${JSON.stringify(fingerprint)}`)
	}
	return fingerprint.slice(0, MIN_FINGERPRINT_CHARS)
}

/** Where one fingerprint's built extension lives: `<cache>/<fingerprint:16>` (with the extension in its chrome/). */
export function extensionCacheDir(fingerprint: string): string {
	return path.join(EXTENSIONS_CACHE_DIR, extensionCacheKey(fingerprint))
}

/** The cache key of a build: its source fingerprint combined with the non-secret flags and tool versions. */
export function combineBuildFingerprint(sourceFingerprint: string, flagsDigest: string): string {
	if (!/^[0-9a-f]{64}$/.test(sourceFingerprint) || !/^[0-9a-f]{64}$/.test(flagsDigest)) {
		throw new ReviewError(EXIT_INVALID, "a build fingerprint must be a sha256 digest")
	}
	return sha256(`${sourceFingerprint}\0${flagsDigest}`)
}

function assertDistinctFingerprints(
	base: { fingerprint: string; ref: string },
	target: { fingerprint: string; ref: string },
): void {
	if (base.fingerprint !== target.fingerprint) return
	throw new ReviewError(
		EXIT_INVALID,
		`refusing to compare the same build twice: both sides resolved to the same source build ` +
			`${base.fingerprint.slice(0, MIN_FINGERPRINT_CHARS)} (${base.ref} and ${target.ref}). ` +
			"Pass an explicit override only when comparing a build with itself is intentional.",
	)
}

/**
 * Refuses a comparison whose two sides are the same build: pixel changes would always be zero and a regression could
 * silently "pass". compare.ts calls this (or buildExtensions does) unless the caller deliberately overrides it.
 */
export function assertDistinctSides(base: BuildProvenance, target: BuildProvenance): void {
	assertDistinctFingerprints(
		{ fingerprint: base.sourceFingerprint, ref: base.ref },
		{ fingerprint: target.sourceFingerprint, ref: target.ref },
	)
}

// ---------------------------------------------------------------------------------------------------------------------
// Process helpers (argument arrays only: no shell strings)
// ---------------------------------------------------------------------------------------------------------------------

function outputTail(output: string): string {
	const lines = output.trim().split(/\r?\n/)
	const tail = lines.slice(-OUTPUT_TAIL_LINES).join("\n").trim().slice(-OUTPUT_TAIL_CHARS).trim()
	return tail || "the command produced no output"
}

function safeMessage(error: unknown): string {
	const message = error instanceof Error ? error.message : String(error)
	return message.replace(/\s+/g, " ").trim().slice(0, 800)
}

function runProcess(
	command: string,
	args: string[],
	options: { cwd: string; env: NodeJS.ProcessEnv; timeoutMs: number },
): Promise<ProcessResult> {
	return new Promise((resolve, reject) => {
		const child = spawn(command, args, { cwd: options.cwd, env: options.env, stdio: ["ignore", "pipe", "pipe"] })
		let output = ""
		const capture = (chunk: Buffer) => {
			output = (output + chunk.toString()).slice(-MAX_CAPTURED_OUTPUT)
		}
		child.stdout?.on("data", capture)
		child.stderr?.on("data", capture)
		let timedOut = false
		const timer = setTimeout(() => {
			timedOut = true
			child.kill("SIGTERM")
			setTimeout(() => child.kill("SIGKILL"), 5_000).unref()
		}, options.timeoutMs)
		child.on("error", (error) => {
			clearTimeout(timer)
			reject(error)
		})
		child.on("close", (code, signal) => {
			clearTimeout(timer)
			resolve({ code: code ?? -1, signal, output, timedOut })
		})
	})
}

// ---------------------------------------------------------------------------------------------------------------------
// Fingerprints and provenance
// ---------------------------------------------------------------------------------------------------------------------

async function toolVersions(): Promise<Record<string, string>> {
	try {
		const packageJson = JSON.parse(await readFile(path.join(REPO_ROOT, "package.json"), "utf8")) as {
			dependencies?: Record<string, string>
			devDependencies?: Record<string, string>
		}
		const vite = packageJson.devDependencies?.vite ?? packageJson.dependencies?.vite ?? DEFAULT_VITE_VERSION
		return { node: process.version, vite }
	} catch {
		return { node: process.version, vite: DEFAULT_VITE_VERSION }
	}
}

/**
 * The historical build reuses this checkout's node_modules. That is only valid when the revision's dependency
 * declarations and lockfile match the current ones; otherwise the pipeline refuses instead of building against
 * incompatible dependencies (an isolated dependency install is deliberately out of scope). package.json is compared by
 * its dependency-relevant fields only, so adding npm scripts (this pipeline's own) never blocks a historical build.
 */
const DEPENDENCY_FIELDS = [
	"dependencies",
	"devDependencies",
	"optionalDependencies",
	"peerDependencies",
	"overrides",
	"engines",
	"packageManager",
] as const

function dependencyManifest(contents: string): string {
	const parsed = JSON.parse(contents) as Record<string, unknown>
	const relevant = Object.fromEntries(DEPENDENCY_FIELDS.map((field) => [field, parsed[field] ?? null]))
	return JSON.stringify(relevant)
}

async function assertHistoricalDependencies(sha: string): Promise<void> {
	const currentPackage = await readFile(path.join(REPO_ROOT, "package.json"), "utf8").catch(() => undefined)
	let historicalPackage: string
	try {
		historicalPackage = await git(["show", `${sha}:package.json`])
	} catch {
		throw new ReviewError(EXIT_INFRASTRUCTURE, `refusing to build ${sha.slice(0, 7)}: its package.json is unreadable`)
	}
	if (!currentPackage || dependencyManifest(currentPackage) !== dependencyManifest(historicalPackage)) {
		throw new ReviewError(
			EXIT_INFRASTRUCTURE,
			`refusing to build ${sha.slice(0, 7)}: its dependencies differ from the current checkout's, so the repository's ` +
				"installed dependencies would not be a compatible match. Compare revisions with matching dependency " +
				"manifests (an isolated dependency install is out of scope for this pipeline).",
		)
	}
	const currentLock = await readFile(path.join(REPO_ROOT, "package-lock.json")).catch(() => undefined)
	let historicalLock = Buffer.alloc(0)
	try {
		historicalLock = Buffer.from(await git(["show", `${sha}:package-lock.json`]), "utf8")
	} catch {
		// a revision without a lockfile falls back to the dependency-field comparison above
	}
	// provenance.git() trims its stdout, so compare the lockfiles' content without trailing whitespace
	if (
		currentLock &&
		historicalLock.length &&
		sha256(currentLock.toString("utf8").trimEnd()) !== sha256(historicalLock.toString("utf8").trimEnd())
	) {
		throw new ReviewError(
			EXIT_INFRASTRUCTURE,
			`refusing to build ${sha.slice(0, 7)}: its package-lock.json differs from the current checkout's; the installed ` +
				"dependency tree cannot be assumed compatible (an isolated dependency install is out of scope).",
		)
	}
}

async function resolveSide(ref: string, mode: "ref" | "worktree"): Promise<ResolvedSide> {
	const source = await sourceState(ref, mode)
	if (mode === "ref") await assertHistoricalDependencies(source.sha)
	const sourceFingerprint = mode === "worktree" ? await workingTreeFingerprint() : await refFingerprint(source.sha)
	const tools = await toolVersions()
	const flagsDigest = await buildFlagsDigest(BUILD_FLAGS, tools)
	return {
		source,
		sourceFingerprint,
		flagsDigest,
		tools,
		fingerprint: combineBuildFingerprint(sourceFingerprint, flagsDigest),
	}
}

function provenanceFor(
	side: ResolvedSide,
	extensionDir: string,
	extra: { cacheHit: boolean; buildMs: number; warnings: string[] },
): BuildProvenance {
	return {
		ref: side.source.ref,
		sha: side.source.sha,
		dirty: side.source.dirty,
		sourceFingerprint: side.fingerprint,
		extensionDir,
		buildMs: extra.buildMs,
		cacheHit: extra.cacheHit,
		buildFlags: { ...BUILD_FLAGS },
		warnings: [...extra.warnings],
	}
}

// ---------------------------------------------------------------------------------------------------------------------
// Cache validation
// ---------------------------------------------------------------------------------------------------------------------

async function readBuildMeta(cacheDir: string): Promise<BuildMeta | null> {
	try {
		const parsed = JSON.parse(await readFile(path.join(cacheDir, "build-meta.json"), "utf8")) as Partial<BuildMeta>
		if (parsed.schemaVersion !== 1 || typeof parsed.fingerprint !== "string") return null
		return parsed as BuildMeta
	} catch {
		return null
	}
}

/** Why a built extension directory is unusable, or undefined when its manifest looks valid. */
async function extensionProblem(extensionDir: string): Promise<string | undefined> {
	const manifestPath = path.join(extensionDir, "manifest.json")
	if (!existsSync(manifestPath)) return `there is no manifest.json in ${relativeToRepo(extensionDir)}`
	try {
		const manifest = JSON.parse(await readFile(manifestPath, "utf8")) as {
			version?: unknown
			manifest_version?: unknown
		}
		if (typeof manifest.version !== "string" || typeof manifest.manifest_version !== "number") {
			return `the manifest in ${relativeToRepo(extensionDir)} is not a Chrome extension manifest`
		}
		return undefined
	} catch {
		return `the manifest in ${relativeToRepo(extensionDir)} is not valid JSON`
	}
}

async function cachedProvenance(side: ResolvedSide, cacheDir: string): Promise<BuildProvenance | undefined> {
	const meta = await readBuildMeta(cacheDir)
	if (!meta || meta.fingerprint !== side.fingerprint) return undefined
	const extensionDir = path.join(cacheDir, "chrome")
	if (await extensionProblem(extensionDir)) return undefined
	return provenanceFor(side, extensionDir, { cacheHit: true, buildMs: 0, warnings: [] })
}

/**
 * A validated cache hit for a revision, without building anything. doctor.ts uses this for its --skip-build path and
 * callers can use it to tell whether a build would be a cache hit before starting one.
 */
export async function findCachedExtensionBuild(options: {
	ref: string
	mode: "ref" | "worktree"
}): Promise<BuildProvenance | null> {
	const side = await resolveSide(options.ref, options.mode)
	const cacheDir = extensionCacheDir(side.fingerprint)
	return (await cachedProvenance(side, cacheDir)) ?? null
}

// ---------------------------------------------------------------------------------------------------------------------
// Building
// ---------------------------------------------------------------------------------------------------------------------

async function writeBuildLog(key: string, output: string): Promise<string> {
	const logPath = path.join(LOGS_DIR, `extension-build-${key}.log`)
	await atomicWrite(logPath, `${output.trimEnd()}\n`)
	return logPath
}

/** Builds the extension once with the repository's own vite, into `outDir` (with the extension in `outDir/chrome`). */
async function runViteBuild(input: {
	cwd: string
	outDir: string
	fingerprint: string
	label: string
	log: (line: string) => void
}): Promise<{ ms: number; logPath: string }> {
	const viteBin = path.join(REPO_ROOT, "node_modules", "vite", "bin", "vite.js")
	if (!existsSync(viteBin)) {
		throw new ReviewError(
			EXIT_INFRASTRUCTURE,
			"vite is not installed (node_modules/vite/bin/vite.js is missing); run npm ci",
		)
	}
	const env: NodeJS.ProcessEnv = { ...process.env, ...BUILD_FLAGS, OUT_DIR: input.outDir }
	const started = Date.now()
	input.log(`building the extension (${input.label})`)
	let result: ProcessResult
	try {
		result = await runProcess(process.execPath, [viteBin, "build", "-c", BUILD_CONFIG], {
			cwd: input.cwd,
			env,
			timeoutMs: BUILD_TIMEOUT_MS,
		})
	} catch (error) {
		throw new ReviewError(
			EXIT_INFRASTRUCTURE,
			`could not start the extension build (${input.label}): ${safeMessage(error)}`,
		)
	}
	const ms = Date.now() - started
	const logPath = await writeBuildLog(`${extensionCacheKey(input.fingerprint)}-${input.label}`, result.output)
	if (result.timedOut || result.code !== 0) {
		const detail = result.timedOut ? `timed out after ${BUILD_TIMEOUT_MS / 1000}s` : `exited with code ${result.code}`
		throw new ReviewError(
			EXIT_INFRASTRUCTURE,
			`extension build ${detail} (${input.label}):\n${outputTail(result.output)}`,
			logPath,
		)
	}
	const tail = outputTail(result.output).split("\n").slice(-3)
	for (const line of tail) input.log(`  ${line}`)
	return { ms, logPath }
}

const MODULE_RESOLUTION_FAILURE =
	/Cannot find module|MODULE_NOT_FOUND|ERR_MODULE_NOT_FOUND|Failed to resolve (?:import|entry)|Could not resolve (?:entry|import)/i

const isModuleResolutionFailure = (message: string): boolean => MODULE_RESOLUTION_FAILURE.test(message)

async function createWorktree(
	sha: string,
	log: (line: string) => void,
	warnings: string[],
): Promise<{ dir: string; created: boolean }> {
	const dir = path.join(WORKTREES_DIR, sha)
	if (existsSync(dir)) {
		warnings.push(`reusing the existing source tree at ${relativeToRepo(dir)} (this process did not create it)`)
		return { dir, created: false }
	}
	await mkdir(WORKTREES_DIR, { recursive: true })
	log(`creating a detached git worktree for ${sha.slice(0, 7)}`)
	await git(["worktree", "add", "--detach", dir, sha])
	createdWorktrees.add(dir)
	return { dir, created: true }
}

async function removeWorktree(dir: string): Promise<void> {
	createdWorktrees.delete(dir)
	try {
		await git(["worktree", "remove", "--force", dir])
	} catch {
		await rm(dir, { recursive: true, force: true }).catch(() => {})
		await git(["worktree", "prune"]).catch(() => {})
	}
}

/**
 * Extracts a committed revision with `git archive` into cache/sources/<sha> and links the repository's installed
 * node_modules, so a revision can still build when a nested worktree cannot resolve modules.
 */
async function prepareArchiveSource(sha: string, log: (line: string) => void): Promise<string> {
	const dir = path.join(CACHE_DIR, "sources", sha)
	if (!existsSync(path.join(dir, "package.json"))) {
		await rm(dir, { recursive: true, force: true })
		await mkdir(dir, { recursive: true })
		const archive = path.join(CACHE_DIR, "sources", `${sha}.tar`)
		await git(["archive", "--format=tar", `--output=${archive}`, sha])
		let result: ProcessResult
		try {
			result = await runProcess("tar", ["-xf", archive, "-C", dir], {
				cwd: dir,
				env: process.env,
				timeoutMs: EXTRACT_TIMEOUT_MS,
			})
		} finally {
			await rm(archive, { force: true }).catch(() => {})
		}
		if (result.code !== 0) {
			throw new ReviewError(
				EXIT_INFRASTRUCTURE,
				`could not extract the git archive for ${sha.slice(0, 7)}: ${outputTail(result.output)}`,
			)
		}
		log(`prepared a git-archive source copy for ${sha.slice(0, 7)}`)
	}
	const link = path.join(dir, "node_modules")
	if (!existsSync(link)) await symlink(path.join(REPO_ROOT, "node_modules"), link, "dir")
	return dir
}

/**
 * The source tree a side's component captures bundle: this checkout for the working tree, a git-archive copy of the
 * revision otherwise, so each side of a comparison renders its own components.
 */
export function componentSourceRoot(side: BuildProvenance): Promise<string> {
	if (side.ref === "worktree") return Promise.resolve(REPO_ROOT)
	return prepareArchiveSource(side.sha, () => {})
}

/** Builds a committed revision from a detached worktree, falling back to a git-archive copy if modules do not resolve. */
async function buildFromRef(
	sha: string,
	fingerprint: string,
	outDir: string,
	log: (line: string) => void,
	warnings: string[],
): Promise<number> {
	const label = `ref-${sha.slice(0, 7)}`
	let worktree: { dir: string; created: boolean }
	try {
		worktree = await createWorktree(sha, log, warnings)
	} catch (error) {
		warnings.push(`could not create a git worktree for ${sha.slice(0, 7)}: ${safeMessage(error)}`)
		const sourceDir = await prepareArchiveSource(sha, log)
		warnings.push(
			`built from the git-archive source at ${relativeToRepo(sourceDir)} with a node_modules symlink to the repository's install`,
		)
		const built = await runViteBuild({ cwd: sourceDir, outDir, fingerprint, label: `archive-${sha.slice(0, 7)}`, log })
		return built.ms
	}
	try {
		try {
			const built = await runViteBuild({ cwd: worktree.dir, outDir, fingerprint, label, log })
			return built.ms
		} catch (error) {
			if (!(error instanceof ReviewError) || !isModuleResolutionFailure(error.message)) throw error
			warnings.push("the worktree build could not resolve its modules; retrying from a git-archive copy")
			log("worktree build could not resolve modules; falling back to a git-archive source copy")
			await rm(outDir, { recursive: true, force: true })
			const sourceDir = await prepareArchiveSource(sha, log)
			warnings.push(
				`built from the git-archive source at ${relativeToRepo(sourceDir)} with a node_modules symlink to the repository's install`,
			)
			const built = await runViteBuild({
				cwd: sourceDir,
				outDir,
				fingerprint,
				label: `archive-${sha.slice(0, 7)}`,
				log,
			})
			return built.ms
		}
	} finally {
		if (worktree.created) await removeWorktree(worktree.dir)
	}
}

/** Replaces the fingerprint's cache directory with a freshly built one, keeping a usable entry until the swap. */
async function replaceCacheDirectory(temporary: string, cacheDir: string): Promise<void> {
	await mkdir(path.dirname(cacheDir), { recursive: true })
	const trash = `${cacheDir}.old-${process.pid}-${Math.random().toString(36).slice(2, 8)}`
	const existed = existsSync(cacheDir)
	if (existed) await rename(cacheDir, trash)
	try {
		await rename(temporary, cacheDir)
	} catch (error) {
		if (existed) await rename(trash, cacheDir).catch(() => {})
		throw error
	}
	if (existed) await rm(trash, { recursive: true, force: true })
}

/**
 * Builds the extension for one source state (or validates an existing cached build) and returns its provenance.
 * The source is resolved first; for "worktree" the current checkout is built in place with its OUT_DIR redirected under
 * e2e/.design-review/, for "ref" a detached worktree of the resolved commit is used and always removed afterwards.
 */
export async function ensureExtensionBuild(options: {
	ref: string
	mode: "ref" | "worktree"
	noCache?: boolean
	log?: (line: string) => void
}): Promise<BuildProvenance> {
	const log = options.log ?? (() => {})
	const warnings: string[] = []
	const side = await resolveSide(options.ref, options.mode)
	const cacheDir = extensionCacheDir(side.fingerprint)
	const extensionDir = path.join(cacheDir, "chrome")
	if (!options.noCache) {
		const cached = await cachedProvenance(side, cacheDir)
		if (cached) {
			log(
				`using the cached extension for ${side.source.ref} (${side.source.sha.slice(0, 7)}) key ${extensionCacheKey(side.fingerprint)}`,
			)
			return cached
		}
		if (existsSync(cacheDir)) {
			warnings.push(`ignored the invalid cached build at ${relativeToRepo(cacheDir)} and rebuilt it`)
		}
	} else if (existsSync(cacheDir)) {
		warnings.push("ignored the cached extension build because noCache was requested")
	}

	const temporary = path.join(
		EXTENSIONS_CACHE_DIR,
		`.tmp-${extensionCacheKey(side.fingerprint)}-${process.pid}-${Math.random().toString(36).slice(2, 8)}`,
	)
	temporaryBuildDirs.add(temporary)
	await rm(temporary, { recursive: true, force: true })
	let buildMs = 0
	try {
		if (options.mode === "worktree") {
			const built = await runViteBuild({
				cwd: REPO_ROOT,
				outDir: temporary,
				fingerprint: side.fingerprint,
				label: "worktree",
				log,
			})
			buildMs += built.ms
			warnings.push(`built the working tree in ${built.ms} ms`)
		} else {
			buildMs += await buildFromRef(side.source.sha, side.fingerprint, temporary, log, warnings)
		}
		const problem = await extensionProblem(path.join(temporary, "chrome"))
		if (problem) {
			throw new ReviewError(EXIT_INFRASTRUCTURE, `the extension build produced no usable chrome directory: ${problem}`)
		}
		const meta: BuildMeta = {
			schemaVersion: 1,
			fingerprint: side.fingerprint,
			sourceFingerprint: side.sourceFingerprint,
			flagsDigest: side.flagsDigest,
			ref: side.source.ref,
			sha: side.source.sha,
			dirty: side.source.dirty,
			buildFlags: { ...BUILD_FLAGS },
			tools: side.tools,
			builtAt: new Date().toISOString(),
		}
		await writeJsonAtomic(path.join(temporary, "build-meta.json"), meta)
		await replaceCacheDirectory(temporary, cacheDir)
		temporaryBuildDirs.delete(temporary)
		log(`built the extension for ${side.source.ref} (${side.source.sha.slice(0, 7)}) in ${buildMs} ms`)
		return provenanceFor(side, extensionDir, { cacheHit: false, buildMs, warnings })
	} catch (error) {
		await rm(temporary, { recursive: true, force: true }).catch(() => {})
		temporaryBuildDirs.delete(temporary)
		if (error instanceof ReviewError) throw error
		throw new ReviewError(EXIT_INFRASTRUCTURE, `the extension build failed: ${safeMessage(error)}`)
	}
}

/**
 * Builds/validates both sides of a comparison. Refuses up front (before spending a build) when both sides resolve to
 * the same source fingerprint, unless the caller passes allowSameBuild for a deliberate self-comparison.
 */
export async function buildExtensions(options: {
	base: SideRequest
	target: SideRequest
	log?: (line: string) => void
	/** Documented override for deliberately comparing a build with itself (e.g. a driver smoke run). */
	allowSameBuild?: boolean
}): Promise<{ base: BuildProvenance; target: BuildProvenance }> {
	const log = options.log ?? (() => {})
	const [baseSide, targetSide] = await Promise.all([
		resolveSide(options.base.ref, options.base.mode),
		resolveSide(options.target.ref, options.target.mode),
	])
	if (!options.allowSameBuild) {
		assertDistinctFingerprints(
			{ fingerprint: baseSide.fingerprint, ref: baseSide.source.ref },
			{ fingerprint: targetSide.fingerprint, ref: targetSide.source.ref },
		)
	}
	log(`base build: ${baseSide.source.ref} (${baseSide.source.sha.slice(0, 7)})`)
	const base = await ensureExtensionBuild({ ...options.base, log: (line) => log(`[base] ${line}`) })
	log(`target build: ${targetSide.source.ref} (${targetSide.source.sha.slice(0, 7)})`)
	const target = await ensureExtensionBuild({ ...options.target, log: (line) => log(`[target] ${line}`) })
	if (!options.allowSameBuild) assertDistinctSides(base, target)
	return { base, target }
}

/**
 * Removes every worktree and in-progress build directory this process created and could not remove yet. Safe to call
 * more than once; never removes a source tree that existed before this process started.
 */
export async function cleanupBuildResources(): Promise<void> {
	for (const dir of [...createdWorktrees]) await removeWorktree(dir)
	for (const dir of [...temporaryBuildDirs]) {
		temporaryBuildDirs.delete(dir)
		await rm(dir, { recursive: true, force: true }).catch(() => {})
	}
}
