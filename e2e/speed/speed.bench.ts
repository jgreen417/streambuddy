import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import path from "node:path"
import type { Page } from "@playwright/test"
import { expect, launch, test } from "../visual/harness"
import { loadCapture, routeCapture } from "../sites/replay"
import { createStub, STUB_HOSTS, type Logged } from "./stub"

// How fast badges appear on saved home and search pages of each service, with an empty rating cache (a first visit)
// and again after a reload (a repeat visit), and how long the hover card takes to fill in its other scores.
// npm run speed:score; see e2e/speed/README.md.
const PAGES = (
	process.env.SPEED_PAGES ??
	"netflix-browse,netflix-search,prime-home,max-home,max-search,disney-home,crunchyroll-home,tubi-home"
).split(",")
const SITES_DIR = path.resolve(process.env.SITES_DIR ?? "e2e/.sites-fixtures/captures")
const RUNS = Number(process.env.SPEED_RUNS ?? 3)
// SPEED_OUT keeps another build's run apart (SPEED_EXTENSION: that build's unpacked folder) to compare against
const OUT = path.resolve(process.env.SPEED_OUT ?? "e2e/.results/speed")

type Badge = { t: number; inView: boolean }
type Visit = { first: number; t50: number; t90: number; last: number; badges: number; inView: number; allT90: number }
type Hover = { open: number; full: number; cells: number }
type Run = {
	cold: Visit
	warm: Visit
	late: Visit
	hover: Hover[]
	requests: Record<string, number>
	peak: Record<string, number>
}

// timestamps (epoch ms) of every badge the extension adds, and whether it sits in the window once things settle
function recordBadges() {
	const seen = new WeakSet<Element>()
	const times: { t: number; el: Element }[] = []
	Object.assign(globalThis, { __sbBadges: times })
	new MutationObserver(() => {
		for (const el of Array.from(document.querySelectorAll(".sb-card-rating")))
			if (!seen.has(el)) {
				seen.add(el)
				times.push({ t: performance.timeOrigin + performance.now(), el })
			}
	}).observe(document, { childList: true, subtree: true })
	// a live site draws its rows with its own scripts, after the page has loaded: the cards are taken out once the
	// page is parsed and put back 1.5 s later, and that visit is timed from then
	if (sessionStorage.getItem("sbLate") !== "1") return
	sessionStorage.removeItem("sbLate")
	document.addEventListener("DOMContentLoaded", () => {
		const rows = document.createDocumentFragment()
		rows.append(...Array.from(document.body.children))
		setTimeout(() => {
			Object.assign(globalThis, { __sbShown: performance.timeOrigin + performance.now() })
			document.body.append(rows)
		}, 1500)
	})
}

async function badgesSettled(page: Page) {
	let last = -1
	let stableSince = Date.now()
	const deadline = Date.now() + 30_000
	while (Date.now() < deadline) {
		const count = await page.locator(".sb-card-rating").count()
		if (count !== last) {
			last = count
			stableSince = Date.now()
		} else if (Date.now() - stableSince > 2500) break
		await page.waitForTimeout(250)
	}
	const start = await page.evaluate(
		() => (globalThis as unknown as { __sbShown?: number }).__sbShown ?? performance.timeOrigin,
	)
	const badges: Badge[] = await page.evaluate(() =>
		(globalThis as unknown as { __sbBadges: { t: number; el: Element }[] }).__sbBadges
			.filter(({ el }) => el.isConnected)
			.map(({ t, el }) => {
				const box = el.getBoundingClientRect()
				const inView = !!box.width && box.bottom > 0 && box.right > 0 && box.top < innerHeight && box.left < innerWidth
				return { t, inView }
			}),
	)
	return summarise(badges, start)
}

function summarise(badges: Badge[], start: number): Visit {
	const sorted = (list: Badge[]) => list.map((badge) => badge.t - start).sort((a, b) => a - b)
	const times = sorted(badges.filter((badge) => badge.inView))
	const all = sorted(badges)
	const pick = (list: number[], share: number) =>
		Math.round(list[Math.max(0, Math.ceil(list.length * share) - 1)] ?? Number.NaN)
	const at = (share: number) => pick(times, share)
	return {
		first: at(0),
		t50: at(0.5),
		t90: at(0.9),
		last: at(1),
		badges: badges.length,
		inView: times.length,
		// every badge the first pass drew, including the screen below and to the right that's looked up ahead
		allT90: pick(all, 0.9),
	}
}

