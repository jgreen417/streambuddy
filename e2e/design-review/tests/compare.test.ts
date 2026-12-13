// The review-status policy: regressions are target-side changes; shared failures are product findings, not regressions.
import { describe, expect, it } from "vitest"
import { classifyComparison } from "../compare"

const base = {
	baseBehaviourOk: true,
	afterBehaviourOk: true,
	baseGeometryOk: true,
	afterGeometryOk: true,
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
		expect(classifyComparison({ ...base, changed: true, afterGeometryOk: false })).toMatchObject({
			status: "failed",
			regression: true,
			geometryRegression: true,
			semanticRegression: false,
		})
	})

	it("a new behaviour failure on the target side is a semantic regression", () => {
		expect(classifyComparison({ ...base, changed: true, afterBehaviourOk: false })).toMatchObject({
			status: "failed",
			regression: true,
			semanticRegression: true,
		})
	})

	it("a failure both sides share is reported, not treated as a regression", () => {
		expect(
			classifyComparison({ ...base, changed: false, baseGeometryOk: false, afterGeometryOk: false }),
		).toMatchObject({
			status: "unchanged",
			regression: false,
		})
		expect(
			classifyComparison({ ...base, changed: false, baseBehaviourOk: false, afterBehaviourOk: false }),
		).toMatchObject({
			status: "unchanged",
			regression: false,
		})
	})

	it("a fixed failure (base failing, target passing) is not a regression", () => {
		expect(
			classifyComparison({ ...base, changed: true, baseBehaviourOk: false, afterBehaviourOk: true }),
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
