// The visual lab's shared language. Everything else in dev/visual-lab imports these types; no runtime dependencies
// beyond Playwright's Page type, so it can be read (and typechecked) on its own.
//
// The lab is a local development environment for StreamBuddy's visual UI. It opens one saved page state (a fixture
// page from e2e/visual, or a page captured from a live site in the e2e/sites capture format) in Chromium with the real
// built extension, and lets a developer switch viewport, ratings and badge settings, reload, rebuild the extension,
// take screenshots and check the card inspector, without opening the live services.

/**
 * The service a saved page belongs to. Captures name services as the sites do ("Netflix", "Amazon", "HBO"); the
 * library maps the known ones to StreamBuddy's canonical ids (netflix, prime, max) and slugs anything else, so
 * captures for a service StreamBuddy has no adapter for yet still open in the lab.
 */
export type ServiceId = "netflix" | "prime" | "max" | (string & {})

/** How a lab state was produced: a hand-authored fixture page, or a saved live page (e2e/sites capture format). */
export type StateKind = "fixture" | "capture"

export interface Viewport {
	width: number
	height: number
}

/** Named viewports the panel offers. Custom sizes are allowed through the API. */
export const VIEWPORT_PRESETS = {
	desktop: { width: 1440, height: 900 },
	laptop: { width: 1280, height: 800 },
	tablet: { width: 1024, height: 768 },
	phone: { width: 390, height: 844 },
} satisfies Record<string, Viewport>
export type ViewportName = keyof typeof VIEWPORT_PRESETS

/** Fictional ratings the lab seeds into the extension's cache. No title needs a live lookup. */
export type RatingsProfile = "mixed" | "high" | "low"
export const RATINGS_PROFILES: RatingsProfile[] = ["mixed", "high", "low"]

/** The extension settings the lab exposes. They map onto the extension's own sync settings. */
export interface LabSettings {
	badgeStyle: string
	friendsStyle: string
	ratingSources: "both" | "letterboxd" | "imdb" | "tmdb"
	signedIn: boolean
}
export const DEFAULT_SETTINGS: LabSettings = {
	badgeStyle: "classic",
	friendsStyle: "labels",
	ratingSources: "both",
	signedIn: true,
}

/** One page state the lab can open. */
export interface LabState {
	/** Stable id, unique across fixture and captured states: `fixture-netflix-browse`, `capture-netflix-browse`. */
	id: string
	kind: StateKind
	service: ServiceId
	serviceName: string
	/** Short label for the panel, such as "Browse" or "Film title page". */
	name: string
	/** The page's original URL; the saved page is served at this address. */
	url: string
	/** The viewport the page was authored or captured at. */
	viewport: Viewport
	/** How many `.sb-card-rating` badges the page is expected to draw, when known. */
	badges?: number
	/** True when a captured state also has a recording the site's own code can run from. */
	interactive: boolean
	/** Absolute path of the capture directory for a captured state. */
	captureDir?: string
	/** Absolute path of a screenshot saved beside a capture, when there is one. */
	captureShot?: string
	/** Honest notes about what this state cannot reproduce (missing resources, no live behaviour, ...). */
	limitations: string[]
}

/** A screenshot the lab saved from the open session. */
export interface Shot {
	/** File name inside the shots directory, served at `${api.shotsPath}/${file}`. */
	file: string
	/** URL path the panel can load the screenshot from. */
	url: string
	stateId: string
	/** ISO timestamp. */
	at: string
}

export type BuildPhase = "idle" | "building" | "ready" | "failed"
export interface BuildStatus {
	phase: BuildPhase
	/** The unpacked extension directory the lab loads. */
	extensionDir: string
	/** True while a `vite build --watch` process is rebuilding on source changes. */
	watching: boolean
	/** The last build's failure output, or a short confirmation. */
	message?: string
	/** ISO timestamp of the last finished build. */
	finishedAt?: string
}

export type SessionPhase = "idle" | "opening" | "ready" | "error"
export interface InspectorReport {
	ok: boolean
	/** The title the open inspector reported, when it opened. */
	title?: string
	/** Badges on the page when the check ran. */
	badgeCount: number
	message: string
}
export interface SessionStatus {
	phase: SessionPhase
	stateId?: string
	url?: string
	/** Badges currently drawn on the open page. */
	badges: number
	error?: string
	/** Set by the last run of the inspector check. */
	inspector?: InspectorReport
}

export interface LabStatus {
	build: BuildStatus
	session: SessionStatus
	shots: Shot[]
	/** Where captured states are scanned from, when a directory was configured. */
	capturesDir?: string
	/** Problems found while scanning captured states (unreadable directories, unsupported formats). */
	problems: string[]
}

