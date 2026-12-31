import { watch } from "vue"
import { betaSiteForHost } from "@/constants/streamingServices"
import { showPromptCard } from "@/content-script/prompt-card"
import { startSharedFunctions } from "@/content-script/shared-functions"
import { betaSite, hasArtwork } from "@/content-script/sites/beta"
import { generic } from "@/playback/sites/generic"
import { startPlayback } from "@/playback/start"
import { settings, settingsReady } from "@/stores/settings"

const MIN_POSTERS = 3
// a page that has none after half a minute isn't going to
const MAX_CHECKS = 30

// On a beta site nothing runs until the viewer turns the beta on for it, from the card this shows once or the popup
async function startBeta() {
	const site = betaSiteForHost(location.hostname)
	// the beta's sites are top-level pages; their players' frames get nothing
	if (!site || window !== window.top) return
	await settingsReady
	const isOn = () => settings.value.Beta.on.includes(site.name)
	let started = false
	const start = () => {
		if (started) return
		started = true
		startSharedFunctions(betaSite)
		startPlayback(generic)
	}
	let hide: (() => void) | undefined
	// only offered on a page with posters to rate, not a sign-in wall or a "not available in your region" page, and
	// judged by the size of its images alone, so nothing on the page is read before the viewer says yes
	// for half a minute after each page the site moves to without a reload (a sign-in page, then the posters)
	let checks = 0
	let page = location.href
	const offer = setInterval(() => {
		if (isOn() || settings.value.Beta.dismissed.includes(site.name)) return clearInterval(offer)
		if (location.href !== page) {
			page = location.href
			checks = 0
		}
		if (++checks > MAX_CHECKS || !hasArtwork(MIN_POSTERS)) return
		clearInterval(offer)
		const answer = (key: "on" | "dismissed") => {
			settings.value.Beta[key] = [...settings.value.Beta[key], site.name]
		}
		// the × only hides the card until the next visit
		hide = showPromptCard({
			id: "sb-beta-prompt",
			label: `streamBuddy beta on ${site.name}`,
			title: `streamBuddy on ${site.name}`,
			tag: "Beta",
			text: "Adds ratings and speed control here. Some posters may be missed.",
			actions: [
				{ label: "Try the beta", onClick: () => answer("on") },
				{ label: "No thanks", onClick: () => answer("dismissed") },
			],
		})
	}, 1_000)
	if (isOn()) start()
	// turned on here or from the popup: start without a reload and take the card away; turned off: reload, so the
	// badges and speed pill already drawn go too
	watch(isOn, (on) => {
		if (on) {
			hide?.()
			start()
		} else if (started) location.reload()
	})
}

startBeta()
