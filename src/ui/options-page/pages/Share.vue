<script setup lang="ts">
import { sendMessage } from "webext-bridge/options"
import logoUrl from "@/assets/logo.png"
import { getAccount } from "@/utils/account"
import {
	SHARE_STYLES,
	SHARE_STYLE_NAMES,
	type ShareCard,
	type ShareImages,
	type ShareStyle,
	drawShareCard,
	loadShareFonts,
	readShareQuery,
} from "@/utils/share-card"

type TmdbImage = { file_path: string; iso_639_1: string | null; vote_average: number }
type TmdbDetails = {
	poster_path?: string | null
	backdrop_path?: string | null
	release_date?: string
	first_air_date?: string
	credits?: { crew?: Array<{ job: string; name: string }> }
	created_by?: Array<{ name: string }>
	images?: { backdrops?: TmdbImage[] }
}

const route = useRoute()
const request = readShareQuery(new URLSearchParams(route.query as Record<string, string>).toString())
const rating = ref(request?.rating || 4)
const name = ref("")
const review = ref("")
const style = ref<ShareStyle>("glow")
const details = ref<{ year: string; director: string } | null>(null)
const status = ref("")
const loading = ref(!!request)
const canvas = ref<HTMLCanvasElement>()
const thumbs = ref<HTMLCanvasElement[]>([])
const logo = new Image()
logo.src = logoUrl
const images: ShareImages = { poster: null, still: null, logo }
const date = new Date().toLocaleDateString(undefined, { day: "numeric", month: "short" })

// TMDb's images allow any origin, so the canvas can still be copied once they're drawn on it
function loadImage(path: string | null | undefined, size: string) {
	if (!path) return Promise.resolve(null)
	const image = new Image()
	image.crossOrigin = "anonymous"
	image.src = `https://image.tmdb.org/t/p/${size}${path}`
	return image.decode().then(
		() => image,
		() => null,
	)
}

async function load() {
	if (!request) return
	const [account, stored, found] = await Promise.all([
		getAccount(),
		browser.storage.local.get("shareName"),
		sendMessage(
			"fetch",
			{
				url: `https://api.themoviedb.org/3/${request.mediaType}/${request.id}?append_to_response=credits,images&include_image_language=null,en`,
				type: "tmdb",
			},
			"background",
		),
		loadShareFonts(),
		logo.decode(),
	])
	name.value = (stored.shareName as string | undefined) || account.letterboxdUsername || "Me"
	const film = (found && typeof found === "object" && !("error" in found) ? found : {}) as TmdbDetails
	// a still without words on it, the most liked first
	const still = (film.images?.backdrops ?? [])
		.filter((image) => !image.iso_639_1)
		.sort((a, b) => b.vote_average - a.vote_average)[0]?.file_path
	;[images.poster, images.still] = await Promise.all([
		loadImage(film.poster_path, "w780"),
		loadImage(still ?? film.backdrop_path, "w1280"),
	])
	details.value = {
		year: (film.release_date || film.first_air_date || "").slice(0, 4),
		director: film.credits?.crew?.find((person) => person.job === "Director")?.name ?? film.created_by?.[0]?.name ?? "",
	}
	loading.value = false
}
load()

const card = computed<ShareCard | null>(() =>
	request && details.value
		? { ...request, ...details.value, rating: rating.value, name: name.value || "Me", review: review.value, date }
		: null,
)

watch([card, style, canvas], () => {
	if (card.value && canvas.value) drawShareCard(canvas.value, card.value, images, style.value)
	status.value = ""
})
watch(
	[card, thumbs],
	() => {
		if (card.value)
			thumbs.value.forEach((thumb, index) => drawShareCard(thumb, card.value!, images, SHARE_STYLES[index]))
	},
	{ flush: "post" },
)
watch(name, (value) => browser.storage.local.set({ shareName: value }))

const fileName = computed(() => `${request?.title.replace(/[^\w]+/g, "-").toLowerCase() ?? "rating"}-streambuddy.png`)
const toBlob = () =>
	new Promise<Blob>((resolve, reject) =>
		canvas.value?.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("No image"))), "image/png"),
	)
async function save() {
	const url = URL.createObjectURL(await toBlob())
	const link = Object.assign(document.createElement("a"), { href: url, download: fileName.value })
	link.click()
	setTimeout(() => URL.revokeObjectURL(url), 1000)
}
async function copy() {
	try {
		await navigator.clipboard.write([new ClipboardItem({ "image/png": toBlob() })])
		status.value = "Copied. Paste it into a story or a chat."
	} catch {
		status.value = "This browser won't copy images from here. Save it instead."
	}
}
</script>

