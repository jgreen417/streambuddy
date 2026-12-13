// Scenarios for the extension's toolbar popup. These are real extension pages, not component builds: each one opens
// `src/ui/action-popup/index.html` in the built extension with the popup's own local storage seeded (viewing history and
// the synced Letterboxd profile) and the clock fixed, because the Stats tab counts back from today.
import type { Page } from "@playwright/test"
import { PROFILE } from "../../visual/ratings"
import type { BehaviourResult, ScenarioDefinition, ScenarioOpenExtension } from "../model"
import { behaviourResult, elementRegion } from "./helpers"

/** The popup reads "today" for its stats, so every popup capture runs at this fixed instant. */
const FIXED_TIME = "2026-10-14T20:00:00Z"
const POPUP_PATH = "src/ui/action-popup/index.html"
const POPUP_ROOT = ".sb"

// The same storage shape e2e/visual/pages.visual.ts seeds for the popup. ratePopupShown is set so the once-after-a-
// few-days "rate streamBuddy" ask is deterministically dismissed rather than appearing in captures.
const NOW = new Date(FIXED_TIME)
const day = (ago: number) => new Date(NOW.getTime() - ago * 86_400_000).toISOString().split("T")[0]
function seen(title: string, source: string, rating: number, platform: string, media_type: string) {
	const url =
		source === "letterboxd"
			? `https://letterboxd.com/film/${title.toLowerCase().replaceAll(" ", "-")}/`
			: "https://www.imdb.com/title/tt0000001/"
	return { title, source, rating, url, platform, media_type, seen: day(1) }
}
const WATCHED: [number, Record<string, number>][] = [
	[0, { netflix: 5400 }],
	[1, { netflix: 2700, amazon: 3000 }],
	[2, { hbo: 4200 }],
	[4, { netflix: 1800 }],
	[5, { amazon: 6600, hbo: 1500 }],
	[6, { netflix: 3300 }],
	[9, { netflix: 7200 }],
]
const LOCAL = {
	letterboxdProfile: { ...PROFILE, fetchedAt: NOW.getTime() },
	watchLog: Object.fromEntries(WATCHED.map(([ago, services]) => [day(ago), services])),
	savedLog: { [day(1)]: { intro: 340, recap: 95 }, [day(3)]: { ad: 180 } },
	seenTop: {
		Oppenheimer: seen("Oppenheimer", "letterboxd", 4.2, "hbo", "movie"),
		"The Holdovers": seen("The Holdovers", "letterboxd", 4.07, "amazon", "movie"),
		Succession: seen("Succession", "imdb", 8.8, "hbo", "tv"),
		"Stranger Things": seen("Stranger Things", "imdb", 8.7, "netflix", "tv"),
	},
	watchlistSeen: { "The Holdovers": seen("The Holdovers", "letterboxd", 4.07, "amazon", "movie") },
	ratePopupShown: true,
}

/** The popup's own readiness: header first, then whatever tab the scenario is about. */
async function waitForPopup(page: Page, tab: "settings" | "stats"): Promise<void> {
	await page.locator(".sb-header").first().waitFor({ state: "visible" })
	await page
		.locator(tab === "settings" ? "#sb-settings-panel" : "#sb-stats-panel")
		.first()
		.waitFor({ state: "visible" })
	if (tab === "stats") await page.locator(".sb-bars").first().waitFor({ state: "visible" })
}

/** Clicks a tab only after the popup has mounted; the click is the state under test. */
async function openPopupTab(page: Page, name: "Settings" | "Stats"): Promise<void> {
	await page.locator(".sb-header").first().waitFor({ state: "visible" })
	const tab = page.getByRole("tab", { name })
	await tab.waitFor({ state: "visible" })
	await tab.click()
}

async function isVisible(page: Page, selector: string): Promise<boolean> {
	return page
		.locator(selector)
		.first()
		.isVisible()
		.catch(() => false)
}

async function textOf(page: Page, selector: string): Promise<string> {
	const locator = page.locator(selector).first()
	if ((await locator.count()) === 0) return ""
	return ((await locator.textContent()) ?? "").replaceAll(/\s+/g, " ").trim()
}

function result(checks: string[], problems: string[]): BehaviourResult {
	return behaviourResult(checks, problems)
}

function open(): ScenarioOpenExtension {
	return { kind: "extension", path: POPUP_PATH, fixedTime: FIXED_TIME }
}

function popupTarget(margins = 8) {
	return elementRegion(POPUP_ROOT, margins)
}

