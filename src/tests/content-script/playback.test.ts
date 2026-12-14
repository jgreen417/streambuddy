import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { PlaybackEngine } from "../../playback/engine"
import { formatClock, sleepOptions } from "../../playback/overlay"
import { isExcepted, showKey, withException, withoutException } from "../../playback/rules"
import { parseClock, parseEpisodeNumber, parseSeason } from "../../playback/sites/dom"
import type { PlaybackSettings, SiteAdapter, SkipKind } from "../../playback/types"
import { setFilmEnded } from "../../utils/film-over"

describe("player text parsing", () => {
	it.each([
		["0:45", 45],
		["Ad 1:30", 90],
		[":25", 25],
		["1:02:03", 3723],
		["", null],
		[null, null],
	])("parseClock(%s) = %s", (text, seconds) => {
		expect(parseClock(text)).toBe(seconds)
	})
	it.each([
		["S2 E5", 5],
		["Season 2, Ep. 5", 5],
		["E1", 1],
		["Flg. 3", 3],
		["Episode 12", 12],
		[undefined, null],
	])("parseEpisodeNumber(%s) = %s", (text, episode) => {
		expect(parseEpisodeNumber(text)).toBe(episode)
	})
	it.each([
		["S2 E5", 2],
		["S1:E1", 1],
		["Season 3, Ep. 5", 3],
		["Staffel 4, Folge 1", 4],
		["E5", null],
		["Episode 3: Kiss 2", null],
	])("parseSeason(%s) = %s", (text, season) => {
		expect(parseSeason(text)).toBe(season)
	})
})

describe("per-show rules", () => {
	it("matches shows however the site punctuates them", () => {
		expect(showKey("Love, Death & Robots")).toBe("love death robots")
		const rules = withException({}, "The Bear", "intro")
		expect(isExcepted(rules, "the bear", "intro")).toBe(true)
		expect(isExcepted(rules, "The Bear", "recap")).toBe(false)
		expect(isExcepted(withoutException(rules, "the bear", "intro"), "The Bear", "intro")).toBe(false)
	})
})

// a stand-in for the site's <video>: jsdom doesn't implement media playback
class FakeVideo extends EventTarget {
	currentTime = 100
	duration = 3000
	paused = false
	muted = false
	private rate = 1
	get playbackRate() {
		return this.rate
	}
	set playbackRate(value: number) {
		this.rate = value
		this.dispatchEvent(new Event("ratechange"))
	}
	play = vi.fn(async () => {
		this.paused = false
	})
	pause = vi.fn(() => {
		this.paused = true
	})
}

function setup(overrides: Partial<PlaybackSettings> = {}) {
	const video = new FakeVideo()
	const buttons: Partial<Record<SkipKind, HTMLButtonElement>> = {}
	const state = {
		episode: "ep1",
		episodeNumber: 2 as number | null,
		season: 3 as number | null,
		ad: null as number | null,
		show: "The Bear",
	}
	const site: SiteAdapter = {
		service: "Netflix",
		video: () => video as unknown as HTMLVideoElement,
		playerRoot: () => document.body,
		skipButton: (kind) => buttons[kind] ?? null,
		adRemaining: () => state.ad,
		adStrategy: "seek",
		episodeKey: () => state.episode,
		episodeNumber: () => state.episodeNumber,
		episodeSeason: () => state.season,
		showTitle: () => state.show,
	}
	const settings: PlaybackSettings = {
		skip: { intro: true, recap: true, credits: true, stillWatching: true },
		skipAds: true,
		speedControl: true,
		keepFirstIntro: false,
		keepSeasonRecaps: false,
		skipDelaySeconds: 0,
		notices: true,
		pauseAfter: 0,
		...overrides,
	}
	const engine = new PlaybackEngine(site, () => settings)
	const tick = () => (engine as unknown as { tick: () => void }).tick()
	const addButton = (kind: SkipKind, jumpTo: number) => {
		const button = document.createElement("button")
		button.addEventListener("click", () => {
			video.currentTime = jumpTo
			button.remove()
		})
		document.body.append(button)
		buttons[kind] = button
		return button
	}
	return { video, site, settings, engine, tick, addButton, state, buttons }
}
const noticeText = () =>
	document.querySelector("[data-streambuddy]")?.shadowRoot?.querySelector(".notice")?.textContent ?? ""
