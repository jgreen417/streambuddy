import { afterEach, describe, expect, it, vi } from "vitest"
import {
	fetchImdbScores,
	fetchLetterboxdRating,
	getLetterboxdSlug,
	guessLetterboxdSlug,
	parseLetterboxdTmdbId,
	parseFriendRatings,
	parseFriendRows,
	parseLetterboxdHtml,
	parseProfileGrid,
	parseRottenTomatoesSearch,
	TransientLookupError,
} from "../../utils/ratings"
import {
	getScoreColor,
	hasScore,
	isFallback,
	ratingSourcesKey,
	SCORE_COLORS,
	scoreOrder,
} from "../../utils/rating-sources"

const wrap = (json: string) => `<html><head><script type="application/ld+json">
/* <![CDATA[ */
${json}
/* ]]> */
</script></head></html>`

describe("parseLetterboxdHtml", () => {
	it("parses the CDATA-wrapped aggregate rating", () => {
		const html = wrap(
			'{"@type":"Movie","name":"Fight Club","aggregateRating":{"@type":"aggregateRating","bestRating":5,"ratingValue":4.27,"ratingCount":6170786,"worstRating":0.5}}',
		)
		expect(parseLetterboxdHtml(html)).toEqual({ rating: 4.27, rating_count: 6170786 })
	})

	it("parses JSON-LD without the CDATA wrapper", () => {
		const html = '<script type="application/ld+json">{"aggregateRating":{"ratingValue":3.5,"ratingCount":10}}</script>'
		expect(parseLetterboxdHtml(html)).toEqual({ rating: 3.5, rating_count: 10 })
	})

	it("returns null for a film with no ratings yet", () => {
		expect(parseLetterboxdHtml(wrap('{"@type":"Movie","name":"Unreleased"}'))).toBeNull()
	})

	it("returns null when there is no JSON-LD", () => {
		expect(parseLetterboxdHtml("<html></html>")).toBeNull()
	})

	it("returns null for malformed JSON", () => {
		expect(parseLetterboxdHtml(wrap("{not json"))).toBeNull()
	})
})

const friendRow = (name: string, rating: string) =>
	`<tr> <td class="col-member table-person"><div class="person-summary"> <h3 class="title-3"> <a href="/${name.toLowerCase()}/" class="name"> ${name} </a> </h3> </div></td> <td class="col-rating -padding-inline-large"> <span class="rating -green ${rating}"> ★★★★ </span> </td> </tr>`

describe("parseFriendRows", () => {
	it("reads names and half-star ratings, skipping friends who watched without rating", () => {
		const html = `<table>${friendRow("Sam", "rated-8")}${friendRow("Alex", "")}${friendRow("Jo &amp; Co", "rated-9")}${friendRow("Kim", "rated-1")}${friendRow("Lou &amp;lt;3", "rated-6")}</table>`
		expect(parseFriendRows(html)).toEqual([
			{ name: "Sam", rating: 4 },
			{ name: "Jo & Co", rating: 4.5 },
			{ name: "Kim", rating: 0.5 },
			{ name: "Lou &lt;3", rating: 3 },
		])
		expect(parseFriendRatings(html)).toEqual([4, 4.5, 0.5, 3])
	})

	it("returns an empty list when no friend has watched it", () => {
		expect(parseFriendRows("<table></table>")).toEqual([])
	})
})

describe("parseProfileGrid", () => {
	const item = (slug: string, rating = "") =>
		`<li class="griditem"> <div class="react-component" data-item-slug="${slug}" data-item-link="/film/${slug}/"></div> <p class="poster-viewingdata">${rating ? `<span class="rating -micro -darker ${rating}">★★★★</span>` : ""}</p> </li>`

	it("maps each logged film to the user's rating (0 when unrated)", () => {
		const html = `<ul>${item("dune-part-three", "rated-10")}${item("tony-2026", "rated-7")}${item("the-celebration")}</ul><div class="sidebar"><span class="rated-2"></span></div>`
		expect(parseProfileGrid(html)).toEqual([
			{ slug: "dune-part-three", rating: 5 },
			{ slug: "tony-2026", rating: 3.5 },
			{ slug: "the-celebration", rating: 0 },
		])
	})
})

