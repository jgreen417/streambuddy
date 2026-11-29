import { defineConfig } from "@playwright/test"

// Lets the tests answer the extension's own requests (its service worker's TMDb lookups) like the pages'.
process.env.PW_EXPERIMENTAL_SERVICE_WORKER_NETWORK_EVENTS = "1"

// Visual checks: the built extension in headless Chromium on saved copies of Netflix, Prime Video and Max.
// npm run test:visual builds the extension and checks every badge's placement.
export default defineConfig({
	testDir: "e2e/visual",
	testMatch: "**/*.visual.ts",
	globalSetup: "./e2e/visual/global-setup.ts",
	outputDir: "e2e/.results",
	fullyParallel: true,
	workers: process.env.CI ? 2 : undefined,
	timeout: 60_000,
	reporter: [["list"], ["html", { outputFolder: "e2e/.report", open: "never" }]],
	projects: [
		{ name: "fixtures", testIgnore: "**/captured.visual.ts" },
		// pages saved from the live sites, kept in the private streambuddy-sites repo
		{ name: "saved pages", testMatch: "**/captured.visual.ts" },
	],
})
