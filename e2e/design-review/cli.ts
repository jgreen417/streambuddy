// The one typed visual CLI behind every `visual:*` npm script. It validates arguments (cli-args.ts), dispatches to the
// pipeline modules, keeps JSON on stdout and logs on stderr, and maps failures to the specification's exit codes:
// 0 successful review, 1 behavioural/geometry regression, 2 invalid input, 3 infrastructure, 4 missing baseline,
// 5 corrupt/incomplete artifact.
import { spawn } from "node:child_process"
import { existsSync } from "node:fs"
import { readdir } from "node:fs/promises"
import path from "node:path"
import { cleanupBuildResources } from "./build"
import { parseCli, USAGE, type CommandName } from "./cli-args"
import { EXIT_INFRASTRUCTURE, EXIT_INVALID, EXIT_OK, ReviewError, type ExitCode, type ReviewSummary } from "./model"
import { RUNS_DIR, safeSegment } from "./paths"
import { runBaselineCommand, runCaptureCommand, runCompare, type LogSink } from "./compare"
import { runDoctor } from "./doctor"
import { startPreview } from "./preview"
import { regenerateReportFromRun } from "./report"
import { allScenarios, selectScenarios, type SelectedScenario } from "./registry"
import { defaultStorage } from "./storage"

const quiet = process.argv.includes("--quiet")
const verbose = process.argv.includes("--verbose")

const log: LogSink = {
	info: (line) => {
		if (!quiet) process.stderr.write(`${line}\n`)
	},
	debug: (line) => {
		if (verbose) process.stderr.write(`  ${line}\n`)
	},
	warn: (line) => process.stderr.write(`warning: ${line}\n`),
}

/** JSON is the only thing this CLI writes to stdout. */
function printJson(value: unknown): void {
	process.stdout.write(`${JSON.stringify(value)}\n`)
}

function summarizeSelection(selected: SelectedScenario[]) {
	return selected.map(({ scenario, viewports }) => ({
		id: scenario.id,
		version: scenario.version,
		scope: scenario.scope,
		service: scenario.service,
		description: scenario.description,
		viewports,
	}))
}

async function latestRunId(): Promise<string> {
	const entries = await readdir(RUNS_DIR, { withFileTypes: true }).catch(() => [])
	const candidates: string[] = []
	for (const entry of entries) {
		if (!entry.isDirectory() || entry.name.startsWith(".")) continue
		if (existsSync(path.join(RUNS_DIR, entry.name, "manifest.json"))) candidates.push(entry.name)
	}
	candidates.sort()
	if (!candidates.length) throw new ReviewError(EXIT_INVALID, "no runs exist yet; run `npm run visual:compare` first")
	return candidates[candidates.length - 1]
}

function compactSummary(summary: ReviewSummary, extra: Record<string, unknown> = {}) {
	return {
		runId: summary.runId,
		status: summary.status,
		totals: summary.totals,
		report: summary.report,
		...extra,
	}
}

