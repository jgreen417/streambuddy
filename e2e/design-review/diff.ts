// Pixel comparison and report composition for the design-review pipeline. Both sides are decoded from PNG, flattened
// onto the same opaque dark background (so transparency is handled explicitly instead of being compared as if it were
// colour), compared with pixelmatch on a common top-left padded canvas, and rendered into four report images: the
// equal-scale before/after canvas, a high-contrast diff, and a labelled side-by-side pair. Labels use a tiny built-in
// 5x7 bitmap font because the pipeline must not add an image/text dependency.
import pixelmatch from "pixelmatch"
import { PNG } from "pngjs"
import { EXIT_CORRUPT, EXIT_INVALID, ReviewError, type PngDiff } from "./model"

/** The opaque canvas both captures are composed onto before comparison (matches the component capture pages). */
export const DIFF_BACKGROUND = { red: 0x10, green: 0x10, blue: 0x10 } as const
/** Hot colour for changed pixels in the high-contrast diff and the pair header. */
const CHANGE_COLOUR = [255, 90, 0] as const
export const PAIR_LAYOUT = { headerHeight: 34, gap: 16, padding: 10, labelScale: 2, captionScale: 1 } as const

export interface ComparePngOptions {
	/** pixelmatch colour sensitivity (0 is exact, 1 matches everything); default 0.1. */
	threshold?: number
	/** Also count pixels whose source alpha differs even when their flattened colour is identical. */
	includeAlpha?: boolean
	/** Optional small scenario/viewport caption drawn next to the pair's BEFORE/AFTER labels. */
	caption?: string
}

/** Geometry of the labelled pair, exported so callers and tests can assert the layout without hard-coding it. */
export interface PairGeometry {
	width: number
	height: number
	headerHeight: number
	gap: number
	panelWidth: number
	imageHeight: number
	beforeX: number
	afterX: number
	imageY: number
}

// ---------------------------------------------------------------------------------------------------------------------
// Bitmap font: 5x7 glyphs for the label alphabet (A-Z, 0-9 and common punctuation). Unknown characters render blank.
// ---------------------------------------------------------------------------------------------------------------------

const FONT_WIDTH = 5
const FONT_HEIGHT = 7
const CHARACTER_ADVANCE = 6

