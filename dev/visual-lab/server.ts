// Loopback HTTP server for the visual lab's control panel: static panel assets, a small JSON API over the LabApi
// contract, and an SSE stream of lab events. node:http only, with no browser or Playwright imports, so the module can
// be imported and tested without launching Chromium.

import { readFile } from "node:fs/promises"
import { createServer, type IncomingMessage, type ServerResponse } from "node:http"
import path from "node:path"

import {
	DEFAULT_SETTINGS,
	isRatingsProfile,
	isViewport,
	requireString,
	type LabApi,
	type LabEvent,
	type LabSettings,
	type SessionConfig,
} from "./model"

/** JSON bodies larger than this are rejected before the lab sees them. */
const MAX_BODY_BYTES = 1024 * 1024
const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
/** Only requests addressed to the loopback names the server binds are answered. */
const LOOPBACK_HOST = /^(localhost|127\.0\.0\.1)(:\d{1,5})?$/i

export interface LabServerOptions {
	/** Port to bind on 127.0.0.1; 0 (the default) picks a free port. */
	port?: number
	/** Directory holding the panel's index.html, panel.js and panel.css. Defaults to `panel` beside this module. */
	panelDir?: string
	/** Directory holding screenshots the panel can reload. Defaults to `dev/.lab/shots`. */
	shotsDir?: string
}

export interface LabServerHandle {
	url: string
	port: number
	close(): Promise<void>
}

/**
 * Start the panel's loopback HTTP server. The server only ever listens on 127.0.0.1, rejects non-loopback Host headers,
 * cross-origin POSTs and non-JSON bodies, and never lists directories. Session mutations stay serialised inside the
 * LabApi; the server only validates and forwards.
 */
