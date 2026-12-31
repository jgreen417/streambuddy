// Answers the rating sites the way the live ones would, after a fixed delay per site, so a lookup's cost is its
// round trips. Every title is found: TMDb returns the card's own title, Letterboxd has a film page for it, IMDb a
// score. What's timed is how the requests are ordered and overlapped, not what they say.
import type { Route } from "@playwright/test"
import { guessLetterboxdSlug } from "@/utils/ratings"

// one round trip to each site, as measured from Sydney on a home connection (rounded); Letterboxd and Rotten
// Tomatoes send whole HTML pages
export const LATENCY_MS: Record<string, number> = {
	"api.themoviedb.org": 150,
	"letterboxd.com": 300,
	"caching.graphql.imdb.com": 200,
	"www.rottentomatoes.com": 400,
}
export const STUB_HOSTS = new RegExp(
	`^https://(${Object.keys(LATENCY_MS)
		.map((host) => host.replaceAll(".", "\\."))
		.join("|")})/`,
)

export type Logged = { host: string; path: string; start: number; end: number }

const hash = (text: string) => {
	let value = 0
	for (const char of text) value = (value * 31 + char.charCodeAt(0)) >>> 0
	return value
}
// the TMDb id a title is given, the same every run; a third of them are shows
const idFor = (slug: string) => 10_000 + (hash(slug) % 900_000)
const isShow = (slug: string) => hash(slug) % 3 === 0

export function createStub(t0: () => number) {
	const log: Logged[] = []
	const slugs = new Map<number, string>()
	const answer = (path: string, url: URL, body: string | null) => {
		if (url.hostname === "api.themoviedb.org") {
			const search = /^\/3\/search\/(\w+)$/.exec(url.pathname)
			if (search) {
				const title = url.searchParams.get("query") ?? ""
				const slug = guessLetterboxdSlug(title)
				const id = idFor(slug)
				slugs.set(id, slug)
				const type = search[1] === "multi" ? (isShow(slug) ? "tv" : "movie") : search[1]
				// the card's own year when it names one, so the cached match isn't rejected as another title next visit
				const year = url.searchParams.get("year") ?? url.searchParams.get("first_air_date_year") ?? "2021"
				const result = {
					id,
					media_type: type,
					[type === "tv" ? "name" : "title"]: title,
					[type === "tv" ? "first_air_date" : "release_date"]: `${year}-05-04`,
					vote_average: 7.1,
					vote_count: 2400,
					genre_ids: [18],
					poster_path: null,
				}
				return { json: { page: 1, results: [result], total_results: 1 } }
			}
			if (/\/watch\/providers$/.test(url.pathname)) return { json: { results: {} } }
			const details = /^\/3\/(movie|tv)\/(\d+)(\/external_ids)?$/.exec(url.pathname)
			if (details) {
				const ids = { imdb_id: `tt${2_000_000 + Number(details[2])}` }
				const name = slugs.get(Number(details[2])) ?? "title"
				return { json: details[3] ? ids : { type: "Scripted", title: name, name, external_ids: ids } }
			}
		}
		if (url.hostname === "letterboxd.com") {
			const tmdb = /^\/tmdb\/(\d+)\/$/.exec(path)?.[1]
			if (tmdb) {
				const slug = slugs.get(Number(tmdb))
				return slug
					? { status: 302, headers: { location: `https://letterboxd.com/film/${slug}/` } }
					: { status: 404, body: "" }
			}
			const film = /^\/film\/([^/]+)\/$/.exec(path)?.[1]
			if (film) {
				const ld = JSON.stringify({ aggregateRating: { ratingValue: 3.4, ratingCount: 25_000 } })
				return {
					contentType: "text/html",
					body: `<div data-tmdb-id="${idFor(film)}" data-tmdb-type="movie"></div><script type="application/ld+json">${ld}</script>`,
				}
			}
			if (/\/friends\/film\//.test(path)) return { contentType: "text/html", body: "<table></table>" }
			return { status: 404, body: "" }
		}
		if (url.hostname === "caching.graphql.imdb.com") {
			// a service worker's request body isn't readable here; every query these pages make is for a title's scores
			if (!/episodes\(/.test(body ?? ""))
				return {
					json: {
						data: {
							title: {
								ratingsSummary: { aggregateRating: 7.3, voteCount: 41_000 },
								metacritic: { metascore: { score: 68, reviewCount: 30 }, url: "https://www.metacritic.com/x/" },
							},
						},
					},
				}
		}
		return { status: 404, body: "" }
	}
	const handle = async (route: Route) => {
		const request = route.request()
		const url = new URL(request.url())
		const start = t0()
		await new Promise((done) => setTimeout(done, LATENCY_MS[url.hostname] ?? 0))
		log.push({ host: url.hostname, path: url.pathname + url.search, start, end: t0() })
		await route.fulfill(answer(url.pathname, url, request.postData()))
	}
	return { log, handle }
}
