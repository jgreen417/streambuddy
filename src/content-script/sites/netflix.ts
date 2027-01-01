import { fetchNetflixMetadata, parseNetflixCredits, type NetflixCredits } from "@/utils/netflix-credits"
import { NetflixVideos, getVideoId, type NetflixVideo } from "@/utils/netflix-videos"
import type { RatingsSite } from "./types"

// whether a card is a film or a show, its year, and an episode's series, as Netflix tells it (see netflix-videos.ts)
const VIDEOS_KEY = "netflixVideos"
const videos = new NetflixVideos(undefined, {
	load: async () => (await browser.storage.local.get(VIDEOS_KEY))[VIDEOS_KEY] as [string, NetflixVideo][] | undefined,
	save: (kept) => browser.storage.local.set({ [VIDEOS_KEY]: kept }),
})
const videoOf = (card: HTMLElement) => {
	const id = getVideoId(card.getAttribute("href"))
	return id ? videos.get(id) : null
}

// labelled with the episode name, so the series title is looked up
const isEpisodeCard = (card: HTMLElement) => card.dataset.uia === "episodic-card"

// Netflix's metadata for the title on /watch/{id}, which marks when its credits start
let playing: { id: string; credits?: NetflixCredits | null } | null = null
function creditsMetadata() {
	const id = location.pathname.match(/^\/watch\/(\d+)/)?.[1]
	if (!id) return undefined
	if (playing?.id !== id) {
		const current: NonNullable<typeof playing> = { id }
		playing = current
		fetchNetflixMetadata(id).then((json) => {
			current.credits = parseNetflixCredits(json)
		})
	}
	return playing.credits ?? undefined
}

export const netflixSite: RatingsSite = {
	service: "Netflix",
	// Netflix draws its "Recently added" and "Leaving soon" tags into the bottom of the boxart; the top-right is clear
	badge: { corner: "top", right: "calc(0.2vw + 3px)", zIndex: "2" },
	titleCards: () => [
		document.querySelectorAll(
			'a[data-uia="standard-card"]:not(.sb-seen), a[data-uia="progress-card"]:not(.sb-seen), a[data-uia="ranked-card"]:not(.sb-seen), a[data-uia="episodic-card"]:not(.sb-seen)',
		),
	],
	seenMarker: (card) => card,
	cleanTitle(card) {
		const video = videoOf(card)
		if (isEpisodeCard(card)) return video?.show || undefined
		// held back until Netflix says whether it's a film or a show, and when (see titlePending)
		return video === undefined ? undefined : card.getAttribute("aria-label")?.split(" (")[0]
	},
	mediaType(card, url) {
		if (isEpisodeCard(card) || url.includes("genre/83")) return "tv"
		if (url.includes("genre/34399")) return "movie"
		return videoOf(card)?.mediaType ?? null
	},
	titleYear: (card) => (isEpisodeCard(card) ? undefined : (videoOf(card)?.year ?? undefined)),
	titlePending: (card) => videoOf(card) === undefined,
	ready: () => videos.load(),
	onTitlesKnown(callback) {
		videos.onAnswer = callback
	},
	badgeHost(card) {
		const host = card.closest<HTMLElement>("div[data-virtual-slot]") ?? card.parentElement
		if (!host) return null
		return { host, corner: "top" }
	},
	rowItem: (card) => card.closest<HTMLElement>("[data-virtual-slot]") ?? card.parentElement ?? card,
	searchGrids: () =>
		Array.from(document.querySelectorAll<HTMLElement>('[data-uia="search-page"] section[data-uia="gallery"]')),
	isPlayerPage: () => location.pathname.startsWith("/watch"),
	creditsMetadata,
	playingTitle: (metadata) => metadata?.title ?? document.querySelector('[data-uia="video-title"] h4')?.textContent,
	playingEpisode(metadata) {
		if (!metadata || metadata.movie) return undefined
		const episode = metadata.episode
		return episode?.last ? { show: metadata.title, season: episode.season, episode: episode.number } : null
	},
	endScreenShowing: () => !!document.querySelector('[data-uia="postplay-player-space"]'),
	// Netflix previews the next title bottom right, so the pill lines up with its back arrow bottom left
	placeReview(review) {
		review.classList.add("sb-review-left")
		const back = document.querySelector('[data-uia="control-nav-back"]')?.getBoundingClientRect()
		if (back?.width) review.style.setProperty("--sb-review-left", `${Math.round(back.left)}px`)
	},
}
