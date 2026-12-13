// The lab orchestrator. Owns the state library, the extension build, the development browser and the loopback panel
// server, and serialises every panel mutation so two session operations can never race. Implements LabApi.
import { mkdir } from "node:fs/promises"
import path from "node:path"
import { createBuildRunner } from "./build"
import { createLibrary } from "./library"
import {
	DEFAULT_SETTINGS,
	nextConfig,
	RATINGS_PROFILES,
	VIEWPORT_PRESETS,
	type BuildRunner,
	type InspectorReport,
	type LabApi,
	type LabEvent,
	type LabListener,
	type LabOptions,
	type LabSettings,
	type LabState,
	type LabStatus,
	type RatingsProfile,
	type SessionConfig,
	type Shot,
	type StateLibrary,
	type Viewport,
} from "./model"
import { startLabServer } from "./server"
import { createSession, type DevSession } from "./session"

export function defaultConfig(state: LabState): SessionConfig {
	return {
		settings: { ...DEFAULT_SETTINGS },
		viewport: state.viewport ?? VIEWPORT_PRESETS.desktop,
		profile: "mixed",
		interactive: state.interactive,
	}
}

export class Lab implements LabApi {
	private readonly options: Required<Pick<LabOptions, "workDir" | "headless" | "watch">> & LabOptions
	private readonly library: StateLibrary
	private readonly build: BuildRunner
	private readonly session: DevSession
	private states: LabState[] = []
	private shots: Shot[] = []
	private listeners = new Set<LabListener>()
	private server: { url: string; port: number; close(): Promise<void> } | undefined
	private currentStateId: string | undefined
	private config: SessionConfig | undefined
	private queue: Promise<unknown> = Promise.resolve()
	private stopped = false
	panelUrl: string | undefined
	readonly shotsDir: string

	constructor(options: LabOptions = {}) {
		const workDir = path.resolve(options.workDir ?? "dev/.lab")
		this.shotsDir = path.join(workDir, "shots")
		this.options = {
			...options,
			workDir,
			headless: options.headless ?? false,
			watch: options.watch ?? !(options.headless ?? false),
		}
		this.library = createLibrary({
			capturesDir: options.capturesDir ?? process.env.SB_LAB_CAPTURES,
		})
		this.build = createBuildRunner({
			skipInitial: options.skipBuild ?? false,
			watch: this.options.watch,
		})
		this.session = createSession({ headless: this.options.headless })
	}

	/** Starts the lab: builds (or reuses) the extension, scans states, starts the panel server. Returns the panel URL. */
	async start(): Promise<string | undefined> {
		await mkdir(this.shotsDir, { recursive: true })
		this.states = await this.library.refresh()
		this.build.onRebuilt(() => {
			this.log("extension rebuilt; reloading the open page")
			// fire-and-forget on purpose, but a failed reload must be logged, not an unhandled rejection that kills the CLI
			void this.run(async () => {
				if (this.session.status().phase === "ready") await this.session.reload()
			})
				.catch((error: unknown) =>
					this.log(`reload after rebuild failed: ${error instanceof Error ? error.message : error}`),
				)
				.then(() => this.emit())
		})
		if (this.options.server !== false) {
			this.server = await startLabServer(this, { port: this.options.port ?? 0, shotsDir: this.shotsDir })
			this.panelUrl = this.server.url
		}
		this.emit()
		try {
			await this.build.start()
		} finally {
			this.emit()
		}
		return this.server?.url
	}

	async listStates(): Promise<LabState[]> {
		if (!this.states.length) this.states = await this.library.refresh()
		return this.states
	}

	async refreshStates(): Promise<LabState[]> {
		this.states = await this.library.refresh()
		this.emit()
		return this.states
	}

	status(): LabStatus {
		return {
			build: this.build.status(),
			session: this.session.status(),
			shots: this.shots,
			capturesDir: this.library.capturesDir,
			problems: this.library.problems,
		}
	}

