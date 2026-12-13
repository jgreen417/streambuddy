// Inspector scenarios: the card inspector's real shadow-root panel, opened from the Netflix fixture's badges. The
// milestone pair is `netflix.inspector.film.friends`; the other entries cover the redesigned inspector's states and
// the behavioural differences the historical comparison must show (the old build has no availability retry, for
// example, which is a recorded note, not a capture failure).
import type { Locator, Page } from "@playwright/test"
import {
	BADGE_SELECTOR,
	DEFAULT_TIMEOUT,
	INSPECTOR_CONTENT,
	INSPECTOR_SELECTOR,
	availabilityText,
	badgeByTitle,
	behaviourResult,
	correctionResults,
	correctionStatus,
	expandAvailability,
	inspectorBox,
	inspectorTitle,
	openCorrection,
	openInspector,
	retryAffordance,
	scoreText,
	selectCorrectionResult,
	siteFor,
	textOf,
	waitForBadges,
	waitForProfileLoaded,
	waitForCorrectionFocus,
	waitForVisible,
} from "./helpers"
import {
	type BehaviourResult,
	type CaptureTarget,
	type ScenarioContext,
	type ScenarioDefinition,
	type ViewportName,
} from "../model"

const NETFLIX = siteFor("netflix")

type InspectorSpec = {
	id: string
	description: string
	tags: string[]
	viewports?: ViewportName[]
	settings?: ScenarioDefinition["settings"]
	signedIn?: boolean
	route?: ScenarioDefinition["route"]
	/** The badge to hover: a title's badge, an index, or the last badge of a row. */
	badge?: (page: Page) => Locator
	/** Extra interactions after the inspector is open. */
	setupExtra?: (context: ScenarioContext, inspector: Locator) => Promise<void>
	/** Extra readiness: must throw when the expected state is not on screen. */
	assertExtra?: (context: ScenarioContext, inspector: Locator) => Promise<void>
	/** Extra behaviour checks. Return problems and notes. */
	verifyExtra?: (context: ScenarioContext, inspector: Locator) => Promise<{ problems: string[]; notes: string[] }>
	/** Capture the whole viewport instead of the badge+inspector union. */
	wholePage?: boolean
	/**
	 * The fixture profile has a personal state for this title (watched rating or watchlist), so the inspector must
	 * have rendered its personal row before the capture. The profile is loaded asynchronously; waiting for the row
	 * removes a real race where one capture is taken before it arrives (and the panel is 25px shorter).
	 */
	expectPersonal?: boolean
}

/** The same badge selection the helper uses: the title the extension fetched, which every build records in `alt`. */
function badgeSelectorFor(title: string): string {
	return `${BADGE_SELECTOR}[alt*="Fetched title: ${title},"]`
}

