// Tests the state library against a scratch captures root in the e2e/sites capture format: the valid, interrupted
// and broken directories a developer's e2e/sites captures directory can realistically contain.
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { afterAll, describe, expect, it } from "vitest"
import { FIXTURE_STATES } from "./fixtures"
import { createLibrary } from "./library"

const roots: string[] = []

async function createRoot(): Promise<string> {
	const root = await mkdtemp(path.join(tmpdir(), "visual-lab-library-"))
	roots.push(root)
	return root
}

interface CaptureOptions {
	badges?: string
	shot?: boolean
	recordings?: boolean
}

/** Writes one capture directory the way e2e/sites/capture.ts does: meta.json plus optional badges/shot/recordings. */
async function writeCapture(
	root: string,
	dirName: string,
	meta: Record<string, unknown>,
	options: CaptureOptions = {},
): Promise<string> {
	const dir = path.join(root, dirName)
	await mkdir(dir, { recursive: true })
	await writeFile(path.join(dir, "meta.json"), JSON.stringify(meta))
	if (options.badges !== undefined) await writeFile(path.join(dir, "badges.txt"), options.badges)
	if (options.shot) await writeFile(path.join(dir, "shot.png"), "png")
	if (options.recordings) {
		// the layout e2e/sites/record.ts writes for a state saved with --record
		await writeFile(path.join(dir, "recording.json"), "[]")
		await writeFile(path.join(dir, "storage.json"), "{}")
		await mkdir(path.join(dir, "recording"), { recursive: true })
	}
	return dir
}

const netflixBrowse = {
	state: "Browse",
	service: "Netflix",
	url: "https://www.netflix.com/browse",
	viewport: { width: 1280, height: 800 },
}

afterAll(async () => {
	await Promise.all(roots.map((root) => rm(root, { recursive: true, force: true })))
})

