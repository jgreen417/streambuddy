// Playback overlay scenarios: the skip notices and the speed pill, driven on the real playback overlay bundle (no
// player fixture plays long enough to skip something, so the component's driver functions are called directly, as
// e2e/visual/overlay.visual.ts does). Component captures are labelled component mode by the pipeline.
import type { Page } from "@playwright/test"
import type { BehaviourResult, CaptureTarget, ScenarioDefinition } from "../model"
import { behaviourResult, elementRegion, textOf, waitForPageReady, waitForVisible, waitUntil } from "./helpers"

const DEPENDENCIES = [
	"src/playback/overlay.ts",
	"src/design/tokens.ts",
	"src/utils/page-feature-styles.ts",
	"e2e/design-review/components.ts",
]
const RATE = 1.5
const PRESETS = [0.75, 1, 1.25, 1.5, 1.75, 2]

type OverlayAction = { label: string; quiet?: boolean }
type OverlayDriver = {
	notice(text: string, actions: readonly OverlayAction[]): void
	speed(rate: number, presets: number[]): void
}

type NoticeState = { text: string; actions: readonly OverlayAction[] }

const NOTICES = {
	skipIntro: {
		text: "Skipped intro",
		actions: [{ label: "Undo" }, { label: "Stop skipping", quiet: true }],
	},
	skipCredits: { text: "Skipped credits", actions: [{ label: "Stop skipping", quiet: true }] },
	paused: { text: "Paused after 3 episodes in a row", actions: [{ label: "Keep watching" }] },
} satisfies Record<string, NoticeState>

/** The overlay exposes its driver functions on `window` once the bundled component has mounted. */
async function waitForOverlayDriver(page: Page): Promise<void> {
	await waitUntil(
		page,
		() => typeof (window as unknown as Partial<OverlayDriver>).notice === "function",
		"the overlay component driver",
	)
}

async function showNotice(page: Page, state: NoticeState): Promise<void> {
	await waitForOverlayDriver(page)
	await page.evaluate((payload) => (window as unknown as OverlayDriver).notice(payload.text, payload.actions), {
		text: state.text,
		actions: state.actions,
	})
}

async function setSpeed(page: Page): Promise<void> {
	await waitForOverlayDriver(page)
	await page.evaluate((payload) => (window as unknown as OverlayDriver).speed(payload.rate, payload.presets), {
		rate: RATE,
		presets: PRESETS,
	})
}

/** The notice fades in over its own transition; the capture starts once that is done. */
function noticeSettled(): boolean {
	const notice = document.querySelector("[data-streambuddy=player]")?.shadowRoot?.querySelector(".notice")
	return !!notice && getComputedStyle(notice).opacity === "1"
}

/** The pill only shows on hover or focus, so its fade-in is part of the state under test too. */
function speedOpenSettled(): boolean {
	const speed = document.querySelector("[data-streambuddy=player]")?.shadowRoot?.querySelector(".speed")
	return !!speed && getComputedStyle(speed).opacity === "1" && speed.classList.contains("open")
}

function speedClosedSettled(): boolean {
	const speed = document.querySelector("[data-streambuddy=player]")?.shadowRoot?.querySelector(".speed")
	return !!speed && getComputedStyle(speed).opacity === "1" && !speed.classList.contains("open")
}

async function assertNoticeReady(page: Page): Promise<void> {
	await waitForPageReady(page)
	await waitForVisible(page.locator(".notice.show"))
	await waitUntil(page, noticeSettled, "the notice to fade in")
}

async function assertSpeedReady(page: Page, open: boolean): Promise<void> {
	await waitForPageReady(page)
	await waitForVisible(page.locator(open ? ".speed.open" : ".speed"))
	await waitUntil(page, open ? speedOpenSettled : speedClosedSettled, "the speed pill to fade in")
}

async function verifyNotice(page: Page, expected: NoticeState): Promise<BehaviourResult> {
	const notice = page.locator(".notice.show")
	const expectedActions = expected.actions.map((action) => action.label)
	const expectedQuiet = expected.actions.filter((action) => action.quiet).length
	const checks = ["notice text", "visible action buttons", "quiet actions styled as quiet"]
	const problems: string[] = []
	if ((await notice.count()) === 0) return behaviourResult(checks, ["no notice on screen"])
	const text = await textOf(notice.locator(".text"))
	if (text !== expected.text) problems.push(`notice reads "${text}", want "${expected.text}"`)
	const actions = (await notice.locator("button").allTextContents()).map((label) => label.trim())
	if (actions.join(", ") !== expectedActions.join(", "))
		problems.push(`notice actions are [${actions.join(", ")}], want [${expectedActions.join(", ")}]`)
	const quiet = await notice.locator("button.quiet").count()
	if (quiet !== expectedQuiet) problems.push(`${quiet} quiet actions, want ${expectedQuiet}`)
	return behaviourResult(checks, problems)
}