const shadow = () => document.querySelector("[data-streambuddy]")?.shadowRoot
const timeText = () => shadow()?.querySelector(".time")?.textContent ?? ""
const timeButton = () => shadow()!.querySelector<HTMLButtonElement>(".time .value")!
const speedValue = () => shadow()!.querySelector<HTMLButtonElement>(".speed .value")!
const speedButtons = () =>
	Array.from(shadow()!.querySelectorAll<HTMLButtonElement>(".speed .presets button")).map(
		(button) => button.textContent,
	)
const speedButton = (label: string) =>
	Array.from(shadow()!.querySelectorAll<HTMLButtonElement>(".speed .presets button")).find(
		(button) => button.textContent === label,
	)
const menuButton = (label: string) =>
	Array.from(shadow()!.querySelectorAll<HTMLButtonElement>(".time-menu button")).find((button) =>
		button.textContent?.includes(label),
	)
const noticeButton = (label: string) =>
	Array.from(
		document.querySelector("[data-streambuddy]")?.shadowRoot?.querySelectorAll<HTMLButtonElement>(".notice button") ??
			[],
	).find((button) => button.textContent === label)

describe("playback engine", () => {
	beforeEach(() => {
		vi.useFakeTimers()
		document.body.innerHTML = ""
		vi.mocked(browser.storage.sync.get).mockResolvedValue({})
		vi.mocked(browser.storage.local.get).mockResolvedValue({})
		vi.mocked(browser.storage.local.set).mockResolvedValue(undefined)
		vi.mocked(browser.storage.sync.set).mockResolvedValue(undefined)
	})
	afterEach(() => {
		vi.useRealTimers()
	})

	it("skips an intro, announces it without the time saved, and can undo it", async () => {
		const { video, tick, addButton } = setup()
		addButton("intro", 185)
		tick()
		expect(video.currentTime).toBe(185)
		vi.advanceTimersByTime(800)
		expect(noticeText()).toContain("Skipped intro")
		expect(noticeText()).not.toContain("saved")
		noticeButton("Undo")!.click()
		expect(video.currentTime).toBe(100)
		// undone for this episode: a fresh button is left alone
		addButton("intro", 185)
		tick()
		expect(video.currentTime).toBe(100)
	})

	it("shows when the title ends, with no speed in the time pill", async () => {
		const { tick, engine } = setup()
		await engine.start()
		tick()
		expect(timeText()).toMatch(/^Ends \d{1,2}:\d\d( [ap]m)?$/i)
		timeButton().click()
		expect(shadow()!.querySelector(".time-menu")!.getAttribute("aria-label")).toBe("Sleep timer")
		expect(menuButton("1.5×")).toBeUndefined()
		expect(shadow()!.querySelectorAll(".time-menu .opt")).toHaveLength(5)
		engine.stop()
	})
	it("picks a speed from the speed pill's presets", async () => {
		const { tick, video, engine } = setup()
		await engine.start()
		tick()
		expect(speedValue().textContent).toBe("1×")
		speedValue().click()
		expect(shadow()!.querySelector(".speed.open")).not.toBeNull()
		expect(speedButtons()).toEqual(["0.75×", "1×", "1.25×", "1.5×", "1.75×", "2×", "×"])
		expect(shadow()!.activeElement?.textContent).toBe("1×")
		speedButton("1.5×")!.click()
		expect(video.playbackRate).toBe(1.5)
		expect(speedValue().textContent).toBe("1.5×")
		expect(speedButton("1.5×")!.getAttribute("aria-pressed")).toBe("true")
		expect(timeText()).not.toContain("×")
		engine.stop()
	})
	it("closes the speed presets on Escape and returns focus to the speed", async () => {
		const { tick, engine } = setup()
		await engine.start()
		tick()
		speedValue().click()
		shadow()!.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))
		expect(shadow()!.querySelector(".speed.open")).toBeNull()
		expect(shadow()!.activeElement).toBe(speedValue())
		expect(speedValue().getAttribute("aria-expanded")).toBe("false")
		engine.stop()
	})
	it("leaves out the speed pill where the player has its own speed menu", async () => {
		const { tick, site, engine } = setup()
		site.hasNativeSpeedControl = () => true
		await engine.start()
		tick()
		expect(shadow()!.querySelector(".speed")).toBeNull()
		expect(timeText()).toContain("Ends")
		engine.stop()
	})
	it("shows the speed and time pills only while the player's own top bar is on screen", async () => {
		const { tick, site, engine, video } = setup()
		const back = document.createElement("button")
		site.topBarAnchor = () => (back.isConnected ? back : null)
		await engine.start()
		// the pill follows the controls on the next frame
		const pillShown = () => {
			vi.advanceTimersByTime(20)
			const shown = !!shadow()?.querySelector(".time.show")
			expect(!!shadow()?.querySelector(".speed.show")).toBe(shown)
			return shown
		}
		document.dispatchEvent(new Event("pointermove"))
		tick()
		expect(pillShown()).toBe(false)
		document.body.append(back)
		tick()
		expect(pillShown()).toBe(true)
		// the controls fade: gone with them, even with the pointer still moving
		back.remove()
		document.dispatchEvent(new Event("pointermove"))
		tick()
		expect(pillShown()).toBe(false)
		// a top bar that stays up with nobody touching the page (the site's own timer failed) doesn't keep it
		document.body.append(back)
		vi.advanceTimersByTime(5000)
		tick()
		expect(pillShown()).toBe(false)
		// while paused it stays with the controls
		video.paused = true
		tick()
		expect(pillShown()).toBe(true)
		engine.stop()
	})
	it("keeps the speed and time pills up while paused where there's no top bar to follow", async () => {
		const { tick, engine, video } = setup()
		await engine.start()
		const pillShown = () => {
			vi.advanceTimersByTime(20)
			const shown = !!shadow()?.querySelector(".time.show")
			expect(!!shadow()?.querySelector(".speed.show")).toBe(shown)
			return shown
		}
		document.dispatchEvent(new Event("pointermove"))
		tick()
		expect(pillShown()).toBe(true)
		vi.advanceTimersByTime(3000)
		tick()
		expect(pillShown()).toBe(false)
		video.paused = true
		tick()
		expect(pillShown()).toBe(true)
		engine.stop()
	})
	it("lists each sleep option with the clock time it would stop", () => {
		const now = new Date(2026, 0, 1, 20, 31).getTime()
		vi.setSystemTime(now)
		const { tick } = setup()
		tick()
		timeButton().click()
		const minute = 60_000
		// 2,900 s left in the title
		const end = now + 48 * minute + 20_000
		expect(
			Array.from(shadow()!.querySelectorAll(".time-menu .opt")).map((row) =>
				Array.from(row.children).map((cell) => cell.textContent),
			),
		).toEqual([
			["15 minutes", formatClock(now + 15 * minute)],
			["30 minutes", formatClock(now + 30 * minute)],
			["45 minutes", formatClock(now + 45 * minute)],
			["60 minutes", formatClock(now + 60 * minute)],
			["End of the episode", formatClock(end)],
		])
		expect(sleepOptions(now, end, false).map(({ label, stopsAt }) => [label, (stopsAt - now) / 1000])).toEqual([
			["15 minutes", 900],
			["30 minutes", 1800],
			["45 minutes", 2700],
			["60 minutes", 3600],
			["End of the film", 2900],
		])
	})
	it("pauses when the sleep timer runs out", () => {
		const { video, tick } = setup()
		tick()
		timeButton().click()
		menuButton("15 minutes")!.click()
		vi.advanceTimersByTime(15 * 60 * 1000)
		tick()
		expect(video.paused).toBe(true)
		expect(noticeText()).toContain("Sleep timer · paused at")
	})
	it("pauses an ad in its own <video> when the sleep timer runs out, and plays the ad again on Keep watching", () => {
		const { video, tick, site } = setup({ skipAds: false })
		const ad = new FakeVideo()
		site.adVideo = () => ad as unknown as HTMLVideoElement
		site.adRemaining = () => 20
		tick()
		timeButton().click()
		menuButton("15 minutes")!.click()
		video.paused = true
		vi.advanceTimersByTime(15 * 60 * 1000)
		tick()
		expect(ad.paused).toBe(true)
		noticeButton("Keep watching")!.click()
		expect(ad.play).toHaveBeenCalled()
	})
	it("stops at the credits instead of advancing when asked", () => {
		const { video, tick, addButton } = setup()
		tick()
		timeButton().click()
		menuButton("End of the episode")!.click()
		addButton("credits", 2_900)
		tick()
		expect(video.paused).toBe(true)
		expect(noticeText()).toContain("Stopped after this episode")
		const before = video.currentTime
		tick()
		expect(video.currentTime).toBe(before)
	})
	it("stops when autoplay moves on before the stop fired, but not after the viewer picks another episode", () => {
		const { video, tick, state } = setup()
		tick()
		timeButton().click()
		menuButton("End of the episode")!.click()
		state.episode = "ep2"
		tick()
		expect(video.paused).toBe(false)
		timeButton().click()
		menuButton("End of the episode")!.click()
		video.currentTime = 2_950
		tick()
		state.episode = "ep3"
		video.currentTime = 0
		tick()
		expect(video.paused).toBe(true)
	})
	it("waits for the configured delay before pressing a skip control", () => {
		const { video, tick, addButton } = setup({ skipDelaySeconds: 1 })
		addButton("intro", 185)
		tick()
		expect(video.currentTime).toBe(100)
		vi.advanceTimersByTime(999)
		tick()
		expect(video.currentTime).toBe(100)
		vi.advanceTimersByTime(2)
		tick()
		expect(video.currentTime).toBe(185)
	})
	it("restarts the wait when the skip control disappears", () => {
		const { video, tick, addButton, buttons } = setup({ skipDelaySeconds: 1 })
		addButton("intro", 185)
		tick()
		buttons.intro!.remove()
		vi.advanceTimersByTime(1500)
		tick()
		addButton("intro", 185)
		tick()
		expect(video.currentTime).toBe(100)
		vi.advanceTimersByTime(1001)
		tick()
		expect(video.currentTime).toBe(185)
	})
	it("keeps a recap on the first episode of a season when asked", () => {
		const { video, tick, addButton, state } = setup({ keepSeasonRecaps: true })
		state.episodeNumber = 1
		addButton("recap", 185)
		tick()
		expect(video.currentTime).toBe(100)
		// the number goes with the player controls; it's still episode 1
		state.episodeNumber = null
		tick()
		expect(video.currentTime).toBe(100)
		state.episode = "e2"
		state.episodeNumber = 2
		tick()
		expect(video.currentTime).toBe(185)
	})
	it("leaves a show's intro alone after “Stop skipping”", async () => {
		const { video, tick, addButton } = setup()
		addButton("intro", 185)
		tick()
		vi.advanceTimersByTime(800)
		expect(
			Array.from(shadow()!.querySelectorAll(".notice button")).map((button) => [button.textContent, button.className]),
		).toEqual([
			["Undo", ""],
			["Stop skipping", "quiet"],
		])
		noticeButton("Stop skipping")!.click()
		expect(video.currentTime).toBe(100)
		expect(browser.storage.sync.set).toHaveBeenCalledWith({ skipRules: { "the bear": ["intro"] } })
	})

	it("offers no Undo where the player rejects seeks, and leaves the position alone", async () => {
		const { video, tick, addButton, site } = setup()
		site.seekBlocked = true
		addButton("intro", 185)
		tick()
		vi.advanceTimersByTime(800)
		expect(noticeText()).toContain("Skipped intro")
		expect(noticeButton("Undo")).toBeUndefined()
		noticeButton("Stop skipping")!.click()
		expect(video.currentTime).toBe(185)
		expect(browser.storage.sync.set).toHaveBeenCalledWith({ skipRules: { "the bear": ["intro"] } })
	})

	it("keeps a repeat skip notice short, with Undo but not the per-show choice again", () => {
		const { tick, addButton, state, video } = setup()
		addButton("intro", 185)
		tick()
		vi.advanceTimersByTime(800)
		expect(noticeButton("Stop skipping")).toBeDefined()
		state.episode = "ep2"
		video.currentTime = 100
		addButton("intro", 185)
		tick()
		vi.advanceTimersByTime(800)
		expect(noticeText()).toContain("Skipped intro")
		expect(noticeButton("Undo")).toBeDefined()
		expect(noticeButton("Stop skipping")).toBeUndefined()
		// another show gets the full notice
		state.episode = "ep9"
		state.show = "Severance"
		video.currentTime = 100
		addButton("intro", 185)
		tick()
		vi.advanceTimersByTime(800)
		expect(noticeButton("Stop skipping")).toBeDefined()
	})

	it("announces a credits skip only the first time for a show", () => {
		const { tick, addButton, state } = setup()
		addButton("credits", 0)
		tick()
		state.episode = "ep2"
		expect(noticeText()).toContain("Skipped credits")
		vi.advanceTimersByTime(7000)
		addButton("credits", 0)
		tick()
		expect(shadow()?.querySelector(".notice.show")).toBeNull()
	})

	it("announces a credits skip even when the next episode replaces the player", () => {
		const { tick, addButton, state } = setup()
		addButton("credits", 0)
		tick()
		// the site swaps in the next episode's player straight away
		state.episode = "ep2"
		expect(noticeText()).toContain("Skipped credits")
		expect(noticeText()).not.toContain("saved")
	})

	it("plays the intro on episode 1 when asked to", () => {
		const { video, tick, addButton, state } = setup({ keepFirstIntro: true })
		state.episodeNumber = 1
		addButton("intro", 185)
		tick()
		expect(video.currentTime).toBe(100)
	})

	it("ignores switched-off skips", () => {
		const { video, tick, addButton } = setup({
			skip: { intro: false, recap: true, credits: true, stillWatching: true },
		})
		addButton("intro", 185)
		tick()
		expect(video.currentTime).toBe(100)
	})

	it("seeks past an ad once per break", () => {
		const { video, tick, state } = setup()
		state.ad = 30
		tick()
		expect(video.currentTime).toBe(130)
		tick()
		expect(video.currentTime).toBe(130)
		// a countdown still showing the skipped ad isn't seeked past again; the next ad in the break is
		vi.advanceTimersByTime(5000)
		tick()
		expect(video.currentTime).toBe(130)
		state.ad = 15
		tick()
		expect(video.currentTime).toBe(145)
	})

	it("seeks the ad's own <video> where the ad plays apart from the title", () => {
		const { video, tick, state, site } = setup()
		const ad = new FakeVideo()
		ad.currentTime = 2
		site.adVideo = () => ad as unknown as HTMLVideoElement
		state.ad = 28
		tick()
		expect(ad.currentTime).toBe(30)
		expect(video.currentTime).toBe(100)
	})

	it("jumps over a listed ad break just before it starts, and only while playing", () => {
		const { video, tick, site, settings } = setup()
		site.adBreaks = () => [797, 1299]
		video.currentTime = 796
		tick()
		expect(video.currentTime).toBe(796)
		video.currentTime = 796.6
		video.paused = true
		tick()
		expect(video.currentTime).toBe(796.6)
		video.paused = false
		tick()
		expect(video.currentTime).toBe(797.5)
		// at double speed it looks twice as far ahead
		video.playbackRate = 2
		video.currentTime = 1298.1
		tick()
		expect(video.currentTime).toBe(1299.5)
		settings.skipAds = false
		video.currentTime = 1298.8
		tick()
		expect(video.currentTime).toBe(1298.8)
	})

	it("fast-forwards ads muted where seeking isn't allowed, then restores the viewer's speed", async () => {
		const { video, tick, state, site, engine } = setup()
		site.adStrategy = "fastForward"
		await engine.start()
		engine.stop()
		;(engine as unknown as { rate: number }).rate = 1.5
		state.ad = 20
		tick()
		expect(video.playbackRate).toBe(8)
		expect(video.muted).toBe(true)
		state.ad = null
		tick()
		expect(video.playbackRate).toBe(1.5)
		expect(video.muted).toBe(false)
	})

	it("pauses when episodes keep autoplaying without the viewer touching anything", () => {
		const { video, tick, state } = setup({ pauseAfter: 2 })
		tick() // ep1, started by the viewer
		state.episode = "ep2"
		tick()
		expect(video.pause).not.toHaveBeenCalled()
		state.episode = "ep3"
		tick()
		expect(video.pause).toHaveBeenCalled()
		expect(noticeText()).toContain("Paused after 2 episodes in a row")
	})

	it("keeps counting autoplayed episodes when the player drops its video between them", () => {
		const { video, tick, state, site } = setup({ pauseAfter: 1 })
		const realVideo = site.video
		tick() // ep1, started by the viewer
		site.video = () => null
		tick() // a moment with no <video> while the next episode loads
		site.video = realVideo
		state.episode = "ep2"
		tick()
		expect(video.pause).toHaveBeenCalled()
	})

	it("changes speed from the keyboard and keeps it when the site resets the rate", async () => {
		const { video, tick, engine } = setup()
		await engine.start()
		tick()
		window.dispatchEvent(new KeyboardEvent("keydown", { key: ">", shiftKey: true }))
		expect(video.playbackRate).toBe(1.25)
		// a new episode starts at 1x
		video.currentTime = 0
		video.playbackRate = 1
		expect(video.playbackRate).toBe(1.25)
		engine.stop()
	})

	it("steps aside once the film is over and comes back for the next one", async () => {
		const { video, tick, engine } = setup()
		await engine.start()
		tick()
		window.dispatchEvent(new KeyboardEvent("keydown", { key: ">", shiftKey: true }))
		expect(video.playbackRate).toBe(1.25)
		setFilmEnded({ duration: video.duration, at: video.currentTime })
		tick()
		window.dispatchEvent(new KeyboardEvent("keydown", { key: ">", shiftKey: true }))
		expect(video.playbackRate).toBe(1.25)
		// a trailer keeps its own speed, and the saved one survives, including while it loads
		video.duration = NaN
		video.currentTime = 0
		video.playbackRate = 1
		tick()
		expect(video.playbackRate).toBe(1)
		video.duration = 90
		video.currentTime = 0
		video.playbackRate = 1
		tick()
		expect(video.playbackRate).toBe(1)
		// a short video still playing after a couple of minutes isn't a trailer: an extra or an episode
		video.currentTime = 150
		tick()
		expect(video.playbackRate).toBe(1.25)
		video.currentTime = 0
		tick()
		video.playbackRate = 1
		// the next film autoplays while the review pill isn't updating (a background tab)
		video.duration = 6000
		tick()
		expect(video.playbackRate).toBe(1.25)
		setFilmEnded(null)
		engine.stop()
	})

	it("reads the film's end from the site's own clock where the <video> has no length", async () => {
		const { video, site, tick, engine } = setup()
		// Disney+: the <video> runs on an endless stream; the player knows where the title is up to
		video.duration = Infinity
		const clock = { currentTime: 7230, duration: 7536, paused: false }
		site.clock = () => clock
		await engine.start()
		tick()
		setFilmEnded({ duration: 7536, at: 7227 })
		tick()
		window.dispatchEvent(new KeyboardEvent("keydown", { key: ">", shiftKey: true }))
		expect(video.playbackRate).toBe(1)
		// rewound out of the credits: the speed controls are back
		clock.currentTime = 3600
		tick()
		window.dispatchEvent(new KeyboardEvent("keydown", { key: ">", shiftKey: true }))
		expect(video.playbackRate).toBe(1.25)
		setFilmEnded(null)
		engine.stop()
	})
})
