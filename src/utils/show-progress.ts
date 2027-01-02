// The episode of each show the viewer last watched, for the hover card's "Up to S2 E3 · 14 episodes left"
const STORAGE_KEY = "showProgress"
// the most recently watched shows kept; older ones drop off
const KEPT = 200

export type ShowProgress = { season: number; episode: number; at: number }
type ProgressLog = Record<string, ShowProgress>

// a show's name in a form the player's title and TMDb's agree on, in any script
export const progressKey = (title: string) =>
	title
		.normalize("NFKD")
		// accents come off Latin letters only: in kana or Devanagari a mark makes a different letter (が, का)
		.replaceAll(/(\p{Script=Latin})\p{M}+/gu, "$1")
		.normalize("NFC")
		.toLowerCase()
		.replaceAll(/[^\p{L}\p{M}\p{N}]+/gu, " ")
		.trim()

export async function saveShowProgress(show: string, season: number, episode: number) {
	// a title with no letters or digits left would share its key with every other such title
	const key = progressKey(show)
	if (!key) return
	const stored = (await browser.storage.local.get(STORAGE_KEY))[STORAGE_KEY] as ProgressLog | undefined
	const log: ProgressLog = { ...stored, [key]: { season, episode, at: Date.now() } }
	const kept = Object.entries(log)
		.sort(([, a], [, b]) => b.at - a.at)
		.slice(0, KEPT)
	await browser.storage.local.set({ [STORAGE_KEY]: Object.fromEntries(kept) })
}

export async function showProgress(show: string): Promise<ShowProgress | undefined> {
	const key = progressKey(show)
	if (!key) return undefined
	const stored = (await browser.storage.local.get(STORAGE_KEY))[STORAGE_KEY] as ProgressLog | undefined
	return stored?.[key]
}
