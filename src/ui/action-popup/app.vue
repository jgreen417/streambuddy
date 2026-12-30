<script setup lang="ts">
import { computed, ref } from "vue"
import PopupSettings from "@/components/popup/PopupSettings.vue"
import PopupStats from "@/components/popup/PopupStats.vue"
import {
	SERVICES,
	SUPPORTED_SERVICE_NAMES,
	betaSiteForHost,
	serviceForHost,
	streamingServices,
	type BetaSite,
	type StreamingService,
} from "@/constants/streamingServices"
import { useAccount } from "@/components/popup/useAccount"
import { BUG_REPORT_URL, REQUEST_URL } from "@/constants/links"
import { releaseSummary } from "@/utils/changelog"
import { POPUP_ASK_DAYS, loadRateAsk, reviewsUrl, saveRateAsk, storeName } from "@/utils/rate-ask"

const SITES = streamingServices.map((service) => ({
	service,
	name: SERVICES[service].name,
}))

const tab = ref<"settings" | "stats">("settings")
const { needsSetup, ratingsPaused } = useAccount()
const current = ref<(typeof SITES)[number] | null>(null)
const unsupported = ref<BetaSite | null>(null)
// whether the beta runs on the unsupported site the tab is on: it does once that site is granted to streamBuddy
const betaOn = ref(false)
let tabId: number | undefined
// which service the Settings tab edits: the tab's own service when it's on one, picked in the header
const scope = ref<StreamingService | "">("")
// the activeTab permission lets us read the URL of the tab the popup was opened on
browser.tabs.query({ active: true, currentWindow: true }).then(([activeTab]) => {
	const hostname = activeTab?.url ? new URL(activeTab.url).hostname : ""
	current.value = SITES.find(({ service }) => service === serviceForHost(hostname)) ?? null
	scope.value = current.value?.service ?? ""
	tabId = activeTab?.id
	unsupported.value = betaSiteForHost(hostname) ?? null
	if (unsupported.value)
		browser.permissions
			.contains({ origins: [...unsupported.value.matches] })
			.then((granted) => (betaOn.value = granted))
})
// the browser asks the viewer for this one site; the background then starts the beta in its open tabs
async function turnOnBeta() {
	if (!unsupported.value) return
	betaOn.value = await browser.permissions.request({ origins: [...unsupported.value.matches] })
}
// the page reloads so badges and the speed pill already drawn go with it
async function turnOffBeta() {
	if (!unsupported.value) return
	await browser.permissions.remove({ origins: [...unsupported.value.matches] })
	betaOn.value = false
	if (tabId !== undefined) browser.tabs.reload(tabId)
}
const context = computed(() => {
	if (current.value) return current.value.name
	if (unsupported.value && betaOn.value) return `${unsupported.value.name} · Beta`
	if (unsupported.value) return `Not on ${unsupported.value.name} yet`
	return "Not on a streaming site"
})

// shown after an update until it's opened or dismissed
const { version } = browser.runtime.getManifest()
const whatsNewSummary = releaseSummary(__CHANGELOG__, version)
const whatsNew = ref(false)
browser.storage.local.get("whatsNew").then((stored) => (whatsNew.value = stored.whatsNew === version))
function closeWhatsNew(openChangelog: boolean) {
	whatsNew.value = false
	browser.storage.local.remove("whatsNew")
	if (openChangelog) openSettings("/options-page/Changelog")
}

// after a few days of watching, shown once, and not in a popup that opened with the update note
const askForRating = ref(false)
Promise.all([loadRateAsk(), browser.storage.local.get(["watchLog", "whatsNew"])]).then(([ask, stored]) => {
	const days = Object.keys(stored.watchLog ?? {}).length
	if (stored.whatsNew === version || ask.rateLinkOpened || ask.ratePopupShown || days < POPUP_ASK_DAYS) return
	askForRating.value = true
	saveRateAsk({ ratePopupShown: true })
})
function closeRatingAsk(opened: boolean) {
	askForRating.value = false
	if (opened) saveRateAsk({ rateLinkOpened: true })
}

function openSettings(route = "/options-page/Experience") {
	browser.tabs.create({ url: browser.runtime.getURL(`src/ui/options-page/index.html#${route}`) })
}
function navigateTabs(event: KeyboardEvent) {
	if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return
	event.preventDefault()
	tab.value =
		event.key === "Home" ? "settings" : event.key === "End" ? "stats" : tab.value === "settings" ? "stats" : "settings"
	const buttons = (event.currentTarget as HTMLElement).querySelectorAll<HTMLButtonElement>('[role="tab"]')
	buttons[tab.value === "settings" ? 0 : 1]?.focus()
}
</script>

