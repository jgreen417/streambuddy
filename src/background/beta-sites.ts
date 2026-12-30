// The beta's content script, on the beta sites the viewer has turned it on for. Turning it on grants streamBuddy that
// one site; the script is registered for every granted site, and put into the site's open tabs so they need no reload.
// Turning it off (in the popup, or in the browser's own site access settings) takes the grant back, and the script
// with it.
import { BETA_SITES, type BetaSite } from "@/constants/streamingServices"
import betaScript from "@/content-script/beta.ts?iife"

const SCRIPT_ID = "streambuddy-beta"

async function grantedSites(): Promise<BetaSite[]> {
	const granted = await Promise.all(
		BETA_SITES.map((site) => browser.permissions.contains({ origins: [...site.matches] })),
	)
	return BETA_SITES.filter((_, index) => granted[index])
}

async function syncBetaScript() {
	const matches = (await grantedSites()).flatMap(({ matches }) => [...matches])
	const [registered] = await browser.scripting.getRegisteredContentScripts({ ids: [SCRIPT_ID] })
	if (registered && [...(registered.matches ?? [])].sort().join() === [...matches].sort().join()) return
	if (registered) await browser.scripting.unregisterContentScripts({ ids: [SCRIPT_ID] })
	if (matches.length)
		await browser.scripting.registerContentScripts([
			{ id: SCRIPT_ID, js: [betaScript], matches, runAt: "document_idle", persistAcrossSessions: true },
		])
}

// the site's tabs that are already open start the beta at once; the script itself ignores a second copy
async function startInOpenTabs(origins: string[]) {
	const tabs = await browser.tabs.query({ url: origins })
	await Promise.all(
		tabs.map(({ id }) =>
			id === undefined
				? undefined
				: browser.scripting.executeScript({ target: { tabId: id }, files: [betaScript] }).catch(() => {}),
		),
	)
}

const isBetaOrigin = (origin: string) =>
	BETA_SITES.some(({ matches }) => (matches as readonly string[]).includes(origin))

export function startBetaSites() {
	// listened for here rather than in the popup, which Firefox closes while it shows the permission prompt
	browser.permissions.onAdded.addListener(async ({ origins = [] }) => {
		const beta = origins.filter(isBetaOrigin)
		if (!beta.length) return
		await syncBetaScript()
		await startInOpenTabs(beta)
	})
	browser.permissions.onRemoved.addListener(({ origins = [] }) => {
		if (origins.some(isBetaOrigin)) syncBetaScript()
	})
	syncBetaScript().catch((error) => console.debug("streamBuddy beta sites:", error))
}
