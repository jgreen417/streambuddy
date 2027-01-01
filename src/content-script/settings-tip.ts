import { sendMessage } from "webext-bridge/content-script"
import { showPromptCard } from "@/content-script/prompt-card"
import type { RatingsSite } from "@/content-script/sites/types"
import { settings } from "@/stores/settings"
import { RATING_SOURCES } from "@/utils/rating-sources"

// once ratings have had a moment to appear, so the card isn't the first thing on the page
const DELAY = 3_000

function scoresLine() {
	const { filmScore, seriesScore } = settings.value.General
	const film = RATING_SOURCES[filmScore].name
	const series = RATING_SOURCES[seriesScore].name
	return film === series ? `${film} scores on films and series.` : `${film} scores on films, ${series} on series.`
}

// The one-time card that says what streamBuddy is showing and that settings can change it. The background sets
// settingsTip on a new install and on an update from before 1.4; any answer clears it, in every open tab. It waits
// for a browse page, so it never sits over a player's controls.
export async function startSettingsTip(site: RatingsSite) {
	if (window !== window.top) return
	const wait = () => new Promise((resolve) => setTimeout(resolve, DELAY))
	const pending = async () => (await browser.storage.local.get("settingsTip")).settingsTip === true
	await wait()
	let hide: (() => void) | undefined
	const done = () => browser.storage.local.remove("settingsTip")
	browser.storage.onChanged.addListener((changes, area) => {
		if (area === "local" && changes.settingsTip && !changes.settingsTip.newValue) hide?.()
	})
	// a site that moves to its player without a reload (Netflix) takes the card away until the next browse page
	while (await pending()) {
		if (site.isPlayerPage()) {
			hide?.()
			hide = undefined
		} else if (!hide)
			hide = showPromptCard({
				id: "sb-settings-tip",
				label: "streamBuddy settings",
				title: "streamBuddy is on",
				text: `${scoresLine()} Make it yours in settings: put Rotten Tomatoes on posters, add your Letterboxd friends, skip intros and ads, set playback speed and more.`,
				actions: [
					{
						label: "Open settings",
						onClick: () => {
							done()
							Promise.resolve(sendMessage("openSettings", {}, "background")).catch(() => {})
						},
					},
					{ label: "Got it", onClick: done },
				],
				closeLabel: "Close",
				onClose: done,
			})
		await wait()
	}
}
