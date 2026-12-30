import { env } from "node:process"
import type { ManifestV3Export } from "@crxjs/vite-plugin"
import packageJson from "./package.json" with { type: "json" }
import { BETA_SITES, SERVICES } from "./src/constants/streamingServices.ts"

const { version, name, description, displayName } = packageJson
// Convert from Semver (example: 0.1.0-beta6)
const [major, minor, patch] = version
	// can only contain digits, dots, or dash
	.replace(/[^\d.-]+/g, "")
	// split into version parts
	.split(/[.-]/)

export default {
	name: env.mode === "staging" ? `[INTERNAL] ${name}` : `${displayName} - Letterboxd & IMDb Ratings`,
	short_name: displayName,
	description,
	// up to four numbers separated by dots
	version: `${major}.${minor}.${patch}`,
	// semver is OK in "version_name"
	// version_name: version,
	manifest_version: 3,
	background: {
		service_worker: "src/background/index.ts",
		type: "module",
	},
	action: {
		default_title: displayName,
		default_popup: "src/ui/action-popup/index.html",
	},
	content_scripts: [
		...Object.values(SERVICES)
			.filter(({ matches }) => matches.length)
			.map(({ script, matches }) => ({ js: [script], matches: [...matches] })),
		{
			js: ["src/content-script/credits-marker-start.ts"],
			matches: [
				...SERVICES.HBO.matches,
				...SERVICES.Disney.matches,
				"*://*.primevideo.com/*",
				...SERVICES.Amazon.matches
					.filter((match) => match.includes("amazon."))
					.map((match) => match.replace(/\/\*$/, "/gp/video/*")),
			],
			run_at: "document_start",
		},
	],
	// scripts content scripts put into the page (the credits-marker reader) are reachable only from the streaming sites
	web_accessible_resources: [
		{ resources: ["<dynamic_resource>"], matches: Object.values(SERVICES).flatMap(({ matches }) => [...matches]) },
	],
	options_page: "src/ui/options-page/index.html",
	commands: {
		"toggle-ratings": {
			suggested_key: { default: "Alt+Shift+B" },
			description: "Hide or show ratings on title cards",
		},
	},
	// alarms only drives the sideloaded copy's reload-on-rebuild check; store builds don't need it
	// scripting puts the beta's script on the sites it's turned on for; it shows no warning of its own
	permissions: env.RELEASE ? ["storage", "activeTab", "scripting"] : ["storage", "activeTab", "scripting", "alarms"],
	host_permissions: ["https://letterboxd.com/*", "https://caching.graphql.imdb.com/*"],
	// asked for one site at a time, when the viewer turns the beta on there; never at install or update
	optional_host_permissions: BETA_SITES.flatMap(({ matches }) => [...matches]),
	icons: {
		16: "src/assets/Logo/icon-16.png",
		48: "src/assets/Logo/icon-48.png",
		96: "src/assets/Logo/icon-96.png",
		128: "src/assets/Logo/icon-128.png",
		400: "src/assets/Logo/icon-400.png",
	},
	homepage_url: "https://github.com/jgreen417/streambuddy",
} as ManifestV3Export