async function dispatch(command: CommandName, options: Record<string, unknown>): Promise<ExitCode> {
	switch (command) {
		case "doctor": {
			const report = await runDoctor({ skipBuild: Boolean(options.skipBuild), log: log.debug })
			if (options.json) printJson(report)
			else {
				process.stdout.write(`visual:doctor ${report.ok ? "ok" : "FAILED"}\n`)
				for (const check of report.checks)
					process.stdout.write(
						`  ${check.ok ? "PASS" : "FAIL"}  [${check.category}] ${check.name}: ${check.detail}${check.remedy ? ` — ${check.remedy}` : ""}\n`,
					)
				process.stdout.write(`  log: ${report.logPath}\n`)
			}
			return report.ok ? EXIT_OK : EXIT_INFRASTRUCTURE
		}
		case "list": {
			const filter = {
				scopes: options.scopes as never,
				services: options.services as never,
				scenarioIds: options.scenarioIds as never,
				viewports: options.viewports as never,
			}
			const selected = Object.values(filter).some((value) => Array.isArray(value) && (value as unknown[]).length > 0)
				? selectScenarios(filter)
				: allScenarios().map((scenario) => ({ scenario, viewports: scenario.viewports }))
			const list = summarizeSelection(selected)
			if (options.json) printJson(list)
			else {
				for (const entry of list)
					process.stdout.write(
						`${entry.id}\t${entry.scope}\t${entry.service}\t${entry.viewports.join(",")}\t${entry.description}\n`,
					)
				process.stdout.write(`${list.length} scenario(s)\n`)
			}
			return EXIT_OK
		}
		case "baseline": {
			const result = await runBaselineCommand(
				{
					scopes: options.scopes as never,
					services: options.services as never,
					scenarioIds: options.scenarioIds as never,
					viewports: options.viewports as never,
					all: Boolean(options.all),
					name: options.name as string | undefined,
					replace: Boolean(options.replace),
					workers: options.workers as number | undefined,
				},
				log,
			)
			printJson({ command: "baseline", ...result })
			return EXIT_OK
		}
		case "capture": {
			const result = await runCaptureCommand(
				{
					scopes: options.scopes as never,
					services: options.services as never,
					scenarioIds: options.scenarioIds as never,
					viewports: options.viewports as never,
					all: Boolean(options.all),
					workers: options.workers as number | undefined,
				},
				log,
			)
			printJson({
				command: "capture",
				runId: result.summary.runId,
				captured: result.summary.totals.captured,
				run: result.paths.root,
				status: result.summary.status,
			})
			return result.exitCode as ExitCode
		}
		case "compare": {
			const result = await runCompare(
				{
					baseline: options.baseline as string | undefined,
					baseRef: options.baseRef as string | undefined,
					targetRef: options.targetRef as string | undefined,
					scopes: options.scopes as never,
					services: options.services as never,
					scenarioIds: options.scenarioIds as never,
					viewports: options.viewports as never,
					all: Boolean(options.all),
					changed: Boolean(options.changed),
					explain: Boolean(options.explain),
					workers: options.workers as number | undefined,
					noCache: Boolean(options.noCache),
					threshold: options.threshold as number | undefined,
					strict: Boolean(options.strict),
					budgetPercent: options.budgetPercent as number | undefined,
					open: Boolean(options.open),
					json: Boolean(options.json),
					allowSameSource: Boolean(options.allowSameSource),
				},
				log,
			)
			if (options.json) printJson(result.summary)
			else printJson(compactSummary(result.summary, { run: result.paths?.root }))
			return result.exitCode as ExitCode
		}
		case "report": {
			const runId = options.run ? safeSegment(options.run as string, "run id") : await latestRunId()
			const result = await regenerateReportFromRun(path.join(RUNS_DIR, runId))
			if (options.open) {
				const opener = spawn(process.platform === "darwin" ? "open" : "xdg-open", [result.reportPath], {
					stdio: "ignore",
				})
				opener.on("error", () => log.warn("could not open the report in a browser"))
			}
			printJson({ command: "report", runId, report: result.reportPath })
			return EXIT_OK
		}
		case "approve": {
			const result = await defaultStorage.promoteBaseline({
				runId: options.run as string,
				scope: options.scopes as never,
				all: Boolean(options.all),
				name: options.name as string | undefined,
			})
			printJson({ command: "approve", baseline: result.baseline.name, promoted: result.promoted })
			return EXIT_OK
		}
		case "clean": {
			const result = await defaultStorage.cleanRuns({
				dryRun: Boolean(options.dryRun),
				keep: options.keep as number | undefined,
			})
			printJson({ command: "clean", dryRun: result.dryRun, deleted: result.deleted, kept: result.kept })
			return EXIT_OK
		}
		case "preview": {
			const preview = await startPreview({
				scope: options.scope as never,
				component: options.component as never,
				mode: options.mode as never,
				port: options.port as number | undefined,
				open: Boolean(options.open),
				timeoutMs: options.timeout as number | undefined,
				log: log.info,
			})
			printJson({ command: "preview", url: preview.url, mode: preview.mode })
			await new Promise<void>((resolve) => {
				process.once("SIGINT", resolve)
				process.once("SIGTERM", resolve)
				if (options.timeout) setTimeout(resolve, options.timeout as number)
			})
			await preview.close()
			return EXIT_OK
		}
	}
}

async function main(): Promise<number> {
	let invocation
	try {
		invocation = parseCli(process.argv.slice(2))
	} catch (error) {
		const reviewError = error instanceof ReviewError ? error : new ReviewError(EXIT_INVALID, String(error))
		process.stderr.write(`${reviewError.message}\n`)
		if (reviewError.message.includes("Usage:")) process.stderr.write(`\n${USAGE}\n`)
		return reviewError.exitCode
	}
	try {
		return await dispatch(invocation.command, invocation.options)
	} catch (error) {
		if (error instanceof ReviewError) {
			process.stderr.write(`${error.message}\n`)
			if (error.logPath) process.stderr.write(`log: ${error.logPath}\n`)
			return error.exitCode
		}
		process.stderr.write(
			`infrastructure error: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`,
		)
		return EXIT_INFRASTRUCTURE
	} finally {
		await cleanupBuildResources().catch(() => {})
	}
}

process.exitCode = await main()
