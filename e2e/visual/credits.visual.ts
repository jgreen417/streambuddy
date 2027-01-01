import type { Page } from "@playwright/test"
import { test, expect } from "./harness"

// What streamBuddy shows over the player when a film's credits roll: a collapsed "Review" pill that expands into a
// card with what your friends thought (design/bet-prototypes/after-credits-pill.png and pill-states.png).
// Player URLs pick the film (harness.ts PLAYER_FILMS): Aftersun has friends' ratings, Godland has none, and
// Past Lives is already in PROFILE's diary.
const AFTERSUN = "https://www.netflix.com/watch/81572766"
const GODLAND = "https://www.netflix.com/watch/81572767"
const PAST_LIVES = "https://www.netflix.com/watch/81572765"
const CRAZY_STUPID_LOVE = "https://www.netflix.com/watch/81572768"

async function review(page: Page) {
	await expect(page.locator("body[data-seeked]")).toBeAttached({ timeout: 10_000 })
	const root = page.locator(".sb-review")
	await expect(root).toBeVisible({ timeout: 15_000 })
	await page.evaluate(() => document.fonts.ready)
	return root
}
// it never covers the player's controls: the bottom 90px stay clear
async function clearOfControls(page: Page) {
	const box = (await page.locator(".sb-review").boundingBox())!
	expect(box.y + box.height).toBeLessThanOrEqual(900 - 90)
}

test("after-credits pill: collapsed", async ({ open }) => {
	const page = await open(AFTERSUN)
	const root = await review(page)
	await expect(root.locator(".sb-review-pill")).toContainText("Review Aftersun")
	await expect(root.locator(".sb-review-pill")).toContainText("4 friends rated it")
	await expect(root.locator(".sb-review-card")).toBeHidden()
	await clearOfControls(page)
	// bottom left, lined up with Netflix's back arrow, clear of its next-title preview bottom right
	const back = (await page.locator('[data-uia="control-nav-back"]').boundingBox())!
	expect((await root.boundingBox())!.x).toBe(back.x)
})

test("after-credits pill: expanded", async ({ open }) => {
	const page = await open(AFTERSUN)
	const root = await review(page)
	await root.getByRole("button", { name: "Show details" }).click()
	const card = root.locator(".sb-review-card")
	await expect(card).toBeVisible()
	await expect(card.locator(".sb-review-heading")).toHaveText("Aftersun")
	await expect(card.locator(".sb-review-heading-score")).toHaveText("friends 4.0")
	await expect(card.getByRole("link", { name: "Rate on Letterboxd" })).toHaveAttribute(
		"href",
		"https://letterboxd.com/film/aftersun/",
	)
	// friends' ratings fold behind "See all 4 friends"; all four fit in the card, so there's no Letterboxd link
	const friends = card.locator(".sb-review-friend")
	await expect(friends.first()).toBeHidden()
	await card.getByRole("button", { name: /See all 4 friends/ }).click()
	await expect(friends).toHaveCount(4)
	await expect(friends.first()).toBeVisible()
	await expect(card.getByRole("link", { name: /See all/ })).toHaveCount(0)
	await clearOfControls(page)
})

// "Share" opens the page that makes a story image of your rating, with the film and your diary rating in its address
test("after-credits card: Share opens the share page", async ({ open }) => {
	const page = await open(PAST_LIVES)
	const root = await review(page)
	await root.getByRole("button", { name: "Show details" }).click()
	const opened = page.context().waitForEvent("page")
	await root.locator(".sb-review-card").getByRole("button", { name: "Share" }).click()
	const share = await opened
	await expect.poll(() => share.url()).toContain("#/options-page/Share?")
	const film = JSON.parse(new URLSearchParams(share.url().split("?")[1]).get("film") ?? "{}")
	expect(film).toMatchObject({ title: "Past Lives", rating: 4.5, service: "Netflix" })
})

// after three films logged from the card, it asks once for a store rating
test("after-credits card: asks for a rating", async ({ open }) => {
	const page = await open(AFTERSUN, { local: { filmsLogged: 3 } })
	const root = await review(page)
	await root.getByRole("button", { name: "Show details" }).click()
	const card = root.locator(".sb-review-card")
	await expect(card.getByRole("link", { name: "Rate it" })).toHaveAttribute(
		"href",
		"https://chromewebstore.google.com/detail/lieihlkbpleoeoaiagnfcegegjgeeojc/reviews",
	)
	await clearOfControls(page)
})

// a long title with friends' faces and a score beside it is wider than the pill: it's cut short there, and the card
// keeps its width rather than spilling past its border, from a phone-sized window to an ultrawide one
for (const width of [375, 1440, 3440]) {
	test(`after-credits pill: long title at ${width}px`, async ({ open }) => {
		const page = await open(CRAZY_STUPID_LOVE, { viewport: { width, height: 1440 } })
		const root = await review(page)
		await root.getByRole("button", { name: "Show details" }).click()
		await expect(root.locator(".sb-review-heading")).toHaveText("Crazy, Stupid, Love.")
		const shell = root.locator(".sb-review-shell")
		const fits = async () => {
			// clipped content still has a box inside the shell, so its scroll width catches what the boxes below can't
			expect(await shell.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
			const edges = (await shell.boundingBox())!
			for (const part of [
				".sb-review-heading",
				".sb-review-collapse",
				".sb-review-fold",
				".sb-review-more",
				".sb-review-stars",
				".sb-review-heading-score",
				".sb-review-primary",
			]) {
				for (const item of await root.locator(part).all()) {
					if (!(await item.isVisible())) continue
					const box = (await item.boundingBox())!
					expect(box.x, part).toBeGreaterThanOrEqual(edges.x)
					expect(box.x + box.width, part).toBeLessThanOrEqual(edges.x + edges.width)
				}
			}
		}
		// friends folded behind their faces, then listed
		await fits()
		await root.locator(".sb-review-fold").click()
		await expect(root.locator(".sb-review-friend").first()).toBeVisible()
		await fits()
	})
}

test("after-credits pill: nobody rated", async ({ open }) => {
	const page = await open(GODLAND)
	const root = await review(page)
	await expect(root.locator(".sb-review-pill")).toContainText("Be the first of your friends")
})

test("after-credits pill: already logged", async ({ open }) => {
	const page = await open(PAST_LIVES)
	const root = await review(page)
	await expect(root.locator(".sb-review-pill")).toContainText("You rated it")
	await expect(root.getByRole("link", { name: "Log again", exact: true })).toHaveAttribute(
		"href",
		"https://letterboxd.com/film/past-lives/",
	)
})

test("after-credits pill: not connected", async ({ open }) => {
	const page = await open(PAST_LIVES, { noLetterboxd: true })
	const root = await review(page)
	await expect(root.locator(".sb-review-pill")).toContainText("No Letterboxd linked")
	// Connect opens settings at the Letterboxd step
	const settings = page.context().waitForEvent("page", { predicate: (p) => p.url().includes("options-page/Account") })
	await root.getByRole("button", { name: "Connect", exact: true }).click()
	await settings
	await expect(page.locator(".sb-review")).toHaveCount(0)
})
