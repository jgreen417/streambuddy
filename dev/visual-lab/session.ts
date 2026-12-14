// The development browser. Opens one saved page state in Chromium with the real built extension, routed entirely to
// local copies (no live service requests), with the extension's storage seeded with fictional ratings and the
// developer's settings. Screenshots and the card-inspector check live here too.
//
// The browser machinery itself is the existing visual harness and saved-page replay: this module only decides which
// route, seeds and viewport a state needs, and drives the page. It is not a second harness.
import type { BrowserContext, Page } from "@playwright/test"
import { readFile, rm } from "node:fs/promises"
import path from "node:path"
import { routeRecording } from "../../e2e/sites/record"
import { loadCapture, routeCapture, type Capture } from "../../e2e/sites/replay"
import type { ProbeReport } from "../../e2e/sites/probe"
import { putInState } from "../../e2e/sites/steps"
import { handle, launch, loaded, settle, type OpenOptions } from "../../e2e/visual/harness"
import { SEEDS, seedsFor, type Seed } from "../../e2e/visual/ratings"
import {
	type InspectorReport,
	type LabSettings,
	type LabState,
	type RatingsProfile,
	type SessionApi,
	type SessionConfig,
	type SessionStatus,
	type Viewport,
} from "./model"
import { applyProfile } from "./profiles"

// the extension's own sync settings this tool can drive; the rest keep the extension's defaults
function settingsFor(settings: LabSettings): OpenOptions["settings"] {
	return {
		General: {
			badgeStyle: settings.badgeStyle,
			friendsStyle: settings.friendsStyle,
			ratingSources: settings.ratingSources,
		},
	}
}

type CaptureMeta = Capture["meta"] & { language?: string; timeZone?: string; userAgent?: string }

type OpenRun = {
	context: BrowserContext
	profileDir: string
	page: Page
	/** True when the site's own code runs from the state's recording rather than a frozen copy. */
	interactive: boolean
}

// a launch whose first page fails to load is closed here, since the session only learns of it once this returns
async function firstPage(context: BrowserContext, profileDir: string, url: string): Promise<Page> {
	try {
		const page = await context.newPage()
		await page.goto(url)
		return page
	} catch (error) {
		await context.close().catch(() => {})
		await rm(profileDir, { recursive: true, force: true }).catch(() => {})
		throw error
	}
}

async function readJson<T>(file: string): Promise<T | undefined> {
	try {
		return JSON.parse(await readFile(file, "utf8")) as T
	} catch {
		return undefined
	}
}

/** Titles a captured page was probed for, so fictional ratings cover titles the fixtures' seed table cannot know. */
async function capturedSeeds(capture: Capture): Promise<Record<string, Seed>> {
	const probe = await readJson<ProbeReport>(path.join(capture.dir, "probe.json"))
	const titled = (probe?.cards ?? []).flatMap((card) =>
		card.title ? [{ title: card.title, mediaType: card.mediaType }] : [],
	)
	return seedsFor(titled)
}

export class DevSession implements SessionApi {
	private run: OpenRun | undefined
	private currentState: LabState | undefined
	private config: SessionConfig | undefined
	private readonly headless: boolean
	private latest: SessionStatus = { phase: "idle", badges: 0 }

	constructor(options: { headless?: boolean } = {}) {
		this.headless = options.headless ?? false
	}

	status(): SessionStatus {
		return { ...this.latest }
	}

	page(): Page | undefined {
		return this.run?.page
	}

	async open(state: LabState, config: SessionConfig): Promise<void> {
		await this.close()
		this.currentState = state
		this.config = { ...config }
		this.latest = { phase: "opening", stateId: state.id, url: state.url, badges: 0 }
		try {
			this.run =
				state.kind === "fixture" ? await this.launchFixture(state, config) : await this.launchCapture(state, config)
			const badges = await this.waitForBadges(state)
			this.latest = { phase: "ready", stateId: state.id, url: state.url, badges }
		} catch (error) {
			await this.close()
			const message = error instanceof Error ? error.message : String(error)
			this.latest = { phase: "error", stateId: state.id, url: state.url, badges: 0, error: message }
			throw error
		}
	}

	private async launchFixture(state: LabState, config: SessionConfig): Promise<OpenRun> {
		const options: OpenOptions = {
			settings: settingsFor(config.settings),
			signedIn: config.settings.signedIn,
			seeds: applyProfile(SEEDS, config.profile),
			viewport: config.viewport,
			headless: this.headless,
		}
		const { context, profileDir } = await launch(options)
		const page = await firstPage(context, profileDir, state.url)
		return { context, profileDir, page, interactive: false }
	}

	private async launchCapture(state: LabState, config: SessionConfig): Promise<OpenRun> {
		if (!state.captureDir) throw new Error(`${state.name} has no capture directory`)
		const capture = await loadCapture(state.captureDir)
		const meta = capture.meta as CaptureMeta
		const interactive = config.interactive && state.interactive
		const options: OpenOptions = {
			settings: settingsFor(config.settings),
			signedIn: config.settings.signedIn,
			seeds: applyProfile(await capturedSeeds(capture), config.profile),
			viewport: config.viewport,
			headless: this.headless,
			route: (context) => (interactive ? routeRecording(context, capture.dir, handle) : routeCapture(context, capture)),
			// the site's own code picks its language, region and layout from these, and the recording holds that path
			browser: interactive
				? { locale: meta.language, timezoneId: meta.timeZone, userAgent: meta.userAgent }
				: undefined,
		}
		const { context, profileDir } = await launch(options)
		const page = await firstPage(
			context,
			profileDir,
			interactive ? (capture.live?.url ?? capture.meta.url) : capture.meta.url,
		)
		return { context, profileDir, page, interactive }
	}

