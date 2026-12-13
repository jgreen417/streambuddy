// `npm run lab` — starts the visual lab and prints the control-panel URL.
//
//   npm run lab                                  fixtures only, watch src/ for rebuilds
//   npm run lab -- --captures ~/captures         also list saved live pages from e2e/sites captures
//   npm run lab -- --state fixture-netflix-browse --open
//   npm run lab -- --headless --no-watch         for scripts and CI-like use
import { spawn } from "node:child_process"
import { parseArgs } from "node:util"
import { Lab } from "./lab"

const { values } = parseArgs({
	options: {
		captures: { type: "string" },
		state: { type: "string" },
		port: { type: "string" },
		headless: { type: "boolean", default: false },
		open: { type: "boolean", default: false },
		"no-watch": { type: "boolean", default: false },
		"no-build": { type: "boolean", default: false },
		help: { type: "boolean", default: false },
	},
})

if (values.help) {
	console.log(
		[
			"npm run lab -- [options]",
			"  --captures <dir>   scan saved live pages in the e2e/sites capture format",
			"  --state <id>       open a state once the lab is up",
			"  --port <n>         panel port (default: pick a free one)",
			"  --headless         run Chromium without a window (screenshots still work)",
			"  --no-watch         do not rebuild the extension when src/ changes",
			"  --no-build         reuse the existing e2e/.build/chrome build",
			"  --open             open the control panel in the default browser",
			"",
			"Fixture states need no captures, network, account or API key.",
			"Captured states: npm run sites:capture (signed-in browser, see e2e/sites/README.md).",
		].join("\n"),
	)
	process.exit(0)
}

const lab = new Lab({
	capturesDir: values.captures ?? process.env.SB_LAB_CAPTURES,
	headless: values.headless!,
	watch: !values["no-watch"],
	skipBuild: values["no-build"],
	port: values.port ? Number(values.port) : 0,
})
try {
	await lab.start()
	if (values.state) await lab.openState(values.state)
	const panel = lab.panelUrl
	console.log("")
	console.log(`StreamBuddy visual lab${panel ? `: ${panel}` : " (panel server disabled)"}`)
	if (!values.captures && !process.env.SB_LAB_CAPTURES)
		console.log("No captures directory configured: showing the bundled fixture states only.")
	console.log("Panel is loopback-only. Ctrl-C stops the lab and closes the development browser.")
	if (values.open && panel) {
		const opener = spawn(process.platform === "darwin" ? "open" : "xdg-open", [panel], { stdio: "ignore" })
		opener.on("error", (error) => console.error(`could not open the panel in a browser: ${error.message}`))
	}
	// Ctrl-C or a supervisor's SIGTERM both stop the lab (browser, build watcher, panel server) before exiting
	await new Promise<void>((resolve) => {
		process.once("SIGINT", resolve)
		process.once("SIGTERM", resolve)
	})
	await lab.stop()
} catch (error) {
	console.error(error instanceof Error ? error.message : error)
	await lab.stop()
	process.exit(1)
}
