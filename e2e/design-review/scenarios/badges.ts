// Badge scenarios: the card rating chip on the three fixture services, the settings that change how the chip is
// drawn, and the title page's episode chips. Each scenario opens a real fixture with the extension loaded, waits for
// the badges the fixture promises, measures them against the visual suite's placement spec, and checks the visible
// effect of the setting under test.
import type { Locator, Page } from "@playwright/test"
import type {
	BehaviourResult,
	CaptureTarget,
	ScenarioDefinition,
	ScenarioService,
	ScenarioSettings,
	ViewportName,
} from "../model"
import {
	BADGE_SELECTOR,
	badgeGeometry,
	behaviourResult,
	capturePage,
	elementRegion,
	siteFor,
	textOf,
	waitForBadges,
	waitForCount,
	waitForPageReady,
	waitUntil,
	ensureSeededProfile,
} from "./helpers"

const NETFLIX_FIXTURE = "e2e/visual/fixtures/netflix.html"
const PRIME_FIXTURE = "e2e/visual/fixtures/prime.html"
const MAX_FIXTURE = "e2e/visual/fixtures/max.html"
const TITLE_FIXTURE = "e2e/visual/fixtures/netflix-title.html"
const BADGE_SOURCE = "src/content-script/badge.ts"
const SCAN_SOURCE = "src/content-script/scan.ts"
const LOOK_SOURCE = "src/utils/page-feature-styles.ts"
const SETTINGS_SOURCE = "src/stores/storeTypes.ts"
const RATING_SOURCES_SOURCE = "src/utils/rating-sources.ts"

const NETFLIX = siteFor("netflix")
const PRIME = siteFor("prime")
const MAX = siteFor("max")

const NETFLIX_DEPS = [NETFLIX_FIXTURE, BADGE_SOURCE, SCAN_SOURCE]
const NETFLIX_LOOK_DEPS = [...NETFLIX_DEPS, LOOK_SOURCE, SETTINGS_SOURCE]
const PRIME_DEPS = [PRIME_FIXTURE, BADGE_SOURCE, SCAN_SOURCE, "src/content-script/sites/prime.ts"]
const MAX_DEPS = [MAX_FIXTURE, BADGE_SOURCE, SCAN_SOURCE, "src/content-script/sites/max.ts"]

const EPISODE_CHIP = ".sb-episode-rating"
const TITLE_URL = "https://www.netflix.com/title/80057281"
// The Netflix fixture's two TMDb-fallback badges: every other title is Letterboxd or IMDb sourced.
const NETFLIX_TMDB_BADGES = 2

type SemanticCheck = { check: string; problem?: string }

function expectCheck(check: string, ok: boolean, problem?: string): SemanticCheck {
	return ok ? { check } : { check, problem: problem ?? check }
}

async function badgeTexts(page: Page): Promise<string[]> {
	return page.locator(BADGE_SELECTOR).allTextContents()
}

async function badgeLabels(page: Page): Promise<string[]> {
	return page
		.locator(BADGE_SELECTOR)
		.evaluateAll((badges) => badges.map((badge) => badge.getAttribute("aria-label") ?? ""))
}

async function badgeCountIn(page: Page, selector: string): Promise<number> {
	return page.locator(`${selector} ${BADGE_SELECTOR}`).count()
}

/** The badge drawn from one title's rating, by the start of its aria-label (`"Past Lives. Letterboxd …"`). */
function badgeFor(page: Page, title: string): Locator {
	return page.locator(`${BADGE_SELECTOR}[aria-label^="${title}"]`).first()
}

async function badgeTextFor(page: Page, title: string): Promise<string | null> {
	const badge = badgeFor(page, title)
	if ((await badge.count()) === 0) return null
	return textOf(badge)
}

/** The computed backdrop blur of one badge, in px. */
async function badgeBlurPx(page: Page, title: string): Promise<number> {
	const filter = await badgeFor(page, title).evaluate((badge) =>
		getComputedStyle(badge).getPropertyValue("backdrop-filter"),
	)
	const match = /blur\(([\d.]+)px\)/.exec(filter)
	return match ? Number(match[1]) : Number.NaN
}