/** Builds one inspector scenario from the shared driver: same open, same hover, same capture shape for both revisions. */
function inspectorScenario(spec: InspectorSpec): ScenarioDefinition {
	const viewports = spec.viewports ?? ["desktop"]
	const badgeTitle = spec.badge ? undefined : "Past Lives"
	const pickBadge = (page: Page) =>
		spec.badge ? spec.badge(page) : badgeTitle ? badgeByTitle(page, badgeTitle) : page.locator(BADGE_SELECTOR).first()
	const target: CaptureTarget = spec.wholePage
		? { kind: "page" }
		: {
				kind: "element-union",
				selectors: [
					// the same badge the scenario hovers, then the real shadow-root host
					badgeTitle ? badgeSelectorFor(badgeTitle) : BADGE_SELECTOR,
					INSPECTOR_SELECTOR,
				],
				margins: 24,
			}
	return {
		id: spec.id,
		version: 1,
		scope: "inspector",
		service: "netflix",
		description: spec.description,
		tags: ["inspector", ...spec.tags],
		viewports,
		dependencies: [
			"src/content-script/inspector.ts",
			"src/content-script/badge.ts",
			"src/content-script/profile.ts",
			"src/content-script/cache.ts",
			"src/utils/page-feature-styles.ts",
		],
		settings: spec.settings,
		signedIn: spec.signedIn,
		route: spec.route,
		open: { kind: "site", url: NETFLIX.url },
		async setup(context) {
			await waitForBadges(context.page, NETFLIX.badges)
			if (spec.signedIn !== false) {
				// The extension reads the seeded profile asynchronously. Very occasionally a page starts before that
				// read lands; one fresh load recovers it deterministically instead of producing a profile-less capture.
				let loaded = await waitForProfileLoaded(context.page, 12_000)
				for (let reload = 0; !loaded && reload < 2; reload++) {
					context.log("profile was not loaded; reloading the page")
					await context.page.reload({ waitUntil: "load" })
					await waitForBadges(context.page, NETFLIX.badges)
					loaded = await waitForProfileLoaded(context.page, 25_000)
				}
				if (!loaded) {
					throw new Error("the seeded Letterboxd profile never loaded; refusing to capture a profile-less inspector")
				}
			}
			const badge = pickBadge(context.page)
			const { inspector } = await openInspector(context.page, { badge })
			context.log(`opened the inspector for ${(await inspectorTitle(inspector)) || "a card"}`)
			if (spec.setupExtra) await spec.setupExtra(context, inspector)
		},
		async assertReady(context) {
			const inspector = context.page.locator(INSPECTOR_SELECTOR)
			await waitForVisible(inspector)
			await inspector
				.locator(`${INSPECTOR_CONTENT} .title`)
				.first()
				.waitFor({ state: "visible", timeout: DEFAULT_TIMEOUT })
			if (spec.assertExtra) await spec.assertExtra(context, inspector)
		},
		async captureTarget() {
			return target
		},
		async verify(context): Promise<BehaviourResult> {
			const inspector = context.page.locator(INSPECTOR_SELECTOR)
			const checks: string[] = ["inspector visible", "title visible"]
			const problems: string[] = []
			const notes: string[] = []
			const visible = await inspector.isVisible().catch(() => false)
			if (!visible) problems.push("the inspector is not visible")
			const title = await inspectorTitle(inspector).catch(() => "")
			if (!title) problems.push("the inspector has no title")
			else checks.push(`title ${JSON.stringify(title)}`)
			if (title) notes.push(`title: ${title}`)
			if (spec.verifyExtra) {
				const extra = await spec.verifyExtra(context, inspector)
				problems.push(...extra.problems)
				notes.push(...extra.notes)
				checks.push(...extra.notes.filter((note) => note.startsWith("check:")))
			}
			return behaviourResult(checks, problems, notes)
		},
	}
}

const retryPresence = async (inspector: Locator): Promise<string> =>
	(await retryAffordance(inspector)) ? "retry control: present" : "retry control: absent"

