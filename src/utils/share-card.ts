// "Share my rating": a 1080×1920 phone-story image of a film you've rated, drawn on a canvas in the browser from the
// film's TMDb poster and still. Nothing is uploaded; the person copies or saves the image and decides where it goes.
import { friendColors, font, shareCard as C } from "@/design/tokens"

export const STORY_WIDTH = 1080
export const STORY_HEIGHT = 1920
export const SHARE_STYLES = ["glow", "subtitle", "field", "print", "circle", "glass"] as const
export type ShareStyle = (typeof SHARE_STYLES)[number]
export const SHARE_STYLE_NAMES: Record<ShareStyle, string> = {
	glow: "Poster glow",
	subtitle: "Subtitle",
	field: "Colour field",
	print: "Gallery print",
	circle: "Friends circle",
	glass: "Smoked glass",
}

export type ShareFriend = { name: string; rating: number }
// what the credits card knows about the film, carried to the share page in its address
export type ShareRequest = {
	id: number
	mediaType: string
	title: string
	rating?: number
	service?: string
	letterboxd?: number
	friendsRating?: number
	friends: ShareFriend[]
}
export type ShareCard = ShareRequest & {
	rating: number
	name: string
	review: string
	year: string
	director: string
	date: string
}
export type ShareImages = { poster: HTMLImageElement | null; still: HTMLImageElement | null; logo: CanvasImageSource }

const SANS = `"Helvetica Neue", Helvetica, Arial, sans-serif`
const W = STORY_WIDTH
const H = STORY_HEIGHT
const PAD = 86
const CLAY = C.star
const POPCORN = C.text
const STONE = C.muted
const SAND = C.soft

export function shareQuery(request: ShareRequest) {
	return new URLSearchParams({ film: JSON.stringify(request) }).toString()
}
export function readShareQuery(query: string): ShareRequest | null {
	try {
		const parsed = JSON.parse(new URLSearchParams(query).get("film") ?? "") as ShareRequest
		return typeof parsed.id === "number" && typeof parsed.title === "string"
			? { ...parsed, friends: Array.isArray(parsed.friends) ? parsed.friends : [] }
			: null
	} catch {
		return null
	}
}

export function friendColor(name: string) {
	const hash = [...name].reduce((sum, char) => sum + char.charCodeAt(0), 0)
	return friendColors[hash % friendColors.length]
}

const WORDS = ["No", "One", "Two", "Three", "Four", "Five"]
// 4.5 -> "Four and a half stars."
export function starWords(rating: number) {
	const full = Math.floor(rating)
	const half = rating - full >= 0.5
	if (!full) return "Half a star."
	return `${WORDS[full]}${half ? " and a half" : ""} star${full === 1 && !half ? "" : "s"}.`
}

// the friends who gave the same rating as you, for "You and Sam agree"
export function agreeLine(card: ShareCard) {
	const same = card.friends.filter((friend) => friend.rating === card.rating).map((friend) => friend.name)
	if (same.length === 1) return `You and ${same[0]} agree`
	if (same.length > 1) return `You, ${same[0]} and ${same.length - 1} more agree`
	return card.friendsRating ? `Friends average ${card.friendsRating.toFixed(1)}` : ""
}

// one line under a design: friends if any rated it, else the Letterboxd average
function friendsLine(card: ShareCard) {
	if (card.friendsRating) return `Friends ${card.friendsRating.toFixed(1)}`
	return card.letterboxd ? `Letterboxd ${card.letterboxd.toFixed(1)}` : ""
}

