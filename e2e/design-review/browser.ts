// The browser driver for one scenario capture. It does not fork the visual harness: the real extension is launched and
// every request answered by e2e/visual/harness (only the boundary named by a scenario's route mode is overridden), the
// page is opened according to the scenario's open kind, and the scenario's own setup/assertReady hooks put it in the
// state under test. Component captures use the same driver on a plain page: they are always labelled "component" and
// never claim to be an extension capture.
import { chromium, type Browser, type BrowserContext, type Page, type Route } from "@playwright/test"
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
/** Component captures share one plain browser per process; each capture gets a fresh context. Concurrent captures
 * share the launch itself, so only one browser is ever started. */
let componentBrowser: Promise<Browser> | undefined
const closedSessions = new WeakSet<ScenarioSession>()

// ---------------------------------------------------------------------------------------------------------------------
// Browser lifecycle reuse
// ---------------------------------------------------------------------------------------------------------------------
//
// Launching Chromium with the extension and seeding it costs ~2-2.7 s per capture, which dominates a run. Captures
// whose launch inputs are identical (same build, same seeded settings/profile, same route mode, same viewport) can
// reuse a pooled persistent context: one context is launched once, then each capture gets a fresh page in it. The
// extension's storage is already seeded for that key at launch and the scenarios that share a key read the same
// seeded data, so rendering stays deterministic (verified by the same-source comparison in `visual:verify`).
// Pooling is bounded (at most 4 idle contexts, cross-key LRU) and contexts are closed by drainBrowserPools().

interface PooledExtension {
	key: string
	context: BrowserContext
	profileDir: string
	extensionId: string
}

const IDLE_CONTEXT_LIMIT = 4
let idleContexts: PooledExtension[] = []
/** Sessions running in a pooled context: closing such a session only closes its page and returns the context. */
const pooledLeases = new WeakMap<ScenarioSession, PooledExtension>()

function extensionPoolKey(options: {
	extensionDir: string
	scenario: ScenarioDefinition
	viewport: ViewportName
}): string {
	const scenario = options.scenario
	return JSON.stringify({
		extensionDir: options.extensionDir,
		viewport: options.viewport,
		settings: scenario.settings ?? null,
		signedIn: scenario.signedIn ?? null,
		local: scenario.local ?? null,
		seeds: scenario.seeds ?? null,
		route: scenario.route ?? "default",
	})
}

async function acquireExtensionContext(
	options: { extensionDir: string; scenario: ScenarioDefinition; viewport: ViewportName; headless?: boolean },
	openOptions: OpenOptions,
	routeMode: RouteMode,
): Promise<PooledExtension> {
	const key = extensionPoolKey({
		extensionDir: options.extensionDir,
		scenario: options.scenario,
		viewport: options.viewport,
	})
	const idleIndex = idleContexts.findIndex((entry) => entry.key === key)
	if (idleIndex !== -1) {
		const [entry] = idleContexts.splice(idleIndex, 1)
		return entry
	}
	const launched = await launch({
		...openOptions,
		...(routeMode !== "default"
			? { route: async (context: BrowserContext) => routeOverrideContext(context, routeMode) }
			: {}),
	})
	await launched.context.addInitScript(NAME_HELPER)
	const extensionId = contextExtensionId(launched.context)
	if (!extensionId) {
		await launched.context.close().catch(() => {})
		await rm(launched.profileDir, { recursive: true, force: true }).catch(() => {})
		throw new ReviewError(EXIT_INFRASTRUCTURE, "the extension loaded but its id could not be read")
	}
	return { key, context: launched.context, profileDir: launched.profileDir, extensionId }
}

async function closePooled(entry: PooledExtension): Promise<void> {
	await entry.context.close().catch(() => {})
	await rm(entry.profileDir, { recursive: true, force: true }).catch(() => {})
}

function releaseExtensionContext(entry: PooledExtension): void {
	if (idleContexts.length >= IDLE_CONTEXT_LIMIT) {
		const [oldest] = idleContexts.splice(0, 1)
		if (oldest) void closePooled(oldest)
	}
	idleContexts.push(entry)
}

