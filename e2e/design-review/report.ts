// The offline HTML report: one portable, self-contained file a human opens straight from Finder. No server, no CDN,
// no network: screenshots are embedded as data URLs (or, for runs too large to embed, written beside the report as
// report-assets/ with relative <img src> paths that still work offline), and every untrusted string is escaped before
// it reaches the document.
//
// The page is generated as a single HTML string with inline <style> and <script>; the script is progressive enhancement
// (modes, split drag, zoom, modal, filters, keyboard) and the page is still readable without it.
import { readFile } from "node:fs/promises"
import path from "node:path"
import { atomicWrite, resolveInside } from "./paths"
import {
	EXIT_CORRUPT,
	EXIT_INVALID,
	VIEWPORTS,
	ReviewError,
	type BuildProvenance,
	type ComparisonEntry,
	type EnvironmentFingerprint,
	type ReviewSummary,
	type RunManifest,
} from "./model"

/** Total PNG bytes embedded as base64 before `auto` mode switches to the portable bundle. */
export const EMBED_LIMIT_BYTES = 24 * 1024 * 1024

export interface ReportResult {
	reportPath: string
	bytes: number
	selfContained: boolean
	assetsDir?: string
}

export interface WriteReportOptions {
	runRoot: string
	summary: ReviewSummary
	manifest: RunManifest
	/** `auto` embeds when the run is small enough, `self-contained` always embeds, `portable` always writes assets. */
	mode?: "auto" | "self-contained" | "portable"
}

type EmbeddedMode = "auto" | "self-contained" | "portable"

// ---------------------------------------------------------------------------------------------------------------------
// Escaping and formatting
// ---------------------------------------------------------------------------------------------------------------------

/**
 * Escapes a string for both HTML text and quoted attribute values. Everything that comes out of a run (scenario ids,
 * descriptions, failure messages, metadata) goes through here; nothing untrusted is ever interpolated raw.
 */
export function escapeHtml(value: string): string {
	return value
		.replaceAll("&", "&amp;")
		.replaceAll("<", "&lt;")
		.replaceAll(">", "&gt;")
		.replaceAll('"', "&quot;")
		.replaceAll("'", "&#39;")
}

const text = (value: string) => escapeHtml(value)
const numberText = (value: number) => (Number.isFinite(value) ? String(value) : "0")
const percentText = (value: number) => `${numberText(value)}%`
const signed = (value: number) => (value > 0 ? `+${numberText(value)}` : numberText(value))

function formatMs(value: number): string {
	if (!Number.isFinite(value) || value < 0) return "0 ms"
	if (value < 1_000) return `${Math.round(value)} ms`
	return `${(value / 1_000).toFixed(1)} s`
}

function viewportSize(viewport: ComparisonEntry["viewport"]): string {
	const size = VIEWPORTS[viewport]
	return size ? ` (${numberText(size.width)}×${numberText(size.height)})` : ""
}

const STATUS_LABEL: Record<ComparisonEntry["status"], string> = {
	changed: "Changed",
	unchanged: "Unchanged",
	failed: "Failed",
	warning: "Warning",
}

const RUN_STATUS_LABEL: Record<ReviewSummary["status"], string> = {
	pass: "Pass",
	changed: "Changed",
	failed: "Failed",
	"no-relevant-tests": "No relevant tests",
}

function revisionLabel(provenance: BuildProvenance): string {
	const sha = provenance.sha ? provenance.sha.slice(0, 10) : "no commit"
	return `${provenance.ref} @ ${sha}${provenance.dirty ? " (dirty)" : ""}`
}

function environmentLine(environment: EnvironmentFingerprint): string {
	return [
		`${environment.os} ${environment.arch}`,
		`Node ${environment.node}`,
		`Playwright ${environment.playwright}`,
		environment.browser,
		`DPR ${environment.deviceScaleFactor}`,
		`${environment.locale} · ${environment.timezone}`,
		`badge font ${environment.badgeFont}`,
	].join(" · ")
}

// ---------------------------------------------------------------------------------------------------------------------
// PNG loading
// ---------------------------------------------------------------------------------------------------------------------

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

/** Reads the IHDR dimensions of a PNG without decoding it; null when the bytes are not a PNG. */
function pngDimensions(buffer: Buffer): { width: number; height: number } | null {
	if (buffer.length < 24 || !buffer.subarray(0, 8).equals(PNG_SIGNATURE)) return null
	if (buffer.toString("ascii", 12, 16) !== "IHDR") return null
	const width = buffer.readUInt32BE(16)
	const height = buffer.readUInt32BE(20)
	if (!width || !height) return null
	return { width, height }
}

interface PngFile {
	rel: string
	file: string
	buffer: Buffer
	width: number
	height: number
}

async function readPng(runRoot: string, relative: string): Promise<PngFile> {
	const file = resolveInside(runRoot, relative, `report image ${relative}`)
	let buffer: Buffer
	try {
		buffer = await readFile(file)
	} catch {
		throw new ReviewError(EXIT_CORRUPT, `the report image is missing or unreadable: ${relative}`)
	}
	const dimensions = pngDimensions(buffer)
	if (!dimensions) throw new ReviewError(EXIT_CORRUPT, `the report image is not a PNG: ${relative}`)
	return { rel: relative, file, buffer, ...dimensions }
}

// ---------------------------------------------------------------------------------------------------------------------
// Images and assets
// ---------------------------------------------------------------------------------------------------------------------

interface ImageRef {
	rel: string
	href: string
	width: number
	height: number
}

interface RenderCard {
	comparison: ComparisonEntry
	scenario: RunManifest["scenarios"][number] | undefined
	before: ImageRef
	after: ImageRef
	pair: ImageRef
	diff: ImageRef
	commonWidth: number
	commonHeight: number
}

async function readCards(
	runRoot: string,
	comparisons: ComparisonEntry[],
	mode: EmbeddedMode,
): Promise<{ cards: RenderCard[]; totalBytes: number; selfContained: boolean; assetsDir?: string }> {
	const raw = new Map<string, PngFile>()
	const references: { comparison: ComparisonEntry; paths: string[] }[] = []
	for (const comparison of comparisons) {
		const paths = [comparison.before, comparison.after, comparison.pair, comparison.diff]
		for (const relative of paths) {
			if (raw.has(relative)) continue
			raw.set(relative, await readPng(runRoot, relative))
		}
		references.push({ comparison, paths })
	}
	let totalBytes = 0
	for (const png of raw.values()) totalBytes += png.buffer.length

	const selfContained = mode === "self-contained" || (mode === "auto" && totalBytes <= EMBED_LIMIT_BYTES)
	const hrefs = new Map<string, string>()
	let assetsDir: string | undefined
	if (selfContained) {
		for (const png of raw.values()) hrefs.set(png.rel, `data:image/png;base64,${png.buffer.toString("base64")}`)
	} else if (raw.size) {
		assetsDir = path.join(runRoot, "report-assets")
		for (const png of raw.values()) {
			const assetRel = `report-assets/${png.rel}`
			await atomicWrite(resolveInside(runRoot, assetRel, "report asset"), png.buffer)
			hrefs.set(png.rel, assetRel)
		}
	}

	const cards: RenderCard[] = comparisons.map((comparison) => {
		const before = raw.get(comparison.before)!
		const after = raw.get(comparison.after)!
		const pair = raw.get(comparison.pair)!
		const diff = raw.get(comparison.diff)!
		const ref = (png: PngFile): ImageRef => ({
			rel: png.rel,
			href: hrefs.get(png.rel)!,
			width: png.width,
			height: png.height,
		})
		return {
			comparison,
			scenario: undefined,
			before: ref(before),
			after: ref(after),
			pair: ref(pair),
			diff: ref(diff),
			commonWidth: Math.max(before.width, after.width),
			commonHeight: Math.max(before.height, after.height),
		}
	})
	return { cards, totalBytes, selfContained, assetsDir }
}

