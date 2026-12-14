// `npm run visual:preview`: look at one real component, or at the real extension, without taking a capture.
//
// Component mode (the default) bundles the actual source module from components.ts — the inspector or the playback
// overlay — with the same esbuild pipeline captures use (real modules, real design tokens, the bundled font, only the
// extension boundaries mocked), and serves it from a loopback-only page that says, prominently, that it is simulated.
// It is deliberately a different page from the extension: no service fixture, no extension chrome.
//
// Extension mode reuses the existing visual lab (dev/visual-lab) and opens its real, built extension on the Netflix
// browse fixture; it returns the lab panel URL so the developer can drive the real thing.
import { spawn } from "node:child_process"
import { existsSync } from "node:fs"
import { createServer } from "node:http"
import type { AddressInfo } from "node:net"
import path from "node:path"
import { componentDefinition, type ComponentDefinition } from "./components"
import type { ComponentId, Scope } from "./model"
import { REPO_ROOT } from "./paths"

export interface PreviewOptions {
	/** Which part of the product to preview; component mode maps playback to the overlay, everything else to the inspector. */
	scope?: Scope
	/** Explicit component override for component mode. */
	component?: ComponentId
	mode?: "component" | "extension"
	/** Port for the component-mode server; 0 (the default) picks a free one. */
	port?: number
	/** Open the returned URL in the developer's browser. */
	open?: boolean
	/** Stop the preview automatically after this many milliseconds (automation and smoke checks). */
	timeoutMs?: number
	log?: (line: string) => void
}

export interface PreviewSession {
	url: string
	mode: "component" | "extension"
	close(): Promise<void>
}

/** The banner every component-mode page shows, so it can never be mistaken for a real extension capture. */
export const COMPONENT_PREVIEW_BANNER = "SIMULATED COMPONENT PREVIEW — real source, mocked boundaries"

const EXTENSION_FIXTURE_STATE = "fixture-netflix-browse"
const BUILD_DIR = path.join(REPO_ROOT, "e2e/.build/chrome")

function componentFor(options: PreviewOptions): ComponentId {
	if (options.component) return options.component
	return options.scope === "playback" ? "overlay" : "inspector"
}

function escapeHtml(value: string): string {
	return value
		.replaceAll("&", "&amp;")
		.replaceAll("<", "&lt;")
		.replaceAll(">", "&gt;")
		.replaceAll('"', "&quot;")
		.replaceAll("'", "&#39;")
}

/** Splits a component's standalone `<body>` HTML into its inner markup and body style, keeping the component intact. */
function componentBody(definition: ComponentDefinition): { inner: string; style: string } {
	const match = /<body([^>]*)>([\s\S]*?)<\/body>/i.exec(definition.html)
	if (!match) return { inner: definition.html, style: "" }
	const style = /style="([^"]*)"/i.exec(match[1])?.[1] ?? ""
	return { inner: match[2], style }
}

/**
 * The real component, driven exactly the way the visual suite drives it after mounting (focus opens the inspector; a
 * skip notice is shown on the overlay), inside a page that cannot be confused with an extension capture.
 */
const PREVIEW_DRIVER = `(() => {
	try {
		const ready = document.body.dataset.componentReady
		if (ready === "inspector") {
			const badge = document.querySelector(".sb-card-rating")
			if (badge instanceof HTMLElement) badge.focus()
		} else if (ready === "overlay" && typeof window.notice === "function") {
			window.notice("Skipped intro", [{ label: "Undo" }, { label: "Stop skipping", quiet: true }])
		}
	} catch (error) {
		console.error("the component preview could not drive the component", error)
	}
})()`

/**
 * The extension boundary the component modules see while the bundle evaluates. components.ts mocks the storage/URL
 * boundary inside its driver, but ES module imports run before that driver code, so webext-bridge needs a browser
 * object at evaluation time. This is a boundary mock only: no component behaviour is reimplemented.
 */
