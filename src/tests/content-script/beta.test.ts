import { describe, expect, it, vi } from "vitest"
import {
	cardTitle,
	findCards,
	hasArtwork,
	mediaTypeFromHref,
	titleFromLabel,
	titleFromSlug,
	yearFromHref,
} from "@/content-script/sites/beta"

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

	it("takes a genre as a title only when the site names it outright", () => {
		expect(titleFromLabel("Watch War", true)?.title).toBe("War")
		expect(titleFromLabel("Thriller")).toBeUndefined()
	})

	it("reads films and shows from the addresses sites use", () => {
		expect(mediaTypeFromHref("/en/au/films/perfect-days")).toBe("movie")
		expect(mediaTypeFromHref("https://watch.plex.tv/show/corner-gas")).toBe("tv")
		expect(mediaTypeFromHref("/watch/1234")).toBeNull()
		expect(yearFromHref("/watch/the-dukes-of-hazzard-2005")).toBe("2005")
		expect(yearFromHref("/watch/blade-runner-2049")).toBeUndefined()
		expect(yearFromHref("/watch/1917")).toBeUndefined()
		expect(titleFromSlug("/en-GB/movie/chaos-2005-2")).toBe("chaos")
		expect(titleFromSlug("/en-GB/show/patience-1/season/3")).toBe("patience")
		expect(titleFromSlug("/movie/toy-story-3")).toBe("toy-story-3")
		expect(titleFromSlug("/movie/blade-runner-2049")).toBe("blade-runner-2049")
		expect(titleFromSlug("https://tv.apple.com/au/movie/jaws/umc.cmc.2bz6")).toBe("jaws")
		expect(titleFromSlug("/au/movies/video/ALVE01M87SSMDYE9")).toBeUndefined()
	})
})

// cards as the beta sites lay them out, each a link around its poster
describe("beta site cards", () => {
	const page = (cards: [href: string, alt: string][]) => {
		document.body.innerHTML = cards.map(([href, alt]) => `<a href="${href}"><img alt="${alt}"></a>`).join("")
		vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 160, 240))
		const found = findCards()
		vi.restoreAllMocks()
		return found
	}

	it("leaves out posters that link to a review, a discussion, a trailer, a live channel or a genre", () => {
		const found = page([
			["/en-GB/movie/hush-2016", "Hush"],
			["/en-GB/movie/digger-2026/review/tyl33t", "Review of Digger by Ty Leet"],
			["/en-GB/show/the-rookie/discussions/NTqbH-season-9", "The Rookie"],
			[
				"/en-GB/watch/video?uri=provider%3A%2F%2Ftv.plex.provider.discover%2Flibrary%2Fmetadata%2F1%2Fextras%2F2",
				"Oswald",
			],
			["/en-GB/live-tv/channel/hells-kitchen-2", "Hell's Kitchen"],
			["https://tv.apple.com/au/room/dramas/edt.item.6452", "Dramas"],
			["https://tv.apple.com/au/movie/room/umc.cmc.1", "Room"],
		])
		expect(found.map((card) => cardTitle(card)?.title)).toEqual(["Hush", "Room"])
	})

	it("trusts the address over artwork named for something else", () => {
		const [twinPeaks, portrait] = page([
			["/en/au/series/twin-peaks", "Northwest Passage"],
			["/en/au/films/portrait-de-la-jeune-fille-en-feu", "Portrait of a Lady on Fire"],
		])
		expect(cardTitle(twinPeaks)?.title).toBe("twin peaks")
		expect(cardTitle(portrait)?.title).toBe("Portrait of a Lady on Fire")
	})
})

// before the viewer turns the beta on, the page is only measured: no title, label or alt text is read
it("decides whether to offer the beta without reading what the page says", () => {
	document.body.innerHTML = Array.from(
		{ length: 3 },
		(_, i) => `<a href="/film/${i}" aria-label="Film ${i}"><img alt="Film ${i}"></a>`,
	).join("")
	vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 160, 240))
	const getAttribute = vi.spyOn(Element.prototype, "getAttribute")
	const text = vi.spyOn(Node.prototype, "textContent", "get")
	expect(hasArtwork(3)).toBe(true)
	expect(getAttribute).not.toHaveBeenCalled()
	expect(text).not.toHaveBeenCalled()
	vi.restoreAllMocks()
})
