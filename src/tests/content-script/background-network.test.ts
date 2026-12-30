import { afterEach, expect, it, vi } from "vitest"
import * as browser from "webextension-polyfill"
const handlers = new Map<string, (message: { data: { url: string; type: string } }) => Promise<unknown>>()
vi.mock("webext-bridge/background", () => ({
	onMessage: (name: string, callback: (message: { data: { url: string; type: string } }) => Promise<unknown>) =>
		handlers.set(name, callback),
}))
const realFetch = globalThis.fetch
afterEach(() => {
	globalThis.fetch = realFetch
	vi.restoreAllMocks()
	vi.useRealTimers()
})
it.each(["timeout", "broken body", "malformed JSON"])(
	"classifies %s in the background response and error channel",
	async (scenario) => {
		vi.useFakeTimers()
		Object.assign(browser.runtime, { onInstalled: { addListener: vi.fn() }, setUninstallURL: vi.fn() })
		Object.assign(browser, {
			alarms: { create: vi.fn(), onAlarm: { addListener: vi.fn() } },
			tabs: { create: vi.fn() },
		})
		const errors = vi.spyOn(console, "error").mockImplementation(() => {})
		globalThis.fetch = vi.fn(() =>
			scenario === "timeout"
				? new Promise<Response>(() => {})
				: scenario === "malformed JSON"
					? Promise.resolve(new Response("{"))
					: Promise.resolve(
							new Response(
								new ReadableStream({
									start(controller) {
										controller.error(new TypeError("Network body interrupted"))
									},
								}),
							),
						),
		)
		await import("@/background/index")
		const pending = handlers.get("fetch")!({
			data: { url: "https://api.themoviedb.org/3/configuration", type: "noAuth" },
		})
		const result = pending.then((value) => value)
		await vi.advanceTimersByTimeAsync(10_001)
		if (scenario === "malformed JSON") {
			expect(await result).toEqual({ error: expect.any(String) })
			expect(errors).toHaveBeenCalledOnce()
		} else {
			expect(await result).toEqual({
				error: scenario === "timeout" ? "Request timed out" : "Network response interrupted",
			})
			expect(errors).not.toHaveBeenCalled()
		}
	},
)

it("doesn't ask Rotten Tomatoes for a lookup still queued when the setting is switched off", async () => {
	Object.assign(browser.runtime, { onInstalled: { addListener: vi.fn() }, setUninstallURL: vi.fn() })
	Object.assign(browser, {
		alarms: { create: vi.fn(), onAlarm: { addListener: vi.fn() } },
		tabs: { create: vi.fn() },
		permissions: { contains: vi.fn(async () => true) },
	})
	let enabled = true
	vi.spyOn(browser.storage.sync, "get").mockImplementation(async () => ({
		settings: { General: { rottenTomatoes: enabled } },
	}))
	const answers: ((response: Response) => void)[] = []
	globalThis.fetch = vi.fn(() => new Promise<Response>((resolve) => answers.push(resolve)))
	await import("@/background/index")
	const ask = (title: string) =>
		handlers.get("rottenTomatoes")!({ data: { title, year: 2020, mediaType: "movie" } } as never)
	const lookups = ["A", "B", "C", "D", "E"].map(ask)
	await vi.waitFor(() => expect(globalThis.fetch).toHaveBeenCalledTimes(4))
	enabled = false
	for (const answer of answers.splice(0)) answer(new Response("", { status: 404 }))
	expect(await lookups[4]).toBeNull()
	expect(globalThis.fetch).toHaveBeenCalledTimes(4)
})
