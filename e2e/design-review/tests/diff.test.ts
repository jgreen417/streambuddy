// Unit tests for the PNG diff/report composition. Everything stays in memory; no run state is read or written.
import { PNG } from "pngjs"
import { describe, expect, it } from "vitest"
import { PAIR_LAYOUT, comparePngs, encodePng, pairGeometry, textWidth } from "../diff"
import { EXIT_CORRUPT, EXIT_INVALID, ReviewError } from "../model"

type Rgba = [number, number, number, number]
const OPAQUE_BLACK: Rgba = [0, 0, 0, 255]
const RED: Rgba = [220, 30, 30, 255]
const BLUE: Rgba = [30, 30, 220, 255]
const WHITE: Rgba = [255, 255, 255, 255]

function canvas(width: number, height: number, colour: Rgba = OPAQUE_BLACK): Buffer {
	const data = Buffer.alloc(width * height * 4)
	for (let index = 0; index < width * height; index++) data.set(colour, index * 4)
	return data
}

function paint(data: Buffer, width: number, x: number, y: number, colour: Rgba): void {
	data.set(colour, (y * width + x) * 4)
}

function paintRectangle(data: Buffer, width: number, x: number, y: number, w: number, h: number, colour: Rgba): void {
	for (let dy = 0; dy < h; dy++) {
		for (let dx = 0; dx < w; dx++) paint(data, width, x + dx, y + dy, colour)
	}
}

const png = (width: number, height: number, data: Buffer) => encodePng(width, height, data)

function decode(buffer: Buffer): PNG {
	return PNG.sync.read(buffer)
}

const pixelAt = (image: PNG, x: number, y: number): number[] => {
	const index = (y * image.width + x) * 4
	return [image.data[index], image.data[index + 1], image.data[index + 2], image.data[index + 3]]
}

const expectReviewError = async (promise: Promise<unknown>, exitCode: number) => {
	const error = await promise.then(
		() => null,
		(raised: unknown) => raised,
	)
	expect(error).toBeInstanceOf(ReviewError)
	expect((error as ReviewError).exitCode).toBe(exitCode)
}

describe("encodePng", () => {
	it("round-trips dimensions and pixel data", async () => {
		const data = canvas(3, 2, [1, 2, 3, 255])
		paint(data, 3, 1, 1, [9, 8, 7, 255])
		const decoded = decode(await png(3, 2, data))
		expect(decoded.width).toBe(3)
		expect(decoded.height).toBe(2)
		expect(pixelAt(decoded, 1, 1)).toEqual([9, 8, 7, 255])
	})

	it("rejects invalid dimensions and data lengths", async () => {
		await expectReviewError(png(0, 2, Buffer.alloc(0)), EXIT_INVALID)
		await expectReviewError(png(2, 2, Buffer.alloc(3)), EXIT_INVALID)
	})
})

describe("comparePngs identical images", () => {
	it("reports no change and a clean diff image", async () => {
		const before = await png(5, 4, canvas(5, 4, [40, 80, 120, 255]))
		const after = await png(5, 4, canvas(5, 4, [40, 80, 120, 255]))
		const diff = await comparePngs(before, after)
		expect(diff.before).toEqual({ width: 5, height: 4 })
		expect(diff.after).toEqual({ width: 5, height: 4 })
		expect(diff.width).toBe(5)
		expect(diff.height).toBe(4)
		expect(diff.differentPixels).toBe(0)
		expect(diff.totalPixels).toBe(20)
		expect(diff.ratio).toBe(0)
		expect(diff.percent).toBe(0)
		expect(diff.bounds).toBeNull()
		const diffImage = decode(diff.diff)
		expect(diffImage.width).toBe(5)
		expect(pixelAt(diffImage, 0, 0)).not.toEqual([255, 90, 0, 255])
		expect(decode(diff.paddedBefore).width).toBe(5)
		expect(decode(diff.paddedAfter).height).toBe(4)
	})
})

