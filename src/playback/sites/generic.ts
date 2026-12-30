import type { SiteAdapter } from "../types"
import { mainVideo } from "./dom"

// a preview or trailer playing in a card or banner is shorter or smaller than this; a title being watched isn't
const MIN_SECONDS = 5 * 60
const MIN_SHARE_OF_WIDTH = 0.6

// The beta sites' player: whatever <video> is playing a long title across most of the window. Nothing about the site
// is known, so there are no skips or ad handling here, only streamBuddy's speed control.
function video(): HTMLVideoElement | null {
	const candidate = mainVideo()
	if (!candidate || !(candidate.duration >= MIN_SECONDS)) return null
	return candidate.getBoundingClientRect().width >= innerWidth * MIN_SHARE_OF_WIDTH ? candidate : null
}

export const generic: SiteAdapter = {
	service: "Beta",
	video,
	// the box the video fills, so the speed pill stays on screen in fullscreen
	playerRoot: () => {
		const playing = video()
		if (!playing) return null
		return document.fullscreenElement instanceof HTMLElement && document.fullscreenElement.contains(playing)
			? document.fullscreenElement
			: playing.parentElement
	},
	skipButton: () => null,
	episodeKey: () => location.pathname,
	episodeNumber: () => null,
	showTitle: () => null,
}
