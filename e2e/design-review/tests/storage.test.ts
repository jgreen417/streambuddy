// Unit tests for baseline/run storage. Every test uses a dependency-injected temporary root, so the real
// e2e/.design-review baselines and runs are never read or written.
import { createHash } from "node:crypto"
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { PNG } from "pngjs"
import { afterAll, describe, expect, it } from "vitest"
import { copyFileAtomic, createStorage, sha256File, type CreateBaselineOptions, type Storage } from "../storage"
import {
	EXIT_CORRUPT,
	EXIT_INFRASTRUCTURE,
	EXIT_INVALID,
	EXIT_MISSING_BASELINE,
	ReviewError,
	type CaptureManifestEntry,
	type EnvironmentFingerprint,
	type RunManifest,
	type ScenarioService,
	type Scope,
	type ViewportName,
} from "../model"

const TEMP_ROOT = await mkdtemp(path.join(tmpdir(), "streambuddy-storage-test-"))
afterAll(async () => {
	await rm(TEMP_ROOT, { recursive: true, force: true })
})

const sha = (data: Buffer): string => createHash("sha256").update(data).digest("hex")
let rootCounter = 0
const freshRoot = (): string => path.join(TEMP_ROOT, `case-${++rootCounter}`)

const environment: EnvironmentFingerprint = {
	os: "test test",
	arch: "test",
	node: "v26.0.0",
	playwright: "1.56.1",
	browser: "chromium",
	deviceScaleFactor: 1,
	locale: "en-US",
	timezone: "UTC",
	badgeFont: "0123456789abcdef",
}

const timings = { totalMs: 1, resolveMs: 0, buildsMs: 0, capturesMs: 0, comparisonsMs: 0, reportMs: 0 }

function buildProvenance(ref = "HEAD"): RunManifest["base"] {
	return {
		ref,
		sha: "0123456789abcdef0123456789abcdef01234567",
		dirty: false,
		sourceFingerprint: `fingerprint-${ref}`,
		extensionDir: `/tmp/${ref}`,
		buildMs: 1,
		cacheHit: true,
		buildFlags: {},
		warnings: [],
	}
}

async function makePng(
	width = 8,
	height = 6,
	colour: [number, number, number, number] = [200, 10, 10, 255],
): Promise<Buffer> {
	const png = new PNG({ width, height })
	for (let index = 0; index < width * height; index++) png.data.set(colour, index * 4)
	return PNG.sync.write(png)
}

function makeEntry(scenarioId: string, viewport: ViewportName, png: Buffer, scenarioVersion = 1): CaptureManifestEntry {
	const decoded = PNG.sync.read(png)
	return {
		scenarioId,
		scenarioVersion,
		viewport,
		mode: "extension",
		png: `after/${scenarioId}.${viewport}.png`,
		sha256: sha(png),
		width: decoded.width,
		height: decoded.height,
		geometryStatus: "pass",
		behaviourStatus: "pass",
		geometryProblems: [],
		behaviourProblems: [],
		behaviourNotes: [],
		interactions: [],
		warnings: [],
	}
}

