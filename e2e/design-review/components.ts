// Actual-source component captures: the real inspector or playback overlay bundled with esbuild on its own, on a
// plain page. Used where the extension's full player/service flow cannot deterministically reach a state on a
// fixture (the overlay needs a skip event, and the preview command wants the inspector without a service), and always
// labelled as a component capture, never confused with an extension capture.
//
// The browser-boundary mocks are deliberately tiny (extension URL resolution, a settings read) and exist only so the
// real source modules load; no DOM or component behaviour is reimplemented here.
import { build } from "esbuild"
import { readFileSync } from "node:fs"
import { createRequire } from "node:module"
import path from "node:path"
import { dbCache } from "../visual/ratings"
import type { ComponentId } from "./model"
import { COMPONENTS_CACHE_DIR, DESIGN_REVIEW_DIR, atomicWrite } from "./paths"
import { sha256 } from "./provenance"

export interface ComponentDefinition {
	id: ComponentId
	label: string
	/** Whether this component can be shown in the preview command (real source, mocked boundaries only). */
	preview: boolean
	html: string
	/** Selector that must be visible once the component's real source has mounted. */
	readySelector: string
	/** Bundles the component from `sourceRoot`, the checkout (or revision copy) of the side being captured. */
	bundle(sourceRoot: string): Promise<string>
}

const fontPlugin = (src: string) => ({
	name: "component-fonts",
	setup(pluginBuild: import("esbuild").PluginBuild) {
		pluginBuild.onResolve({ filter: /^@\// }, ({ path: file }) => ({
			path: path.join(src, file.slice(2)) + (file.endsWith(".ts") ? "" : ".ts"),
		}))
		// the bundled font file, as a data URL instead of an extension URL
		pluginBuild.onResolve({ filter: /\?url$/ }, ({ path: file, resolveDir }) => ({
			path: createRequire(import.meta.url).resolve(file.replace(/\?url$/, ""), { paths: [resolveDir] }),
			namespace: "font",
		}))
		pluginBuild.onLoad({ filter: /.*/, namespace: "font" }, ({ path: file }) => ({
			contents: `export default "data:font/woff2;base64,${readFileSync(file).toString("base64")}"`,
		}))
		// a module declaring the extension globals for the browser build; components run on a plain page
		pluginBuild.onResolve({ filter: /^webextension-polyfill$/ }, () => ({
			path: "webextension-polyfill",
			namespace: "extension-shim",
		}))
		pluginBuild.onLoad({ filter: /.*/, namespace: "extension-shim" }, () => ({
			contents: `const browser = globalThis.browser ?? { runtime: { getURL: (url) => url } }; export default browser; export { browser };`,
		}))
	},
})

async function bundle(entry: string, sourceRoot: string): Promise<string> {
	const src = path.join(sourceRoot, "src")
	const result = await build({
		stdin: { contents: entry, resolveDir: src, loader: "ts" },
		bundle: true,
		write: false,
		format: "iife",
		logLevel: "error",
		plugins: [fontPlugin(src)],
	})
	return result.outputFiles[0].text
}

const bundles = new Map<string, Promise<string>>()

function memoBundle(id: ComponentId, entry: string, sourceRoot: string): Promise<string> {
	const key = `${id}-${sha256(sourceRoot).slice(0, 12)}`
	const existing = bundles.get(key)
	if (existing) return existing
	const built = bundle(entry, sourceRoot).then(async (text) => {
		await atomicWrite(path.join(COMPONENTS_CACHE_DIR, `${key}.js`), text)
		return text
	})
	bundles.set(key, built)
	return built
}

const PLAYER_HTML = `<body style="margin:0;background:#101010">
	<div id="player" style="position:relative;width:1280px;height:720px;background:radial-gradient(circle at 40% 40%,#3a4250,#101318 70%)"></div>
</body>`

const OVERLAY_DRIVER = `
	globalThis.browser = { runtime: { getURL: (url) => url } }
	import { PlayerOverlay } from "@/playback/overlay"
	const overlay = new PlayerOverlay(() => document.getElementById("player"))
	window.notice = (text, actions) => overlay.showNotice(text, actions.map((action) => ({ ...action, run() {} })), 1e9)
	window.controls = (parts, rate, presets) => {
		overlay.renderSpeed(rate, presets, () => {})
		overlay.renderTime(parts, () =>
			overlay.openTimeMenu(
				{ isEpisode: false, endsAt: Date.now() + 74 * 60_000, stopAtEnd: false },
				{ setSleep() {}, setEnd() {}, cancel() {} },
			),
		)
		overlay.showControls(true)
	}
	document.body.dataset.componentReady = "overlay"
`

const INSPECTOR_HTML = `<body style="margin:0;background:#141414;font-family:system-ui,sans-serif">
	<div style="padding:40px">
		<div id="card" style="position:relative;width:280px">
			<div data-sb-art style="width:280px;height:158px;border-radius:6px;overflow:hidden;background:#2a2a2a">
				<img src="data:image/svg+xml;utf8,${encodeURIComponent(
					'<svg xmlns="http://www.w3.org/2000/svg" width="280" height="158"><rect width="280" height="158" fill="#3a3f4a"/><circle cx="90" cy="70" r="40" fill="#8a93a8" opacity="0.6"/></svg>',
				)}" style="width:100%;height:100%" />
			</div>
		</div>
	</div>
</body>`

/** The same fixture data the Netflix fixture page is drawn with, as a captured real component. */
function inspectorDriver(): string {
	const today = new Date().toISOString().split("T")[0]
	const data = dbCache(today, "both")["Past Lives"]
	const entry = JSON.stringify(data)
	return `
		globalThis.browser = { runtime: { getURL: (url) => url }, storage: { sync: { get: async () => ({ settings: { General: { friendsRatings: true, friendsStyle: "labels", badgeStyle: "classic", markWatched: true } } }) } } }
		import { attachInspector } from "@/content-script/inspector"
		import { installPageFeatureStyle } from "@/utils/page-feature-styles"
		installPageFeatureStyle()
		const data = ${entry}
		const badge = document.createElement("a")
		badge.className = "sb-card-rating"
		badge.href = "https://letterboxd.com/film/past-lives/"
		badge.target = "_blank"
		badge.setAttribute("aria-label", data.title)
		const card = document.getElementById("card")
		card.append(badge)
		attachInspector(badge, data, { watched: 4.5, watchlist: false }, "Netflix", true, "Past Lives")
		document.body.dataset.componentReady = "inspector"
	`
}

export const COMPONENTS: Record<ComponentId, ComponentDefinition> = {
	overlay: {
		id: "overlay",
		label: "Timer and skip notice overlay (real src/playback/overlay.ts, mocked player)",
		preview: true,
		html: PLAYER_HTML,
		readySelector: "#player",
		bundle: (sourceRoot) => memoBundle("overlay", OVERLAY_DRIVER, sourceRoot),
	},
	inspector: {
		id: "inspector",
		label: "Card inspector (real src/content-script/inspector.ts, mocked extension boundary)",
		preview: true,
		html: INSPECTOR_HTML,
		readySelector: "#card",
		bundle: (sourceRoot) => memoBundle("inspector", inspectorDriver(), sourceRoot),
	},
}

export function componentDefinition(id: ComponentId): ComponentDefinition {
	const definition = COMPONENTS[id]
	if (!definition) throw new Error(`unknown component: ${id}`)
	return definition
}

/** Where the preview command should look for the built component bundle (diagnostics only). */
export const componentCacheDir = path.join(DESIGN_REVIEW_DIR, "..", ".design-review", "cache", "components")
