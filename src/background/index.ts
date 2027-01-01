import { request as networkRequest, readJson } from "@/utils/network"
import { debugLog, logLookupFailure } from "@/utils/log"
import { BUILT_IN_TMDB_TOKEN, getAccount, onAccountChanged, setBuiltInKeyRejected, tmdbRequest } from "@/utils/account"
import { createProfileSync } from "@/utils/profile-sync"
import { onMessage, sendMessage } from "webext-bridge/background"
import { UNINSTALL_SURVEY_URL } from "@/constants/links"
import { ROTTEN_TOMATOES_ORIGIN } from "@/utils/rating-sources"
import type { FetchRequestType, LookupError } from "@/utils/messages"
import {
	fetchImdbScores,
	fetchRottenTomatoes,
	fetchImdbEpisodes,
	fetchLetterboxdGuess,
	fetchLetterboxdProfile,
	fetchLetterboxdByImdb,
	fetchLetterboxdRating,
	guessLetterboxdSlug,
	type ImdbEpisodeRating,
	type LetterboxdFilm,
	type LetterboxdProfile,
} from "@/utils/ratings"
const is_DEV = process.env.NODE_ENV === "development"

// first install: open the two-step welcome page. An update leaves a "what's new" note for the popup.
// Both, the first time from before 1.4's score choices, leave the one-time card pointing to settings.
browser.runtime.onInstalled.addListener(async ({ reason, previousVersion }) => {
	if (is_DEV) return
	const { version } = browser.runtime.getManifest()
	if (reason === "update" && previousVersion !== version) browser.storage.local.set({ whatsNew: version })
	if (reason === "update" && previousVersion && isBefore(previousVersion, [1, 4]))
		browser.storage.local.set({ settingsTip: true })
	if (reason === "update") await migrateRatingSources()
	if (reason === "update" && previousVersion && isBefore(previousVersion, [1, 4, 1])) await turnOnRottenTomatoes()
	if (reason !== "install") return
	await browser.storage.local.clear()
	await browser.storage.local.set({ settingsTip: true })
	void startInOpenTabs()
	browser.tabs.create({
		active: true,
		url: browser.runtime.getURL("src/ui/options-page/index.html#/options-page/install"),
	})
})

// Chrome only runs content scripts in pages loaded after the install, so streaming tabs that were already open get
// theirs now, and show scores without a reload. Firefox runs them in open tabs itself. The early scripts
// (document_start) have missed what they watch for.
async function startInOpenTabs() {
	if (browser.runtime.getURL("").startsWith("moz-extension:")) return
	for (const script of browser.runtime.getManifest().content_scripts ?? []) {
		if (script.run_at === "document_start" || !script.js?.length || !script.matches?.length) continue
		for (const tab of await browser.tabs.query({ url: script.matches })) {
			// a tab caught mid-load is left alone: if the browser also runs the script there, every badge is drawn twice
			if (tab.id === undefined || tab.discarded || tab.status !== "complete") continue
			await browser.scripting
				.executeScript({ target: { tabId: tab.id }, files: script.js })
				.catch((error) => debugLog("couldn't start in an open tab:", tab.url, error))
		}
	}
}

function isBefore(version: string, target: number[]) {
	const parts = version.split(".").map(Number)
	const i = target.findIndex((n, index) => (parts[index] ?? 0) !== n)
	return i !== -1 && (parts[i] ?? 0) < target[i]
}

// Up to 1.3 one "Ratings from" choice covered films and series. Its IMDb-only and TMDb-only choices carry over;
// Letterboxd & IMDb and Letterboxd-only become the new defaults (Letterboxd for films, IMDb for series).
async function migrateRatingSources() {
	const { settings } = await browser.storage.sync.get("settings")
	const general = (settings as { General?: Record<string, unknown> } | undefined)?.General
	if (!general || !("ratingSources" in general)) return
	const old = general.ratingSources
	delete general.ratingSources
	if (old === "imdb") general.filmScore = "imdb"
	if (old === "tmdb") Object.assign(general, { filmScore: "tmdb", seriesScore: "tmdb" })
	await browser.storage.sync.set({ settings })
}

// Rotten Tomatoes was opt-in in 1.4.0 and is on by default from 1.4.1. The saved setting can't tell a switch left
// off from one turned off, and it was opt-in for under a week, so everyone coming from before 1.4.1 gets it on.
async function turnOnRottenTomatoes() {
	const { settings } = await browser.storage.sync.get("settings")
	const general = (settings as { General?: Record<string, unknown> } | undefined)?.General
	if (!general || general.rottenTomatoes === true) return
	general.rottenTomatoes = true
	await browser.storage.sync.set({ settings })
}

