import { sendMessage } from "webext-bridge/content-script"
import { showPromptCard } from "@/content-script/prompt-card"
import type { RatingsSite } from "@/content-script/sites/types"
import { settings, settingsReady } from "@/stores/settings"

const DELAY = 3_000

// The one-time card that offers Rotten Tomatoes scores. Their site permission stays optional, so the update asks
// nothing; the card's Allow opens a streamBuddy page, because only a page of the extension can ask for a permission,
// and only from a click there. The background sets rottenTomatoesTip on a new install and on an update from before
// 1.4.1. It waits for the settings card to be answered, and for a browse page, and skips anyone who has it on.
export async function startRottenTomatoesTip(site: RatingsSite) {
	if (window !== window.top) return
	await settingsReady
	const wait = () => new Promise((resolve) => setTimeout(resolve, DELAY))
	const flags = () => browser.storage.local.get(["rottenTomatoesTip", "settingsTip"])
	let hide: (() => void) | undefined
	const done = () => browser.storage.local.remove("rottenTomatoesTip")
	browser.storage.onChanged.addListener((changes, area) => {
		if (area === "local" && changes.rottenTomatoesTip && !changes.rottenTomatoesTip.newValue) hide?.()
	})
	await wait()
	for (let state = await flags(); state.rottenTomatoesTip === true; state = await flags()) {
		if (settings.value.General.rottenTomatoes) {
			hide?.()
			await done()
			return
		}
		if (state.settingsTip === true || site.isPlayerPage()) {
			hide?.()
			hide = undefined
		} else if (!hide)
			hide = showPromptCard({
				id: "sb-rotten-tomatoes-tip",
				label: "Rotten Tomatoes scores",
				title: "Rotten Tomatoes scores are here",
				text: "See the Tomatometer beside Letterboxd and IMDb when you hover a score. Your browser asks once to allow rottentomatoes.com.",
				actions: [
					{
						label: "Allow",
						onClick: () => {
							done()
							Promise.resolve(sendMessage("openRottenTomatoes", {}, "background")).catch(() => {})
						},
					},
					{ label: "Not now", onClick: done },
				],
				closeLabel: "Close",
				onClose: done,
			})
		await wait()
	}
}