// hover a badge on screen and time the card: when it opens, and when its last score arrives
async function hoverCard(page: Page, index: number): Promise<Hover | null> {
	const badge = page.locator(".sb-card-rating").nth(index)
	await page.mouse.move(1, 1)
	await page.waitForTimeout(400)
	const box = await badge.boundingBox()
	if (!box) return null
	await page.evaluate(() => {
		const marks = { enter: 0, frames: [] as { t: number; open: boolean; cells: number }[] }
		Object.assign(globalThis, { __sbHover: marks })
		const tick = () => {
			const shadow = document.querySelector("[data-sb-inspector]")?.shadowRoot
			marks.frames.push({
				t: performance.now(),
				open: !!shadow?.querySelector(".sb-inspector"),
				cells: shadow?.querySelectorAll(".scores .cell").length ?? 0,
			})
			if (marks.frames.length < 600) requestAnimationFrame(tick)
		}
		marks.enter = performance.now()
		requestAnimationFrame(tick)
	})
	await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
	await page.waitForTimeout(3500)
	const marks = await page.evaluate(
		() =>
			(globalThis as unknown as { __sbHover: { enter: number; frames: { t: number; open: boolean; cells: number }[] } })
				.__sbHover,
	)
	const opened = marks.frames.find((frame) => frame.open)
	if (!opened) return null
	const cells = marks.frames.at(-1)!.cells
	const full = marks.frames.find((frame) => frame.cells === cells && frame.open)!
	return { open: Math.round(opened.t - marks.enter), full: Math.round(full.t - marks.enter), cells }
}

function perHost(log: Logged[]) {
	const requests: Record<string, number> = {}
	const peak: Record<string, number> = {}
	for (const entry of log) requests[entry.host] = (requests[entry.host] ?? 0) + 1
	for (const host of Object.keys(requests)) {
		const edges = log
			.filter((entry) => entry.host === host)
			.flatMap((entry) => [
				[entry.start, 1],
				[entry.end, -1],
			])
			.sort((a, b) => a[0] - b[0] || a[1] - b[1])
		let open = 0
		for (const [, step] of edges) peak[host] = Math.max(peak[host] ?? 0, (open += step))
	}
	return { requests, peak }
}

for (const name of PAGES)
	test(`speed: ${name}`, async () => {
		test.setTimeout(240_000)
		const capture = await loadCapture(path.join(SITES_DIR, name))
		const runs: Run[] = []
		for (let run = 0; run < RUNS; run++) {
			const stub = createStub(() => Date.now())
			const { context } = await launch({
				// a new viewer: the built-in TMDb key, no Letterboxd account, nothing cached
				signedIn: true,
				noLetterboxd: true,
				local: { DBCache: {} },
				extensionDir: process.env.SPEED_EXTENSION ? path.resolve(process.env.SPEED_EXTENSION) : undefined,
				viewport: capture.meta.viewport,
				route: async (context) => {
					await routeCapture(context, capture)
					await context.route(STUB_HOSTS, stub.handle)
				},
			})
			const page = await context.newPage()
			await page.addInitScript(recordBadges)
			await page.goto(capture.meta.url)
			const cold = await badgesSettled(page)
			const traffic = perHost(stub.log)
			// the cache is saved a few seconds after the last lookup
			await page.waitForTimeout(3500)
			await page.reload()
			const warm = await badgesSettled(page)
			await page.evaluate(() => sessionStorage.setItem("sbLate", "1"))
			await page.reload()
			const late = await badgesSettled(page)
			const hover: Hover[] = []
			// hover cards for three titles the page hasn't opened yet; a reload forgets the card's own scores
			await page.reload()
			await badgesSettled(page)
			const onScreen = await page.evaluate(() =>
				Array.from(document.querySelectorAll(".sb-card-rating")).flatMap((el, i) => {
					const box = el.getBoundingClientRect()
					const inside = box.width && box.top > 0 && box.bottom < innerHeight && box.left > 0 && box.right < innerWidth
					return inside ? [i] : []
				}),
			)
			for (const index of onScreen.slice(0, 3)) {
				const timed = await hoverCard(page, index)
				if (timed) hover.push(timed)
			}
			runs.push({ cold, warm, late, hover, ...traffic })
			await context.close()
		}
		mkdirSync(OUT, { recursive: true })
		writeFileSync(path.join(OUT, `${name}.json`), JSON.stringify(runs, null, 2))
		expect(runs.every((run) => run.cold.badges > 0)).toBe(true)
	})

export const readRuns = (name: string): Run[] => JSON.parse(readFileSync(path.join(OUT, `${name}.json`), "utf8"))
export type { Run }
