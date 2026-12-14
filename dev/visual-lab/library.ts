// The state library: the bundled fixture pages plus the page states saved from live sites in the e2e/sites capture
// format (see e2e/sites/capture.ts). A scan is best-effort, so one broken capture directory becomes an entry in
// `problems` instead of failing the whole library.
import { readdir, readFile, stat } from "node:fs/promises"
import path from "node:path"
import { FIXTURE_STATES } from "./fixtures"
import { isViewport, type LabState, type ServiceId, type StateLibrary, type Viewport } from "./model"

const DEFAULT_VIEWPORT: Viewport = { width: 1440, height: 900 }

/** Captures are written to and renamed into place through `.partial` paths, which are never complete states. */
const PARTIAL_SUFFIX = ".partial"

/** The capture format names services as their sites do; the lab uses StreamBuddy's own service ids. */
const SERVICE_ALIASES: Record<string, ServiceId> = {
	netflix: "netflix",
	"prime-video": "prime",
	prime: "prime",
	amazon: "prime",
	"amazon-video": "prime",
	"hbo-max": "max",
	hbo: "max",
	max: "max",
}

/** The fields of a capture's meta.json the library reads; anything else is left to the session. */
interface CaptureMeta {
	state?: unknown
	service?: unknown
	url?: unknown
	viewport?: unknown
}

export interface LibraryOptions {
	/** A captures root containing state directories, or one state directory itself. */
	capturesDir?: string
}

/** A scanned state before the library assigns it a unique id. */
type ScannedState = Omit<LabState, "id">

type MetaRead = { ok: true; value: unknown } | { ok: false; reason: "missing" | "invalid" }

const describeError = (error: unknown) => (error instanceof Error ? error.message : String(error))

/** Lowercases and hyphenates a label so ids stay stable whatever the site or directory calls it. */
function slug(value: string): string {
	return value
		.toLowerCase()
		.trim()
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-+|-+$/g, "")
}

function serviceId(serviceName: string): ServiceId {
	const slugged = slug(serviceName)
	return SERVICE_ALIASES[slugged] ?? (slugged || "unknown")
}

/** Reads and parses a JSON file, reporting missing and malformed files instead of throwing for them. */
async function readJson(file: string): Promise<MetaRead> {
	let text: string
	try {
		text = await readFile(file, "utf8")
	} catch (error) {
		if ((error as { code?: string }).code === "ENOENT") return { ok: false, reason: "missing" }
		throw error
	}
	try {
		return { ok: true, value: JSON.parse(text) }
	} catch {
		return { ok: false, reason: "invalid" }
	}
}

async function isDirectory(dir: string): Promise<boolean> {
	try {
		return (await stat(dir)).isDirectory()
	} catch {
		return false
	}
}

async function isFile(file: string): Promise<boolean> {
	try {
		return (await stat(file)).isFile()
	} catch {
		return false
	}
}

/** The expected badge count, when the capture saved one as an integer. */
async function readBadges(dir: string): Promise<number | undefined> {
	let text: string
	try {
		text = (await readFile(path.join(dir, "badges.txt"), "utf8")).trim()
	} catch {
		return undefined
	}
	return /^\d+$/.test(text) ? Number.parseInt(text, 10) : undefined
}

