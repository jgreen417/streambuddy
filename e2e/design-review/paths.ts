// Filesystem layout for the design-review pipeline. All generated state lives under the git-ignored
// e2e/.design-review/ tree; nothing here ever writes into the checked-in e2e/visual or e2e/sites results.
import { mkdir, rename, rm, writeFile } from "node:fs/promises"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { EXIT_INVALID, ReviewError, type RunPaths } from "./model"

export const DESIGN_REVIEW_DIR = path.dirname(fileURLToPath(import.meta.url))
export const REPO_ROOT = path.resolve(DESIGN_REVIEW_DIR, "../..")
export const OUTPUT_ROOT = path.join(REPO_ROOT, "e2e/.design-review")
export const RUNS_DIR = path.join(OUTPUT_ROOT, "runs")
export const BASELINES_DIR = path.join(OUTPUT_ROOT, "baselines")
export const CACHE_DIR = path.join(OUTPUT_ROOT, "cache")
export const EXTENSIONS_CACHE_DIR = path.join(CACHE_DIR, "extensions")
export const WORKTREES_DIR = path.join(CACHE_DIR, "worktrees")
export const COMPONENTS_CACHE_DIR = path.join(CACHE_DIR, "components")
export const LOGS_DIR = path.join(OUTPUT_ROOT, "logs")

export const nowIso = () => new Date().toISOString()

/** A filesystem-safe single path segment (scenario ids, baseline names, viewports). */
export function safeSegment(value: string, what = "name"): string {
	const cleaned = value
		.trim()
		.toLowerCase()
		.replace(/[^a-z0-9._-]+/g, "-")
		.replace(/^[-.]+|[-.]+$/g, "")
	if (!cleaned || cleaned === "." || cleaned === ".." || cleaned.length > 96) {
		throw new ReviewError(EXIT_INVALID, `invalid ${what}: ${JSON.stringify(value)}`)
	}
	return cleaned.replaceAll("-", "-")
}

/** A unique run id: sortable timestamp plus a short random suffix, so concurrent runs cannot collide. */
export function newRunId(now = new Date()): string {
	const stamp = now.toISOString().replace(/[-:]/g, "").replace(/\..+$/, "Z")
	const random = Math.random().toString(36).slice(2, 8)
	return `${stamp}-${random}`
}

export function runPaths(runId: string): RunPaths {
	const root = path.join(RUNS_DIR, safeSegment(runId, "run id"))
	return {
		runId,
		root,
		manifest: path.join(root, "manifest.json"),
		before: path.join(root, "before"),
		after: path.join(root, "after"),
		pairs: path.join(root, "pairs"),
		diff: path.join(root, "diff"),
		diagnostics: path.join(root, "diagnostics"),
		report: path.join(root, "report.html"),
		summaryJson: path.join(root, "summary.json"),
		summaryMd: path.join(root, "summary.md"),
	}
}

export async function prepareRunDirectory(paths: RunPaths): Promise<void> {
	for (const dir of [paths.root, paths.before, paths.after, paths.pairs, paths.diff, paths.diagnostics]) {
		await mkdir(dir, { recursive: true })
	}
}

/**
 * Resolves `target` under `root` and refuses anything that escapes it. Every generated path goes through here before
 * it is created, read, promoted or deleted.
 */
export function resolveInside(root: string, target: string, what = "path"): string {
	const resolvedRoot = path.resolve(root)
	const resolved = path.resolve(resolvedRoot, target)
	const relative = path.relative(resolvedRoot, resolved)
	if (relative === "" || relative.startsWith("..") || path.isAbsolute(relative)) {
		throw new ReviewError(EXIT_INVALID, `${what} escapes ${resolvedRoot}: ${target}`)
	}
	return resolved
}

/** Atomic write in place: a reader never sees a partial file. */
export async function atomicWrite(file: string, data: string | Buffer): Promise<void> {
	await mkdir(path.dirname(file), { recursive: true })
	const temporary = `${file}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}.tmp`
	await writeFile(temporary, data)
	try {
		await rename(temporary, file)
	} catch (error) {
		await rm(temporary, { force: true })
		throw error
	}
}

export async function writeJsonAtomic(file: string, value: unknown): Promise<void> {
	await atomicWrite(file, `${JSON.stringify(value, null, "\t")}\n`)
}

export function relativeToRun(runRoot: string, file: string): string {
	const relative = path.relative(runRoot, file)
	if (relative.startsWith("..") || path.isAbsolute(relative)) {
		throw new ReviewError(EXIT_INVALID, `file is outside the run directory: ${file}`)
	}
	return relative.split(path.sep).join("/")
}

export function relativeToRepo(file: string): string {
	const relative = path.relative(REPO_ROOT, file)
	return relative.split(path.sep).join("/")
}

/** Directory listing that tolerates a missing directory (first run). */
export async function listDirectory(dir: string): Promise<string[]> {
	try {
		const { readdir } = await import("node:fs/promises")
		return (await readdir(dir, { withFileTypes: true }))
			.filter((entry) => entry.isDirectory() || entry.isFile())
			.map((entry) => entry.name)
	} catch {
		return []
	}
}