export async function startLabServer(lab: LabApi, options: LabServerOptions = {}): Promise<LabServerHandle> {
	const panelDir = path.resolve(options.panelDir ?? defaultPanelDir())
	const shotsDir = path.resolve(options.shotsDir ?? "dev/.lab/shots")
	const sseClients = new Set<ServerResponse>()

	const handler = (request: IncomingMessage, response: ServerResponse): void => {
		// A client that goes away mid-response (a closed panel tab) must not raise an unhandled 'error' event.
		response.on("error", () => {
			/* the connection is already gone; there is nothing to answer */
		})
		void handle(request, response).catch((error: unknown) => {
			if (response.headersSent) {
				response.destroy()
				return
			}
			sendJson(response, errorStatus(error), { error: errorMessage(error) })
		})
	}

	async function handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
		const method = request.method ?? "GET"
		const host = request.headers.host
		if (!host || !LOOPBACK_HOST.test(host)) throw new HttpError(403, "requests are only served to loopback hosts")
		if (method === "POST") {
			const origin = request.headers.origin
			const ownOrigin = `http://${host}`
			if (origin && origin.toLowerCase() !== ownOrigin.toLowerCase()) {
				throw new HttpError(403, "cross-origin requests are rejected")
			}
		}

		const requestUrl = new URL(request.url ?? "/", `http://${host}`)
		const pathname = requestUrl.pathname

		if (method === "GET") {
			if (pathname === "/") return sendPanelFile(response, "index.html", "text/html; charset=utf-8")
			if (pathname === "/panel.js") return sendPanelFile(response, "panel.js", "text/javascript; charset=utf-8")
			if (pathname === "/panel.css") return sendPanelFile(response, "panel.css", "text/css; charset=utf-8")
			if (pathname === "/api/status") return sendJson(response, 200, lab.status())
			if (pathname === "/api/states") {
				const states =
					requestUrl.searchParams.get("refresh") === "1" ? await lab.refreshStates() : await lab.listStates()
				const status = lab.status()
				return sendJson(response, 200, {
					states,
					capturesDir: status.capturesDir,
					problems: status.problems,
				})
			}
			if (pathname === "/api/events") return handleEvents(request, response)
			if (pathname === "/api/state-shot") return sendStateShot(response, requestUrl)
			if (pathname.startsWith("/api/shots/")) return sendShot(response, pathname.slice("/api/shots/".length))
			throw new HttpError(404, `no route for GET ${pathname}`)
		}

		if (method === "POST") {
			if (pathname === "/api/open") {
				await openState(response, await readJsonBody(request))
				return
			}
			if (pathname === "/api/viewport") {
				const body = asRecord(await readJsonBody(request))
				if (!isViewport(body.viewport)) throw new HttpError(400, "viewport must be { width, height }")
				await lab.setViewport(body.viewport)
				return sendOk(response)
			}
			if (pathname === "/api/profile") {
				const body = asRecord(await readJsonBody(request))
				if (!isRatingsProfile(body.profile)) throw new HttpError(400, "profile must be mixed, high or low")
				await lab.setProfile(body.profile)
				return sendOk(response)
			}
			if (pathname === "/api/settings") {
				await lab.setSettings(sanitizeSettings(await readJsonBody(request)))
				return sendOk(response)
			}
			if (pathname === "/api/close") {
				await discardBody(request)
				await lab.closeSession()
				return sendOk(response)
			}
			if (pathname === "/api/reload") {
				await discardBody(request)
				await lab.reloadPage()
				return sendOk(response)
			}
			if (pathname === "/api/rebuild") {
				await discardBody(request)
				await lab.rebuild()
				return sendOk(response)
			}
			if (pathname === "/api/shot") {
				await discardBody(request)
				return sendJson(response, 200, await lab.screenshot())
			}
			if (pathname === "/api/inspect") {
				await discardBody(request)
				return sendJson(response, 200, await lab.checkInspector())
			}
			throw new HttpError(404, `no route for POST ${pathname}`)
		}

		throw new HttpError(404, `no route for ${method} ${pathname}`)
	}

	/** Start a mutation on the lab and answer with the resulting status. */
	function sendOk(response: ServerResponse): void {
		sendJson(response, 200, { ok: true, status: lab.status() })
	}

	async function openState(response: ServerResponse, rawBody: unknown): Promise<void> {
		const body = asRecord(rawBody)
		const stateId = stringField(body, "stateId")
		const options: Partial<SessionConfig> = {}
		if (body.viewport !== undefined) {
			if (!isViewport(body.viewport)) throw new HttpError(400, "viewport must be { width, height }")
			options.viewport = body.viewport
		}
		if (body.profile !== undefined) {
			if (!isRatingsProfile(body.profile)) throw new HttpError(400, "profile must be mixed, high or low")
			options.profile = body.profile
		}
		if (body.settings !== undefined) {
			// The panel sends partial settings; the lab merges them over the config it is already holding.
			options.settings = sanitizeSettings(body.settings) as LabSettings
		}
		if (body.interactive !== undefined) {
			if (typeof body.interactive !== "boolean") throw new HttpError(400, "interactive must be a boolean")
			options.interactive = body.interactive
		}
		await lab.openState(stateId, options)
		sendOk(response)
	}

	async function sendPanelFile(response: ServerResponse, name: string, contentType: string): Promise<void> {
		let body: Buffer
		try {
			body = await readFile(path.join(panelDir, name))
		} catch (error) {
			if (isErrno(error, "ENOENT")) throw new HttpError(404, `panel asset not found: ${name}`)
			throw error
		}
		sendBuffer(response, 200, contentType, body)
	}

	async function sendShot(response: ServerResponse, encodedName: string): Promise<void> {
		let name: string
		try {
			name = decodeURIComponent(encodedName)
		} catch {
			throw new HttpError(400, "invalid screenshot file name")
		}
		if (!isShotName(name)) throw new HttpError(400, "screenshot file names must be plain .png files")
		const file = path.resolve(shotsDir, name)
		if (path.dirname(file) !== shotsDir) throw new HttpError(400, "screenshot path escapes the shots directory")
		sendBuffer(response, 200, "image/png", await readPngFile(file, `screenshot not found: ${name}`))
	}

	async function sendStateShot(response: ServerResponse, requestUrl: URL): Promise<void> {
		const id = requestUrl.searchParams.get("id")
		if (!id) throw new HttpError(400, "id query parameter is required")
		const states = await lab.listStates()
		const state = states.find((candidate) => candidate.id === id)
		if (!state) throw new HttpError(404, `unknown state: ${id}`)
		if (!state.captureShot) throw new HttpError(404, `state has no captured screenshot: ${id}`)
		const shot = path.resolve(state.captureShot)
		if (!shot.toLowerCase().endsWith(".png")) throw new HttpError(404, `captured screenshot is not a png: ${id}`)
		if (state.captureDir) {
			const captureDir = path.resolve(state.captureDir)
			if (!isInsideDir(captureDir, shot)) {
				throw new HttpError(404, `captured screenshot is outside its capture directory: ${id}`)
			}
		}
		sendBuffer(response, 200, "image/png", await readPngFile(shot, `captured screenshot not found: ${id}`))
	}

	function handleEvents(request: IncomingMessage, response: ServerResponse): void {
		response.writeHead(200, {
			"content-type": "text/event-stream; charset=utf-8",
			"cache-control": "no-cache, no-transform",
			connection: "keep-alive",
		})
		const writeEvent = (event: LabEvent): void => {
			if (response.writableEnded || response.destroyed) return
			response.write(`data: ${JSON.stringify(event)}\n\n`)
		}
		writeEvent({ type: "status", status: lab.status() })
		const unsubscribe = lab.subscribe(writeEvent)
		let cleanedUp = false
		const cleanup = (): void => {
			if (cleanedUp) return
			cleanedUp = true
			sseClients.delete(response)
			unsubscribe()
		}
		sseClients.add(response)
		request.on("close", cleanup)
		response.on("close", cleanup)
		response.on("error", cleanup)
	}

	/**
	 * A mutation's JSON body. Routes that read fields require one; acting routes accept `{}` or no body, but the
	 * request still has to declare JSON so a cross-site form post cannot reach the lab (the Origin check is the
	 * first line of defence, this is the second).
	 */
	async function readMutationBody(request: IncomingMessage, bodyRequired = false): Promise<unknown> {
		const contentType = request.headers["content-type"] ?? ""
		if (!contentType.toLowerCase().startsWith("application/json")) {
			throw new HttpError(400, "content-type must be application/json")
		}
		const raw = await readBody(request)
		if (!raw.trim()) {
			if (bodyRequired) throw new HttpError(400, "request body is required")
			return {}
		}
		try {
			return JSON.parse(raw)
		} catch {
			throw new HttpError(400, "request body must be valid JSON")
		}
	}

	async function readJsonBody(request: IncomingMessage): Promise<unknown> {
		return readMutationBody(request, true)
	}

	async function discardBody(request: IncomingMessage): Promise<void> {
		await readMutationBody(request)
	}

	async function readBody(request: IncomingMessage): Promise<string> {
		const declared = Number(request.headers["content-length"] ?? "")
		if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) {
			throw new HttpError(400, "request body is too large")
		}
		const chunks: Buffer[] = []
		let size = 0
		for await (const chunk of request) {
			const buffer: Buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
			size += buffer.length
			if (size > MAX_BODY_BYTES) throw new HttpError(400, "request body is too large")
			chunks.push(buffer)
		}
		return Buffer.concat(chunks).toString("utf8")
	}

	const server = createServer(handler)
	const port = options.port ?? 0
	if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error(`invalid lab server port: ${port}`)
	await new Promise<void>((resolve, reject) => {
		const onError = (error: Error): void => {
			server.off("listening", onListening)
			reject(error)
		}
		const onListening = (): void => {
			server.off("error", onError)
			resolve()
		}
		server.once("error", onError)
		server.once("listening", onListening)
		server.listen(port, "127.0.0.1")
	})
	const address = server.address()
	if (!address || typeof address === "string") throw new Error("the lab server did not bind a TCP port")

	let closed = false
	const close = async (): Promise<void> => {
		if (closed) return
		closed = true
		for (const client of sseClients) {
			try {
				client.end()
			} catch {
				// The event-stream client may already have disconnected.
			}
		}
		sseClients.clear()
		await new Promise<void>((resolve) => {
			server.close(() => resolve())
			// Nothing is expected to outlive close(); drop keep-alive and event-stream sockets so it cannot hang.
			server.closeAllConnections()
		})
	}
	return { url: `http://127.0.0.1:${address.port}`, port: address.port, close }
}

