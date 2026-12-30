// Every supported service, keyed as in the settings. The other keys are stored too (statsKey in the watch-time log and
// seen-titles lists), so none of them can change. Plain data: the manifests read this file at build time.
export const SERVICES = {
	Netflix: {
		name: "Netflix",
		statsKey: "netflix",
		feature: "netflix",
		// whether streamBuddy can tell when an ad plays there; "Skip ads" only shows for those that can
		skipsAds: true,
		// a search for a title is appended to this
		search: "https://www.netflix.com/search?q=",
		script: "src/content-script/netflix.ts",
		matches: ["*://*.netflix.com/*", "*://*.netflix.ca/*", "*://*.netflix.com.au/*"],
	},
	Amazon: {
		name: "Prime Video",
		statsKey: "amazon",
		feature: "prime",
		skipsAds: true,
		search: "https://www.primevideo.com/search/ref=atv_nb_sug?ie=UTF8&phrase=",
		script: "src/content-script/amazon.ts",
		matches: [
			"*://*.primevideo.com/*",
			"*://*.amazon.com/*",
			"*://*.amazon.co.jp/*",
			"*://*.amazon.de/*",
			"*://*.amazon.co.uk/*",
			"*://*.amazon.ca/*",
			"*://*.amazon.fr/*",
			"*://*.amazon.it/*",
			"*://*.amazon.es/*",
			"*://*.amazon.in/*",
		],
	},
	HBO: {
		name: "HBO Max",
		statsKey: "hbo",
		feature: "hbo",
		skipsAds: true,
		search: "https://play.hbomax.com/search?q=",
		script: "src/content-script/max.ts",
		matches: ["*://*.max.com/*", "*://*.hbomax.com/*"],
	},
	Disney: {
		name: "Disney+",
		statsKey: "disney",
		feature: "disney",
		skipsAds: false,
		// its search page takes no query from the address
		search: null,
		script: "src/content-script/disney.ts",
		matches: ["*://*.disneyplus.com/*"],
	},
	Crunchyroll: {
		name: "Crunchyroll",
		statsKey: "crunchyroll",
		feature: "crunchyroll",
		skipsAds: false,
		search: "https://www.crunchyroll.com/search?q=",
		script: "src/content-script/crunchyroll.ts",
		matches: ["*://*.crunchyroll.com/*"],
	},
	Tubi: {
		name: "Tubi",
		statsKey: "tubi",
		feature: "tubi",
		skipsAds: true,
		search: "https://tubitv.com/search/",
		script: "src/content-script/tubi.ts",
		matches: ["*://*.tubitv.com/*"],
	},
	// the beta, on the sites in BETA_SITES that the viewer has turned it on for: ratings and speed only. Its script is
	// registered at run time (background/beta-sites.ts), so it has no fixed matches.
	Beta: {
		name: "Beta sites",
		statsKey: "beta",
		feature: "beta",
		skipsAds: false,
		search: null,
		script: "src/content-script/beta.ts",
		matches: [],
	},
} as const

export type StreamingService = keyof typeof SERVICES
export type FeatureSite = (typeof SERVICES)[StreamingService]["feature"]

// the services with an adapter of their own: everything but the beta
export const streamingServices = (Object.keys(SERVICES) as StreamingService[]).filter((service) => service !== "Beta")

// a search on the service for the title, where the service's search page takes one from the address
export function searchOn(service: StreamingService, title: string) {
	const search = SERVICES[service].search
	return search ? search + encodeURIComponent(title) : undefined
}

// display names by the key the stats are stored under
export const SERVICE_NAMES_BY_STATS_KEY: Record<string, string> = Object.fromEntries(
	Object.values(SERVICES).map((service) => [service.statsKey, service.name]),
)

// The service whose content script runs on this host, for the popup's check of the tab it was opened on. Read from
// the same match patterns, so the popup never claims a site the extension doesn't run on.
export function serviceForHost(hostname: string) {
	return streamingServices.find((service) =>
		SERVICES[service].matches.some((match) => {
			const domain = match.replace(/^\*:\/\/\*\./, "").replace(/\/\*$/, "")
			return hostname === domain || hostname.endsWith(`.${domain}`)
		}),
	)
}

// "Netflix, Prime Video and HBO Max", for copy that says where streamBuddy works
const names = streamingServices.map((service) => SERVICES[service].name)
export const SUPPORTED_SERVICE_NAMES = `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`

// Services streamBuddy doesn't cover yet. The popup names one when it's opened on its site and offers the beta there,
// which asks the browser for that site alone. Only these sites: the beta is for legal streaming services, and an
// "any site" permission would warn every user and slow every store review.
export const BETA_SITES = [
	{ name: "Apple TV+", host: /^tv\.apple\.com$/i, matches: ["*://tv.apple.com/*"] },
	{ name: "Paramount+", host: /(^|\.)paramountplus\.com$/i, matches: ["*://*.paramountplus.com/*"] },
	{ name: "Hulu", host: /(^|\.)hulu\.com$/i, matches: ["*://*.hulu.com/*"] },
	{ name: "Peacock", host: /(^|\.)peacocktv\.com$/i, matches: ["*://*.peacocktv.com/*"] },
	{ name: "Stan", host: /(^|\.)stan\.com\.au$/i, matches: ["*://*.stan.com.au/*"] },
	{ name: "Binge", host: /(^|\.)binge\.com\.au$/i, matches: ["*://*.binge.com.au/*"] },
	{ name: "Mubi", host: /(^|\.)mubi\.com$/i, matches: ["*://*.mubi.com/*"] },
	{ name: "the Criterion Channel", host: /(^|\.)criterionchannel\.com$/i, matches: ["*://*.criterionchannel.com/*"] },
	{ name: "Plex", host: /^(watch|app)\.plex\.tv$/i, matches: ["*://watch.plex.tv/*", "*://app.plex.tv/*"] },
] as const

export type BetaSite = (typeof BETA_SITES)[number]
export const betaSiteForHost = (hostname: string) => BETA_SITES.find(({ host }) => host.test(hostname))