// prettier-ignore
const FONT: Readonly<Record<string, readonly string[]>> = {
	A: [".###.", "#...#", "#...#", "#####", "#...#", "#...#", "#...#"],
	B: ["####.", "#...#", "#...#", "####.", "#...#", "#...#", "####."],
	C: [".###.", "#...#", "#....", "#....", "#....", "#...#", ".###."],
	D: ["####.", "#...#", "#...#", "#...#", "#...#", "#...#", "####."],
	E: ["#####", "#....", "#....", "####.", "#....", "#....", "#####"],
	F: ["#####", "#....", "#....", "####.", "#....", "#....", "#...."],
	G: [".###.", "#...#", "#....", "#.###", "#...#", "#...#", ".###."],
	H: ["#...#", "#...#", "#...#", "#####", "#...#", "#...#", "#...#"],
	I: ["#####", "..#..", "..#..", "..#..", "..#..", "..#..", "#####"],
	J: ["..###", "...#.", "...#.", "...#.", "...#.", "#..#.", ".##.."],
	K: ["#...#", "#..#.", "#.#..", "##...", "#.#..", "#..#.", "#...#"],
	L: ["#....", "#....", "#....", "#....", "#....", "#....", "#####"],
	M: ["#...#", "##.##", "#.#.#", "#.#.#", "#...#", "#...#", "#...#"],
	N: ["#...#", "##..#", "#.#.#", "#.#.#", "#..##", "#...#", "#...#"],
	O: [".###.", "#...#", "#...#", "#...#", "#...#", "#...#", ".###."],
	P: ["####.", "#...#", "#...#", "####.", "#....", "#....", "#...."],
	Q: [".###.", "#...#", "#...#", "#...#", "#.#.#", "#..#.", ".##.#"],
	R: ["####.", "#...#", "#...#", "####.", "#.#..", "#..#.", "#...#"],
	S: [".####", "#....", "#....", ".###.", "....#", "....#", "####."],
	T: ["#####", "..#..", "..#..", "..#..", "..#..", "..#..", "..#.."],
	U: ["#...#", "#...#", "#...#", "#...#", "#...#", "#...#", ".###."],
	V: ["#...#", "#...#", "#...#", "#...#", "#...#", ".#.#.", "..#.."],
	W: ["#...#", "#...#", "#...#", "#.#.#", "#.#.#", "##.##", "#...#"],
	X: ["#...#", "#...#", ".#.#.", "..#..", ".#.#.", "#...#", "#...#"],
	Y: ["#...#", "#...#", ".#.#.", "..#..", "..#..", "..#..", "..#.."],
	Z: ["#####", "....#", "...#.", "..#..", ".#...", "#....", "#####"],
	0: [".###.", "#...#", "#..##", "#.#.#", "##..#", "#...#", ".###."],
	1: ["..#..", ".##..", "..#..", "..#..", "..#..", "..#..", ".###."],
	2: [".###.", "#...#", "....#", "...#.", "..#..", ".#...", "#####"],
	3: ["####.", "....#", "....#", ".###.", "....#", "....#", "####."],
	4: ["...#.", "..##.", ".#.#.", "#..#.", "#####", "...#.", "...#."],
	5: ["#####", "#....", "####.", "....#", "....#", "#...#", ".###."],
	6: [".###.", "#....", "#....", "####.", "#...#", "#...#", ".###."],
	7: ["#####", "....#", "...#.", "..#..", ".#...", ".#...", ".#..."],
	8: [".###.", "#...#", "#...#", ".###.", "#...#", "#...#", ".###."],
	9: [".###.", "#...#", "#...#", ".####", "....#", "....#", ".###."],
	" ": [".....", ".....", ".....", ".....", ".....", ".....", "....."],
	".": [".....", ".....", ".....", ".....", ".....", ".##..", ".##.."],
	",": [".....", ".....", ".....", ".....", ".##..", ".##..", ".#..."],
	"-": [".....", ".....", ".....", "#####", ".....", ".....", "....."],
	"_": [".....", ".....", ".....", ".....", ".....", ".....", "#####"],
	"/": ["....#", "....#", "...#.", "..#..", ".#...", "#....", "#...."],
	":": [".....", ".##..", ".##..", ".....", ".##..", ".##..", "....."],
	"(": ["...#.", "..#..", ".#...", ".#...", ".#...", "..#..", "...#."],
	")": [".#...", "..#..", "...#.", "...#.", "...#.", "..#..", ".#..."],
	"|": ["..#..", "..#..", "..#..", "..#..", "..#..", "..#..", "..#.."],
}

const glyphFor = (character: string): readonly string[] => FONT[character] ?? FONT[" "]

/** Pixel width of a rendered label; the trailing inter-character gap is not included. */
export function textWidth(text: string, scale = 1): number {
	if (text.length === 0) return 0
	return (text.length * CHARACTER_ADVANCE - (CHARACTER_ADVANCE - FONT_WIDTH)) * scale
}

// ---------------------------------------------------------------------------------------------------------------------
// PNG helpers
// ---------------------------------------------------------------------------------------------------------------------

/** Encodes raw RGBA bytes as a PNG buffer. Throws a ReviewError when the dimensions and data do not agree. */
export async function encodePng(width: number, height: number, rgba: Buffer): Promise<Buffer> {
	if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) {
		throw new ReviewError(EXIT_INVALID, `invalid PNG dimensions: ${width}x${height}`)
	}
	if (rgba.length !== width * height * 4) {
		throw new ReviewError(
			EXIT_INVALID,
			`RGBA data is ${rgba.length} bytes, expected ${width * height * 4} for ${width}x${height}`,
		)
	}
	const png = new PNG({ width, height })
	png.data = rgba
	return PNG.sync.write(png)
}

interface DecodedPng {
	width: number
	height: number
	data: Buffer
}

