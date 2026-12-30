import type { Page } from "@playwright/test"
import { test, expect, extensionId, loaded, settle, type OpenOptions } from "./harness"
import { PROFILE } from "./ratings"
import { site } from "./sites"

// The extension's own pages (the toolbar popup and the settings pages) open and draw, and the episode chips on a
// series' page line up.

// the popup's Stats tab counts back from today, so the pages are drawn at a fixed date
const NOW = new Date("2026-10-14T20:00:00Z")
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
	// "Synced just now", measured against the fixed date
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
}

async function extensionPage(page: Page, path: string, ready: string) {
	await page.clock.setFixedTime(NOW)
	await page.goto(`chrome-extension://${extensionId(page.context())}/${path}`)
	await expect(page.locator(ready).first()).toBeVisible()
	// the page's own storage reads were sent first, so they have answered and been drawn once these have
	await page.evaluate(() => Promise.all([chrome.storage.sync.get(), chrome.storage.local.get()]))
	await loaded(page)
}

test("popup", async ({ open }) => {
	const page = await open("about:blank", { viewport: { width: 340, height: 600 }, local: LOCAL })
	await extensionPage(page, "src/ui/action-popup/index.html", ".sb-header")
	await page.getByRole("tab", { name: "Stats" }).click()
	await expect(page.locator(".sb-bars")).toBeVisible()
})

// the popup reads the tab it was opened on; here that's Mubi
function onMubi(page: Page) {
	return page.addInitScript(() => {
		const tab = { url: "https://mubi.com/en/showing" } as chrome.tabs.Tab
		chrome.tabs.query = (() => Promise.resolve([tab])) as typeof chrome.tabs.query
	})
}

test("popup on a service streamBuddy doesn't cover", async ({ open }) => {
	const page = await open("about:blank", { viewport: { width: 340, height: 600 }, local: LOCAL })
	await onMubi(page)
	await extensionPage(page, "src/ui/action-popup/index.html", ".sb-header")
	await expect(page.getByText("Try streamBuddy on Mubi")).toBeVisible()
	await expect(page.getByRole("button", { name: "Turn on beta" })).toBeVisible()
	await expect(page.getByRole("link", { name: "Request full support" })).toBeVisible()
})

test("popup on a service with the beta on", async ({ open }) => {
	const page = await open("about:blank", {
		viewport: { width: 340, height: 600 },
		local: LOCAL,
		settings: { Beta: { on: ["Mubi"] } },
	})
	await onMubi(page)
	await extensionPage(page, "src/ui/action-popup/index.html", ".sb-header")
	await expect(page.getByText("streamBuddy on Mubi")).toBeVisible()
	await expect(page.getByRole("button", { name: "Turn off" })).toBeVisible()
	await expect(page.getByRole("link", { name: "Report a problem" })).toBeVisible()
})

const SETTINGS_PAGES: { name: string; route: string; options?: OpenOptions }[] = [
	{ name: "experience", route: "Experience" },
	{ name: "playback", route: "Playback" },
	{ name: "account", route: "Account" },
	{ name: "backup", route: "Backup" },
	{ name: "guide", route: "Guide" },
	{ name: "changelog", route: "Changelog" },
	{ name: "install", route: "install" },
	// the welcome page as a new install from the store first sees it: the built-in key, no account set up
	{ name: "install-fresh", route: "install", options: { signedIn: false } },
]
for (const { name, route, options } of SETTINGS_PAGES) {
	test(`settings page: ${name}`, async ({ open }) => {
		const page = await open("about:blank", { local: LOCAL, ...options })
		await extensionPage(page, `src/ui/options-page/index.html#/options-page/${route}`, "h1")
	})
}

test("card inspector", async ({ open }) => {
	const page = await open("https://www.netflix.com/browse")
	await settle(page, site("netflix").badges)
	const badge = page.locator('[data-shot="standard"] .sb-card-rating').first()
	await badge.hover()
	const inspector = page.locator("[data-sb-inspector]")
	await expect(inspector).toBeVisible({ timeout: 8_000 })
	// "Where to watch" starts closed; opened, each other service links to a search for the title there
	await inspector.getByRole("button", { name: /Where to watch/ }).click()
	await expect(inspector.getByRole("link", { name: /Amazon Prime Video/ })).toHaveAttribute(
		"href",
		/^https:\/\/www\.primevideo\.com\/search\/.*phrase=Past%20Lives$/,
	)
	await inspector.getByRole("button", { name: "Not this title?" }).click()
	await expect(inspector.getByText("Which title is this?")).toBeVisible()
	await expect(inspector.getByRole("searchbox")).toBeFocused()
	await expect(inspector.getByRole("button", { name: /Past Lives/ })).toBeVisible({ timeout: 8_000 })
	await inspector.getByRole("button", { name: "Cancel" }).click()
	await expect(inspector.getByRole("button", { name: "Not this title?" })).toBeFocused()
	// Even though the inspector is appended to body, Tab from its last control must resume beside the original badge.
	const last = inspector.locator("button:enabled, input:enabled, a[href]").last()
	await last.focus()
	await last.press("Tab")
	await expect(inspector).toHaveCount(0)
	await expect(page.locator('[data-shot="standard"] a[aria-label="Dune: Part Two"]')).toBeFocused()
	await page.keyboard.press("Tab")
	await expect(inspector.getByRole("heading", { name: "Dune: Part Two" })).toBeVisible()
	await page.keyboard.press("Escape")
	await expect(inspector).toHaveCount(0)
})

// the score sits on the title row just left of the episode's length, whatever that length's width, at any width, and a
// long episode title wraps before it rather than running under it
for (const width of [900, 1440, 3440]) {
	test(`episode scores sit beside the duration at ${width}px`, async ({ open }) => {
		const page = await open("https://www.netflix.com/title/80057281", { viewport: { width, height: 1000 } })
		await expect(page.locator(".sb-episode-rating")).toHaveCount(3, { timeout: 15_000 })
		const title = page.locator('[data-uia="titleCard--container"] .titleCard-title > span:first-child').first()
		await title.evaluate((el) => {
			el.textContent = "Chapter One: The Vanishing of Will Byers and a Very Long Night in Hawkins, Indiana, in 1983"
		})
		// the chips settle on the next tick once the page font has loaded and widened them
		await expect(async () => {
			for (const chip of await page.locator(".sb-episode-rating").all()) {
				const card = chip.locator('xpath=ancestor::*[@data-uia="titleCard--container"]')
				const edges = (await card.boundingBox())!
				const duration = (await card.locator(".duration").boundingBox())!
				const box = (await chip.boundingBox())!
				expect(box.x).toBeGreaterThanOrEqual(edges.x)
				expect(Math.abs(box.x + box.width + 14 - duration.x)).toBeLessThanOrEqual(1)
				expect(Math.abs(box.y + box.height / 2 - (duration.y + duration.height / 2))).toBeLessThanOrEqual(1)
			}
			const titleBox = (await title.boundingBox())!
			const first = (await page.locator(".sb-episode-rating").first().boundingBox())!
			expect(titleBox.x + titleBox.width).toBeLessThanOrEqual(first.x)
		}).toPass()
	})
}