/** Reads one capture directory. Throws a short message when the directory is not a usable state. */
async function scanState(dir: string, fallbackName: string): Promise<ScannedState> {
	const metaRead = await readJson(path.join(dir, "meta.json"))
	if (!metaRead.ok)
		throw new Error(metaRead.reason === "missing" ? "meta.json is missing" : "meta.json is not valid JSON")
	if (!metaRead.value || typeof metaRead.value !== "object" || Array.isArray(metaRead.value))
		throw new Error("meta.json is not an object")

	const { state, service, url, viewport } = metaRead.value as CaptureMeta
	if (typeof service !== "string" || !service.trim()) throw new Error("meta.json has no service")
	if (typeof url !== "string" || !url.trim()) throw new Error("meta.json has no url")

	const name = typeof state === "string" && state.trim() ? state.trim() : fallbackName
	// e2e/sites/record.ts writes recording.json + recording/ (and storage.json) for a state saved with --record;
	// recordings/ is accepted too, for older or hand-made states.
	const interactive =
		(await isFile(path.join(dir, "recording.json"))) ||
		(await isDirectory(path.join(dir, "recording"))) ||
		(await isDirectory(path.join(dir, "recordings")))
	const shot = path.join(dir, "shot.png")

	return {
		kind: "capture",
		service: serviceId(service),
		serviceName: service.trim(),
		name,
		url: url.trim(),
		viewport: isViewport(viewport) ? { width: viewport.width, height: viewport.height } : { ...DEFAULT_VIEWPORT },
		badges: await readBadges(dir),
		interactive,
		captureDir: dir,
		captureShot: (await isFile(shot)) ? shot : undefined,
		limitations: interactive
			? ["Saved from the live site; the recording runs the site's own code."]
			: ["Saved from the live site; site scripts do not run."],
	}
}

/** Scans a captures root (state directories inside it) or a single state directory (meta.json inside it). */
async function scanCapturesDir(dir: string, scanned: ScannedState[], problems: string[]): Promise<void> {
	const rootMeta = await readJson(path.join(dir, "meta.json")).catch((error: unknown) => {
		problems.push(`cannot read ${dir}: ${describeError(error)}`)
		return undefined
	})
	if (!rootMeta) return
	if (rootMeta.ok) {
		try {
			scanned.push(await scanState(dir, path.basename(dir)))
		} catch (error) {
			problems.push(`${path.basename(dir)}: ${describeError(error)}`)
		}
		return
	}
	if (rootMeta.reason === "invalid") {
		problems.push(`${path.basename(dir)}: meta.json is not valid JSON`)
		return
	}
	// a captures root: each subdirectory is one state, and an interrupted capture's `.partial` directory is not
	const entries = await readdir(dir, { withFileTypes: true }).catch((error: unknown) => {
		problems.push(`cannot read ${dir}: ${describeError(error)}`)
		return []
	})
	const stateDirs = entries
		.filter((entry) => entry.isDirectory() && !entry.name.endsWith(PARTIAL_SUFFIX))
		.sort((a, b) => a.name.localeCompare(b.name))
	for (const entry of stateDirs) {
		try {
			scanned.push(await scanState(path.join(dir, entry.name), entry.name))
		} catch (error) {
			problems.push(`${entry.name}: ${describeError(error)}`)
		}
	}
}

/** Gives every capture a stable id, suffixing duplicates with -2, -3, ... so ids stay unique. */
function assignIds(scanned: ScannedState[]): LabState[] {
	const used = new Set(FIXTURE_STATES.map((state) => state.id))
	return scanned.map((state) => {
		const base = `capture-${state.service}-${slug(state.name) || "state"}`
		let id = base
		for (let suffix = 2; used.has(id); suffix++) id = `${base}-${suffix}`
		used.add(id)
		return { ...state, id }
	})
}

export function createLibrary(options: LibraryOptions = {}): StateLibrary {
	const capturesDir = options.capturesDir ? path.resolve(options.capturesDir) : undefined
	let states: LabState[] = [...FIXTURE_STATES]
	let problems: string[] = []

	async function refresh(): Promise<LabState[]> {
		const scanned: ScannedState[] = []
		const found: string[] = []
		if (capturesDir) await scanCapturesDir(capturesDir, scanned, found)
		problems = found
		states = [...FIXTURE_STATES, ...assignIds(scanned)]
		return states
	}

	return {
		list: () => states,
		get: (id: string) => states.find((state) => state.id === id),
		refresh,
		get capturesDir() {
			return capturesDir
		},
		get problems() {
			return problems
		},
	}
}
