<script setup lang="ts">
import { settings } from "@/stores/settings"
import { ROTTEN_TOMATOES_ORIGIN } from "@/utils/rating-sources"

// Opened from the Rotten Tomatoes card on a streaming page. The browser asks for a site permission only from a
// click on an extension page, so the card brings people here and this button asks.
const origins = { origins: [ROTTEN_TOMATOES_ORIGIN] }
const state = ref<"ask" | "on" | "declined">("ask")
browser.permissions.contains(origins).then((allowed) => {
	if (allowed && settings.value.General.rottenTomatoes) state.value = "on"
})

async function allow() {
	const granted = await browser.permissions.request(origins).catch(() => false)
	if (granted) settings.value.General.rottenTomatoes = true
	state.value = granted ? "on" : "declined"
}
</script>
<template>
	<main class="sb-rt">
		<img
			src="@/assets/logo.png"
			alt=""
		/>
		<h1>Add Rotten Tomatoes scores</h1>
		<template v-if="state === 'on'">
			<p>Rotten Tomatoes is on. Hover a score on any streaming tab to see its Tomatometer. You can close this tab.</p>
		</template>
		<template v-else>
			<p>
				streamBuddy shows the Tomatometer in the hover card, beside Letterboxd and IMDb. Your browser will ask to let
				streamBuddy read rottentomatoes.com, where it only looks up the titles you hover.
			</p>
			<button
				type="button"
				class="sb-rt-allow"
				@click="allow"
			>
				Allow Rotten Tomatoes
			</button>
			<p
				v-if="state === 'declined'"
				class="sb-rt-note"
			>
				Rotten Tomatoes stays off. You can turn it on any time from the streamBuddy button in your toolbar.
			</p>
		</template>
	</main>
</template>
<style scoped>
.sb-rt {
	max-width: 480px;
	margin: 12vh auto 0;
	padding: 0 24px;
}
.sb-rt img {
	width: 48px;
	height: 48px;
	border-radius: var(--sb-radius-xl);
	margin: 0 0 12px;
}
.sb-rt h1 {
	margin: 0 0 8px;
}
.sb-rt p {
	margin: 0 0 20px;
	color: var(--sb-text-muted);
}
.sb-rt-allow {
	padding: 10px 18px;
	border: 0;
	border-radius: var(--sb-radius-md);
	background: var(--sb-accent);
	color: var(--sb-text-on-accent);
	font: inherit;
	font-weight: 700;
	cursor: pointer;
}
.sb-rt-allow:hover {
	filter: brightness(1.08);
}
.sb-rt-allow:focus-visible {
	outline: 2px solid var(--sb-focus);
	outline-offset: 2px;
}
.sb-rt-note {
	margin-top: 16px;
}
</style>
