// Provenance and build-input fingerprinting. Every capture in a run must say which real source produced it, whether the
// source was dirty, and which non-secret environment shaped the build, so a comparison can never quietly be "the same
// build twice". Git is only ever invoked with argument arrays (no shell), refs are validated before use, and no
// credential, environment dump or absolute personal path is included in what is recorded.
import { execFile } from "node:child_process"
import { createHash } from "node:crypto"
import { readFile, readdir, stat } from "node:fs/promises"
import path from "node:path"
import { promisify } from "node:util"
import { EXIT_INFRASTRUCTURE, EXIT_INVALID, ReviewError, type EnvironmentFingerprint } from "./model"
import { REPO_ROOT } from "./paths"

const run = promisify(execFile)

export async function git(args: string[], cwd = REPO_ROOT): Promise<string> {
	try {
		const { stdout } = await run("git", args, { cwd, maxBuffer: 32 * 1024 * 1024 })
		return stdout.trim()
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error)
		throw new ReviewError(EXIT_INFRASTRUCTURE, `git ${args[0]} failed: ${message.split("\n")[0]}`)
	}
}

export const sha256 = (data: string | Buffer): string => createHash("sha256").update(data).digest("hex")

/** Resolves a user-supplied revision to a full commit SHA. A branch, tag or short SHA is fine; a range is not. */
export async function resolveCommit(ref: string): Promise<string> {
	const candidate = ref.trim()
	if (!candidate || candidate.startsWith("-") || /[~^: ]/.test(candidate)) {
		throw new ReviewError(EXIT_INVALID, `not a single revision: ${JSON.stringify(ref)}`)
	}
	try {
		const sha = await git(["rev-parse", "--verify", "--quiet", `${candidate}^{commit}`])
		if (!/^[0-9a-f]{40}$/.test(sha)) throw new Error("not a commit sha")
		return sha
	} catch {
		throw new ReviewError(EXIT_INVALID, `revision does not resolve to a commit: ${candidate}`)
	}
}

export async function headSha(): Promise<string> {
	return git(["rev-parse", "HEAD"])
}

export async function currentBranch(): Promise<string> {
	return git(["rev-parse", "--abbrev-ref", "HEAD"])
}

/** Files whose contents change a Chrome extension build. Docs, tests and the review tooling itself are not included. */
export const BUILD_INPUT_PATHS = [
	"src",
	"manifest.config.ts",
	"manifest.chrome.config.ts",
	"manifest.firefox.config.ts",
	"vite.config.ts",
	"vite.chrome.config.ts",
	"vite.firefox.config.ts",
	"define.config.mjs",
	"package.json",
	"package-lock.json",
	"tsconfig.json",
	"tsconfig.node.json",
	"tailwind.config.js",
	"CHANGELOG.md",
]

/** The repository has uncommitted changes (including untracked, excluding ignored generated output). */
export async function workingTreeDirty(): Promise<boolean> {
	const status = await git(["status", "--porcelain", "--untracked-files=normal"])
	return status.length > 0
}

/** A git blob hash for a file's content: how a committed tree identifies the same bytes. */
export function gitBlobHash(content: Buffer): string {
	return createHash("sha1").update(`blob ${content.length}\0`).update(content).digest("hex")
}

/** Hashes `(path, blob)` entries so a working tree and a committed tree of the same content fingerprint equally. */
function entriesFingerprint(entries: { path: string; blob: string }[]): string {
	const unique = [...new Map(entries.map((entry) => [entry.path, entry.blob])).entries()].sort(([a], [b]) =>
		a.localeCompare(b),
	)
	const hash = createHash("sha256")
	for (const [relative, blob] of unique) hash.update(`${relative}\0${blob}\n`)
	return hash.digest("hex")
}

/** A content digest of the working tree's build inputs, including uncommitted and untracked files. */
export async function workingTreeFingerprint(): Promise<string> {
	const files: string[] = []
	for (const relative of BUILD_INPUT_PATHS) {
		const absolute = path.join(REPO_ROOT, relative)
		const info = await stat(absolute).catch(() => undefined)
		if (!info) continue
		if (info.isDirectory()) await collectFiles(absolute, files)
		else files.push(absolute)
	}
	const entries: { path: string; blob: string }[] = []
	for (const file of files) {
		const relative = path.relative(REPO_ROOT, file).split(path.sep).join("/")
		entries.push({ path: relative, blob: gitBlobHash(await readFile(file)) })
	}
	return entriesFingerprint(entries)
}

async function collectFiles(dir: string, files: string[]): Promise<void> {
	for (const entry of await readdir(dir, { withFileTypes: true })) {
		const absolute = path.join(dir, entry.name)
		if (entry.isDirectory()) await collectFiles(absolute, files)
		else if (entry.isFile()) files.push(absolute)
	}
}

/**
 * A content digest of a committed revision's build inputs. Only the path/blob pairs are hashed, never the commit SHA,
 * so two revisions with identical build inputs (or a clean worktree and its HEAD) produce the same fingerprint and the
 * same-build guard/cache see them as one build.
 */
