// Finds the title cards on the page, gets each one's rating (from the cache or a lookup) and badges it. Also fades
// and hides cards per the row settings and re-sorts search results by rating.
import { watch } from "vue"
import { debugLog } from "@/utils/log"
import { CheckedCards, sameTitle } from "@/utils/tmdb"
import { RowPresentation, isBelowRatingCutoff } from "@/utils/row-presentation"
import { SearchRatingSort } from "@/utils/page-features"
import { badgeLook } from "@/utils/page-feature-styles"
import { SERVICES } from "@/constants/streamingServices"
import { localDateKey } from "@/utils/stats"
import {
	TMDB_LOW_RATING,
	getRatingRank,
	getRatingVoteCount,
	isDimmed,
	placeBadge,
	renderBadge,
	revealBadge,
} from "./badge"
import {
	REFRESH_DAYS,
	cached,
	getDiffInDays,
	isCacheCurrent,
	lookupMovieInfo,
	scheduleCacheSave,
	today,
	type MovieInfo,
} from "./cache"
import { getPersonalStatus, loggedRating } from "./profile"
import { overrideFor } from "./overrides"
import { settings } from "@/stores/settings"
import { ratingSources } from "./settings"
import { hasScore } from "@/utils/rating-sources"
import type { RatingsSite } from "./sites/types"
import { queueSeenTitle } from "./watch-stats"

// the service this tab is on
let site: RatingsSite | null = null
export function startCards(service: RatingsSite) {
	site = service
	if (ratingsEnabled()) startShowRatingInterval()
	// switched on or off (popup, settings or the shortcut): draw or clear this tab's badges without a reload
	watch(ratingsEnabled, (enabled) => {
		if (enabled) startShowRatingInterval()
		else {
			stopRatingLoop?.()
			forgetCards()
		}
	})
}

// The same title often sits in several rows; share one lookup between all of its cards
const lookupsInFlight = new Map<string, Promise<MovieInfo | null>>()
const checkedCards = new CheckedCards()
// switching rating sources can turn an unrated title into a rated one, so a card is checked again under new sources
const temporaryResults = new Map<string, MovieInfo>()
const checkedKey = (title: string) => `${title}|${ratingSources()}`
async function getMovieInfo(
	title: string,
	card: HTMLElement,
	media_type: string | null = null,
	year: string | null = null,
) {
	const sources = ratingSources()
	const key = `${title}|${media_type ?? ""}|${year ?? ""}|${sources}`
	let lookup = lookupsInFlight.get(key)
	// a result kept out of the cache because a provider failed for a moment is reused until it's due a retry, so
	// other cards with the same title don't start their own lookups in the meantime
	const recent = temporaryResults.get(key)
	if (!lookup && recent && (recent.retryAfter ?? 0) > Date.now()) lookup = Promise.resolve(recent)
	if (!lookup) {
		lookup = lookupMovieInfo(title, media_type, year, sources)
			.then((info) => {
				if (info?.retryAfter) temporaryResults.set(key, info)
				else temporaryResults.delete(key)
				return info
			})
			.finally(() => lookupsInFlight.delete(key))
		lookupsInFlight.set(key, lookup)
	}
	const info = await lookup
	// the sources setting changed while this was being looked up: let the next pass look it up again
	if (sources !== ratingSources()) {
		releaseCard(card)
		return
	}
	if (info) setRatingOnCard(card, info, title)
	// no match, or TMDb unreachable: try this card again in a while rather than on every tick, and hand it back to
	// the scan so a site that skips seen cards (the beta) gets to that retry
	else {
		checkedCards.mark(card, checkedKey(title), Date.now() + 30_000)
		releaseCard(card)
	}
}

