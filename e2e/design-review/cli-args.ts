// Argument parsing and validation for the one typed visual CLI. Kept separate from the command implementations so the
// rules (filters, mutually exclusive modes, exit-code-2 input errors) are unit-testable without a browser.
import { parseArgs } from "node:util"
import {
	EXIT_INVALID,
	SCENARIO_SERVICES,
	SCOPES,
	VIEWPORT_NAMES,
	ReviewError,
	type ScenarioService,
	type Scope,
	type ViewportName,
} from "./model"
import { parseList } from "./registry"

export const COMMANDS = [
	"doctor",
	"list",
	"baseline",
	"capture",
	"compare",
	"report",
	"approve",
	"clean",
	"preview",
] as const
export type CommandName = (typeof COMMANDS)[number]

export interface ParsedCommand {
	command: CommandName
	options: Record<string, unknown>
}

export const USAGE = `Usage: npm run visual:<command> -- [options]

Commands (all run from the repository root; JSON on stdout, logs on stderr):
  visual:doctor                                  environment/browser/build/fixture readiness
  visual:list [--scope S] [--service S] [--viewport V] [--json]
  visual:baseline -- --scope S [--name NAME] [--replace]   or  -- --all
  visual:capture -- --scope S                                   or  -- --all
  visual:compare [--baseline NAME | --base-ref REF [--target-ref REF]] [filters]
  visual:report [--run ID] [--open]
  visual:approve -- --run ID (--scope S | --all) [--name BASELINE]
  visual:clean -- [--dry-run] [--runs] [--keep N]
  visual:preview -- [--scope S] [--component inspector|overlay] [--mode component|extension] [--port N] [--timeout MS] [--open]

Selection filters:
  --scope ${SCOPES.join("|")}
  --service ${SCENARIO_SERVICES.join("|")}
  --scenario ID          (repeatable)
  --viewport ${VIEWPORT_NAMES.join("|")}
  --all                  (all scenarios; cannot combine with --scope/--service/--scenario)
  --changed              (select scenarios affected by the working tree's changes)
  --explain              (print the changed-file → scope mapping)

Compare options: --baseline NAME --base-ref REF --target-ref REF --workers 1..4 --no-cache
  --threshold 0..1 (pixelmatch colour sensitivity, default 0.1)
  --strict --budget-percent N (explicit visual budget; exceeding it is a regression)
  --json --quiet --verbose --open --allow-same-source

Exit codes: 0 review succeeded (changes are fine), 1 behavioural/geometry regression, 2 invalid input,
3 infrastructure failure, 4 missing/incompatible baseline, 5 corrupt/incomplete artifact.`

function splitList(
	value: string | undefined,
	allowed: readonly string[] | undefined,
	what: string,
): string[] | undefined {
	if (value === undefined) return undefined
	return parseList(value, allowed ?? [], what)
}

function integer(
	value: string | undefined,
	what: string,
	options: { min?: number; max?: number } = {},
): number | undefined {
	if (value === undefined) return undefined
	const parsed = Number(value)
	if (
		!Number.isInteger(parsed) ||
		(options.min !== undefined && parsed < options.min) ||
		(options.max !== undefined && parsed > options.max)
	) {
		throw new ReviewError(
			EXIT_INVALID,
			`${what} must be an integer${options.min !== undefined ? ` >= ${options.min}` : ""}${options.max !== undefined ? ` <= ${options.max}` : ""}`,
		)
	}
	return parsed
}

function number(
	value: string | undefined,
	what: string,
	options: { min?: number; max?: number } = {},
): number | undefined {
	if (value === undefined) return undefined
	const parsed = Number(value)
	if (
		!Number.isFinite(parsed) ||
		(options.min !== undefined && parsed < options.min) ||
		(options.max !== undefined && parsed > options.max)
	) {
		throw new ReviewError(
			EXIT_INVALID,
			`${what} must be a number${options.min !== undefined ? ` >= ${options.min}` : ""}${options.max !== undefined ? ` <= ${options.max}` : ""}`,
		)
	}
	return parsed
}

function filterOptions(values: {
	scope?: string
	service?: string
	scenario?: string[]
	viewport?: string
	all?: boolean
}) {
	const scopes = splitList(values.scope, SCOPES, "scope") as Scope[] | undefined
	const services = splitList(values.service, SCENARIO_SERVICES, "service") as ScenarioService[] | undefined
	const viewports = splitList(values.viewport, VIEWPORT_NAMES, "viewport") as ViewportName[] | undefined
	const scenarioIds = values.scenario
	if (values.all && (scopes || services || scenarioIds || viewports)) {
		throw new ReviewError(EXIT_INVALID, "--all cannot be combined with --scope/--service/--scenario/--viewport")
	}
	return { scopes, services, scenarioIds, viewports, all: values.all }
}

