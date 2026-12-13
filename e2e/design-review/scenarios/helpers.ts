// Interaction helpers shared by every scenario file. Scenarios describe *what* to put on screen; these helpers own
// *how* to wait for it deterministically (semantic targets, fonts, stable geometry), so every scope waits the same way
// and the two historical builds are driven identically.
import type { Locator, Page } from "@playwright/test"
import { SITES } from "../../visual/sites"
import { loaded, settle } from "../../visual/harness"
import { measure, specProblems } from "../../visual/geometry"
import type { BehaviourResult, CaptureTarget, GeometryResult, ScenarioService, ViewportName } from "../model"
import { VIEWPORTS } from "../model"

export const INSPECTOR_SELECTOR = "[data-sb-inspector]"
export const INSPECTOR_CONTENT = ".sb-inspector"
export const BADGE_SELECTOR = ".sb-card-rating"
export const DEFAULT_TIMEOUT = 15_000

/** The fixture page for a streaming service (the extension's own pages have no site). */
export function siteFor(service: ScenarioService): { url: string; badges: number } {
	const site = SITES.find((entry) => entry.name === service)
	if (!site) throw new Error(`no fixture site for service "${service}"`)
	return site
}

export const viewportFor = (name: ViewportName) => ({ ...VIEWPORTS[name], name })

/** Fonts and images in, then two frames drawn: the page is visually settled before interactions start. */
export async function waitForPageReady(page: Page, timeout = DEFAULT_TIMEOUT): Promise<void> {
	await page.waitForLoadState("load", { timeout })
	await page
		.evaluate(async () => {
			await document.fonts.ready
		})
		.catch(() => {})
	await loaded(page)
}

/** The fixture page's badges are all drawn (the existing visual checks' readiness helper). */
export async function waitForBadges(page: Page, count: number): Promise<void> {
	await settle(page, count)
}

export async function waitForCount(locator: Locator, count: number, timeout = DEFAULT_TIMEOUT): Promise<void> {
	const deadline = Date.now() + timeout
	while (Date.now() < deadline) {
		if ((await locator.count()) === count) return
		await new Promise((resolve) => setTimeout(resolve, 150))
	}
	throw new Error(`expected ${count} ${describe(locator)}, saw ${await locator.count()}`)
}

export function describe(locator: Locator): string {
	return locator
		.toString()
		.replace(/^locator\(/, "")
		.replace(/\)$/, "")
}

/** Polls until the element's box stops changing (two identical reads), then returns it. */
export async function stableBox(
	locator: Locator,
	timeout = DEFAULT_TIMEOUT,
): Promise<{ x: number; y: number; width: number; height: number }> {
	await locator.waitFor({ state: "visible", timeout })
	const deadline = Date.now() + timeout
	let previous = ""
	while (Date.now() < deadline) {
		const box = await locator.boundingBox()
		if (box) {
			const current = JSON.stringify(box)
			if (current === previous) return box
			previous = current
		}
		await new Promise((resolve) => setTimeout(resolve, 120))
	}
	throw new Error(`box of ${describe(locator)} never settled`)
}

export async function waitForVisible(locator: Locator, timeout = DEFAULT_TIMEOUT): Promise<void> {
	await locator.waitFor({ state: "visible", timeout })
}

/**
 * Opens the card inspector the way a viewer does: move the pointer off the badge first (a previous hover leaves no
 * new pointerenter), hover the badge and wait for the real shadow-root panel. Keyboard focus is the fallback, which
 * is also part of what the inspector must support.
 */
export async function openInspector(
	page: Page,
	options: { badge?: Locator; index?: number; mouseAway?: boolean } = {},
): Promise<{ badge: Locator; inspector: Locator }> {
	const badge = options.badge ?? page.locator(BADGE_SELECTOR).nth(options.index ?? 0)
	await badge.waitFor({ state: "visible", timeout: DEFAULT_TIMEOUT })
	await badge.scrollIntoViewIfNeeded()
	const inspector = page.locator(INSPECTOR_SELECTOR)
	if ((await inspector.count()) > 0) {
		// already open: close it first so the capture starts from a known state
		await page.keyboard.press("Escape")
		await page.waitForTimeout(120)
	}
	if (options.mouseAway !== false) await page.mouse.move(2, 2)
	await badge.hover()
	try {
		await inspector.waitFor({ state: "visible", timeout: 8_000 })
	} catch {
		await badge.focus()
		await inspector.waitFor({ state: "visible", timeout: 6_000 })
	}
	await inspector.locator(INSPECTOR_CONTENT).first().waitFor({ state: "visible", timeout: 8_000 })
	return { badge, inspector }
}

