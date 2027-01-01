import { afterEach, describe, expect, it, vi } from "vitest"
import { NetflixVideos, getVideoId, type NetflixVideo } from "../../utils/netflix-videos"

// trimmed from a real pathEvaluator response for the "Super Buzzy Pilot Episodes" row
const jsonGraph = {
	videos: {
		"80057281": { title: { $type: "atom", value: "Stranger Things" } },
		"80077368": { ancestor: { $type: "ref", value: ["videos", "80057281"] } },
		"81437051": { title: { $type: "atom", value: "The Gentlemen" } },
		"81646429": { ancestor: { $type: "ref", value: ["videos", "81437051"] } },
		"81771822": { releaseYear: { $type: "atom", value: 2025 }, summary: { $type: "atom", value: { type: "show" } } },
		"81786721": { releaseYear: { $type: "atom", value: 2026 }, summary: { $type: "atom", value: { type: "movie" } } },
	},
}

describe("Netflix cards", () => {
	afterEach(() => vi.useRealTimers())

	it("reads the episode id from the card link", () => {
		expect(getVideoId("/browse?jbv=80077368")).toBe("80077368")
		expect(getVideoId("/browse?foo=1&jbv=81646429")).toBe("81646429")
		expect(getVideoId("/title/80077368")).toBeNull()
		expect(getVideoId(null)).toBeNull()
	})

	it("looks up the shows for a row of episodes in one request", async () => {
		vi.useFakeTimers()
		const fetcher = vi.fn(async () => ({ ok: true, json: async () => ({ jsonGraph }) }) as Response)
		const titles = new NetflixVideos(fetcher)

		expect(titles.get("80077368")).toBeUndefined()
		expect(titles.get("81646429")).toBeUndefined()
		expect(titles.get("123")).toBeUndefined()
		await vi.runAllTimersAsync()

		expect(fetcher).toHaveBeenCalledOnce()
		const [, init] = fetcher.mock.calls[0] as unknown as [string, RequestInit]
		const body = decodeURIComponent(String(init.body))
		expect(body).toBe(
			'path=["videos",[80077368,81646429,123],["releaseYear","summary"]]&path=["videos",[80077368,81646429,123],"ancestor","title"]',
		)
		expect(titles.get("80077368")?.show).toBe("Stranger Things")
		expect(titles.get("81646429")?.show).toBe("The Gentlemen")
		expect(titles.get("123")?.show).toBeNull()
	})

	it("keeps reporting a lookup as pending until Netflix answers", async () => {
		vi.useFakeTimers()
		let answer!: (response: Response) => void
		const fetcher = vi.fn(() => new Promise<Response>((resolve) => (answer = resolve)))
		const titles = new NetflixVideos(fetcher)
		titles.get("80077368")
		await vi.advanceTimersByTimeAsync(100)
		expect(titles.get("80077368")).toBeUndefined()
		answer({ ok: true, json: async () => ({ jsonGraph }) } as Response)
		await vi.runAllTimersAsync()
		expect(titles.get("80077368")?.show).toBe("Stranger Things")
		expect(fetcher).toHaveBeenCalledOnce()
	})

	it("leaves the episodes unrated instead of retrying when Netflix refuses", async () => {
		vi.useFakeTimers()
		const fetcher = vi.fn(async () => ({ ok: false, status: 412 }) as Response)
		const titles = new NetflixVideos(fetcher)
		titles.get("80077368")
		await vi.runAllTimersAsync()
		expect(titles.get("80077368")).toEqual({ mediaType: null, year: null, show: null })
		await vi.runAllTimersAsync()
		expect(fetcher).toHaveBeenCalledOnce()
	})

	it("reads whether a card is a film or a show, and when", async () => {
		vi.useFakeTimers()
		const fetcher = vi.fn(async () => ({ ok: true, json: async () => ({ jsonGraph }) }) as Response)
		const videos = new NetflixVideos(fetcher)
		videos.get("81771822")
		videos.get("81786721")
		await vi.runAllTimersAsync()
		// a show's year is its latest season, so it only bounds when the show began
		expect(videos.get("81771822")).toEqual({ mediaType: "tv", year: "by 2025", show: null })
		expect(videos.get("81786721")).toEqual({ mediaType: "movie", year: "2026", show: null })
	})

	it("remembers what Netflix said for the next visit, but not a failed request or a video it left out", async () => {
		vi.useFakeTimers()
		let up = false
		const fetcher = vi.fn(async () =>
			up ? ({ ok: true, json: async () => ({ jsonGraph }) } as Response) : ({ ok: false, status: 503 } as Response),
		)
		let kept: [string, NetflixVideo][] | undefined
		const store = { load: async () => kept, save: async (videos: typeof kept) => void (kept = videos) }
		const down = new NetflixVideos(fetcher, store)
		await down.load()
		down.get("81786721")
		await vi.runAllTimersAsync()
		expect(kept).toBeUndefined()

		up = true
		const first = new NetflixVideos(fetcher, store)
		await first.load()
		first.get("81786721")
		first.get("123")
		await vi.runAllTimersAsync()
		expect(kept?.map(([id]) => id)).toEqual(["81786721"])
		const next = new NetflixVideos(fetcher, store)
		await next.load()
		expect(next.get("81786721")).toEqual({ mediaType: "movie", year: "2026", show: null })
		expect(fetcher).toHaveBeenCalledTimes(2)
	})
})