/** Closes every pooled browser/profile and the shared component browser. Called after a capture side finishes. */
export async function drainBrowserPools(): Promise<void> {
	const entries = idleContexts
	idleContexts = []
	await Promise.all(entries.map((entry) => closePooled(entry)))
	const launched = componentBrowser
	componentBrowser = undefined
	if (launched) await launched.then((browser) => browser.close()).catch(() => {})
}

/** Installs the boundary-override router on a context (same routing the non-pooled path used). */
async function routeOverrideContext(context: BrowserContext, mode: RouteMode): Promise<void> {
	await context.route(/^https?:\/\//, (route) => routeOverride(mode, route))
}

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
	const pooled = pooledLeases.get(session)
	pooledLeases.delete(session)
	if (pooled) {
		// The context stays alive for the next capture with the same key; only this capture's page is closed.
		await session.page.close().catch(() => {})
		releaseExtensionContext(pooled)
		return
	}
	await session.context.close().catch(() => {})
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
	const started = Date.now()
	if (scenario.setup) {
		session.interactions.push("setup")
		await scenario.setup(context)
	}
	session.interactions.push("assert-ready")
	await scenario.assertReady(context)
	session.interactions.push(`hooks: ${Date.now() - started} ms`)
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
	const contextStarted = Date.now()
	let pooled: PooledExtension
	try {
		pooled = await acquireExtensionContext(
			{ extensionDir, scenario, viewport: options.viewport, headless: options.headless },
			openOptions,
			routeMode,
		)
	} catch (error) {
		throw infrastructureError(`could not launch or reuse Chromium with the extension for ${scenario.id}`, error)
	}
	const { context, profileDir, extensionId } = pooled
	try {
		const page = await context.newPage()
		const interactions: string[] = [`context-ready: ${Date.now() - contextStarted} ms`]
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
		pooledLeases.set(session, pooled)
		const gotoStarted = Date.now()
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
		interactions.push(`page-ready: ${Date.now() - gotoStarted} ms`)
		return session
	} catch (error) {
		await releasePooledSessionPage(undefined, pooled)
		throw infrastructureError(`could not open scenario ${scenario.id}`, error)
	}
}

/** Closes a failed session's page (if one exists) and returns its pooled context to the idle pool. */
async function releasePooledSessionPage(page: Page | undefined, pooled: PooledExtension): Promise<void> {
	await page?.close().catch(() => {})
	releaseExtensionContext(pooled)
}

