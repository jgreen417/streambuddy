// CLI argument parsing and validation: the exit-code-2 boundary. No browser, no filesystem, no build.
import { describe, expect, it } from "vitest"
import { parseCli } from "../cli-args"
import { EXIT_INVALID, ReviewError } from "../model"

function exitCodeOf(argv: string[]): number {
	try {
		parseCli(argv)
		return 0
	} catch (error) {
		expect(error).toBeInstanceOf(ReviewError)
		return (error as ReviewError).exitCode
	}
}

function parse(argv: string[]) {
	return parseCli(argv).options as Record<string, unknown>
}

describe("visual CLI argument contract", () => {
	it("parses the milestone historical comparison exactly", () => {
		const parsed = parseCli([
			"compare",
			"--base-ref",
			"ba8d8fb",
			"--target-ref",
			"bd2d63f",
			"--scenario",
			"netflix.inspector.film.friends",
		])
		expect(parsed.command).toBe("compare")
		expect(parsed.options.baseRef).toBe("ba8d8fb")
		expect(parsed.options.targetRef).toBe("bd2d63f")
		expect(parsed.options.scenarioIds).toEqual(["netflix.inspector.film.friends"])
	})

	it("parses scope lists, workers, viewports and JSON flags", () => {
		const options = parse([
			"compare",
			"--scope",
			"badges,inspector",
			"--service",
			"netflix,prime",
			"--viewport",
			"desktop,narrow",
			"--workers",
			"2",
			"--json",
			"--explain",
		])
		expect(options.scopes).toEqual(["badges", "inspector"])
		expect(options.services).toEqual(["netflix", "prime"])
		expect(options.viewports).toEqual(["desktop", "narrow"])
		expect(options.workers).toBe(2)
		expect(options.explain).toBe(true)
	})

	it("parses baseline/capture/approve/clean/preview/list", () => {
		expect(parse(["list", "--json"])).toMatchObject({ json: true })
		expect(parse(["baseline", "--scope", "inspector", "--name", "tuesday"])).toMatchObject({
			name: "tuesday",
			scopes: ["inspector"],
		})
		expect(parse(["capture", "--all", "--workers", "4"])).toMatchObject({ all: true, workers: 4 })
		expect(parse(["approve", "--run", "run-1", "--scope", "inspector"])).toMatchObject({
			run: "run-1",
			scopes: ["inspector"],
			all: false,
		})
		expect(parse(["clean", "--runs", "--keep", "5"])).toMatchObject({ runs: true, keep: 5 })
		expect(parse(["preview", "--component", "inspector", "--timeout", "5000"])).toMatchObject({
			component: "inspector",
			timeout: 5000,
		})
	})

	it("rejects unknown commands, unknown flags and unknown filter values with exit 2", () => {
		expect(exitCodeOf([])).toBe(EXIT_INVALID)
		expect(exitCodeOf(["frobnicate"])).toBe(EXIT_INVALID)
		expect(exitCodeOf(["compare", "--scope", "badges", "--nonsense"])).toBe(EXIT_INVALID)
		expect(exitCodeOf(["compare", "--scope", "wat"])).toBe(EXIT_INVALID)
		expect(exitCodeOf(["compare", "--service", "hulu"])).toBe(EXIT_INVALID)
		expect(exitCodeOf(["compare", "--viewport", "tv"])).toBe(EXIT_INVALID)
		expect(exitCodeOf(["list", "--scope", "badges", "--viewport", "phone"])).toBe(EXIT_INVALID)
	})

	it("rejects contradictory compare modes", () => {
		expect(exitCodeOf(["compare", "--all", "--scope", "inspector"])).toBe(EXIT_INVALID)
		expect(exitCodeOf(["compare", "--scope", "badges", "--changed", "--all"])).toBe(EXIT_INVALID)
		expect(exitCodeOf(["compare", "--target-ref", "bd2d63f", "--scope", "badges"])).toBe(EXIT_INVALID)
		expect(exitCodeOf(["compare", "--base-ref", "ba8d8fb", "--baseline", "default", "--scope", "badges"])).toBe(
			EXIT_INVALID,
		)
		expect(exitCodeOf(["compare", "--scope", "badges", "--strict"])).toBe(EXIT_INVALID)
		expect(exitCodeOf(["compare", "--scope", "badges", "--budget-percent", "1"])).toBe(EXIT_INVALID)
		expect(exitCodeOf(["compare", "--scope", "badges", "--workers", "9"])).toBe(EXIT_INVALID)
		expect(exitCodeOf(["compare", "--scope", "badges", "--threshold", "2"])).toBe(EXIT_INVALID)
		expect(exitCodeOf(["compare"])).toBe(EXIT_INVALID)
	})

	it("requires explicit selections for capture/baseline/approve/clean", () => {
		expect(exitCodeOf(["capture"])).toBe(EXIT_INVALID)
		expect(exitCodeOf(["baseline"])).toBe(EXIT_INVALID)
		expect(exitCodeOf(["approve", "--run", "r"])).toBe(EXIT_INVALID)
		expect(exitCodeOf(["approve", "--all"])).toBe(EXIT_INVALID)
		expect(exitCodeOf(["approve", "--run", "r", "--all", "--scope", "badges"])).toBe(EXIT_INVALID)
		expect(exitCodeOf(["clean"])).toBe(EXIT_INVALID)
		expect(exitCodeOf(["clean", "--runs", "--keep", "-1"])).toBe(EXIT_INVALID)
		expect(exitCodeOf(["preview", "--component", "player"])).toBe(EXIT_INVALID)
		expect(exitCodeOf(["preview", "--mode", "server"])).toBe(EXIT_INVALID)
	})

	it("keeps the historical comparison runnable with explicit budgets", () => {
		const options = parse([
			"compare",
			"--base-ref",
			"ba8d8fb",
			"--scope",
			"inspector",
			"--strict",
			"--budget-percent",
			"0.5",
			"--workers",
			"1",
		])
		expect(options.strict).toBe(true)
		expect(options.budgetPercent).toBe(0.5)
		expect(options.workers).toBe(1)
	})
})
