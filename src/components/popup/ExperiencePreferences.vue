<script setup lang="ts">
import { computed, ref, watch, useId } from "vue"
import type { FriendsStyle, PosterSource, settingsType } from "@/stores/storeTypes"
import { SERVICES, streamingServices, type StreamingService } from "@/constants/streamingServices"
import { getServiceState, setServiceState, getRatingMode, setRatingMode, type RatingMode } from "@/utils/preferences"
import { RATING_SOURCES, ROTTEN_TOMATOES_ORIGIN, letterboxdInUse, ratingSourcesKey } from "@/utils/rating-sources"
import PopupToggle from "./PopupToggle.vue"
import { useAccount } from "./useAccount"
const settings = defineModel<settingsType>("settings", { required: true })
const props = defineProps<{
	service: StreamingService | null
	expanded?: boolean
	fixedService?: boolean
}>()
// the popup keeps the service picker in its header and passes it in; the settings page leaves it here
const headerScope = defineModel<StreamingService | "">("scope")
const ownScope = ref<StreamingService | "">(props.service ?? "")
watch(
	() => props.service,
	(value) => {
		ownScope.value = value ?? ""
	},
)
const selection = computed({
	get: () => headerScope.value ?? ownScope.value,
	set: (value) => {
		if (headerScope.value === undefined) ownScope.value = value
		else headerScope.value = value
	},
})
// "All services" takes the beta sites along, so switching ratings or speed off everywhere reaches them too
const targets = computed<StreamingService[]>(() =>
	selection.value ? [selection.value] : [...streamingServices, "Beta"],
)
const scopeName = computed(() => (selection.value ? SERVICES[selection.value].name : "All services"))
const has = (key: string) =>
	targets.value.some((service) => typeof (settings.value[service] as Record<string, unknown>)[key] === "boolean")
function preference(keys: string[], services = targets) {
	return computed({
		get: () => getServiceState(settings.value, services.value, keys),
		set: (value) => setServiceState(settings.value, services.value, keys, value === true),
	})
}
const cards = preference(["showRating"])
const intros = preference(["skipIntro", "skipRecap"])
const introOnly = preference(["skipIntro"])
const recaps = preference(["skipRecap"])
const credits = preference(["skipCredits"])
const stillWatching = preference(["skipStillWatching"])
const adServices = computed(() => targets.value.filter((service) => SERVICES[service].skipsAds))
const ads = preference(["skipAd"], adServices)
const speed = preference(["speedControl"])
// empty when the user removed the shortcut
const ratingsShortcut = ref("")
browser.commands
	.getAll()
	.then((commands) => (ratingsShortcut.value = commands.find(({ name }) => name === "toggle-ratings")?.shortcut ?? ""))
