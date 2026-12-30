// Episode scenarios: the IMDb rating chips beside each episode on Netflix's title page. Each chip sits on the title
// row just left of the episode's duration, so it must line up with it at every window width, mark the season's best
// episode once, and leave an episode IMDb has no rating for unpilled.
import type { Page } from "@playwright/test"
import type { BehaviourResult, CaptureTarget, ScenarioDefinition, ViewportName } from "../model"
import { behaviourResult, elementRegion, waitForCount, waitForPageReady, waitUntil } from "./helpers"

const TITLE_URL = "https://www.netflix.com/title/80057281"
const CHIP = ".sb-episode-rating"
const CARD = '[data-uia="titleCard--container"]'
const EPISODE_COUNT = 4
const CHIP_COUNT = 3
const BEST_SCORE = "8.9"
const DEPENDENCIES = [
	"e2e/visual/fixtures/netflix-title.html",
	"src/utils/page-features.ts",
	"src/content-script/sites/netflix.ts",
]

/** The visual-suite rule for the chips: each one ends 14px left of its episode's duration, centred on its line. */
function chipsLineUp(): boolean {
	const chips = Array.from(document.querySelectorAll<HTMLElement>(".sb-episode-rating"))
	if (chips.length !== 3) return false
	return chips.every((chip) => {
		const card = chip.closest<HTMLElement>('[data-uia="titleCard--container"]')
		const duration = card?.querySelector<HTMLElement>(".duration")
		if (!card || !duration) return false
		const cardBox = card.getBoundingClientRect()
		const durationBox = duration.getBoundingClientRect()
		const box = chip.getBoundingClientRect()
		return (
			box.left >= cardBox.left - 0.5 &&
			Math.abs(box.right + 14 - durationBox.left) <= 1 &&
			Math.abs(box.top + box.height / 2 - (durationBox.top + durationBox.height / 2)) <= 1
		)
	})
}

function chipAlignmentProblems(): string[] {
	const problems: string[] = []
	for (const chip of Array.from(document.querySelectorAll<HTMLElement>(".sb-episode-rating"))) {
		const label = (chip.getAttribute("aria-label") ?? chip.textContent ?? "chip").split(",")[0] ?? "chip"
		const card = chip.closest<HTMLElement>('[data-uia="titleCard--container"]')
		const duration = card?.querySelector<HTMLElement>(".duration")
		if (!card || !duration) {
			problems.push(`${label}: no episode card or duration to line up with`)
			continue
		}
		const cardBox = card.getBoundingClientRect()
		const durationBox = duration.getBoundingClientRect()
		const box = chip.getBoundingClientRect()
		if (box.right > cardBox.right + 0.5) problems.push(`${label}: chip ends past its episode card`)
		if (box.left < cardBox.left - 0.5) problems.push(`${label}: chip starts past its episode card's left edge`)
		if (Math.abs(box.right + 14 - durationBox.left) > 1)
			problems.push(
				`${label}: chip right edge ${box.right.toFixed(1)} is not 14px left of the duration's ${durationBox.left.toFixed(1)}`,
			)
		if (Math.abs(box.top + box.height / 2 - (durationBox.top + durationBox.height / 2)) > 1)
			problems.push(`${label}: chip is not centred on the duration's line`)
	}
	return problems
}

function chipOverlapProblems(): string[] {
	const boxes = Array.from(document.querySelectorAll<HTMLElement>(".sb-episode-rating")).map((chip) => ({
		label: (chip.getAttribute("aria-label") ?? chip.textContent ?? "chip").split(",")[0] ?? "chip",
		box: chip.getBoundingClientRect(),
	}))
	const problems: string[] = []
	for (let i = 0; i < boxes.length; i++)
		for (let j = i + 1; j < boxes.length; j++) {
			const a = boxes[i].box
			const b = boxes[j].box
			const overlap = a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom
			if (overlap) problems.push(`${boxes[i].label} and ${boxes[j].label} overlap`)
		}
	return problems
}

async function assertEpisodeChips(page: Page): Promise<void> {
	await waitForPageReady(page)
	await waitForCount(page.locator(CHIP), CHIP_COUNT)
	// the chips settle on the next tick once the page font has loaded and widened them
	await waitUntil(page, chipsLineUp, "episode chips to line up with their durations")
}

