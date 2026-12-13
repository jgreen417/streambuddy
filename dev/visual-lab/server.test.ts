// @vitest-environment node

// Exercises the panel server against a stub LabApi: loopback routing, JSON validation, static assets, screenshots and
// the SSE stream. The panel itself is another worker's files, so the test writes a minimal panel into a temp directory.

import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { request as httpRequest } from "node:http"
import { tmpdir } from "node:os"
import path from "node:path"

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"

import type {
	InspectorReport,
	LabApi,
	LabEvent,
	LabListener,
	LabSettings,
	LabState,
	LabStatus,
	RatingsProfile,
	SessionConfig,
	Shot,
	Viewport,
} from "./model"
import { startLabServer, type LabServerHandle } from "./server"

/** A valid PNG header; content beyond the magic bytes is irrelevant to the server. */
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x00])

interface Call {
	method: string
	args: unknown[]
}

const netflixState: LabState = {
	id: "fixture-netflix-browse",
	kind: "fixture",
	service: "netflix",
	serviceName: "Netflix",
	name: "Browse",
	url: "https://www.netflix.com/browse",
	viewport: { width: 1440, height: 900 },
	badges: 27,
	interactive: false,
	limitations: [],
}

function captureState(captureDir: string, captureShot: string): LabState {
	return {
		id: "capture-netflix-browse",
		kind: "capture",
		service: "netflix",
		serviceName: "Netflix",
		name: "Captured browse",
		url: "https://www.netflix.com/browse",
		viewport: { width: 1440, height: 900 },
		interactive: true,
		captureDir,
		captureShot,
		limitations: ["frozen page"],
	}
}

class StubLab implements LabApi {
	readonly calls: Call[] = []
	readonly listeners = new Set<LabListener>()
	readonly states: LabState[]
	readonly statusValue: LabStatus
	readonly shot: Shot = {
		file: "shot-2.png",
		url: "/api/shots/shot-2.png",
		stateId: netflixState.id,
		at: "2026-12-13T00:01:00.000Z",
	}
	readonly inspectorReport: InspectorReport = {
		ok: true,
		title: "Stranger Things",
		badgeCount: 1,
		message: "inspector opened",
	}
	failOpenStateId: string | undefined

	constructor(states: LabState[], status: LabStatus) {
		this.states = states
		this.statusValue = status
	}

	recordsFor(method: string): Call[] {
		return this.calls.filter((call) => call.method === method)
	}

	async listStates(): Promise<LabState[]> {
		this.calls.push({ method: "listStates", args: [] })
		return this.states
	}
	status(): LabStatus {
		return this.statusValue
	}
	async refreshStates(): Promise<LabState[]> {
		this.calls.push({ method: "refreshStates", args: [] })
		return this.states
	}
	async openState(stateId: string, options?: Partial<SessionConfig>): Promise<void> {
		this.calls.push({ method: "openState", args: [stateId, options] })
		if (stateId === this.failOpenStateId) throw new Error(`cannot open ${stateId}`)
	}
	async closeSession(): Promise<void> {
		this.calls.push({ method: "closeSession", args: [] })
	}
	async reloadPage(): Promise<void> {
		this.calls.push({ method: "reloadPage", args: [] })
	}
	async setViewport(viewport: Viewport): Promise<void> {
		this.calls.push({ method: "setViewport", args: [viewport] })
	}
	async setProfile(profile: RatingsProfile): Promise<void> {
		this.calls.push({ method: "setProfile", args: [profile] })
	}
	async setSettings(settings: Partial<LabSettings>): Promise<void> {
		this.calls.push({ method: "setSettings", args: [settings] })
	}
	async rebuild(): Promise<void> {
		this.calls.push({ method: "rebuild", args: [] })
	}
	async screenshot(): Promise<Shot> {
		this.calls.push({ method: "screenshot", args: [] })
		return this.shot
	}
	async checkInspector(): Promise<InspectorReport> {
		this.calls.push({ method: "checkInspector", args: [] })
		return this.inspectorReport
	}
	subscribe(listener: LabListener): () => void {
		this.listeners.add(listener)
		return () => {
			this.listeners.delete(listener)
		}
	}
	page(): unknown {
		return undefined
	}
	async stop(): Promise<void> {
		this.calls.push({ method: "stop", args: [] })
	}
	emit(event: LabEvent): void {
		for (const listener of this.listeners) listener(event)
	}
}