// ---------------------------------------------------------------------------------------------------------------------
// HTML fragments
// ---------------------------------------------------------------------------------------------------------------------

function statusPill(status: ComparisonEntry["status"]): string {
	return `<span class="pill status-${text(status)}">${text(STATUS_LABEL[status])}</span>`
}

function checkPill(kind: string, status: ComparisonEntry["semanticStatus"]): string {
	return `<span class="pill check-${text(status)}">${text(kind)} ${text(status)}</span>`
}

function cardImage(className: string, image: ImageRef, alt: string, extra = ""): string {
	return `<img class="shot ${className}" src="${text(image.href)}" alt="${text(alt)}" width="${numberText(image.width)}" height="${numberText(image.height)}" style="--iw:${numberText(image.width)};--ih:${numberText(image.height)}"${extra} />`
}

function cardViews(card: RenderCard, selfContained: boolean): string {
	const { comparison, before, after, pair, diff } = card
	const label = `${comparison.id} at ${comparison.viewport}`
	const pngLink = (kind: "before" | "after" | "pair" | "diff", image: ImageRef) =>
		`<a class="png-link" data-png="${kind}" href="${selfContained ? "#" : text(image.href)}" title="${text(image.rel)}">${kind}</a>`
	const commonStyle = `--w:${numberText(card.commonWidth)};--h:${numberText(card.commonHeight)}`
	const pairStyle = `--w:${numberText(pair.width)};--h:${numberText(pair.height)}`
	const diffStyle = `--w:${numberText(diff.width)};--h:${numberText(diff.height)}`
	return `<div class="viewer" data-mode="after">
	<div class="toolbar">
		<div class="modes" role="group" aria-label="View mode">
			<button type="button" class="mode-btn" data-mode="before" aria-pressed="false" title="Before capture (1)">1 Before</button>
			<button type="button" class="mode-btn" data-mode="after" aria-pressed="false" title="After capture (2)">2 After</button>
			<button type="button" class="mode-btn" data-mode="pair" aria-pressed="false" title="Labelled pair (3)">3 Pair</button>
			<button type="button" class="mode-btn" data-mode="diff" aria-pressed="false" title="Highlighted differences (4)">4 Diff</button>
			<button type="button" class="mode-btn" data-mode="split" aria-pressed="false" title="Draggable before/after split (5)">5 Split</button>
		</div>
		<div class="zoom" role="group" aria-label="Zoom">
			<button type="button" data-zoom="out" title="Zoom out">−</button>
			<span class="zoom-level mono" data-zoom-level>Fit</span>
			<button type="button" data-zoom="in" title="Zoom in">+</button>
			<button type="button" data-zoom="fit" title="Fit to width">Fit</button>
			<button type="button" data-zoom="actual" title="Actual pixels">1:1</button>
			<button type="button" class="enlarge" data-enlarge title="Enlarge (F)">Enlarge</button>
		</div>
	</div>
	<div class="scroller" data-scroller>
		<div class="view" data-view="compare">
			<div class="canvas-wrap" data-w="${numberText(card.commonWidth)}" data-h="${numberText(card.commonHeight)}" style="${commonStyle}">
				<div class="canvas" style="${commonStyle};--split:50">
					${cardImage("shot-before", before, `Before: ${label}`)}
					${cardImage("shot-after", after, `After: ${label}`)}
					<div class="split-handle" data-split tabindex="0" role="slider" aria-label="Before/after split position" aria-valuemin="0" aria-valuemax="100" aria-valuenow="50" title="Drag or use arrow keys to compare"></div>
				</div>
			</div>
		</div>
		<div class="view" data-view="pair">
			<div class="canvas-wrap" data-w="${numberText(pair.width)}" data-h="${numberText(pair.height)}" style="${pairStyle}">
				<div class="canvas" style="${pairStyle}">${cardImage("shot-pair", pair, `Before/after pair: ${label}`)}</div>
			</div>
		</div>
		<div class="view" data-view="diff">
			<div class="canvas-wrap" data-w="${numberText(diff.width)}" data-h="${numberText(diff.height)}" style="${diffStyle}">
				<div class="canvas" style="${diffStyle}">${cardImage("shot-diff", diff, `Difference map: ${label}`)}</div>
			</div>
		</div>
	</div>
	<p class="view-hint">Views: before · after · labelled pair · difference map · draggable split. Zoom with the buttons, enlarge with F, navigate with J/K or the arrow keys.</p>
	<div class="png-links">Original PNGs: ${pngLink("before", before)} · ${pngLink("after", after)} · ${pngLink("pair", pair)} · ${pngLink("diff", diff)}</div>
</div>`
}

function hashText(value: string): string {
	return value ? `<code class="hash">${text(value)}</code>` : "—"
}

function factList(card: RenderCard, manifest: RunManifest): string {
	const { comparison, scenario } = card
	const rows: [string, string][] = [
		["difference", `<strong>${percentText(comparison.differencePercent)}</strong>`],
		[
			"size",
			`${numberText(comparison.beforeSize.width)}×${numberText(comparison.beforeSize.height)} → ` +
				`${numberText(comparison.afterSize.width)}×${numberText(comparison.afterSize.height)} ` +
				`(${signed(comparison.widthDelta)}w, ${signed(comparison.heightDelta)}h)`,
		],
		["capture mode", text(comparison.mode)],
		["viewport", `${text(comparison.viewport)}${viewportSize(comparison.viewport)}`],
	]
	const metadata: [string, string][] = [
		["scenario", `<code>${text(comparison.id)}</code>`],
		["version", scenario ? numberText(scenario.version) : "unknown"],
		["scope", scenario ? text(scenario.scope) : "unknown"],
		["service", scenario ? text(scenario.service) : "unknown"],
		["before sha256", hashText(comparison.beforeSha256)],
		["after sha256", hashText(comparison.afterSha256)],
		["before PNG", `<code>${text(comparison.before)}</code>`],
		["after PNG", `<code>${text(comparison.after)}</code>`],
		["pair / diff", `<code>${text(comparison.pair)}</code> · <code>${text(comparison.diff)}</code>`],
		["environment", text(environmentLine(manifest.environment))],
		["builds", `${text(revisionLabel(manifest.base))} → ${text(revisionLabel(manifest.target))}`],
	]
	const row = ([key, value]: [string, string]) => `<dt>${text(key)}</dt><dd>${value}</dd>`
	const problems = comparison.problems.length
		? `<div class="alerts"><h4>Problems</h4><ul>${comparison.problems.map((problem) => `<li>${text(problem)}</li>`).join("")}</ul></div>`
		: ""
	const warnings = comparison.warnings.length
		? `<div class="alerts"><h4>Warnings</h4><ul>${comparison.warnings.map((warning) => `<li>${text(warning)}</li>`).join("")}</ul></div>`
		: ""
	const notes = comparison.notes.length
		? `<details class="notes"><summary>Behaviour notes (${numberText(comparison.notes.length)})</summary><ul>${comparison.notes
				.map((note) => `<li>${text(note)}</li>`)
				.join("")}</ul></details>`
		: ""
	return `<aside class="facts">
	<dl class="facts-primary">${rows.map(row).join("")}</dl>
	${problems}
	${warnings}
	${notes}
	<details class="metadata"><summary>Metadata</summary><dl>${metadata.map(row).join("")}</dl></details>
</aside>`
}