async function verifySpeed(page: Page, open: boolean): Promise<BehaviourResult> {
	const speed = page.locator(".speed")
	const checks = [open ? "presets open" : "presets closed", `current speed reads ${RATE}×`, "pressed preset"]
	const problems: string[] = []
	const className = (await speed.getAttribute("class")) ?? ""
	const isOpen = className.split(/\s+/).includes("open")
	if (isOpen !== open) problems.push(`speed pill is ${isOpen ? "open" : "closed"}, want ${open ? "open" : "closed"}`)
	const display = await speed.locator(".presets").evaluate((presets) => getComputedStyle(presets).display)
	if ((display === "none") === open)
		problems.push(`presets display is "${display}" with the pill ${open ? "open" : "closed"}`)
	const value = ((await speed.locator(".value").textContent()) ?? "").trim()
	if (value !== `${RATE}×`) problems.push(`speed value reads "${value}", want "${RATE}×"`)
	if (open) {
		const pressed = speed.locator('.presets button[aria-pressed="true"]')
		const pressedCount = await pressed.count()
		if (pressedCount !== 1) problems.push(`${pressedCount} pressed presets, want 1`)
		else {
			const pressedLabel = ((await pressed.textContent()) ?? "").trim()
			if (pressedLabel !== `${RATE}×`) problems.push(`pressed preset is "${pressedLabel}", want "${RATE}×"`)
		}
		const expanded = await speed.locator(".value").getAttribute("aria-expanded")
		if (expanded !== "true") problems.push(`speed toggle aria-expanded is "${expanded}", want "true"`)
	}
	return behaviourResult(checks, problems)
}

function noticeScenario(options: {
	id: string
	description: string
	tags: string[]
	state: NoticeState
	hoverAction?: string
}): ScenarioDefinition {
	return {
		id: options.id,
		version: 1,
		scope: "playback",
		service: "chrome",
		description: options.description,
		tags: options.tags,
		viewports: ["desktop"],
		dependencies: DEPENDENCIES,
		open: { kind: "component", component: "overlay" },
		async setup({ page }) {
			await showNotice(page, options.state)
			if (options.hoverAction) {
				await page.locator(".notice.show").getByRole("button", { name: options.hoverAction }).hover()
			}
		},
		async assertReady({ page }) {
			await assertNoticeReady(page)
		},
		async captureTarget(): Promise<CaptureTarget> {
			return elementRegion(".notice", 24)
		},
		async verify({ page }) {
			return verifyNotice(page, options.state)
		},
	}
}

function speedScenario(options: {
	id: string
	description: string
	tags: string[]
	open: boolean
}): ScenarioDefinition {
	return {
		id: options.id,
		version: 1,
		scope: "playback",
		service: "chrome",
		description: options.description,
		tags: options.tags,
		viewports: ["desktop"],
		dependencies: DEPENDENCIES,
		open: { kind: "component", component: "overlay" },
		async setup({ page }) {
			await setSpeed(page)
			if (options.open) await page.locator(".speed .value").click()
			else await page.locator(".speed").hover()
		},
		async assertReady({ page }) {
			await assertSpeedReady(page, options.open)
		},
		async captureTarget(): Promise<CaptureTarget> {
			// open presets may grow out of the pill's resting box, so the capture covers both
			return options.open
				? { kind: "element-union", selectors: [".speed", ".speed .presets"], margins: 16 }
				: elementRegion(".speed", 16)
		},
		async verify({ page }) {
			return verifySpeed(page, options.open)
		},
	}
}

export const PLAYBACK_SCENARIOS: ScenarioDefinition[] = [
	noticeScenario({
		id: "playback.notice.skip-intro",
		description: "Player overlay: the skip-intro notice with its Undo and quiet Stop skipping actions.",
		tags: ["overlay", "notice", "skip-intro"],
		state: NOTICES.skipIntro,
	}),
	noticeScenario({
		id: "playback.notice.skip-credits",
		description: "Player overlay: the skip-credits notice with its quiet Stop skipping action.",
		tags: ["overlay", "notice", "skip-credits"],
		state: NOTICES.skipCredits,
	}),
	noticeScenario({
		id: "playback.notice.paused",
		description: "Player overlay: the autoplay-pause notice with its Keep watching action.",
		tags: ["overlay", "notice", "paused"],
		state: NOTICES.paused,
	}),
	noticeScenario({
		id: "playback.notice.undo",
		description: "Player overlay: the skip-intro notice with the Undo action hovered, as a viewer reaches for it.",
		tags: ["overlay", "notice", "undo"],
		state: NOTICES.skipIntro,
		hoverAction: "Undo",
	}),
	speedScenario({
		id: "playback.speed.closed",
		description: "Player overlay: the speed pill closed, showing the current speed only.",
		tags: ["overlay", "speed", "closed"],
		open: false,
	}),
	speedScenario({
		id: "playback.speed.open",
		description: "Player overlay: the speed pill open with its preset row and the current speed pressed.",
		tags: ["overlay", "speed", "open"],
		open: true,
	}),
]