describe("createLibrary", () => {
	it("scans a captures root and merges the fixture states", async () => {
		const root = await createRoot()
		const browseDir = await writeCapture(root, "netflix-browse", netflixBrowse, { badges: "27", shot: true })
		const primeDir = await writeCapture(
			root,
			"prime-home",
			{
				state: "Home",
				service: "Prime Video",
				url: "https://www.primevideo.com/storefront/home",
				// out of the allowed range, so the library falls back to the default viewport
				viewport: { width: 10, height: 10 },
			},
			{ badges: "14", recordings: true },
		)
		// an interrupted capture is left on disk; it must not appear as a state or as a problem
		await writeCapture(root, "old-capture.partial", {
			state: "Old",
			service: "Netflix",
			url: "https://www.netflix.com/browse",
		})
		const brokenDir = path.join(root, "broken")
		await mkdir(brokenDir, { recursive: true })
		await writeFile(path.join(brokenDir, "meta.json"), "{ not json")

		const library = createLibrary({ capturesDir: root })
		expect(library.capturesDir).toBe(path.resolve(root))
		const states = await library.refresh()
		expect(states).toBe(library.list())

		const captures = states.filter((state) => state.kind === "capture")
		expect(captures.map((state) => state.id)).toEqual(["capture-netflix-browse", "capture-prime-home"])
		expect(states.filter((state) => state.kind === "fixture")).toHaveLength(FIXTURE_STATES.length)

		const browse = library.get("capture-netflix-browse")
		if (!browse) throw new Error("capture-netflix-browse is missing")
		expect(browse).toMatchObject({
			kind: "capture",
			service: "netflix",
			serviceName: "Netflix",
			name: "Browse",
			url: "https://www.netflix.com/browse",
			viewport: { width: 1280, height: 800 },
			badges: 27,
			interactive: false,
			captureDir: browseDir,
			captureShot: path.join(browseDir, "shot.png"),
			limitations: ["Saved from the live site; site scripts do not run."],
		})
		expect(path.isAbsolute(browse.captureDir ?? "")).toBe(true)

		const prime = library.get("capture-prime-home")
		if (!prime) throw new Error("capture-prime-home is missing")
		expect(prime.service).toBe("prime")
		expect(prime.serviceName).toBe("Prime Video")
		expect(prime.viewport).toEqual({ width: 1440, height: 900 })
		expect(prime.badges).toBe(14)
		expect(prime.interactive).toBe(true)
		expect(prime.captureShot).toBeUndefined()
		expect(prime.limitations.join(" ")).toContain("recording")
		expect(prime.captureDir).toBe(primeDir)

		expect(library.get("nope")).toBeUndefined()
		expect(library.get("fixture-netflix-browse")).toBeDefined()
		expect(states.some((state) => state.id.includes("partial"))).toBe(false)

		expect(library.problems).toHaveLength(1)
		expect(library.problems[0]).toContain("broken")
		expect(library.problems[0]).toContain("not valid JSON")

		// refresh re-scans: a state added later shows up, and fixed directories clear their problems
		await writeCapture(
			root,
			"max-home",
			{ state: "Home", service: "HBO Max", url: "https://play.max.com/" },
			{ badges: "9" },
		)
		await rm(brokenDir, { recursive: true, force: true })
		const rescanned = await library.refresh()
		expect(rescanned.filter((state) => state.kind === "capture")).toHaveLength(3)
		const max = library.get("capture-max-home")
		if (!max) throw new Error("capture-max-home is missing")
		expect(max.service).toBe("max")
		expect(max.serviceName).toBe("HBO Max")
		expect(max.badges).toBe(9)
		expect(library.problems).toEqual([])
	})

	it("suffixes duplicate capture ids", async () => {
		const root = await createRoot()
		await writeCapture(root, "one", netflixBrowse)
		await writeCapture(root, "two", netflixBrowse)
		const library = createLibrary({ capturesDir: root })
		await library.refresh()
		const ids = library
			.list()
			.filter((state) => state.kind === "capture")
			.map((state) => state.id)
		expect(ids).toEqual(["capture-netflix-browse", "capture-netflix-browse-2"])
	})

	it("accepts one state directory as the captures directory", async () => {
		const parent = await createRoot()
		const dir = path.join(parent, "single")
		await mkdir(dir, { recursive: true })
		await writeFile(
			path.join(dir, "meta.json"),
			JSON.stringify({
				state: "Title page",
				service: "Netflix",
				url: "https://www.netflix.com/title/80057281",
				viewport: { width: 1440, height: 900 },
			}),
		)
		await writeFile(path.join(dir, "badges.txt"), "3")

		const library = createLibrary({ capturesDir: dir })
		const states = await library.refresh()
		expect(states.filter((state) => state.kind === "capture")).toHaveLength(1)
		const state = library.get("capture-netflix-title-page")
		if (!state) throw new Error("capture-netflix-title-page is missing")
		expect(state.name).toBe("Title page")
		expect(state.captureDir).toBe(path.resolve(dir))
		expect(state.badges).toBe(3)
		expect(state.interactive).toBe(false)
		expect(library.problems).toEqual([])
	})

	it("offers the fixture states without a captures directory", async () => {
		const library = createLibrary()
		expect(library.capturesDir).toBeUndefined()
		const states = await library.refresh()
		expect(states.map((state) => state.id)).toEqual(FIXTURE_STATES.map((state) => state.id))
		expect(states.every((state) => state.kind === "fixture")).toBe(true)
		expect(library.problems).toEqual([])
	})

	it("records an unreadable captures directory as a problem", async () => {
		const root = await createRoot()
		const library = createLibrary({ capturesDir: path.join(root, "missing") })
		const states = await library.refresh()
		expect(states.filter((state) => state.kind === "capture")).toEqual([])
		expect(library.problems).toHaveLength(1)
		expect(library.problems[0]).toContain("missing")
	})
})