interface RawResponse {
	status: number
	body: string
}

function rawRequest(
	port: number,
	options: { method?: string; path?: string; headers?: Record<string, string>; body?: string },
): Promise<RawResponse> {
	return new Promise((resolve, reject) => {
		const request = httpRequest(
			{ host: "127.0.0.1", port, method: options.method ?? "GET", path: options.path ?? "/", headers: options.headers },
			(response) => {
				const chunks: Buffer[] = []
				response.on("data", (chunk: Buffer) => chunks.push(chunk))
				response.on("end", () =>
					resolve({ status: response.statusCode ?? 0, body: Buffer.concat(chunks).toString("utf8") }),
				)
			},
		)
		request.on("error", reject)
		request.end(options.body)
	})
}

let tempRoot: string
let panelDir: string
let shotsDir: string
let captureDir: string
let lab: StubLab
let server: LabServerHandle
let escapeState: LabState

async function postJson(pathname: string, body: unknown): Promise<Response> {
	return fetch(`${server.url}${pathname}`, {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify(body),
	})
}

beforeAll(async () => {
	tempRoot = await mkdtemp(path.join(tmpdir(), "streambuddy-lab-server-"))
	panelDir = path.join(tempRoot, "panel")
	shotsDir = path.join(tempRoot, "shots")
	captureDir = path.join(tempRoot, "capture")
	const outsideDir = path.join(tempRoot, "outside")
	for (const directory of [panelDir, shotsDir, captureDir, outsideDir]) {
		await mkdir(directory, { recursive: true })
	}
	await writeFile(
		path.join(panelDir, "index.html"),
		'<!doctype html><title>lab panel</title><p id="panel">lab panel</p>',
	)
	await writeFile(path.join(panelDir, "panel.js"), 'console.log("lab panel")')
	await writeFile(path.join(panelDir, "panel.css"), "body { color: red }")
	await writeFile(path.join(shotsDir, "shot-1.png"), PNG)
	await writeFile(path.join(shotsDir, "not-a-png.txt"), "not an image")
	await writeFile(path.join(captureDir, "shot.png"), PNG)
	await writeFile(path.join(outsideDir, "shot.png"), PNG)

	escapeState = { ...captureState(captureDir, path.join(outsideDir, "shot.png")), id: "capture-netflix-escape" }
	const statusValue: LabStatus = {
		build: {
			phase: "ready",
			extensionDir: path.join(tempRoot, "extension"),
			watching: false,
			message: "built",
			finishedAt: "2026-12-13T00:00:00.000Z",
		},
		session: { phase: "idle", badges: 0 },
		shots: [
			{
				file: "shot-1.png",
				url: "/api/shots/shot-1.png",
				stateId: netflixState.id,
				at: "2026-12-13T00:00:00.000Z",
			},
		],
		capturesDir: path.join(tempRoot, "captures"),
		problems: ["one capture was unreadable"],
	}
	lab = new StubLab(
		[netflixState, captureState(captureDir, path.join(captureDir, "shot.png")), escapeState],
		statusValue,
	)
	server = await startLabServer(lab, { port: 0, panelDir, shotsDir })
})

beforeEach(() => {
	lab.calls.length = 0
	lab.failOpenStateId = undefined
})

afterAll(async () => {
	await server.close()
	await rm(tempRoot, { recursive: true, force: true })
})

describe("static panel", () => {
	it("serves index.html, panel.js and panel.css with their content types", async () => {
		const index = await fetch(`${server.url}/`)
		expect(index.status).toBe(200)
		expect(index.headers.get("content-type")).toContain("text/html")
		expect(await index.text()).toContain("lab panel")

		const script = await fetch(`${server.url}/panel.js`)
		expect(script.status).toBe(200)
		expect(script.headers.get("content-type")).toContain("text/javascript")
		expect(await script.text()).toContain("lab panel")

		const style = await fetch(`${server.url}/panel.css`)
		expect(style.status).toBe(200)
		expect(style.headers.get("content-type")).toContain("text/css")
	})
})

