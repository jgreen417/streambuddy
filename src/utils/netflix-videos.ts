import { logLookupFailure } from "@/utils/log"
import { readNetflixFacts, type NetflixFacts } from "./netflix-facts"
// Netflix's cards carry only a title, so whether each is a film or a show, and its year, come from Netflix's own
// pathEvaluator. Episode cards ("Super Buzzy Pilot Episodes") are labelled with the episode name and show the series
// only as a logo, so their series title comes from it too: videos[episode].ancestor.title.
const PATH_EVALUATOR = "/nq/website/memberapi/release/pathEvaluator?original_path=%2Fshakti%2Fmre%2FpathEvaluator"
const BATCH_DELAY_MS = 50

type Atom<T> = { $type: "atom"; value?: T }
type Ref = { $type: "ref"; value: [string, string] }
type Video = { title?: Atom<string>; ancestor?: Ref; releaseYear?: Atom<number>; summary?: Atom<{ type?: string }> }
type JsonGraph = { videos?: Record<string, Video> }
export type NetflixVideo = NetflixFacts & { show: string | null }
const UNKNOWN: NetflixVideo = { mediaType: null, year: null, show: null }

// What Netflix says of each video id in a pathEvaluator response; an episode's show is null for anything else.
export function parseVideos(ids: string[], graph: JsonGraph | undefined): Map<string, NetflixVideo> {
	const videos = graph?.videos ?? {}
	return new Map(
		ids.map((id) => {
			const video = videos[id]
			const showId = video?.ancestor?.value?.[1]
			const show = (showId && videos[showId]?.title?.value) || null
			return [id, { ...readNetflixFacts(video?.summary?.value?.type, video?.releaseYear?.value), show }]
		}),
	)
}

export function getVideoId(href: string | null): string | null {
	return href?.match(/[?&]jbv=(\d+)/)?.[1] ?? null
}

// Firefox sends a content script's own fetch as the extension, which Netflix refuses; content.fetch goes as the page.
// Chrome's content-script fetch already goes as the page.
const pageFetch: typeof fetch = (...args) =>
	((globalThis as { content?: { fetch?: typeof fetch } }).content?.fetch ?? fetch)(...args)

// What Netflix said of each video, kept between visits so a card that's been seen before is rated without waiting
// for Netflix again. A video's type, year and series don't change; the most recently answered are kept.
export type VideoStore = {
	// oldest first; a list, as an object keyed by numeric ids would sort them by number
	load(): Promise<[string, NetflixVideo][] | undefined>
	save(videos: [string, NetflixVideo][]): Promise<void>
}
const KEPT_VIDEOS = 5000
const SAVE_DELAY_MS = 3000

export class NetflixVideos {
	private videos = new Map<string, NetflixVideo>()
	private queued = new Set<string>()
	private inFlight = new Set<string>()
	private timer: ReturnType<typeof setTimeout> | undefined
	private saveTimer: ReturnType<typeof setTimeout> | undefined
	// told once each reply is in, so the cards waiting on it are rated straight away
	onAnswer: () => void = () => {}

	constructor(
		private fetcher: typeof fetch = pageFetch,
		private store?: VideoStore,
	) {}

	// the videos kept from earlier visits; answers already in this page win
	async load() {
		const kept = await this.store?.load().catch(() => undefined)
		const fresh = this.videos
		this.videos = new Map(Array.isArray(kept) ? kept : [])
		for (const [id, video] of fresh) this.remember(id, video)
	}

	private remember(id: string, video: NetflixVideo) {
		// re-inserted, so the map's order is oldest answer first
		this.videos.delete(id)
		this.videos.set(id, video)
	}

	private scheduleSave() {
		if (!this.store || this.saveTimer) return
		this.saveTimer = setTimeout(() => {
			this.saveTimer = undefined
			const kept = [...this.videos].filter(([, video]) => video.mediaType || video.show).slice(-KEPT_VIDEOS)
			void this.store?.save(kept).catch(() => {})
		}, SAVE_DELAY_MS)
	}

	// What Netflix said, or undefined while it's being asked (callers retry on their next pass)
	get(id: string): NetflixVideo | undefined {
		if (this.videos.has(id)) return this.videos.get(id)
		if (this.inFlight.has(id)) return undefined
		this.queued.add(id)
		this.timer ??= setTimeout(() => this.flush(), BATCH_DELAY_MS)
		return undefined
	}

	private async flush() {
		this.timer = undefined
		const ids = [...this.queued]
		this.queued.clear()
		for (const id of ids) this.inFlight.add(id)
		let videos = new Map<string, NetflixVideo>()
		try {
			const numbers = ids.map(Number)
			const paths = [
				["videos", numbers, ["releaseYear", "summary"]],
				["videos", numbers, "ancestor", "title"],
			]
			const response = await this.fetcher(`${location.origin}${PATH_EVALUATOR}`, {
				method: "POST",
				credentials: "include",
				headers: { "content-type": "application/x-www-form-urlencoded" },
				body: paths.map((path) => "path=" + encodeURIComponent(JSON.stringify(path))).join("&"),
			})
			if (!response.ok) throw new Error(`pathEvaluator ${response.status}`)
			videos = parseVideos(ids, (await response.json()).jsonGraph)
		} catch (error) {
			logLookupFailure("Netflix title lookup failed:", error)
		}
		// anything Netflix didn't answer for stays unknown rather than retrying on every pass
		for (const id of ids) {
			this.remember(id, videos.get(id) ?? UNKNOWN)
			this.inFlight.delete(id)
		}
		if (videos.size) this.scheduleSave()
		this.onAnswer()
	}
}