async function writeRun(
	root: string,
	options: {
		runId: string
		mode?: RunManifest["mode"]
		baselineName?: string
		status?: RunManifest["status"]
		createdAt?: string
		scenarios?: RunManifest["scenarios"]
		captures: { entry: CaptureManifestEntry; png: Buffer }[]
	},
): Promise<string> {
	const runDir = path.join(root, "runs", options.runId)
	await mkdir(path.join(runDir, "after"), { recursive: true })
	for (const { entry, png } of options.captures) {
		const file = path.join(runDir, entry.png)
		await mkdir(path.dirname(file), { recursive: true })
		await writeFile(file, png)
	}
	const manifest: RunManifest = {
		schemaVersion: 1,
		runId: options.runId,
		createdAt: options.createdAt ?? "2026-01-01T00:00:00.000Z",
		mode: options.mode ?? "baseline",
		selection: { scopes: [], services: [], scenarioIds: [], viewports: [] },
		base: buildProvenance("base"),
		target: buildProvenance("worktree"),
		environment,
		inputs: { fixtures: "fixtures-fingerprint", driver: "driver-fingerprint" },
		scenarios: options.scenarios ?? [],
		captures: options.captures.map(({ entry }) => entry),
		baselineName: options.baselineName,
		timings,
		status: options.status ?? "pass",
		warnings: [],
	}
	await writeFile(path.join(runDir, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`)
	return runDir
}

async function writeMinimalRun(root: string, runId: string, createdAt: string, status: string): Promise<void> {
	const runDir = path.join(root, "runs", runId)
	await mkdir(runDir, { recursive: true })
	await writeFile(
		path.join(runDir, "manifest.json"),
		`${JSON.stringify({ schemaVersion: 1, runId, createdAt, status }, null, 2)}\n`,
	)
}

async function expectReviewError(promise: Promise<unknown>, exitCode: number, message?: RegExp): Promise<ReviewError> {
	const error = await promise.then(
		() => null,
		(raised: unknown) => raised,
	)
	expect(error).toBeInstanceOf(ReviewError)
	const reviewError = error as ReviewError
	expect(reviewError.exitCode).toBe(exitCode)
	if (message) expect(reviewError.message).toMatch(message)
	return reviewError
}

async function previousVersions(root: string, name: string): Promise<string[]> {
	const entries = await readdir(path.join(root, "baselines", ".previous"), { withFileTypes: true }).catch(() => [])
	return entries
		.filter((entry) => entry.isDirectory() && entry.name.startsWith(`${name}-`))
		.map((entry) => entry.name)
		.sort()
}

function captureOptions(
	name: string,
	captures: { entry: CaptureManifestEntry; png: Buffer }[],
	extra: Partial<CreateBaselineOptions> = {},
): CreateBaselineOptions {
	return { name, environment, captures, ...extra }
}

describe("createBaseline / readBaseline / listBaselines", () => {
	it("writes captures and a manifest, then reads them back", async () => {
		const root = freshRoot()
		const storage: Storage = createStorage({ root })
		const badgePng = await makePng(8, 6)
		const popupPng = await makePng(10, 8, [10, 200, 10, 255])
		const created = await storage.createBaseline(
			captureOptions("main", [
				{ entry: makeEntry("netflix.badges.list", "desktop", badgePng), png: badgePng },
				{ entry: makeEntry("chrome.popup.home", "mobile", popupPng), png: popupPng },
			]),
		)
		expect(created.schemaVersion).toBe(1)
		expect(created.name).toBe("main")
		expect(created.captures).toHaveLength(2)
		expect(created.captures[0].png).toBe("captures/netflix.badges.list.desktop.png")
		expect(created.captures[0].sha256).toBe(sha(badgePng))
		expect(created.captures[0].scenarioVersion).toBe(1)
		expect(Number.isNaN(Date.parse(created.updatedAt))).toBe(false)

		const onDisk = await readFile(path.join(root, "baselines", "main", "captures", "netflix.badges.list.desktop.png"))
		expect(onDisk.equals(badgePng)).toBe(true)
		expect(await readFile(path.join(root, "baselines", "main", "baseline.json"), "utf8")).toContain(
			'"schemaVersion": 1',
		)

		const read = await storage.readBaseline("main")
		expect(read).toEqual(created)
		expect(await storage.listBaselines()).toEqual([{ name: "main", captures: 2, updatedAt: created.updatedAt }])
	})

	it("refuses to overwrite an existing baseline without replace", async () => {
		const root = freshRoot()
		const storage = createStorage({ root })
		const png = await makePng()
		await storage.createBaseline(
			captureOptions("main", [{ entry: makeEntry("netflix.badges.list", "desktop", png), png }]),
		)
		await expectReviewError(
			storage.createBaseline(
				captureOptions("main", [{ entry: makeEntry("netflix.badges.list", "desktop", png), png }]),
			),
			EXIT_INVALID,
			/replace/,
		)
	})

	it("rejects a capture whose PNG does not match the recorded sha256", async () => {
		const root = freshRoot()
		const storage = createStorage({ root })
		const png = await makePng()
		const entry = makeEntry("netflix.badges.list", "desktop", png)
		const tampered = { ...entry, sha256: sha(Buffer.from("something else")) }
		await expectReviewError(
			storage.createBaseline(captureOptions("main", [{ entry: tampered, png }])),
			EXIT_CORRUPT,
			/sha256/,
		)
	})
})

describe("replace keeps a recoverable previous version", () => {
	it("archives the old baseline under .previous before atomically swapping", async () => {
		const root = freshRoot()
		const storage = createStorage({ root })
		const oldPng = await makePng(8, 6)
		await storage.createBaseline(
			captureOptions("main", [{ entry: makeEntry("netflix.badges.list", "desktop", oldPng), png: oldPng }]),
		)
		const newPng = await makePng(8, 6, [5, 5, 250, 255])
		const replaced = await storage.createBaseline(
			captureOptions("main", [{ entry: makeEntry("netflix.badges.list", "desktop", newPng, 2), png: newPng }], {
				replace: true,
				sourceRunId: "run-9",
			}),
		)
		expect(replaced.captures[0].scenarioVersion).toBe(2)
		expect(replaced.sourceRunId).toBe("run-9")
		expect(await storage.readBaseline("main")).toEqual(replaced)

		const previous = await previousVersions(root, "main")
		expect(previous).toHaveLength(1)
		const archived = JSON.parse(
			await readFile(path.join(root, "baselines", ".previous", previous[0], "baseline.json"), "utf8"),
		) as { captures: { scenarioVersion: number }[] }
		expect(archived.captures[0].scenarioVersion).toBe(1)
		const archivedPng = await readFile(
			path.join(root, "baselines", ".previous", previous[0], "captures/netflix.badges.list.desktop.png"),
		)
		expect(archivedPng.equals(oldPng)).toBe(true)

		const leftovers = (await readdir(path.join(root, "baselines"))).filter((entry) => entry.startsWith(".tmp-"))
		expect(leftovers).toEqual([])
	})
})

describe("readBaseline error codes and integrity", () => {
	it("reports a missing baseline as EXIT_MISSING_BASELINE", async () => {
		const storage = createStorage({ root: freshRoot() })
		await expectReviewError(storage.readBaseline("nope"), EXIT_MISSING_BASELINE, /not found/)
	})

	it("reports malformed and unsupported manifests as EXIT_CORRUPT", async () => {
		const root = freshRoot()
		const storage = createStorage({ root })
		await mkdir(path.join(root, "baselines", "broken"), { recursive: true })
		await writeFile(path.join(root, "baselines", "broken", "baseline.json"), "{ nope")
		await expectReviewError(storage.readBaseline("broken"), EXIT_CORRUPT, /not valid JSON/)

		await mkdir(path.join(root, "baselines", "future"), { recursive: true })
		await writeFile(
			path.join(root, "baselines", "future", "baseline.json"),
			JSON.stringify({ schemaVersion: 2, name: "future", createdAt: "x", updatedAt: "x", environment, captures: [] }),
		)
		await expectReviewError(storage.readBaseline("future"), EXIT_CORRUPT, /schemaVersion/)
	})

	it("sanitises traversal-like baseline names instead of escaping the baselines directory", async () => {
		const root = freshRoot()
		const storage = createStorage({ root })
		await expectReviewError(storage.readBaseline("../escape"), EXIT_MISSING_BASELINE, /escape/)
		const baselines = await readdir(path.join(root, "baselines")).catch(() => [])
		expect(baselines).toEqual([])
	})

	it("detects a capture whose bytes no longer match the recorded hash", async () => {
		const root = freshRoot()
		const storage = createStorage({ root })
		const png = await makePng(8, 6)
		const created = await storage.createBaseline(
			captureOptions("main", [{ entry: makeEntry("netflix.badges.list", "desktop", png), png }]),
		)
		const replacement = await makePng(8, 6, [1, 2, 3, 255])
		await writeFile(path.join(root, "baselines", "main", created.captures[0].png), replacement)
		await expectReviewError(storage.readBaseline("main"), EXIT_CORRUPT, /integrity/)
	})
})

describe("validateBaseline", () => {
	it("reports unknown scenarios, unknown viewports and missing files as problems", async () => {
		const root = freshRoot()
		const storage = createStorage({ root })
		const png = await makePng()
		const baseline = await storage.createBaseline(
			captureOptions("main", [{ entry: makeEntry("netflix.badges.list", "desktop", png), png }]),
		)
		const ok = await storage.validateBaseline(baseline, { knownScenario: () => true, knownViewport: () => true })
		expect(ok).toEqual({ ok: true, problems: [] })

		const incompatible = await storage.validateBaseline(baseline, {
			knownScenario: () => false,
			knownViewport: () => false,
		})
		expect(incompatible.ok).toBe(false)
		expect(incompatible.problems.join("\n")).toContain("unknown scenario")
		expect(incompatible.problems.join("\n")).toContain("unknown viewport")

		await rm(path.join(root, "baselines", "main", baseline.captures[0].png))
		const missing = await storage.validateBaseline(baseline, { knownScenario: () => true, knownViewport: () => true })
		expect(missing.ok).toBe(false)
		expect(missing.problems.join("\n")).toContain("missing or unreadable")
	})
})

describe("promoteBaseline", () => {
	async function promoteFixture(root: string): Promise<{ storage: Storage; runId: string }> {
		const storage = createStorage({ root })
		const badgesOld = await makePng(8, 6)
		const popupOld = await makePng(12, 9, [9, 9, 240, 255])
		await storage.createBaseline(
			captureOptions("main", [
				{ entry: makeEntry("netflix.badges.list", "desktop", badgesOld), png: badgesOld },
				{ entry: makeEntry("chrome.popup.home", "mobile", popupOld), png: popupOld },
			]),
		)
		const runId = "20260101t000000z-run1"
		const badgesNew = await makePng(8, 6, [240, 240, 240, 255])
		const popupNew = await makePng(12, 9, [240, 9, 9, 255])
		await writeRun(root, {
			runId,
			mode: "baseline",
			baselineName: "main",
			status: "pass",
			scenarios: [
				{
					id: "netflix.badges.list",
					version: 2,
					scope: "badges" as Scope,
					service: "netflix" as ScenarioService,
					description: "badges",
				},
				{
					id: "chrome.popup.home",
					version: 1,
					scope: "popup" as Scope,
					service: "chrome" as ScenarioService,
					description: "popup",
				},
			],
			captures: [
				{ entry: makeEntry("netflix.badges.list", "desktop", badgesNew, 2), png: badgesNew },
				{ entry: makeEntry("chrome.popup.home", "mobile", popupNew, 1), png: popupNew },
			],
		})
		return { storage, runId }
	}

	it("promotes only the selected scope and preserves unrelated captures", async () => {
		const root = freshRoot()
		const { storage, runId } = await promoteFixture(root)
		const before = await storage.readBaseline("main")
		const result = await storage.promoteBaseline({ runId, scope: ["badges"] })
		expect(result.promoted).toEqual(["netflix.badges.list.desktop"])
		expect(result.baseline.sourceRunId).toBe(runId)
		const badges = result.baseline.captures.find((capture) => capture.scenarioId === "netflix.badges.list")
		const popup = result.baseline.captures.find((capture) => capture.scenarioId === "chrome.popup.home")
		expect(badges?.scenarioVersion).toBe(2)
		expect(popup?.scenarioVersion).toBe(1)
		expect(popup?.sha256).toBe(before.captures.find((capture) => capture.scenarioId === "chrome.popup.home")?.sha256)
		expect(await storage.readBaseline("main")).toEqual(result.baseline)
		expect(await previousVersions(root, "main")).toHaveLength(1)
	})

	it("claims no baseline-wide inputs when it keeps captures taken from other inputs", async () => {
		const root = freshRoot()
		const { storage, runId } = await promoteFixture(root)
		const result = await storage.promoteBaseline({ runId, scope: ["badges"] })
		expect(result.baseline.sourceFingerprint).toBeUndefined()
		expect(result.baseline.fixturesFingerprint).toBeUndefined()
		expect(result.baseline.driverFingerprint).toBeUndefined()
	})

	it("keeps the run's inputs on a partial promotion over a baseline from the same inputs", async () => {
		const root = freshRoot()
		const { storage, runId } = await promoteFixture(root)
		await storage.promoteBaseline({ runId, all: true })
		const result = await storage.promoteBaseline({ runId, scope: ["badges"] })
		expect(result.baseline.sourceFingerprint).toBe("fingerprint-worktree")
		expect(result.baseline.fixturesFingerprint).toBe("fixtures-fingerprint")
		expect(result.baseline.driverFingerprint).toBe("driver-fingerprint")
	})

	it("promotes everything when all: true is explicit", async () => {
		const root = freshRoot()
		const { storage, runId } = await promoteFixture(root)
		const result = await storage.promoteBaseline({ runId, all: true })
		expect(result.promoted).toEqual(["chrome.popup.home.mobile", "netflix.badges.list.desktop"])
		expect(result.baseline.captures).toHaveLength(2)
		expect(result.baseline.captures.every((capture) => capture.sourceFingerprint === "fingerprint-worktree")).toBe(true)
	})

	it("refuses to promote without a scope selection", async () => {
		const root = freshRoot()
		const { storage, runId } = await promoteFixture(root)
		await expectReviewError(storage.promoteBaseline({ runId }), EXIT_INVALID, /scope/)
	})

	it("rejects missing, corrupt, failed and tampered runs with the right codes", async () => {
		const root = freshRoot()
		const { storage } = await promoteFixture(root)

		await expectReviewError(storage.promoteBaseline({ runId: "missing-run", all: true }), EXIT_INVALID, /not found/)

		const corruptRun = "20260101t000000z-corrupt"
		await mkdir(path.join(root, "runs", corruptRun), { recursive: true })
		await writeFile(path.join(root, "runs", corruptRun, "manifest.json"), "{ broken")
		await expectReviewError(storage.promoteBaseline({ runId: corruptRun, all: true }), EXIT_CORRUPT, /not valid JSON/)

		const failedRun = "20260101t000000z-failed"
		await writeRun(root, {
			runId: failedRun,
			mode: "baseline",
			baselineName: "main",
			status: "failed",
			captures: [{ entry: makeEntry("netflix.badges.list", "desktop", await makePng()), png: await makePng() }],
		})
		await expectReviewError(storage.promoteBaseline({ runId: failedRun, all: true }), EXIT_INVALID, /not promotable/)

		const tamperedPng = await makePng()
		await writeRun(root, {
			runId: "20260101t000000z-tampered",
			mode: "baseline",
			baselineName: "main",
			status: "pass",
			scenarios: [
				{ id: "netflix.badges.list", version: 1, scope: "badges", service: "netflix", description: "badges" },
			],
			captures: [{ entry: makeEntry("netflix.badges.list", "desktop", tamperedPng), png: tamperedPng }],
		})
		await writeFile(
			path.join(root, "runs", "20260101t000000z-tampered", "after", "netflix.badges.list.desktop.png"),
			await makePng(8, 6, [1, 1, 1, 255]),
		)
		await expectReviewError(
			storage.promoteBaseline({ runId: "20260101t000000z-tampered", all: true }),
			EXIT_CORRUPT,
			/integrity/,
		)
		expect((await storage.readBaseline("main")).captures).toHaveLength(2)
	})

	it("reports a missing baseline for a baseline-mode run and bootstraps a named historical run", async () => {
		const root = freshRoot()
		const storage = createStorage({ root })
		const png = await makePng()
		await writeRun(root, {
			runId: "20260101t000000z-base",
			mode: "baseline",
			baselineName: "absent",
			status: "pass",
			scenarios: [
				{ id: "netflix.badges.list", version: 1, scope: "badges", service: "netflix", description: "badges" },
			],
			captures: [{ entry: makeEntry("netflix.badges.list", "desktop", png), png }],
		})
		await expectReviewError(
			storage.promoteBaseline({ runId: "20260101t000000z-base", all: true }),
			EXIT_MISSING_BASELINE,
		)

		const historicalPng = await makePng(6, 5, [3, 4, 5, 255])
		await writeRun(root, {
			runId: "20260101t000000z-historical",
			mode: "historical",
			status: "changed",
			scenarios: [
				{ id: "netflix.badges.list", version: 1, scope: "badges", service: "netflix", description: "badges" },
			],
			captures: [{ entry: makeEntry("netflix.badges.list", "desktop", historicalPng), png: historicalPng }],
		})
		const result = await storage.promoteBaseline({ runId: "20260101t000000z-historical", all: true, name: "fresh" })
		expect(result.baseline.name).toBe("fresh")
		expect(result.promoted).toEqual(["netflix.badges.list.desktop"])
		expect((await storage.readBaseline("fresh")).captures).toHaveLength(1)
	})
})

describe("cleanRuns", () => {
	async function cleanFixture(): Promise<{ root: string; storage: Storage }> {
		const root = freshRoot()
		const storage = createStorage({ root })
		await writeMinimalRun(root, "run-1", "2026-01-01T00:00:00.000Z", "pass")
		await writeMinimalRun(root, "run-2", "2026-01-02T00:00:00.000Z", "pass")
		await writeMinimalRun(root, "run-3", "2026-01-03T00:00:00.000Z", "pass")
		await writeMinimalRun(root, "run-4", "2026-01-04T00:00:00.000Z", "running")
		await mkdir(path.join(root, "runs", "junk"), { recursive: true })
		await writeFile(path.join(root, "runs", "stray.txt"), "not a run")
		const outside = path.join(root, "outside")
		await mkdir(outside, { recursive: true })
		await writeMinimalRun(outside, "linked-run", "2025-01-01T00:00:00.000Z", "pass")
		await symlink(path.join(outside, "runs", "linked-run"), path.join(root, "runs", "linked-run"))
		await mkdir(path.join(root, "baselines"), { recursive: true })
		await writeFile(path.join(root, "baselines", "keep.me"), "baseline state")
		return { root, storage }
	}

	it("dry-runs the deletion decision without touching the filesystem", async () => {
		const { root, storage } = await cleanFixture()
		const result = await storage.cleanRuns({ dryRun: true, keep: 2 })
		expect(result.dryRun).toBe(true)
		expect(result.kept).toEqual(["run-4", "run-3"])
		expect(result.deleted).toEqual(["run-2", "run-1"])
		expect(result.skipped).toEqual(["junk", "linked-run", "stray.txt"])
		expect(await readdir(path.join(root, "runs"))).toContain("run-1")
	})

	it("keeps the newest N plus running runs, skips foreign and symlinked entries and never touches baselines", async () => {
		const { root, storage } = await cleanFixture()
		const result = await storage.cleanRuns({ keep: 2 })
		expect(result.dryRun).toBe(false)
		expect(result.deleted).toEqual(["run-2", "run-1"])
		expect(result.kept).toEqual(["run-4", "run-3"])
		const remaining = await readdir(path.join(root, "runs"))
		expect(remaining).toContain("run-3")
		expect(remaining).toContain("run-4")
		expect(remaining).not.toContain("run-1")
		expect(remaining).not.toContain("run-2")
		expect(remaining).toContain("junk")
		expect(remaining).toContain("stray.txt")
		expect(remaining).toContain("linked-run")
		expect(await readdir(path.join(root, "outside", "runs"))).toContain("linked-run")
		expect(await readFile(path.join(root, "baselines", "keep.me"), "utf8")).toBe("baseline state")
	})

	it("defaults to keeping five runs and rejects a negative keep value", async () => {
		const { storage } = await cleanFixture()
		const result = await storage.cleanRuns({ dryRun: true })
		expect(result.kept).toEqual(["run-4", "run-3", "run-2", "run-1"])
		await expectReviewError(storage.cleanRuns({ keep: -1 }), EXIT_INVALID, /keep/)
	})
})

describe("file helpers and atomic writes", () => {
	it("hashes files and copies them atomically without leaving temp files", async () => {
		const root = freshRoot()
		const source = path.join(root, "source.bin")
		const destination = path.join(root, "nested", "deeper", "copy.bin")
		const payload = Buffer.from("atomic payload")
		await mkdir(root, { recursive: true })
		await writeFile(source, payload)
		await copyFileAtomic(source, destination)
		expect((await readFile(destination)).equals(payload)).toBe(true)
		expect(await sha256File(destination)).toBe(sha(payload))
		const leftovers = (await readdir(path.dirname(destination))).filter((name) => name.endsWith(".tmp"))
		expect(leftovers).toEqual([])
		await expectReviewError(sha256File(path.join(root, "missing.bin")), EXIT_INFRASTRUCTURE)
		await expectReviewError(copyFileAtomic(path.join(root, "missing.bin"), destination), EXIT_INFRASTRUCTURE)
	})
})