/** The inspector's title text (“Past Lives”). */
export async function inspectorTitle(inspector: Locator): Promise<string> {
	const title = inspector.locator(`${INSPECTOR_CONTENT} .title`).first()
	await title.waitFor({ state: "visible", timeout: DEFAULT_TIMEOUT })
	return (await title.textContent())?.trim() ?? ""
}

/** The friends rating row, when the fixture profile has friends for this title. */
export async function friendsLabel(inspector: Locator): Promise<string> {
	const friends = inspector
		.locator(`${INSPECTOR_CONTENT} .friends, ${INSPECTOR_CONTENT} .friend, ${INSPECTOR_CONTENT} .label`)
		.first()
	await friends.waitFor({ state: "visible", timeout: DEFAULT_TIMEOUT })
	return ((await friends.textContent())?.replace(/\s+/g, " ").trim() ?? "").slice(0, 200)
}

/** Expands "Where to watch" and waits for the provider rows (or the error/empty copy) to settle. */
export async function expandAvailability(inspector: Locator): Promise<string> {
	const toggle = inspector.getByRole("button", { name: /Where to watch/ }).first()
	await toggle.click()
	await inspector
		.locator(`${INSPECTOR_CONTENT} .availability, ${INSPECTOR_CONTENT} .where, ${INSPECTOR_CONTENT} .providers`)
		.first()
		.waitFor({ state: "visible", timeout: 8_000 })
	// Wait for the provider rows to be painted, then read them. (The previous implementation queried a selector that
	// does not exist and let a swallowed 30 s default timeout dominate the scenario's runtime.)
	const providers = inspector.locator(`${INSPECTOR_CONTENT} .providers`)
	try {
		await providers.first().waitFor({ state: "attached", timeout: 10_000 })
	} catch {
		return ""
	}
	if ((await providers.count()) === 0) return ""
	return ((await providers.first().textContent()) ?? "").replace(/\s+/g, " ").trim()
}

/** Opens the "Not this title?" correction flow and waits for its search view. */
export async function openCorrection(inspector: Locator): Promise<Locator> {
	const fix = inspector.getByRole("button", { name: /Not this title\?/ }).first()
	await fix.click()
	const search = inspector.getByRole("searchbox")
	await search.waitFor({ state: "visible", timeout: 8_000 })
	return search
}

/** Waits for correction search results, then selects the result whose text matches. */
export async function selectCorrectionResult(inspector: Locator, name: RegExp | string): Promise<Locator> {
	const result = inspector.locator(`${INSPECTOR_CONTENT} .result`).filter({ hasText: name }).first()
	await result.waitFor({ state: "visible", timeout: 12_000 })
	await result.click()
	return result
}

export async function closeInspector(page: Page): Promise<void> {
	await page.keyboard.press("Escape")
	await page.waitForTimeout(120)
}

/** Badge placement against the existing placement spec (geometry.ts), exactly as the visual suite measures it. */
export async function badgeGeometry(page: Page): Promise<GeometryResult> {
	const problems = specProblems(await measure(page))
	return { ok: problems.length === 0, checks: 5, problems }
}

export function geometryResult(problems: string[], checks = 1): GeometryResult {
	return { ok: problems.length === 0, checks, problems }
}

export function behaviourResult(checks: string[], problems: string[], notes: string[] = []): BehaviourResult {
	return { ok: problems.length === 0, checks, problems, notes }
}

/** Awaits a page function until it returns truthy, or throws a message naming what was expected. */
export async function waitUntil(
	page: Page,
	condition: () => boolean | Promise<boolean>,
	what: string,
	timeout = 8_000,
): Promise<void> {
	const deadline = Date.now() + timeout
	while (Date.now() < deadline) {
		if (await page.evaluate(condition)) return
		await page.waitForTimeout(120)
	}
	throw new Error(`timed out waiting for ${what}`)
}

/** Reads one element's text, normalised, for behaviour checks that must not fail on whitespace. */
export async function textOf(locator: Locator): Promise<string> {
	return ((await locator.textContent()) ?? "").replace(/\s+/g, " ").trim()
}

export const capturePage: CaptureTarget = { kind: "page" }
export const elementRegion = (selector: string, margins = 0): CaptureTarget => ({ kind: "element", selector, margins })

