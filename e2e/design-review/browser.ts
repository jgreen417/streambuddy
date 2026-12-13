// The browser driver for one scenario capture. It does not fork the visual harness: the real extension is launched and
// every request answered by e2e/visual/harness (only the boundary named by a scenario's route mode is overridden), the
// page is opened according to the scenario's open kind, and the scenario's own setup/assertReady hooks put it in the
// state under test. Component captures use the same driver on a plain page: they are always labelled "component" and
// never claim to be an extension capture.
import { chromium, type Browser, type BrowserContext, type Locator, type Page, type Route } from "@playwright/test"
import { existsSync } from "node:fs"
import { rm } from "node:fs/promises"
import path from "node:path"
import { componentDefinition } from "./components"
import {
	EXIT_INFRASTRUCTURE,
	EXIT_INVALID,
	ReviewError,
	VIEWPORTS,
	type CaptureMode,
	type CaptureTarget,
	type RouteMode,
	type ScenarioContext,
	type ScenarioDefinition,
	type ViewportName,
} from "./model"
import { relativeToRepo } from "./paths"
import { extensionId as contextExtensionId, handle, launch, loaded, type OpenOptions } from "../visual/harness"

const DEFAULT_TIMEOUT = 20_000
const PAGE_LOAD_TIMEOUT = 45_000
const COMPONENT_READY_TIMEOUT = 60_000
// Lets the fixture router answer the extension service worker's own lookups (TMDb availability/search), exactly
// as playwright.config.ts does for the visual suite. Must be set before a browser launches.
process.env.PW_EXPERIMENTAL_SERVICE_WORKER_NETWORK_EVENTS = "1"

const LAUNCH_TIMEOUT = 60_000
const DEFAULT_MARGINS = 8
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

/** One open scenario capture: the page, the browser context that owns it, and what the capture may need to close it. */
export interface ScenarioSession {
	page: Page
	context: BrowserContext
	profileDir: string
	mode: CaptureMode
	extensionId?: string
	interactions: string[]
	warnings: string[]
	close(): Promise<void>
}

interface SessionMeta {
	viewportName: ViewportName
	viewport: { width: number; height: number }
	log: (line: string) => void
}

/** Per-session bookkeeping that the public ScenarioSession shape deliberately does not carry. */
const sessionMeta = new WeakMap<ScenarioSession, SessionMeta>()
/** Component captures launch their own plain browser; it is closed with the session. */
const componentBrowsers = new WeakMap<ScenarioSession, Browser>()
const closedSessions = new WeakSet<ScenarioSession>()

const noop = (): void => {}

function safeMessage(error: unknown, limit = 500): string {
	const message = error instanceof Error ? error.message : String(error)
	return message.replace(/\s+/g, " ").trim().slice(0, limit)
}

function infrastructureError(what: string, error: unknown): ReviewError {
	if (error instanceof ReviewError) return error
	return new ReviewError(EXIT_INFRASTRUCTURE, `${what}: ${safeMessage(error)}`)
}

// ---------------------------------------------------------------------------------------------------------------------
// Boundary overrides (only the boundary under test changes; everything else falls through to the fixture router)
// ---------------------------------------------------------------------------------------------------------------------

type BoundaryResponse = { status: number; body: Record<string, unknown> }

/** The TMDb URLs the visual harness answers, with the scenario's failure/empty boundary applied to them. */
function boundaryFor(mode: RouteMode, pathname: string): BoundaryResponse | undefined {
	if (mode === "default") return undefined
	if (/^\/3\/(?:movie|tv)\/[^/]+\/watch\/providers$/.test(pathname)) {
		if (mode === "provider-error") {
			return { status: 500, body: { success: false, status_message: "provider lookup failed" } }
		}
		if (mode === "provider-empty") {
			const link = "https://www.themoviedb.org/movie/1/watch"
			return { status: 200, body: { results: { US: { link }, GB: { link } } } }
		}
	}
	if (/^\/3\/search\//.test(pathname)) {
		if (mode === "search-error") return { status: 500, body: { success: false, status_message: "search failed" } }
		if (mode === "search-empty") return { status: 200, body: { page: 1, results: [], total_results: 0 } }
	}
	return undefined
}

async function routeOverride(mode: RouteMode, route: Route): Promise<void> {
	const url = new URL(route.request().url())
	if (url.hostname === "api.themoviedb.org") {
		const boundary = boundaryFor(mode, url.pathname)
		if (boundary) {
			return route.fulfill({
				status: boundary.status,
				contentType: "application/json",
				body: JSON.stringify(boundary.body),
			})
		}
	}
	return handle(route)
}