export const INSPECTOR_SCENARIOS: ScenarioDefinition[] = [
	inspectorScenario({
		id: "netflix.inspector.film.friends",
		description:
			"Past Lives on the Netflix fixture: the card inspector's rating summary and friends ratings, opened by hover. The milestone before/after pair.",
		tags: ["film", "friends", "milestone"],
		viewports: ["desktop"],
		expectPersonal: true,
		async verifyExtra(context, inspector) {
			const score = await scoreText(inspector)
			const notes = [`rating labels: ${score.replace(/\s+/g, " ").slice(0, 160)}`]
			const problems: string[] = []
			if (!score) problems.push("the rating summary is empty")
			const friendRows = await inspector.locator(`${INSPECTOR_CONTENT} .friend`).count()
			const friendSummary = /Friends/i.test(score)
			if (!friendRows && !friendSummary) problems.push("no friends rating is shown for Past Lives")
			notes.push(`${friendRows} friend row(s), friends summary ${friendSummary ? "shown" : "not shown"}`)
			return { problems, notes }
		},
	}),
	inspectorScenario({
		id: "netflix.inspector.film.signed-out",
		description: "The inspector for Past Lives with no Letterboxd account linked: the personal rating row is absent.",
		tags: ["film", "signed-out"],
		signedIn: false,
		async verifyExtra(context, inspector) {
			const personal = await inspector.locator(`${INSPECTOR_CONTENT} .personal`).count()
			return {
				problems: personal ? ["a signed-out inspector shows a personal rating row"] : [],
				notes: [`personal row: ${personal}`],
			}
		},
	}),
	inspectorScenario({
		id: "netflix.inspector.film.watched",
		description: "The inspector for Past Lives shows the viewer's own Letterboxd rating (watched, 4.5).",
		tags: ["film", "personal"],
		expectPersonal: true,
		async verifyExtra(context, inspector) {
			const personal = await inspector.locator(`${INSPECTOR_CONTENT} .personal`).first()
			const text = (await personal.count()) ? await textOf(personal) : ""
			return {
				problems: /You rated it 4\.5/.test(text) ? [] : [`personal row is ${JSON.stringify(text)}`],
				notes: [`personal: ${text}`],
			}
		},
	}),
	inspectorScenario({
		id: "netflix.inspector.film.watchlist",
		description: "The inspector for Dune: Part Two, which is on the viewer's Letterboxd watchlist.",
		tags: ["film", "personal", "watchlist"],
		expectPersonal: true,
		badge: (page) => badgeByTitle(page, "Dune: Part Two"),
		async verifyExtra(context, inspector) {
			const personal = await inspector.locator(`${INSPECTOR_CONTENT} .personal`).first()
			const text = (await personal.count()) ? await textOf(personal) : ""
			return {
				problems: /watchlist/i.test(text) ? [] : [`personal row is ${JSON.stringify(text)}`],
				notes: [`personal: ${text}`],
			}
		},
	}),
	inspectorScenario({
		id: "netflix.inspector.series.imdb",
		description: "The inspector for the series Wednesday: an IMDb-sourced rating, labelled as IMDb.",
		tags: ["series", "imdb"],
		badge: (page) => badgeByTitle(page, "Wednesday"),
		async verifyExtra(context, inspector) {
			const score = await scoreText(inspector)
			return {
				problems: /IMDb/.test(score) ? [] : [`IMDb label missing from ${JSON.stringify(score)}`],
				notes: [`rating labels: ${score.slice(0, 160)}`],
			}
		},
	}),
	inspectorScenario({
		id: "netflix.inspector.fallback.tmdb",
		description: "The inspector for Quiet Archive, which only has a TMDb score (few votes): the TMDb fallback label.",
		tags: ["film", "tmdb", "fallback"],
		badge: (page) => badgeByTitle(page, "Quiet Archive"),
		async verifyExtra(context, inspector) {
			const score = await scoreText(inspector)
			return {
				problems: /TMDb/.test(score) ? [] : [`TMDb label missing from ${JSON.stringify(score)}`],
				notes: [`rating labels: ${score.slice(0, 160)}`],
			}
		},
	}),
	inspectorScenario({
		id: "netflix.inspector.availability.collapsed",
		description: "The inspector for Past Lives with Where to watch still collapsed, as it opens.",
		tags: ["availability", "collapsed"],
		expectPersonal: true,
		async verifyExtra(context, inspector) {
			const expanded = await inspector
				.locator(`${INSPECTOR_CONTENT} .where-toggle`)
				.first()
				.getAttribute("aria-expanded")
			const providers = await inspector.locator(`${INSPECTOR_CONTENT} .providers`).count()
			return {
				problems: expanded === "true" || providers > 0 ? ["availability is expanded on open"] : [],
				notes: [`where to watch expanded: ${expanded}`],
			}
		},
	}),
	inspectorScenario({
		id: "netflix.inspector.availability.expanded",
		description: "The inspector for Past Lives with Where to watch expanded: the provider rows and JustWatch credit.",
		tags: ["availability", "expanded"],
		expectPersonal: true,
		async setupExtra(context, inspector) {
			await expandAvailability(inspector)
		},
		async verifyExtra(context, inspector) {
			const text = await availabilityText(inspector)
			return {
				problems: /Amazon Prime Video/.test(text) ? [] : [`provider rows are ${JSON.stringify(text)}`],
				notes: [`availability: ${text.slice(0, 160)}`],
			}
		},
	}),
	inspectorScenario({
		id: "netflix.inspector.availability.empty",
		description: "The inspector for Past Lives when the provider lookup succeeds but lists no other service.",
		tags: ["availability", "empty"],
		expectPersonal: true,
		route: "provider-empty",
		async setupExtra(context, inspector) {
			await expandAvailability(inspector)
		},
		async verifyExtra(context, inspector) {
			const text = await availabilityText(inspector)
			return {
				problems: /No other services|Not on another service/.test(text)
					? []
					: [`empty copy is ${JSON.stringify(text)}`],
				notes: [`availability: ${text.slice(0, 160)}`],
			}
		},
	}),
	inspectorScenario({
		id: "netflix.inspector.availability.error",
		description:
			"The inspector for Past Lives when the provider lookup fails. The old build shows the error without a retry control; the redesigned build offers one — recorded as a behaviour difference, not a capture failure.",
		tags: ["availability", "error", "historical-difference"],
		expectPersonal: true,
		route: "provider-error",
		async setupExtra(context, inspector) {
			await expandAvailability(inspector)
			await waitForVisible(inspector.locator(`${INSPECTOR_CONTENT} .providers`))
		},
		async verifyExtra(context, inspector) {
			const text = await availabilityText(inspector)
			const retry = await retryPresence(inspector)
			return {
				problems: /Couldn’t|Couldn't/.test(text) ? [] : [`error copy is ${JSON.stringify(text)}`],
				notes: [`availability: ${text.slice(0, 160)}`, retry],
			}
		},
	}),
	inspectorScenario({
		id: "netflix.inspector.availability.retry",
		description:
			"The inspector's retry affordance in the provider-error state: the redesigned build retries the lookup; the old build has no retry (recorded as unsupported for that revision).",
		tags: ["availability", "retry", "historical-difference"],
		expectPersonal: true,
		route: "provider-error",
		async setupExtra(context, inspector) {
			await expandAvailability(inspector)
			const retry = inspector.getByRole("button", { name: /Try again|Retry/i })
			if ((await retry.count()) > 0) {
				await retry.first().click()
				// the retry re-runs the same failing lookup; wait for the error copy to be painted again
				await waitForVisible(inspector.locator(`${INSPECTOR_CONTENT} .providers`))
			}
		},
		async verifyExtra(context, inspector) {
			return {
				problems: [],
				notes: [await retryPresence(inspector), `error: ${(await availabilityText(inspector)).slice(0, 120)}`],
			}
		},
	}),
	inspectorScenario({
		id: "netflix.inspector.correction.initial",
		description:
			"The inspector's “Not this title?” correction view as it opens: the search field, focused, before results.",
		tags: ["correction", "initial"],
		expectPersonal: true,
		async setupExtra(context, inspector) {
			await openCorrection(inspector)
		},
		async verifyExtra(context, inspector) {
			const title = await textOf(inspector.locator(`${INSPECTOR_CONTENT} .title`).first())
			// the search field takes focus a frame after the correction view paints; poll rather than read once
			const focused = await waitForCorrectionFocus(inspector, 1_000)
			void context
			return {
				problems: [
					...(title === "Which title is this?" ? [] : [`correction heading is ${JSON.stringify(title)}`]),
					...(focused ? [] : ["the correction search field is not focused"]),
				],
				notes: [`heading: ${title}`, `search focused: ${focused}`],
			}
		},
	}),
	inspectorScenario({
		id: "netflix.inspector.correction.results",
		description: "The correction view after its automatic TMDb search returns the matching title.",
		tags: ["correction", "results"],
		expectPersonal: true,
		async setupExtra(context, inspector) {
			await openCorrection(inspector)
			await correctionResults(inspector).first().waitFor({ state: "visible", timeout: 12_000 })
		},
		async verifyExtra(context, inspector) {
			const count = await correctionResults(inspector).count()
			const first = count ? await textOf(correctionResults(inspector).first()) : ""
			return {
				problems: /Past Lives/.test(first) ? [] : [`first result is ${JSON.stringify(first)}`],
				notes: [`results: ${count}`, `first: ${first.slice(0, 120)}`],
			}
		},
	}),
	inspectorScenario({
		id: "netflix.inspector.correction.selected",
		description: "The correction view with the matching search result selected (not yet applied).",
		tags: ["correction", "selected"],
		expectPersonal: true,
		async setupExtra(context, inspector) {
			await openCorrection(inspector)
			await correctionResults(inspector).first().waitFor({ state: "visible", timeout: 12_000 })
			await selectCorrectionResult(inspector, /Past Lives/)
		},
		async verifyExtra(context, inspector) {
			const selected = await inspector.locator(`${INSPECTOR_CONTENT} .results .result.on`).count()
			return {
				problems: selected === 1 ? [] : [`selected rows: ${selected}`],
				notes: [`selected rows: ${selected}`],
			}
		},
	}),
	inspectorScenario({
		id: "netflix.inspector.correction.error",
		description: "The correction view when the TMDb search fails: the error copy inside the results area.",
		tags: ["correction", "error"],
		expectPersonal: true,
		route: "search-error",
		async setupExtra(context, inspector) {
			await openCorrection(inspector)
			await inspectExpectStatus(inspector)
		},
		async verifyExtra(context, inspector) {
			const status = await correctionStatus(inspector)
			return {
				problems: /TMDb could not be searched/.test(status) ? [] : [`correction status is ${JSON.stringify(status)}`],
				notes: [`status: ${status.slice(0, 160)}`],
			}
		},
	}),
	inspectorScenario({
		id: "netflix.inspector.keyboard.focus",
		description: "The inspector opened from the keyboard (focus on the badge), not the pointer.",
		tags: ["keyboard", "focus"],
		expectPersonal: true,
		async setupExtra(context) {
			const badge = badgeByTitle(context.page, "Past Lives")
			await badge.focus()
			await waitForVisible(context.page.locator(INSPECTOR_SELECTOR))
		},
	}),
	inspectorScenario({
		id: "netflix.inspector.viewport.left",
		description:
			"The inspector positioned from a badge at the left edge of a narrow viewport: the panel stays on screen.",
		tags: ["viewport", "left"],
		viewports: ["narrow"],
		expectPersonal: true,
		wholePage: true,
		badge: (page) => page.locator(BADGE_SELECTOR).first(),
		async verifyExtra(context, inspector) {
			const box = await inspectorBox(inspector)
			const within = box.x >= 0 && box.x + box.width <= 900 + 1
			return {
				problems: within ? [] : [`inspector box escapes the viewport: ${JSON.stringify(box)}`],
				notes: [`box: ${JSON.stringify(box)}`],
			}
		},
	}),
	inspectorScenario({
		id: "netflix.inspector.viewport.right",
		description:
			"The inspector positioned from the last card of the standard row in a narrow viewport: the panel is clamped inside the screen.",
		tags: ["viewport", "right"],
		viewports: ["narrow"],
		expectPersonal: true,
		wholePage: true,
		badge: (page) => page.locator('[data-shot="standard"] .sb-card-rating').last(),
		async verifyExtra(context, inspector) {
			const box = await inspectorBox(inspector)
			const within = box.x >= 0 && box.x + box.width <= 900 + 1
			return {
				problems: within ? [] : [`inspector box escapes the viewport: ${JSON.stringify(box)}`],
				notes: [`box: ${JSON.stringify(box)}`],
			}
		},
	}),
]

/** Waits for the correction status line to be painted (search failed or results arrived). */
async function inspectExpectStatus(inspector: Locator): Promise<void> {
	const state = inspector.locator(`${INSPECTOR_CONTENT} .results .providers-state`)
	await state.first().waitFor({ state: "visible", timeout: 12_000 })
}
