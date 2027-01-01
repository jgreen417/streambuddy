<script setup lang="ts">
import { BUG_REPORT_URL, DONATE_URL, PRIVACY_URL, REQUEST_URL, SOURCE_URL } from "@/constants/links"
import { reviewsUrl, saveRateAsk } from "@/utils/rate-ask"
import { useFrontendStore } from "@/stores/options.store"
const version = __VERSION__
// won't sync without opening once
useFrontendStore()
const router = useRouter()
const hash = computed(() => router.currentRoute.value.path)
// the share and Rotten Tomatoes pages are opened from a streaming page, not from settings, so they have the whole window
const fullPage = computed(() => hash.value.endsWith("Share") || hash.value.endsWith("RottenTomatoes"))
</script>
<template>
	<div
		class="wrapper"
		style="height: calc(min(100vh, 1800px))"
	>
		<div
			v-if="!fullPage"
			class="sidenav flex flex-col"
		>
			<div class="IconBox">
				<img
					class="Logo"
					src="@/assets/logo.png"
					alt=""
				/>
				<div>
					<div class="title">
						<span>stream</span>
						<span>Buddy</span>
					</div>
					<p class="version">All settings · v{{ version }}</p>
				</div>
			</div>
			<nav
				class="flex flex-col MenuButtons"
				aria-label="Settings"
			>
				<RouterLink
					to="/options-page/Account"
					class="menuButton flex"
					:class="{ 'is-active': hash.endsWith('Account') || hash.endsWith('Guide') || hash.endsWith('install') }"
					draggable="false"
				>
					<i-mdi-account-circle-outline class="icon" />
					<div>Account</div>
				</RouterLink>
				<RouterLink
					to="/options-page/Experience"
					class="menuButton flex"
					:class="{ 'is-active': hash.endsWith('Experience') }"
					draggable="false"
				>
					<i-mdi-tune class="icon" />
					<div>Preferences</div>
				</RouterLink>
				<RouterLink
					to="/options-page/Playback"
					class="menuButton flex"
					:class="{ 'is-active': hash.endsWith('Playback') }"
					draggable="false"
				>
					<i-mdi-play-circle-outline class="icon" />
					<div>Playback</div>
				</RouterLink>
			</nav>
			<div class="mt-auto credit">
				<nav
					class="links pages"
					aria-label="More"
				>
					<RouterLink
						to="/options-page/Backup"
						:class="{ 'is-active': hash.endsWith('Backup') }"
					>
						{{ $t("backup") }}
					</RouterLink>
					·
					<RouterLink
						to="/options-page/Changelog"
						:class="{ 'is-active': hash.endsWith('Changelog') }"
					>
						{{ $t("changelog") }}
					</RouterLink>
				</nav>
				<span class="links">
					<a
						:href="reviewsUrl"
						target="_blank"
						rel="noopener"
						@click="saveRateAsk({ rateLinkOpened: true })"
					>
						★ Rate
					</a>
					<template v-if="DONATE_URL">
						·
						<a
							:href="DONATE_URL"
							target="_blank"
							rel="noopener"
						>
							♥ Support
						</a>
					</template>
				</span>
				<span class="links">
					<a
						:href="REQUEST_URL"
						target="_blank"
						rel="noopener"
					>
						Request a service or feature
					</a>
				</span>
				<span class="links">
					<a
						:href="BUG_REPORT_URL"
						target="_blank"
						rel="noopener"
					>
						Report a problem
					</a>
					·
					<a
						:href="SOURCE_URL"
						target="_blank"
						rel="noopener"
					>
						Source
					</a>
					·
					<a
						:href="PRIVACY_URL"
						target="_blank"
						rel="noopener"
					>
						Privacy
					</a>
				</span>
				<span class="links">
					Based on
					<a
						href="https://github.com/Dreamlinerm/Netflix-Prime-Auto-Skip"
						target="_blank"
						rel="noopener"
					>
						Streaming enhanced
					</a>
					by Dreamlinerm · GPL-3.0
				</span>
			</div>
		</div>
		<div class="content flex flex-col overflow-y-auto w-full">
			<div class="page">
				<div class="p-4 prose">
					<RouterView />
				</div>
			</div>
		</div>
	</div>
</template>