// The poster's strongest colour, for the colour field: the most common saturated hue, weighted towards bright pixels
export function posterHue(image: HTMLImageElement | null): { h: number; s: number } {
	if (!image) return { h: 20, s: 0.7 }
	const canvas = document.createElement("canvas")
	canvas.width = 30
	canvas.height = 45
	const ctx = canvas.getContext("2d", { willReadFrequently: true })
	if (!ctx) return { h: 20, s: 0.7 }
	ctx.drawImage(image, 0, 0, 30, 45)
	const pixels = ctx.getImageData(0, 0, 30, 45).data
	const buckets = Array.from({ length: 24 }, () => ({ weight: 0, s: 0 }))
	for (let i = 0; i < pixels.length; i += 4) {
		const [r, g, b] = [pixels[i] / 255, pixels[i + 1] / 255, pixels[i + 2] / 255]
		const max = Math.max(r, g, b)
		const min = Math.min(r, g, b)
		const s = max ? (max - min) / max : 0
		if (s < 0.25 || max < 0.2) continue
		const h =
			max === r ? ((g - b) / (max - min)) % 6 : max === g ? (b - r) / (max - min) + 2 : (r - g) / (max - min) + 4
		const bucket = buckets[Math.floor((((h * 60 + 360) % 360) / 360) * 24)]
		bucket.weight += s * max
		bucket.s += s
	}
	const best = buckets.reduce((top, bucket, index) => (bucket.weight > buckets[top].weight ? index : top), 0)
	if (!buckets[best].weight) return { h: 20, s: 0.15 }
	return { h: best * 15 + 7, s: Math.min(1, buckets[best].s / (buckets[best].weight / 0.7)) }
}

// ---------- drawing helpers ----------

function setFont(ctx: CanvasRenderingContext2D, size: number, weight = 400, family: string = font.ui) {
	ctx.font = `${weight} ${size}px ${family}`
}
function text(
	ctx: CanvasRenderingContext2D,
	value: string,
	x: number,
	y: number,
	size: number,
	weight: number,
	fill: string,
	align: CanvasTextAlign = "left",
	spacing = 0,
) {
	setFont(ctx, size, weight)
	ctx.fillStyle = fill
	ctx.textAlign = align
	ctx.letterSpacing = `${spacing * size}px`
	ctx.fillText(value, x, y)
	const width = ctx.measureText(value).width
	ctx.letterSpacing = "0px"
	return width
}
// words wrapped to maxWidth, at most maxLines (the last ends in an ellipsis if cut)
function wrap(ctx: CanvasRenderingContext2D, value: string, maxWidth: number, maxLines: number) {
	const lines: string[] = []
	let line = ""
	for (const word of value.split(/\s+/)) {
		const next = line ? `${line} ${word}` : word
		if (ctx.measureText(next).width <= maxWidth || !line) line = next
		else {
			lines.push(line)
			line = word
		}
	}
	if (line) lines.push(line)
	if (lines.length > maxLines) {
		lines.length = maxLines
		lines[maxLines - 1] = `${lines[maxLines - 1].replace(/\s+\S*$/, "")}…`
	}
	return lines
}
// the biggest size up to size at which the title fits two lines of maxWidth
function fitTitle(ctx: CanvasRenderingContext2D, value: string, size: number, maxWidth: number) {
	let lines: string[] = []
	for (; size > 40; size -= 4) {
		setFont(ctx, size, 800)
		ctx.letterSpacing = `${-0.045 * size}px`
		lines = wrap(ctx, value, maxWidth, 2)
		if (lines.every((line) => ctx.measureText(line).width <= maxWidth) && !lines.at(-1)?.endsWith("…")) break
	}
	ctx.letterSpacing = "0px"
	return { lines, size, lineHeight: size * 0.98 }
}
// a title as big as fits, its last line's baseline at bottom; returns where its first line's capitals start
function title(
	ctx: CanvasRenderingContext2D,
	value: string,
	x: number,
	bottom: number,
	size: number,
	fill: string,
	maxWidth: number,
	align: CanvasTextAlign = "left",
) {
	const fit = fitTitle(ctx, value, size, maxWidth)
	setFont(ctx, fit.size, 800)
	ctx.letterSpacing = `${-0.045 * fit.size}px`
	ctx.fillStyle = fill
	ctx.textAlign = align
	fit.lines.forEach((line, index) => ctx.fillText(line, x, bottom - (fit.lines.length - 1 - index) * fit.lineHeight))
	ctx.letterSpacing = "0px"
	return { top: bottom - fit.size * 0.8 - (fit.lines.length - 1) * fit.lineHeight, size: fit.size }
}

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
	ctx.beginPath()
	ctx.roundRect(x, y, w, h, r)
}
// the image cropped to fill the box, with its focus (0-1 across and down) kept in view
function cover(
	ctx: CanvasRenderingContext2D,
	image: CanvasImageSource & { width: number; height: number },
	x: number,
	y: number,
	w: number,
	h: number,
	focusX = 0.5,
	focusY = 0.5,
) {
	const scale = Math.max(w / image.width, h / image.height)
	const sw = w / scale
	const sh = h / scale
	ctx.drawImage(image, (image.width - sw) * focusX, (image.height - sh) * focusY, sw, sh, x, y, w, h)
}
// a soft blur that works in every browser: the image drawn tiny and scaled back up
function blurred(image: HTMLImageElement, amount = 14) {
	const small = document.createElement("canvas")
	small.width = Math.max(2, Math.round(image.width / amount / 8))
	small.height = Math.max(2, Math.round(image.height / amount / 8))
	const ctx = small.getContext("2d")
	if (ctx) {
		ctx.imageSmoothingQuality = "high"
		ctx.drawImage(image, 0, 0, small.width, small.height)
	}
	return small
}