/** Everything a session needs to open one state. */
export interface SessionConfig {
	settings: LabSettings
	viewport: Viewport
	profile: RatingsProfile
	interactive: boolean
}

/** The contract lab.ts implements for the panel server. */
export interface LabApi {
	listStates(): Promise<LabState[]>
	status(): LabStatus
	refreshStates(): Promise<LabState[]>
	openState(stateId: string, options?: Partial<SessionConfig>): Promise<void>
	closeSession(): Promise<void>
	reloadPage(): Promise<void>
	setViewport(viewport: Viewport): Promise<void>
	setProfile(profile: RatingsProfile): Promise<void>
	setSettings(settings: Partial<LabSettings>): Promise<void>
	rebuild(): Promise<void>
	screenshot(): Promise<Shot>
	checkInspector(): Promise<InspectorReport>
	subscribe(listener: LabListener): () => void
	/** The open session's Playwright page. Used by verification and by the server's screenshot/state-shot routes. */
	page(): unknown
	stop(): Promise<void>
}

export type LabEvent = { type: "status"; status: LabStatus } | { type: "log"; line: string }
export type LabListener = (event: LabEvent) => void

/** Options the CLI and verification pass to openLab(). */
export interface LabOptions {
	/** Directory scanned for e2e/sites capture states (a captures root, or one state directory). */
	capturesDir?: string
	/** Where lab output (screenshots, temp profiles) is written. Defaults to dev/.lab. */
	workDir?: string
	/** Run Chromium headless. Verification uses this; ordinary development does not. */
	headless?: boolean
	/** Rebuild the extension when src/ changes. Defaults to true when not headless. */
	watch?: boolean
	/** Skip the initial build when the built extension already exists (verification and quick starts). */
	skipBuild?: boolean
	/** Panel server port. 0 picks a free port. */
	port?: number
	/** Start the panel server. Defaults to true; verification drives the API over HTTP. */
	server?: boolean
}

/** The state library contract (dev/visual-lab/library.ts). */
export interface StateLibrary {
	list(): LabState[]
	get(id: string): LabState | undefined
	refresh(): Promise<LabState[]>
	readonly capturesDir?: string
	readonly problems: string[]
}

/** The build runner contract (dev/visual-lab/build.ts). */
export interface BuildRunner {
	/** Ensure a built extension is present, then start watching when configured. */
	start(): Promise<BuildStatus>
	/** Build once and wait. Throws with the build output when it fails. */
	rebuild(): Promise<BuildStatus>
	status(): BuildStatus
	/** Called after a watcher rebuild finishes, so the lab can reload the open page. */
	onRebuilt(listener: (status: BuildStatus) => void): void
	stop(): Promise<void>
}

/** The dev-browser session contract (dev/visual-lab/session.ts). */
export interface SessionApi {
	status(): SessionStatus
	open(state: LabState, config: SessionConfig): Promise<void>
	close(): Promise<void>
	reload(): Promise<void>
	setViewport(viewport: Viewport): Promise<void>
	setProfile(profile: RatingsProfile): Promise<void>
	setSettings(settings: Partial<LabSettings>): Promise<void>
	checkInspector(): Promise<InspectorReport>
	screenshot(file: string): Promise<void>
	page(): unknown
	stop(): Promise<void>
}

/** Serialises panel choices into a SessionConfig diff the lab can apply. */
export function nextConfig(current: SessionConfig, change: Partial<SessionConfig>): SessionConfig {
	return {
		settings: { ...current.settings, ...change.settings },
		viewport: change.viewport ?? current.viewport,
		profile: change.profile ?? current.profile,
		interactive: change.interactive ?? current.interactive,
	}
}

export function isViewport(value: unknown): value is Viewport {
	if (!value || typeof value !== "object") return false
	const { width, height } = value as Viewport
	return (
		Number.isInteger(width) &&
		Number.isInteger(height) &&
		width >= 320 &&
		height >= 240 &&
		width <= 5120 &&
		height <= 5120
	)
}

export function isRatingsProfile(value: unknown): value is RatingsProfile {
	return RATINGS_PROFILES.includes(value as RatingsProfile)
}

/** Picks `property` off an unknown JSON value, or throws a message naming it (used by the API routes). */
export function requireString(body: unknown, property: string): string {
	const value = (body as Record<string, unknown> | null)?.[property]
	if (typeof value !== "string" || !value) throw new Error(`${property} must be a non-empty string`)
	return value
}
