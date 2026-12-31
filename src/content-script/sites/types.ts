// What the ratings features (card badges, search sorting, episode chips, the review pill and watch stats) need to know
// about a streaming site. Everything site-specific lives in an adapter (sites/*.ts); shared-functions.ts is the same
// on every service. The playback engine has its own adapters in playback/sites/.
import type { StreamingService } from "@/constants/streamingServices"
import type { PlayerClock } from "@/utils/credits-review"
import type { NetflixCredits } from "@/utils/netflix-credits"
import type { PlayingEpisode } from "@/utils/series-finale"

export type MediaType = "tv" | "movie" | null

// where a card's badge goes: the box it's appended to and the corner of the artwork it sits in
export type BadgeHost = {
	// the badge's positioned parent; made relative when the site leaves it static
	host: HTMLElement
	corner: "top" | "bottom"
	// a bottom badge sits this fraction of the artwork's height higher (Prime's channel logo)
	raise?: number
	// false when there's no artwork to line the badge up with, so it keeps its default offsets
	fit?: boolean
}

export type RatingsSite = {
	service: StreamingService
	// the badge's starting position until it's fitted to the artwork, and its stacking over the card
	badge: { corner: "top" | "bottom"; right?: string; zIndex: string }
	// the cards to rate, one list per kind of card: the kind is passed back to cleanTitle and seenMarker
	titleCards(): Array<ArrayLike<Element>>
	// the element that carries the "already picked up" class for a card of that kind
	seenMarker(card: HTMLElement, kind: number): HTMLElement | null
	cleanTitle(card: HTMLElement, kind: number): string | undefined
	mediaType(card: HTMLElement, url: string): MediaType
	// the year a card gives for its title, where it gives one, to tell remakes and namesakes apart
	titleYear?(card: HTMLElement): string | undefined
	// true where a card's label can be anything (the beta's sites): a badge only shows when TMDb's title for the
	// match is the card's own, not a near miss
	exactTitles?: boolean
	// true while a card's title is still being worked out elsewhere, so it's picked up again on a later pass
	titlePending?(card: HTMLElement): boolean
	// what the site's code keeps between visits, loaded before the first scan
	ready?(): Promise<void>
	// calls back when titles that were pending become known, so their cards are picked up at once, not on the next tick
	onTitlesKnown?(callback: () => void): void
	// false on pages that list titles which aren't recommendations (Prime's extras and trailers)
	ratesCards?(): boolean
	badgeHost(card: HTMLElement): BadgeHost | null
	// the element hidden or faded along with the card by the row filters
	rowItem(card: HTMLElement): HTMLElement
	searchGrids(): HTMLElement[]
	isPlayerPage(): boolean
	// the service's own metadata for what's playing, when it marks its credits
	creditsMetadata?(): NetflixCredits | undefined
	// where the player is in the title, when its <video> doesn't say (Disney+'s restarts at every seek)
	playerClock?(): PlayerClock | null
	// seconds of end credits up to the end of the video, where the service's player marks them (Prime Video, Max, Disney+)
	creditsFromEnd?(video: PlayerClock): number | undefined
	// the raw title of what's playing, before the shared clean-up
	playingTitle(metadata: NetflixCredits | undefined): string | null | undefined
	// undefined for a film, null for an episode that isn't a limited series' finale (or can't be placed in its show)
	playingEpisode(metadata: NetflixCredits | undefined): PlayingEpisode | null | undefined
	// the service's end screen is up, which it shows when the credits start
	endScreenShowing(video: PlayerClock): boolean
	// moves the review pill clear of the service's own end-of-film controls
	placeReview(review: HTMLElement): void
}