describe("read endpoints", () => {
	it("returns the lab status", async () => {
		const response = await fetch(`${server.url}/api/status`)
		expect(response.status).toBe(200)
		expect(await response.json()).toEqual(lab.statusValue)
	})

	it("returns states with capturesDir and problems", async () => {
		const response = await fetch(`${server.url}/api/states`)
		expect(response.status).toBe(200)
		expect(await response.json()).toEqual({
			states: lab.states,
			capturesDir: lab.statusValue.capturesDir,
			problems: lab.statusValue.problems,
		})
	})

	it("answers unknown routes with a 404 error document", async () => {
		const response = await fetch(`${server.url}/api/unknown`)
		expect(response.status).toBe(404)
		expect(await response.json()).toMatchObject({ error: expect.stringContaining("no route") })
	})
})

describe("mutations", () => {
	it("validates and forwards POST /api/open", async () => {
		const missing = await postJson("/api/open", {})
		expect(missing.status).toBe(400)
		expect(await missing.json()).toMatchObject({ error: expect.stringContaining("stateId") })

		const badSettings = await postJson("/api/open", { stateId: netflixState.id, settings: { signedIn: "yes" } })
		expect(badSettings.status).toBe(400)

		const badViewport = await postJson("/api/open", { stateId: netflixState.id, viewport: { width: 10, height: 10 } })
		expect(badViewport.status).toBe(400)

		const response = await postJson("/api/open", {
			stateId: netflixState.id,
			viewport: { width: 1280, height: 800 },
			profile: "high",
			settings: { badgeStyle: "compact", ignored: "unknown key" },
			interactive: true,
		})
		expect(response.status).toBe(200)
		expect(await response.json()).toEqual({ ok: true, status: lab.statusValue })

		const [call] = lab.recordsFor("openState")
		expect(call?.args[0]).toBe(netflixState.id)
		expect(call?.args[1]).toEqual({
			viewport: { width: 1280, height: 800 },
			profile: "high",
			settings: { badgeStyle: "compact" },
			interactive: true,
		})
	})

	it("accepts { viewport } and rejects malformed viewports", async () => {
		const accepted = await postJson("/api/viewport", { viewport: { width: 390, height: 844 } })
		expect(accepted.status).toBe(200)
		expect(lab.recordsFor("setViewport")[0]?.args[0]).toEqual({ width: 390, height: 844 })

		lab.calls.length = 0
		const rejected = await postJson("/api/viewport", { viewport: { width: "wide", height: 844 } })
		expect(rejected.status).toBe(400)
		expect(lab.recordsFor("setViewport")).toHaveLength(0)
	})

	it("forwards settings, profile and the session commands", async () => {
		const settings = await postJson("/api/settings", { signedIn: false, ratingSources: "imdb", mystery: true })
		expect(settings.status).toBe(200)
		expect(lab.recordsFor("setSettings")[0]?.args[0]).toEqual({ signedIn: false, ratingSources: "imdb" })

		const badSettings = await postJson("/api/settings", { ratingSources: "rotten" })
		expect(badSettings.status).toBe(400)

		const profile = await postJson("/api/profile", { profile: "low" })
		expect(profile.status).toBe(200)
		expect(lab.recordsFor("setProfile")[0]?.args[0]).toBe("low")

		const badProfile = await postJson("/api/profile", { profile: "medium" })
		expect(badProfile.status).toBe(400)

		expect((await postJson("/api/reload", {})).status).toBe(200)
		expect((await postJson("/api/rebuild", {})).status).toBe(200)
		expect((await postJson("/api/close", {})).status).toBe(200)
		expect(lab.recordsFor("reloadPage")).toHaveLength(1)
		expect(lab.recordsFor("rebuild")).toHaveLength(1)
		expect(lab.recordsFor("closeSession")).toHaveLength(1)
	})

	it("returns the Shot and InspectorReport values", async () => {
		const shot = await postJson("/api/shot", {})
		expect(shot.status).toBe(200)
		expect(await shot.json()).toEqual(lab.shot)

		const inspector = await postJson("/api/inspect", {})
		expect(inspector.status).toBe(200)
		expect(await inspector.json()).toEqual(lab.inspectorReport)
	})

	it("rejects bad bodies with 400 and lab failures with 500", async () => {
		const wrongType = await fetch(`${server.url}/api/open`, {
			method: "POST",
			body: JSON.stringify({ stateId: netflixState.id }),
		})
		expect(wrongType.status).toBe(400)

		const malformed = await fetch(`${server.url}/api/open`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: "{not json",
		})
		expect(malformed.status).toBe(400)

		lab.failOpenStateId = "broken-state"
		const failed = await postJson("/api/open", { stateId: "broken-state" })
		expect(failed.status).toBe(500)
		expect(await failed.json()).toMatchObject({ error: "cannot open broken-state" })
	})
})