export async function refFingerprint(sha: string): Promise<string> {
	const tree = await git(["ls-tree", "-r", "-z", "--full-tree", sha, "--", ...BUILD_INPUT_PATHS])
	const entries: { path: string; blob: string }[] = []
	for (const record of tree.split("\0")) {
		if (!record) continue
		const [meta, ...rest] = record.split("\t")
		if (!meta || !rest.length) continue
		const blob = meta.split(" ")[2]
		const file = rest.join("\t")
		if (!blob || !file) continue
		entries.push({ path: file, blob })
	}
	return entriesFingerprint(entries)
}

/** Non-secret build flags that change the extension bundle, plus the tool versions that build it. */
export interface BuildFlags {
	[key: string]: string
}

export async function buildFlagsDigest(flags: BuildFlags, tools: Record<string, string>): Promise<string> {
	const stable = Object.entries(flags).sort(([a], [b]) => a.localeCompare(b))
	const toolEntries = Object.entries(tools).sort(([a], [b]) => a.localeCompare(b))
	return sha256(JSON.stringify({ flags: stable, tools: toolEntries }))
}

export async function commandVersion(command: string, args: string[]): Promise<string> {
	try {
		const { stdout, stderr } = await run(command, args, { cwd: REPO_ROOT, timeout: 20_000 })
		return (stdout || stderr).split("\n")[0].trim()
	} catch {
		return "unknown"
	}
}

/** The fingerprint of the machine/browser/font stack: differences here make pixel comparisons noisy by definition. */
export async function environmentFingerprint(browser = "unknown"): Promise<EnvironmentFingerprint> {
	const badgeFontPath = path.join(
		REPO_ROOT,
		"node_modules/@fontsource-variable/bricolage-grotesque/files/bricolage-grotesque-latin-opsz-normal.woff2",
	)
	const fontBytes = await readFile(badgeFontPath).catch(() => Buffer.alloc(0))
	return {
		os: `${process.platform} ${process.arch}`,
		arch: process.arch,
		node: process.version,
		playwright: await commandVersion("npx", ["playwright", "--version"]),
		browser,
		deviceScaleFactor: 1,
		locale: "en-US",
		timezone: "UTC",
		badgeFont: sha256(fontBytes).slice(0, 16),
	}
}

/** A compact `{ ref, sha, dirty }` for CLI output and manifests. */
export interface SourceState {
	ref: string
	sha: string
	dirty: boolean
}

export async function sourceState(ref: string, mode: "ref" | "worktree"): Promise<SourceState> {
	if (mode === "worktree") return { ref: "worktree", sha: await headSha(), dirty: await workingTreeDirty() }
	return { ref, sha: await resolveCommit(ref), dirty: false }
}

/**
 * The fixture stack a capture draws: the saved pages, the artwork/seeded-rating data and the harness that serves them.
 * A comparison may only call pixel differences "capture noise" when this is unchanged on both sides.
 */
export const FIXTURE_INPUT_PATHS = [
	"e2e/visual/fixtures",
	"e2e/visual/art.ts",
	"e2e/visual/ratings.ts",
	"e2e/visual/sites.ts",
	"e2e/visual/harness.ts",
	"e2e/visual/geometry.ts",
	"e2e/sites/replay.ts",
	"e2e/sites/record.ts",
	"e2e/sites/steps.ts",
]

/** The current capture-driver code (the review pipeline itself), hashed the same way. */
export const DRIVER_INPUT_PATHS = ["e2e/design-review"]

/** Content hash over a set of repo-relative files/directories (sha256 of path\0content, sorted). */
export async function treeContentFingerprint(
	relativePaths: string[],
	exclude: (file: string) => boolean = () => false,
): Promise<string> {
	const files: string[] = []
	for (const relative of relativePaths) {
		const absolute = path.join(REPO_ROOT, relative)
		const info = await stat(absolute).catch(() => undefined)
		if (!info) continue
		if (info.isDirectory()) await collectFiles(absolute, files)
		else files.push(absolute)
	}
	const entries: { path: string; content: string }[] = []
	for (const file of files) {
		const relative = path.relative(REPO_ROOT, file).split(path.sep).join("/")
		if (exclude(relative)) continue
		entries.push({ path: relative, content: sha256(await readFile(file)) })
	}
	entries.sort((a, b) => a.path.localeCompare(b.path))
	const hash = createHash("sha256")
	for (const entry of entries) hash.update(`${entry.path}\0${entry.content}\n`)
	return hash.digest("hex")
}

export const fixturesFingerprint = (): Promise<string> => treeContentFingerprint(FIXTURE_INPUT_PATHS)
export const driverFingerprint = (): Promise<string> =>
	treeContentFingerprint(
		DRIVER_INPUT_PATHS,
		(file) => file.includes("/tests/") || file.endsWith("/verify.ts") || file.endsWith("/inventory.ts"),
	)