async function decodePng(source: Buffer, label: string): Promise<DecodedPng> {
	if (!Buffer.isBuffer(source) || source.length === 0) {
		throw new ReviewError(EXIT_CORRUPT, `cannot decode ${label} PNG: empty or unreadable input`)
	}
	let decoded: PNG
	try {
		decoded = PNG.sync.read(source)
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error)
		throw new ReviewError(EXIT_CORRUPT, `cannot decode ${label} PNG: ${message.split("\n")[0]}`)
	}
	if (
		!Number.isInteger(decoded.width) ||
		!Number.isInteger(decoded.height) ||
		decoded.width <= 0 ||
		decoded.height <= 0
	) {
		throw new ReviewError(EXIT_CORRUPT, `${label} PNG has zero dimensions (${decoded.width}x${decoded.height})`)
	}
	if (decoded.data.length !== decoded.width * decoded.height * 4) {
		throw new ReviewError(
			EXIT_CORRUPT,
			`${label} PNG data is ${decoded.data.length} bytes, expected ${decoded.width * decoded.height * 4}`,
		)
	}
	return { width: decoded.width, height: decoded.height, data: Buffer.from(decoded.data) }
}

/** Writes a decoded image onto an opaque background at the top-left of a larger canvas. */
function compositeOntoBackground(image: DecodedPng, width: number, height: number): Buffer {
	const out = Buffer.alloc(width * height * 4)
	const { red: br, green: bg, blue: bb } = DIFF_BACKGROUND
	for (let y = 0; y < height; y++) {
		for (let x = 0; x < width; x++) {
			const outIndex = (y * width + x) * 4
			out[outIndex] = br
			out[outIndex + 1] = bg
			out[outIndex + 2] = bb
			out[outIndex + 3] = 255
			if (x >= image.width || y >= image.height) continue
			const sourceIndex = (y * image.width + x) * 4
			const alpha = image.data[sourceIndex + 3] / 255
			out[outIndex] = Math.round(image.data[sourceIndex] * alpha + br * (1 - alpha))
			out[outIndex + 1] = Math.round(image.data[sourceIndex + 1] * alpha + bg * (1 - alpha))
			out[outIndex + 2] = Math.round(image.data[sourceIndex + 2] * alpha + bb * (1 - alpha))
		}
	}
	return out
}

function setPixel(data: Buffer, width: number, height: number, x: number, y: number, colour: readonly number[]): void {
	if (x < 0 || y < 0 || x >= width || y >= height) return
	const index = (y * width + x) * 4
	data[index] = colour[0]
	data[index + 1] = colour[1]
	data[index + 2] = colour[2]
	data[index + 3] = colour.length > 3 ? colour[3] : 255
}

function fillRectangle(
	data: Buffer,
	width: number,
	height: number,
	x: number,
	y: number,
	w: number,
	h: number,
	colour: readonly number[],
): void {
	for (let dy = 0; dy < h; dy++) {
		for (let dx = 0; dx < w; dx++) setPixel(data, width, height, x + dx, y + dy, colour)
	}
}

function drawText(
	data: Buffer,
	width: number,
	height: number,
	text: string,
	x: number,
	y: number,
	scale: number,
	colour: readonly number[],
): void {
	const upper = text.toUpperCase()
	for (let characterIndex = 0; characterIndex < upper.length; characterIndex++) {
		const glyph = glyphFor(upper[characterIndex])
		const originX = x + characterIndex * CHARACTER_ADVANCE * scale
		for (let row = 0; row < FONT_HEIGHT; row++) {
			for (let column = 0; column < FONT_WIDTH; column++) {
				if (glyph[row][column] !== "#") continue
				fillRectangle(data, width, height, originX + column * scale, y + row * scale, scale, scale, colour)
			}
		}
	}
}