const rowPresentation = new RowPresentation()
const rowCardData = new WeakMap<HTMLElement, MovieInfo>()
const rowCardTitles = new WeakMap<HTMLElement, string>()
const rowCardDecorations = new WeakMap<HTMLElement, HTMLElement[]>()
// let the next pass pick the card up again
function releaseCard(card: HTMLElement) {
	card.classList.remove("sb-seen")
	card.closest("li")?.classList.remove("sb-seen")
}
// after the cache or a title fix changes: unrated cards are looked up again too, not just the badged ones
export function forgetCards() {
	checkedCards.clear()
	temporaryResults.clear()
	lookupsInFlight.clear()
	refreshRowPresentation(true)
}
// redrawAll: drop every card badge so the next pass draws it again (after a setting that changes how badges look)
export function refreshRowPresentation(redrawAll = false) {
	const stale = rowPresentation.prune((card) => {
		const retryAfter = rowCardData.get(card)?.retryAfter ?? Number.POSITIVE_INFINITY
		return (
			!redrawAll &&
			retryAfter > Date.now() &&
			site?.cleanTitle(card, card.dataset.cardTitle ? 0 : 1) === rowCardTitles.get(card)
		)
	})
	for (const card of stale) {
		rowCardDecorations.get(card)?.forEach((decoration) => decoration.remove())
		releaseCard(card)
		rowCardData.delete(card)
		searchSorting.forgetRating(card)
	}
	const enabled = ratingsEnabled()
	rowPresentation.refresh(
		{
			fadeWatched: !!enabled && settings.value.General.fadeWatched,
			hideBelow: !!enabled && settings.value.General.hideBelowRating,
		},
		(card) => {
			const data = rowCardData.get(card)
			return !!data && loggedRating(data) !== undefined
		},
		(card) => {
			const data = rowCardData.get(card)
			return (
				!!data &&
				isBelowRatingCutoff(
					data.source,
					data.source === "tmdb" ? data.score : (data.rating ?? 0),
					settings.value.General.dimBelowBand,
					getRatingVoteCount(data),
					TMDB_LOW_RATING,
				)
			)
		},
	)
}

const searchSorting = new SearchRatingSort()
export function updateSearchSorting() {
	if (!site || !settings.value.General.searchSort || !location.pathname.includes("search")) {
		searchSorting.clear()
		return
	}
	const grids = site.searchGrids()
	if (!grids.length) {
		searchSorting.clear()
		return
	}
	grids.forEach((grid) => searchSorting.update(grid))
}
// whether card ratings are switched on for the service the tab is on
export function ratingsEnabled() {
	return !!site && !!settings.value[site.service]?.showRating
}
function showRating() {
	return site?.ratesCards?.() ?? true
}
let stopRatingLoop: (() => void) | undefined
function startShowRatingInterval() {
	if (stopRatingLoop) return
	if (showRating()) addRating()
	// New cards get rated in the frame they appear in instead of on the next 1s tick. Player pages mutate
	// constantly and have no cards, so they're ignored; the interval stays as a safety net and to stop when switched off.
	let stopped = false
	let tickScheduled = false
	const scheduleTick = () => {
		if (stopped || tickScheduled || document.hidden) return
		tickScheduled = true
		// before the next frame is drawn, so a poster that's already rated never shows without its badge
		requestAnimationFrame(() => {
			tickScheduled = false
			if (!stopped && !site?.isPlayerPage() && showRating()) addRating()
		})
	}
	const observer = new MutationObserver(scheduleTick)
	observer.observe(document.body, { childList: true, subtree: true })
	globalThis.addEventListener("scroll", scheduleTick, { passive: true, capture: true })
	site?.onTitlesKnown?.(scheduleTick)
	const RatingInterval = setInterval(function () {
		refreshRowPresentation()
		if (!ratingsEnabled()) {
			stopRatingLoop?.()
			return
		}
		if (showRating()) addRating()
	}, 1000)
	stopRatingLoop = () => {
		debugLog("stopped adding Rating")
		clearInterval(RatingInterval)
		stopped = true
		observer.disconnect()
		globalThis.removeEventListener("scroll", scheduleTick, { capture: true })
		stopRatingLoop = undefined
	}
}
// A cached rating is drawn straight away. It's looked up again in the background, and redrawn if it changed, once
// it's a month old, or a day old for a recent release with under 100 votes (its rating is still settling).
// Titles without a rating, other media types and other years are looked up before drawing (addRating).
function useDBCache(entry: MovieInfo, title: string, card: HTMLElement, media_type: string | null) {
	entry.date ||= today()
	const age = getDiffInDays(entry.date, new Date())
	const settling = (entry.vote_count || 100) < 100 && age > 1 && getDiffInDays(entry.release_date, new Date()) <= 50
	setRatingOnCard(card, entry, title, true)
	if (age >= REFRESH_DAYS || settling) {
		debugLog("refreshing:", title, "age:", age, settling ? "(recent release)" : "")
		getMovieInfo(title, card, media_type, site?.titleYear?.(card))
	}
}
// "Visible" includes one screen ahead (below, and to the right for rows), so the next row is usually rated
// before you scroll to it instead of starting its lookups only once it's on screen. Cards on screen go first.
// Once those are all in and the page is idle, the next three screens are looked up too, so scrolling finds them rated.
let lookaheadScreens = 1
const IDLE_LOOKAHEAD_SCREENS = 3
function visibility(el: HTMLElement): "on screen" | "ahead" | "off" {
	const rect = el.getBoundingClientRect()
	const height = window.innerHeight || document.documentElement.clientHeight
	const width = window.innerWidth || document.documentElement.clientWidth
	if (rect.bottom <= 0 || rect.right <= 0) return "off"
	if (rect.top < height && rect.left < width) return "on screen"
	return rect.top < height * (1 + lookaheadScreens) && rect.left < width * (1 + lookaheadScreens) ? "ahead" : "off"
}
let idleLookahead: number | undefined
function lookFurtherWhenIdle() {
	if (lookaheadScreens === IDLE_LOOKAHEAD_SCREENS || idleLookahead !== undefined) return
	idleLookahead = requestIdleCallback(
		() => {
			idleLookahead = undefined
			if (lookupsInFlight.size) return lookFurtherWhenIdle()
			lookaheadScreens = IDLE_LOOKAHEAD_SCREENS
			if (showRating()) addRating()
		},
		{ timeout: 3000 },
	)
}

