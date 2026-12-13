// Credits scenarios: the review pill streamBuddy puts over the player as a film's credits roll, and the card it
// expands into. The Netflix player fixture seeks to a minute before the end, so the prompt comes up on its own; the
// signed-out state is the same fixture with no Letterboxd profile. Credits captures are extension mode.
import type { Page } from "@playwright/test"
import type { BehaviourResult, CaptureTarget, ScenarioContext, ScenarioDefinition } from "../model"
import { DEFAULT_TIMEOUT, behaviourResult, elementRegion, textOf, waitForPageReady, waitForVisible } from "./helpers"

const AFTERSUN = "https://www.netflix.com/watch/81572766"
const PLAYER_FIXTURE = "e2e/visual/fixtures/netflix-player.html"
const REVIEW = ".sb-review"
const PILL = ".sb-review-pill"
const CARD = ".sb-review-card"
const DEPENDENCIES = [
	PLAYER_FIXTURE,
	"src/utils/credits-review.ts",
	"src/content-script/credits.ts",
	"src/content-script/profile.ts",
]

/** The fixture sets `data-seeked` once the 22-minute video has seeked into its credits; the prompt follows. */
async function waitForSeek(page: Page): Promise<void> {
	await page.locator("body[data-seeked]").waitFor({ state: "attached", timeout: DEFAULT_TIMEOUT })
}

async function assertPrompt(context: ScenarioContext, readySelector: string): Promise<void> {
	await waitForSeek(context.page)
	await waitForVisible(context.page.locator(readySelector))
	await waitForPageReady(context.page)
}

async function reviewText(page: Page, selector: string): Promise<string> {
	const part = page.locator(selector).first()
	if ((await part.count()) === 0) return ""
	return textOf(part)
}

async function verifyCollapsed(page: Page): Promise<BehaviourResult> {
	const checks = ["collapsed pill names the film", "collapsed pill counts the friends", "details card stays closed"]
	const problems: string[] = []
	const text = await reviewText(page, PILL)
	if (!text.includes("Review Aftersun")) problems.push(`pill reads "${text}", want "Review Aftersun"`)
	if (!text.includes("4 friends rated it")) problems.push(`pill reads "${text}", want "4 friends rated it"`)
	const card = page.locator(CARD).first()
	const hidden = (await card.count()) === 1 && (await card.getAttribute("aria-hidden")) === "true"
	if (!hidden) problems.push("the details card is not closed (aria-hidden is not true)")
	return behaviourResult(checks, problems)
}

async function verifyExpanded(page: Page): Promise<BehaviourResult> {
	const checks = ["heading names the film", "friends average beside the heading", "four friend rows", "rating link"]
	const problems: string[] = []
	const card = page.locator(CARD).first()
	const heading = await reviewText(page, `${CARD} .sb-review-heading`)
	if (heading !== "Aftersun") problems.push(`heading reads "${heading}", want "Aftersun"`)
	const score = await reviewText(page, `${CARD} .sb-review-heading-score`)
	if (score !== "friends 4.0") problems.push(`heading score reads "${score}", want "friends 4.0"`)
	const friends = await page.locator(`${CARD} .sb-review-friend:visible`).count()
	if (friends !== 4) problems.push(`${friends} friend rows on screen, want 4`)
	const rate = card.getByRole("link", { name: "Rate on Letterboxd" }).first()
	const href = (await rate.count()) === 1 ? await rate.getAttribute("href") : null
	if (href !== "https://letterboxd.com/film/aftersun/")
		problems.push(`rating link is "${href}", want "https://letterboxd.com/film/aftersun/"`)
	return behaviourResult(checks, problems)
}

async function verifySignedOut(page: Page): Promise<BehaviourResult> {
	const checks = ["pill says no Letterboxd is linked", "Connect action beside it"]
	const problems: string[] = []
	const text = await reviewText(page, PILL)
	if (!text.includes("No Letterboxd linked")) problems.push(`pill reads "${text}", want "No Letterboxd linked"`)
	const connect = page.locator(".sb-review-pill").getByRole("button", { name: "Connect", exact: true })
	if ((await connect.count()) !== 1) problems.push("the pill has no Connect action")
	return behaviourResult(checks, problems)
}

export const CREDITS_SCENARIOS: ScenarioDefinition[] = [
	{
		id: "credits.prompt.collapsed",
		version: 1,
		scope: "credits",
		service: "netflix",
		description: "Netflix player at the credits: the review pill collapsed, with friends' faces and score.",
		tags: ["netflix", "credits", "pill", "friends"],
		viewports: ["desktop"],
		dependencies: DEPENDENCIES,
		open: { kind: "site", url: AFTERSUN },
		async assertReady(context) {
			await assertPrompt(context, ".sb-review-friends")
		},
		async captureTarget(): Promise<CaptureTarget> {
			return elementRegion(REVIEW, 24)
		},
		async verify({ page }) {
			return verifyCollapsed(page)
		},
	},
	{
		id: "credits.prompt.expanded",
		version: 1,
		scope: "credits",
		service: "netflix",
		description: "Netflix player at the credits: the review card open, with what friends thought of the film.",
		tags: ["netflix", "credits", "card", "expanded"],
		viewports: ["desktop"],
		dependencies: DEPENDENCIES,
		open: { kind: "site", url: AFTERSUN },
		async setup({ page }) {
			await waitForSeek(page)
			await waitForVisible(page.locator(".sb-review-friends"))
			await page.locator(REVIEW).getByRole("button", { name: "Show details" }).click()
			// the friends' ratings fold behind "See all 4 friends"
			const fold = page.locator(`${CARD} .sb-review-fold`)
			if (await fold.count()) await fold.click()
		},
		async assertReady(context) {
			await assertPrompt(context, ".sb-review-open .sb-review-card")
		},
		async captureTarget(): Promise<CaptureTarget> {
			return elementRegion(REVIEW, 24)
		},
		async verify({ page }) {
			return verifyExpanded(page)
		},
	},
	{
		id: "credits.prompt.signed-out",
		version: 1,
		scope: "credits",
		service: "netflix",
		description: "Netflix player at the credits, signed out: the pill asks you to link Letterboxd instead.",
		tags: ["netflix", "credits", "pill", "signed-out"],
		viewports: ["desktop"],
		dependencies: DEPENDENCIES,
		signedIn: false,
		open: { kind: "site", url: AFTERSUN },
		async assertReady(context) {
			await assertPrompt(context, ".sb-review-unlinked")
		},
		async captureTarget(): Promise<CaptureTarget> {
			return elementRegion(REVIEW, 24)
		},
		async verify({ page }) {
			return verifySignedOut(page)
		},
	},
]