describe("security", () => {
	it("rejects non-loopback hosts and cross-origin mutations", async () => {
		const foreignHost = await rawRequest(server.port, { path: "/api/status", headers: { host: "evil.example" } })
		expect(foreignHost.status).toBe(403)

		const foreignOrigin = await rawRequest(server.port, {
			method: "POST",
			path: "/api/close",
			headers: { origin: "http://evil.example", "content-type": "application/json", "content-length": "2" },
			body: "{}",
		})
		expect(foreignOrigin.status).toBe(403)
		expect(lab.recordsFor("closeSession")).toHaveLength(0)
	})

	it("rejects mutations that do not declare a JSON body", async () => {
		const plain = await rawRequest(server.port, {
			method: "POST",
			path: "/api/close",
			headers: { "content-type": "text/plain", "content-length": "2" },
			body: "{}",
		})
		expect(plain.status).toBe(400)
		expect(lab.recordsFor("closeSession")).toHaveLength(0)
	})

	it("serves only plain .png files from the shots directory", async () => {
		const shot = await fetch(`${server.url}/api/shots/shot-1.png`)
		expect(shot.status).toBe(200)
		expect(shot.headers.get("content-type")).toBe("image/png")
		expect(Buffer.from(await shot.arrayBuffer())).toEqual(PNG)

		expect((await fetch(`${server.url}/api/shots/missing.png`)).status).toBe(404)
		expect((await fetch(`${server.url}/api/shots/not-a-png.txt`)).status).toBe(400)
		expect((await fetch(`${server.url}/api/shots/`)).status).toBe(400)

		const traversal = await rawRequest(server.port, { path: "/api/shots/%2e%2e%2fpackage.json" })
		expect(traversal.status).toBe(400)
	})

	it("serves a captured state's own screenshot only from inside its capture directory", async () => {
		const captured = lab.states.find((state) => state.id === "capture-netflix-browse")
		expect(captured?.captureShot).toBeDefined()
		const response = await fetch(`${server.url}/api/state-shot?id=${encodeURIComponent("capture-netflix-browse")}`)
		expect(response.status).toBe(200)
		expect(response.headers.get("content-type")).toBe("image/png")
		expect(Buffer.from(await response.arrayBuffer())).toEqual(PNG)

		expect((await fetch(`${server.url}/api/state-shot?id=missing`)).status).toBe(404)
		expect((await fetch(`${server.url}/api/state-shot?id=${encodeURIComponent(netflixState.id)}`)).status).toBe(404)
		expect((await fetch(`${server.url}/api/state-shot?id=${encodeURIComponent(escapeState.id)}`)).status).toBe(404)
	})
})

describe("events", () => {
	it("streams the initial status and every subscribed lab event", async () => {
		const controller = new AbortController()
		const response = await fetch(`${server.url}/api/events`, { signal: controller.signal })
		expect(response.status).toBe(200)
		expect(response.headers.get("content-type")).toContain("text/event-stream")
		expect(response.body).not.toBeNull()
		const reader = response.body!.getReader()
		const decoder = new TextDecoder()
		let text = ""
		let cursor = 0
		const waitFor = async (needle: string): Promise<void> => {
			const deadline = Date.now() + 2000
			while (text.indexOf(needle, cursor) === -1) {
				if (Date.now() > deadline) throw new Error(`timed out waiting for ${needle}`)
				const next = await reader.read()
				if (next.done) throw new Error(`event stream ended before ${needle}`)
				text += decoder.decode(next.value, { stream: true })
			}
			cursor = text.indexOf(needle, cursor) + needle.length
		}
		await waitFor('"type":"status"')
		lab.emit({ type: "log", line: "hello from the lab" })
		await waitFor("hello from the lab")
		controller.abort()
		await vi.waitFor(() => expect(lab.listeners.size).toBe(0))
	})
})

describe("lifecycle", () => {
	it("close() stops the server", async () => {
		const ephemeral = await startLabServer(lab, { port: 0, panelDir, shotsDir })
		expect((await fetch(`${ephemeral.url}/api/status`)).status).toBe(200)
		await ephemeral.close()
		await expect(fetch(`${ephemeral.url}/api/status`)).rejects.toThrow()
	})
})
