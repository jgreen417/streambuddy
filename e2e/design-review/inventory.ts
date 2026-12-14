// `npx tsx e2e/design-review/inventory.ts` — one standalone, offline HTML inventory of every rating-badge scenario
// in the CURRENT design: Netflix, Prime Video and HBO Max, every supported badge style/friend/personal/compact state,
// at desktop plus representative narrow/mobile (and one ultrawide) viewport sizes.
//
// This is deliberately not a comparison and not a test: it captures the current working tree's real extension and
// writes a single self-contained HTML file (images embedded, no server/CDN) that a designer can open from Finder.
import { mkdir, writeFile } from "node:fs/promises"
import path from "node:path"
import { ensureExtensionBuild } from "./build"
import { captureSelection } from "./capture"
import { drainBrowserPools } from "./browser"
import { EXIT_INFRASTRUCTURE, ReviewError, VIEWPORTS, type CaptureResult, type ViewportName } from "./model"
import { OUTPUT_ROOT } from "./paths"
import { environmentFingerprint, headSha } from "./provenance"
import { allScenarios } from "./registry"
import { escapeHtml } from "./report"

const INVENTORY_DIR = path.join(OUTPUT_ROOT, "inventory")
const INVENTORY_HTML = path.join(INVENTORY_DIR, "badge-inventory.html")
const INVENTORY_JSON = path.join(INVENTORY_DIR, "badge-inventory.json")

/** Extra representative viewport sizes on top of each scenario's declared viewport. */
const VIEWPORT_SAMPLES: { viewport: ViewportName; ids: string[] }[] = [
	{
		viewport: "narrow",
		ids: [
			"netflix.badges.standard.desktop",
			"netflix.badges.glass-frosted",
			"netflix.badges.compact",
			"netflix.badges.friends-dots",
			"netflix.badges.imdb-only",
			"netflix.badges.signed-out",
			"prime.badges.carousel",
			"max.badges.poster",
		],
	},
	{
		viewport: "mobile",
		ids: [
			"netflix.badges.standard.desktop",
			"netflix.badges.glass-frosted",
			"netflix.badges.compact",
			"netflix.badges.friends-dots",
			"prime.badges.carousel",
			"max.badges.poster",
		],
	},
	{ viewport: "ultrawide", ids: ["netflix.badges.standard.desktop"] },
]

const SERVICE_NAMES: Record<string, string> = {
	netflix: "Netflix",
	prime: "Prime Video",
	max: "HBO Max",
}

function settingsSummary(
	settings: { General?: Record<string, unknown>; Video?: Record<string, unknown> } | undefined,
): string {
	if (!settings) return "extension defaults (classic badge, labels, mixed ratings, signed in)"
	const parts = [...Object.entries(settings.General ?? {}), ...Object.entries(settings.Video ?? {})].map(
		([key, value]) => `${key}=${String(value)}`,
	)
	return parts.length ? parts.join(" · ") : "extension defaults"
}

function statusOf(geometry: CaptureResult["geometry"], behaviour: CaptureResult["behaviour"]): string {
	if (!geometry && !behaviour) return "captured"
	const geometryText = geometry
		? geometry.ok
			? "placement pass"
			: `placement fail: ${geometry.problems.join("; ")}`
		: ""
	const behaviourText = behaviour
		? behaviour.ok
			? "behaviour pass"
			: `behaviour fail: ${behaviour.problems.join("; ")}`
		: ""
	return [geometryText, behaviourText].filter(Boolean).join(" · ")
}

const escape = (value: string): string => escapeHtml(value)

