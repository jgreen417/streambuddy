// `npm run lab:verify` — the lab's end-to-end acceptance run. Headless, no live service, no account, no API key.
//
// It starts the real lab (panel server + extension build runner + development browser), drives the panel HTTP API the
// way the panel does, and inspects the open page through the lab's own session to prove the vertical slice: the
// Netflix fixture page draws its 27 badges and the existing card inspector opens with a real title. Then it proves
// the controls (ratings profile, viewport, badge settings, reload, rebuild, screenshot), Prime/Max coverage, honest
// handling of a missing captures directory, and finally that the panel page itself loads and lists the states.
//
// Exit code 0 only when every check passed. A screenshot of the Netflix inspector slice is kept under dev/.lab/shots.
import { chromium, type Page } from "@playwright/test"
import { existsSync } from "node:fs"
import { mkdir, rm, stat, writeFile } from "node:fs/promises"
import path from "node:path"
import { artSvg } from "../../e2e/visual/art"
import { SEEDS } from "../../e2e/visual/ratings"
import { Lab } from "./lab"
import type { InspectorReport, LabState, LabStatus, Shot } from "./model"

const CHECKS: { name: string; ok: boolean; detail?: string }[] = []
let failures = 0

function record(name: string, ok: boolean, detail?: string) {
	CHECKS.push({ name, ok, detail })
	const line = `${ok ? "PASS" : "FAIL"}  ${name}${detail ? ` — ${detail}` : ""}`
	if (ok) console.log(line)
	else {
		failures++
		console.error(line)
	}
}

async function check(name: string, run: () => Promise<string | void>) {
	try {
		const detail = await run()
		record(name, true, detail ?? undefined)
	} catch (error) {
		record(name, false, error instanceof Error ? error.message : String(error))
	}
}

function expect(condition: unknown, message: string): asserts condition {
	if (!condition) throw new Error(message)
}

type Mutation = { ok?: boolean; status?: LabStatus } & Partial<LabStatus>
type Api = (path: string, init?: { method?: string; body?: unknown }) => Promise<unknown>

function client(base: string): Api {
	return async (path, init = {}) => {
		const method = init.method ?? "GET"
		const body = method === "POST" ? (init.body ?? {}) : undefined
		const response = await fetch(new URL(path, base), {
			method,
			headers: body === undefined ? undefined : { "content-type": "application/json" },
			body: body === undefined ? undefined : JSON.stringify(body),
		})
		const text = await response.text()
		const data = text ? JSON.parse(text) : undefined
		if (!response.ok) throw new Error(`${path}: HTTP ${response.status} ${(data as { error?: string })?.error ?? text}`)
		return data
	}
}

const statusOf = (value: unknown) => ((value as Mutation)?.status ?? value) as LabStatus
const valueOf = <T>(value: unknown, key: string) => ((value as Record<string, T>)?.[key] ?? value) as T

async function waitFor(api: Api, predicate: (status: LabStatus) => boolean, what: string, timeoutMs = 120_000) {
	const deadline = Date.now() + timeoutMs
	let status: LabStatus | undefined
	while (Date.now() < deadline) {
		status = (await api("/api/status")) as LabStatus
		if (predicate(status)) return status
		await new Promise((resolve) => setTimeout(resolve, 400))
	}
	throw new Error(`timed out waiting for ${what}; last status: ${JSON.stringify(status)}`)
}

const ready = (status: LabStatus) => status.session.phase === "ready"
const badges = async (page: Page) => page.locator(".sb-card-rating").count()

/** A 1x1 PNG, so a synthetic capture also has the shot.png the panel shows beside a saved state. */
const PNG = Buffer.from(
	"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
	"base64",
)

/**
 * Writes a state in the e2e/sites capture format from the Netflix fixture page. This environment has no live captures
 * (the saved pages live in a private repository), so the capture-format path is proven against a capture produced by
 * the same format the real capture tool writes: page.html, resources.json + resources/, meta.json, images.json,
 * feeds.json, a probe report with card titles and the expected badge count.
 */