describe("getLetterboxdSlug", () => {
	it("pulls the slug out of a film URL", () => {
		expect(getLetterboxdSlug("https://letterboxd.com/film/the-gray-man-2022/")).toBe("the-gray-man-2022")
		expect(getLetterboxdSlug("https://www.imdb.com/title/tt0903747/")).toBeUndefined()
		expect(getLetterboxdSlug(undefined)).toBeUndefined()
	})
})

describe("temporary failures", () => {
	const realFetch = globalThis.fetch
	afterEach(() => {
		globalThis.fetch = realFetch
	})
	const respond = (status: number, url = "https://letterboxd.com/tmdb/1/") =>
		(globalThis.fetch = vi.fn(
			async () => ({ ok: status < 400, status, url, text: async () => "" }) as unknown as Response,
		))

	it("throws on rate limits and challenges so callers don't cache them", async () => {
		respond(429)
		await expect(fetchLetterboxdRating(550)).rejects.toBeInstanceOf(TransientLookupError)
		respond(403)
		await expect(fetchImdbScores("tt0903747")).rejects.toBeInstanceOf(TransientLookupError)
	})

	it("treats a 404 as no rating", async () => {
		vi.resetModules()
		const fresh = await import("@/utils/ratings")
		respond(404)
		await expect(fresh.fetchLetterboxdRating(550)).resolves.toBeNull()
	})
})

describe("friends' ratings on a film", () => {
	const realFetch = globalThis.fetch
	afterEach(() => {
		globalThis.fetch = realFetch
	})
	const film = wrap('{"@type":"Movie","aggregateRating":{"ratingValue":3.9,"ratingCount":10}}')
	const respond = (friendsStatus: number) =>
		(globalThis.fetch = vi.fn(async (input: RequestInfo | URL) =>
			String(input).includes("/friends/")
				? ({
						ok: friendsStatus < 400,
						status: friendsStatus,
						url: String(input),
						text: async () => "<table></table>",
					} as unknown as Response)
				: ({
						ok: true,
						status: 200,
						url: "https://letterboxd.com/film/godland/",
						text: async () => film,
					} as unknown as Response),
		))

	it("tells none of your friends rated it apart from not knowing", async () => {
		vi.resetModules()
		const fresh = await import("@/utils/ratings")
		respond(200)
		expect((await fresh.fetchLetterboxdRating(900667, "buddy"))?.friends_count).toBe(0)
		respond(500)
		expect((await fresh.fetchLetterboxdRating(900667, "buddy"))?.friends_count).toBeUndefined()
	})
})

describe("getScoreColor", () => {
	const [red, orange, yellow, lightGreen, green] = SCORE_COLORS

	it("bands Letterboxd ratings on the /5 scale", () => {
		expect(getScoreColor("letterboxd", 1.2)).toBe(red)
		expect(getScoreColor("letterboxd", 2.5)).toBe(orange)
		expect(getScoreColor("letterboxd", 3.32)).toBe(yellow)
		expect(getScoreColor("letterboxd", 3.99)).toBe(lightGreen)
		expect(getScoreColor("letterboxd", 4.6)).toBe(green)
	})

	it("bands IMDb ratings higher, since TV skews towards 8", () => {
		expect(getScoreColor("imdb", 6.5)).toBe(red)
		expect(getScoreColor("imdb", 7.5)).toBe(orange)
		expect(getScoreColor("imdb", 8)).toBe(yellow)
		expect(getScoreColor("imdb", 8.4)).toBe(lightGreen)
		expect(getScoreColor("imdb", 9.5)).toBe(green)
	})
})

describe("guessLetterboxdSlug", () => {
	it("matches Letterboxd's slugs for plain titles", () => {
		expect(guessLetterboxdSlug("Fight Club")).toBe("fight-club")
		expect(guessLetterboxdSlug("Ocean's Eleven")).toBe("oceans-eleven")
		expect(guessLetterboxdSlug("Willy Wonka & the Chocolate Factory")).toBe("willy-wonka-the-chocolate-factory")
		expect(guessLetterboxdSlug("Amélie")).toBe("amelie")
		expect(guessLetterboxdSlug("Mission: Impossible II")).toBe("mission-impossible-ii")
	})
})

describe("parseLetterboxdTmdbId", () => {
	it("reads which TMDb film a page is", () => {
		expect(parseLetterboxdTmdbId('<body class="film" data-tmdb-id="550" data-tmdb-type="movie">')).toEqual({
			id: 550,
			type: "movie",
		})
		expect(parseLetterboxdTmdbId("<body>")).toBeNull()
	})
})

