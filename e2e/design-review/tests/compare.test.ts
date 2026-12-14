// The review-status policy: regressions are target-side changes; shared failures are product findings, not regressions.
import { describe, expect, it } from "vitest"
import { classifyComparison } from "../compare"

const base = {
	baseBehaviourProblems: 0,
	afterBehaviourProblems: 0,
	baseGeometryProblems: 0,
	afterGeometryProblems: 0,
	changed: false,
	noiseOnly: false,
}

describe("comparison outcome policy", () => {
	it("reports no change when both sides pass and pixels are identical", () => {
		expect(classifyComparison(base)).toMatchObject({ status: "unchanged", regression: false })
	})

	it("reports a visible change without calling it a regression", () => {
		expect(classifyComparison({ ...base, changed: true })).toMatchObject({ status: "changed", regression: false })
	})

	it("a new placement failure on the target side is a geometry regression and exit-1-worthy", () => {
		expect(classifyComparison({ ...base, changed: true, afterGeometryProblems: 1 })).toMatchObject({
			status: "failed",
			regression: true,
			geometryRegression: true,
			semanticRegression: false,
		})
	})

	it("a new behaviour failure on the target side is a semantic regression", () => {
		expect(classifyComparison({ ...base, changed: true, afterBehaviourProblems: 1 })).toMatchObject({
			status: "failed",
			regression: true,
			semanticRegression: true,
		})
	})

	it("a failure both sides share is reported, not treated as a regression", () => {
		expect(
			classifyComparison({ ...base, changed: false, baseGeometryProblems: 2, afterGeometryProblems: 2 }),
		).toMatchObject({
			status: "unchanged",
			regression: false,
		})
		expect(
			classifyComparison({ ...base, changed: false, baseBehaviourProblems: 1, afterBehaviourProblems: 1 }),
		).toMatchObject({
			status: "unchanged",
			regression: false,
		})
	})

	it("a new failure on top of a shared one is still a regression", () => {
		expect(
			classifyComparison({ ...base, changed: true, baseGeometryProblems: 2, afterGeometryProblems: 3 }),
		).toMatchObject({ status: "failed", geometryRegression: true })
	})

	it("a fixed failure (base failing, target passing) is not a regression", () => {
		expect(
			classifyComparison({ ...base, changed: true, baseBehaviourProblems: 1, afterBehaviourProblems: 0 }),
		).toMatchObject({
			status: "changed",
			regression: false,
		})
	})

	it("never calls identical-source pixel noise a change", () => {
		expect(classifyComparison({ ...base, changed: true, noiseOnly: true })).toMatchObject({
			status: "unchanged",
			regression: false,
		})
	})
})