const STAR = new Path2D("M12 2.2l2.9 6.2 6.8.8-5 4.7 1.3 6.7L12 17.3l-6 3.3 1.3-6.7-5-4.7 6.8-.8z")
function stars(
	ctx: CanvasRenderingContext2D,
	rating: number,
	x: number,
	y: number,
	size: number,
	gap: number,
	fill = CLAY,
	empty = C.starEmpty,
	align: "left" | "center" | "right" = "left",
) {
	const total = 5 * size + 4 * gap
	const start = align === "center" ? x - total / 2 : align === "right" ? x - total : x
	for (let i = 0; i < 5; i++) {
		ctx.save()
		ctx.translate(start + i * (size + gap), y)
		ctx.scale(size / 24, size / 24)
		ctx.fillStyle = empty
		ctx.fill(STAR)
		const filled = Math.min(1, Math.max(0, rating - i))
		if (filled > 0) {
			ctx.beginPath()
			ctx.rect(0, 0, 24 * (filled >= 1 ? 1 : 0.5), 24)
			ctx.clip()
			ctx.fillStyle = fill
			ctx.fill(STAR)
		}
		ctx.restore()
	}
	return total
}
function face(ctx: CanvasRenderingContext2D, name: string, cx: number, cy: number, size: number, ring?: string) {
	if (ring) {
		ctx.beginPath()
		ctx.arc(cx, cy, size / 2 + size * 0.08, 0, Math.PI * 2)
		ctx.fillStyle = ring
		ctx.fill()
	}
	ctx.beginPath()
	ctx.arc(cx, cy, size / 2, 0, Math.PI * 2)
	ctx.fillStyle = friendColor(name)
	ctx.fill()
	ctx.textBaseline = "middle"
	text(ctx, name.slice(0, 1).toUpperCase(), cx, cy + size * 0.03, size * 0.42, 800, C.ink, "center")
	ctx.textBaseline = "alphabetic"
}
// the logo and name; align says which side of x it sits
function brand(
	ctx: CanvasRenderingContext2D,
	logo: CanvasImageSource,
	x: number,
	y: number,
	fill: string,
	align: "left" | "center" | "right" = "left",
) {
	const size = 54
	setFont(ctx, 37, 800)
	ctx.letterSpacing = "-0.7px"
	const width = size + 17 + ctx.measureText("streamBuddy").width
	ctx.letterSpacing = "0px"
	const left = align === "center" ? x - width / 2 : align === "right" ? x - width : x
	ctx.save()
	roundRect(ctx, left, y - size + 8, size, size, 13)
	ctx.clip()
	ctx.drawImage(logo, left, y - size + 8, size, size)
	ctx.restore()
	text(ctx, "streamBuddy", left + size + 17, y, 37, 800, fill, "left", -0.02)
}

