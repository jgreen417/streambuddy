// Scenarios for the extension's full settings pages. One per real route the router serves (the same routes
// e2e/visual/pages.visual.ts opens), plus an expanded account section and a narrow viewport. No invented routes.
import type { Page } from "@playwright/test"
import type { BehaviourResult, ScenarioDefinition, ScenarioOpenExtension } from "../model"
import { behaviourResult } from "./helpers"

/** The settings pages are static enough that a fixed clock only keeps timestamps deterministic. */
const FIXED_TIME = "2026-10-14T20:00:00Z"
const OPTIONS_PATH = "src/ui/options-page/index.html"
const DEPENDENCIES = [
	"src/ui/options-page/",
	"src/components/",
	"src/stores/",
	"src/assets/base.css",
	"src/design/tokens.css",
]

interface SettingsPage {
	/** Stable scenario id. */
	id: string
	/** The real hash route from e2e/visual/pages.visual.ts SETTINGS_PAGES. */
	route: string
	/** The route's own h1 text, so a failed redirect cannot pass as ready. */
	heading: string
	/** A route-specific element that proves the page body drew, not just the sidenav. */
	selector: string
	description: string
	tags: string[]
	viewports: ScenarioDefinition["viewports"]
	signedIn?: boolean
	/** Interaction that puts the page into the state under test. */
	setup?(page: Page): Promise<void>
	/** Extra semantic checks for verify. */
	checks?(page: Page, problems: string[]): Promise<string[]>
}

function extensionOpen(route: string): ScenarioOpenExtension {
	return { kind: "extension", path: `${OPTIONS_PATH}#/options-page/${route}`, fixedTime: FIXED_TIME }
}

async function waitForHeading(page: Page, heading: string): Promise<void> {
	await page.locator("h1").first().waitFor({ state: "visible" })
	const actual = ((await page.locator("h1").first().textContent()) ?? "").replaceAll(/\s+/g, " ").trim()
	if (!actual.includes(heading)) throw new Error(`expected the ${heading} page heading, saw ${JSON.stringify(actual)}`)
}

async function isVisible(page: Page, selector: string): Promise<boolean> {
	return page
		.locator(selector)
		.first()
		.isVisible()
		.catch(() => false)
}

/** Shared checks: the heading, the route body and no horizontal overflow at the capture viewport. */
async function pageChecks(page: Page, pageDefinition: SettingsPage, problems: string[]): Promise<string[]> {
	const heading = ((await page.locator("h1").first().textContent()) ?? "").replaceAll(/\s+/g, " ").trim()
	const checks = [`h1 "${heading}"`]
	if (!heading.includes(pageDefinition.heading))
		problems.push(`the h1 does not name the ${pageDefinition.heading} page`)
	if (!(await isVisible(page, pageDefinition.selector)))
		problems.push(`the page body (${pageDefinition.selector}) is not visible`)
	const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth).catch(() => 0)
	checks.push(`horizontal overflow ${overflow}px`)
	if (overflow > 1) problems.push(`the page overflows horizontally by ${overflow}px`)
	return checks
}

function scenarioFor(pageDefinition: SettingsPage): ScenarioDefinition {
	return {
		id: pageDefinition.id,
		version: 1,
		scope: "settings",
		service: "chrome",
		description: pageDefinition.description,
		tags: pageDefinition.tags,
		viewports: pageDefinition.viewports,
		dependencies: DEPENDENCIES,
		...(pageDefinition.signedIn === false ? { signedIn: false } : { signedIn: true }),
		open: extensionOpen(pageDefinition.route),
		async setup({ page }) {
			await page.locator("h1").first().waitFor({ state: "visible" })
			await pageDefinition.setup?.(page)
		},
		async assertReady({ page }) {
			await waitForHeading(page, pageDefinition.heading)
			await page.locator(pageDefinition.selector).first().waitFor({ state: "visible" })
		},
		async captureTarget() {
			return { kind: "page" }
		},
		async verify({ page }) {
			const problems: string[] = []
			const checks = await pageChecks(page, pageDefinition, problems)
			if (pageDefinition.checks) checks.push(...(await pageDefinition.checks(page, problems)))
			return behaviourResult(checks, problems) satisfies BehaviourResult
		},
	}
}

