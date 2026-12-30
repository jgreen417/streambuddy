import { watch } from "vue"
import { betaSiteForHost } from "@/constants/streamingServices"
import { showBetaPrompt } from "@/content-script/beta-prompt"
import { startSharedFunctions } from "@/content-script/shared-functions"
import { betaSite } from "@/content-script/sites/beta"
import { generic } from "@/playback/sites/generic"
import { startPlayback } from "@/playback/start"
import { settings, settingsReady } from "@/stores/settings"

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
	const hide =
		isOn() || settings.value.Beta.dismissed.includes(site.name)
			? undefined
			: showBetaPrompt(site, (on) => {
					const key = on ? "on" : "dismissed"
					settings.value.Beta[key] = [...settings.value.Beta[key], site.name]
				})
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
