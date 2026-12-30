import type { Page } from "@playwright/test"
import { test, expect, loaded, settle } from "./harness"

// The beta on a site streamBuddy has no adapter for (fixtures/beta.html, served at mubi.com): the card that offers
// it, and the badges once it's on
const URL = "https://mubi.com/en/films"
const BADGES = 7
const prompt = (page: Page) => page.locator("#sb-beta-prompt")

test("a beta site offers the beta and draws nothing else until it's on", async ({ open }) => {
	const page = await open(URL)
	await expect(prompt(page).getByText("streamBuddy on Mubi")).toBeVisible()
	await page.waitForTimeout(2_000)
	await expect(page.locator(".sb-card-rating")).toHaveCount(0)
	await prompt(page).getByRole("button", { name: "Try the beta" }).click()
	await expect(prompt(page)).toHaveCount(0)
	// starts in place, without a reload
	await settle(page, BADGES)
})

test("No thanks keeps the card away for good", async ({ open }) => {
	const page = await open(URL)
	await prompt(page).getByRole("button", { name: "No thanks" }).click()
	await expect(prompt(page)).toHaveCount(0)
	await page.reload()
	await loaded(page)
	await page.waitForTimeout(1_000)
	await expect(prompt(page)).toHaveCount(0)
	await expect(page.locator(".sb-card-rating")).toHaveCount(0)
})

test("with the beta on, each poster gets its badge and a review card doesn't", async ({ open }) => {
	const page = await open(URL, { settings: { Beta: { on: ["Mubi"] } } })
	await settle(page, BADGES)
	await expect(prompt(page)).toHaveCount(0)
	for (const art of await page.locator("[data-sb-art]").all())
		await expect(art.locator("xpath=..").locator(".sb-card-rating")).toHaveCount(1)
	await expect(page.locator(".review .sb-card-rating")).toHaveCount(0)
	await expect(page.locator(".hero ~ .sb-card-rating")).toHaveCount(0)
})
