// The episode of each show the viewer last watched, for the hover card's "Up to S2 E3 · 14 episodes left"
const STORAGE_KEY = "showProgress"
// the most recently watched shows kept; older ones drop off
const KEPT = 200

export type ShowProgress = { season: number; episode: number; at: number }
type ProgressLog = Record<string, ShowProgress>

// a show's name in a form the player's title and TMDb's agree on
export const showKey = (title: string) =>
	title
		.normalize("NFKD")
		.replaceAll(/[̀-ͯ]/g, "")
		.toLowerCase()
		.replaceAll(/[^a-z0-9]+/g, " ")
		.trim()

export async function saveShowProgress(show: string, season: number, episode: number) {
	const stored = (await browser.storage.local.get(STORAGE_KEY))[STORAGE_KEY] as ProgressLog | undefined
	const log: ProgressLog = { ...stored, [showKey(show)]: { season, episode, at: Date.now() } }
	const kept = Object.entries(log)
		.sort(([, a], [, b]) => b.at - a.at)
		.slice(0, KEPT)
	await browser.storage.local.set({ [STORAGE_KEY]: Object.fromEntries(kept) })
}

export async function showProgress(show: string): Promise<ShowProgress | undefined> {
	const stored = (await browser.storage.local.get(STORAGE_KEY))[STORAGE_KEY] as ProgressLog | undefined
	return stored?.[showKey(show)]
}