/** Resolve the bundled `panel/` directory beside this module (Node 26 provides `import.meta.dirname`). */
function defaultPanelDir(): string {
	const here: string | undefined = import.meta.dirname ?? (typeof __dirname === "string" ? __dirname : undefined)
	if (!here) throw new Error("cannot resolve the visual lab directory")
	return path.resolve(here, "panel")
}

class HttpError extends Error {
	readonly status: number
	constructor(status: number, message: string) {
		super(message)
		this.status = status
	}
}

function errorStatus(error: unknown): number {
	return error instanceof HttpError ? error.status : 500
}

function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error)
}

function sendJson(response: ServerResponse, status: number, value: unknown): void {
	sendBuffer(response, status, "application/json; charset=utf-8", Buffer.from(JSON.stringify(value)))
}

function sendBuffer(response: ServerResponse, status: number, contentType: string, body: Buffer): void {
	response.writeHead(status, {
		"content-type": contentType,
		"content-length": body.length,
		"cache-control": "no-store",
	})
	response.end(body)
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value)
}

function asRecord(value: unknown): Record<string, unknown> {
	if (!isRecord(value)) throw new HttpError(400, "request body must be a JSON object")
	return value
}

function stringField(body: Record<string, unknown>, property: string): string {
	try {
		return requireString(body, property)
	} catch (error) {
		throw new HttpError(400, errorMessage(error))
	}
}