<template>
	<div class="sb">
		<header class="sb-header">
			<img
				src="@assets/logo.png"
				alt=""
			/>
			<div>
				<div class="sb-wordmark">
					<span>stream</span>
					<span>Buddy</span>
				</div>
				<label
					v-if="tab === 'settings'"
					class="sb-context"
					:class="{ 'is-active': current || betaOn }"
				>
					<i></i>
					<select
						v-model="scope"
						aria-label="Settings for"
					>
						<option value="">All services</option>
						<option
							v-for="site in SITES"
							:key="site.service"
							:value="site.service"
						>
							{{ site.name }} only
						</option>
					</select>
					<span
						class="sb-caret"
						aria-hidden="true"
					>
						▾
					</span>
				</label>
				<div
					v-else
					class="sb-context"
					:class="{ 'is-active': current || betaOn }"
				>
					<i></i>
					{{ context }}
				</div>
			</div>
			<button
				type="button"
				class="sb-icon-button"
				aria-label="All settings"
				title="All settings"
				@click="openSettings()"
			>
				<svg
					width="16"
					height="16"
					viewBox="0 0 24 24"
					fill="none"
					stroke="currentColor"
					stroke-width="1.8"
					stroke-linecap="round"
					stroke-linejoin="round"
				>
					<circle
						cx="12"
						cy="12"
						r="3"
					/>
					<path
						d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"
					/>
				</svg>
			</button>
		</header>

		<div
			v-if="whatsNew"
			class="sb-setup-banner sb-whats-new"
		>
			<button
				type="button"
				@click="closeWhatsNew(true)"
			>
				<span>
					<strong>New in {{ version }}</strong>
					{{ whatsNewSummary }}
				</span>
				<span class="sb-request-go">See all →</span>
			</button>
			<button
				type="button"
				class="sb-whats-new-close"
				aria-label="Dismiss"
				title="Dismiss"
				@click="closeWhatsNew(false)"
			>
				✕
			</button>
		</div>
		<div
			v-else-if="askForRating"
			class="sb-setup-banner sb-whats-new"
		>
			<a
				:href="reviewsUrl"
				:title="`Rate it on ${storeName}`"
				target="_blank"
				rel="noopener"
				@click="closeRatingAsk(true)"
			>
				<span>
					<strong>Enjoying streamBuddy?</strong>
				</span>
				<span class="sb-request-go">Rate →</span>
			</a>
			<button
				type="button"
				class="sb-whats-new-close"
				aria-label="Not now"
				title="Not now"
				@click="closeRatingAsk(false)"
			>
				✕
			</button>
		</div>
		<button
			v-if="needsSetup || ratingsPaused"
			type="button"
			class="sb-setup-banner"
			@click="openSettings('/options-page/install')"
		>
			<span v-if="ratingsPaused">
				<strong>Ratings are paused</strong>
				TMDb stopped accepting streamBuddy’s shared key. Add your own free key to turn ratings back on.
			</span>
			<span v-else>
				<strong>Finish setup to see ratings</strong>
				Add your free TMDb key. It takes two minutes.
			</span>
			<span aria-hidden="true">→</span>
		</button>
		<div
			v-if="unsupported && betaOn"
			class="sb-setup-banner sb-beta"
		>
			<span>
				<strong>
					streamBuddy on {{ unsupported.name }}
					<em class="sb-beta-tag">Beta</em>
				</strong>
				Ratings and speed control only, with no skipping. Some posters may be missed or get the wrong rating: open a
				badge to fix its title.
			</span>
			<span class="sb-beta-actions">
				<a
					:href="BUG_REPORT_URL"
					target="_blank"
					rel="noopener"
				>
					Report a problem
				</a>
				<button
					type="button"
					@click="turnOffBeta"
				>
					Turn off
				</button>
			</span>
		</div>
		<div
			v-else-if="unsupported"
			class="sb-setup-banner sb-beta"
		>
			<span>
				<strong>
					Try streamBuddy on {{ unsupported.name }}
					<em class="sb-beta-tag">Beta</em>
				</strong>
				It's built for {{ SUPPORTED_SERVICE_NAMES }}. Here it can add ratings and speed control, but some posters may be
				missed or get the wrong rating.
			</span>
			<span class="sb-beta-actions">
				<button
					type="button"
					class="is-primary"
					@click="turnOnBeta"
				>
					Turn on beta
				</button>
				<a
					:href="REQUEST_URL"
					target="_blank"
					rel="noopener"
				>
					Request full support
				</a>
			</span>
		</div>
		<nav
			class="sb-tabs"
			role="tablist"
			aria-label="streamBuddy"
			@keydown="navigateTabs"
		>
			<button
				type="button"
				role="tab"
				:aria-selected="tab === 'settings'"
				id="sb-settings-tab"
				aria-controls="sb-settings-panel"
				:tabindex="tab === 'settings' ? 0 : -1"
				:class="{ 'is-active': tab === 'settings' }"
				@click="tab = 'settings'"
			>
				Settings
			</button>
			<button
				type="button"
				role="tab"
				:aria-selected="tab === 'stats'"
				id="sb-stats-tab"
				aria-controls="sb-stats-panel"
				:tabindex="tab === 'stats' ? 0 : -1"
				:class="{ 'is-active': tab === 'stats' }"
				@click="tab = 'stats'"
			>
				Stats
			</button>
		</nav>

		<main class="sb-content">
			<section
				v-if="tab === 'settings'"
				id="sb-settings-panel"
				role="tabpanel"
				aria-labelledby="sb-settings-tab"
				tabindex="0"
			>
				<PopupSettings
					v-model:scope="scope"
					:service="current?.service ?? null"
				/>
				<a
					v-if="!unsupported"
					class="sb-quiet-link"
					:href="REQUEST_URL"
					target="_blank"
					rel="noopener"
				>
					Missing a service or feature?
					<b>Tell us →</b>
				</a>
			</section>
			<section
				v-else
				id="sb-stats-panel"
				role="tabpanel"
				aria-labelledby="sb-stats-tab"
				tabindex="0"
			>
				<PopupStats />
			</section>
		</main>
	</div>
</template>

<style>
@import "@/assets/base.css";
@import "@/components/popup/popup.css";
</style>