// ---------- the six designs ----------

function drawGlow(ctx: CanvasRenderingContext2D, card: ShareCard, { poster, logo }: ShareImages) {
	ctx.fillStyle = C.glowBg
	ctx.fillRect(0, 0, W, H)
	if (poster) {
		ctx.save()
		ctx.filter = "saturate(1.4)"
		cover(ctx, blurred(poster, 10), -W * 0.2, -H * 0.2, W * 1.4, H * 1.4)
		ctx.restore()
		ctx.fillStyle = C.glowDim
		ctx.fillRect(0, 0, W, H)
	}
	brand(ctx, logo, W / 2, 140, POPCORN, "center")
	const pw = 713
	const ph = pw * 1.5
	const px = (W - pw) / 2
	const py = 215
	ctx.save()
	ctx.shadowColor = C.shadow
	ctx.shadowBlur = 130
	ctx.shadowOffsetY = 64
	roundRect(ctx, px, py, pw, ph, 26)
	ctx.fillStyle = C.black
	ctx.fill()
	ctx.restore()
	ctx.save()
	roundRect(ctx, px, py, pw, ph, 26)
	ctx.clip()
	if (poster) cover(ctx, poster, px, py, pw, ph)
	ctx.restore()
	stars(ctx, card.rating, W / 2, py + ph + 86, 80, 11, CLAY, C.starEmpty, "center")
	const meta = [card.title, card.year, card.director].filter(Boolean).join(" · ")
	setFont(ctx, 39, 500)
	text(ctx, wrap(ctx, meta, W - 2 * PAD, 1)[0], W / 2, py + ph + 86 + 80 + 64, 39, 500, C.textFaded, "center")
	footer(ctx, card, C.textFaded, C.glowBg)
}
// the bottom line of the glow: the friend who agrees, or the average, with the date
function footer(ctx: CanvasRenderingContext2D, card: ShareCard, fill: string, ring: string) {
	const y = H - 80
	const agree = card.friends.find((friend) => friend.rating === card.rating)
	let x = PAD
	if (agree) {
		face(ctx, agree.name, x + 32, y - 13, 64, ring)
		x += 64 + 22
	}
	const line = agree
		? `${agree.name} gave it ${formatStars(card.rating)} too`
		: friendsLine(card) || `${card.name} on ${card.service ?? "streamBuddy"}`
	text(ctx, line, x, y, 36, 500, fill)
	text(ctx, card.date, W - PAD, y, 36, 500, fill, "right")
}
const formatStars = (rating: number) => (Number.isInteger(rating) ? `${rating}` : rating.toFixed(1))

function drawSubtitle(ctx: CanvasRenderingContext2D, card: ShareCard, { poster, still, logo }: ShareImages) {
	ctx.fillStyle = C.subtitleBg
	ctx.fillRect(0, 0, W, H)
	title(ctx, card.title, PAD, 190, 76, POPCORN, W - 2 * PAD)
	text(ctx, [card.year, card.director].filter(Boolean).join(" · "), PAD, 250, 36, 500, STONE)
	const fy = Math.round(H * 0.31)
	const fh = Math.round((W * 9.6) / 16)
	const frame = still ?? poster
	if (frame) cover(ctx, frame, 0, fy, W, fh, 0.5, still ? 0.5 : 0.3)
	// the review as the film's own subtitle
	const line = card.review.trim() ? `“${card.review.trim()}”` : starWords(card.rating)
	setFont(ctx, 48, 600, SANS)
	const lines = wrap(ctx, line, W - 2 * 65, 2)
	ctx.save()
	ctx.shadowColor = C.subtitleShadow
	ctx.shadowBlur = 10
	ctx.shadowOffsetY = 4
	ctx.lineJoin = "round"
	lines.forEach((value, index) => {
		const y = fy + fh - 54 - (lines.length - 1 - index) * 64
		setFont(ctx, 48, 600, SANS)
		ctx.textAlign = "center"
		ctx.lineWidth = 5
		ctx.strokeStyle = C.subtitleOutline
		ctx.strokeText(value, W / 2, y)
		ctx.fillStyle = C.white
		ctx.fillText(value, W / 2, y)
	})
	ctx.restore()
	stars(ctx, card.rating, W / 2, fy + fh + 110, 72, 16, CLAY, C.starEmpty, "center")
	const who = card.friendsRating ? `${card.name} · friends average ${card.friendsRating.toFixed(1)}` : card.name
	text(ctx, who, PAD, H - 86, 36, 500, STONE)
	brand(ctx, logo, W - PAD, H - 86, POPCORN, "right")
}