/** Parses and validates one CLI invocation. Throws ReviewError with exit code 2 for anything invalid. */
export function parseCli(argv: string[]): ParsedCommand {
	const [command, ...rest] = argv
	if (!command) throw new ReviewError(EXIT_INVALID, `no command given\n\n${USAGE}`)
	if (!(COMMANDS as readonly string[]).includes(command)) {
		throw new ReviewError(EXIT_INVALID, `unknown command "${command}"\n\n${USAGE}`)
	}
	try {
		switch (command as CommandName) {
			case "doctor":
				return { command: "doctor", options: parseDoctor(rest) }
			case "list":
				return { command: "list", options: parseListCommand(rest) }
			case "baseline":
				return { command: "baseline", options: parseBaseline(rest) }
			case "capture":
				return { command: "capture", options: parseCapture(rest) }
			case "compare":
				return { command: "compare", options: parseCompare(rest) }
			case "report":
				return { command: "report", options: parseReport(rest) }
			case "approve":
				return { command: "approve", options: parseApprove(rest) }
			case "clean":
				return { command: "clean", options: parseClean(rest) }
			case "preview":
				return { command: "preview", options: parsePreview(rest) }
		}
	} catch (error) {
		if (error instanceof ReviewError) throw error
		throw new ReviewError(EXIT_INVALID, error instanceof Error ? error.message : String(error))
	}
	throw new ReviewError(EXIT_INVALID, `unhandled command ${command}`)
}

function parseDoctor(argv: string[]) {
	const { values } = parseArgs({
		args: argv,
		strict: true,
		options: { "skip-build": { type: "boolean", default: false }, json: { type: "boolean", default: false } },
	})
	return { skipBuild: values["skip-build"], json: values.json }
}

function listAllowed() {
	return {
		scope: { type: "string" as const },
		service: { type: "string" as const },
		scenario: { type: "string" as const, multiple: true as const },
		viewport: { type: "string" as const },
		all: { type: "boolean" as const, default: false },
		json: { type: "boolean" as const, default: false },
	}
}

function parseListCommand(argv: string[]) {
	const { values } = parseArgs({ args: argv, strict: true, options: listAllowed() })
	const filter = filterOptions({ ...values, all: false })
	return { ...filter, json: values.json }
}

function captureAllowed() {
	return {
		scope: { type: "string" as const },
		service: { type: "string" as const },
		scenario: { type: "string" as const, multiple: true as const },
		viewport: { type: "string" as const },
		all: { type: "boolean" as const, default: false },
		workers: { type: "string" as const },
		json: { type: "boolean" as const, default: false },
		quiet: { type: "boolean" as const, default: false },
		verbose: { type: "boolean" as const, default: false },
	}
}

function parseCapture(argv: string[]) {
	const { values } = parseArgs({ args: argv, strict: true, options: captureAllowed() })
	const filter = filterOptions(values)
	if (!filter.all && !filter.scopes?.length && !filter.scenarioIds?.length) {
		throw new ReviewError(EXIT_INVALID, "visual:capture needs --scope <scope>, --scenario <id> or --all")
	}
	return {
		...filter,
		workers: integer(values.workers, "workers", { min: 1, max: 4 }),
		json: values.json,
		quiet: values.quiet,
		verbose: values.verbose,
	}
}

function parseBaseline(argv: string[]) {
	const { values } = parseArgs({
		args: argv,
		strict: true,
		options: {
			...captureAllowed(),
			name: { type: "string" as const },
			replace: { type: "boolean" as const, default: false },
		},
	})
	const filter = filterOptions(values)
	if (!filter.all && !filter.scopes?.length && !filter.scenarioIds?.length) {
		throw new ReviewError(EXIT_INVALID, "visual:baseline needs --scope <scope>, --scenario <id> or --all")
	}
	if (values.name !== undefined && !/^[a-z0-9][a-z0-9._-]{0,63}$/i.test(values.name)) {
		throw new ReviewError(EXIT_INVALID, "baseline name must be a short filesystem-safe name")
	}
	return {
		...filter,
		name: values.name,
		replace: values.replace,
		workers: integer(values.workers, "workers", { min: 1, max: 4 }),
		json: values.json,
		quiet: values.quiet,
		verbose: values.verbose,
	}
}

