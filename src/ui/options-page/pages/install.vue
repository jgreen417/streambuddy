<script setup lang="ts">
import { computed, onMounted, ref } from "vue"
import { useAccount } from "@/components/popup/useAccount"
import { SERVICES, serviceForHost, streamingServices } from "@/constants/streamingServices"
import { BUILT_IN_TMDB_TOKEN } from "@/utils/account"
import { getScoreColor } from "@/utils/rating-sources"
const { account, ratingsPaused } = useAccount()

// how posters look now, with the same films the store page shows
const POSTERS = [
	{ path: "k3waqVXSnvCZWfJYNtdamTgTtTA", title: "Past Lives", source: "letterboxd", score: 3.9, friends: 4.2 },
	{ path: "6izwz7rsy95ARzTR3poZ8H6c5pp", title: "Dune: Part Two", source: "letterboxd", score: 4.4 },
	{ path: "eKfVzzEazSIjJMrw9ADa2x8ksLz", title: "The Bear", source: "imdb", score: 8.5 },
	{ path: "evKz85EKouVbIr51zy5fOtpNRPg", title: "Aftersun", source: "letterboxd", score: 4.1 },
] as const

// streamBuddy is already running in the streaming tabs that were open when it was installed: offer the latest one
const openTab = ref<{ id: number; windowId: number; service: string }>()
onMounted(async () => {
	const matches = streamingServices.flatMap((service) => SERVICES[service].matches)
	const tabs = await browser.tabs.query({ url: matches })
	// on Amazon, only its video pages are Prime Video
	const video = tabs.filter(
		(tab) => !tab.url || !/\.amazon\./.test(new URL(tab.url).hostname) || /\/gp\/video\//.test(tab.url),
	)
	const latest = video.sort((a, b) => (b.lastAccessed ?? 0) - (a.lastAccessed ?? 0))[0]
	const service = latest?.url && serviceForHost(new URL(latest.url).hostname)
	if (latest?.id !== undefined && latest.windowId !== undefined && service)
		openTab.value = { id: latest.id, windowId: latest.windowId, service: SERVICES[service].name }
})
async function showMe() {
	if (!openTab.value) return
	await browser.windows.update(openTab.value.windowId, { focused: true })
	await browser.tabs.update(openTab.value.id, { active: true })
}
const ratingsOn = computed(() => !!BUILT_IN_TMDB_TOKEN && !ratingsPaused.value)
// said once someone who needed their own key has added it; with the built-in key ratings were on from the start
const ownKeyAdded = computed(
	() => !!account.value?.tmdbToken && account.value.tmdbToken !== BUILT_IN_TMDB_TOKEN && !ratingsPaused.value,
)
</script>

<template>
	<div class="sb-welcome">
		<h1>Welcome to streamBuddy</h1>
		<div
			class="sb-posters"
			aria-hidden="true"
		>
			<div
				v-for="poster in POSTERS"
				:key="poster.path"
				class="sb-poster"
			>
				<img
					:src="`https://image.tmdb.org/t/p/w342/${poster.path}.jpg`"
					alt=""
				/>
				<span class="sb-poster-badge">
					<span class="sb-poster-score">
						<i :style="{ background: getScoreColor(poster.source, poster.score) }" />
						{{ poster.score.toFixed(1) }}
					</span>
					<span
						v-if="'friends' in poster"
						class="sb-poster-friends"
					>
						friends
						<b>{{ poster.friends.toFixed(1) }}</b>
					</span>
				</span>
			</div>
		</div>
		<p class="description">
			{{
				ratingsPaused
					? "Ratings are paused: TMDb stopped accepting streamBuddy’s shared key. Add your own free key in step 2 to turn them back on."
					: !BUILT_IN_TMDB_TOKEN
						? "Letterboxd scores on films and IMDb scores on series, right on Netflix, Prime Video, HBO Max, Disney+, Crunchyroll and Tubi. Two quick steps and you’re set."
						: openTab
							? `Ratings are on in your open ${openTab.service} tab already. Add your Letterboxd username to see friends’ ratings too.`
							: "Ratings are on for Netflix, Prime Video, HBO Max, Disney+, Crunchyroll and Tubi. Add your Letterboxd username to see friends’ ratings too."
			}}
		</p>
		<button
			v-if="ratingsOn && openTab"
			type="button"
			class="sb-show-me"
			@click="showMe"
		>
			Show me on {{ openTab.service }} →
		</button>
	</div>
	<AccountSetup />
	<p
		v-if="ownKeyAdded"
		class="sb-done"
	>
		You’re set. Your open tabs already show scores. Change what you see from the streamBuddy button in your toolbar.
	</p>
	<p
		v-if="!BUILT_IN_TMDB_TOKEN || ratingsPaused"
		class="description sb-more"
	>
		Stuck on the key?
		<RouterLink to="/options-page/Guide">Read the two-minute guide</RouterLink>
		· You can change these later under Account.
	</p>
</template>

<style scoped>
.sb-welcome {
	max-width: 620px;
	margin-bottom: 20px;
}
.sb-welcome h1 {
	margin: 0 0 18px;
}
.sb-posters {
	display: flex;
	gap: 10px;
	margin-bottom: 18px;
}
.sb-poster {
	position: relative;
	width: 112px;
	aspect-ratio: 2 / 3;
	overflow: hidden;
	border-radius: var(--sb-radius-md);
	background: var(--sb-surface);
	box-shadow: var(--sb-shadow-float);
}
.sb-poster img {
	width: 100%;
	height: 100%;
	object-fit: cover;
}
/* the poster badge, drawn as it is on the streaming sites */
.sb-poster-badge {
	position: absolute;
	top: 4px;
	right: 4px;
	display: flex;
	flex-direction: column;
	align-items: flex-end;
	gap: 3px;
	padding: 5px 8px;
	border-radius: 1.1em;
	background: var(--sb-badge-bg);
	box-shadow: var(--sb-shadow-badge);
	-webkit-backdrop-filter: var(--sb-blur-badge);
	backdrop-filter: var(--sb-blur-badge);
	color: var(--sb-badge-ink);
	font: 700 14px/1 var(--sb-font-page);
	font-variant-numeric: tabular-nums;
	text-shadow: var(--sb-shadow-badge-text);
}
.sb-poster-score {
	display: flex;
	align-items: center;
	gap: 5px;
}
.sb-poster-score i {
	width: 7px;
	height: 7px;
	border-radius: 50%;
}
.sb-poster-friends {
	color: var(--sb-badge-social-label);
	font-size: 10px;
	font-weight: 600;
}
.sb-poster-friends b {
	color: var(--sb-badge-ink);
	font-size: 12px;
}
.sb-show-me {
	margin-top: 14px;
	padding: 11px 18px;
	border: 0;
	border-radius: var(--sb-radius-pill);
	background: var(--sb-text);
	color: var(--sb-bg);
	font: inherit;
	font-weight: 700;
	cursor: pointer;
	transition: transform var(--sb-motion-enter) var(--sb-ease-enter);
}
.sb-show-me:hover {
	transform: translateY(-1px);
}
.sb-done {
	max-width: 620px;
	margin-top: 16px;
	padding: 12px 14px;
	border-radius: var(--sb-radius-lg);
	background: var(--sb-accent-wash);
	border: 1px solid var(--sb-accent-line);
	color: var(--sb-text);
}
.sb-more {
	margin-top: 16px;
}
.sb-more a {
	color: var(--sb-info);
}
</style>