function drawField(ctx: CanvasRenderingContext2D, card: ShareCard, { poster, logo }: ShareImages) {
	const { h, s } = posterHue(poster)
	const sat = Math.round(Math.max(0.35, s) * 100)
	const bg = `hsl(${h} ${Math.min(sat, 55)}% 15%)`
	const accent = `hsl(${h} ${Math.max(sat, 70)}% 58%)`
	const ink = `hsl(${h} 70% 91%)`
	const quiet = `hsla(${h} 70% 91% / 0.65)`
	ctx.fillStyle = bg
	ctx.fillRect(0, 0, W, H)
	const pw = 540
	const ph = pw * 1.5
	ctx.save()
	ctx.shadowColor = C.shadowSoft
	ctx.shadowBlur = 100
	ctx.shadowOffsetY = 40
	roundRect(ctx, PAD, 97, pw, ph, 17)
	ctx.fillStyle = C.black
	ctx.fill()
	ctx.restore()
	ctx.save()
	roundRect(ctx, PAD, 97, pw, ph, 17)
	ctx.clip()
	if (poster) cover(ctx, poster, PAD, 97, pw, ph)
	ctx.restore()
	text(ctx, "Watched", W - PAD, 150, 45, 800, ink, "right")
	text(ctx, card.date, W - PAD, 200, 36, 400, quiet, "right")
	if (card.service) text(ctx, `on ${card.service}`, W - PAD, 246, 36, 400, quiet, "right")
	// from the bottom up
	const footY = H - 86
	text(ctx, `${card.name}'s rating`, PAD, footY, 36, 500, quiet)
	brand(ctx, logo, W - PAD, footY, ink, "right")
	ctx.fillStyle = `hsla(${h} ${Math.max(sat, 70)}% 58% / 0.25)`
	ctx.fillRect(PAD, footY - 80, W - 2 * PAD, 3)
	const metaY = footY - 150
	text(ctx, [friendsLine(card), card.year].filter(Boolean).join(" · "), PAD, metaY, 38, 500, quiet)
	const heading = title(ctx, card.title, PAD, metaY - 66, 86, ink, W - 2 * PAD)
	const numberY = heading.top - 70
	const number = formatStars(card.rating)
	const width = text(ctx, number, PAD, numberY, 335, 800, accent, "left", -0.08)
	text(ctx, "/5", PAD + width + 10, numberY, 141, 800, `hsla(${h} ${Math.max(sat, 70)}% 58% / 0.55)`, "left", -0.04)
}