const DEPENDENCIES = [
	"src/ui/action-popup/",
	"src/components/popup/",
	"src/stores/",
	"src/utils/stats.ts",
	"src/utils/rate-ask.ts",
	"src/assets/base.css",
	"src/design/tokens.css",
]

const settingsTabChecks = async (page: Page, problems: string[]): Promise<string[]> => {
	const checks: string[] = ["popup header is visible"]
	if (!(await isVisible(page, "#sb-settings-panel"))) problems.push("the Settings tab panel is not visible")
	if (!(await isVisible(page, POPUP_ROOT))) problems.push(`the popup root ${POPUP_ROOT} is not visible`)
	if ((await page.getByRole("tab").count()) !== 2) problems.push("the popup does not show exactly two tabs")
	const selected = await page.getByRole("tab", { name: "Settings" }).getAttribute("aria-selected")
	checks.push("Settings tab is selected")
	if (selected !== "true") problems.push(`the Settings tab is not selected (aria-selected=${String(selected)})`)
	return checks
}

const statsTabChecks = async (page: Page, problems: string[]): Promise<string[]> => {
	const checks = ["popup header is visible", "stats panel is visible"]
	if (!(await isVisible(page, "#sb-stats-panel"))) problems.push("the Stats tab panel is not visible")
	if ((await page.locator(".sb-bars").count()) === 0) problems.push("the stats bar chart is not rendered")
	const bars = await page.locator(".sb-bars span").count()
	checks.push(`${bars} day bars rendered`)
	if (bars !== 7) problems.push(`the stats chart has ${bars} day bars, expected 7`)
	const big = await textOf(page, ".sb-big")
	checks.push(`headline duration "${big}"`)
	if (!/^(\d+h )?\d+m$/.test(big)) problems.push(`the stats headline is not a duration: "${big}"`)
	const facts = await textOf(page, ".sb-facts")
	if (!facts.includes("saved by skipping")) problems.push('the stats facts row does not say "saved by skipping"')
	return checks
}