function cardAttributes(comparison: ComparisonEntry, scenario: RenderCard["scenario"]): string {
	const haystack = [
		comparison.id,
		comparison.viewport,
		comparison.mode,
		comparison.status,
		scenario?.description ?? "",
		scenario?.scope ?? "",
		scenario?.service ?? "",
		...comparison.problems,
		...comparison.warnings,
		...comparison.notes,
	]
		.join(" ")
		.toLowerCase()
	return `data-kind="change" data-status="${text(comparison.status)}" data-scope="${text(scenario?.scope ?? "")}" data-service="${text(scenario?.service ?? "")}" data-viewport="${text(comparison.viewport)}" data-search="${text(haystack)}"`
}

function renderCard(card: RenderCard, manifest: RunManifest, selfContained: boolean): string {
	const { comparison, scenario } = card
	const description = scenario?.description ?? "scenario metadata not found in this run's manifest"
	return `<article class="card" id="card-${text(comparison.id)}-${text(comparison.viewport)}" tabindex="-1" ${cardAttributes(comparison, scenario)}>
	<header class="card-head">
		<div class="card-title">
			<h2>${text(comparison.id)}</h2>
			<p class="sub">${text(description)}</p>
		</div>
		<div class="pills">${statusPill(comparison.status)} ${checkPill("semantic", comparison.semanticStatus)} ${checkPill(
			"geometry",
			comparison.geometryStatus,
		)} <span class="pill mono">${text(comparison.viewport)}</span> <span class="pill mono">${text(comparison.mode)}</span></div>
	</header>
	<div class="card-body">
		${cardViews(card, selfContained)}
		${factList(card, manifest)}
	</div>
</article>`
}

function renderFailureCard(failure: ReviewSummary["failures"][number], manifest: RunManifest): string {
	const scenario = manifest.scenarios.find((entry) => failure.id === entry.id || failure.id.startsWith(`${entry.id}.`))
	const haystack = [failure.id, failure.kind, failure.message, scenario?.description ?? ""].join(" ").toLowerCase()
	const logText = failure.log ?? ""
	const log = logText
		? `<details class="failure-log"><summary>Capture log</summary><pre>${text(logText)}</pre></details>`
		: `<p class="view-hint">No capture log was recorded. Re-run the failing scenario with logging for detail.</p>`
	return `<article class="card failure-card" id="failure-${text(failure.id)}" tabindex="-1" data-kind="failure" data-status="failed" data-scope="${text(
		scenario?.scope ?? "",
	)}" data-service="${text(scenario?.service ?? "")}" data-viewport="" data-search="${text(haystack)}">
	<header class="card-head">
		<div class="card-title">
			<h2>${text(failure.id)}</h2>
			<p class="sub">${text(scenario?.description ?? "capture or infrastructure failure")}</p>
		</div>
		<div class="pills"><span class="pill status-failed">Failed</span> <span class="pill mono">${text(failure.kind)}</span></div>
	</header>
	<div class="card-body failure-body">
		<pre class="failure-message">${text(failure.message)}</pre>
		${log}
	</div>
</article>`
}

function uniqueValues<T>(values: T[]): T[] {
	return [...new Set(values)]
}

function filterOptions(cards: RenderCard[]): string {
	const scopes = uniqueValues(cards.flatMap((card) => (card.scenario ? [card.scenario.scope as string] : []))).sort()
	const services = uniqueValues(
		cards.flatMap((card) => (card.scenario ? [card.scenario.service as string] : [])),
	).sort()
	const viewports = uniqueValues(cards.map((card) => card.comparison.viewport)).sort()
	const statuses = uniqueValues(cards.map((card) => card.comparison.status))
	const option = (value: string) => `<option value="${text(value)}">${text(value)}</option>`
	return `<select id="filter-scope" aria-label="Filter by scope"><option value="">All scopes</option>${scopes.map(option).join("")}</select>
	<select id="filter-service" aria-label="Filter by service"><option value="">All services</option>${services.map(option).join("")}</select>
	<select id="filter-viewport" aria-label="Filter by viewport"><option value="">All viewports</option>${viewports.map(option).join("")}</select>
	<select id="filter-status" aria-label="Filter by status"><option value="">All statuses</option>${statuses.map(option).join("")}</select>`
}

function auditBlock(title: string, provenance: BuildProvenance): string {
	const rows: [string, string][] = [
		["ref", text(provenance.ref)],
		["commit", provenance.sha ? `<code class="hash">${text(provenance.sha)}</code>` : "—"],
		["dirty", provenance.dirty ? "yes" : "no"],
		["source fingerprint", `<code class="hash">${text(provenance.sourceFingerprint || "—")}</code>`],
		["build", `${formatMs(provenance.buildMs)}${provenance.cacheHit ? " (cache hit)" : ""}`],
	]
	const flags = Object.entries(provenance.buildFlags)
	if (flags.length)
		rows.push(["build flags", flags.map(([key, value]) => `<code>${text(key)}=${text(value)}</code>`).join(" · ")])
	const warnings = provenance.warnings.length
		? `<h4>Warnings</h4><ul>${provenance.warnings.map((warning) => `<li>${text(warning)}</li>`).join("")}</ul>`
		: ""
	return `<section><h3>${text(title)}</h3><dl>${rows.map(([key, value]) => `<dt>${text(key)}</dt><dd>${value}</dd>`).join("")}</dl>${warnings}</section>`
}

