import { sendMessage } from "webext-bridge/content-script"
import { afterEach, describe, expect, it, vi } from "vitest"
import { attachInspector, parseProviders, providerService } from "../../content-script/inspector"
import type { PersonalStatus } from "../../content-script/profile"
import { getAllScores } from "../../utils/lookup"

// jsdom has no layout: a browser notifies ResizeObservers after a layout that changed an observed box's size.
const resizeObservers = new Set<{ callback: ResizeObserverCallback; targets: Element[] }>()
vi.stubGlobal(
	"ResizeObserver",
	class {
		private entry: { callback: ResizeObserverCallback; targets: Element[] }
		constructor(callback: ResizeObserverCallback) {
			this.entry = { callback, targets: [] }
			resizeObservers.add(this.entry)
		}
		observe(target: Element) {
			this.entry.targets.push(target)
		}
		unobserve() {}
		disconnect() {
			resizeObservers.delete(this.entry)
		}
	},
)
const layout = () =>
	resizeObservers.forEach(({ callback, targets }) =>
		callback(
			targets.map((target) => ({ target }) as ResizeObserverEntry),
			{} as ResizeObserver,
		),
	)
// jsdom can't animate, so the card opens and closes as it does for someone who asked for reduced motion
vi.stubGlobal("matchMedia", (query: string) => ({ matches: query.includes("reduce") }))
const nextFrame = () => new Promise((resolve) => requestAnimationFrame(resolve))
afterEach(() => vi.restoreAllMocks())

// the other sites' scores have their own lookups; these tests script the providers' replies alone
vi.mock("../../utils/lookup", async (original) => ({
	...(await original<typeof import("../../utils/lookup")>()),
	getAllScores: vi.fn(async () => ({})),
}))
vi.mock("../../content-script/profile", async (original) => ({
	...(await original<typeof import("../../content-script/profile")>()),
	letterboxdUsername: () => "buddy",
}))

describe("watch providers", () => {
	it("dedupes a provider to its best offer and keeps TMDb's link", () => {
		expect(
			parseProviders(
				{
					results: {
						GB: {
							link: "https://www.themoviedb.org/movie/1/watch",
							flatrate: [{ provider_name: "Netflix" }, { provider_name: "Amazon Prime Video" }],
							rent: [{ provider_name: "Apple TV" }, { provider_name: "Amazon Prime Video" }],
							buy: [{ provider_name: "Apple TV" }],
						},
					},
				},
				"GB",
			),
		).toEqual({
			rows: [
				{ name: "Amazon Prime Video", kind: "flatrate" },
				{ name: "Netflix", kind: "flatrate" },
				{ name: "Apple TV", kind: "rent" },
			],
			link: "https://www.themoviedb.org/movie/1/watch",
		})
	})
	it("separates a missing region from an unreachable request", () => {
		expect(parseProviders({ results: {} }, "GB")).toEqual({ rows: [] })
		expect(parseProviders({ error: "HTTP 429" }, "GB")).toBeNull()
	})

	it("sends plan and store variants to their service, and keeps channel add-ons apart", () => {
		expect(providerService("Netflix Standard with Ads")).toBe("Netflix")
		expect(providerService("Amazon Prime Video with Ads")).toBe("Amazon")
		expect(providerService("Amazon Video")).toBe("Amazon")
		expect(providerService("HBO Max Amazon Channel")).toBeUndefined()
		expect(providerService("HBO Max")).toBe("HBO")
		expect(providerService("Disney Plus")).toBe("Disney")
		expect(providerService("Apple TV")).toBeUndefined()
	})
})

it("keeps an in-progress correction and caret when the initial matches arrive", async () => {
	const badge = document.createElement("button")
	document.body.append(badge)
	const title = "Dune"
	attachInspector(
		badge,
		{
			id: 1,
			title,
			score: 8,
			vote_count: 50,
			release_date: "1984",
			media_type: "movie",
			poster_path: null,
			date: "",
			db: "tmdb",
			source: "tmdb",
		},
		{ watchlist: false },
		"Netflix",
		false,
		title,
	)
	badge.focus()
	const panel = document.querySelector("[data-sb-inspector]")!.shadowRoot!
	const matches = { results: [{ id: 2, title, media_type: "movie", release_date: "2021", vote_count: 100 }] }
	vi.mocked(sendMessage).mockResolvedValueOnce(matches)
	panel.querySelector<HTMLButtonElement>(".fix")!.click()
	const input = panel.querySelector("input")!
	expect(panel.activeElement).toBe(input)
	expect(input.selectionEnd).toBe(title.length)
	input.value = "Dune Part Two"
	input.setSelectionRange(4, 4)
	await vi.waitFor(() => expect(panel.querySelector(".result")).toBeTruthy())
	expect(panel.querySelector("input")?.value).toBe("Dune Part Two")
	expect(panel.activeElement).toBe(input)
	expect(input.selectionStart).toBe(4)
	const row = panel.querySelector<HTMLButtonElement>(".result")!
	row.focus()
	row.click()
	expect(panel.activeElement?.getAttribute("aria-pressed")).toBe("true")
	panel.querySelector<HTMLButtonElement>(".actions .secondary")!.click()
	expect(panel.activeElement).toBe(panel.querySelector(".fix"))
	panel.querySelector<HTMLButtonElement>(".close")!.click()
	expect(document.activeElement).toBe(badge)
	badge.remove()
})