function drawPrint(ctx: CanvasRenderingContext2D, card: ShareCard, { poster, logo }: ShareImages) {
	ctx.fillStyle = C.paper
	ctx.fillRect(0, 0, W, H)
	brand(ctx, logo, W / 2, 150, C.ink, "center")
	const pw = 626
	const ph = pw * 1.5
	const mat = { w: pw + 74, h: ph + 37 + 130 }
	const cx = W / 2
	const top = 250
	ctx.save()
	ctx.translate(cx, top + mat.h / 2)
	ctx.rotate((-2.2 * Math.PI) / 180)
	ctx.shadowColor = C.paperShadow
	ctx.shadowBlur = 150
	ctx.shadowOffsetY = 64
	ctx.fillStyle = C.white
	ctx.fillRect(-mat.w / 2, -mat.h / 2, mat.w, mat.h)
	ctx.shadowColor = "transparent"
	if (poster) cover(ctx, poster, -pw / 2, -mat.h / 2 + 37, pw, ph)
	stars(ctx, card.rating, 0, mat.h / 2 - 102, 60, 14, C.paperStar, C.paperStarEmpty, "center")
	ctx.restore()
	const ty = top + mat.h + 170
	title(ctx, card.title, cx, ty, 80, C.ink, W - 2 * PAD, "center")
	text(
		ctx,
		[`Watched ${card.date}`, card.service].filter(Boolean).join(" · "),
		cx,
		ty + 64,
		38,
		500,
		C.paperMuted,
		"center",
	)
	const others = card.friends.slice(0, 3)
	const footY = H - 86
	if (others.length) {
		const names = others.map((friend) => friend.name)
		const who = names.length === 1 ? names[0] : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`
		text(ctx, `${who} rated it too`, PAD, footY, 36, 500, C.paperMuted)
		others
			.slice()
			.reverse()
			.forEach((friend, index) => face(ctx, friend.name, W - PAD - 32 - index * 48, footY - 13, 64, C.paper))
	} else {
		text(ctx, friendsLine(card) || card.name, PAD, footY, 36, 500, C.paperMuted)
		text(ctx, card.name, W - PAD, footY, 36, 700, C.ink, "right")
	}
}

function drawCircle(ctx: CanvasRenderingContext2D, card: ShareCard, { poster, still, logo }: ShareImages) {
	ctx.fillStyle = C.circleBg
	ctx.fillRect(0, 0, W, H)
	const heroH = Math.round(H * 0.66)
	const hero = still ?? poster
	if (hero) cover(ctx, hero, 0, 0, W, heroH, still ? 0.3 : 0.5, 0.35)
	const fade = ctx.createLinearGradient(0, 0, 0, heroH)
	fade.addColorStop(0, C.circleFadeTop)
	fade.addColorStop(0.18, C.circleFadeClear)
	fade.addColorStop(0.45, C.circleFadeClear)
	fade.addColorStop(0.8, C.circleFadeLow)
	fade.addColorStop(1, C.circleBg)
	ctx.fillStyle = fade
	ctx.fillRect(0, 0, W, heroH + 1)
	brand(ctx, logo, PAD, 140, POPCORN)
	const footY = H - 86
	text(ctx, friendsLine(card), PAD, footY, 36, 500, STONE)
	if (card.service) text(ctx, `On ${card.service}`, W - PAD, footY, 36, 500, STONE, "right")
	const people = [{ name: card.name, rating: card.rating, you: true }, ...card.friends.slice(0, 3)]
	const size = 140
	const step = size + 65 - 27
	const ringY = footY - 250
	people.forEach((person, index) => {
		const cx = PAD + size / 2 + index * step
		face(ctx, person.name, cx, ringY, size, "you" in person ? POPCORN : C.circleBg)
		if ("you" in person) {
			ctx.beginPath()
			ctx.arc(cx, ringY, size / 2 + 4, 0, Math.PI * 2)
			ctx.strokeStyle = C.circleBg
			ctx.lineWidth = 8
			ctx.stroke()
		}
		text(ctx, person.rating.toFixed(1), cx, ringY + size / 2 + 64, 50, 800, POPCORN, "center", -0.03)
		text(ctx, "you" in person ? "You" : person.name, cx, ringY + size / 2 + 108, 31, 500, STONE, "center")
	})
	const meta = [card.year, agreeLine(card)].filter(Boolean).join(" · ")
	text(ctx, meta, PAD, ringY - size / 2 - 64, 38, 500, STONE)
	title(ctx, card.title, PAD, ringY - size / 2 - 134, 97, POPCORN, W - 2 * PAD)
}

function drawGlass(ctx: CanvasRenderingContext2D, card: ShareCard, { poster, logo }: ShareImages) {
	ctx.fillStyle = C.ink
	ctx.fillRect(0, 0, W, H)
	if (poster) cover(ctx, poster, 0, 0, W, H)
	const pill = (label: string, x: number, align: "left" | "right") => {
		setFont(ctx, 33, 700)
		const w = ctx.measureText(label).width + 64
		const left = align === "left" ? x : x - w
		roundRect(ctx, left, 65, w, 74, 37)
		ctx.fillStyle = C.glassPill
		ctx.fill()
		ctx.strokeStyle = C.glassPillEdge
		ctx.lineWidth = 2
		ctx.stroke()
		text(ctx, label, left + 32, 114, 33, 700, POPCORN)
	}
	pill("Just watched", 65, "left")
	if (card.service) pill(card.service, W - 65, "right")
	const friends = card.friends.slice(0, 2)
	const fit = fitTitle(ctx, card.title, 73, W - 228)
	const extra = (fit.lines.length - 1) * fit.lineHeight
	const cardH = 520 + friends.length * 74 + extra
	const x = 54
	const y = H - 54 - cardH
	const w = W - 108
	ctx.save()
	roundRect(ctx, x, y, w, cardH, 65)
	ctx.clip()
	if (poster) cover(ctx, blurred(poster, 6), 0, 0, W, H)
	ctx.fillStyle = C.glassCard
	ctx.fillRect(x, y, w, cardH)
	ctx.restore()
	roundRect(ctx, x, y, w, cardH, 65)
	ctx.strokeStyle = C.glassEdge
	ctx.lineWidth = 3
	ctx.stroke()
	const left = x + 60
	const right = x + w - 60
	title(ctx, card.title, left, y + 124 + extra, 73, POPCORN, w - 120)
	const metaY = y + 186 + extra
	text(ctx, [card.year, card.director].filter(Boolean).join(" · "), left, metaY, 36, 500, SAND)
	const rowY = metaY + 44
	roundRect(ctx, left - 20, rowY, w - 80, 118, 39)
	ctx.fillStyle = C.glassRow
	ctx.fill()
	text(ctx, card.name, left + 20, rowY + 72, 39, 700, POPCORN)
	stars(ctx, card.rating, right - 20, rowY + 30, 58, 12, CLAY, C.starEmpty, "right")
	friends.forEach((friend, index) => {
		const fy = rowY + 118 + 60 + index * 74
		face(ctx, friend.name, left + 31, fy - 12, 62)
		text(ctx, friend.name, left + 82, fy, 38, 500, POPCORN)
		stars(ctx, friend.rating, right - 20, fy - 32, 41, 10, CLAY, C.starEmpty, "right")
	})
	const footY = y + cardH - 56
	text(ctx, card.letterboxd ? `Letterboxd ${card.letterboxd.toFixed(1)}` : card.date, left, footY, 33, 500, SAND)
	brand(ctx, logo, right, footY, POPCORN, "right")
}

const DRAW: Record<ShareStyle, (ctx: CanvasRenderingContext2D, card: ShareCard, images: ShareImages) => void> = {
	glow: drawGlow,
	subtitle: drawSubtitle,
	field: drawField,
	print: drawPrint,
	circle: drawCircle,
	glass: drawGlass,
}

export async function loadShareFonts() {
	await Promise.all([400, 500, 600, 700, 800].map((weight) => document.fonts.load(`${weight} 40px ${font.ui}`)))
}

export function drawShareCard(canvas: HTMLCanvasElement, card: ShareCard, images: ShareImages, style: ShareStyle) {
	canvas.width = W
	canvas.height = H
	const ctx = canvas.getContext("2d")
	if (!ctx) return
	ctx.textBaseline = "alphabetic"
	DRAW[style](ctx, card, images)
}