export const POPUP_SCENARIOS: ScenarioDefinition[] = [
	{
		id: "popup.default",
		version: 1,
		scope: "popup",
		service: "chrome",
		description: "The toolbar popup on a non-streaming tab: header, Settings controls and the two tabs.",
		tags: ["popup", "chrome", "extension", "default"],
		viewports: ["popup"],
		dependencies: DEPENDENCIES,
		local: LOCAL,
		signedIn: true,
		open: open(),
		async assertReady({ page }) {
			await waitForPopup(page, "settings")
		},
		async captureTarget() {
			return popupTarget()
		},
		async verify({ page }) {
			const problems: string[] = []
			const checks = await settingsTabChecks(page, problems)
			const context = await textOf(page, ".sb-context")
			checks.push(`context line "${context}"`)
			if (!context) problems.push("the header's context line is empty")
			return result(checks, problems)
		},
	},
	{
		id: "popup.unsupported-site",
		version: 1,
		scope: "popup",
		service: "chrome",
		description: "Popup on a service streamBuddy does not cover: the Mubi 'not supported yet' message.",
		tags: ["popup", "chrome", "extension", "unsupported"],
		viewports: ["popup"],
		dependencies: [...DEPENDENCIES, "src/constants/links.ts"],
		local: LOCAL,
		signedIn: true,
		open: open(),
		async setup({ page }) {
			// the popup asks the browser which tab it was opened on; here that tab is Mubi (as pages.visual.ts does)
			await page.addInitScript(() => {
				const api = (globalThis as unknown as { chrome?: typeof chrome }).chrome
				if (!api) return
				const tab = { url: "https://mubi.com/en/showing" } as chrome.tabs.Tab
				api.tabs.query = (() => Promise.resolve([tab])) as typeof chrome.tabs.query
			})
			// the popup has already read the tab by the time setup runs, so reload once with the override installed
			if (page.url().includes("src/ui/action-popup/index.html")) await page.reload({ waitUntil: "load" })
		},
		async assertReady({ page }) {
			await page.getByText("streamBuddy doesn't work on Mubi yet").waitFor({ state: "visible" })
		},
		async captureTarget() {
			return popupTarget()
		},
		async verify({ page }) {
			const problems: string[] = []
			const checks = ["popup header is visible"]
			if (!(await isVisible(page, ".sb-header"))) problems.push("the popup header is not visible")
			const copy = await textOf(page, ".sb-setup-banner")
			checks.push(`unsupported copy "${copy.slice(0, 80)}"`)
			if (!copy.includes("streamBuddy doesn't work on Mubi yet"))
				problems.push("the unsupported-service copy is missing")
			if (!copy.includes("Request")) problems.push('the unsupported banner does not offer "Request"')
			return result(checks, problems)
		},
	},
	{
		id: "popup.connected",
		version: 1,
		scope: "popup",
		service: "chrome",
		description:
			"Popup with a connected Letterboxd profile, its Letterboxd preferences section opened to the signed-in summary.",
		tags: ["popup", "chrome", "extension", "signed-in"],
		viewports: ["popup"],
		dependencies: DEPENDENCIES,
		local: LOCAL,
		signedIn: true,
		open: open(),
		async setup({ page }) {
			await page.locator(".sb-header").first().waitFor({ state: "visible" })
			// the profile summary lives in the "Letterboxd" preferences section, which starts collapsed in the popup
			await page.locator("summary").filter({ hasText: "Letterboxd" }).first().click()
		},
		async assertReady({ page }) {
			await waitForPopup(page, "settings")
			await page.locator(".sb-profile").first().waitFor({ state: "visible" })
			await page.locator(".sb-row-note").filter({ hasText: "logged" }).first().waitFor({ state: "visible" })
		},
		async captureTarget() {
			return popupTarget()
		},
		async verify({ page }) {
			const problems: string[] = []
			const checks = ["popup header is visible"]
			const profile = await textOf(page, ".sb-profile")
			checks.push(`profile note "${profile.slice(0, 120)}"`)
			if (!profile.includes("buddy")) problems.push("the connected profile does not name the signed-in account (buddy)")
			if (!profile.includes("logged")) problems.push("the profile summary does not count logged films")
			if (!profile.includes("Synced just now")) problems.push("the profile summary does not show a fresh sync")
			if (!(await isVisible(page, "#sb-settings-panel"))) problems.push("the Settings tab panel is not visible")
			return result(checks, problems)
		},
	},
	{
		id: "popup.signed-out",
		version: 1,
		scope: "popup",
		service: "chrome",
		description: "Popup with no account: no profile summary and no signed-in state.",
		tags: ["popup", "chrome", "extension", "signed-out"],
		viewports: ["popup"],
		dependencies: DEPENDENCIES,
		local: {},
		signedIn: false,
		open: open(),
		async assertReady({ page }) {
			await waitForPopup(page, "settings")
		},
		async captureTarget() {
			return popupTarget()
		},
		async verify({ page }) {
			const problems: string[] = []
			const checks = ["popup header is visible", "Settings tab is shown"]
			if (!(await isVisible(page, ".sb-header"))) problems.push("the popup header is not visible")
			if ((await page.locator(".sb-profile").count()) !== 0)
				problems.push("a profile summary is shown while signed out")
			if ((await page.locator(".sb-setup-banner").count()) !== 0)
				problems.push("a setup banner is shown even though the built-in key is configured")
			const selected = await page.getByRole("tab", { name: "Settings" }).getAttribute("aria-selected")
			if (selected !== "true") problems.push("the Settings tab is not selected")
			return result(checks, problems)
		},
	},
	{
		id: "popup.stats-populated",
		version: 1,
		scope: "popup",
		service: "chrome",
		description: "Popup Stats tab with a week of viewing history: bars, service split and spotted titles.",
		tags: ["popup", "chrome", "extension", "stats", "populated"],
		viewports: ["popup"],
		dependencies: DEPENDENCIES,
		local: LOCAL,
		signedIn: true,
		open: open(),
		async setup({ page }) {
			await openPopupTab(page, "Stats")
		},
		async assertReady({ page }) {
			await waitForPopup(page, "stats")
			await page.locator(".sb-big").first().waitFor({ state: "visible" })
		},
		async captureTarget() {
			return popupTarget()
		},
		async verify({ page }) {
			const problems: string[] = []
			const checks = await statsTabChecks(page, problems)
			const selected = await page.getByRole("tab", { name: "Stats" }).getAttribute("aria-selected")
			checks.push("Stats tab is selected")
			if (selected !== "true") problems.push("the Stats tab is not selected")
			const legend = await textOf(page, ".sb-legend")
			checks.push(`service legend "${legend}"`)
			if (!legend.includes("Netflix")) problems.push("the service split does not name Netflix")
			const titles = await page.locator(".sb-title-name").count()
			checks.push(`${titles} spotted titles`)
			if (titles === 0) problems.push("no spotted titles are listed")
			return result(checks, problems)
		},
	},
	{
		id: "popup.stats-empty",
		version: 1,
		scope: "popup",
		service: "chrome",
		description: "Popup Stats tab with no viewing history: the honest empty state, no invented stats.",
		tags: ["popup", "chrome", "extension", "stats", "empty"],
		viewports: ["popup"],
		dependencies: DEPENDENCIES,
		local: {},
		signedIn: true,
		open: open(),
		async setup({ page }) {
			await openPopupTab(page, "Stats")
		},
		async assertReady({ page }) {
			await waitForPopup(page, "stats")
			await page.locator(".sb-big").first().waitFor({ state: "visible" })
		},
		async captureTarget() {
			return popupTarget()
		},
		async verify({ page }) {
			const problems: string[] = []
			const checks = ["popup header is visible", "Stats tab is shown"]
			const big = await textOf(page, ".sb-big")
			checks.push(`headline duration "${big}"`)
			if (big !== "0m") problems.push(`an empty viewing history should read "0m", saw "${big}"`)
			const empty = await textOf(page, ".sb-empty")
			checks.push(`empty state "${empty.slice(0, 80)}"`)
			if (!empty.includes("Browse a streaming homepage"))
				problems.push("the empty state does not explain how titles will appear")
			if ((await page.locator(".sb-legend").count()) !== 0)
				problems.push("an empty viewing history still shows a service split")
			return result(checks, problems)
		},
	},
	{
		id: "popup.tabs.settings",
		version: 1,
		scope: "popup",
		service: "chrome",
		description: "Popup with the Settings tab clicked into view, captured after switching tabs.",
		tags: ["popup", "chrome", "extension", "tabs"],
		viewports: ["popup"],
		dependencies: DEPENDENCIES,
		local: LOCAL,
		signedIn: true,
		open: open(),
		async setup({ page }) {
			await openPopupTab(page, "Settings")
		},
		async assertReady({ page }) {
			await waitForPopup(page, "settings")
		},
		async captureTarget() {
			return popupTarget()
		},
		async verify({ page }) {
			const problems: string[] = []
			const checks = await settingsTabChecks(page, problems)
			const statsSelected = await page.getByRole("tab", { name: "Stats" }).getAttribute("aria-selected")
			checks.push("the Stats tab is not selected while Settings is shown")
			if (statsSelected !== "false") problems.push("both tabs claim to be selected")
			return result(checks, problems)
		},
	},
	{
		id: "popup.tabs.stats",
		version: 1,
		scope: "popup",
		service: "chrome",
		description: "Popup with the Stats tab clicked into view from the default Settings tab.",
		tags: ["popup", "chrome", "extension", "tabs"],
		viewports: ["popup"],
		dependencies: DEPENDENCIES,
		local: LOCAL,
		signedIn: true,
		open: open(),
		async setup({ page }) {
			await openPopupTab(page, "Stats")
		},
		async assertReady({ page }) {
			await waitForPopup(page, "stats")
		},
		async captureTarget() {
			return popupTarget()
		},
		async verify({ page }) {
			const problems: string[] = []
			const checks = await statsTabChecks(page, problems)
			const settingsSelected = await page.getByRole("tab", { name: "Settings" }).getAttribute("aria-selected")
			checks.push("the Settings tab is not selected while Stats is shown")
			if (settingsSelected !== "false") problems.push("both tabs claim to be selected")
			return result(checks, problems)
		},
	},
	{
		id: "popup.narrow",
		version: 1,
		scope: "popup",
		service: "chrome",
		description: "Popup at the mobile stress viewport: the 340px popup must fit without horizontal overflow.",
		tags: ["popup", "chrome", "extension", "narrow"],
		viewports: ["mobile"],
		dependencies: DEPENDENCIES,
		local: LOCAL,
		signedIn: true,
		open: open(),
		async assertReady({ page }) {
			await waitForPopup(page, "settings")
		},
		async captureTarget() {
			return popupTarget(0)
		},
		async verify({ page, viewport }) {
			const problems: string[] = []
			const checks = ["popup header is visible"]
			const overflow = await page
				.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
				.catch(() => 0)
			checks.push(`horizontal overflow ${overflow}px`)
			if (overflow > 1) problems.push(`the popup overflows the ${viewport.width}px viewport by ${overflow}px`)
			const box = await page.locator(POPUP_ROOT).first().boundingBox()
			checks.push(`popup box ${box ? `${Math.round(box.width)}×${Math.round(box.height)}` : "missing"}`)
			if (!box) problems.push("the popup root has no box")
			else if (box.width > viewport.width)
				problems.push(`the popup is ${Math.round(box.width)}px wide in a ${viewport.width}px viewport`)
			return result(checks, problems)
		},
	},
]