describe("comparePngs single pixel", () => {
	it("counts one changed pixel with a one-pixel bounding box", async () => {
		const beforeData = canvas(4, 4)
		const afterData = canvas(4, 4)
		paint(afterData, 4, 2, 1, RED)
		const diff = await comparePngs(await png(4, 4, beforeData), await png(4, 4, afterData))
		expect(diff.differentPixels).toBe(1)
		expect(diff.bounds).toEqual({ x: 2, y: 1, width: 1, height: 1 })
		expect(diff.ratio).toBe(1 / 16)
		expect(diff.percent).toBe(6.25)
		const diffImage = decode(diff.diff)
		expect(pixelAt(diffImage, 2, 1)).toEqual([255, 90, 0, 255])
		expect(pixelAt(diffImage, 0, 0)).not.toEqual([255, 90, 0, 255])
	})
})

describe("comparePngs rectangle", () => {
	it("counts the changed block and bounds it exactly", async () => {
		const beforeData = canvas(20, 10, [32, 32, 32, 255])
		const afterData = canvas(20, 10, [32, 32, 32, 255])
		paintRectangle(afterData, 20, 5, 3, 3, 2, WHITE)
		const diff = await comparePngs(await png(20, 10, beforeData), await png(20, 10, afterData))
		expect(diff.differentPixels).toBe(6)
		expect(diff.bounds).toEqual({ x: 5, y: 3, width: 3, height: 2 })
		expect(diff.percent).toBe(3)
	})
})

describe("comparePngs transparency", () => {
	it("flattens transparent pixels onto the background before comparing", async () => {
		const before = await png(4, 4, canvas(4, 4, [200, 10, 10, 0]))
		const after = await png(4, 4, canvas(4, 4, [10, 200, 10, 0]))
		const diff = await comparePngs(before, after)
		expect(diff.differentPixels).toBe(0)
		expect(diff.bounds).toBeNull()
	})

	it("ignores alpha by default but counts it when includeAlpha is set", async () => {
		const transparent = await png(4, 4, canvas(4, 4, [0x10, 0x10, 0x10, 0]))
		const opaque = await png(4, 4, canvas(4, 4, [0x10, 0x10, 0x10, 255]))
		const withoutAlpha = await comparePngs(transparent, opaque)
		expect(withoutAlpha.differentPixels).toBe(0)
		const withAlpha = await comparePngs(transparent, opaque, { includeAlpha: true })
		expect(withAlpha.differentPixels).toBe(16)
		expect(withAlpha.ratio).toBe(1)
		expect(withAlpha.bounds).toEqual({ x: 0, y: 0, width: 4, height: 4 })
	})
})

describe("comparePngs dimension mismatch", () => {
	it("compares on an equal-scale top-left padded canvas", async () => {
		const before = await png(6, 4, canvas(6, 4, RED))
		const after = await png(4, 6, canvas(4, 6, BLUE))
		const diff = await comparePngs(before, after)
		expect(diff.before).toEqual({ width: 6, height: 4 })
		expect(diff.after).toEqual({ width: 4, height: 6 })
		expect(diff.width).toBe(6)
		expect(diff.height).toBe(6)
		expect(diff.totalPixels).toBe(36)
		// union of the two rectangles: 4x4 overlap + 2x4 + 4x2
		expect(diff.differentPixels).toBe(32)
		expect(diff.bounds).toEqual({ x: 0, y: 0, width: 6, height: 6 })
		const paddedBefore = decode(diff.paddedBefore)
		const paddedAfter = decode(diff.paddedAfter)
		expect(paddedBefore.width).toBe(6)
		expect(paddedBefore.height).toBe(6)
		expect(pixelAt(paddedBefore, 0, 0)).toEqual(RED)
		expect(pixelAt(paddedBefore, 5, 5)).toEqual([0x10, 0x10, 0x10, 255])
		expect(pixelAt(paddedAfter, 0, 0)).toEqual(BLUE)
		expect(pixelAt(paddedAfter, 5, 5)).toEqual([0x10, 0x10, 0x10, 255])
	})
})