function renderAudit(summary: ReviewSummary, manifest: RunManifest): string {
	const warnings = summary.warnings.length
		? `<section class="audit-warnings"><h3>Run warnings</h3><ul>${summary.warnings.map((warning) => `<li>${text(warning)}</li>`).join("")}</ul></section>`
		: ""
	const selection = manifest.selection
	return `<details class="audit">
	<summary>Builds, environment, selection and timings</summary>
	<div class="audit-grid">
		${auditBlock("Base build", manifest.base)}
		${auditBlock("Target build", manifest.target)}
		<section><h3>Environment</h3><dl>
			<dt>platform</dt><dd>${text(environmentLine(manifest.environment))}</dd>
			<dt>device scale</dt><dd>${numberText(manifest.environment.deviceScaleFactor)}</dd>
			<dt>locale / timezone</dt><dd>${text(manifest.environment.locale)} · ${text(manifest.environment.timezone)}</dd>
			<dt>badge font hash</dt><dd><code class="hash">${text(manifest.environment.badgeFont)}</code></dd>
		</dl></section>
		<section><h3>Selection</h3><dl>
			<dt>scopes</dt><dd>${text(selection.scopes.join(", ") || "all")}</dd>
			<dt>services</dt><dd>${text(selection.services.join(", ") || "all")}</dd>
			<dt>viewports</dt><dd>${text(selection.viewports.join(", ") || "all")}</dd>
			<dt>scenario ids</dt><dd>${selection.scenarioIds.length ? text(selection.scenarioIds.slice(0, 20).join(", ")) : "all"}</dd>
			<dt>scenarios in registry</dt><dd>${numberText(manifest.scenarios.length)}</dd>
		</dl></section>
		<section><h3>Timings</h3><dl>
			<dt>total</dt><dd>${formatMs(summary.timings.totalMs)}</dd>
			<dt>resolve</dt><dd>${formatMs(summary.timings.resolveMs)}</dd>
			<dt>builds</dt><dd>${formatMs(summary.timings.buildsMs)}</dd>
			<dt>captures</dt><dd>${formatMs(summary.timings.capturesMs)}</dd>
			<dt>comparisons</dt><dd>${formatMs(summary.timings.comparisonsMs)}</dd>
			<dt>report</dt><dd>${formatMs(summary.timings.reportMs)}</dd>
		</dl></section>
	</div>
	${warnings}
	</details>`
}

function renderHeader(summary: ReviewSummary, manifest: RunManifest): string {
	return `<header class="top">
	<div class="brand"><span class="logo" aria-hidden="true"></span><strong>streamBuddy</strong><span class="muted">visual review</span></div>
	<span class="pill run-status status-${text(summary.status)}">${text(RUN_STATUS_LABEL[summary.status])}</span>
	<span class="mono muted run-id">${text(summary.runId)}</span>
	<span class="muted">${text(manifest.createdAt)}</span>
	<span class="muted">${formatMs(summary.timings.totalMs)}</span>
</header>
<section class="run-bar">
	<span class="muted">Base</span> <code>${text(revisionLabel(manifest.base))}</code>
	<span class="arrow" aria-hidden="true">→</span>
	<span class="muted">Target</span> <code>${text(revisionLabel(manifest.target))}</code>
	<span class="sep" aria-hidden="true">·</span>
	<span>${numberText(summary.totals.selected)} selected</span>
	<span>${numberText(summary.totals.captured)} captured</span>
	<span class="changed">${numberText(summary.totals.changed)} changed</span>
	<span>${numberText(summary.totals.unchanged)} unchanged</span>
	<span class="failed">${numberText(summary.totals.failed)} failed</span>
	<span>${numberText(summary.totals.warnings)} warnings</span>
</section>`
}

function renderControls(optionsMarkup: string): string {
	return `<section class="controls" aria-label="Report filters">
	<input id="filter-text" type="search" placeholder="Search id, description, viewport, warnings…" autocomplete="off" aria-label="Search captures" />
	<span class="selects">${optionsMarkup}</span>
	<label><input type="checkbox" id="only-changed" /> Changed only</label>
	<label><input type="checkbox" id="only-failures" /> Failures only</label>
	<label><input type="checkbox" id="hide-unchanged" /> Hide unchanged</label>
	<span id="count" class="mono muted"></span>
	<span class="nav"><button type="button" id="prev" title="Previous capture (K / ←)">‹ Prev</button><button type="button" id="next" title="Next capture (J / →)">Next ›</button></span>
</section>`
}

// ---------------------------------------------------------------------------------------------------------------------
// The page script (progressive enhancement; no modules, no dependencies, no network)
// ---------------------------------------------------------------------------------------------------------------------