const BOUNDARY_PRELUDE = `(() => {
	const boundary = globalThis.browser || (globalThis.browser = {})
	const callable = () => {}
	const noop = { addListener: callable, removeListener: callable, hasListener: () => false }
	boundary.runtime = boundary.runtime || {}
	if (!boundary.runtime.getURL) boundary.runtime.getURL = (url) => url
	if (!boundary.runtime.connect)
		boundary.runtime.connect = () => ({
			name: "preview",
			postMessage: callable,
			disconnect: callable,
			onMessage: noop,
			onDisconnect: noop,
		})
	if (!boundary.runtime.sendMessage) boundary.runtime.sendMessage = () => Promise.resolve({})
	boundary.runtime.onMessage = boundary.runtime.onMessage || noop
	boundary.runtime.onConnect = boundary.runtime.onConnect || noop
	if (!boundary.runtime.getManifest) boundary.runtime.getManifest = () => ({ version: "preview" })
	boundary.storage = boundary.storage || {}
	for (const area of ["sync", "local"]) {
		if (!boundary.storage[area])
			boundary.storage[area] = {
				get: () => Promise.resolve({}),
				set: () => Promise.resolve(),
				remove: () => Promise.resolve(),
				onChanged: noop,
			}
	}
	boundary.storage.onChanged = boundary.storage.onChanged || noop
	boundary.tabs = boundary.tabs || { query: () => Promise.resolve([]) }
	// Vite defines for the production bundle; harmless preview values for the real modules that read them
	const defines = {
		__SIDELOAD__: false,
		__VERSION__: "preview",
		__NAME__: "streambuddy",
		__DISPLAY_NAME__: "streamBuddy",
		__CHANGELOG__: "",
		__GITHUB_URL__: "",
		__TMDB_TOKEN__: "preview-built-in",
		__LETTERBOXD_USERNAME__: "",
		__BUILD_ID__: "preview",
	}
	for (const [name, value] of Object.entries(defines)) if (typeof globalThis[name] === "undefined") globalThis[name] = value
})()`

/** Inline script content cannot be allowed to close its own tag early, whatever the bundle contains. */
const inlineScript = (code: string) => code.replaceAll(/<\/script/gi, "<\\/script")