/** Whether each badge's dim wash (the grey overlay placeBadge draws beside a dimmed badge) is on. */
async function dimStates(page: Page): Promise<{ title: string; dimmed: boolean }[]> {
	return page.locator(BADGE_SELECTOR).evaluateAll((badges) =>
		badges.map((badge) => {
			const host = badge.parentElement
			const dimmed = Boolean(
				host &&
				Array.from(host.children).some((child) => child !== badge && getComputedStyle(child).pointerEvents === "none"),
			)
			return { title: (badge.getAttribute("aria-label") ?? "").split(".")[0] ?? "", dimmed }
		}),
	)
}

type BadgeScenarioOptions = {
	id: string
	service: ScenarioService
	description: string
	tags: string[]
	site: { url: string; badges: number }
	target: CaptureTarget
	dependencies: string[]
	viewport?: ViewportName
	settings?: ScenarioSettings
	signedIn?: boolean
	/**
	 * Whether the seeded profile shows on this page's badges. False for captures where the setting deliberately hides
	 * personal labels (IMDb-only ratings carry no "you" line), so readiness must not wait for a marker that never comes.
	 */
	expectProfile?: boolean
	/** An interaction that puts the page into the state under test, after the badges are drawn. */
	interact?: (page: Page) => Promise<void>
	/** Behaviour checks beyond the badge count. */
	extraChecks?: (page: Page) => Promise<SemanticCheck[]>
}

function badgeScenario(options: BadgeScenarioOptions): ScenarioDefinition {
	const viewport = options.viewport ?? "desktop"
	return {
		id: options.id,
		version: 1,
		scope: "badges",
		service: options.service,
		description: options.description,
		tags: options.tags,
		viewports: [viewport],
		dependencies: options.dependencies,
		settings: options.settings,
		signedIn: options.signedIn,
		open: { kind: "site", url: options.site.url },
		async setup(context) {
			if (!options.interact) return
			await waitForPageReady(context.page)
			await waitForBadges(context.page, options.site.badges)
			if (options.signedIn !== false && options.expectProfile !== false)
				await ensureSeededProfile(context.page, async () => {
					await context.page.reload({ waitUntil: "load" })
					await waitForPageReady(context.page)
					await waitForBadges(context.page, options.site.badges)
				})
			await options.interact(context.page)
		},
		async assertReady(context) {
			await waitForPageReady(context.page)
			await waitForBadges(context.page, options.site.badges)
			if (options.signedIn !== false && options.expectProfile !== false)
				await ensureSeededProfile(context.page, async () => {
					await context.page.reload({ waitUntil: "load" })
					await waitForPageReady(context.page)
					await waitForBadges(context.page, options.site.badges)
				})
		},
		async captureTarget() {
			return options.target
		},
		async measure(context) {
			return badgeGeometry(context.page)
		},
		async verify(context): Promise<BehaviourResult> {
			const count = await context.page.locator(BADGE_SELECTOR).count()
			const checks = [`${options.site.badges} badges on ${options.service}`]
			const problems: string[] = []
			if (count !== options.site.badges) problems.push(`expected ${options.site.badges} badges, saw ${count}`)
			for (const entry of (await options.extraChecks?.(context.page)) ?? []) {
				checks.push(entry.check)
				if (entry.problem) problems.push(entry.problem)
			}
			return behaviourResult(checks, problems)
		},
	}
}

/** The title page draws episode chips rather than card badges; readiness and checks name them directly. */
const episodeChipsScenario: ScenarioDefinition = {
	id: "netflix.badges.episodes",
	version: 1,
	scope: "badges",
	service: "netflix",
	description: "Netflix title page: the episode rating chips on the season's episode cards.",
	tags: ["netflix", "episodes", "title-page"],
	viewports: ["desktop"],
	dependencies: [TITLE_FIXTURE, "src/utils/page-features.ts", "src/content-script/sites/netflix.ts"],
	open: { kind: "site", url: TITLE_URL },
	async assertReady({ page }) {
		await waitForPageReady(page)
		await waitForCount(page.locator(EPISODE_CHIP), 3)
	},
	async captureTarget() {
		return elementRegion('[data-uia="episode-selector"]', 16)
	},
	async measure({ page }) {
		return badgeGeometry(page)
	},
	async verify({ page }) {
		const chips = page.locator(EPISODE_CHIP)
		const count = await chips.count()
		const labels = await chips.evaluateAll((elements) => elements.map((chip) => chip.getAttribute("aria-label") ?? ""))
		const checks = ["three episode chips", "every chip names its IMDb score"]
		const problems: string[] = []
		if (count !== 3) problems.push(`expected 3 episode chips, saw ${count}`)
		const unlabelled = labels.filter((label) => !/^IMDb \d\.\d, /.test(label))
		if (unlabelled.length) problems.push(`chips without an IMDb score label: ${unlabelled.join(" | ")}`)
		return behaviourResult(checks, problems)
	},
}

