// Run summaries: the compact JSON and markdown a visual-design-review run leaves behind. The HTML report is the
// human deliverable (see report.ts); these files are for the terminal, CI logs, and `visual:compare --json`.
//
// Everything here is deliberately small: no base64, no DOM dumps, no capture logs. A 60-capture run produces a few
// kilobytes of markdown, not megabytes.
import path from "node:path"
import { atomicWrite, writeJsonAtomic } from "./paths"
import {
	type ComparisonEntry,
	type ReviewSummary,
	type ReviewTimings,
	type RunManifest,
	VIEWPORT_NAMES,
	captureKey,
} from "./model"

/** Run summaries are an interface between the pipeline and whatever reads a run later; bump with breaking changes. */
export const SUMMARY_SCHEMA_VERSION = 1

/** `report.html` relative to the run root, the one path the report and summaries share. */
export const REPORT_FILE = "report.html"

const MAX_FAILURE_MESSAGE = 2_000
const MAX_FAILURE_LOG = 4_000
const MAX_WARNING = 1_000

function truncate(value: string, limit: number): string {
	if (value.length <= limit) return value
	return `${value.slice(0, limit)}… (${value.length - limit} more characters)`
}

/** Text safe inside a markdown table cell and a one-line list item: no pipes, no newlines, no runaway length. */
function markdownText(value: string): string {
	return truncate(value.replaceAll("|", "\\|").replaceAll(/\s+/g, " ").trim(), MAX_WARNING)
}

/** `1 234 ms` → `1.2 s`, so a timing column stays readable without thinking in milliseconds. */
function formatMs(value: number): string {
	if (!Number.isFinite(value) || value < 0) return "0 ms"
	if (value < 1_000) return `${Math.round(value)} ms`
	return `${(value / 1_000).toFixed(1)} s`
}

function formatPercent(value: number): string {
	return `${value.toFixed(4)}%`
}

function sortComparisons(comparisons: ComparisonEntry[]): ComparisonEntry[] {
	return [...comparisons].sort((left, right) => {
		const byId = left.id.localeCompare(right.id)
		if (byId !== 0) return byId
		return VIEWPORT_NAMES.indexOf(left.viewport) - VIEWPORT_NAMES.indexOf(right.viewport)
	})
}

/**
 * A failed comparison is one compare marked `failed`: a regression the target side introduced (or a strict-budget
 * breach). A placement/semantic failure both sides share is a pre-existing product finding: it stays visible in the
 * geometry/semantic columns and in the report, but the review (and the exit code) is about regressions.
 */
function isFailedComparison(comparison: ComparisonEntry): boolean {
	return comparison.status === "failed"
}

/**
 * Status rules, kept in one place so compare and the summary agree:
 *
 * - `failed` whenever anything failed: a capture/comparison/infrastructure failure, or a comparison whose own status
 *   is `failed` (a target-side semantic/geometry regression or strict-budget breach). A failure always wins.
 * - `no-relevant-tests` is reserved for the caller (a docs-only change selects no scenarios). It is never derived.
 * - `changed` when nothing failed but at least one comparison exists with status `changed` or `warning` (a visible,
 *   review-worthy difference).
 * - `pass` when nothing failed and every captured scenario is pixel-identical (or nothing was captured).
 *
 * `compare` computes the candidate status first (it owns the changed/unchanged policy and strict budgets) and passes it
 * to buildSummary, which upgrades it to `failed` if any failure fact contradicts it.
 */
export function deriveSummaryStatus(
	comparisons: ComparisonEntry[],
	failures: ReviewSummary["failures"],
): "pass" | "changed" | "failed" {
	if (failures.length || comparisons.some(isFailedComparison)) return "failed"
	if (comparisons.some((comparison) => comparison.status === "changed" || comparison.status === "warning"))
		return "changed"
	return "pass"
}

/** Removes any internal fields a comparison may carry (buffers, DOM dumps, capture logs) by copying only the contract. */
function cleanComparison(comparison: ComparisonEntry): ComparisonEntry {
	return {
		id: comparison.id,
		scenarioId: comparison.scenarioId,
		viewport: comparison.viewport,
		mode: comparison.mode,
		status: comparison.status,
		differencePercent: comparison.differencePercent,
		widthDelta: comparison.widthDelta,
		heightDelta: comparison.heightDelta,
		beforeSize: { ...comparison.beforeSize },
		afterSize: { ...comparison.afterSize },
		differentPixels: comparison.differentPixels ?? 0,
		totalPixels: comparison.totalPixels ?? 0,
		ratio: comparison.ratio ?? 0,
		bounds: comparison.bounds ? { ...comparison.bounds } : null,
		semanticStatus: comparison.semanticStatus,
		geometryStatus: comparison.geometryStatus,
		before: comparison.before,
		after: comparison.after,
		pair: comparison.pair,
		diff: comparison.diff,
		beforeSha256: comparison.beforeSha256,
		afterSha256: comparison.afterSha256,
		problems: [...comparison.problems],
		warnings: [...comparison.warnings],
		notes: [...comparison.notes],
	}
}

/**
 * Builds the run summary from the comparison results. `selected` is the number of scenario/viewport pairs the run
 * tried (the comparison entries plus captures that never produced a comparison); `captured` is the comparisons made;
 * `failed` counts failed comparisons plus failure records that do not already name one of those comparisons;
 * `warnings` counts the top-level warnings plus each comparison's warnings.
 */
