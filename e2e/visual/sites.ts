// The fixture pages and how many badges each should show.
export type Site = { name: string; url: string; badges: number }

export const SITES: Site[] = [
	{ name: "netflix", url: "https://www.netflix.com/browse", badges: 27 },
	{ name: "prime", url: "https://www.primevideo.com/storefront/home", badges: 14 },
	{ name: "max", url: "https://play.max.com/", badges: 9 },
]
export const site = (name: string) => SITES.find((entry) => entry.name === name)!