function previewPage(definition: ComponentDefinition, bundle: string): string {
	const body = componentBody(definition)
	const label = escapeHtml(definition.label)
	const id = escapeHtml(definition.id)
	return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${COMPONENT_PREVIEW_BANNER} · ${id}</title>
<style>
	html, body { margin: 0; }
	body { margin: 0; background: #151312; color: #fbf4ec; font: 14px/1.5 system-ui, -apple-system, "Segoe UI", sans-serif; }
	.preview-bar { position: sticky; top: 0; z-index: 2147483001; display: flex; align-items: center; gap: 14px; flex-wrap: wrap; padding: 10px 18px; background: #1b1918; border-bottom: 2px solid #e38056; box-shadow: 0 8px 24px rgba(0, 0, 0, 0.45); }
	.preview-banner { font-weight: 800; letter-spacing: 0.04em; color: #e38056; text-transform: uppercase; font-size: 12.5px; }
	.preview-detail { color: #a39b93; font-size: 12px; }
	.preview-bar a { color: #fbf4ec; font-size: 12px; text-decoration: none; border: 1px solid rgba(251, 244, 236, 0.18); border-radius: 999px; padding: 3px 10px; }
	.preview-bar a:hover, .preview-bar a.is-current { border-color: #e38056; color: #e38056; }
	.preview-bar .spacer { margin-left: auto; }
	.preview-foot { position: fixed; right: 14px; bottom: 12px; z-index: 2147483001; padding: 6px 10px; border-radius: 8px; background: rgba(27, 25, 24, 0.92); border: 1px solid rgba(251, 244, 236, 0.16); color: #a39b93; font-size: 11px; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; pointer-events: none; }
	.preview-stage { position: relative; }
</style>
</head>
<body>
<header class="preview-bar">
	<span class="preview-banner">${COMPONENT_PREVIEW_BANNER}</span>
	<span class="preview-detail">${id} · real source module · extension boundaries mocked</span>
	<span class="spacer"></span>
	<span class="preview-detail">${label}</span>
	<a href="?component=inspector"${definition.id === "inspector" ? ' class="is-current"' : ""}>inspector</a>
	<a href="?component=overlay"${definition.id === "overlay" ? ' class="is-current"' : ""}>overlay</a>
</header>
<div class="preview-stage"${body.style ? ` style="${escapeHtml(body.style)}"` : ""}>
${body.inner}
</div>
<div class="preview-foot">component mode · loopback only · not an extension capture</div>
<script>${inlineScript(BOUNDARY_PRELUDE)}</script>
<script>${inlineScript(bundle)}</script>
<script>${inlineScript(PREVIEW_DRIVER)}</script>
</body>
</html>
`
}

function openInBrowser(url: string, log: (line: string) => void): void {
	const command = process.platform === "darwin" ? "open" : process.platform === "win32" ? "cmd" : "xdg-open"
	const args = process.platform === "win32" ? ["/c", "start", "", url] : [url]
	try {
		const child = spawn(command, args, { stdio: "ignore", detached: true })
		child.on("error", () => log(`could not open ${url} in a browser`))
		child.unref()
	} catch {
		log(`could not open ${url} in a browser`)
	}
}

function hostAllowed(host: string | undefined): boolean {
	if (!host) return true
	return /^(127\.0\.0\.1|localhost)(:\d+)?$/i.test(host)
}

function startComponentPreview(options: PreviewOptions, log: (line: string) => void): Promise<PreviewSession> {
	const requested = componentFor(options)
	// validate the component now, so an unknown choice fails before a server exists
	componentDefinition(requested)

	const server = createServer(async (request, response) => {
		const method = request.method ?? "GET"
		const requestUrl = new URL(request.url ?? "/", "http://127.0.0.1")
		if (method !== "GET" && method !== "HEAD") {
			response.writeHead(405, { allow: "GET, HEAD", "content-type": "text/plain; charset=utf-8" })
			response.end("method not allowed\n")
			return
		}
		if (!hostAllowed(request.headers.host)) {
			response.writeHead(403, { "content-type": "text/plain; charset=utf-8" })
			response.end("forbidden host\n")
			return
		}
		if (requestUrl.pathname === "/favicon.ico") {
			response.writeHead(204)
			response.end()
			return
		}
		if (requestUrl.pathname !== "/" && requestUrl.pathname !== "/index.html" && requestUrl.pathname !== "/preview") {
			response.writeHead(404, { "content-type": "text/plain; charset=utf-8" })
			response.end("not found\n")
			return
		}
		const requestedId = requestUrl.searchParams.get("component")
		const component: ComponentId = requestedId === "overlay" || requestedId === "inspector" ? requestedId : requested
		try {
			const definition = componentDefinition(component)
			const bundle = await definition.bundle(REPO_ROOT)
			const html = previewPage(definition, bundle)
			response.writeHead(200, {
				"content-type": "text/html; charset=utf-8",
				"cache-control": "no-store",
				"x-content-type-options": "nosniff",
			})
			response.end(method === "HEAD" ? undefined : html)
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error)
			log(`component preview failed: ${message}`)
			response.writeHead(500, { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" })
			response.end(`the ${component} preview could not be built: ${message}\n`)
		}
	})

	let closed = false
	let timer: NodeJS.Timeout | undefined
	const close = async (): Promise<void> => {
		if (closed) return
		closed = true
		if (timer) clearTimeout(timer)
		await new Promise<void>((resolve) => {
			server.close(() => resolve())
			server.closeAllConnections?.()
		})
	}

	return new Promise<PreviewSession>((resolve, reject) => {
		const onError = (error: Error) => reject(error)
		server.once("error", onError)
		server.listen(options.port ?? 0, "127.0.0.1", () => {
			server.off("error", onError)
			const address = server.address() as AddressInfo | null
			if (!address || typeof address === "string") {
				void close()
				reject(new Error("the component preview server did not announce a loopback port"))
				return
			}
			const url = `http://127.0.0.1:${address.port}/`
			if (options.timeoutMs && options.timeoutMs > 0) {
				timer = setTimeout(() => void close(), options.timeoutMs)
				timer.unref?.()
			}
			if (options.open) openInBrowser(url, log)
			log(`${COMPONENT_PREVIEW_BANNER} at ${url} (${requested})`)
			resolve({ url, mode: "component", close })
		})
	})
}

async function startExtensionPreview(options: PreviewOptions, log: (line: string) => void): Promise<PreviewSession> {
	const { openLab } = await import("../../dev/visual-lab/lab")
	const skipBuild = existsSync(path.join(BUILD_DIR, "manifest.json"))
	const lab = await openLab({ headless: true, watch: false, skipBuild, port: 0 })
	let closed = false
	let timer: NodeJS.Timeout | undefined
	const close = async (): Promise<void> => {
		if (closed) return
		closed = true
		if (timer) clearTimeout(timer)
		await lab.stop()
	}
	try {
		await lab.openState(EXTENSION_FIXTURE_STATE)
		const url = lab.panelUrl
		if (!url) throw new Error("the visual lab did not start its panel server")
		if (options.timeoutMs && options.timeoutMs > 0) {
			timer = setTimeout(() => void close(), options.timeoutMs)
			timer.unref?.()
		}
		if (options.open) openInBrowser(url, log)
		log(
			`extension preview: the real built extension on ${EXTENSION_FIXTURE_STATE} (not a simulated component) at ${url}`,
		)
		return { url, mode: "extension", close }
	} catch (error) {
		await close()
		throw error
	}
}

/**
 * Starts an interactive preview and returns its loopback URL plus an idempotent close(). `timeoutMs` stops it
 * automatically, which keeps automated smoke checks from leaving a server or browser behind.
 */
export async function startPreview(options: PreviewOptions = {}): Promise<PreviewSession> {
	const log = options.log ?? (() => {})
	const mode = options.mode ?? "component"
	return mode === "extension" ? startExtensionPreview(options, log) : startComponentPreview(options, log)
}