// --- inspector-specific readers ---------------------------------------------------------------------------------------

/**
 * A badge by the title the extension fetched for it. The `alt` attribute carries both the card's title and the
 * fetched title in every inspector build (old and redesigned); `aria-label` does not name the title in older builds.
 */
export function badgeByTitle(page: Page, title: string): Locator {
	return page.locator(`${BADGE_SELECTOR}[alt*="Fetched title: ${title},"]`).first()
}

/** The score area's visible text: the rating labels a before/after review is looking at. */
export async function scoreText(inspector: Locator): Promise<string> {
	return textOf(inspector.locator(`${INSPECTOR_CONTENT} .score`).first())
}

/** The "where to watch" region's visible text, shown or not. */
export async function availabilityText(inspector: Locator): Promise<string> {
	const providers = inspector.locator(`${INSPECTOR_CONTENT} .providers`)
	if ((await providers.count()) === 0) return ""
	return textOf(providers.first())
}

/** Whether the inspected inspector offers the retry affordance (the redesigned inspector does; the old one does not). */
export async function retryAffordance(inspector: Locator): Promise<boolean> {
	const retry = inspector.getByRole("button", { name: /Try again|Retry/i })
	return (await retry.count()) > 0
}

/** The correction workflow's visible result rows. */
export function correctionResults(inspector: Locator): Locator {
	return inspector.locator(`${INSPECTOR_CONTENT} .results .result`)
}

/** The correction workflow's status/error line. */
export async function correctionStatus(inspector: Locator): Promise<string> {
	const state = inspector.locator(`${INSPECTOR_CONTENT} .results .providers-state`)
	if ((await state.count()) === 0) return ""
	return textOf(state.first())
}

/** The inspector's own on-screen box (the fixed-position host that contains the shadow panel). */
export async function inspectorBox(
	inspector: Locator,
): Promise<{ x: number; y: number; width: number; height: number }> {
	return stableBox(inspector)
}

/** The card that holds this badge, for checks that involve its artwork or title. */
export function cardOf(badge: Locator): Locator {
	return badge.locator("xpath=ancestor::a[1] | xpath=ancestor::*[contains(@class,'card')][1]")
}

/** Waits for the correction view's search field to take focus (it is focused a frame after the view renders). */
export async function waitForCorrectionFocus(inspector: Locator, timeout = 3_000): Promise<boolean> {
	const deadline = Date.now() + timeout
	while (Date.now() < deadline) {
		const focused = await inspector
			.getByRole("searchbox")
			.first()
			// the inspector lives in a shadow root: the input is its root's activeElement, not the document's
			.evaluate((el) => {
				const root = el.getRootNode() as Document | ShadowRoot
				return root.activeElement === el
			})
			.catch(() => false)
		if (focused) return true
		await inspector.page().waitForTimeout(80)
	}
	return false
}

/**
 * Waits until the extension has loaded the seeded Letterboxd profile: a signed-in Past Lives badge then carries the
 * viewer's rating in its tooltip. The profile is read from storage asynchronously, and opening the inspector before
 * it arrives produces a later-arriving personal row (and a visibly different capture); waiting for this first keeps
 * every signed-in inspector capture identical.
 */
export async function waitForProfileLoaded(page: Page, timeout = DEFAULT_TIMEOUT): Promise<boolean> {
	const marker = page
		.locator(
			`${BADGE_SELECTOR}[title*="You rated it"], ${BADGE_SELECTOR}[alt*="You rated it"], ` +
				`${BADGE_SELECTOR}[title*="watchlist"], ${BADGE_SELECTOR}[alt*="watchlist"], ` +
				`${BADGE_SELECTOR}[title*="logged it"], ${BADGE_SELECTOR}[alt*="logged it"]`,
		)
		.first()
	try {
		await marker.waitFor({ state: "attached", timeout })
		return true
	} catch {
		return false
	}
}

/**
 * Deterministically waits until the seeded Letterboxd profile has been read by the page: the badge tooltip for a
 * title in the fixture profile then carries the viewer's own state. If the first load raced the storage read, one
 * fresh load recovers it, so a signed-in capture can never silently be a profile-less one.
 */
export async function ensureSeededProfile(page: Page, reload: () => Promise<void>): Promise<void> {
	if (await waitForProfileLoaded(page, 8_000)) return
	await reload()
	if (!(await waitForProfileLoaded(page, 25_000))) {
		throw new Error("the seeded Letterboxd profile never loaded; refusing to capture a profile-less page")
	}
}