describe("comparePngs corrupt input", () => {
	it("rejects non-PNG bytes and empty input as corrupt", async () => {
		const valid = await png(4, 4, canvas(4, 4))
		await expectReviewError(comparePngs(Buffer.from("definitely not a png"), valid), EXIT_CORRUPT)
		await expectReviewError(comparePngs(valid, Buffer.alloc(0)), EXIT_CORRUPT)
	})

	it("rejects an invalid threshold as invalid input", async () => {
		const valid = await png(4, 4, canvas(4, 4))
		await expectReviewError(comparePngs(valid, valid, { threshold: 2 }), EXIT_INVALID)
	})
})

describe("labelled pair", () => {
	it("has the documented geometry and draws both labels", async () => {
		const beforeData = canvas(80, 60, [40, 40, 40, 255])
		const afterData = canvas(80, 60, [40, 40, 40, 255])
		paint(afterData, 80, 3, 4, RED)
		const diff = await comparePngs(await png(80, 60, beforeData), await png(80, 60, afterData))
		const geometry = pairGeometry({ width: 80, height: 60 }, { width: 80, height: 60 })
		const pair = decode(diff.pair)
		expect(pair.width).toBe(geometry.width)
		expect(pair.height).toBe(geometry.height)
		const labelRoom = textWidth("BEFORE", PAIR_LAYOUT.labelScale) + 2 * PAIR_LAYOUT.padding
		expect(pair.width).toBe(PAIR_LAYOUT.gap + 2 * Math.max(80, labelRoom))
		expect(pair.height).toBe(PAIR_LAYOUT.headerHeight + 60)
		// both images are present at the same scale, top-aligned below the header
		expect(pixelAt(pair, geometry.beforeX + 10, geometry.imageY + 10)).toEqual([40, 40, 40, 255])
		expect(pixelAt(pair, geometry.afterX + 3, geometry.imageY + 4)).toEqual(RED)
		const countWhite = (left: number, right: number): number => {
			let count = 0
			for (let y = 0; y < PAIR_LAYOUT.headerHeight; y++) {
				for (let x = left; x < right; x++) {
					if (pixelAt(pair, x, y)[0] > 200) count++
				}
			}
			return count
		}
		const beforeLabelRight = geometry.beforeX + PAIR_LAYOUT.padding + textWidth("BEFORE", PAIR_LAYOUT.labelScale)
		const afterLabelRight = geometry.afterX + PAIR_LAYOUT.padding + textWidth("AFTER", PAIR_LAYOUT.labelScale)
		expect(countWhite(geometry.beforeX, beforeLabelRight)).toBeGreaterThan(0)
		expect(countWhite(geometry.afterX, afterLabelRight)).toBeGreaterThan(0)
		expect(countWhite(beforeLabelRight, geometry.beforeX + geometry.panelWidth)).toBe(0)
	})

	it("reserves room for the caption without stretching the images", async () => {
		const before = await png(80, 60, canvas(80, 60, [10, 10, 10, 255]))
		const caption = "netflix.inspector.film.friends.desktop"
		const diff = await comparePngs(before, before, { caption })
		const pair = decode(diff.pair)
		const geometry = pairGeometry({ width: 80, height: 60 }, { width: 80, height: 60 }, caption)
		expect(pair.width).toBe(geometry.width)
		expect(pair.width).toBeGreaterThanOrEqual(PAIR_LAYOUT.gap + 2 * 80)
		expect(decode(diff.paddedBefore).width).toBe(80)
	})
})

describe("threshold sensitivity", () => {
	it("is configurable and defaults to 0.1", async () => {
		const before = await png(4, 4, canvas(4, 4, [0, 0, 0, 255]))
		const after = await png(4, 4, canvas(4, 4, [16, 16, 16, 255]))
		const insensitive = await comparePngs(before, after, { threshold: 1 })
		expect(insensitive.differentPixels).toBe(0)
		const sensitive = await comparePngs(before, after, { threshold: 0.001 })
		expect(sensitive.differentPixels).toBe(16)
		const byDefault = await comparePngs(before, after)
		expect(byDefault.differentPixels).toBe(insensitive.differentPixels)
	})
})