<template>
	<div class="sb-share">
		<p
			v-if="!request"
			class="description"
			role="status"
		>
			Open this from the card at a film's credits to make an image of your rating.
		</p>
		<p
			v-else-if="loading"
			class="description"
			role="status"
		>
			Getting the poster for {{ request.title }}…
		</p>
		<template v-else>
			<canvas
				ref="canvas"
				class="sb-share-preview"
				role="img"
				:aria-label="`${SHARE_STYLE_NAMES[style]} image of your rating of ${request.title}`"
			/>
			<div class="sb-share-controls">
				<h1>Share your rating</h1>
				<p class="description">
					A story-sized image of {{ request.title }}, made on this computer. Nothing is uploaded: copy or save it and
					share it where you like.
				</p>
				<div
					class="sb-share-styles"
					role="radiogroup"
					aria-label="Style"
				>
					<button
						v-for="option in SHARE_STYLES"
						:key="option"
						type="button"
						role="radio"
						:aria-checked="style === option"
						:class="{ 'is-active': style === option }"
						@click="style = option"
					>
						<canvas
							ref="thumbs"
							aria-hidden="true"
						/>
						<span>{{ SHARE_STYLE_NAMES[option] }}</span>
					</button>
				</div>
				<label class="sb-share-field">
					<span>Your rating · {{ rating }} stars</span>
					<input
						v-model.number="rating"
						type="range"
						min="0.5"
						max="5"
						step="0.5"
					/>
				</label>
				<label class="sb-share-field">
					<span>Your name on it</span>
					<input
						v-model="name"
						type="text"
						maxlength="24"
					/>
				</label>
				<label class="sb-share-field">
					<span>A line about it (shows on Subtitle)</span>
					<input
						v-model="review"
						type="text"
						maxlength="80"
						placeholder="Optional"
					/>
				</label>
				<div class="sb-share-actions">
					<button
						type="button"
						class="is-primary"
						@click="copy"
					>
						Copy image
					</button>
					<button
						type="button"
						@click="save"
					>
						Save image
					</button>
				</div>
				<p
					class="sb-share-status"
					role="status"
				>
					{{ status }}
				</p>
				<p class="sb-share-credit">Poster and still from TMDb.</p>
			</div>
		</template>
	</div>
</template>

<style scoped>
.sb-share {
	display: flex;
	flex-wrap: wrap;
	gap: 40px;
	align-items: flex-start;
	padding: 32px;
}
.sb-share-preview {
	display: block;
	flex: none;
	width: min(100%, 405px);
	aspect-ratio: 9 / 16;
	border-radius: 22px;
	box-shadow: var(--sb-shadow-float);
}
.sb-share-controls {
	flex: 1 1 340px;
	max-width: 520px;
}
.sb-share-controls h1 {
	margin: 0 0 6px;
}
.sb-share-styles {
	display: grid;
	grid-template-columns: repeat(3, minmax(0, 1fr));
	gap: 10px;
	margin: 20px 0;
}
.sb-share-styles button {
	display: flex;
	flex-direction: column;
	align-items: center;
	gap: 6px;
	padding: 8px;
	border: 1px solid var(--sb-line-raised);
	border-radius: var(--sb-radius-xl);
	background: var(--sb-surface);
	color: var(--sb-text-muted);
	font: inherit;
	font-size: 12px;
	font-weight: 600;
	cursor: pointer;
}
.sb-share-styles button:hover {
	background: var(--sb-surface-hover);
}
.sb-share-styles button.is-active {
	background: var(--sb-selected);
	border-color: var(--sb-line-active);
	color: var(--sb-text);
}
.sb-share-styles canvas {
	width: 64px;
	aspect-ratio: 9 / 16;
	border-radius: 6px;
}
.sb-share-field {
	display: flex;
	flex-direction: column;
	gap: 6px;
	margin-bottom: 14px;
	font-size: 13px;
	color: var(--sb-text-muted);
}
.sb-share-field input[type="text"] {
	padding: 8px 12px;
	border: 1px solid var(--sb-line-field);
	border-radius: var(--sb-radius-md);
	background: var(--sb-field);
	color: var(--sb-text);
	font: inherit;
	font-size: 14px;
}
.sb-share-field input[type="range"] {
	accent-color: var(--sb-accent);
}
.sb-share-actions {
	display: flex;
	gap: 8px;
	margin-top: 8px;
}
.sb-share-actions button {
	padding: 9px 18px;
	border: 1px solid var(--sb-line-raised);
	border-radius: var(--sb-radius-pill);
	background: var(--sb-surface);
	color: var(--sb-text);
	font: inherit;
	font-size: 14px;
	font-weight: 700;
	cursor: pointer;
}
.sb-share-actions button.is-primary {
	border-color: transparent;
	background: var(--sb-accent);
	color: var(--sb-text-on-accent);
}
.sb-share-status,
.sb-share-credit {
	color: var(--sb-text-muted);
	font-size: 13px;
}
</style>