async function writeSyntheticCapture(root: string): Promise<string> {
	const dir = path.join(root, "netflix-browse")
	await rm(dir, { recursive: true, force: true })
	await mkdir(path.join(dir, "resources"), { recursive: true })
	const page = await (await import("node:fs/promises")).readFile("e2e/visual/fixtures/netflix.html", "utf8")
	const urls = [...new Set(page.match(/\/art\/[^"')\s]+/g) ?? [])]
	const resources: Record<string, { file: string; type: string }> = {}
	for (const [index, relative] of urls.entries()) {
		const url = new URL(relative, "https://www.netflix.com")
		const file = `art-${String(index).padStart(2, "0")}.svg`
		await writeFile(path.join(dir, "resources", file), artSvg(url))
		resources[url.href] = { file, type: "image/svg+xml" }
	}
	const meta = {
		state: "netflix-browse",
		service: "Netflix",
		url: "https://www.netflix.com/browse",
		viewport: { width: 1440, height: 900 },
	}
	const probe = {
		cards: Object.entries(SEEDS).map(([title, seed]) => ({
			title,
			mediaType: seed.source === "imdb" ? "tv" : "movie",
		})),
	}
	const files: Record<string, unknown> = {
		meta,
		images: {},
		resources,
		feeds: {},
		probe,
	}
	for (const [name, value] of Object.entries(files))
		await writeFile(path.join(dir, `${name}.json`), JSON.stringify(value, null, "\t"))
	await writeFile(path.join(dir, "badges.txt"), "27\n")
	await writeFile(path.join(dir, "shot.png"), PNG)
	await writeFile(path.join(dir, "page.html"), page)
	return dir
}

async function main() {
	// the "no captures configured" check below asserts the honest degraded state, so never inherit a developer's
	// captures directory from the environment
	delete process.env.SB_LAB_CAPTURES
	const extensionPresent = existsSync("e2e/.build/chrome/manifest.json")
	const lab = new Lab({
		headless: true,
		watch: false,
		skipBuild: extensionPresent,
		server: true,
		port: 0,
	})
	let panelBrowser: Awaited<ReturnType<typeof chromium.launch>> | undefined
	try {
		await lab.start()
		expect(lab.panelUrl, "the lab did not expose a panel URL")
		const api = client(lab.panelUrl)
		console.log(`lab panel: ${lab.panelUrl}\n`)

		// 1. the library and its fixture states ---------------------------------------------------------------
		let states: LabState[] = []
		await check("library lists the bundled fixture states", async () => {
			const listed = (await api("/api/states")) as { states: LabState[] }
			expect(Array.isArray(listed.states) && listed.states.length >= 4, `got ${JSON.stringify(listed).slice(0, 300)}`)
			states = listed.states
			const netflix = states.find((state) => state.id === "fixture-netflix-browse")
			expect(netflix, "no fixture-netflix-browse state")
			expect(netflix!.badges === 27, `Netflix browse expects 27 badges, got ${netflix!.badges}`)
			const prime = states.find((state) => state.id === "fixture-prime-storefront")
			const max = states.find((state) => state.id === "fixture-max-home")
			expect(prime?.badges === 14, `Prime expects 14 badges, got ${prime?.badges}`)
			expect(max?.badges === 9, `Max expects 9 badges, got ${max?.badges}`)
			return `${states.length} states, ids: ${states.map((state) => state.id).join(", ")}`
		})

		// 2. vertical slice: Netflix page, badges and the existing card inspector ------------------------------
		let page: Page | undefined
		let netflixBadgeTexts: string[] = []
		let classicBackdrop = "none"
		await check("Netflix fixture state opens ready with 27 badges", async () => {
			const opened = await api("/api/open", { method: "POST", body: { stateId: "fixture-netflix-browse" } })
			const status = statusOf(opened)
			expect(status.session.phase !== "error", status.session.error ?? "session failed to open")
			const settled = status.session.phase === "ready" ? status : await waitFor(api, ready, "Netflix session ready")
			page = lab.page() as Page
			expect(page, "lab.page() returned no page")
			expect(settled.session.badges === 27, `session reported ${settled.session.badges} badges`)
			const drawn = await badges(page!)
			expect(drawn === 27, `page drew ${drawn} badges, want 27`)
			expect(page!.url().startsWith("https://www.netflix.com/browse"), `page url ${page!.url()}`)
			netflixBadgeTexts = (await page!.locator(".sb-card-rating").allInnerTexts()).slice(0, 8)
			return `27 badges on ${new URL(page!.url()).host}`
		})

		await check("Netflix card inspector opens from the first badge", async () => {
			expect(page, "no open page")
			const badge = page!.locator(".sb-card-rating").first()
			await badge.scrollIntoViewIfNeeded()
			await badge.hover()
			const inspector = page!.locator("[data-sb-inspector]")
			await inspector.waitFor({ state: "visible", timeout: 10_000 })
			await inspector.locator(".sb-inspector").first().waitFor({ state: "visible", timeout: 5_000 })
			const title = (await inspector.locator(".sb-inspector .title").first().textContent())?.trim()
			expect(title, "the inspector opened without a title")
			const shot = (await api("/api/shot", { method: "POST" })) as Shot
			const shotFile = valueOf<Shot>(shot, "shot")
			await page!.keyboard.press("Escape")
			return `inspector title “${title}” · screenshot ${shotFile.file}`
		})

		await check("POST /api/inspect reports the inspector slice", async () => {
			const report = (await api("/api/inspect", { method: "POST" })) as InspectorReport
			expect(report.ok === true, report.message)
			expect(report.badgeCount === 27, `inspector check saw ${report.badgeCount} badges`)
			expect(Boolean(report.title), "inspector report has no title")
			return `“${report.title}”`
		})

		// 3. controls -------------------------------------------------------------------------------------------
		await check("ratings profile high re-seeds the badge ratings", async () => {
			await api("/api/profile", { method: "POST", body: { profile: "high" } })
			const status = await waitFor(api, ready, "high-profile session")
			expect(status.session.badges === 27, `session reported ${status.session.badges} badges`)
			page = lab.page() as Page
			const texts = (await page.locator(".sb-card-rating").allInnerTexts()).slice(0, 8)
			expect(texts.join("|") !== netflixBadgeTexts.join("|"), `badge text unchanged: ${texts.join(", ")}`)
			const clean = (list: string[]) =>
				list
					.map((text) => text.replaceAll("\n", " "))
					.slice(0, 3)
					.join(" | ")
			return `${clean(netflixBadgeTexts)} -> ${clean(texts)}`
		})

		await check("viewport tablet re-opens the page at 1024x768", async () => {
			await api("/api/viewport", { method: "POST", body: { viewport: { width: 1024, height: 768 } } })
			const status = await waitFor(api, ready, "tablet session")
			expect(status.session.badges === 27, `session reported ${status.session.badges} badges`)
			page = lab.page() as Page
			const size = page.viewportSize()
			expect(size?.width === 1024 && size?.height === 768, `viewport is ${JSON.stringify(size)}`)
			classicBackdrop = await page
				.locator(".sb-card-rating")
				.first()
				.evaluate((el) => getComputedStyle(el).backdropFilter)
			return "1024x768"
		})

		await check("badge style glass re-opens the page with Liquid Glass applied", async () => {
			await api("/api/settings", { method: "POST", body: { badgeStyle: "glass" } })
			const status = await waitFor(api, ready, "glass session")
			expect(status.session.badges === 27, `session reported ${status.session.badges} badges`)
			page = lab.page() as Page
			const drawn = await badges(page)
			expect(drawn === 27, `page drew ${drawn} badges`)
			const glassBackdrop = await page
				.locator(".sb-card-rating")
				.first()
				.evaluate((el) => getComputedStyle(el).backdropFilter)
			expect(glassBackdrop.includes("blur("), `glass badge has no backdrop blur: ${glassBackdrop}`)
			expect(glassBackdrop !== classicBackdrop, `badge compositing did not change: ${glassBackdrop}`)
			return `badge backdrop ${classicBackdrop} -> ${glassBackdrop}`
		})

		await check("reload page really reloads the document", async () => {
			page = lab.page() as Page
			await page.evaluate(() => {
				;(window as unknown as { __labVerifyReloadMarker?: number }).__labVerifyReloadMarker = 1
			})
			await api("/api/reload", { method: "POST" })
			const status = await waitFor(api, ready, "reloaded session")
			expect(status.session.badges === 27, `session reported ${status.session.badges} badges`)
			page = lab.page() as Page
			const marker = await page.evaluate(
				() => typeof (window as unknown as { __labVerifyReloadMarker?: number }).__labVerifyReloadMarker,
			)
			expect(marker === "undefined", "the reload kept the old document")
			return "27 badges, fresh document"
		})

		await check("screenshot is written and served", async () => {
			const shot = valueOf<Shot>(await api("/api/shot", { method: "POST" }), "shot")
			expect(shot?.file, "no screenshot file returned")
			const info = await stat(`dev/.lab/shots/${shot.file}`)
			expect(info.size > 10_000, `screenshot is only ${info.size} bytes`)
			const served = await fetch(new URL(`/api/shots/${encodeURIComponent(shot.file)}`, lab.panelUrl!))
			expect(served.ok, `screenshot not served: HTTP ${served.status}`)
			expect(served.headers.get("content-type")?.includes("image/png"), "screenshot is not image/png")
			return `${shot.file} (${Math.round(info.size / 1024)} KB)`
		})

		await check("extension rebuild reopens the session on the fresh build", async () => {
			const before = (await api("/api/status")) as LabStatus
			await api("/api/rebuild", { method: "POST" })
			const status = await waitFor(
				api,
				(value) =>
					value.session.phase === "ready" &&
					value.build.phase === "ready" &&
					value.build.finishedAt !== before.build.finishedAt,
				"rebuilt session",
			)
			expect(status.session.badges === 27, `session reported ${status.session.badges} badges after rebuild`)
			return `built at ${status.build.finishedAt}`
		})

		// 4. coverage beyond the slice -------------------------------------------------------------------------
		await check("Prime storefront fixture opens with 14 badges", async () => {
			await api("/api/open", { method: "POST", body: { stateId: "fixture-prime-storefront" } })
			const status = await waitFor(api, ready, "Prime session")
			expect(status.session.badges === 14, `session reported ${status.session.badges} badges`)
			page = lab.page() as Page
			expect((await badges(page)) === 14, "page badge count differs")
			return "14 badges"
		})

		await check("Max home fixture opens with 9 badges", async () => {
			await api("/api/open", { method: "POST", body: { stateId: "fixture-max-home" } })
			const status = await waitFor(api, ready, "Max session")
			expect(status.session.badges === 9, `session reported ${status.session.badges} badges`)
			page = lab.page() as Page
			expect((await badges(page)) === 9, "page badge count differs")
			return "9 badges"
		})

		await check("closing the session returns to idle", async () => {
			await api("/api/close", { method: "POST" })
			const status = (await api("/api/status")) as LabStatus
			expect(status.session.phase === "idle", `session is ${status.session.phase}`)
			return "idle"
		})

		// 5. honest degradation: no captures directory, unknown state, missing state shot ----------------------
		await check("no captures directory is reported honestly", async () => {
			const status = (await api("/api/status")) as LabStatus
			const listed = (await api("/api/states")) as { states: LabState[]; capturesDir?: string }
			expect(status.capturesDir === undefined, `capturesDir is ${status.capturesDir}`)
			expect(
				listed.states.every((state) => state.kind === "fixture"),
				"captured states appeared without a captures directory",
			)
			return `${listed.states.length} fixture states, no captures`
		})

		await check("unknown state and missing state shot are rejected", async () => {
			let rejected = false
			try {
				await api("/api/open", { method: "POST", body: { stateId: "nope" } })
			} catch {
				rejected = true
			}
			expect(rejected, "opening an unknown state did not fail")
			const shot = await fetch(new URL("/api/state-shot?id=fixture-netflix-browse", lab.panelUrl!))
			expect(shot.status === 404, `state-shot returned ${shot.status}`)
			return "unknown state 4xx, state-shot 404"
		})

		// 6. the panel page itself: loads, lists states, drives the same API -----------------------------------
		await check("control panel page loads, lists states and opens one", async () => {
			panelBrowser = await chromium.launch({ headless: true })
			const panelPage = await panelBrowser.newPage()
			await panelPage.goto(lab.panelUrl!)
			await panelPage.getByText("Visual Lab").first().waitFor({ state: "visible", timeout: 10_000 })
			const netflix = panelPage.locator('[data-state-id="fixture-netflix-browse"]').first()
			await netflix.waitFor({ state: "visible", timeout: 10_000 })
			const open = panelPage.locator('[data-action="open-state"]').first()
			await open.waitFor({ state: "visible", timeout: 10_000 })
			await netflix.click()
			await open.click()
			await waitFor(api, ready, "panel-driven session", 90_000)
			await api("/api/close", { method: "POST" })
			return "panel rendered and drove /api/open"
		})
	} finally {
		await panelBrowser?.close().catch(() => {})
		await lab.stop().catch(() => {})
	}

	// 7. the captured-state path: a state in the e2e/sites capture format opens through the saved-page replay ------
	await check("a captured page state opens through the e2e/sites replay path", async () => {
		const capturesDir = await writeSyntheticCapture("dev/.lab/verify-captures")
		const capturedLab = new Lab({ capturesDir, headless: true, watch: false, skipBuild: true, server: true, port: 0 })
		try {
			await capturedLab.start()
			expect(capturedLab.panelUrl, "captured-state lab has no panel URL")
			const capturedApi = client(capturedLab.panelUrl!)
			const listed = (await capturedApi("/api/states")) as { states: LabState[] }
			const state = listed.states.find((entry) => entry.kind === "capture")
			expect(state, "the synthetic capture was not listed")
			expect(state!.badges === 27, `capture expects 27 badges, library says ${state!.badges}`)
			await capturedApi("/api/open", { method: "POST", body: { stateId: state!.id } })
			const status = await waitFor(capturedApi, ready, "captured session")
			expect(status.session.badges === 27, `session reported ${status.session.badges} badges`)
			const capturedPage = capturedLab.page() as Page
			expect(capturedPage.url().startsWith("https://www.netflix.com/browse"), `page url ${capturedPage.url()}`)
			expect((await badges(capturedPage)) === 27, "capture page badge count differs")
			const report = (await capturedApi("/api/inspect", { method: "POST" })) as InspectorReport
			expect(report.ok === true, report.message)
			const shot = await fetch(new URL(`/api/state-shot?id=${encodeURIComponent(state!.id)}`, capturedLab.panelUrl!))
			expect(shot.ok, `capture shot not served: HTTP ${shot.status}`)
			await capturedApi("/api/close", { method: "POST" })
			return `synthetic ${capturesDir} · 27 badges · inspector “${report.title}”`
		} finally {
			await capturedLab.stop().catch(() => {})
		}
	})

	console.log(`\n${CHECKS.length - failures}/${CHECKS.length} checks passed`)
	if (failures) {
		console.error(`${failures} check(s) failed`)
		process.exitCode = 1
	}
}

await main()