// the hide/show ratings shortcut is the streaming tab's to act on, since it knows its service
browser.commands.onCommand.addListener(async (command, tab) => {
	if (command !== "toggle-ratings" || !tab?.id) return
	const { shortcut = "" } = (await browser.commands.getAll()).find(({ name }) => name === command) ?? {}
	// on any other site there's no content script to answer
	sendMessage("toggleRatings", { shortcut }, `content-script@${tab.id}`).catch(() => {})
})

// an empty URL also clears one an earlier version registered
browser.runtime.setUninstallURL(UNINSTALL_SURVEY_URL)
debugLog("background loaded")

// a failed lookup goes back as { error }, which the content script retries later instead of caching as "no rating"
function lookupFailed(error: unknown) {
	logLookupFailure("streamBuddy lookup failed:", error)
	return { error: (error as Error).message }
}

// A homepage can ask for dozens of titles at once and Letterboxd copes fine (40 parallel requests finish in ~1.3s).
// Benchmarked on a 40-card homepage, a cap of 8 made badges slower than no cap (1.44s vs 0.90s average) and 32 was
// within noise of uncapped (0.92s). The cap is 12 so a page of cards never floods Letterboxd; on-screen cards are
// asked for first (scan.ts), so the cap mostly sets how soon the screen ahead is ready. The cache absorbs repeat visits.
function limiter(max: number) {
	let active = 0
	const waiting: Array<() => void> = []
	return async <T>(task: () => Promise<T>): Promise<T> => {
		if (active >= max) await new Promise<void>((resolve) => waiting.push(resolve))
		active++
		try {
			return await task()
		} finally {
			active--
			waiting.shift()?.()
		}
	}
}
const withLetterboxdSlot = limiter(12)
// each Rotten Tomatoes search is a ~100 KB page, so a row of posters scored by it goes a few at a time
const withRottenTomatoesSlot = limiter(4)

// Speculative lookups: the content script sends the card's title as soon as it sees it, and the guessed
// Letterboxd page (plus friends) downloads while TMDb is searching. Kept for 30s for the real request to claim.
const guesses = new Map<string, Promise<LetterboxdFilm | null>>()
const guessKey = (title: string, friends: boolean) => `${guessLetterboxdSlug(title)}|${friends}`
onMessage("letterboxdPrefetch", (message) => {
	const slug = guessLetterboxdSlug(message.data.title)
	const key = guessKey(message.data.title, message.data.friends)
	if (!slug || guesses.has(key)) return
	const pending = getAccount().then(({ letterboxdUsername }) =>
		withLetterboxdSlot(() => fetchLetterboxdGuess(slug, message.data.friends ? letterboxdUsername : "")),
	)
	guesses.set(
		key,
		pending.catch(() => null),
	)
	setTimeout(() => guesses.delete(key), 30_000)
})

// null = no rating for this title; { error } = temporary failure the caller shouldn't cache
onMessage("letterboxdRating", async (message) => {
	const { tmdbId, friends, title } = message.data
	try {
		// use the guessed page only if Letterboxd says it is this exact TMDb film
		const guess = title ? await guesses.get(guessKey(title, friends)) : null
		if (guess?.tmdb?.id === tmdbId && guess.tmdb.type === "movie") return guess
		const username = friends ? (await getAccount()).letterboxdUsername : ""
		return await withLetterboxdSlot(() => fetchLetterboxdRating(tmdbId, username))
	} catch (error) {
		return lookupFailed(error)
	}
})
// a show's Letterboxd page, if it has one: only limited series do
onMessage("letterboxdSeries", async (message) => {
	try {
		const username = message.data.friends ? (await getAccount()).letterboxdUsername : ""
		return await withLetterboxdSlot(() => fetchLetterboxdByImdb(message.data.imdbId, username))
	} catch (error) {
		return lookupFailed(error)
	}
})
onMessage("imdbScores", async (message) => {
	try {
		return await fetchImdbScores(message.data.imdbId)
	} catch (error) {
		return lookupFailed(error)
	}
})
// asked only when the setting is on and the browser has granted the site, so turning it off stops every request,
// checked once a slot is free, as a lookup can wait behind others while the setting is switched off (or synced off)
async function rottenTomatoesBlocked() {
	const { settings } = await browser.storage.sync.get("settings")
	const enabled = (settings as { General?: { rottenTomatoes?: boolean } } | undefined)?.General?.rottenTomatoes
	if (!enabled) return null
	// switched on in a browser that synced the setting but never granted the site: a gap, not "no score",
	// so the fill-in isn't cached and the Tomatometer appears once access is allowed
	if (!(await browser.permissions.contains({ origins: [ROTTEN_TOMATOES_ORIGIN] }))) return { error: "no-permission" }
	return undefined
}
onMessage("rottenTomatoes", async (message) => {
	try {
		const { title, year, mediaType } = message.data
		return await withRottenTomatoesSlot(async () => {
			const blocked = await rottenTomatoesBlocked()
			return blocked === undefined ? fetchRottenTomatoes(title, year, mediaType) : blocked
		})
	} catch (error) {
		return lookupFailed(error)
	}
})