async function verifyEpisodeChips(page: Page): Promise<BehaviourResult> {
	const count = await page.locator(CHIP).count()
	const best = page.locator(`${CHIP}[data-best="true"]`)
	const bestCount = await best.count()
	const checks = [
		`${CHIP_COUNT} episode chips`,
		"one best-episode marker on the top score",
		"chips line up with their durations",
		"chips clear of each other",
	]
	const problems: string[] = []
	if (count !== CHIP_COUNT) problems.push(`expected ${CHIP_COUNT} episode chips, saw ${count}`)
	if (bestCount !== 1) problems.push(`expected 1 best-episode marker, saw ${bestCount}`)
	else {
		const score = ((await best.locator(".sb-episode-score").textContent()) ?? "").trim()
		if (score !== BEST_SCORE) problems.push(`best-episode marker on ${score}, want ${BEST_SCORE}`)
	}
	problems.push(...(await page.evaluate(chipAlignmentProblems)))
	problems.push(...(await page.evaluate(chipOverlapProblems)))
	return behaviourResult(checks, problems)
}

function chipsScenario(options: {
	id: string
	viewport: ViewportName
	description: string
	tags: string[]
}): ScenarioDefinition {
	return {
		id: options.id,
		version: 1,
		scope: "episodes",
		service: "netflix",
		description: options.description,
		tags: options.tags,
		viewports: [options.viewport],
		dependencies: DEPENDENCIES,
		open: { kind: "site", url: TITLE_URL },
		async assertReady({ page }) {
			await assertEpisodeChips(page)
		},
		async captureTarget(): Promise<CaptureTarget> {
			return elementRegion('[data-uia="episode-selector"]', 16)
		},
		async verify({ page }) {
			return verifyEpisodeChips(page)
		},
	}
}

/** The fixture has one episode IMDb has no rating for (Chapter Three): it keeps its card, without a chip. */
const missingRatingScenario: ScenarioDefinition = {
	id: "netflix.episodes.missing-rating",
	version: 1,
	scope: "episodes",
	service: "netflix",
	description: "Netflix title page: an episode IMDb has no rating for keeps its card, without a chip.",
	tags: ["netflix", "episodes", "missing-rating"],
	viewports: ["desktop"],
	dependencies: DEPENDENCIES,
	open: { kind: "site", url: TITLE_URL },
	async assertReady({ page }) {
		await assertEpisodeChips(page)
	},
	async captureTarget(): Promise<CaptureTarget> {
		return elementRegion('[data-uia="episode-selector"]', 16)
	},
	async verify({ page }) {
		const rows = await page.locator(CARD).evaluateAll((cards) =>
			cards.map((card) => ({
				hasChip: Boolean(card.querySelector(".sb-episode-rating")),
				hasDuration: Boolean(card.querySelector(".duration")),
			})),
		)
		const checks = [`${EPISODE_COUNT} episode cards`, `${CHIP_COUNT} chips, with the unrated episode left unpilled`]
		const problems: string[] = []
		if (rows.length !== EPISODE_COUNT) problems.push(`expected ${EPISODE_COUNT} episode cards, saw ${rows.length}`)
		const missing = rows.flatMap((row, index) => (row.hasChip ? [] : [index]))
		if (missing.length !== 1) problems.push(`expected exactly one unrated episode, saw ${missing.length}`)
		else if (missing[0] !== 2) problems.push(`the unrated episode is card ${missing[0] + 1}, want card 3`)
		if (rows.some((row) => !row.hasDuration))
			problems.push("an episode card has no duration for its chip to line up with")
		return behaviourResult(checks, problems)
	},
}

export const EPISODES_SCENARIOS: ScenarioDefinition[] = [
	chipsScenario({
		id: "netflix.episodes.chips.desktop",
		viewport: "desktop",
		description: "Netflix title page at desktop width: the episode chips line up with the durations.",
		tags: ["netflix", "episodes", "chips", "desktop"],
	}),
	chipsScenario({
		id: "netflix.episodes.chips.narrow",
		viewport: "narrow",
		description: "Netflix title page at a narrow window: the episode chips still line up with the durations.",
		tags: ["netflix", "episodes", "chips", "narrow"],
	}),
	chipsScenario({
		id: "netflix.episodes.chips.ultrawide",
		viewport: "ultrawide",
		description: "Netflix title page at ultrawide width: the episode chips still line up with the durations.",
		tags: ["netflix", "episodes", "chips", "ultrawide"],
	}),
	missingRatingScenario,
]