const REPORT_SCRIPT = `(() => {
	"use strict"
	const MODES = ["before", "after", "pair", "diff", "split"]
	const all = (selector, root) => Array.from((root || document).querySelectorAll(selector))
	const one = (selector, root) => (root || document).querySelector(selector)
	const cards = all(".card")
	const state = new Map()
	let modalOpen = false
	let lastFocus = null

	function isTyping(target) {
		if (!(target instanceof HTMLElement)) return false
		if (target.isContentEditable || target.matches("textarea, select")) return true
		if (!target.matches("input")) return false
		// checkboxes and radios are not typing: shortcuts keep working after toggling a filter
		return !["checkbox", "radio", "button", "submit", "range", "color", "file"].includes(target.type)
	}

	function fitScale(wrap) {
		const scroller = wrap.closest("[data-scroller]")
		const width = Number(wrap.dataset.w)
		if (!scroller || !width) return 1
		return Math.min(1, Math.max(0.05, (scroller.clientWidth - 4) / width))
	}

	function activeViewName(mode) {
		if (mode === "pair" || mode === "diff") return mode
		return "compare"
	}

	function viewerOf(card) {
		return one(".viewer", card)
	}

	function modeOf(card) {
		const viewer = viewerOf(card)
		return viewer ? viewer.dataset.mode || "after" : ""
	}

	function currentWrap(card) {
		return one('.view[data-view="' + activeViewName(modeOf(card)) + '"] .canvas-wrap', card)
	}

	function applyZoom(card) {
		const current = state.get(card)
		if (!current) return
		for (const wrap of all(".canvas-wrap", card)) {
			const zoom = current.zoom === "fit" ? fitScale(wrap) : current.zoom
			wrap.style.setProperty("--z", String(zoom))
		}
		const wrap = currentWrap(card)
		const label = one("[data-zoom-level]", card)
		if (label && wrap) {
			const zoom = current.zoom === "fit" ? fitScale(wrap) : current.zoom
			label.textContent = current.zoom === "fit" ? "Fit · " + Math.round(zoom * 100) + "%" : Math.round(zoom * 100) + "%"
		}
		for (const button of all("[data-zoom]", card)) {
			const kind = button.dataset.zoom
			const pressed = (kind === "fit" && current.zoom === "fit") || (kind === "actual" && current.zoom === 1)
			button.setAttribute("aria-pressed", String(pressed))
		}
	}

	function setZoom(card, change) {
		const current = state.get(card)
		const wrap = currentWrap(card)
		if (!current || !wrap) return
		const base = current.zoom === "fit" ? fitScale(wrap) : current.zoom
		if (change === "fit") current.zoom = "fit"
		else if (change === "actual") current.zoom = 1
		else if (change === "in") current.zoom = Math.min(4, base * 1.25)
		else if (change === "out") current.zoom = Math.max(0.05, base / 1.25)
		applyZoom(card)
	}

	function setMode(card, mode) {
		const viewer = viewerOf(card)
		if (!viewer || !MODES.includes(mode)) return
		viewer.dataset.mode = mode
		for (const button of all(".mode-btn", card)) button.setAttribute("aria-pressed", String(button.dataset.mode === mode))
		applyZoom(card)
	}

	function setSplit(card, percent) {
		const current = state.get(card)
		const rounded = Math.max(0, Math.min(100, Math.round(percent)))
		if (current) current.split = rounded
		const canvas = one('.view[data-view="compare"] .canvas', card)
		if (canvas) canvas.style.setProperty("--split", String(rounded))
		const handle = one("[data-split]", card)
		if (handle) handle.setAttribute("aria-valuenow", String(rounded))
	}

	function splitFromPointer(card, clientX) {
		const canvas = one('.view[data-view="compare"] .canvas', card)
		if (!canvas) return
		const rect = canvas.getBoundingClientRect()
		if (!rect.width) return
		setSplit(card, ((clientX - rect.left) / rect.width) * 100)
	}

	function openModal(card) {
		const mode = card ? modeOf(card) : ""
		if (!card || !mode) return
		const view = one('.view[data-view="' + activeViewName(mode) + '"]', card)
		const modal = one("#modal")
		const body = one("#modal-body")
		const label = one("#modal-label")
		if (!view || !modal || !body) return
		body.replaceChildren()
		const clone = view.cloneNode(true)
		const viewer = document.createElement("div")
		viewer.className = "viewer modal-viewer"
		viewer.dataset.mode = mode
		viewer.append(clone)
		body.append(viewer)
		if (label) label.textContent = card.dataset.kind === "failure" ? "" : card.dataset.scope + " · " + card.dataset.viewport + " · " + mode + " view"
		const wrap = one(".canvas-wrap", viewer)
		if (wrap) {
			const natural = Number(wrap.dataset.w) || 1
			wrap.style.setProperty("--z", String(Math.min(1, Math.max(0.05, (window.innerWidth - 72) / natural))))
		}
		lastFocus = document.activeElement
		modal.hidden = false
		modalOpen = true
		document.body.classList.add("modal-open")
		const close = one("#modal-close")
		if (close instanceof HTMLElement) close.focus()
	}

	function closeModal() {
		const modal = one("#modal")
		if (!modal || !modalOpen) return
		modal.hidden = true
		modalOpen = false
		document.body.classList.remove("modal-open")
		const body = one("#modal-body")
		if (body) body.replaceChildren()
		if (lastFocus instanceof HTMLElement && lastFocus.isConnected) lastFocus.focus()
	}

	function visibleCards() {
		return cards.filter((card) => !card.hidden)
	}

	function activate(card) {
		for (const other of cards) other.classList.toggle("is-current", other === card)
		if (!card) return
		card.scrollIntoView({ block: "nearest", behavior: "smooth" })
		if (typeof card.focus === "function") card.focus({ preventScroll: true })
	}

	function navigate(step) {
		const list = visibleCards()
		if (!list.length) return
		const index = list.findIndex((card) => card.classList.contains("is-current"))
		const next = index === -1 ? (step > 0 ? 0 : list.length - 1) : (index + step + list.length) % list.length
		activate(list[next])
	}

	function allUnchanged() {
		const changes = cards.filter((card) => card.dataset.kind !== "failure")
		return changes.length > 0 && changes.every((card) => card.dataset.status === "unchanged") && !cards.some((card) => card.dataset.kind === "failure")
	}

	function applyFilters() {
		const textFilter = (one("#filter-text").value || "").trim().toLowerCase()
		const scope = one("#filter-scope").value || ""
		const service = one("#filter-service").value || ""
		const viewport = one("#filter-viewport").value || ""
		const status = one("#filter-status").value || ""
		const changedOnly = one("#only-changed").checked
		const failuresOnly = one("#only-failures").checked
		const hideUnchanged = one("#hide-unchanged").checked
		let visible = 0
		for (const card of cards) {
			const kind = card.dataset.kind
			let matches = true
			if (textFilter && !(card.dataset.search || "").includes(textFilter)) matches = false
			if (scope && card.dataset.scope !== scope) matches = false
			if (service && card.dataset.service !== service) matches = false
			if (viewport && card.dataset.viewport !== viewport) matches = false
			if (status && card.dataset.status !== status) matches = false
			if (kind === "failure") {
				if (changedOnly) matches = false
			} else {
				if (changedOnly && !["changed", "warning", "failed"].includes(card.dataset.status)) matches = false
				if (failuresOnly && card.dataset.status !== "failed") matches = false
				if (hideUnchanged && card.dataset.status === "unchanged") matches = false
			}
			card.hidden = !matches
			if (matches) visible += 1
		}
		const count = one("#count")
		if (count) count.textContent = visible + " of " + cards.length + " cards"
		const unchangedNotice = one("#all-unchanged")
		if (unchangedNotice) unchangedNotice.hidden = !allUnchanged()
		const empty = one("#empty")
		if (empty) {
			empty.hidden = visible > 0 || cards.length === 0
			if (empty.hidden !== true) empty.textContent = allUnchanged() ? "Every captured scenario is pixel-identical. Nothing to review." : "No cards match the current filters."
		}
		for (const card of cards) if (state.has(card)) applyZoom(card)
		ensureCurrent()
	}

	function ensureCurrent() {
		const current = cards.find((card) => card.classList.contains("is-current"))
		if (current && !current.hidden) return
		for (const card of cards) card.classList.remove("is-current")
		const first = cards.find((card) => !card.hidden)
		if (first) first.classList.add("is-current")
	}

	for (const card of cards) {
		if (!viewerOf(card)) continue
		state.set(card, { zoom: "fit", split: 50 })
		setSplit(card, 50)
		setMode(card, modeOf(card))
		for (const link of all(".png-link", card)) {
			const image = one(".shot-" + link.dataset.png, card)
			if (image && image.src) link.href = image.src
		}
	}

	document.addEventListener("click", (event) => {
		const target = event.target instanceof HTMLElement ? event.target : null
		if (!target) return
		const card = target.closest(".card")
		if (!card) return
		const modeButton = target.closest(".mode-btn")
		if (modeButton) {
			setMode(card, modeButton.dataset.mode)
			return
		}
		const zoomButton = target.closest("[data-zoom]")
		if (zoomButton) {
			setZoom(card, zoomButton.dataset.zoom)
			return
		}
		if (target.closest("[data-enlarge]")) openModal(card)
	})

	document.addEventListener("pointerdown", (event) => {
		const handle = event.target instanceof HTMLElement ? event.target.closest("[data-split]") : null
		const card = handle ? handle.closest(".card") : null
		if (!handle || !card) return
		event.preventDefault()
		if (typeof handle.setPointerCapture === "function") handle.setPointerCapture(event.pointerId)
		const move = (moveEvent) => splitFromPointer(card, moveEvent.clientX)
		const stop = (stopEvent) => {
			handle.removeEventListener("pointermove", move)
			handle.removeEventListener("pointerup", stop)
			handle.removeEventListener("pointercancel", stop)
			if (typeof handle.releasePointerCapture === "function" && handle.hasPointerCapture && handle.hasPointerCapture(stopEvent.pointerId))
				handle.releasePointerCapture(stopEvent.pointerId)
		}
		handle.addEventListener("pointermove", move)
		handle.addEventListener("pointerup", stop)
		handle.addEventListener("pointercancel", stop)
	})

	const closeButton = one("#modal-close")
	if (closeButton) closeButton.addEventListener("click", closeModal)
	const modal = one("#modal")
	if (modal) modal.addEventListener("pointerdown", (event) => {
		if (event.target === modal) closeModal()
	})

	document.getElementById("prev").addEventListener("click", () => navigate(-1))
	one("#next").addEventListener("click", () => navigate(1))
	const search = one("#filter-text")
	if (search) search.addEventListener("input", applyFilters)
	for (const toggle of all("#only-changed, #only-failures, #hide-unchanged"))
		toggle.addEventListener("change", applyFilters)
	for (const select of all("select")) select.addEventListener("change", applyFilters)

	document.addEventListener("keydown", (event) => {
		if (modalOpen) {
			if (event.key === "Escape") {
				event.preventDefault()
				closeModal()
			}
			return
		}
		if (event.key === "Escape") return
		const splitHandle = event.target instanceof HTMLElement ? event.target.closest("[data-split]") : null
		if (splitHandle) {
			const card = splitHandle.closest(".card")
			const current = card ? state.get(card) : undefined
			if (card && current) {
				const delta = event.key === "ArrowLeft" ? -2 : event.key === "ArrowRight" ? 2 : 0
				if (delta) {
					event.preventDefault()
					setSplit(card, current.split + delta)
					return
				}
				if (event.key === "Home" || event.key === "End") {
					event.preventDefault()
					setSplit(card, event.key === "Home" ? 0 : 100)
					return
				}
			}
		}
		if (isTyping(event.target)) return
		const current = cards.find((card) => card.classList.contains("is-current"))
		if (event.key === "j" || event.key === "J" || event.key === "ArrowDown") {
			event.preventDefault()
			navigate(1)
			return
		}
		if (event.key === "k" || event.key === "K" || event.key === "ArrowUp") {
			event.preventDefault()
			navigate(-1)
			return
		}
		if (event.key === "ArrowRight" || event.key === "ArrowLeft") {
			event.preventDefault()
			navigate(event.key === "ArrowRight" ? 1 : -1)
			return
		}
		const number = "12345".indexOf(event.key)
		if (number !== -1 && current) {
			event.preventDefault()
			setMode(current, MODES[number])
			return
		}
		if ((event.key === "f" || event.key === "F") && current) {
			event.preventDefault()
			openModal(current)
		}
	})

	window.addEventListener("resize", () => {
		for (const card of cards) applyZoom(card)
	})

	applyFilters()
})()`