/** Component captures: the real source bundled by components.ts on a plain page, in a plain Chromium. */
async function openComponentScenario(options: {
	scenario: ScenarioDefinition
	viewport: ViewportName
	sourceRoot: () => Promise<string>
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
	const launch = (componentBrowser ??= chromium.launch({ headless: options.headless ?? true, timeout: LAUNCH_TIMEOUT }))
	let browser: Browser
	try {
		browser = await launch
	} catch (error) {
		if (componentBrowser === launch) componentBrowser = undefined
		throw infrastructureError(`could not launch Chromium for the ${definition.id} component`, error)
	}
	let context: BrowserContext | undefined
	try {
		context = await browser.newContext({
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
		const gotoStarted = Date.now()
		await setFixedTime(page, open.fixedTime, scenario.id)
		interactions.push(`open component ${definition.id}`)
		let bundle: string
		try {
			bundle = await definition.bundle(await options.sourceRoot())
		} catch (error) {
			throw infrastructureError(`could not bundle the ${definition.id} component`, error)
		}
		await page.setContent(definition.html)
		await page.addScriptTag({ content: bundle })
		await page.waitForSelector("body[data-component-ready]", { timeout: COMPONENT_READY_TIMEOUT })
		await page.locator(definition.readySelector).first().waitFor({ state: "visible", timeout: DEFAULT_TIMEOUT })
		await loaded(page).catch((error) => warnings.push(`the page did not fully settle: ${safeMessage(error, 200)}`))
		interactions.push(`page-ready: ${Date.now() - gotoStarted} ms`)
		return session
	} catch (error) {
		await context?.close().catch(() => {})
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
	/** The side's source tree, resolved only when a component capture needs to bundle it. */
	sourceRoot: () => Promise<string>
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

interface DocumentBox {
	x: number
	y: number
	width: number
	height: number
}

interface DocumentClip {
	clip: Box
	/** True when the target is larger than the page document itself, so even a beyond-viewport capture must clip. */
	clippedToDocument: boolean
}

/** Reads the target elements' document-coordinate boxes until they stop changing, so the clip is not mid-layout. */
async function stableDocumentBoxes(
	page: Page,
	selectors: string[],
): Promise<{ boxes: DocumentBox[]; scrollWidth: number; scrollHeight: number }> {
	const locators = selectors.map((selector) => page.locator(selector).first())
	for (const [index, locator] of locators.entries()) {
		try {
			await locator.waitFor({ state: "visible", timeout: DEFAULT_TIMEOUT })
		} catch {
			throw new ReviewError(EXIT_INVALID, `the capture target ${JSON.stringify(selectors[index])} is not visible`)
		}
	}
	const measure = async () => {
		const boxes: DocumentBox[] = []
		for (const locator of locators) {
			// locator.evaluate runs inside the element's own tree, so open shadow roots (the player overlay) resolve too
			const box = await locator.evaluate((element) => {
				const rect = element.getBoundingClientRect()
				return { x: rect.x + window.scrollX, y: rect.y + window.scrollY, width: rect.width, height: rect.height }
			})
			boxes.push(box)
		}
		const pageSize = await page.evaluate(() => ({
			scrollWidth: Math.max(document.documentElement.scrollWidth, document.body?.scrollWidth ?? 0),
			scrollHeight: Math.max(document.documentElement.scrollHeight, document.body?.scrollHeight ?? 0),
		}))
		return { boxes, ...pageSize }
	}
	const deadline = Date.now() + DEFAULT_TIMEOUT
	let previous = ""
	for (;;) {
		const measured = await measure()
		const current = JSON.stringify(measured)
		if (current === previous) return measured
		previous = current
		if (Date.now() > deadline) return measured
		await page.waitForTimeout(60)
	}
}

/**
 * The document-coordinate region around the target elements, with margins. It is clamped only to the page document
 * (nothing can be rendered outside it); it is deliberately *not* clamped to the viewport, because the capture below
 * renders beyond the viewport. A target that genuinely exceeds the page is still reported, never silently cropped.
 */
async function documentClip(
	session: ScenarioSession,
	selectors: string[],
	marginsOption?: number,
): Promise<DocumentClip> {
	const margins = marginsOption ?? DEFAULT_MARGINS
	if (!Number.isFinite(margins) || margins < 0) {
		throw new ReviewError(EXIT_INVALID, `invalid capture margins: ${JSON.stringify(marginsOption)}`)
	}
	if (!selectors.length || selectors.some((selector) => !selector.trim())) {
		throw new ReviewError(EXIT_INVALID, "a region capture needs at least one selector")
	}
	const page = session.page
	for (const selector of selectors) {
		try {
			await page.locator(selector).first().waitFor({ state: "visible", timeout: DEFAULT_TIMEOUT })
		} catch {
			throw new ReviewError(EXIT_INVALID, `the capture target ${JSON.stringify(selector)} is not visible`)
		}
	}
	const { boxes, scrollWidth, scrollHeight } = await stableDocumentBoxes(page, selectors)
	const left = Math.min(...boxes.map((box) => box.x))
	const top = Math.min(...boxes.map((box) => box.y))
	const right = Math.max(...boxes.map((box) => box.x + box.width))
	const bottom = Math.max(...boxes.map((box) => box.y + box.height))
	const desired = {
		x: Math.floor(left - margins),
		y: Math.floor(top - margins),
		width: Math.ceil(right + margins) - Math.floor(left - margins),
		height: Math.ceil(bottom + margins) - Math.floor(top - margins),
	}
	const x = Math.max(0, desired.x)
	const y = Math.max(0, desired.y)
	const clip = {
		x,
		y,
		width: Math.min(scrollWidth, x + desired.width) - x,
		height: Math.min(scrollHeight, y + desired.height) - y,
	}
	if (clip.width < 1 || clip.height < 1) {
		throw new ReviewError(
			EXIT_INVALID,
			`the capture target ${JSON.stringify(selectors.join(" + "))} has no drawable size`,
		)
	}
	// Margins beyond the page edge are simply cut (there is no content there). A horizontal carousel row may be wider
	// than the page on purpose (it scrolls), so clipping it at the page width is the intended capture; only content
	// above/below the page document is a real capture limitation worth reporting.
	const contentOutsideDocument = top < -0.5 || bottom > scrollHeight + 0.5
	return { clip, clippedToDocument: contentOutsideDocument }
}

/** Freezes CSS animations/transitions and hides the caret (the CDP capture path has no Playwright options for these). */
async function installFreezeStyle(page: Page): Promise<void> {
	await page
		.evaluate(
			([css, id]) => {
				document.getElementById(id)?.remove()
				const style = document.createElement("style")
				style.id = id
				style.textContent = css
				document.head.append(style)
			},
			[FREEZE_CSS, FREEZE_STYLE_ID] as const,
		)
		.catch(() => {})
}

async function removeFreezeStyle(page: Page): Promise<void> {
	await page.evaluate((id) => document.getElementById(id)?.remove(), FREEZE_STYLE_ID).catch(() => {})
}

/** A bounded repaint flush (no sleep): invalidate the raster, then let two frames be drawn. */
async function forceRepaint(page: Page): Promise<void> {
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
}

/**
 * Waits until every image intersecting the capture region is decoded. A beyond-viewport capture forces Chromium to
 * paint offscreen content for the first time; without this the first frames differ as the artwork fades in, and the
 * page looks like it never settled.
 */
async function decodeImagesInClip(page: Page, clip: Box): Promise<void> {
	await page
		.evaluate(async (box) => {
			const images = Array.from(document.images).filter((image) => {
				const rect = image.getBoundingClientRect()
				const left = rect.x + window.scrollX
				const top = rect.y + window.scrollY
				return (
					left < box.x + box.width && left + rect.width > box.x && top < box.y + box.height && top + rect.height > box.y
				)
			})
			await Promise.all(
				images.map((image) => (typeof image.decode === "function" ? image.decode().catch(() => undefined) : undefined)),
			)
		}, clip)
		.catch(() => {})
}

/**
 * Scrolls a document-coordinate region into the window and returns the viewport-relative clip Playwright can capture
 * with a normal screenshot. Capturing through the viewport avoids `captureBeyondViewport`, which temporarily changes
 * the layout viewport (innerHeight) and makes the first frames differ; regions taller/wider than the window fall back
 * to the beyond-viewport path.
 */
async function fitRegionInViewport(page: Page, region: Box): Promise<Box | undefined> {
	const viewport = page.viewportSize()
	if (!viewport || region.height > viewport.height || region.width > viewport.width) return undefined
	const targetScroll = await page.evaluate(
		([regionTop, regionHeight, viewportHeight]) => {
			const max = Math.max(0, document.documentElement.scrollHeight - viewportHeight)
			const wanted = regionTop - Math.floor((viewportHeight - regionHeight) / 2)
			return Math.max(0, Math.min(max, Math.round(wanted)))
		},
		[region.y, region.height, viewport.height] as const,
	)
	await page.evaluate((top) => window.scrollTo(0, top), targetScroll).catch(() => {})
	await page
		.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
		.catch(() => {})
	const scrollY = await page.evaluate(() => window.scrollY)
	const y = region.y - scrollY
	if (y < -0.5 || y + region.height > viewport.height + 0.5) return undefined
	return {
		x: Math.max(0, region.x),
		y: Math.max(0, y),
		width: Math.min(viewport.width, region.width),
		height: region.height,
	}
}

const FREEZE_STYLE_ID = "sb-design-review-freeze-style"
const FREEZE_CSS =
	"*,*::before,*::after{animation-duration:0s!important;animation-delay:0s!important;animation-iteration-count:1!important;" +
	"transition-duration:0s!important;transition-delay:0s!important;caret-color:transparent!important}"

/**
 * Captures the scenario's region: the whole viewport, one element with margins, or the union of several elements.
 * Element regions are captured with CDP at document coordinates with `captureBeyondViewport`, so a region taller than
 * the window (the Netflix episode list) is captured completely instead of cropped to the fold. Animations/transitions
 * are frozen and the caret hidden identically for both sides; the capture is retried until two frames are identical.
 */
export async function captureScenarioRegion(
	session: ScenarioSession,
	target: CaptureTarget,
): Promise<{ png: Buffer; width: number; height: number }> {
	const page = session.page
	await loaded(page).catch((error) =>
		session.warnings.push(`the page did not fully settle: ${safeMessage(error, 200)}`),
	)
	let clip: DocumentClip | undefined
	if (target.kind === "element") {
		clip = await documentClip(session, [target.selector], target.margins)
		session.interactions.push(`capture element ${target.selector}`)
	} else if (target.kind === "element-union") {
		clip = await documentClip(session, target.selectors, target.margins)
		session.interactions.push(`capture element-union ${target.selectors.join(" + ")}`)
	} else {
		session.interactions.push("capture page")
	}
	if (clip) {
		await installFreezeStyle(page)
		await decodeImagesInClip(page, clip.clip)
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
	// Force fresh tiles so a screenshot cannot keep a stale half-composited frame (bounded, two frames, no sleep).
	await forceRepaint(page)

	if (!clip) {
		// Whole-viewport captures keep the browser's own viewport screenshot (animations disabled, caret hidden).
		const options = { animations: "disabled" as const, caret: "hide" as const }
		let png = await page.screenshot(options)
		let settled = false
		for (let attempt = 0; attempt < 3; attempt++) {
			const next = await page.screenshot(options)
			if (next.equals(png)) {
				png = next
				settled = true
				break
			}
			png = next
		}
		if (!settled) session.warnings.push("the capture never settled: three consecutive screenshots differed")
		const size = pngDimensions(png)
		return { png, width: size.width, height: size.height }
	}

	// Prefer a normal viewport capture: scroll the region into the window so no beyond-viewport reflow is involved.
	const viewportClip = await fitRegionInViewport(page, clip.clip)
	if (viewportClip) {
		const options = { animations: "disabled" as const, caret: "hide" as const }
		let png = await page.screenshot({ ...options, clip: viewportClip })
		let settled = false
		for (let attempt = 0; attempt < 4; attempt++) {
			const next = await page.screenshot({ ...options, clip: viewportClip })
			if (next.equals(png)) {
				png = next
				settled = true
				break
			}
			await forceRepaint(page)
			png = next
		}
		await removeFreezeStyle(page)
		if (!settled) session.warnings.push("the capture never settled: consecutive screenshots differed")
		if (clip.clippedToDocument) {
			session.warnings.push(
				`the capture target extends beyond the page document (${clip.clip.width}x${clip.clip.height} captured); the region was clipped to the document`,
			)
		}
		const size = pngDimensions(png)
		if (Math.abs(size.width - viewportClip.width) > 1 || Math.abs(size.height - viewportClip.height) > 1) {
			session.warnings.push(
				`the screenshot is ${size.width}x${size.height}, not the requested ${viewportClip.width}x${viewportClip.height}`,
			)
		}
		return { png, width: size.width, height: size.height }
	}

	// Larger than the window: capture beyond the viewport. Warm the layout viewport with one discarded capture (it
	// changes innerHeight once), then require stable frames.
	const cdp = await page.context().newCDPSession(page)
	const take = async (): Promise<Buffer> => {
		const result = (await cdp.send("Page.captureScreenshot", {
			format: "png",
			clip: { x: clip!.clip.x, y: clip!.clip.y, width: clip!.clip.width, height: clip!.clip.height, scale: 1 },
			captureBeyondViewport: true,
		})) as { data: string }
		return Buffer.from(result.data, "base64")
	}
	let png: Buffer
	let settled = false
	try {
		await take()
		await page
			.evaluate(
				() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))),
			)
			.catch(() => {})
		png = await take()
		for (let attempt = 0; attempt < 4; attempt++) {
			const next = await take()
			if (next.equals(png)) {
				png = next
				settled = true
				break
			}
			await page
				.evaluate(
					() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))),
				)
				.catch(() => {})
			png = next
		}
	} finally {
		await cdp.detach().catch(() => {})
		await removeFreezeStyle(page)
	}
	if (!settled) session.warnings.push("the capture never settled: consecutive screenshots differed")
	if (clip.clippedToDocument) {
		session.warnings.push(
			`the capture target extends beyond the page document (${clip.clip.width}x${clip.clip.height} captured); the region was clipped to the document`,
		)
	}
	const size = pngDimensions(png)
	if (Math.abs(size.width - clip.clip.width) > 1 || Math.abs(size.height - clip.clip.height) > 1) {
		session.warnings.push(
			`the screenshot is ${size.width}x${size.height}, not the requested ${clip.clip.width}x${clip.clip.height}`,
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
