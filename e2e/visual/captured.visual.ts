import { existsSync, readdirSync, readFileSync } from "node:fs"
import path from "node:path"
import { betaSiteForHost, SERVICES } from "@/constants/streamingServices"
import type { ProbeReport } from "../sites/probe"
import { loadCapture, routeCapture } from "../sites/replay"
import { putInState, type Steps } from "../sites/steps"
import { measure, specProblems } from "./geometry"
import { expect, loaded, test } from "./harness"
import { seedsFor } from "./ratings"

// The same checks as cards.visual.ts on pages saved from the live sites (e2e/sites, kept in the private
// streambuddy-sites repo): every badge sits to spec and as many are drawn as when the page was first checked.
// Without the saved pages (a fork, or no token for the repo) there is nothing to run.
export const SITES_DIR = path.resolve(process.env.SITES_DIR ?? "e2e/.sites-fixtures/captures")
const states = existsSync(SITES_DIR)
	? readdirSync(SITES_DIR, { withFileTypes: true }).filter(
			// a .partial folder is a capture that hasn't finished (capture.ts)
			(entry) => entry.isDirectory() && !entry.name.endsWith(".partial"),
		)
	: []
test.skip(!states.length, `no saved pages in ${SITES_DIR}`)

for (const { name } of states) {
	test(`saved page: ${name}`, async ({ open }) => {
		const capture = await loadCapture(path.join(SITES_DIR, name))
		const meta = capture.meta as typeof capture.meta & Partial<Steps>
		// a page saved for a service this branch doesn't support yet has nothing drawn on it
		if (!(meta.service in SERVICES)) return test.skip(true, `no site code for ${meta.service} on this branch`)
		const probe: ProbeReport = JSON.parse(readFileSync(path.join(capture.dir, "probe.json"), "utf8"))
		const titled = probe.cards.flatMap((card) =>
			card.title ? [{ title: card.title, mediaType: card.mediaType, year: card.year }] : [],
		)
		// a beta site draws nothing until the beta is on for it
		const beta = meta.service === "Beta" ? betaSiteForHost(new URL(meta.url).hostname)?.name : undefined
		const page = await open(meta.url, {
			seeds: seedsFor(titled),
			...(beta && { settings: { Beta: { on: [beta] } } }),
			viewport: meta.viewport,
			route: (context) => routeCapture(context, capture),
		})
		await putInState(
			page,
			{
				seekFromEnd: null,
				scroll: null,
				click: meta.click ?? null,
				fill: meta.fill ?? null,
				hover: meta.hover ?? null,
				wait: 0,
			},
			true,
		)
		// some titles only resolve after a lookup, so the count is read once it stops changing, none included
		let badges = -1
		await expect
			.poll(
				async () => {
					const before = badges
					badges = await page.locator(".sb-card-rating").count()
					return badges === before ? badges > 0 : "settling"
				},
				{ timeout: 15_000, intervals: [1_000] },
			)
			// a page the site's code says not to rate (Prime's extras) gets none
			.toBe(probe.ratesCards && titled.length > 0)
		await loaded(page)
		await page.waitForTimeout(300)
		// how many badges the page had when it was first checked, saved beside it in streambuddy-sites
		const counted = path.join(capture.dir, "badges.txt")
		expect(existsSync(counted), `save ${badges} as captures/${name}/badges.txt in streambuddy-sites`).toBe(true)
		expect.soft(badges, "badges drawn").toBe(Number(readFileSync(counted, "utf8")))
		// The artwork a badge is measured against is what a viewer sees: the biggest image filling the badge's card, or
		// the rounded box clipping it. Saved pages don't carry the hand-made fixtures' data-sb-art, so it's marked here.
		// A badge the site's code doesn't fit to artwork (Prime's hero, over a title logo) isn't held to the spec.
		const unfitted = probe.cards.flatMap((card) => (card.badge && !card.badge.fit ? [card.badge.host] : []))
		await page.evaluate((unfitted) => {
			for (const badge of Array.from(document.querySelectorAll<HTMLElement>(".sb-card-rating"))) {
				const host = badge.parentElement!
				if (unfitted.some((selector) => selector && host.matches(selector))) continue
				// Prime grows a hovered card into a trailer player; its badge keeps the place it had on the card, which
				// the trailer's frame isn't measured against
				if (host.closest("li, article")?.querySelector(".draper-player-container")) continue
				// off screen, a card's artwork may not have loaded (lazy), as on the live page; what's on screen is checked.
				// A card in a hidden tab (Disney+'s Suggested, behind Episodes) isn't drawn at all.
				const box = badge.getBoundingClientRect()
				if (box.bottom < 0 || box.top > innerHeight || box.right < 0 || box.left > innerWidth) continue
				if (!box.width) continue
				const area = (el: Element) => el.getBoundingClientRect().width * el.getBoundingClientRect().height
				// a title logo over a background (Prime's hero) is no artwork; the card itself is
				const img = Array.from(host.querySelectorAll("img"))
					.filter((el) => area(el) > area(host) / 4)
					.sort((a, b) => area(b) - area(a))[0]
				let art: HTMLElement = img ?? host
				for (let el = img?.parentElement; el && host.contains(el); el = el.parentElement) {
					const style = getComputedStyle(el)
					if (style.overflow !== "visible" && Number.parseFloat(style.borderTopRightRadius) > 0) art = el
					if (el === host) break
				}
				art.dataset.sbArt = ""
				// the corner the site's code chose, which the badge is placed from (a raised bottom badge can sit high)
				art.dataset.sbCorner = badge.style.bottom && badge.style.bottom !== "auto" ? "bottom" : "top"
			}
		}, unfitted)
		// the saved pages are a signed-in account's rows and this log is public, so cards go by number, not title
		const measured = (await measure(page)).map((m, i) => ({ ...m, card: `card ${i + 1}` }))
		expect.soft(specProblems(measured), "badge placement").toEqual([])
	})
}