// ---------------------------------------------------------------------------------------------------------------------
// Style
// ---------------------------------------------------------------------------------------------------------------------

const REPORT_STYLE = `:root {
	--bg: #151312;
	--panel: #1b1918;
	--field: #262220;
	--well: #2a2421;
	--line: rgba(251, 244, 236, 0.09);
	--line-strong: rgba(251, 244, 236, 0.18);
	--text: #fbf4ec;
	--soft: #cfc6bc;
	--muted: #a39b93;
	--accent: #e38056;
	--accent-wash: rgba(227, 128, 86, 0.12);
	--up: #7ad9a0;
	--danger: #ff8a8a;
	--warning: #ffd23f;
	--info: #8ec5ff;
	--mono: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
	--ui: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
}
* { box-sizing: border-box; }
html { scroll-padding-top: 120px; }
body { margin: 0; background: var(--bg); color: var(--text); font: 14px/1.5 var(--ui); -webkit-font-smoothing: antialiased; }
a { color: var(--accent); text-underline-offset: 2px; }
code, .mono, pre { font-family: var(--mono); }
h1, h2, h3, h4, p { margin: 0; }
.muted { color: var(--muted); }
.top { display: flex; align-items: center; gap: 14px; flex-wrap: wrap; padding: 12px 24px; border-bottom: 1px solid var(--line); background: var(--bg); }
.brand { display: flex; align-items: baseline; gap: 8px; margin-right: auto; font-size: 15px; letter-spacing: -0.02em; }
.brand strong { font-weight: 800; }
.logo { width: 12px; height: 12px; border-radius: 4px; background: var(--accent); display: inline-block; transform: translateY(1px); }
.run-id { font-size: 12px; }
.run-bar { display: flex; align-items: center; gap: 10px 16px; flex-wrap: wrap; padding: 9px 24px; border-bottom: 1px solid var(--line); font-size: 12px; color: var(--soft); }
.run-bar code { font-size: 12px; color: var(--text); }
.run-bar .changed { color: var(--warning); }
.run-bar .failed { color: var(--danger); }
.run-bar .sep { color: var(--line-strong); }
.controls { position: sticky; top: 0; z-index: 20; display: flex; align-items: center; gap: 10px; flex-wrap: wrap; padding: 10px 24px; background: rgba(21, 19, 18, 0.96); border-bottom: 1px solid var(--line); backdrop-filter: blur(8px); }
.controls input[type="search"] { min-width: 240px; flex: 1 1 240px; max-width: 420px; }
.controls input, .controls select, .controls button { font: 12px/1.3 var(--ui); color: var(--text); background: var(--field); border: 1px solid var(--line-strong); border-radius: 7px; padding: 7px 9px; }
.controls select { max-width: 150px; }
.controls label { display: inline-flex; align-items: center; gap: 6px; font-size: 12px; color: var(--soft); cursor: pointer; }
.controls button { cursor: pointer; }
.controls button:hover, .controls select:hover { border-color: var(--accent); }
.controls .nav { display: inline-flex; gap: 6px; margin-left: auto; }
#count { font-size: 12px; }
.pill { display: inline-block; padding: 2px 8px; border-radius: 999px; font-size: 11px; line-height: 1.6; border: 1px solid var(--line-strong); color: var(--soft); white-space: nowrap; }
.status-pass, .status-changed { border-color: rgba(255, 210, 63, 0.4); color: var(--warning); background: rgba(255, 210, 63, 0.08); }
.status-failed { border-color: rgba(255, 138, 138, 0.45); color: var(--danger); background: rgba(255, 138, 138, 0.1); }
.status-unchanged { color: var(--muted); }
.status-warning { color: var(--warning); }
.check-pass { color: var(--up); border-color: rgba(122, 217, 160, 0.35); }
.check-fail { color: var(--danger); border-color: rgba(255, 138, 138, 0.45); }
.check-skipped { color: var(--muted); }
.run-status { font-size: 12px; font-weight: 600; }
.notice { margin: 18px 24px 0; padding: 16px 18px; border: 1px solid var(--accent); background: var(--accent-wash); border-radius: 12px; }
.notice strong { color: var(--accent); }
.empty { margin: 18px 24px; padding: 28px 18px; border: 1px dashed var(--line-strong); border-radius: 12px; color: var(--muted); text-align: center; }
.audit { margin: 18px 24px 0; border: 1px solid var(--line); border-radius: 12px; background: var(--panel); }
.audit > summary { cursor: pointer; padding: 12px 16px; color: var(--soft); font-size: 13px; }
.audit > summary:hover { color: var(--text); }
.audit-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(260px, 1fr)); gap: 18px; padding: 4px 16px 18px; }
.audit h3 { font-size: 12px; text-transform: uppercase; letter-spacing: 0.08em; color: var(--muted); margin: 10px 0 6px; }
.audit dl { display: grid; grid-template-columns: max-content 1fr; gap: 3px 12px; font-size: 12px; margin: 0; }
.audit dt { color: var(--muted); }
.audit dd { margin: 0; word-break: break-word; }
.audit ul { margin: 6px 0 0; padding-left: 18px; font-size: 12px; color: var(--soft); }
.audit-warnings { padding: 0 16px 16px; }
#cards { padding: 20px 24px 40px; display: flex; flex-direction: column; gap: 22px; }
.card { background: var(--panel); border: 1px solid var(--line); border-radius: 14px; overflow: hidden; scroll-margin-top: 120px; }
.card:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
.card.is-current { border-color: var(--accent); box-shadow: 0 0 0 1px var(--accent); }
.card-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 16px; flex-wrap: wrap; padding: 12px 18px; border-bottom: 1px solid var(--line); }
.card-title h2 { font: 600 15px/1.35 var(--mono); letter-spacing: -0.01em; word-break: break-all; }
.card-title .sub { color: var(--muted); font-size: 12.5px; margin-top: 2px; }
.pills { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.card-body { display: grid; grid-template-columns: minmax(0, 1fr) 280px; gap: 18px; padding: 14px 18px 18px; }
.viewer { min-width: 0; }
.toolbar { display: flex; justify-content: space-between; align-items: center; gap: 8px; flex-wrap: wrap; margin-bottom: 8px; }
.modes, .zoom { display: inline-flex; align-items: center; gap: 4px; flex-wrap: wrap; }
.toolbar button { font: 12px/1.2 var(--ui); color: var(--soft); background: var(--field); border: 1px solid var(--line); border-radius: 7px; padding: 5px 8px; cursor: pointer; }
.toolbar button:hover { border-color: var(--accent); color: var(--text); }
.toolbar button[aria-pressed="true"] { background: var(--accent-wash); border-color: var(--accent); color: var(--text); }
.zoom-level { font-size: 11px; color: var(--muted); min-width: 62px; text-align: center; }
.toolbar .enlarge { border-color: var(--line-strong); }
.scroller { overflow: auto; max-height: min(72vh, 880px); padding: 8px; border: 1px solid var(--line); border-radius: 10px; background: var(--well); }
.view { display: none; }
.viewer[data-mode="before"] .view[data-view="compare"],
.viewer[data-mode="after"] .view[data-view="compare"],
.viewer[data-mode="split"] .view[data-view="compare"],
.viewer[data-mode="pair"] .view[data-view="pair"],
.viewer[data-mode="diff"] .view[data-view="diff"] { display: block; }
.canvas-wrap { width: calc(var(--w) * 1px * var(--z, 1)); height: calc(var(--h) * 1px * var(--z, 1)); }
.canvas { position: relative; width: calc(var(--w) * 1px); height: calc(var(--h) * 1px); transform: scale(var(--z, 1)); transform-origin: top left; }
.shot { position: absolute; top: 0; left: 0; display: block; width: calc(var(--iw) * 1px); height: calc(var(--ih) * 1px); }
.viewer[data-mode="before"] .shot-after,
.viewer[data-mode="after"] .shot-before { visibility: hidden; }
.viewer[data-mode="split"] .shot-after { clip-path: inset(0 0 0 calc(var(--split, 50) * 1%)); }
.split-handle { display: none; position: absolute; top: 0; bottom: 0; left: calc(var(--split, 50) * 1%); width: 2px; margin-left: -1px; background: var(--accent); cursor: col-resize; touch-action: none; }
.split-handle::after { content: ""; position: absolute; top: 50%; left: 50%; width: 14px; height: 14px; margin: -7px 0 0 -7px; border-radius: 50%; background: var(--accent); box-shadow: 0 0 0 3px rgba(227, 128, 86, 0.3); }
.split-handle:focus-visible { outline: 2px solid var(--text); outline-offset: 3px; }
.viewer[data-mode="split"] .split-handle { display: block; }
.view-hint { margin-top: 8px; color: var(--muted); font-size: 11.5px; }
.png-links { margin-top: 4px; font-size: 11.5px; color: var(--muted); }
.png-links a { color: var(--soft); }
.facts { min-width: 0; font-size: 12.5px; color: var(--soft); }
.facts dl { display: grid; grid-template-columns: 92px 1fr; gap: 4px 10px; margin: 0; }
.facts dt { color: var(--muted); }
.facts dd { margin: 0; word-break: break-word; }
.facts-primary { margin-bottom: 10px; }
.facts .metadata { margin-top: 10px; border-top: 1px solid var(--line); padding-top: 8px; }
.facts .metadata summary, .facts .notes summary { cursor: pointer; color: var(--muted); font-size: 12px; }
.facts .metadata > dl { margin-top: 8px; font-size: 11.5px; }
.hash { word-break: break-all; font-size: 11px; color: var(--soft); }
.alerts { margin-top: 10px; }
.alerts h4 { font-size: 11px; text-transform: uppercase; letter-spacing: 0.07em; color: var(--danger); margin: 0 0 4px; }
.alerts ul, .notes ul { margin: 0; padding-left: 18px; }
.notes { margin-top: 10px; }
.failure-card .card-body { display: block; }
.failure-message { white-space: pre-wrap; word-break: break-word; background: var(--well); border: 1px solid var(--line); border-radius: 8px; padding: 12px; font-size: 12.5px; color: var(--danger); }
.failure-log { margin-top: 10px; }
.failure-log summary { cursor: pointer; color: var(--muted); font-size: 12px; }
.failure-log pre { white-space: pre-wrap; word-break: break-word; max-height: 320px; overflow: auto; font-size: 11.5px; background: var(--well); border: 1px solid var(--line); border-radius: 8px; padding: 12px; }
.modal { position: fixed; inset: 0; z-index: 50; display: flex; flex-direction: column; background: rgba(10, 9, 8, 0.95); }
.modal[hidden] { display: none; }
body.modal-open { overflow: hidden; }
.modal-head { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 12px 24px; border-bottom: 1px solid var(--line); }
.modal-head .mono { color: var(--soft); font-size: 12.5px; }
.modal-head button { font: 12px/1.2 var(--ui); color: var(--text); background: var(--field); border: 1px solid var(--line-strong); border-radius: 7px; padding: 7px 12px; cursor: pointer; }
.modal-body { flex: 1; overflow: auto; padding: 18px 24px 48px; }
.modal-viewer { display: block; }
.modal-viewer .view { display: block; }
.modal-viewer .split-handle { pointer-events: none; }
.footer { padding: 18px 24px 40px; color: var(--muted); font-size: 11.5px; border-top: 1px solid var(--line); }
@media (max-width: 900px) {
	.card-body { grid-template-columns: minmax(0, 1fr); }
	.controls input[type="search"] { max-width: none; }
	.top, .run-bar, .controls, #cards, .audit { padding-left: 14px; padding-right: 14px; }
}`

