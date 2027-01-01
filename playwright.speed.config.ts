import { defineConfig } from "@playwright/test"

// Lets the bench answer the extension's own requests (its service worker's lookups) like the pages'.
process.env.PW_EXPERIMENTAL_SERVICE_WORKER_NETWORK_EVENTS = "1"

// The speed bench (e2e/speed): one page at a time, so timings aren't shared with other browsers on the machine.
export default defineConfig({
	testDir: "e2e/speed",
	testMatch: "**/*.bench.ts",
	globalSetup: "./e2e/visual/global-setup.ts",
	outputDir: "e2e/.results/speed-runs",
	workers: 1,
	reporter: [["list"]],
})