// The pipeline runs under tsx/esbuild, which keeps function names by injecting a `__name` helper into the functions
// it transpiles. Functions handed to page.evaluate (the geometry measurements, for one) carry that helper call into
// the page, where it does not exist; defining it there is inert in production code and keeps the shared helpers usable.
const NAME_HELPER = () => {
	;(globalThis as unknown as { __name?: (fn: unknown) => unknown }).__name = (fn: unknown) => fn
}

// ---------------------------------------------------------------------------------------------------------------------
// Session plumbing
// ---------------------------------------------------------------------------------------------------------------------

function makeSession(input: {
	page: Page
	context: BrowserContext
	profileDir: string
	mode: CaptureMode
	extensionId?: string
	viewportName: ViewportName
	viewport: { width: number; height: number }
	log: (line: string) => void
	interactions: string[]
	warnings: string[]
}): ScenarioSession {
	const session: ScenarioSession = {
		page: input.page,
		context: input.context,
		profileDir: input.profileDir,
		mode: input.mode,
		extensionId: input.extensionId,
		interactions: input.interactions,
		warnings: input.warnings,
		close: () => closeScenarioSession(session),
	}
	sessionMeta.set(session, { viewportName: input.viewportName, viewport: input.viewport, log: input.log })
	return session
}

/** Closes the context (and, for component captures, the browser) and removes the temporary profile. Idempotent. */
export async function closeScenarioSession(session: ScenarioSession): Promise<void> {
	if (closedSessions.has(session)) return
	closedSessions.add(session)
	sessionMeta.delete(session)
	const browser = componentBrowsers.get(session)
	componentBrowsers.delete(session)
	await session.context.close().catch(() => {})
	if (browser) await browser.close().catch(() => {})
	if (session.profileDir) await rm(session.profileDir, { recursive: true, force: true }).catch(() => {})
}

function scenarioContextFor(session: ScenarioSession, scenario: ScenarioDefinition): ScenarioContext {
	const meta = sessionMeta.get(session)
	return {
		page: session.page,
		service: scenario.service,
		mode: session.mode,
		viewportName: meta?.viewportName ?? "desktop",
		viewport: meta?.viewport ?? { ...VIEWPORTS.desktop },
		log: (line: string) => {
			session.interactions.push(line)
			meta?.log(line)
		},
	}
}

/** The scenario's own hooks: interactions that reach the state under test, then semantic readiness. */
async function runScenarioHooks(session: ScenarioSession, scenario: ScenarioDefinition): Promise<void> {
	const context = scenarioContextFor(session, scenario)
	if (scenario.setup) {
		session.interactions.push("setup")
		await scenario.setup(context)
	}
	session.interactions.push("assert-ready")
	await scenario.assertReady(context)
}

async function setFixedTime(page: Page, fixedTime: string | undefined, scenarioId: string): Promise<void> {
	if (!fixedTime) return
	const time = new Date(fixedTime)
	if (Number.isNaN(time.getTime())) {
		throw new ReviewError(EXIT_INVALID, `scenario ${scenarioId} has an invalid fixedTime: ${JSON.stringify(fixedTime)}`)
	}
	await page.clock.setFixedTime(time)
}

// ---------------------------------------------------------------------------------------------------------------------
// Opening
// ---------------------------------------------------------------------------------------------------------------------

function viewportFor(name: ViewportName): { width: number; height: number } {
	const viewport = VIEWPORTS[name]
	if (!viewport) throw new ReviewError(EXIT_INVALID, `unknown viewport: ${JSON.stringify(name)}`)
	return viewport
}