// ---------------------------------------------------------------------------------------------------------------------
// Document
// ---------------------------------------------------------------------------------------------------------------------

/** The complete offline report document. Pure: no filesystem access, so it is cheap to unit-test the escaping. */
export function renderReportDocument(options: {
	summary: ReviewSummary
	manifest: RunManifest
	cards: RenderCard[]
	selfContained: boolean
}): string {
	const { summary, manifest } = options
	const scenarioById = new Map(manifest.scenarios.map((scenario) => [scenario.id, scenario]))
	const cards = options.cards.map((card) => ({
		...card,
		scenario: scenarioById.get(card.comparison.id),
	}))
	const failureCards = summary.failures.map((failure) => renderFailureCard(failure, manifest)).join("\n")
	// review order: failures first, then changed captures, then the unchanged ones; within a group by id/viewport
	const priority: Record<ComparisonEntry["status"], number> = { failed: 0, warning: 1, changed: 2, unchanged: 3 }
	const displayCards = [...cards].sort((left, right) => {
		const byStatus = priority[left.comparison.status] - priority[right.comparison.status]
		if (byStatus !== 0) return byStatus
		const byId = left.comparison.id.localeCompare(right.comparison.id)
		if (byId !== 0) return byId
		return (
			Object.keys(VIEWPORTS).indexOf(left.comparison.viewport) -
			Object.keys(VIEWPORTS).indexOf(right.comparison.viewport)
		)
	})
	const title = `streamBuddy visual review — ${summary.runId}`
	return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${text(title)}</title>
<style>${REPORT_STYLE}</style>
</head>
<body>
${renderHeader(summary, manifest)}
${renderControls(filterOptions(cards))}
${renderAudit(summary, manifest)}
${summary.changes.length === 0 && !summary.failures.length ? `<div class="notice"><strong>Nothing to review.</strong> No captures were selected for this run.</div>` : ""}
<div id="all-unchanged" class="notice" hidden><strong>No visual changes.</strong> Every captured scenario is pixel-identical; the cards below are unchanged. Review failures and warnings first if any.</div>
<main id="cards">
${displayCards.map((card) => renderCard(card, manifest, options.selfContained)).join("\n")}
${failureCards}
</main>
<div id="empty" class="empty" hidden>No cards match the current filters.</div>
<footer class="footer">Generated by the streamBuddy design-review pipeline · offline report · run <span class="mono">${text(
		summary.runId,
	)}</span> · no network, no external assets.</footer>
<div id="modal" class="modal" role="dialog" aria-modal="true" aria-label="Enlarged screenshot" hidden>
	<div class="modal-head"><span id="modal-label" class="mono"></span><button type="button" id="modal-close">Close (Esc)</button></div>
	<div id="modal-body" class="modal-body"></div>
</div>
<script>${REPORT_SCRIPT}</script>
</body>
</html>
`
}

// ---------------------------------------------------------------------------------------------------------------------
// Public entry points
// ---------------------------------------------------------------------------------------------------------------------

/** Writes the offline report for a run, embedding or bundling its PNG assets. Returns where it went and how big it is. */
export async function writeReport(options: WriteReportOptions): Promise<ReportResult> {
	const runRoot = path.resolve(options.runRoot)
	const mode: EmbeddedMode = options.mode ?? "auto"
	const { summary, manifest } = options
	if (!summary || summary.schemaVersion !== 1)
		throw new ReviewError(EXIT_CORRUPT, "cannot write a report from a summary that is not schemaVersion 1")
	if (!manifest || manifest.schemaVersion !== 1)
		throw new ReviewError(EXIT_CORRUPT, "cannot write a report from a manifest that is not schemaVersion 1")

	const ordered = [...summary.changes]
	const { cards, selfContained, assetsDir } = await readCards(runRoot, ordered, mode)
	const html = renderReportDocument({ summary, manifest, cards, selfContained })
	const reportRel = summary.report || "report.html"
	const reportPath = resolveInside(runRoot, reportRel, "report path")
	await atomicWrite(reportPath, html)
	return { reportPath, bytes: Buffer.byteLength(html), selfContained, ...(assetsDir ? { assetsDir } : {}) }
}

async function readRunJson(runRoot: string, file: string, name: string): Promise<unknown> {
	const target = path.join(runRoot, file)
	let content: string
	try {
		content = await readFile(target, "utf8")
	} catch (error) {
		const code = (error as NodeJS.ErrnoException).code
		if (code === "ENOENT") throw new ReviewError(EXIT_INVALID, `no ${name} in the run directory: ${target}`)
		throw new ReviewError(EXIT_CORRUPT, `cannot read ${name}: ${target}`)
	}
	let value: unknown
	try {
		value = JSON.parse(content)
	} catch {
		throw new ReviewError(EXIT_CORRUPT, `${name} is not valid JSON: ${target}`)
	}
	if (!value || typeof value !== "object" || (value as { schemaVersion?: unknown }).schemaVersion !== 1)
		throw new ReviewError(EXIT_CORRUPT, `${name} is not schemaVersion 1: ${target}`)
	return value
}

/**
 * Rebuilds report.html for an existing run without a browser: reads summary.json and manifest.json from the run
 * directory and writes the same self-contained/portable report writeReport would. Missing inputs are invalid (exit 2),
 * corrupt ones are corrupt (exit 5).
 */
export async function regenerateReportFromRun(runRoot: string): Promise<ReportResult> {
	const root = path.resolve(runRoot)
	const summaryValue = await readRunJson(root, "summary.json", "summary.json")
	const manifestValue = await readRunJson(root, "manifest.json", "manifest.json")
	const summary = summaryValue as ReviewSummary
	const manifest = manifestValue as RunManifest
	if (!Array.isArray(summary.changes) || !Array.isArray(summary.failures) || !Array.isArray(summary.warnings))
		throw new ReviewError(
			EXIT_CORRUPT,
			`${path.join(root, "summary.json")} is missing its changes/failures/warnings arrays`,
		)
	if (!Array.isArray(manifest.scenarios) || !manifest.base || !manifest.target || !manifest.environment)
		throw new ReviewError(
			EXIT_CORRUPT,
			`${path.join(root, "manifest.json")} is missing build, environment or scenario metadata`,
		)
	if (summary.runId !== manifest.runId)
		throw new ReviewError(
			EXIT_CORRUPT,
			`summary.json and manifest.json name different runs: ${summary.runId} vs ${manifest.runId}`,
		)
	try {
		return await writeReport({ runRoot: root, summary, manifest })
	} catch (error) {
		if (error instanceof ReviewError) throw error
		throw new ReviewError(
			EXIT_CORRUPT,
			`the run's summary/manifest cannot be rendered: ${error instanceof Error ? error.message : String(error)}`,
		)
	}
}
