import { test, expect, loaded } from "./harness"

// The one-time card after install or an update from before 1.4: it shows once, and any answer keeps it away
test("the first-use card shows once and Got it keeps it away", async ({ open }) => {
	const page = await open("https://www.netflix.com/browse", { local: { settingsTip: true } })
	const tip = page.locator("#sb-settings-tip")
	await expect(tip.getByText("streamBuddy is on")).toBeVisible({ timeout: 10_000 })
	await tip.getByRole("button", { name: "Got it" }).click()
	await expect(tip).toHaveCount(0)
	await page.reload()
	await loaded(page)
	await page.waitForTimeout(4_000)
	await expect(tip).toHaveCount(0)
})