/** The exact geometry of the labelled pair for two images, so callers can predict the output size. */
export function pairGeometry(
	before: { width: number; height: number },
	after: { width: number; height: number },
	caption = "",
): PairGeometry {
	const { headerHeight, gap, padding, labelScale, captionScale } = PAIR_LAYOUT
	const labelRoom = Math.max(textWidth("BEFORE", labelScale), textWidth("AFTER", labelScale)) + 2 * padding
	const captionRoom = textWidth(caption, captionScale) + 2 * padding
	const panelWidth = Math.max(before.width, after.width, labelRoom, captionRoom)
	const imageHeight = Math.max(before.height, after.height)
	return {
		width: gap + 2 * panelWidth,
		height: headerHeight + imageHeight,
		headerHeight,
		gap,
		panelWidth,
		imageHeight,
		beforeX: 0,
		afterX: gap + panelWidth,
		imageY: headerHeight,
	}
}

interface PairComposition {
	width: number
	height: number
	data: Buffer
}

/** "BEFORE" left / "AFTER" right pair with the two already-padded images at the same scale (never stretched). */
function composePair(paddedBefore: DecodedPng, paddedAfter: DecodedPng, caption: string): PairComposition {
	const geometry = pairGeometry(paddedBefore, paddedAfter, caption)
	const { width, height } = geometry
	const data = Buffer.alloc(width * height * 4)
	fillRectangle(data, width, height, 0, 0, width, height, [0x08, 0x08, 0x08])
	const headerColour = [0x1e, 0x1e, 0x1e] as const
	const labelColour = [0xff, 0xff, 0xff] as const
	const captionColour = [0x9a, 0x9a, 0x9a] as const
	for (const [label, panelX] of [
		["BEFORE", geometry.beforeX],
		["AFTER", geometry.afterX],
	] as const) {
		fillRectangle(data, width, height, panelX, 0, geometry.panelWidth, geometry.headerHeight, headerColour)
		drawText(data, width, height, label, panelX + PAIR_LAYOUT.padding, 5, PAIR_LAYOUT.labelScale, labelColour)
		if (caption) {
			drawText(data, width, height, caption, panelX + PAIR_LAYOUT.padding, 22, PAIR_LAYOUT.captionScale, captionColour)
		}
	}
	for (let y = 0; y < paddedBefore.height; y++) {
		for (let x = 0; x < paddedBefore.width; x++) {
			const source = (y * paddedBefore.width + x) * 4
			setPixel(data, width, height, geometry.beforeX + x, geometry.imageY + y, [
				paddedBefore.data[source],
				paddedBefore.data[source + 1],
				paddedBefore.data[source + 2],
			])
		}
	}
	for (let y = 0; y < paddedAfter.height; y++) {
		for (let x = 0; x < paddedAfter.width; x++) {
			const source = (y * paddedAfter.width + x) * 4
			setPixel(data, width, height, geometry.afterX + x, geometry.imageY + y, [
				paddedAfter.data[source],
				paddedAfter.data[source + 1],
				paddedAfter.data[source + 2],
			])
		}
	}
	return { width, height, data }
}

const isAlphaChanged = (before: DecodedPng, after: DecodedPng, x: number, y: number, threshold: number): boolean => {
	const beforeAlpha = x < before.width && y < before.height ? before.data[(y * before.width + x) * 4 + 3] : 255
	const afterAlpha = x < after.width && y < after.height ? after.data[(y * after.width + x) * 4 + 3] : 255
	return Math.abs(beforeAlpha - afterAlpha) / 255 > threshold
}

// ---------------------------------------------------------------------------------------------------------------------
// Comparison
// ---------------------------------------------------------------------------------------------------------------------

/**
 * Compares two PNG buffers on an equal-scale, opaque-background padded canvas and returns the pixel statistics plus the
 * four PNGs the report embeds. Identical bytes short-circuit to a zero change with an empty (but valid) diff image.
 */