/** Keep only known LabSettings keys, ignore unknown ones, and reject known keys carrying the wrong value type. */
function sanitizeSettings(value: unknown): Partial<LabSettings> {
	const body = asRecord(value)
	const settings: Partial<LabSettings> = {}
	for (const key of Object.keys(DEFAULT_SETTINGS) as (keyof LabSettings)[]) {
		const provided = body[key]
		if (provided === undefined) continue
		switch (key) {
			case "badgeStyle":
				settings.badgeStyle = requireText(provided, "settings.badgeStyle")
				break
			case "friendsStyle":
				settings.friendsStyle = requireText(provided, "settings.friendsStyle")
				break
			case "ratingSources":
				if (!isRatingSources(provided)) {
					throw new HttpError(400, "settings.ratingSources must be both, letterboxd, imdb or tmdb")
				}
				settings.ratingSources = provided
				break
			case "signedIn":
				if (typeof provided !== "boolean") throw new HttpError(400, "settings.signedIn must be a boolean")
				settings.signedIn = provided
				break
		}
	}
	return settings
}

function isRatingSources(value: unknown): value is LabSettings["ratingSources"] {
	return value === "both" || value === "letterboxd" || value === "imdb" || value === "tmdb"
}

function requireText(value: unknown, property: string): string {
	if (typeof value !== "string" || !value) throw new HttpError(400, `${property} must be a non-empty string`)
	return value
}

/** A screenshot served from the shots directory: a bare `.png` file name, never a path. */
function isShotName(name: string): boolean {
	return (
		name.length > 0 &&
		name.toLowerCase().endsWith(".png") &&
		!name.includes("/") &&
		!name.includes("\\") &&
		!name.includes("\0") &&
		name !== "." &&
		name !== ".."
	)
}

function isInsideDir(directory: string, file: string): boolean {
	const relative = path.relative(directory, file)
	return relative !== "" && !relative.startsWith("..") && !path.isAbsolute(relative)
}

async function readPngFile(file: string, missingMessage: string): Promise<Buffer> {
	let body: Buffer
	try {
		body = await readFile(file)
	} catch (error) {
		if (isErrno(error, "ENOENT") || isErrno(error, "EISDIR")) throw new HttpError(404, missingMessage)
		throw error
	}
	if (body.length < PNG_MAGIC.length || !body.subarray(0, PNG_MAGIC.length).equals(PNG_MAGIC)) {
		throw new HttpError(404, "file is not a png screenshot")
	}
	return body
}

function isErrno(error: unknown, code: string): boolean {
	return typeof error === "object" && error !== null && (error as { code?: string }).code === code
}