/** Extension and site captures: the real built extension in Chromium, with the fixture router answering the web. */
async function openExtensionScenario(options: {
	scenario: ScenarioDefinition
	viewport: ViewportName
	extensionDir: string | null
	headless?: boolean
	log?: (line: string) => void
}): Promise<ScenarioSession> {
	const scenario = options.scenario
	const open = scenario.open
	if (open.kind !== "site" && open.kind !== "extension") {
		throw new ReviewError(EXIT_INVALID, `scenario ${scenario.id} is not a site/extension capture`)
	}
	const viewport = viewportFor(options.viewport)
	const extensionDir = options.extensionDir
	if (!extensionDir) {
		throw new ReviewError(
			EXIT_INVALID,
			`scenario ${scenario.id} captures the extension, but no extension build directory was given`,
		)
	}
	if (!existsSync(path.join(extensionDir, "manifest.json"))) {
		throw new ReviewError(
			EXIT_INFRASTRUCTURE,
			`the extension build at ${relativeToRepo(extensionDir)} has no manifest.json; build the extension first`,
		)
	}
	const routeMode = scenario.route ?? "default"
	const openOptions: OpenOptions = {
		extensionDir,
		viewport,
		settings: scenario.settings,
		signedIn: scenario.signedIn,
		local: scenario.local,
		seeds: scenario.seeds,
		headless: options.headless ?? true,
	}
	if (routeMode !== "default") {
		openOptions.route = async (context) => {
			await context.route(/^https?:\/\//, (route) => routeOverride(routeMode, route))
		}
	}
	let launched: { context: BrowserContext; profileDir: string }
	try {
		launched = await launch(openOptions)
	} catch (error) {
		throw infrastructureError(`could not launch Chromium with the extension for ${scenario.id}`, error)
	}
	const { context, profileDir } = launched
	try {
		await context.addInitScript(NAME_HELPER)
		const extensionId = contextExtensionId(context)
		if (!extensionId) {
			throw new ReviewError(EXIT_INFRASTRUCTURE, `the extension loaded for ${scenario.id} but its id could not be read`)
		}
		const page = await context.newPage()
		const interactions: string[] = []
		const warnings: string[] = []
		const session = makeSession({
			page,
			context,
			profileDir,
			mode: "extension",
			extensionId,
			viewportName: options.viewport,
			viewport,
			log: options.log ?? noop,
			interactions,
			warnings,
		})
		if (open.kind === "site") {
			await setFixedTime(page, open.fixedTime, scenario.id)
			interactions.push(`open site ${open.url}`)
			await page.goto(open.url, { waitUntil: "load", timeout: PAGE_LOAD_TIMEOUT })
		} else {
			await page.goto("about:blank")
			await setFixedTime(page, open.fixedTime, scenario.id)
			const path_ = open.path.replace(/^\/+/, "")
			interactions.push(`open extension page ${path_}`)
			await page.goto(`chrome-extension://${extensionId}/${path_}`, { waitUntil: "load", timeout: PAGE_LOAD_TIMEOUT })
		}
		await loaded(page).catch((error) => warnings.push(`the page did not fully settle: ${safeMessage(error, 200)}`))
		return session
	} catch (error) {
		await context.close().catch(() => {})
		await rm(profileDir, { recursive: true, force: true }).catch(() => {})
		throw infrastructureError(`could not open scenario ${scenario.id}`, error)
	}
}

/** Component captures: the real source bundled by components.ts on a plain page, in a plain Chromium. */
async function openComponentScenario(options: {
	scenario: ScenarioDefinition
	viewport: ViewportName
	headless?: boolean
	log?: (line: string) => void
}): Promise<ScenarioSession> {
	const scenario = options.scenario
	const open = scenario.open
	if (open.kind !== "component")
		throw new ReviewError(EXIT_INVALID, `scenario ${scenario.id} is not a component capture`)
	const viewport = viewportFor(options.viewport)
	let definition: ReturnType<typeof componentDefinition>
	try {
		definition = componentDefinition(open.component)
	} catch (error) {
		throw new ReviewError(EXIT_INVALID, `scenario ${scenario.id} names an unknown component: ${safeMessage(error)}`)
	}
	let browser: Browser
	try {
		browser = await chromium.launch({ headless: options.headless ?? true, timeout: LAUNCH_TIMEOUT })
	} catch (error) {
		throw infrastructureError(`could not launch Chromium for the ${definition.id} component`, error)
	}
	try {
		const context = await browser.newContext({
			viewport,
			deviceScaleFactor: 1,
			locale: "en-US",
			timezoneId: "UTC",
			reducedMotion: "reduce",
		})
		await context.addInitScript(NAME_HELPER)
		const page = await context.newPage()
		const interactions: string[] = []
		const warnings: string[] = []
		const session = makeSession({
			page,
			context,
			profileDir: "",
			mode: "component",
			viewportName: options.viewport,
			viewport,
			log: options.log ?? noop,
			interactions,
			warnings,
		})
		componentBrowsers.set(session, browser)
		await setFixedTime(page, open.fixedTime, scenario.id)
		interactions.push(`open component ${definition.id}`)
		let bundle: string
		try {
			bundle = await definition.bundle()
		} catch (error) {
			throw infrastructureError(`could not bundle the ${definition.id} component`, error)
		}
		await page.setContent(definition.html)
		await page.addScriptTag({ content: bundle })
		await page.waitForSelector("body[data-component-ready]", { timeout: COMPONENT_READY_TIMEOUT })
		await page.locator(definition.readySelector).first().waitFor({ state: "visible", timeout: DEFAULT_TIMEOUT })
		await loaded(page).catch((error) => warnings.push(`the page did not fully settle: ${safeMessage(error, 200)}`))
		return session
	} catch (error) {
		await browser.close().catch(() => {})
		throw infrastructureError(`could not open the ${definition.id} component`, error)
	}
}

/**
 * Opens one scenario capture: extension/site captures run the real built extension through the visual harness,
 * component captures run the real source bundle on a plain page. The scenario's setup and assertReady hooks are called
 * here, after the extension's storage has been seeded by the harness.
 */
export async function openScenario(options: {
	scenario: ScenarioDefinition
	viewport: ViewportName
	extensionDir: string | null
	headless?: boolean
	log?: (line: string) => void
}): Promise<ScenarioSession> {
	const log = options.log ?? noop
	const session =
		options.scenario.open.kind === "component"
			? await openComponentScenario(options)
			: await openExtensionScenario(options)
	try {
		await runScenarioHooks(session, options.scenario)
	} catch (error) {
		// a semantic failure is the capture's failure, not an infrastructure one: keep it for the caller to classify
		await closeScenarioSession(session).catch(() => {})
		throw error
	}
	log(`opened ${options.scenario.id} at ${options.viewport} (${session.mode})`)
	return session
}

// ---------------------------------------------------------------------------------------------------------------------
// Capturing
// ---------------------------------------------------------------------------------------------------------------------

function pngDimensions(png: Buffer): { width: number; height: number } {
	if (png.length < 24 || !png.subarray(0, 8).equals(PNG_SIGNATURE)) {
		throw new ReviewError(EXIT_INFRASTRUCTURE, "the screenshot was not a PNG")
	}
	return { width: png.readUInt32BE(16), height: png.readUInt32BE(20) }
}

interface Box {
	x: number
	y: number
	width: number
	height: number
}

/** Reads the locators' boxes until they stop changing, so the clip is not taken mid-layout. */
async function stableBoxes(locators: Locator[], page: Page): Promise<Box[]> {
	const deadline = Date.now() + DEFAULT_TIMEOUT
	let previous = ""
	for (;;) {
		const boxes: Box[] = []
		for (const locator of locators) {
			const box = await locator.boundingBox()
			if (!box)
				throw new ReviewError(
					EXIT_INVALID,
					`the capture target has no bounding box: ${safeMessage(locator.toString(), 120)}`,
				)
			boxes.push({ x: box.x, y: box.y, width: box.width, height: box.height })
		}
		const current = JSON.stringify(boxes)
		if (current === previous) return boxes
		previous = current
		if (Date.now() > deadline) return boxes
		await page.waitForTimeout(120)
	}
}

/** The viewport-clamped region around the target elements, after scrolling them into view. */
async function elementClip(session: ScenarioSession, selectors: string[], marginsOption?: number): Promise<Box> {
	const margins = marginsOption ?? DEFAULT_MARGINS
	if (!Number.isFinite(margins) || margins < 0) {
		throw new ReviewError(EXIT_INVALID, `invalid capture margins: ${JSON.stringify(marginsOption)}`)
	}
	if (!selectors.length || selectors.some((selector) => !selector.trim())) {
		throw new ReviewError(EXIT_INVALID, "a region capture needs at least one selector")
	}
	const page = session.page
	const locators = selectors.map((selector) => page.locator(selector).first())
	for (const [index, locator] of locators.entries()) {
		try {
			await locator.waitFor({ state: "visible", timeout: DEFAULT_TIMEOUT })
		} catch {
			throw new ReviewError(EXIT_INVALID, `the capture target ${JSON.stringify(selectors[index])} is not visible`)
		}
	}
	await locators[0].scrollIntoViewIfNeeded()
	const boxes = await stableBoxes(locators, page)
	const left = Math.min(...boxes.map((box) => box.x))
	const top = Math.min(...boxes.map((box) => box.y))
	const right = Math.max(...boxes.map((box) => box.x + box.width))
	const bottom = Math.max(...boxes.map((box) => box.y + box.height))
	const viewport = page.viewportSize()
	if (!viewport) throw new ReviewError(EXIT_INFRASTRUCTURE, "the capture page has no viewport size")
	if (left < 0 || top < 0 || right > viewport.width || bottom > viewport.height) {
		session.warnings.push(
			`the capture target extends beyond the ${viewport.width}x${viewport.height} viewport; the region was clipped to it`,
		)
	}
	const x = Math.max(0, Math.floor(left - margins))
	const y = Math.max(0, Math.floor(top - margins))
	const width = Math.min(viewport.width, Math.ceil(right + margins)) - x
	const height = Math.min(viewport.height, Math.ceil(bottom + margins)) - y
	if (width < 1 || height < 1) {
		throw new ReviewError(
			EXIT_INVALID,
			`the capture target ${JSON.stringify(selectors.join(" + "))} is outside the viewport`,
		)
	}
	return { x, y, width, height }
}

/**
 * Captures the scenario's region: the whole viewport, one element with margins, or the union of several elements.
 * Animations are disabled and the caret hidden for both sides of a run; an element capture is scrolled into view and
 * clamped to the viewport, so the PNG never contains an unpainted gutter.
 */
export async function captureScenarioRegion(
	session: ScenarioSession,
	target: CaptureTarget,
): Promise<{ png: Buffer; width: number; height: number }> {
	const page = session.page
	await loaded(page).catch((error) =>
		session.warnings.push(`the page did not fully settle: ${safeMessage(error, 200)}`),
	)
	let clip: Box | undefined
	if (target.kind === "element") {
		clip = await elementClip(session, [target.selector], target.margins)
		session.interactions.push(`capture element ${target.selector}`)
	} else if (target.kind === "element-union") {
		clip = await elementClip(session, target.selectors, target.margins)
		session.interactions.push(`capture element-union ${target.selectors.join(" + ")}`)
	} else {
		session.interactions.push("capture page")
	}
	// A badge fades in over ~160 ms after it is placed; freeze at the drawn state (opacity 1) before measuring frames,
	// otherwise one capture can catch a half-transparent badge and look like a real change.
	await page
		.waitForFunction(
			() => {
				const badges = document.querySelectorAll(".sb-card-rating")
				for (const badge of badges) if (getComputedStyle(badge).opacity !== "1") return false
				return true
			},
			undefined,
			{ timeout: 5_000 },
		)
		.catch(() => {})
	// Force fresh tiles: toggling visibility invalidates the page's raster so a screenshot cannot keep a stale
	// half-composited frame, then let two frames be drawn. Bounded (two frames), not a sleep.
	await page
		.evaluate(
			() =>
				new Promise<void>((resolve) => {
					const root = document.documentElement
					const previous = root.style.visibility
					root.style.visibility = "hidden"
					requestAnimationFrame(() => {
						root.style.visibility = previous
						requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
					})
				}),
		)
		.catch(() => {})
	const options = { animations: "disabled" as const, caret: "hide" as const }
	const take = async () => (clip ? page.screenshot({ ...options, clip }) : page.screenshot(options))
	// Some extension pages do an initial layout/render pass (markdown, route content) just after the load event; a
	// first screenshot can catch a half-composed frame. Capture again until two consecutive frames are byte-identical
	// (a settled frame) instead of sleeping, and warn honestly when the page never settles.
	let png = await take()
	let settled = false
	for (let attempt = 0; attempt < 3; attempt++) {
		const next = await take()
		if (next.equals(png)) {
			png = next
			settled = true
			break
		}
		png = next
	}
	if (!settled) session.warnings.push("the capture never settled: three consecutive screenshots differed")
	const size = pngDimensions(png)
	if (clip && (size.width !== clip.width || size.height !== clip.height)) {
		session.warnings.push(
			`the screenshot is ${size.width}x${size.height}, not the requested ${clip.width}x${clip.height}`,
		)
	}
	return { png, width: size.width, height: size.height }
}

// ---------------------------------------------------------------------------------------------------------------------
// Availability
// ---------------------------------------------------------------------------------------------------------------------

/** Whether headless Chromium can actually start here, with a short classification of the failure when it cannot. */
export async function browserAvailability(): Promise<{ ok: boolean; browser?: string; error?: string }> {
	try {
		const browser = await chromium.launch({ headless: true, timeout: 30_000 })
		try {
			return { ok: true, browser: browser.version() }
		} finally {
			await browser.close().catch(() => {})
		}
	} catch (error) {
		const message = safeMessage(error, 400)
		const environment =
			/crashpad|bootstrap|permission|EACCES|EPERM|operation not permitted|not permitted|Executable doesn't exist|playwright install/i.test(
				message,
			)
		return { ok: false, error: environment ? `environment: ${message}` : `browser launch failed: ${message}` }
	}
}
