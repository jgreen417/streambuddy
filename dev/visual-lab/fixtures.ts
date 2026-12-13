// The fixture pages bundled with the lab: the existing e2e/visual/fixtures/*.html pages, served by the visual
// harness with the harness's seeded ratings. They need no captures, so a clean checkout always has states to open.
import type { LabState } from "./model"

/** The states every lab run offers, whether or not any live captures have been saved. */
export const FIXTURE_STATES: LabState[] = [
	{
		id: "fixture-netflix-browse",
		kind: "fixture",
		service: "netflix",
		serviceName: "Netflix",
		name: "Browse",
		url: "https://www.netflix.com/browse",
		viewport: { width: 1440, height: 900 },
		badges: 27,
		interactive: false,
		limitations: [
			"Hand-authored fixture page, not a saved live site.",
			"Cards and ratings come from the seeded fixture cache; no live Netflix requests.",
		],
	},
	{
		id: "fixture-netflix-title-page",
		kind: "fixture",
		service: "netflix",
		serviceName: "Netflix",
		name: "Title page",
		url: "https://www.netflix.com/title/80057281",
		viewport: { width: 1440, height: 900 },
		interactive: false,
		limitations: [
			"Hand-authored fixture page, not a saved live site.",
			"Episode chips use the seeded fixture ratings; no live title data, so the badge count is not fixed.",
		],
	},
	{
		id: "fixture-prime-storefront",
		kind: "fixture",
		service: "prime",
		serviceName: "Prime Video",
		name: "Storefront",
		url: "https://www.primevideo.com/storefront/home",
		viewport: { width: 1440, height: 900 },
		badges: 14,
		interactive: false,
		limitations: [
			"Hand-authored fixture page, not a saved live site.",
			"Cards and ratings come from the seeded fixture cache; no live Prime Video requests.",
		],
	},
	{
		id: "fixture-max-home",
		kind: "fixture",
		service: "max",
		serviceName: "HBO Max",
		name: "Home",
		url: "https://play.max.com/",
		viewport: { width: 1440, height: 900 },
		badges: 9,
		interactive: false,
		limitations: [
			"Hand-authored fixture page, not a saved live site.",
			"Cards and ratings come from the seeded fixture cache; no live Max requests.",
		],
	},
]