/**
 * A store build ships a built-in TMDb key and a seeded profile normally also has an "own" key, which opens the folded
 * key step. Clear the stored account (leaving the built-in key in effect) and reload, so the folded/expanded account
 * states are their real product states rather than whatever the seed happened to store.
 */
async function useBuiltInKey(page: Page): Promise<void> {
	await page.evaluate(async () => {
		await chrome.storage.sync.set({ streambuddyAccount: { letterboxdUsername: "buddy" } })
	})
	await page.reload({ waitUntil: "load" })
	await page.locator("h1").first().waitFor({ state: "visible" })
}

const PAGES: SettingsPage[] = [
	{
		id: "settings.experience",
		route: "Experience",
		heading: "Viewing preferences",
		selector: ".sb-prefs-page",
		description: "Experience page: viewing preferences at full width, every disclosure open.",
		tags: ["settings", "chrome", "extension", "preferences"],
		viewports: ["desktop"],
		async checks(page, problems) {
			const checks: string[] = []
			const disclosures = await page.locator("details.sb-disclosure").count()
			checks.push(`${disclosures} preference disclosures`)
			if (disclosures < 3) problems.push(`only ${disclosures} preference disclosures rendered`)
			const open = await page.locator("details.sb-disclosure[open]").count()
			checks.push(`${open} disclosures open by default`)
			if (open !== disclosures) problems.push("the full-width preferences page leaves disclosures collapsed")
			return checks
		},
	},
	{
		id: "settings.playback",
		route: "Playback",
		heading: "Playback",
		selector: ".sb-keys",
		description: "Playback page: skip exceptions and the keyboard shortcut table.",
		tags: ["settings", "chrome", "extension", "playback"],
		viewports: ["desktop"],
		async checks(page, problems) {
			const checks: string[] = []
			const rows = await page.locator(".sb-keys tbody tr").count()
			checks.push(`${rows} keyboard shortcut rows`)
			if (rows === 0) problems.push("the keyboard shortcut table has no rows")
			return checks
		},
	},
	{
		id: "settings.account",
		route: "Account",
		heading: "Account",
		selector: "#sb-username",
		description: "Account page for the built-in key: the Letterboxd account form with the TMDb key step folded away.",
		tags: ["settings", "chrome", "extension", "account"],
		viewports: ["desktop"],
		async setup(page) {
			await useBuiltInKey(page)
		},
		async checks(page, problems) {
			const checks: string[] = ["the TMDb key step starts folded"]
			const open = await page.locator("details.sb-step[open]").count()
			if (open !== 0) problems.push("the TMDb key step is expanded by default")
			if (await isVisible(page, "#sb-token")) problems.push("the folded TMDb key input is visible")
			return checks
		},
	},
	{
		id: "settings.account.expanded",
		route: "Account",
		heading: "Account",
		selector: "#sb-token",
		description: "Account page with the folded 'add your own TMDb key' step expanded by clicking its summary.",
		tags: ["settings", "chrome", "extension", "account", "expanded"],
		viewports: ["desktop"],
		async setup(page) {
			await useBuiltInKey(page)
			await page.getByText("Ratings paused? Add your own free TMDb key").first().click()
		},
		async checks(page, problems) {
			const checks: string[] = []
			const open = await page.locator("details.sb-step[open]").count()
			checks.push(`${open} account step expanded`)
			if (open !== 1) problems.push("the TMDb key step did not expand")
			if (!(await isVisible(page, "#sb-token")))
				problems.push("the TMDb key input is not visible after expanding the step")
			return checks
		},
	},
	{
		id: "settings.backup",
		route: "Backup",
		heading: "Backup",
		selector: ".sb-backup",
		description: "Backup page: save, restore and reset controls.",
		tags: ["settings", "chrome", "extension", "backup"],
		viewports: ["desktop"],
		async checks(page, problems) {
			const checks: string[] = []
			const items = await page.locator(".sb-backup li").count()
			checks.push(`${items} backup actions`)
			if (items === 0) problems.push("the backup page lists no actions")
			return checks
		},
	},
	{
		id: "settings.guide",
		route: "Guide",
		heading: "Getting your free TMDb key",
		selector: ".sb-guide",
		description: "Guide page: the two-minute TMDb key walkthrough.",
		tags: ["settings", "chrome", "extension", "guide"],
		viewports: ["desktop"],
		async checks(page, problems) {
			const checks: string[] = []
			const steps = await page.locator(".sb-guide li").count()
			checks.push(`${steps} guide steps`)
			if (steps === 0) problems.push("the guide lists no steps")
			return checks
		},
	},
	{
		id: "settings.changelog",
		route: "Changelog",
		heading: "Changelog",
		selector: ".sb-changelog",
		description: "Changelog page: release notes rendered from the bundled changelog.",
		tags: ["settings", "chrome", "extension", "changelog"],
		viewports: ["desktop"],
		async checks(page, problems) {
			const checks: string[] = []
			const sections = await page.locator(".sb-changelog h2").count()
			checks.push(`${sections} release sections`)
			if (sections === 0) problems.push("the changelog rendered no release sections")
			return checks
		},
	},
	{
		id: "settings.install",
		route: "install",
		heading: "Welcome to streamBuddy",
		selector: ".sb-welcome",
		description: "Install/welcome page for a signed-in profile: ratings already on and the all-set message.",
		tags: ["settings", "chrome", "extension", "install"],
		viewports: ["desktop"],
		async checks(page, problems) {
			const checks: string[] = []
			const done = await isVisible(page, ".sb-done")
			checks.push(`all-set message ${done ? "shown" : "hidden"}`)
			if (!done) problems.push("the welcome page does not show the all-set message for a configured install")
			return checks
		},
	},
	{
		id: "settings.install-fresh",
		route: "install",
		heading: "Welcome to streamBuddy",
		selector: ".sb-welcome",
		description:
			"Install/welcome page as a fresh store install sees it: built-in key on, no stored account, empty forms.",
		tags: ["settings", "chrome", "extension", "install", "fresh"],
		viewports: ["desktop"],
		signedIn: false,
		async checks(page, problems) {
			const checks: string[] = []
			const stored = await page
				.evaluate(async () => (await chrome.storage.sync.get("streambuddyAccount")).streambuddyAccount ?? null)
				.catch(() => null)
			checks.push(`stored account ${stored ? "present" : "absent"}`)
			if (stored) problems.push("a fresh store install already has a Letterboxd/TMDb account stored")
			const username = await page
				.locator("#sb-username")
				.first()
				.inputValue()
				.catch(() => "")
			checks.push(`username field "${username}"`)
			if (username !== "") problems.push("a fresh install starts with a Letterboxd username filled in")
			const copy = ((await page.locator(".sb-welcome").first().textContent()) ?? "").replaceAll(/\s+/g, " ").trim()
			checks.push("welcome copy names the next step")
			if (!copy.includes("Add your Letterboxd username"))
				problems.push("the fresh-install welcome copy does not ask for a username")
			return checks
		},
	},
	{
		id: "settings.playback.narrow",
		route: "Playback",
		heading: "Playback",
		selector: ".sb-keys",
		description: "Playback page at the narrow viewport: the sidebar stacks above the content without overflow.",
		tags: ["settings", "chrome", "extension", "narrow"],
		viewports: ["narrow"],
		async checks(page, problems) {
			const checks: string[] = []
			const direction = await page
				.locator(".wrapper")
				.first()
				.evaluate((element) => getComputedStyle(element).flexDirection)
				.catch(() => "")
			checks.push(`wrapper direction ${direction || "unknown"}`)
			if (direction !== "column")
				problems.push("the settings layout did not stack into one column at the narrow viewport")
			return checks
		},
	},
]

export const SETTINGS_SCENARIOS: ScenarioDefinition[] = PAGES.map(scenarioFor)