	private async waitForBadges(state: LabState): Promise<number> {
		const page = this.run!.page
		if (state.kind === "fixture" && state.badges !== undefined) {
			await settle(page, state.badges)
			return page.locator(".sb-card-rating").count()
		}
		if (state.kind === "capture" && !this.run!.interactive) {
			const capture = await loadCapture(state.captureDir!)
			const meta = capture.meta as CaptureMeta & { click?: string | null; fill?: unknown; hover?: string | null }
			// a frozen copy gets back the scroll, click and hover it was saved with
			await putInState(
				page,
				{
					seekFromEnd: null,
					scroll: null,
					click: meta.click ?? null,
					fill: (meta.fill as never) ?? null,
					hover: meta.hover ?? null,
					wait: 0,
				},
				true,
			)
		}
		// Some titles only resolve after a lookup and a rejected page can draw none, so read the count until it
		// settles (a positive steady count), up to 15s, as e2e/visual/captured.visual.ts does for saved pages.
		let previous = -1
		let stable = 0
		for (let attempt = 0; attempt < 22; attempt++) {
			const count = await page.locator(".sb-card-rating").count()
			stable = count === previous && count > 0 ? stable + 1 : count === previous ? stable : 0
			previous = count
			if (stable >= 2) break
			await page.waitForTimeout(700)
		}
		await loaded(page)
		if (state.badges !== undefined && previous !== state.badges) {
			throw new Error(`expected ${state.badges} badges on ${state.name}, drew ${previous}`)
		}
		return previous
	}

	async close(): Promise<void> {
		const run = this.run
		this.run = undefined
		this.currentState = undefined
		this.config = undefined
		this.latest = { phase: "idle", badges: 0 }
		if (!run) return
		await run.context.close().catch(() => {})
		await rm(run.profileDir, { recursive: true, force: true }).catch(() => {})
	}

	async reload(): Promise<void> {
		if (!this.currentState || !this.config) return
		await this.open(this.currentState, this.config)
	}

	async setViewport(viewport: Viewport): Promise<void> {
		if (!this.config) return
		this.config = { ...this.config, viewport }
		await this.reload()
	}

	async setProfile(profile: RatingsProfile): Promise<void> {
		if (!this.config) return
		this.config = { ...this.config, profile }
		await this.reload()
	}

	async setSettings(settings: Partial<LabSettings>): Promise<void> {
		if (!this.config) return
		this.config = { ...this.config, settings: { ...this.config.settings, ...settings } }
		await this.reload()
	}

	/** Opens the card inspector for a badge by hovering it, as a developer would; focus is the fallback. */
	private async openInspector(
		badge: import("@playwright/test").Locator,
		inspector: import("@playwright/test").Locator,
	): Promise<void> {
		// the pointer may already be resting on the badge from an earlier check, which fires no new pointerenter
		await this.run!.page.mouse.move(4, 4)
		await this.run!.page.waitForTimeout(150)
		await badge.hover()
		try {
			await inspector.waitFor({ state: "visible", timeout: 6_000 })
			return
		} catch {
			// a badge can be opened from the keyboard too; that path opens it deterministically
			await badge.focus()
			await inspector.waitFor({ state: "visible", timeout: 5_000 })
		}
	}

	async checkInspector(): Promise<InspectorReport> {
		const page = this.run?.page
		if (!page) return { ok: false, badgeCount: 0, message: "no page is open" }
		const badgeCount = await page.locator(".sb-card-rating").count()
		if (!badgeCount) return { ok: false, badgeCount, message: "this page has no rating badges to inspect" }
		const badge = page.locator(".sb-card-rating").first()
		const inspector = page.locator("[data-sb-inspector]")
		try {
			await this.openInspector(badge, inspector)
			await inspector.locator(".sb-inspector").first().waitFor({ state: "visible", timeout: 5_000 })
			const title = (await inspector.locator(".sb-inspector .title").first().textContent())?.trim()
			const report: InspectorReport = {
				ok: true,
				title,
				badgeCount,
				message: title ? `inspector opened for “${title}”` : "inspector opened",
			}
			await page.keyboard.press("Escape")
			this.latest = { ...this.latest, inspector: report }
			return report
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error)
			const report: InspectorReport = { ok: false, badgeCount, message: `inspector did not open: ${message}` }
			this.latest = { ...this.latest, inspector: report }
			return report
		}
	}

	async screenshot(file: string): Promise<void> {
		const page = this.run?.page
		if (!page) throw new Error("no page is open")
		await page.screenshot({ path: file, animations: "disabled" })
	}

	async stop(): Promise<void> {
		await this.close()
		this.latest = { phase: "idle", badges: 0 }
	}
}

export function createSession(options: { headless?: boolean } = {}): DevSession {
	return new DevSession(options)
}