describe("Rotten Tomatoes search", () => {
	const page = `<search-page-result type="movie"><ul>
<search-page-media-row release-year="2023" tomatometer-score="95"><a href="https://www.rottentomatoes.com/m/past_lives" class="unset" data-qa="info-name" slot="title">Past Lives</a></search-page-media-row>
<search-page-media-row release-year="1998" tomatometer-score="40"><a href="https://www.rottentomatoes.com/m/past_lives_1998" class="unset" data-qa="info-name" slot="title">Past Lives</a></search-page-media-row>
</ul></search-page-result>
<search-page-result type="tvSeries"><ul>
<search-page-media-row startyear="2022" tomatometerscore="93"><a href="https://www.rottentomatoes.com/tv/the_bear" class="unset" data-qa="info-name" slot="title">The Bear</a></search-page-media-row>
</ul></search-page-result>`

	it("takes the Tomatometer of the row with the same title and year", () => {
		expect(parseRottenTomatoesSearch(page, "Past Lives", 2023, "movie")).toEqual({
			source: "rottentomatoes",
			rating: 95,
			rating_count: 0,
			url: "https://www.rottentomatoes.com/m/past_lives",
		})
		expect(parseRottenTomatoesSearch(page, "Past Lives", 2010, "movie")).toBeNull()
	})

	it("matches titles with apostrophes and prefers the exact year among remakes", () => {
		const rows = `<search-page-result type="movie">
<search-page-media-row release-year="1994" tomatometer-score="70"><a href="https://www.rottentomatoes.com/m/a" slot="title">Schindler&#39;s List</a></search-page-media-row>
<search-page-media-row release-year="1993" tomatometer-score="98"><a href="https://www.rottentomatoes.com/m/b" slot="title">Schindler&#39;s List</a></search-page-media-row>
</search-page-result>`
		expect(parseRottenTomatoesSearch(rows, "Schindler's List", 1993, "movie")?.rating).toBe(98)
		expect(parseRottenTomatoesSearch(rows, "シンドラーのリスト", 1993, "movie")).toBeNull()
	})

	it("keeps a 0% Tomatometer as a real score", () => {
		const zero = page.replace('tomatometer-score="95"', 'tomatometer-score="0"')
		const rating = parseRottenTomatoesSearch(zero, "Past Lives", 2023, "movie")!
		expect(rating.rating).toBe(0)
		expect(hasScore("rottentomatoes", rating.rating)).toBe(true)
		expect(hasScore("letterboxd", 0)).toBe(false)
	})

	it("reads series rows, which spell their attributes without hyphens", () => {
		expect(parseRottenTomatoesSearch(page, "The Bear", 2022, "tv")?.rating).toBe(93)
		expect(parseRottenTomatoesSearch(page, "Past Lives", 2023, "tv")).toBeNull()
	})
})

describe("score order", () => {
	const key = (filmScore: string, seriesScore: string, mini = true, rt = false) =>
		ratingSourcesKey({ filmScore, seriesScore, miniseriesLetterboxd: mini, rottenTomatoes: rt } as never)

	it("fills a missing film score from Letterboxd, then IMDb", () => {
		expect(scoreOrder(key("metacritic", "imdb"), "movie")).toEqual(["metacritic", "letterboxd", "imdb"])
		expect(scoreOrder(key("letterboxd", "imdb"), "movie")).toEqual(["letterboxd", "imdb"])
	})

	it("tries Letterboxd first for miniseries only when the tick is on", () => {
		expect(scoreOrder(key("letterboxd", "imdb"), "tv", true)).toEqual(["letterboxd", "imdb"])
		expect(scoreOrder(key("letterboxd", "imdb"), "tv", false)).toEqual(["imdb"])
		expect(scoreOrder(key("letterboxd", "imdb", false), "tv", true)).toEqual(["imdb"])
	})

	it("skips Rotten Tomatoes until it is switched on", () => {
		expect(scoreOrder(key("rottentomatoes", "imdb"), "movie")).toEqual(["letterboxd", "imdb"])
		expect(scoreOrder(key("rottentomatoes", "imdb", true, true), "movie")[0]).toBe("rottentomatoes")
	})

	it("names the source only when a fallback filled in", () => {
		expect(isFallback(key("letterboxd", "imdb"), "movie", "imdb")).toBe(true)
		expect(isFallback(key("letterboxd", "imdb"), "movie", "letterboxd")).toBe(false)
	})
})