async function addRating() {
	if (!site) return
	const url = globalThis.location.href
	const AllTitleCardsTypes = site.titleCards()
	// a card can hold several images of the same title, so only use the first one
	let lastTitle = ""
	// for each is not going in order on chrome
	let updateDBCache = false
	// Cached ratings are drawn after the loop: measuring a card (isElementVisible) right after a badge went into the
	// page makes the browser lay out the whole page again, once per card
	const draws: (() => void)[] = []
	// lookups for cards a screen ahead start after those on screen, so theirs aren't queued behind
	const ahead: (() => void)[] = []
	for (let type = 0; type < AllTitleCardsTypes.length; type++) {
		const titleCards = AllTitleCardsTypes[type]
		for (let i = 0; i < titleCards.length; i++) {
			const card = titleCards[i] as HTMLElement
			const marker = site.seenMarker(card, type)
			marker?.classList.add("sb-seen")
			const media_type = site.mediaType(card, url)
			const title = site.cleanTitle(card, type)
			if (!title) {
				// a card whose title is still being worked out gets another pass once it's known
				if (site.titlePending?.(card)) card.classList.remove("sb-seen")
				continue
			}
			if (checkedCards.isChecked(card, checkedKey(title))) continue
			// sometimes more than one image is loaded for the same title
			if (lastTitle == title || title.includes("Netflix") || title.includes("Prime Video")) continue
			lastTitle = title
			const entry = cached(title)
			const override = overrideFor(title)
			if (
				entry &&
				isCacheCurrent(entry) &&
				// a corrected title must not reuse the wrong match still sitting in the cache, and its type wins over the card's
				(override
					? entry.id === override.id && entry.media_type === override.media_type
					: !media_type || entry.media_type == media_type) &&
				// a Letterboxd/IMDb rating counts even when TMDb has no votes; unrated titles are retried after a week
				(entry.rating || entry.score || getDiffInDays(entry.date, new Date()) <= 7) &&
				// a remake sharing the title: look up the card's own year rather than reuse the other one
				(override || sameYear(card, entry))
			) {
				draws.push(() => useDBCache(entry, title, card, media_type))
			} else {
				const seen = visibility(card)
				// not near the screen yet: picked up again once it's scrolled closer
				if (seen === "off") marker?.classList.remove("sb-seen")
				else {
					const lookup = () => getMovieInfo(title, card, media_type, site?.titleYear?.(card) ?? null)
					if (seen === "on screen") lookup()
					else ahead.push(lookup)
					updateDBCache = true
				}
			}
		}
	}
	ahead.forEach((lookup) => lookup())
	lookFurtherWhenIdle()
	draws.forEach((draw) => draw())
	if (updateDBCache) scheduleCacheSave()
}
// a card that names its year (the beta's) and a match from years apart are different titles; a year or two off is
// the same title released at different times in different places
function sameYear(card: HTMLElement, data: MovieInfo) {
	const cardYear = Number(site?.titleYear?.(card))
	const year = Number(data.release_date?.slice(0, 4))
	return !cardYear || !year || Math.abs(cardYear - year) <= 2
}
// what a badge shows and how; a refresh that changes none of it leaves the badge alone
const sameBadge = (a: MovieInfo | undefined, b: MovieInfo) =>
	!!a &&
	a.id === b.id &&
	a.source === b.source &&
	a.rating === b.rating &&
	a.score === b.score &&
	// the counts decide the colour, dimming and rank of a low-vote title
	a.vote_count === b.vote_count &&
	a.rating_count === b.rating_count &&
	a.friends_rating === b.friends_rating &&
	a.friends_count === b.friends_count