function openFilm(personal: PersonalStatus = { watchlist: true }) {
	const badge = document.createElement("button")
	document.body.append(badge)
	attachInspector(
		badge,
		{
			id: 23,
			title: "Past Lives",
			score: 8,
			vote_count: 50,
			release_date: "2023",
			media_type: "movie",
			poster_path: null,
			date: "",
			db: "tmdb",
			source: "letterboxd",
			rating: 3.94,
			rating_count: 125000,
			rating_url: "https://letterboxd.com/film/past-lives/",
			friends_rating: 4.2,
			friends_count: 7,
			friends: [
				{ name: "Sam", rating: 4.5 },
				{ name: "Alex", rating: 4 },
				{ name: "Priya", rating: 3.5 },
				{ name: "Jo", rating: 3 },
			],
		},
		personal,
		"Netflix",
		true,
		"Past Lives",
	)
	badge.focus()
	const panel = document.querySelector("[data-sb-inspector]")!.shadowRoot!
	return { badge, panel }
}

it("adds the other sites' scores when they arrive without moving keyboard focus", async () => {
	let arrive: (value: Awaited<ReturnType<typeof getAllScores>>) => void = () => {}
	vi.mocked(getAllScores).mockReturnValueOnce(new Promise((resolve) => (arrive = resolve)))
	const { badge, panel } = openFilm()
	const fix = panel.querySelector<HTMLButtonElement>('[aria-label="Not this title?"]')!
	fix.focus()
	arrive({
		scores: { imdb: { source: "imdb", rating: 7.8, rating_count: 410_000, url: "https://www.imdb.com/title/tt1/" } },
		transient: false,
	})
	await vi.waitFor(() => expect(panel.querySelectorAll(".scores .cell")).toHaveLength(2))
	expect(panel.activeElement).toBe(fix)
	badge.remove()
})

it("labels both scores and returns keyboard navigation to the card row", () => {
	const { badge, panel } = openFilm()
	expect(panel.querySelector(".score")?.textContent).toContain("7 ratings")
	expect(panel.querySelector<HTMLElement>(".scores .cell")?.title).toContain("125K ratings")
	expect(badge.getAttribute("aria-expanded")).toBe("true")
	badge.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true }))
	expect(panel.activeElement?.getAttribute("aria-label")).toBe("Not this title?")
	panel.activeElement!.dispatchEvent(
		new KeyboardEvent("keydown", { key: "Tab", shiftKey: true, bubbles: true, composed: true }),
	)
	expect(document.activeElement).toBe(badge)
	const last = panel.querySelector<HTMLAnchorElement>(".actions a")!
	expect(last.textContent).toBe("Open on Letterboxd")
	last.focus()
	last.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true, composed: true }))
	expect(document.activeElement).toBe(badge)
	expect(badge.getAttribute("aria-expanded")).toBe("false")
	badge.remove()
})

it("retries a failed availability lookup without replacing the focused control", async () => {
	const { badge, panel } = openFilm()
	const toggle = panel.querySelector<HTMLButtonElement>(".where-toggle")!
	vi.mocked(sendMessage).mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce({ results: {} })
	toggle.focus()
	toggle.click()
	await vi.waitFor(() => expect(panel.querySelector(".providers")?.textContent).toContain("Couldn’t"))
	expect(panel.activeElement).toBe(toggle)
	const retry = panel.querySelector<HTMLButtonElement>(".retry")!
	retry.focus()
	retry.click()
	await vi.waitFor(() => expect(panel.querySelector(".providers")?.textContent).toContain("No other"))
	expect(panel.activeElement).toBe(toggle)
	panel.querySelector<HTMLButtonElement>(".close")!.click()
	badge.remove()
})

