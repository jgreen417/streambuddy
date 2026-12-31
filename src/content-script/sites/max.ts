import { max } from "@/playback/sites/max"
import { episodeFromPlayer, gridsAround, text } from "./dom"
import { markedCreditsFromEnd } from "../credits-marker"
import type { RatingsSite } from "./types"

// A tile's label is "⁦⁨⁨Title⁩⁩. ⁨1 of 20⁩. ⁨⁨Leaving Soon⁩⁩⁩": the title is the first isolated run
export function fixTitle(label: string | null | undefined): string | undefined {
	if (!label) return undefined
	const firstPart = label.includes("⁩") ? label.slice(0, label.indexOf("⁩")) : label
	const title = firstPart
		.replaceAll(/[⁦-⁩‎‏]/g, "")
		// a Top 10 row's place ("Number 2: Lanterns") and a year some titles carry ("Friday The 13Th (2009)")
		.replace(/^Number \d+:\s*/, "")
		.replace(/\s*\(\d{4}\)$/, "")
		.trim()
	return title || undefined
}

// the label's title part as Max wrote it, year included
const rawTitle = (card: HTMLElement) =>
	card
		.getAttribute("aria-label")
		?.split("⁩")[0]
		.replaceAll(/[⁦-⁩‎‏]/g, "")
		.trim()

const TITLE_PAGES = ["show", "series", "movie", "topical", "standalone"]

export const maxSite: RatingsSite = {
	service: "HBO",
	badge: { corner: "bottom", zIndex: "2" },
	titleCards: () => [document.querySelectorAll("a[class*='StyledTileLinkNormal-']:not(.sb-seen)")],
	seenMarker: (card) => card,
	cleanTitle(card) {
		const href = card.getAttribute("href") || ""
		if (!TITLE_PAGES.some((page) => href.includes(page))) return undefined
		return fixTitle(card.getAttribute("aria-label")) ?? card.querySelector("p[class*='md_strong-']")?.textContent ?? ""
	},
	titleYear: (card) => /\((\d{4})\)\s*$/.exec(rawTitle(card) ?? "")?.[1],
	mediaType(card) {
		const href = card.getAttribute("href") || ""
		if (href.includes("show") || href.includes("series")) return "tv"
		if (href.includes("movie")) return "movie"
		return null
	},
	// the tile link itself is unpositioned; the poster container is the relative box
	badgeHost: (card) => ({
		host: card.querySelector<HTMLElement>('[data-testid$="_tileImage"]') ?? card,
		corner: "bottom",
	}),
	rowItem: (card) => card,
	searchGrids: () => gridsAround('a[data-testid$="_tile"]', 'a[data-testid$="_tile"]'),
	isPlayerPage: () => location.pathname.includes("/video/watch"),
	creditsFromEnd: markedCreditsFromEnd,
	playingTitle: () => document.title,
	// the player can be missing its show title
	playingEpisode: () => episodeFromPlayer(text('[data-testid="player-ux-season-episode"]'), max.showTitle()),
	endScreenShowing: () => false,
	// the end screen's "Watch Now" row sits bottom left, so the pill lines up with its bottom edge and mirrors its inset
	placeReview(review) {
		const watch = document.querySelector('[data-testid="play_button"]')?.getBoundingClientRect()
		if (!watch?.height) {
			review.style.removeProperty("--sb-review-bottom")
			review.style.removeProperty("--sb-review-right")
			return
		}
		review.style.setProperty("--sb-review-bottom", `${Math.round(innerHeight - watch.bottom)}px`)
		review.style.setProperty("--sb-review-right", `${Math.round(watch.left)}px`)
	},
}
