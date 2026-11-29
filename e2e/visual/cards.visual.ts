import { test, expect, extensionId, settle } from "./harness"
import { measure, specProblems } from "./geometry"
import { SITES, site } from "./sites"

// Every card type on every service: the badge is drawn on each and sits to spec (geometry.ts).
for (const { name, url, badges } of SITES) {
	test(`${name} cards`, async ({ open }) => {
		const page = await open(url)
		await settle(page, badges)
		expect(specProblems(await measure(page)), "badge placement").toEqual([])
	})
}

// The badge's settings change how it's drawn, not where: each look is checked for placement.
const LOOKS: { name: string; settings: Record<string, unknown>; video?: Record<string, unknown> }[] = [
	{ name: "glass-clear", settings: { badgeStyle: "glass", glassFrost: 0 } },
	{ name: "glass-frosted", settings: { badgeStyle: "glass", glassFrost: 100 } },
	{ name: "compact", settings: { badgeDetail: "score" } },
	{ name: "friends-dots", settings: { friendsStyle: "dots" } },
	{ name: "friends-trio", settings: { friendsStyle: "trio" } },
	{ name: "friends-hidden", settings: { friendsRatings: false } },
	{ name: "imdb-only", settings: { ratingSources: "imdb" } },
	{ name: "dim-low", settings: { dimBelowBand: 3 }, video: { dimLowRatings: true } },
]
for (const look of LOOKS) {
	test(`badge look: ${look.name}`, async ({ open }) => {
		const netflix = site("netflix")
		const page = await open(netflix.url, { settings: { General: look.settings, Video: look.video } })
		await settle(page, netflix.badges)
		expect(specProblems(await measure(page)), "badge placement").toEqual([])
	})
}

test("signed out: no friends or personal labels", async ({ open }) => {
	const prime = site("prime")
	const page = await open(prime.url, { signedIn: false })
	await settle(page, prime.badges)
	expect(specProblems(await measure(page)), "badge placement").toEqual([])
})

// Prime redraws a large card when it's hovered, leaving the badge ahead of the card's title link. The badge must
// stay through that, not be dropped as if the card had lost its title (and flicker back a beat later).
test("prime: hovered large card keeps its badge", async ({ open }) => {
	const prime = site("prime")
	const page = await open(prime.url)
	await settle(page, prime.badges)
	const card = page.locator('[data-testid="super-carousel-card"]').first()
	const badge = card.locator(":scope > .sb-card-rating")
	await badge.evaluate((el) => (el.dataset.beforeHover = ""))
	await card.hover()
	await expect(card.locator(":scope > :first-child")).toHaveClass(/sb-card-rating/)
	// the extension rechecks each card's title every second; give it two passes
	await page.waitForTimeout(2_500)
	await expect(card.locator(":scope > [data-before-hover]"), "the badge drawn before the hover").toHaveCount(1)
	await settle(page, prime.badges)
	expect(specProblems(await measure(page)), "badge placement").toEqual([])
})

// Prime adds cards to a row as it scrolls. One arriving with a taller channel logo than the row has had so far must
// lift the badges already drawn, so the row's badges stay on one line.
test("prime: a card added to a row keeps its badges on one line", async ({ open }) => {
	const prime = site("prime")
	const page = await open(prime.url)
	await settle(page, prime.badges)
	await page.locator('[data-shot="carousel"] ul').evaluate((row) => {
		const card = row.querySelector("li")!.cloneNode(true) as HTMLElement
		card.classList.remove("sb-seen")
		card.querySelector(".sb-card-rating")?.remove()
		card.querySelector("img")!.src =
			"https://art.test/art/boys._CLs|720,405|channels-logo-paramount|0,0,720,405+560,345,140,44_.svg?w=720&h=405&hue=0"
		row.append(card)
	})
	await settle(page, prime.badges + 1)
	expect(specProblems(await measure(page)), "badge placement").toEqual([])
})

// Card ratings switched off and on again (popup, settings or the shortcut) clear and redraw the tab's badges, no reload
test("netflix: switching card ratings off and on", async ({ open }) => {
	const netflix = site("netflix")
	const page = await open(netflix.url)
	await settle(page, netflix.badges)
	const extension = await page.context().newPage()
	await extension.goto(`chrome-extension://${extensionId(page.context())}/src/ui/action-popup/index.html`)
	const showRating = (on: boolean) =>
		extension.evaluate(async (on) => {
			const { settings } = await chrome.storage.sync.get("settings")
			await chrome.storage.sync.set({ settings: { ...settings, Netflix: { ...settings.Netflix, showRating: on } } })
		}, on)
	await showRating(false)
	await expect(page.locator(".sb-card-rating")).toHaveCount(0)
	await showRating(true)
	await settle(page, netflix.badges)
})