export async function comparePngs(before: Buffer, after: Buffer, options: ComparePngOptions = {}): Promise<PngDiff> {
	const threshold = options.threshold ?? 0.1
	if (!(threshold >= 0 && threshold <= 1)) {
		throw new ReviewError(EXIT_INVALID, `diff threshold must be between 0 and 1, got ${threshold}`)
	}
	const decodedBefore = await decodePng(before, "before")
	const decodedAfter = await decodePng(after, "after")
	const width = Math.max(decodedBefore.width, decodedAfter.width)
	const height = Math.max(decodedBefore.height, decodedAfter.height)
	const totalPixels = width * height
	const paddedBeforeData = compositeOntoBackground(decodedBefore, width, height)
	const paddedAfterData = compositeOntoBackground(decodedAfter, width, height)

	// First pass: the authoritative count of differing pixels at the configured sensitivity.
	const counted = pixelmatch(paddedBeforeData, paddedAfterData, null, width, height, { threshold })

	// Second pass: the same comparison rendered as a mask so changed pixels can be located for bounds and highlighting.
	const mask = Buffer.alloc(totalPixels * 4)
	pixelmatch(paddedBeforeData, paddedAfterData, mask, width, height, {
		threshold,
		diffMask: true,
		diffColor: [...CHANGE_COLOUR] as [number, number, number],
	})
	const changed = new Uint8Array(totalPixels)
	for (let index = 0; index < totalPixels; index++) changed[index] = mask[index * 4 + 3] === 255 ? 1 : 0
	if (options.includeAlpha) {
		for (let y = 0; y < height; y++) {
			for (let x = 0; x < width; x++) {
				if (!changed[y * width + x] && isAlphaChanged(decodedBefore, decodedAfter, x, y, threshold)) {
					changed[y * width + x] = 1
				}
			}
		}
	}
	let differentPixels = counted
	if (options.includeAlpha) {
		differentPixels = 0
		for (let index = 0; index < totalPixels; index++) differentPixels += changed[index]
	}
	let bounds: PngDiff["bounds"] = null
	if (differentPixels > 0) {
		let minX = width
		let minY = height
		let maxX = -1
		let maxY = -1
		for (let y = 0; y < height; y++) {
			for (let x = 0; x < width; x++) {
				if (!changed[y * width + x]) continue
				if (x < minX) minX = x
				if (x > maxX) maxX = x
				if (y < minY) minY = y
				if (y > maxY) maxY = y
			}
		}
		if (maxX >= 0) bounds = { x: minX, y: minY, width: maxX - minX + 1, height: maxY - minY + 1 }
	}

	// High-contrast diff: changed pixels in a hot colour over a dimmed, greyscale rendering of the unchanged canvas.
	const diffData = Buffer.alloc(totalPixels * 4)
	const unchangedColour = [0x18, 0x18, 0x18, 255] as const
	for (let index = 0; index < totalPixels; index++) {
		const offset = index * 4
		if (changed[index]) {
			diffData[offset] = CHANGE_COLOUR[0]
			diffData[offset + 1] = CHANGE_COLOUR[1]
			diffData[offset + 2] = CHANGE_COLOUR[2]
			diffData[offset + 3] = 255
			continue
		}
		const luminance =
			paddedBeforeData[offset] * 0.29889531 +
			paddedBeforeData[offset + 1] * 0.58662247 +
			paddedBeforeData[offset + 2] * 0.11448223
		const dimmed = Math.max(unchangedColour[0], Math.round(luminance * 0.22))
		diffData[offset] = dimmed
		diffData[offset + 1] = dimmed
		diffData[offset + 2] = dimmed
		diffData[offset + 3] = 255
	}

	const paddedBefore = { width, height, data: paddedBeforeData }
	const paddedAfter = { width, height, data: paddedAfterData }
	const pair = composePair(paddedBefore, paddedAfter, options.caption ?? "")
	const ratio = differentPixels / totalPixels
	return {
		before: { width: decodedBefore.width, height: decodedBefore.height },
		after: { width: decodedAfter.width, height: decodedAfter.height },
		width,
		height,
		differentPixels,
		totalPixels,
		ratio,
		percent: Math.round(ratio * 100 * 10_000) / 10_000,
		bounds,
		paddedBefore: await encodePng(width, height, paddedBeforeData),
		paddedAfter: await encodePng(width, height, paddedAfterData),
		diff: await encodePng(width, height, diffData),
		pair: await encodePng(pair.width, pair.height, pair.data),
	}
}