const skipDelayOptions = [
	{ value: 0, label: "No wait" },
	{ value: 1, label: "1 second" },
	{ value: 2, label: "2 seconds" },
]
const pauseOptions = [
	{ value: 0, label: "Don’t pause" },
	{ value: 2, label: "2 episodes in a row" },
	{ value: 3, label: "3 episodes in a row" },
	{ value: 4, label: "4 episodes in a row" },
	{ value: 6, label: "6 episodes in a row" },
]
const sourceOption = (value: PosterSource) => ({ value, label: RATING_SOURCES[value].name })
const filmOptions = (["letterboxd", "imdb", "rottentomatoes", "metacritic", "tmdb"] as const).map(sourceOption)
// Letterboxd only lists limited series, which the switch below covers
const seriesOptions = (["imdb", "rottentomatoes", "metacritic", "tmdb"] as const).map(sourceOption)
// Rotten Tomatoes needs its own site permission, asked for here (from the click) the first time it's wanted.
// The setting syncs between browsers but the permission doesn't, so the switch shows on only where both hold.
const rtAllowed = ref(false)
const rtOrigin = { origins: [ROTTEN_TOMATOES_ORIGIN] }
const checkRottenTomatoes = () => browser.permissions.contains(rtOrigin).then((allowed) => (rtAllowed.value = allowed))
void checkRottenTomatoes()
browser.permissions.onAdded.addListener(checkRottenTomatoes)
browser.permissions.onRemoved.addListener(checkRottenTomatoes)
// bumped to redraw the switch when the prompt is declined, since the setting it shows never changed
const rtSwitch = ref(0)
async function allowRottenTomatoes() {
	const granted = await browser.permissions.request(rtOrigin).catch(() => false)
	rtAllowed.value = granted
	if (granted) settings.value.General.rottenTomatoes = true
	else rtSwitch.value++
	return granted
}
async function pickScore(key: "filmScore" | "seriesScore", event: Event) {
	const select = event.target as HTMLSelectElement
	const value = select.value as PosterSource
	if (value === "rottentomatoes" && !rottenTomatoes.value && !(await allowRottenTomatoes())) {
		select.value = settings.value.General[key]
		return
	}
	settings.value.General[key] = value
}
const rottenTomatoes = computed({
	get: () => settings.value.General.rottenTomatoes && rtAllowed.value,
	set: (on: boolean) => {
		if (on) {
			void allowRottenTomatoes()
			return
		}
		const general = settings.value.General
		general.rottenTomatoes = false
		if (general.filmScore === "rottentomatoes") general.filmScore = "letterboxd"
		if (general.seriesScore === "rottentomatoes") general.seriesScore = "imdb"
		rtAllowed.value = false
		void browser.permissions.remove(rtOrigin).catch(() => {})
	},
})
const badgeLooks = [
	{ value: "classic", label: "Smoked" },
	{ value: "glass", label: "Liquid Glass" },
] as const
const letterboxdOff = computed(() => !letterboxdInUse(ratingSourcesKey(settings.value.General)))
// one picker for whether friends' ratings show and how: "hidden" turns them off (and stops fetching them)
const friendsOptions: { value: FriendsStyle | "hidden"; label: string }[] = [
	{ value: "labels", label: "Labelled" },
	{ value: "dots", label: "Dot per friend" },
	{ value: "trio", label: "Three dots" },
	{ value: "hidden", label: "Hidden" },
]
const friendsDisplay = computed({
	get: () => (settings.value.General.friendsRatings ? settings.value.General.friendsStyle : "hidden"),
	set: (value: FriendsStyle | "hidden") => {
		settings.value.General.friendsRatings = value !== "hidden"
		if (value !== "hidden") settings.value.General.friendsStyle = value
	},
})
const cardsInactive = computed(() => cards.value !== true)
const cardDependency = computed(() =>
	cardsInactive.value ? "Turn on card ratings for the selected services." : undefined,
)
const mode = computed({
	get: () => getRatingMode(settings.value, true),
	set: (value) => setRatingMode(settings.value, value, true),
})
const id = useId()
const { letterboxd, imdb } = RATING_SOURCES
const bands = letterboxd.bands.map((score, index) => ({
	value: index + 1,
	label: `${letterboxd.name} ${score.toFixed(1)}/${letterboxd.max} · ${imdb.name} ${imdb.bands[index].toFixed(1)}/${imdb.max}`,
}))
const { username } = useAccount()
function openAccount() {
	browser.tabs.create({ url: browser.runtime.getURL("src/ui/options-page/index.html#/options-page/Account") })
}
const updateMode = (event: Event) => {
	mode.value = (event.target as HTMLInputElement).value as RatingMode
}
</script>
<template>
	<div class="sb-preferences">
		<label
			v-if="!fixedService && headerScope === undefined"
			class="sb-scope"
			:for="`${id}-scope`"
		>
			<span class="sr-only">Editing settings for</span>
			<select
				:id="`${id}-scope`"
				v-model="selection"
			>
				<option value="">All services</option>
				<option
					v-for="service in streamingServices"
					:key="service"
					:value="service"
				>
					{{ SERVICES[service].name }}
				</option>
			</select>
		</label>
		<p
			v-if="fixedService"
			class="sb-scope"
		>
			Editing settings for {{ scopeName }}
		</p>
		<div class="sb-group">
			<PopupToggle
				:model-value="intros === true"
				:mixed="intros === 'mixed'"
				:label="has('skipRecap') ? 'Skip intros & recaps' : 'Skip intros'"
				@update:model-value="intros = $event"
			/>
			<PopupToggle
				v-if="adServices.length"
				:model-value="ads === true"
				:mixed="ads === 'mixed'"
				label="Skip ads"
				@update:model-value="ads = $event"
			/>
			<PopupToggle
				v-if="has('showRating')"
				:model-value="cards === true"
				:mixed="cards === 'mixed'"
				label="Ratings on title cards"
				:description="ratingsShortcut && `Hide or show on the page with ${ratingsShortcut}`"
				@update:model-value="cards = $event"
			/>
		</div>
		<div class="sb-list">
			<details
				class="sb-disclosure"
				:open="expanded"
			>
				<summary>
					<span>Badge look</span>
				</summary>
				<div class="sb-disclosure-body sb-badge-look">
					<div
						class="sb-mode sb-look-picker"
						role="radiogroup"
						aria-label="Badge look"
					>
						<label
							v-for="look in badgeLooks"
							:key="look.value"
						>
							<input
								v-model="settings.General.badgeStyle"
								type="radio"
								:name="`${id}-look`"
								:value="look.value"
							/>
							<span>
								<i
									class="sb-look-sample"
									:class="look.value"
									aria-hidden="true"
								>
									<b>4.1</b>
								</i>
								{{ look.label }}
							</span>
						</label>
					</div>
					<label
						v-if="settings.General.badgeStyle === 'glass'"
						class="sb-cutoff sb-frost"
					>
						Glass:
						{{
							settings.General.glassFrost < 34 ? "clear" : settings.General.glassFrost < 67 ? "soft frost" : "frosted"
						}}
						<input
							v-model.number="settings.General.glassFrost"
							type="range"
							min="0"
							max="100"
							step="5"
							:aria-valuetext="`${settings.General.glassFrost}% frosted`"
						/>
					</label>
					<label class="sb-cutoff">
						Badge detail
						<select v-model="settings.General.badgeDetail">
							<option value="full">Full</option>
							<option value="score">Score only</option>
						</select>
					</label>
					<p class="sb-help">
						Score only shows just the score and where it’s from. Hover the badge to see friends’ ratings.
					</p>
				</div>
			</details>
			<details
				class="sb-disclosure"
				:open="expanded"
			>
				<summary>
					<span>Browsing</span>
				</summary>
				<div class="sb-disclosure-body">
					<PopupToggle
						v-model="settings.General.quietPreviews"
						label="Quiet browsing"
						description="Mutes autoplay previews and trailers while you browse."
					/>
					<PopupToggle
						v-model="settings.General.stopPreviews"
						label="Stop previews from playing"
						description="Previews stay paused until you press play. Crunchyroll and Tubi have none."
					/>
					<template v-if="targets.includes('Netflix')">
						<PopupToggle
							v-model="settings.Netflix.hideTop10"
							label="Hide Netflix’s Top 10 row"
							description="The ranked row on the home page."
						/>
						<PopupToggle
							v-model="settings.Netflix.hideGames"
							label="Hide Netflix games rows"
							description="Mobile games on the home page and in search."
						/>
					</template>
					<template v-if="targets.includes('Amazon')">
						<PopupToggle
							v-model="settings.Amazon.hidePaid"
							label="Hide Prime Video paid titles"
							description="Titles that need a rental, purchase or add-on."
						/>
					</template>
					<p class="sb-help">Page cleanups only run on the selected service; quiet browsing applies everywhere.</p>
				</div>
			</details>
			<details
				class="sb-disclosure"
				:open="expanded"
			>
				<summary>
					<span>Ratings & discovery</span>
				</summary>
				<div class="sb-disclosure-body">
					<p class="sb-help">
						Title pages, episodes and search work on Netflix, HBO Max, Prime Video, Disney+, Crunchyroll and Tubi.
					</p>
					<label class="sb-cutoff">
						Score on films
						<select
							:value="settings.General.filmScore"
							@change="pickScore('filmScore', $event)"
						>
							<option
								v-for="option in filmOptions"
								:key="option.value"
								:value="option.value"
							>
								{{ option.label }}
							</option>
						</select>
					</label>
					<label class="sb-cutoff">
						Score on series
						<select
							:value="settings.General.seriesScore"
							@change="pickScore('seriesScore', $event)"
						>
							<option
								v-for="option in seriesOptions"
								:key="option.value"
								:value="option.value"
							>
								{{ option.label }}
							</option>
						</select>
					</label>
					<PopupToggle
						v-model="settings.General.miniseriesLetterboxd"
						label="Use Letterboxd for miniseries"
						description="When Letterboxd has a page for the show."
					/>
					<PopupToggle
						:key="rtSwitch"
						v-model="rottenTomatoes"
						label="Rotten Tomatoes"
						description="Critics’ scores in the hover card. Asks to read rottentomatoes.com."
					/>
					<p class="sb-help">When a site has no score, another fills in and the badge names it.</p>
					<PopupToggle
						v-model="settings.General.episodeRatings"
						label="Episode ratings"
						description="IMDb scores beside individual episodes."
					/>
					<PopupToggle
						v-model="settings.General.searchSort"
						label="Search sort button"
						description="Choose rating order on a search page."
					/>
					<fieldset
						class="sb-filter"
						:disabled="cardsInactive"
					>
						<legend>Low-rated titles</legend>
						<p
							v-if="cardDependency"
							class="sb-help"
						>
							{{ cardDependency }}
						</p>
						<div class="sb-mode">
							<label
								v-for="option in ['off', 'dim', 'hide']"
								:key="option"
							>
								<input
									type="radio"
									:name="`${id}-mode`"
									:value="option"
									:checked="mode === option"
									@change="updateMode"
								/>
								<span>{{ option === "off" ? "Off" : option === "dim" ? "Dim" : "Hide" }}</span>
							</label>
						</div>
						<label
							v-if="mode !== 'off'"
							class="sb-cutoff"
						>
							Below
							<select v-model.number="settings.General.dimBelowBand">
								<option
									v-for="band in bands"
									:key="band.value"
									:value="band.value"
								>
									{{ band.label }}
								</option>
							</select>
						</label>
						<p class="sb-help">Unrated titles stay visible.</p>
					</fieldset>
				</div>
			</details>
			<details
				class="sb-disclosure"
				:open="expanded"
			>
				<summary>
					<span>Letterboxd</span>
				</summary>
				<div class="sb-disclosure-body">
					<slot name="profile" />
					<template v-if="username">
						<label class="sb-cutoff">
							Friends’ ratings
							<select
								v-model="friendsDisplay"
								:disabled="letterboxdOff"
							>
								<option
									v-for="option in friendsOptions"
									:key="option.value"
									:value="option.value"
								>
									{{ option.label }}
								</option>
							</select>
						</label>
						<p
							v-if="letterboxdOff"
							class="sb-help"
						>
							Friends’ ratings come with Letterboxd scores: choose Letterboxd for films, or keep the miniseries switch
							on.
						</p>
						<PopupToggle
							v-model="settings.General.markWatched"
							label="Seen & watchlist card marks"
							:disabled="cardsInactive"
							:description="cardDependency"
						/>
						<PopupToggle
							v-model="settings.General.fadeWatched"
							label="Fade watched films"
							:disabled="cardsInactive"
							:description="cardDependency"
						/>
						<PopupToggle
							v-model="settings.General.rateOnCredits"
							label="Rate on Letterboxd at the credits"
							description="Shows a pill with friends’ ratings when a film’s credits start."
						/>
					</template>
					<p
						v-else
						class="sb-help"
					>
						Add your Letterboxd username to see friends’ ratings and mark films you’ve seen.
						<button
							type="button"
							class="sb-link"
							@click="openAccount"
						>
							Add username
						</button>
					</p>
				</div>
			</details>
			<details
				class="sb-disclosure"
				:open="expanded"
			>
				<summary>
					<span>Playback preferences</span>
				</summary>
				<div class="sb-disclosure-body">
					<PopupToggle
						:model-value="introOnly === true"
						:mixed="introOnly === 'mixed'"
						label="Skip intros"
						@update:model-value="introOnly = $event"
					/>
					<PopupToggle
						v-if="has('skipRecap')"
						:model-value="recaps === true"
						:mixed="recaps === 'mixed'"
						label="Skip recaps"
						@update:model-value="recaps = $event"
					/>
					<PopupToggle
						v-if="has('skipCredits')"
						:model-value="credits === true"
						:mixed="credits === 'mixed'"
						label="Skip credits"
						description="Jumps to the next episode when the credits start."
						@update:model-value="credits = $event"
					/>
					<PopupToggle
						:model-value="stillWatching === true"
						:mixed="stillWatching === 'mixed'"
						label="Answer “Still watching?”"
						@update:model-value="stillWatching = $event"
					/>
					<PopupToggle
						:model-value="speed === true"
						:mixed="speed === 'mixed'"
						label="Speed control"
						description="Remembers your speed per service. Shift + < or > to adjust; on Prime Video, HBO Max, Disney+, Crunchyroll and Tubi the time pill’s menu has the speeds too."
						@update:model-value="speed = $event"
					/>
					<PopupToggle
						v-model="settings.General.keepFirstIntro"
						label="Keep intros on episode 1"
						description="Watch the opening on episode 1 and skip it after that."
					/>
					<PopupToggle
						v-if="has('skipRecap')"
						v-model="settings.General.keepSeasonRecaps"
						label="Keep recaps on episode 1"
						description="Hear the “previously on” when a new season begins."
					/>
					<PopupToggle
						v-model="settings.General.skipNotices"
						label="Skip notices"
						description="A short notice when something is skipped, with Undo. Shorter after the first one for a show."
					/>
					<label class="sb-cutoff sb-cutoff-divided">
						Wait before skipping
						<select v-model.number="settings.General.skipDelaySeconds">
							<option
								v-for="option in skipDelayOptions"
								:key="option.value"
								:value="option.value"
							>
								{{ option.label }}
							</option>
						</select>
					</label>
					<label class="sb-cutoff">
						Pause autoplay after
						<select v-model.number="settings.General.pauseAfter">
							<option
								v-for="option in pauseOptions"
								:key="option.value"
								:value="option.value"
							>
								{{ option.label }}
							</option>
						</select>
					</label>
				</div>
			</details>
		</div>
	</div>
</template>
