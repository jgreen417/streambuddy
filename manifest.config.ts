import { env } from "node:process"
import type { ManifestV3Export } from "@crxjs/vite-plugin"
import packageJson from "./package.json" with { type: "json" }
import { SERVICES, streamingServices } from "./src/constants/streamingServices.ts"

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
		// once the page's HTML is parsed rather than once its images and scripts have loaded, so posters already in
		// the page get their badges a moment sooner
		...Object.values(SERVICES).map(({ script, matches }) => ({
			js: [script],
			matches: [...matches],
			run_at: "document_end" as const,
		})),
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
	// scripting starts streamBuddy in the streaming tabs already open when it's installed (no warning, so no new
	// approval for people updating); alarms only drives the sideloaded copy's reload-on-rebuild check
	permissions: env.RELEASE ? ["storage", "activeTab", "scripting"] : ["storage", "activeTab", "scripting", "alarms"],
	host_permissions: [
		// the streaming sites already have content scripts, so this asks for nothing new (Chrome shows the same warning
		// and updates without a new approval); it lets the welcome page find, and the install start in, tabs already open
		...streamingServices.flatMap((service) => SERVICES[service].matches),
		"https://letterboxd.com/*",
		"https://caching.graphql.imdb.com/*",
		"https://www.rottentomatoes.com/*",
	],
	icons: {
		16: "src/assets/Logo/icon-16.png",
		48: "src/assets/Logo/icon-48.png",
		96: "src/assets/Logo/icon-96.png",
		128: "src/assets/Logo/icon-128.png",
		400: "src/assets/Logo/icon-400.png",
	},
	homepage_url: "https://github.com/jgreen417/streambuddy",
} as ManifestV3Export