it("cancels a pending pointer dismissal when Tab enters the inspector", () => {
	vi.useFakeTimers()
	const { badge, panel } = openFilm()
	try {
		document.dispatchEvent(new MouseEvent("pointermove", { clientX: 900, clientY: 700 }))
		badge.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true }))
		vi.advanceTimersByTime(500)
		expect(badge.getAttribute("aria-expanded")).toBe("true")
		expect(panel.activeElement).toBe(panel.querySelector(".fix"))
	} finally {
		panel.querySelector<HTMLButtonElement>(".close")!.click()
		badge.remove()
		vi.useRealTimers()
	}
})

const rowText = (row: Element | null | undefined) =>
	Array.from(row?.children ?? [])
		.map((cell) => cell.textContent)
		.join(" ")

it("opens the friends list from the Friends row and keeps Friends and You on screen", () => {
	const { badge, panel } = openFilm({ watched: 4.5, watchlist: false })
	const toggle = panel.querySelector<HTMLButtonElement>(".friends button")!
	const list = panel.querySelector<HTMLElement>(".people")!
	expect(rowText(panel.querySelector(".friends"))).toBe("Friends 7 ratings 4.2/5")
	expect(rowText(panel.querySelector(".personal"))).toBe("You ★★★★★ 4.5/5")
	expect(toggle.getAttribute("aria-expanded")).toBe("false")
	expect(toggle.getAttribute("aria-controls")).toBe(list.id)
	expect(list.hidden).toBe(true)

	toggle.click()
	expect(toggle.getAttribute("aria-expanded")).toBe("true")
	expect(list.hidden).toBe(false)
	expect(Array.from(list.querySelectorAll(".friend")).map(rowText)).toEqual([
		"S Sam ★★★★★",
		"A Alex ★★★★★",
		"P Priya ★★★★★",
		"+4 See all 7 friends →",
	])
	expect(list.querySelector<HTMLAnchorElement>(".see-all")!.href).toBe(
		"https://letterboxd.com/buddy/friends/film/past-lives/",
	)
	expect(rowText(panel.querySelector(".friends"))).toBe("Friends 7 ratings 4.2/5")
	expect(rowText(panel.querySelector(".personal"))).toBe("You ★★★★★ 4.5/5")

	toggle.click()
	expect(toggle.getAttribute("aria-expanded")).toBe("false")
	expect(list.hidden).toBe(true)
	panel.querySelector<HTMLButtonElement>(".close")!.click()
	badge.remove()
})

it("folds the friends list on the first Escape and closes on the second, returning focus to the badge", () => {
	const { badge, panel } = openFilm()
	const toggle = panel.querySelector<HTMLButtonElement>(".friends button")!
	toggle.focus()
	toggle.click()
	const escape = () =>
		panel.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, composed: true }))

	escape()
	expect(toggle.getAttribute("aria-expanded")).toBe("false")
	expect(panel.querySelector<HTMLElement>(".people")!.hidden).toBe(true)
	expect(panel.activeElement).toBe(toggle)
	expect(badge.getAttribute("aria-expanded")).toBe("true")

	escape()
	expect(badge.getAttribute("aria-expanded")).toBe("false")
	expect(document.querySelector("[data-sb-inspector]")).toBeNull()
	expect(document.activeElement).toBe(badge)
	badge.remove()
})

it("flips a panel opened low on the screen upwards when the friends list grows it, and back when Escape folds it", async () => {
	const rect = (top: number, height: number, left = 100, width = 80) =>
		({ top, bottom: top + height, left, right: left + width, width, height, x: left, y: top }) as DOMRect
	vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
		if (!this.matches("[data-sb-inspector]")) return rect(600, 40)
		const open = this.shadowRoot?.querySelector<HTMLElement>(".people")?.hidden === false
		return rect(0, open ? 400 : 120, 0, 328)
	})
	const { badge, panel } = openFilm()
	const host = document.querySelector<HTMLElement>("[data-sb-inspector]")!
	await nextFrame()
	expect(innerHeight).toBe(768)
	expect(host.style.top).toBe("600px")

	const toggle = panel.querySelector<HTMLButtonElement>(".friends button")!
	toggle.focus()
	toggle.click()
	layout()
	await nextFrame()
	// too tall to open down from the badge, so it opens up from the badge's bottom edge
	expect(host.style.top).toBe("240px")

	panel.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, composed: true }))
	layout()
	await nextFrame()
	expect(host.style.top).toBe("600px")
	panel.querySelector<HTMLButtonElement>(".close")!.click()
	badge.remove()
})