export function buildSummary(options: {
	manifest: RunManifest
	comparisons: ComparisonEntry[]
	failures: ReviewSummary["failures"]
	warnings: string[]
	timings: ReviewTimings
	status: ReviewSummary["status"]
}): ReviewSummary {
	const changes = sortComparisons(options.comparisons).map(cleanComparison)
	const comparisonKeys = new Set(
		changes.flatMap((comparison) => [comparison.id, captureKey(comparison.id, comparison.viewport)]),
	)
	const uncoveredFailures = options.failures.filter((failure) => !comparisonKeys.has(failure.id))
	const captureFailures = uncoveredFailures.filter((failure) => failure.kind === "capture")
	const failedComparisons = changes.filter(isFailedComparison)
	const derived = deriveSummaryStatus(changes, options.failures)

	const failures = options.failures.map((failure) => ({
		id: truncate(failure.id, 300),
		kind: failure.kind,
		message: truncate(failure.message, MAX_FAILURE_MESSAGE),
		...(failure.log ? { log: truncate(failure.log, MAX_FAILURE_LOG) } : {}),
	}))
	const warnings = options.warnings.map((warning) => truncate(warning, MAX_WARNING))

	const manifestStatus =
		options.status === "no-relevant-tests" ? "no-relevant-tests" : derived === "failed" ? "failed" : options.status

	return {
		schemaVersion: SUMMARY_SCHEMA_VERSION,
		runId: options.manifest.runId,
		mode: options.manifest.mode,
		baseline:
			options.manifest.mode === "baseline"
				? (options.manifest.baselineName ?? options.manifest.base.ref)
				: options.manifest.base.ref,
		status: manifestStatus,
		totals: {
			selected: changes.length + captureFailures.length,
			captured: changes.length,
			changed: changes.filter((comparison) => comparison.status === "changed").length,
			unchanged: changes.filter((comparison) => comparison.status === "unchanged").length,
			failed: failedComparisons.length + uncoveredFailures.length,
			warnings: warnings.length + changes.reduce((count, comparison) => count + comparison.warnings.length, 0),
		},
		changes,
		failures,
		warnings,
		timings: { ...options.timings },
		report: REPORT_FILE,
	}
}

function tableRow(comparison: ComparisonEntry): string {
	return `| \`${markdownText(comparison.id)}\` | ${comparison.viewport} | ${formatPercent(comparison.differencePercent)} | ${comparison.semanticStatus} | ${comparison.geometryStatus} | \`${markdownText(comparison.before)}\` | \`${markdownText(comparison.after)}\` |`
}

/**
 * The terminal/CI summary: about 500–1000 tokens on an ordinary run. Changed and failed captures get one table row
 * each and a pointer to their relative PNGs; everything verbose lives in report.html.
 */
export function renderSummaryMarkdown(summary: ReviewSummary): string {
	const lines: string[] = []
	const totalMs = summary.timings.totalMs
	lines.push(`# streamBuddy visual review — ${summary.status}`)
	lines.push("")
	lines.push(`- Run: \`${markdownText(summary.runId)}\` (${summary.mode})`)
	lines.push(`- Baseline: \`${markdownText(summary.baseline)}\``)
	lines.push(`- Report: \`${markdownText(summary.report)}\` (open it directly, offline)`)
	lines.push("")
	lines.push(
		`**Totals:** ${summary.totals.selected} selected · ${summary.totals.captured} captured · ${summary.totals.changed} changed · ` +
			`${summary.totals.unchanged} unchanged · ${summary.totals.failed} failed · ${summary.totals.warnings} warnings`,
	)
	lines.push("")

	const changed = summary.changes.filter(
		(comparison) => comparison.status === "changed" || comparison.status === "warning",
	)
	const failed = summary.changes.filter(isFailedComparison)
	if (changed.length || failed.length) {
		lines.push("## Changed and failed captures")
		lines.push("")
		lines.push("| id | viewport | difference | semantic | geometry | before | after |")
		lines.push("|---|---|---|---|---|---|---|")
		for (const comparison of [...failed, ...changed.filter((entry) => !failed.includes(entry))])
			lines.push(tableRow(comparison))
		lines.push("")
	} else {
		const pixelIdentical = summary.changes.every(
			(comparison) => comparison.differentPixels === 0 && comparison.beforeSha256 === comparison.afterSha256,
		)
		lines.push(
			pixelIdentical
				? `No visual changes: ${summary.changes.length} captured capture(s) are pixel-identical.`
				: `No visual change reached the review threshold: ${summary.changes.length} capture(s) compared.`,
		)
		lines.push("")
	}

	if (summary.failures.length) {
		lines.push(`## Failures (${summary.failures.length})`)
		lines.push("")
		for (const failure of summary.failures)
			lines.push(`- **${failure.kind}** \`${markdownText(failure.id)}\`: ${markdownText(failure.message)}`)
		lines.push("")
	}

	if (summary.warnings.length) {
		lines.push(`## Warnings (${summary.warnings.length})`)
		lines.push("")
		for (const warning of summary.warnings) lines.push(`- ${markdownText(warning)}`)
		lines.push("")
	}

	lines.push(
		`**Timings:** ${formatMs(totalMs)} total · ${formatMs(summary.timings.buildsMs)} builds · ${formatMs(summary.timings.capturesMs)} captures · ` +
			`${formatMs(summary.timings.comparisonsMs)} comparisons · ${formatMs(summary.timings.reportMs)} report`,
	)
	lines.push("")
	return lines.join("\n")
}

/** Writes `summary.json` and `summary.md` next to the run's report, atomically so readers never see half a file. */
export async function writeSummaries(
	runRoot: string,
	summary: ReviewSummary,
): Promise<{ jsonPath: string; mdPath: string }> {
	const jsonPath = path.join(runRoot, "summary.json")
	const mdPath = path.join(runRoot, "summary.md")
	await writeJsonAtomic(jsonPath, summary)
	await atomicWrite(mdPath, renderSummaryMarkdown(summary))
	return { jsonPath, mdPath }
}