function page(documentTitle: string, generatedAt: string, sha: string, cards: string, legend: string): string {
	return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${escape(documentTitle)}</title>
<style>
:root { color-scheme: dark; }
* { box-sizing: border-box; }
body { margin: 0; background: #141110; color: #f4ece2; font: 14px/1.45 system-ui, -apple-system, "Segoe UI", sans-serif; }
header { padding: 28px 32px 20px; border-bottom: 1px solid #3a312c; background: linear-gradient(180deg, #1b1714, #141110); }
h1 { margin: 0 0 6px; font-size: 24px; letter-spacing: -0.02em; }
h2 { margin: 34px 32px 12px; font-size: 18px; }
.sub { color: #b9a894; max-width: 1100px; }
.meta { margin-top: 10px; color: #8d7d6c; font: 12px/1.6 ui-monospace, SFMono-Regular, Menlo, monospace; }
.legend { margin: 18px 32px 0; padding: 14px 18px; border: 1px solid #3a312c; border-radius: 12px; background: #1a1512; }
.legend h3 { margin: 0 0 8px; font-size: 13px; color: #ffa37d; text-transform: uppercase; letter-spacing: 0.08em; }
.legend table { border-collapse: collapse; font-size: 12px; }
.legend td { padding: 2px 14px 2px 0; vertical-align: top; }
.legend td:first-child { color: #b9a894; white-space: nowrap; }
main { padding: 8px 32px 48px; }
.grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(330px, 1fr)); gap: 18px; margin-top: 14px; }
.card { border: 1px solid #3a312c; border-radius: 14px; background: #1a1512; overflow: hidden; display: flex; flex-direction: column; }
.shot { background: #0d0b0a; padding: 10px; display: flex; align-items: center; justify-content: center; min-height: 120px; }
.shot img { max-width: 100%; height: auto; display: block; border-radius: 6px; }
.body { padding: 12px 14px 14px; }
.id { font: 12px/1.4 ui-monospace, SFMono-Regular, Menlo, monospace; color: #ffb894; word-break: break-word; }
.desc { margin: 6px 0 8px; color: #d8cabb; font-size: 13px; }
.tags { display: flex; flex-wrap: wrap; gap: 6px; margin: 8px 0 0; }
.tag { border: 1px solid #4a3d34; border-radius: 999px; padding: 1px 8px; font-size: 11px; color: #cbb9a6; }
.kv { margin: 6px 0 0; font-size: 12px; color: #a89682; }
.kv b { color: #d9c8b5; font-weight: 600; }
footer { padding: 20px 32px 40px; color: #8d7d6c; font-size: 12px; border-top: 1px solid #3a312c; }
</style>
</head>
<body>
<header>
	<h1>streamBuddy rating badges — current design inventory</h1>
	<p class="sub">Every rating-badge scenario the visual review pipeline knows, captured from the real extension built at
	commit <strong>${escape(sha)}</strong> on the ${escape(SERVICE_NAMES.netflix)}, ${escape(SERVICE_NAMES.prime)} and
	${escape(SERVICE_NAMES.max)} fixture pages. This is an inventory of the current design, not a design proposal and not a
	regression report.</p>
	<div class="meta">generated ${escape(generatedAt)} · source ${escape(sha)} · offline, self-contained (images embedded)</div>
	<div class="legend">
		<h3>What is covered</h3>
		<table>
			<tr><td>badge styles</td><td>classic · smoked glass clear (freeze 0) · smoked glass frosted (freeze 100) · compact score-only</td></tr>
			<tr><td>friends ratings</td><td>labels · dots · trio · hidden</td></tr>
			<tr><td>personal ratings</td><td>watched/rated “you” (signed in) · watchlist/seen markers · signed out</td></tr>
			<tr><td>rating sources</td><td>Letterboxd + IMDb mixed · IMDb only · TMDb fallback · low-rating dim wash</td></tr>
			<tr><td>surfaces</td><td>standard rows · Top 10 · Continue Watching · episode/chip rows · narrow cards · Prime carousel, channel logo, super carousel, hero · Max posters and landscape tiles</td></tr>
			<tr><td>viewports</td><td>desktop 1440×900 · narrow 900×900 · mobile 375×812 · ultrawide 3440×1440 (representative samples)</td></tr>
		</table>
	</div>
</header>
<main>${legend}${cards}</main>
<footer>Generated by <code>npx tsx e2e/design-review/inventory.ts</code> · no live service, no network, no accounts.
Badge placement is the production design; nothing here changes it.</footer>
</body>
</html>
`
}

async function main(): Promise<void> {
	const build = await ensureExtensionBuild({ ref: "HEAD", mode: "worktree" })
	const environment = await environmentFingerprint("chromium")
	const sha = await headSha()
	const badges = allScenarios().filter((scenario) => scenario.scope === "badges" && scenario.service in SERVICE_NAMES)
	const extraViewports = new Map<string, ViewportName[]>()
	for (const sample of VIEWPORT_SAMPLES)
		for (const id of sample.ids) extraViewports.set(id, [...(extraViewports.get(id) ?? []), sample.viewport])
	const selected = badges.map((scenario) => ({
		scenario,
		viewports: [...new Set([...scenario.viewports, ...(extraViewports.get(scenario.id) ?? [])])],
	}))
	const captures = await captureSelection({
		selected,
		extensionDir: build.extensionDir,
		build,
		concurrency: 2,
		label: "inventory",
	})
	if (captures.failures.length)
		throw new ReviewError(
			EXIT_INFRASTRUCTURE,
			`${captures.failures.length} inventory capture(s) failed: ${captures.failures.map((failure) => `${failure.scenarioId}@${failure.viewport}: ${failure.message}`).join("; ")}`,
		)

	const byService = new Map<string, CaptureResult[]>()
	for (const capture of captures.captures.map((entry) => entry.capture))
		byService.set(capture.scenarioId.split(".")[0], [
			...(byService.get(capture.scenarioId.split(".")[0]) ?? []),
			capture,
		])
	const order = ["netflix", "prime", "max"]
	const cards = order
		.flatMap((service) => {
			const group = byService.get(service) ?? []
			if (!group.length) return []
			const heading = `<h2>${escape(SERVICE_NAMES[service])}<span class="meta"> · ${group.length} capture(s)</span></h2>`
			const items = group.map((capture) => {
				const scenario = badges.find((entry) => entry.id === capture.scenarioId)
				const viewport = VIEWPORTS[capture.viewport]
				const size = `${viewport.width}×${viewport.height}`
				const tags = (scenario?.tags ?? []).map((tag) => `<span class="tag">${escape(tag)}</span>`).join("")
				return `<article class="card">
	<div class="shot"><img alt="${escape(`${capture.scenarioId} at ${capture.viewport}`)}" src="data:image/png;base64,${capture.png.toString("base64")}" /></div>
	<div class="body">
		<div class="id">${escape(capture.scenarioId)}</div>
		<div class="desc">${escape(scenario?.description ?? "")}</div>
		<div class="kv"><b>viewport</b> ${escape(capture.viewport)} (${escape(size)}) · <b>v${capture.scenarioVersion}</b> · ${escape(capture.mode)} capture</div>
		<div class="kv"><b>settings</b> ${escape(settingsSummary(scenario?.settings))}</div>
		<div class="kv"><b>status</b> ${escape(statusOf(capture.geometry, capture.behaviour))}</div>
		<div class="tags">${tags}</div>
	</div>
</article>`
			})
			return [`${heading}<div class="grid">${items.join("\n")}</div>`]
		})
		.join("\n")
	const generatedAt = new Date().toISOString()
	const html = page("streamBuddy rating badges — current design inventory", generatedAt, sha, cards, "")
	await mkdir(INVENTORY_DIR, { recursive: true })
	await writeFile(INVENTORY_HTML, html)
	await writeFile(
		INVENTORY_JSON,
		`${JSON.stringify(
			{
				schemaVersion: 1,
				kind: "badge-design-inventory",
				generatedAt,
				source: { ref: "worktree", sha },
				environment,
				html: INVENTORY_HTML,
				scenarioCount: badges.length,
				captureCount: captures.captures.length,
				captures: captures.captures.map((entry) => ({
					scenarioId: entry.capture.scenarioId,
					viewport: entry.capture.viewport,
					width: entry.capture.width,
					height: entry.capture.height,
				})),
			},
			null,
			"\t",
		)}\n`,
	)
	await drainBrowserPools()
	console.log(
		JSON.stringify({
			html: INVENTORY_HTML,
			json: INVENTORY_JSON,
			scenarios: badges.length,
			captures: captures.captures.length,
			bytes: html.length,
		}),
	)
}

await main().catch((error) => {
	if (error instanceof ReviewError) console.error(`${error.message} (exit ${error.exitCode})`)
	else console.error(error)
	process.exitCode = 1
})
