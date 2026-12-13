import { sendMessage } from "webext-bridge/content-script"
import { describe, expect, it, vi } from "vitest"
import { attachInspector, parseProviders, providerService } from "../../content-script/inspector"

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

function openFilm() {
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
			friends_rating: 4.2,
			friends_count: 7,
			friends: [{ name: "Sam", rating: 4.5 }],
		},
		{ watchlist: true },
		"Netflix",
		true,
		"Past Lives",
	)
	badge.focus()
	const panel = document.querySelector("[data-sb-inspector]")!.shadowRoot!
	return { badge, panel }
}

it("labels both scores and returns keyboard navigation to the card row", () => {
	const { badge, panel } = openFilm()
	expect(panel.querySelector(".score")?.textContent).toContain("7 ratings")
	expect(panel.querySelector(".score")?.textContent).toContain("125K ratings")
	expect(badge.getAttribute("aria-expanded")).toBe("true")
	badge.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true }))
	expect(panel.activeElement).toBe(panel.querySelector(".close"))
	panel.activeElement!.dispatchEvent(
		new KeyboardEvent("keydown", { key: "Tab", shiftKey: true, bubbles: true, composed: true }),
	)
	expect(document.activeElement).toBe(badge)
	const last = panel.querySelector<HTMLButtonElement>(".fix")!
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
		expect(panel.activeElement).toBe(panel.querySelector(".close"))
	} finally {
		panel.querySelector<HTMLButtonElement>(".close")!.click()
		badge.remove()
		vi.useRealTimers()
	}
})
