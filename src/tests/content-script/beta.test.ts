import { describe, expect, it } from "vitest"
import { mediaTypeFromHref, titleFromLabel, yearFromHref } from "@/content-script/sites/beta"

// labels as the beta sites write them (Mubi, Plex, Stan, Paramount+), cut down to the title TMDb is asked for
describe("beta site card labels", () => {
	it("keeps the title and its year", () => {
		expect(titleFromLabel("Cashback (2006)")).toEqual({ title: "Cashback", year: "2006" })
		expect(titleFromLabel("Where Is the Friend's House?")).toEqual({ title: "Where Is the Friend's House?" })
		expect(titleFromLabel("Mr. Bean")).toEqual({ title: "Mr. Bean" })
		expect(titleFromLabel("Shaolin vs. Evil Dead (2004)")).toEqual({ title: "Shaolin vs. Evil Dead", year: "2004" })
	})

	it("drops what sites wrap around a title", () => {
		expect(titleFromLabel("Watch The Bear")?.title).toBe("The Bear")
		expect(titleFromLabel("Dune: Part Two poster")?.title).toBe("Dune: Part Two")
		expect(titleFromLabel("Aussie Shore S3")?.title).toBe("Aussie Shore")
		expect(titleFromLabel("The Rookie - Season 2")?.title).toBe("The Rookie")
		expect(titleFromLabel("Bridgerton •")?.title).toBe("Bridgerton")
		expect(titleFromLabel("Dune · 2024 · PG-13")?.title).toBe("Dune")
		expect(titleFromLabel("Reason 2 Live")?.title).toBe("Reason 2 Live")
		expect(titleFromLabel("back-to-the-future-iii")?.title).toBe("back to the future iii")
		expect(titleFromLabel("Dune: Part Two. Paul Atreides unites with the Fremen to take revenge")?.title).toBe(
			"Dune: Part Two",
		)
	})

	it("names no title for a label that isn't one", () => {
		for (const label of [
			"Poster",
			"WATCH",
			"2015",
			"Thriller",
			"Crime",
			"",
			"Start your free trial today and cancel anytime.",
		])
			expect(titleFromLabel(label)).toBeUndefined()
	})

	it("reads films and shows from the addresses sites use", () => {
		expect(mediaTypeFromHref("/en/au/films/perfect-days")).toBe("movie")
		expect(mediaTypeFromHref("https://watch.plex.tv/show/corner-gas")).toBe("tv")
		expect(mediaTypeFromHref("/watch/1234")).toBeNull()
		expect(yearFromHref("/watch/the-dukes-of-hazzard-2005")).toBe("2005")
		expect(yearFromHref("/watch/blade-runner-2049")).toBeUndefined()
		expect(yearFromHref("/watch/1917")).toBeUndefined()
	})
})