	async openState(stateId: string, options: Partial<SessionConfig> = {}): Promise<void> {
		await this.run(async () => {
			const state = (await this.listStates()).find((entry) => entry.id === stateId)
			if (!state) throw new Error(`unknown state: ${stateId}`)
			const base = this.currentStateId ? (this.config ?? defaultConfig(state)) : defaultConfig(state)
			const config = nextConfig(base, {
				...options,
				viewport: options.viewport ?? state.viewport ?? base.viewport,
				interactive: options.interactive ?? state.interactive,
			})
			this.currentStateId = state.id
			this.config = config
			this.emit()
			await this.session.open(state, config)
			this.log(`${state.serviceName} / ${state.name}: ${this.session.status().badges} badges`)
		})
	}

	async closeSession(): Promise<void> {
		await this.run(async () => {
			await this.session.close()
			this.currentStateId = undefined
		})
	}

	async reloadPage(): Promise<void> {
		await this.run(() => this.session.reload())
	}

	async setViewport(viewport: Viewport): Promise<void> {
		await this.run(async () => {
			if (this.config) this.config = { ...this.config, viewport }
			await this.session.setViewport(viewport)
		})
	}

	async setProfile(profile: RatingsProfile): Promise<void> {
		if (!RATINGS_PROFILES.includes(profile)) throw new Error(`unknown ratings profile: ${profile}`)
		await this.run(async () => {
			if (this.config) this.config = { ...this.config, profile }
			await this.session.setProfile(profile)
		})
	}

	async setSettings(settings: Partial<LabSettings>): Promise<void> {
		await this.run(async () => {
			if (this.config) this.config = { ...this.config, settings: { ...this.config.settings, ...settings } }
			await this.session.setSettings(settings)
		})
	}

	async rebuild(): Promise<void> {
		await this.run(async () => {
			const reopen = this.currentStateId
			const config = this.config
			await this.session.close()
			this.emit()
			await this.build.rebuild()
			if (reopen && config)
				await this.session.open(
					(await this.listStates()).find((s) => s.id === reopen)!,
					config,
				)
		})
	}

	async screenshot(): Promise<Shot> {
		return this.run(async () => {
			const stateId = this.currentStateId
			if (!stateId || this.session.status().phase !== "ready")
				throw new Error("open a state before taking a screenshot")
			const file = `${stateId.replaceAll(/[^a-z0-9-]+/gi, "-")}-${new Date().toISOString().replaceAll(/[:.]/g, "-")}.png`
			await this.session.screenshot(path.join(this.shotsDir, file))
			const shot: Shot = { file, url: `/api/shots/${encodeURIComponent(file)}`, stateId, at: new Date().toISOString() }
			this.shots = [shot, ...this.shots].slice(0, 20)
			this.log(`screenshot saved: ${file}`)
			this.emit()
			return shot
		})
	}

	async checkInspector(): Promise<InspectorReport> {
		return this.run(async () => {
			const report = await this.session.checkInspector()
			this.log(report.message)
			this.emit()
			return report
		})
	}

	subscribe(listener: LabListener): () => void {
		this.listeners.add(listener)
		return () => this.listeners.delete(listener)
	}

	page(): unknown {
		return this.session.page()
	}

	async stop(): Promise<void> {
		if (this.stopped) return
		this.stopped = true
		await this.session.stop().catch(() => {})
		await this.build.stop().catch(() => {})
		await this.server?.close().catch(() => {})
		this.server = undefined
	}

	// --- internals -----------------------------------------------------------------------------------------------

	/** Serialises panel mutations; a queued operation runs even if the previous one failed. */
	private run<T>(operation: () => Promise<T>): Promise<T> {
		const next = this.queue.then(operation, operation)
		this.queue = next.then(
			() => undefined,
			() => undefined,
		)
		return next
	}

	private emit(): void {
		const event: LabEvent = { type: "status", status: this.status() }
		for (const listener of this.listeners) {
			try {
				listener(event)
			} catch {
				// a panel that disconnected must not stop the lab
			}
		}
	}

	private log(line: string): void {
		const event: LabEvent = { type: "log", line: `${new Date().toLocaleTimeString()} ${line}` }
		for (const listener of this.listeners) {
			try {
				listener(event)
			} catch {
				// ignored, as above
			}
		}
	}
}

export async function openLab(options: LabOptions = {}): Promise<Lab> {
	const lab = new Lab(options)
	await lab.start()
	return lab
}