// saved: the rating came from the cache, so its badge is there with the page rather than arriving
async function setRatingOnCard(card: HTMLElement, data: MovieInfo, title: string, saved = false) {
	if (!card.isConnected || !site) return
	// a lookup that finishes after ratings were switched off; released so switching back on rates the card
	if (!ratingsEnabled() || site.cleanTitle(card, card.dataset.cardTitle ? 0 : 1) !== title) {
		releaseCard(card)
		return
	}
	// a near miss on a site whose labels can be anything is more likely another title than this one; a title the
	// viewer corrected is theirs to vouch for
	if (site.exactTitles && !overrideFor(title) && (!sameTitle(data.title, title) || !sameYear(card, data))) {
		debugLog("not the card's title:", title, data.title)
		checkedCards.mark(card, checkedKey(title), Number.POSITIVE_INFINITY)
		return
	}
	// a card picked up again while its lookup was in flight waits on the same lookup; draw its badge only once, and
	// again only when a background refresh changed the rating
	if (rowCardTitles.get(card) === title && rowCardDecorations.get(card)?.[0]?.isConnected) {
		if (sameBadge(rowCardData.get(card), data)) return void rowCardData.set(card, data)
		rowCardDecorations.get(card)?.forEach((decoration) => decoration.remove())
		saved = true
	}
	// nothing to say about this title: show nothing rather than a "?" or a meaningless 0.0
	const hasRating = (data.source !== "tmdb" && hasScore(data.source, data.rating)) || data.score > 0
	if (!hasRating) {
		debugLog("no score found:", title, data, card)
		// Prime's card selectors can't skip cards already seen, so remember it. A cached unrated title is looked up
		// again once the cache refreshes it (a week), which needs a page load anyway; a result left uncached because
		// Letterboxd/IMDb failed for a moment is retried shortly
		checkedCards.mark(card, checkedKey(title), cached(title) === data ? Number.POSITIVE_INFINITY : Date.now() + 30_000)
		return
	}
	const personal = getPersonalStatus(data)
	const div = renderBadge(data, {
		general: settings.value.General,
		look: badgeLook(settings.value.General),
		personal,
		position: site.badge,
		service: site.service,
		cardTitle: title,
	})
	if (data.source !== "tmdb" && hasScore(data.source, data.rating)) {
		queueSeenTitle(
			{
				title: data.title || title,
				source: data.source,
				rating: data.rating,
				url: data.rating_url ?? "",
				platform: SERVICES[site.service].statsKey,
				media_type: data.media_type,
				seen: localDateKey(new Date()),
			},
			{ watched: personal.watched !== undefined, watchlist: personal.watchlist },
		)
	}
	const vote_count = getRatingVoteCount(data)
	const dimmed =
		!!settings.value.Video?.dimLowRatings && isDimmed(data, vote_count < 50, settings.value.General.dimBelowBand)
	const decorations = placeBadge(div, site.badgeHost(card), dimmed)
	if (div.isConnected) {
		revealBadge(div, saved)
		searchSorting.setRating(card, getRatingRank(data))
		rowCardData.set(card, data)
		rowCardTitles.set(card, title)
		rowCardDecorations.set(card, decorations)
		rowPresentation.track(card, site.rowItem(card))
		refreshRowPresentation()
	}
}