<style>
@import "@/assets/base.css";
/* streamBuddy: same "Buddy" palette and type as the popup */
body {
	background: var(--sb-bg);
	color: var(--sb-text);
	font-family: var(--sb-font-ui);
	-webkit-font-smoothing: antialiased;
}
.sidenav {
	@apply h-full px-3 gap-1;
	flex: none;
	width: 264px;
	background: var(--sb-bg);
	border-right: 1px solid var(--sb-hairline);
}
.menuButton {
	@apply rounded-lg m-0 px-3 py-2 no-underline whitespace-nowrap cursor-pointer select-none items-center gap-2;
	color: var(--sb-text-muted);
	font-size: 14px;
	font-weight: 500;
	transition:
		background 0.15s,
		color 0.15s;
}
.menuButton:hover {
	background-color: var(--sb-hover);
	color: var(--sb-text);
}
.menuButton p,
.menuButton div {
	margin: 0;
	font-size: inherit;
	font-weight: inherit;
}
.menuButton.is-active {
	background-color: var(--sb-selected);
	color: var(--sb-text);
	font-weight: 600;
}
.IconBox {
	@apply flex items-center gap-3 px-2 pt-6 pb-5;
}
.Logo {
	@apply h-9 w-9 rounded-lg;
}
.title {
	font-size: 17px;
	font-weight: 800;
	letter-spacing: -0.035em;
	line-height: 1.1;
	color: var(--sb-text);
}
.version {
	font-size: 12px;
	color: var(--sb-text-muted);
}
.credit {
	padding: 16px 8px 20px;
	font-size: 12px;
	line-height: 1.5;
	color: var(--sb-text-muted);
}
.credit a {
	color: var(--sb-text-muted);
}
.credit a:hover,
.credit a.is-active {
	color: var(--sb-text);
}
.credit .links {
	display: block;
	margin-top: 6px;
}

/* settings pages: calmer type, neutral buttons and inputs */
.content {
	font-size: 14px;
	line-height: 1.5;
}
.content h1 {
	font-size: 22px;
	font-weight: 800;
	/* service-coloured headings (Netflix red) fail WCAG contrast on this background */
	color: var(--sb-text) !important;
	letter-spacing: -0.03em;
}
.content h2,
.content h3 {
	font-size: 14px;
	font-weight: 600;
}
.content p,
.content td,
.content th,
.content label {
	font-size: 14px;
}
.content th,
.content td {
	padding: 4px 8px;
	border-color: var(--sb-hairline) !important;
}
.content table {
	border-color: var(--sb-hairline) !important;
}
.content th {
	font-weight: 500;
	color: var(--sb-text-muted);
}
.content .description {
	color: var(--sb-text-muted);
}
.content hr {
	border-color: var(--sb-hairline);
}
.content input:not([type="checkbox"]),
.content select {
	background: var(--sb-field);
	border: 1px solid var(--sb-line-raised);
	border-radius: var(--sb-radius-sm);
	color: var(--sb-text);
}
/* one select size on the settings pages, as in the popup */
.content .sb select {
	font-size: 14px;
}
.content {
	@apply min-w-[200px] min-h-[450px];
}
.page {
	@apply p-[80px_0_0_3%] w-[97%];
}

.icon {
	@apply w-5 h-5 m-0;
}
.wrapper {
	@apply flex flex-row;
}

/* Keep every service identifiable when settings move to a small window. */
.menuButton:focus-visible {
	outline: 2px solid var(--sb-focus);
	outline-offset: 2px;
}
@media (max-width: 900px), (max-height: 700px) {
	.wrapper {
		flex-direction: column;
	}
	.sidenav {
		width: auto;
		height: auto;
		min-width: 0;
		flex-shrink: 0;
		border-right: 0;
		border-bottom: 1px solid var(--sb-hairline);
	}
	.IconBox {
		display: flex;
		flex-direction: row;
		padding: 12px 8px 8px;
	}
	.MenuButtons {
		flex-direction: row;
		flex-wrap: nowrap;
		justify-content: flex-start;
		overflow-x: auto;
		padding: 4px 0 10px;
		scrollbar-width: thin;
	}
	.menuButton {
		flex-shrink: 0;
		margin: 0;
		padding: 8px 10px;
	}
	.menuButton p,
	.menuButton div {
		display: block;
	}
	.credit {
		padding: 0 8px 10px;
	}
	.credit .links:not(.pages) {
		display: none;
	}
	.content {
		min-height: 0;
		min-width: 0;
	}
	.page {
		padding: 0;
		margin: 0;
		width: 100%;
	}
	.content table {
		display: block;
		max-width: 100%;
		overflow-x: auto;
	}
}
</style>
