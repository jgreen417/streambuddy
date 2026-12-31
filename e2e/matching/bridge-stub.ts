// Stands in for webext-bridge when the matcher runs outside the extension: the only message title matching sends is
// "fetch" to TMDb, and score.ts answers it from recorded replies.
type Answer = (url: string) => Promise<unknown>
export const tmdb: { answer: Answer } = { answer: async () => null }
export async function sendMessage(name: string, data: { url: string }) {
	if (name !== "fetch") throw new Error(`the matcher sent "${name}", which scoring doesn't answer`)
	return tmdb.answer(data.url)
}