const episodeLookups = new Map<string, { expires: number; pending: Promise<ImdbEpisodeRating[] | LookupError> }>()
onMessage("imdbEpisodes", async (message) => {
	const { imdbId, season } = message.data
	const key = `${imdbId}|${season}`
	const cached = episodeLookups.get(key)
	if (cached && cached.expires > Date.now()) return cached.pending
	const pending = fetchImdbEpisodes(imdbId, season).catch((error) => {
		episodeLookups.delete(key)
		return { error: (error as Error).message }
	})
	episodeLookups.set(key, { expires: Date.now() + 6 * 60 * 60 * 1000, pending })
	return pending
})

// Sideloaded build: an unpacked extension reads its files from disk, so a rebuild shows up in build-id.txt
// straight away. Reload within ~30s of `npm run build:chrome` instead of needing a click in the extensions page.
async function reloadIfRebuilt() {
	try {
		const response = await fetch(browser.runtime.getURL("build-id.txt"), { cache: "no-store" })
		const buildId = (await response.text()).trim()
		if (response.ok && buildId && buildId !== __BUILD_ID__) browser.runtime.reload()
	} catch {
		// no build-id.txt (e.g. a dev build): nothing to compare against
	}
}
if (__SIDELOAD__) {
	browser.alarms.create("streambuddy-build-check", { periodInMinutes: 0.5 })
	browser.alarms.onAlarm.addListener((alarm) => {
		if (alarm.name === "streambuddy-build-check") reloadIfRebuilt()
	})
	reloadIfRebuilt()
}

// The user's diary and watchlist, refreshed at most every 6 hours (or when the popup asks)
const syncLetterboxdProfile = createProfileSync(async () => (await getAccount()).letterboxdUsername, {
	read: async () => {
		const { letterboxdProfile } = await browser.storage.local.get("letterboxdProfile")
		return letterboxdProfile as LetterboxdProfile | undefined
	},
	fetch: async () => fetchLetterboxdProfile((await getAccount()).letterboxdUsername),
	write: async (profile) => {
		await browser.storage.local.set({ letterboxdProfile: profile })
	},
})
// the credits review's "Connect" button: open settings at the Letterboxd account step
onMessage("openAccountSetup", () => {
	browser.tabs.create({ url: browser.runtime.getURL("src/ui/options-page/index.html#/options-page/Account") })
})
// the first-use card's "Open settings": the page with the score choices
onMessage("openSettings", () => {
	browser.tabs.create({ url: browser.runtime.getURL("src/ui/options-page/index.html#/options-page/Experience") })
})
onMessage("openShare", (message) => {
	browser.tabs.create({
		url: browser.runtime.getURL(`src/ui/options-page/index.html#/options-page/Share?${message.data.query}`),
	})
})
onMessage("letterboxdProfile", async (message) => syncLetterboxdProfile(!!message.data?.force))

// a key or username saved on the settings page takes effect here straight away, not on the next worker restart
onAccountChanged(() => {})

// API keys only ever go to the API they belong to, whatever URL a content script asks for
const AUTH_HOSTS: Partial<Record<FetchRequestType, string>> = {
	tmdb: "api.themoviedb.org",
}

onMessage("fetch", async (message) => {
	const { data } = message
	try {
		let headers: Record<string, string>
		let usesBuiltInKey = false
		if (data.type === "noAuth") {
			headers = {
				accept: "application/json",
			}
		} else if (data.type === "tmdb") {
			const { tmdbToken } = await getAccount()
			// not set up yet: a permanent condition, so say so instead of looking like a network blip
			if (!tmdbToken) return { error: "setup-required" }
			usesBuiltInKey = !!BUILT_IN_TMDB_TOKEN && tmdbToken === BUILT_IN_TMDB_TOKEN
			const request = tmdbRequest(data.url, tmdbToken)
			headers = request.headers
			data.url = request.url
		} else {
			throw new Error(`Unknown fetch type: ${data.type}`)
		}
		const authHost = AUTH_HOSTS[data.type]
		if (authHost && new URL(data.url).hostname !== authHost)
			throw new Error(`Refusing to send ${data.type} credentials to ${new URL(data.url).hostname}`)
		return await networkRequest(
			data.url,
			async (response) => {
				if (usesBuiltInKey)
					void setBuiltInKeyRejected(response.status === 401 || response.status === 403).catch(() => {})
				// rate limits and outages are temporary: report them rather than handing back an error body as "no results"
				if (!response.ok && response.status !== 404) return { error: `HTTP ${response.status}` }
				return readJson(response)
			},
			{ method: "GET", headers },
		)
	} catch (error) {
		return lookupFailed(error)
	}
})
