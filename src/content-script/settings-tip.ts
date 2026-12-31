import { sendMessage } from "webext-bridge/content-script"
import { showPromptCard } from "@/content-script/prompt-card"

// once ratings have had a moment to appear, so the card isn't the first thing on the page
const DELAY = 3_000

// The one-time card that says what the scores are and where to change them. The background sets settingsTip on a
// new install and on an update from before the score choices; any answer here clears it, in every open tab.
export async function startSettingsTip() {
	if (window !== window.top) return
	const { settingsTip } = await browser.storage.local.get("settingsTip")
	if (settingsTip !== true) return
	await new Promise((resolve) => setTimeout(resolve, DELAY))
	const done = () => browser.storage.local.remove("settingsTip")
	const hide = showPromptCard({
		id: "sb-settings-tip",
		label: "streamBuddy settings",
		title: "streamBuddy is on",
		text: "Letterboxd scores on films, IMDb on series. Switch to Rotten Tomatoes or another site in settings.",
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
		onClose: done,
	})
	browser.storage.onChanged.addListener((changes, area) => {
		if (area === "local" && changes.settingsTip && !changes.settingsTip.newValue) hide()
	})
}