export const BADGES_SCENARIOS: ScenarioDefinition[] = [
	badgeScenario({
		id: "netflix.badges.standard.desktop",
		service: "netflix",
		description: "Netflix browse: every card badge on the page, captured whole at desktop width.",
		tags: ["netflix", "standard", "desktop"],
		site: NETFLIX,
		target: capturePage,
		dependencies: NETFLIX_DEPS,
		extraChecks: async (page) => [
			expectCheck(
				"six badges on the trending row",
				(await badgeCountIn(page, '[data-shot="standard"]')) === 6,
				"the trending row does not carry six badges",
			),
		],
	}),
	badgeScenario({
		id: "netflix.badges.top10",
		service: "netflix",
		description: "Netflix Top 10 row: the ranked cards' badges, captured as one row region.",
		tags: ["netflix", "top10", "ranked"],
		site: NETFLIX,
		target: {
			kind: "element-union",
			selectors: ['[data-shot="ranked"] .rowHeader', '[data-shot="ranked"] .sliderContent'],
			margins: 16,
		},
		dependencies: NETFLIX_DEPS,
		extraChecks: async (page) => [
			expectCheck(
				"five badges on the Top 10 row",
				(await badgeCountIn(page, '[data-shot="ranked"]')) === 5,
				"the Top 10 row does not carry five badges",
			),
		],
	}),
	badgeScenario({
		id: "netflix.badges.continue-watching",
		service: "netflix",
		description: "Netflix continue-watching row: badges on cards that carry a progress bar.",
		tags: ["netflix", "continue-watching", "progress"],
		site: NETFLIX,
		target: elementRegion('[data-shot="progress"]', 12),
		dependencies: NETFLIX_DEPS,
		extraChecks: async (page) => [
			expectCheck(
				"three badges on the continue-watching row",
				(await badgeCountIn(page, '[data-shot="progress"]')) === 3,
				"the continue-watching row does not carry three badges",
			),
		],
	}),
	episodeChipsScenario,
	badgeScenario({
		id: "netflix.badges.narrow",
		service: "netflix",
		description: "Netflix browse at a narrow window: eight-to-a-row cards keep their badges in place.",
		tags: ["netflix", "narrow", "tight-row"],
		site: NETFLIX,
		target: elementRegion('[data-shot="narrow"]', 12),
		dependencies: NETFLIX_DEPS,
		viewport: "narrow",
		extraChecks: async (page) => [
			expectCheck(
				"eight badges on the narrow row",
				(await badgeCountIn(page, '[data-shot="narrow"]')) === 8,
				"the narrow row does not carry eight badges",
			),
		],
	}),
	badgeScenario({
		id: "netflix.badges.labels",
		service: "netflix",
		description: "Badge look: friends and your own status as labelled lines beside the score.",
		tags: ["netflix", "settings", "friends", "labels"],
		site: NETFLIX,
		target: elementRegion('[data-shot="standard"]', 12),
		dependencies: NETFLIX_LOOK_DEPS,
		settings: { General: { friendsStyle: "labels" } },
		extraChecks: async (page) => {
			const text = await badgeTextFor(page, "Past Lives")
			return [
				expectCheck(
					"friends label beside the score",
					text !== null && text.includes("friends"),
					`the Past Lives badge reads "${text}"`,
				),
				expectCheck(
					"your own status label",
					text !== null && text.includes("you"),
					`the Past Lives badge reads "${text}"`,
				),
			]
		},
	}),
	badgeScenario({
		id: "netflix.badges.friends-dots",
		service: "netflix",
		description: "Badge look: friends' scores as a dot per friend instead of labelled lines.",
		tags: ["netflix", "settings", "friends", "dots"],
		site: NETFLIX,
		target: elementRegion('[data-shot="standard"]', 12),
		dependencies: NETFLIX_LOOK_DEPS,
		settings: { General: { friendsStyle: "dots" } },
		extraChecks: async (page) => {
			const text = await badgeTextFor(page, "Past Lives")
			const dots = await badgeFor(page, "Past Lives").locator("i").count()
			return [
				expectCheck(
					"no friends label at the dots look",
					text !== null && !text.includes("friends"),
					`the Past Lives badge still reads "${text}"`,
				),
				expectCheck("three friend dots", dots === 3, `expected 3 dots, saw ${dots}`),
			]
		},
	}),
	badgeScenario({
		id: "netflix.badges.friends-trio",
		service: "netflix",
		description: "Badge look: the same three dots for every card, whatever the friend count.",
		tags: ["netflix", "settings", "friends", "trio"],
		site: NETFLIX,
		target: elementRegion('[data-shot="standard"]', 12),
		dependencies: NETFLIX_LOOK_DEPS,
		settings: { General: { friendsStyle: "trio" } },
		extraChecks: async (page) => {
			const text = await badgeTextFor(page, "Past Lives")
			const dots = await badgeFor(page, "Past Lives").locator("i").count()
			return [
				expectCheck(
					"no friends label at the trio look",
					text !== null && !text.includes("friends"),
					`the Past Lives badge still reads "${text}"`,
				),
				expectCheck("a trio of dots", dots === 3, `expected 3 dots, saw ${dots}`),
			]
		},
	}),
	badgeScenario({
		id: "netflix.badges.hidden",
		service: "netflix",
		description: "Friends' ratings switched off: badges keep the score and your status, without the friends line.",
		tags: ["netflix", "settings", "friends", "hidden"],
		site: NETFLIX,
		target: elementRegion('[data-shot="standard"]', 12),
		dependencies: NETFLIX_LOOK_DEPS,
		settings: { General: { friendsRatings: false } },
		extraChecks: async (page) => {
			const labels = await badgeLabels(page)
			return [
				expectCheck(
					"no friends line on any badge",
					labels.every((label) => !label.includes("Friends")),
					"a badge still names friends in its tooltip",
				),
			]
		},
	}),
	badgeScenario({
		id: "netflix.badges.glass-clear",
		service: "netflix",
		description: "Badge look: clear liquid glass, a hairline pane over the artwork.",
		tags: ["netflix", "settings", "glass", "clear"],
		site: NETFLIX,
		target: elementRegion('[data-shot="standard"]', 12),
		dependencies: NETFLIX_LOOK_DEPS,
		settings: { General: { badgeStyle: "glass", glassFrost: 0 } },
		extraChecks: async (page) => {
			const blur = await badgeBlurPx(page, "Past Lives")
			return [
				expectCheck(
					"clear glass keeps a light backdrop blur",
					blur > 0 && blur <= 3,
					`backdrop blur is ${blur}px, want 2px for glass at frost 0`,
				),
			]
		},
	}),
	badgeScenario({
		id: "netflix.badges.glass-frosted",
		service: "netflix",
		description: "Badge look: thick frosted liquid glass at frost 100.",
		tags: ["netflix", "settings", "glass", "frosted"],
		site: NETFLIX,
		target: elementRegion('[data-shot="standard"]', 12),
		dependencies: NETFLIX_LOOK_DEPS,
		settings: { General: { badgeStyle: "glass", glassFrost: 100 } },
		extraChecks: async (page) => {
			const blur = await badgeBlurPx(page, "Past Lives")
			return [
				expectCheck(
					"frosted glass blurs the artwork behind it",
					blur >= 15,
					`backdrop blur is ${blur}px, want 16px for glass at frost 100`,
				),
			]
		},
	}),
	badgeScenario({
		id: "netflix.badges.compact",
		service: "netflix",
		description: "Badge detail: score only, with friends and your status left to the tooltip.",
		tags: ["netflix", "settings", "compact", "score"],
		site: NETFLIX,
		target: elementRegion('[data-shot="standard"]', 12),
		dependencies: NETFLIX_LOOK_DEPS,
		settings: { General: { badgeDetail: "score" } },
		extraChecks: async (page) => {
			const text = await badgeTextFor(page, "Past Lives")
			return [
				expectCheck(
					"a score-only badge",
					text !== null && /^\d\.\d$/.test(text),
					`the Past Lives badge reads "${text}", want just the score`,
				),
			]
		},
	}),
	badgeScenario({
		id: "netflix.badges.imdb-only",
		service: "netflix",
		description: "Rating sources set to IMDb only: badges are IMDb-sourced and name it beside the score.",
		tags: ["netflix", "settings", "imdb", "sources"],
		site: NETFLIX,
		target: elementRegion('[data-shot="standard"]', 12),
		dependencies: [...NETFLIX_LOOK_DEPS, RATING_SOURCES_SOURCE],
		settings: { General: { ratingSources: "imdb" } },
		extraChecks: async (page) => {
			const texts = await badgeTexts(page)
			const imdb = texts.filter((text) => text.includes("IMDb")).length
			const tmdb = texts.filter((text) => text.includes("TMDb")).length
			return [
				expectCheck(
					"IMDb labels on the IMDb-sourced badges",
					imdb === NETFLIX.badges - NETFLIX_TMDB_BADGES,
					`expected ${NETFLIX.badges - NETFLIX_TMDB_BADGES} IMDb labels, saw ${imdb}`,
				),
				expectCheck(
					"TMDb labels only on the fallback badges",
					tmdb === NETFLIX_TMDB_BADGES,
					`expected ${NETFLIX_TMDB_BADGES} TMDb labels, saw ${tmdb}`,
				),
			]
		},
		expectProfile: false,
	}),
	badgeScenario({
		id: "netflix.badges.dim-low",
		service: "netflix",
		description: "Low-rated cards dimmed: a grey wash over the artwork below the chosen colour band.",
		tags: ["netflix", "settings", "dim", "low-ratings"],
		site: NETFLIX,
		target: elementRegion('[data-shot="standard"]', 12),
		dependencies: [...NETFLIX_LOOK_DEPS, RATING_SOURCES_SOURCE],
		settings: { General: { dimBelowBand: 3 }, Video: { dimLowRatings: true } },
		extraChecks: async (page) => {
			const states = await dimStates(page)
			const dimmed = (title: string) => states.find((state) => state.title === title)?.dimmed
			return [
				expectCheck(
					"dim washes drawn",
					states.some((state) => state.dimmed),
					"no dim wash on the page",
				),
				expectCheck(
					"Rebel Moon (low band) dimmed",
					dimmed("Rebel Moon") === true,
					"the low-rated Rebel Moon badge is not dimmed",
				),
				expectCheck(
					"Stranger Things (top band) left clear",
					dimmed("Stranger Things") === false,
					"the high-rated Stranger Things badge was dimmed",
				),
			]
		},
	}),
	badgeScenario({
		id: "netflix.badges.signed-out",
		service: "netflix",
		description: "Signed out: badges draw ratings but no personal diary or watchlist labels.",
		tags: ["netflix", "signed-out", "personal"],
		site: NETFLIX,
		target: elementRegion('[data-shot="standard"]', 12),
		dependencies: [...NETFLIX_LOOK_DEPS, "src/content-script/profile.ts"],
		signedIn: false,
		extraChecks: async (page) => {
			const labels = await badgeLabels(page)
			return [
				expectCheck(
					"no personal labels while signed out",
					labels.every((label) => !/You rated|You've logged|On your watchlist/.test(label)),
					"a badge still carries a personal label",
				),
			]
		},
	}),
	badgeScenario({
		id: "prime.badges.carousel",
		service: "prime",
		description: "Prime Video carousel row: badges drawn in the corner of each card's artwork.",
		tags: ["prime", "carousel"],
		site: PRIME,
		target: elementRegion('[data-shot="carousel"]', 12),
		dependencies: PRIME_DEPS,
		extraChecks: async (page) => [
			expectCheck(
				"six badges on the carousel row",
				(await badgeCountIn(page, '[data-shot="carousel"]')) === 6,
				"the carousel row does not carry six badges",
			),
		],
	}),
	badgeScenario({
		id: "prime.badges.channel-logo",
		service: "prime",
		description: "Prime Video large cards: the badge clears the taller channel logo in the row.",
		tags: ["prime", "channel-logo", "large-cards"],
		site: PRIME,
		target: elementRegion('[data-shot="carousel-wide"]', 12),
		dependencies: PRIME_DEPS,
		extraChecks: async (page) => [
			expectCheck(
				"three badges on the large-card row",
				(await badgeCountIn(page, '[data-shot="carousel-wide"]')) === 3,
				"the large-card row does not carry three badges",
			),
		],
	}),
	badgeScenario({
		id: "prime.badges.super-carousel-hover",
		service: "prime",
		description: "Prime Video super carousel: a hovered card redraws around its badge without losing it.",
		tags: ["prime", "super-carousel", "hover"],
		site: PRIME,
		target: elementRegion('[data-shot="super"]', 12),
		dependencies: PRIME_DEPS,
		interact: async (page) => {
			await page.locator('[data-testid="super-carousel-card"]').first().hover()
			await waitUntil(
				page,
				() =>
					document
						.querySelector('[data-testid="super-carousel-card"]')
						?.firstElementChild?.classList.contains("sb-card-rating") ?? false,
				"Prime's hovered card to redraw around its badge",
			)
		},
		extraChecks: async (page) => {
			const badgeFirst = await page
				.locator('[data-testid="super-carousel-card"]')
				.first()
				.evaluate((card) => card.firstElementChild?.classList.contains("sb-card-rating") ?? false)
			return [
				expectCheck(
					"the hovered card keeps its badge in front",
					badgeFirst,
					"the hovered card's badge is no longer its first child",
				),
			]
		},
	}),
	badgeScenario({
		id: "prime.badges.top10",
		service: "prime",
		description: "Prime Video Top 10 card: a single ranked card with its badge.",
		tags: ["prime", "top10", "ranked"],
		site: PRIME,
		target: elementRegion('article[data-testid="top-ten-card"]', 16),
		dependencies: PRIME_DEPS,
		extraChecks: async (page) => [
			expectCheck(
				"one badge on the Top 10 card",
				(await badgeCountIn(page, 'article[data-testid="top-ten-card"]')) === 1,
				"the Top 10 card does not carry its badge",
			),
		],
	}),
	badgeScenario({
		id: "prime.badges.hero",
		service: "prime",
		description: "Prime Video hero: the badge beside the title logo on the hero card.",
		tags: ["prime", "hero"],
		site: PRIME,
		target: elementRegion('[data-shot="hero"]', 12),
		dependencies: PRIME_DEPS,
		extraChecks: async (page) => [
			expectCheck(
				"one badge on the hero",
				(await badgeCountIn(page, '[data-shot="hero"]')) === 1,
				"the hero does not carry its badge",
			),
		],
	}),
	badgeScenario({
		id: "max.badges.poster",
		service: "max",
		description: "Max poster tiles: badges inside the artwork, clear of Max's focus outline.",
		tags: ["max", "poster", "tiles"],
		site: MAX,
		target: elementRegion('[data-shot="posters"]', 12),
		dependencies: MAX_DEPS,
		extraChecks: async (page) => [
			expectCheck(
				"six badges on the poster rail",
				(await badgeCountIn(page, '[data-shot="posters"]')) === 6,
				"the poster rail does not carry six badges",
			),
		],
	}),
	badgeScenario({
		id: "max.badges.landscape",
		service: "max",
		description: "Max landscape tiles: badges follow the wider artwork's corner.",
		tags: ["max", "landscape", "tiles"],
		site: MAX,
		target: elementRegion('[data-shot="landscape"]', 12),
		dependencies: MAX_DEPS,
		extraChecks: async (page) => [
			expectCheck(
				"three badges on the landscape rail",
				(await badgeCountIn(page, '[data-shot="landscape"]')) === 3,
				"the landscape rail does not carry three badges",
			),
		],
	}),
]
