// Unit tests for the design-review build slice: pure helpers only (no browser, no real extension build). The build
// cache is only safe if its key is deterministic, if the same build is refused twice, and if no secret can leak into
// a recorded build flag.
import path from "node:path"
import { describe, expect, it } from "vitest"
import {
	BUILD_FLAGS,
	assertDistinctSides,
	combineBuildFingerprint,
	extensionCacheDir,
	extensionCacheKey,
} from "../build"
import { EXIT_INVALID, ReviewError, type BuildProvenance } from "../model"
import { EXTENSIONS_CACHE_DIR } from "../paths"

const fingerprint = (character: string): string => character.repeat(64)

function provenance(sourceFingerprint: string, ref = "HEAD"): BuildProvenance {
	return {
		ref,
		sha: "a".repeat(40),
		dirty: false,
		sourceFingerprint,
		extensionDir: "/tmp/not-used/chrome",
		buildMs: 0,
		cacheHit: false,
		buildFlags: { ...BUILD_FLAGS },
		warnings: [],
	}
}

describe("BUILD_FLAGS", () => {
	it("are the store build's fixed, non-secret flags", () => {
		expect({ ...BUILD_FLAGS }).toEqual({
			NODE_ENV: "production",
			RELEASE: "1",
			STREAMBUDDY_TMDB_KEY: "visual-built-in",
			LETTERBOXD_USERNAME: "",
		})
	})

	it("contain no credential", () => {
		for (const [name, value] of Object.entries(BUILD_FLAGS)) {
			expect(name).not.toMatch(/token|secret|password|credential|api[-_]?key/i)
			expect(value).not.toMatch(/sk-|eyJ|ghp_|AIza|bearer|secret|password|private[-_ ]key/i)
			// every flag is a short, reviewable stand-in rather than a pasted key
			expect(value.length).toBeLessThan(40)
		}
		expect(BUILD_FLAGS.LETTERBOXD_USERNAME).toBe("")
		expect(BUILD_FLAGS.STREAMBUDDY_TMDB_KEY).toBe("visual-built-in")
	})
})

describe("assertDistinctSides", () => {
	it("refuses the same source fingerprint twice", () => {
		const base = provenance(fingerprint("a"), "ba8d8fb")
		const target = provenance(fingerprint("a"), "HEAD")
		let caught: unknown
		try {
			assertDistinctSides(base, target)
		} catch (error) {
			caught = error
		}
		expect(caught).toBeInstanceOf(ReviewError)
		expect((caught as ReviewError).exitCode).toBe(EXIT_INVALID)
		expect((caught as Error).message).toMatch(/same build twice/i)
		expect((caught as Error).message).toContain("ba8d8fb")
	})

	it("passes when the two sides are different builds", () => {
		expect(() => assertDistinctSides(provenance(fingerprint("a")), provenance(fingerprint("b")))).not.toThrow()
	})
})

describe("cache key", () => {
	it("is deterministic for the same fingerprint", () => {
		const key = extensionCacheKey(fingerprint("c"))
		expect(key).toBe(extensionCacheKey(fingerprint("c")))
		expect(key).toMatch(/^[0-9a-f]{16}$/)
		expect(extensionCacheDir(fingerprint("c"))).toBe(path.join(EXTENSIONS_CACHE_DIR, key))
	})

	it("differs between fingerprints and rejects non-fingerprints", () => {
		expect(extensionCacheKey(fingerprint("c"))).not.toBe(extensionCacheKey(fingerprint("d")))
		expect(() => extensionCacheKey("HEAD")).toThrow(ReviewError)
		expect(() => extensionCacheDir("../../etc")).toThrow(ReviewError)
	})
})

describe("combineBuildFingerprint", () => {
	it("is deterministic and sensitive to both inputs", () => {
		const combined = combineBuildFingerprint(fingerprint("1"), fingerprint("2"))
		expect(combined).toBe(combineBuildFingerprint(fingerprint("1"), fingerprint("2")))
		expect(combined).toMatch(/^[0-9a-f]{64}$/)
		expect(combined).not.toBe(combineBuildFingerprint(fingerprint("1"), fingerprint("3")))
		expect(combined).not.toBe(combineBuildFingerprint(fingerprint("4"), fingerprint("2")))
	})

	it("rejects values that are not sha256 digests", () => {
		expect(() => combineBuildFingerprint("short", fingerprint("2"))).toThrow(ReviewError)
		expect(() => combineBuildFingerprint(fingerprint("1"), "")).toThrow(ReviewError)
	})
})