function parseCompare(argv: string[]) {
	const { values } = parseArgs({
		args: argv,
		strict: true,
		options: {
			baseline: { type: "string" as const },
			"base-ref": { type: "string" as const },
			"target-ref": { type: "string" as const },
			scope: { type: "string" as const },
			service: { type: "string" as const },
			scenario: { type: "string" as const, multiple: true as const },
			viewport: { type: "string" as const },
			all: { type: "boolean" as const, default: false },
			changed: { type: "boolean" as const, default: false },
			explain: { type: "boolean" as const, default: false },
			workers: { type: "string" as const },
			"no-cache": { type: "boolean" as const, default: false },
			threshold: { type: "string" as const },
			strict: { type: "boolean" as const, default: false },
			"budget-percent": { type: "string" as const },
			json: { type: "boolean" as const, default: false },
			quiet: { type: "boolean" as const, default: false },
			verbose: { type: "boolean" as const, default: false },
			open: { type: "boolean" as const, default: false },
			"allow-same-source": { type: "boolean" as const, default: false },
		},
	})
	const filter = filterOptions(values)
	if (values.baseline !== undefined && values["base-ref"] !== undefined) {
		throw new ReviewError(EXIT_INVALID, "--baseline and --base-ref are different base modes; pick one")
	}
	if (values["target-ref"] !== undefined && values["base-ref"] === undefined) {
		throw new ReviewError(EXIT_INVALID, "--target-ref only makes sense with --base-ref (the historical base)")
	}
	if (values.changed && (values.all || filter.scenarioIds?.length)) {
		throw new ReviewError(EXIT_INVALID, "--changed cannot be combined with --all or --scenario")
	}
	if (values.strict && values["budget-percent"] === undefined) {
		throw new ReviewError(
			EXIT_INVALID,
			"--strict requires an explicit --budget-percent (e.g. --strict --budget-percent 0.5)",
		)
	}
	if (!values.strict && values["budget-percent"] !== undefined) {
		throw new ReviewError(EXIT_INVALID, "--budget-percent only applies with --strict")
	}
	if (
		!filter.all &&
		!values.changed &&
		!filter.scopes?.length &&
		!filter.services?.length &&
		!filter.scenarioIds?.length
	) {
		throw new ReviewError(
			EXIT_INVALID,
			"visual:compare needs a selection: --all, --scope, --service, --scenario or --changed",
		)
	}
	const threshold = number(values.threshold, "threshold", { min: 0, max: 1 })
	return {
		...filter,
		baseline: values.baseline,
		baseRef: values["base-ref"],
		targetRef: values["target-ref"],
		changed: values.changed,
		explain: values.explain,
		workers: integer(values.workers, "workers", { min: 1, max: 4 }),
		noCache: values["no-cache"],
		threshold,
		strict: values.strict,
		budgetPercent: number(values["budget-percent"], "budget-percent", { min: 0, max: 100 }),
		json: values.json,
		quiet: values.quiet,
		verbose: values.verbose,
		open: values.open,
		allowSameSource: values["allow-same-source"],
	}
}

function parseReport(argv: string[]) {
	const { values } = parseArgs({
		args: argv,
		strict: true,
		options: {
			run: { type: "string" as const },
			open: { type: "boolean" as const, default: false },
			json: { type: "boolean" as const, default: false },
		},
	})
	return { run: values.run, open: values.open, json: values.json }
}

function parseApprove(argv: string[]) {
	const { values } = parseArgs({
		args: argv,
		strict: true,
		options: {
			run: { type: "string" as const },
			scope: { type: "string" as const },
			all: { type: "boolean" as const, default: false },
			name: { type: "string" as const },
			json: { type: "boolean" as const, default: false },
		},
	})
	if (!values.run) throw new ReviewError(EXIT_INVALID, "visual:approve needs --run <runId>")
	const scopes = splitList(values.scope, SCOPES, "scope") as Scope[] | undefined
	if (!values.all && !scopes?.length)
		throw new ReviewError(EXIT_INVALID, "visual:approve needs --scope <scope> or --all")
	if (values.all && scopes)
		throw new ReviewError(EXIT_INVALID, "--all and --scope are different approval modes; pick one")
	return { run: values.run, scopes, all: values.all, name: values.name, json: values.json }
}

function parseClean(argv: string[]) {
	const { values } = parseArgs({
		args: argv,
		strict: true,
		options: {
			"dry-run": { type: "boolean" as const, default: false },
			runs: { type: "boolean" as const, default: false },
			keep: { type: "string" as const },
			json: { type: "boolean" as const, default: false },
		},
	})
	if (!values["dry-run"] && !values.runs) throw new ReviewError(EXIT_INVALID, "visual:clean needs --dry-run or --runs")
	return {
		dryRun: values["dry-run"],
		runs: values.runs,
		keep: integer(values.keep, "keep", { min: 0 }),
		json: values.json,
	}
}

function parsePreview(argv: string[]) {
	const { values } = parseArgs({
		args: argv,
		strict: true,
		options: {
			scope: { type: "string" as const },
			component: { type: "string" as const },
			mode: { type: "string" as const },
			port: { type: "string" as const },
			timeout: { type: "string" as const },
			open: { type: "boolean" as const, default: false },
			json: { type: "boolean" as const, default: false },
		},
	})
	const scopes = splitList(values.scope, SCOPES, "scope") as Scope[] | undefined
	if (scopes && scopes.length > 1) throw new ReviewError(EXIT_INVALID, "--scope takes one scope for the preview")
	if (values.component !== undefined && !["inspector", "overlay"].includes(values.component)) {
		throw new ReviewError(EXIT_INVALID, "component must be inspector or overlay")
	}
	if (values.mode !== undefined && !["component", "extension"].includes(values.mode)) {
		throw new ReviewError(EXIT_INVALID, "mode must be component or extension")
	}
	return {
		scope: scopes?.[0],
		component: values.component as "inspector" | "overlay" | undefined,
		mode: values.mode as "component" | "extension" | undefined,
		port: integer(values.port, "port", { min: 1, max: 65535 }),
		timeout: integer(values.timeout, "timeout", { min: 500 }),
		open: values.open,
		json: values.json,
	}
}
