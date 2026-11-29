import { defineManifest } from "@crxjs/vite-plugin"
import process from "node:process"
import ManifestConfig from "./manifest.config.ts"
import { SERVICES } from "./src/constants/streamingServices.ts"

export default defineManifest(() => ({
	...ManifestConfig,
	// AMO caps an add-on's name at 50 characters, so the Firefox build keeps the short brand title while the Chrome
	// one names two services for store search (manifest.config.ts)
	name: "streamBuddy - Letterboxd & IMDb Ratings",
	author: "Josh Green",
	icons: {
		16: "src/assets/Logo/icon.svg",
		48: "src/assets/Logo/icon.svg",
		96: "src/assets/Logo/icon.svg",
		128: "src/assets/Logo/icon.svg",
		400: "src/assets/Logo/icon.svg",
	},
	browser_specific_settings: {
		gecko: {
			// permanent: Firefox identifies the add-on by this, so it must never change after the first upload
			id: "streambuddy@jgreen417",
			strict_min_version: "140.0",
			data_collection_permissions: {
				// title names go to TMDb, Letterboxd and IMDb; the user's TMDb key and Letterboxd username go to those sites
				required: ["websiteContent", "authenticationInfo"],
			},
		},
	},
	manifest_version: 3,
	background: {
		scripts: ["src/background/index.ts"],
		type: "module",
		persistent: false,
	},
	permissions: [
		"storage",
		"activeTab",
		// alarms only drives the sideloaded copy's reload-on-rebuild check
		...(process.env.RELEASE ? [] : ["alarms"]),
		...Object.values(SERVICES).flatMap(({ matches }) => matches),
	],
}))
