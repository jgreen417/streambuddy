import { startSharedFunctions } from "@/content-script/shared-functions"
import { betaSite } from "@/content-script/sites/beta"
import { generic } from "@/playback/sites/generic"
import { startPlayback } from "@/playback/start"

// registered by the background on the beta sites the viewer turned on, and put into their open tabs when turned on;
// a second copy in the same tab would double every badge
const marker = "__streamBuddyBeta"
const page = globalThis as typeof globalThis & { [marker]?: boolean }
if (!page[marker]) {
	page[marker] = true
	startSharedFunctions(betaSite)
	startPlayback(generic)
}
