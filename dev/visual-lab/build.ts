// The visual lab's extension build runner: builds the same store-style extension the visual suite's global setup
// uses (e2e/.build/chrome), then keeps it rebuilt from source while the lab is open. Importing this module has no
// side effects: no build starts until start() (or rebuild()) is called, so tests can import it safely.
import { spawn, type ChildProcess } from "node:child_process"
import { existsSync } from "node:fs"
import { fileURLToPath } from "node:url"
import path from "node:path"
import type { BuildRunner, BuildStatus } from "./model"

export interface BuildRunnerOptions {
	/** Where the built extension is written. Defaults to e2e/.build, as the visual suite uses. */
	outDir?: string
	/** Rebuild on source changes. Defaults to true. */
	watch?: boolean
	/** Use the existing built extension instead of building first. */
	skipInitial?: boolean
	/** Extra environment for the build processes, on top of this process's environment. */
	env?: NodeJS.ProcessEnv
}

/** The repository root, so builds run from the same directory the visual suite runs from. */
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..")
const DEFAULT_OUT_DIR = "e2e/.build"
const BUILD_TIMEOUT_MS = 180_000
const TAIL_LINES = 20
const TAIL_CHARS = 1500

// A store build: a built-in TMDb key stand-in, no Letterboxd username and no reload-on-rebuild alarm, so the lab
// extension behaves like the one users install.
const STORE_BUILD_IDENTITY = {
	NODE_ENV: "production",
	RELEASE: "1",
	STREAMBUDDY_TMDB_KEY: "lab-built-in",
	LETTERBOXD_USERNAME: "",
}

/** The last lines of captured build output, as a short failure message. */
function outputTail(output: string): string {
	const lines = output.trim().split(/\r?\n/)
	return lines.slice(-TAIL_LINES).join("\n").trim().slice(-TAIL_CHARS).trim()
}

export function createBuildRunner(options: BuildRunnerOptions = {}): BuildRunner {
	const outDir = options.outDir ?? DEFAULT_OUT_DIR
	const extensionDir = path.resolve(outDir, "chrome")
	const environment: NodeJS.ProcessEnv = {
		...process.env,
		...options.env,
		...STORE_BUILD_IDENTITY,
		OUT_DIR: outDir,
	}

	let current: BuildStatus = { phase: "idle", extensionDir, watching: false }
	const listeners: ((status: BuildStatus) => void)[] = []
	let buildProcess: ChildProcess | undefined
	let watchProcess: ChildProcess | undefined
	let stopping = false
	// vite build --watch starts whenever the lab should keep the extension rebuilt from source
	const wantWatch = options.watch !== false

	const snapshot = (): BuildStatus => ({ ...current })
	const patch = (change: Partial<BuildStatus>): BuildStatus => {
		current = { ...current, ...change }
		return snapshot()
	}

	/** Builds the extension once, resolving to a ready status or rejecting with its output on failure. */
	const runBuild = (): Promise<BuildStatus> =>
		new Promise((resolve, reject) => {
			patch({ phase: "building", message: "building the extension", finishedAt: undefined })
			const child = spawn(
				"npx",
				[
					"cross-env",
					`NODE_ENV=${STORE_BUILD_IDENTITY.NODE_ENV}`,
					`RELEASE=${STORE_BUILD_IDENTITY.RELEASE}`,
					`STREAMBUDDY_TMDB_KEY=${STORE_BUILD_IDENTITY.STREAMBUDDY_TMDB_KEY}`,
					`LETTERBOXD_USERNAME=${STORE_BUILD_IDENTITY.LETTERBOXD_USERNAME}`,
					`OUT_DIR=${outDir}`,
					"vite",
					"build",
					"-c",
					"vite.chrome.config.ts",
				],
				{ cwd: REPO_ROOT, env: environment, stdio: ["ignore", "pipe", "pipe"] },
			)
			buildProcess = child

			let output = ""
			let settled = false
			const timer = setTimeout(() => {
				output += `\nbuild timed out after ${BUILD_TIMEOUT_MS / 1000}s`
				child.kill("SIGTERM")
			}, BUILD_TIMEOUT_MS)
			child.stdout?.on("data", (chunk: Buffer) => {
				output += chunk.toString()
			})
			child.stderr?.on("data", (chunk: Buffer) => {
				output += chunk.toString()
			})

			const settle = (failure?: string) => {
				if (settled) return
				settled = true
				clearTimeout(timer)
				if (buildProcess === child) buildProcess = undefined
				if (failure === undefined) {
					resolve(patch({ phase: "ready", message: "extension rebuilt", finishedAt: new Date().toISOString() }))
					// a one-off rebuild can be the first success after a failed start; keep the edit loop alive
					if (wantWatch) startWatcher()
					return
				}
				const message = failure || "the build failed without output"
				patch({ phase: "failed", message, finishedAt: new Date().toISOString() })
				reject(new Error(message))
			}

			child.on("error", (error) => settle(outputTail(`${output}\n${error.message}`) || error.message))
			child.on("close", (code, signal) => {
				if (code === 0) {
					settle()
					return
				}
				const detail = signal ? `signal ${signal}` : `code ${code}`
				settle(outputTail(output) || `the build exited with ${detail}`)
			})
		})

	/** Records a failed watcher rebuild without stopping the watcher: a later edit can still fix the build. */
	const reportWatcherFailure = (message: string) => {
		if (stopping) return
		patch({ phase: "failed", message })
	}

	/** Reports a successful watcher rebuild to the lab, which reopens the page on the new build. */
	const reportWatcherSuccess = () => {
		if (stopping) return
		const status = patch({
			phase: "ready",
			message: "watcher rebuilt the extension",
			finishedAt: new Date().toISOString(),
		})
		for (const listener of listeners) {
			try {
				listener(status)
			} catch {
				// A listener must not break the watcher.
			}
		}
	}

	const startWatcher = () => {
		if (!wantWatch || stopping || watchProcess) return
		if (!existsSync(extensionDir)) {
			reportWatcherFailure(`the built extension directory does not exist: ${extensionDir}`)
			return
		}
		patch({ watching: true })
		watchProcess = spawn("npx", ["vite", "build", "--watch", "-c", "vite.chrome.config.ts"], {
			cwd: REPO_ROOT,
			env: environment,
			stdio: ["ignore", "pipe", "pipe"],
		})
		const watcher = watchProcess
		let stderr = ""
		// vite prints "built in 123 ms" after every successful rebuild, which is the real success signal; the
		// output directory also exists before the first build, so watching file writes cannot tell success from failure.
		watcher.stdout?.on("data", (chunk: Buffer) => {
			if (/built in [\d.]+ ?(?:ms|s)/.test(chunk.toString())) reportWatcherSuccess()
		})
		watcher.stderr?.on("data", (chunk: Buffer) => {
			const text = chunk.toString()
			stderr += text
			if (/error/i.test(text)) reportWatcherFailure(outputTail(stderr) || "the build watcher reported an error")
		})
		watcher.on("error", (error) => {
			if (watchProcess === watcher) watchProcess = undefined
			patch({ watching: false })
			reportWatcherFailure(error.message)
		})
		watcher.on("exit", (code, signal) => {
			if (watchProcess === watcher) watchProcess = undefined
			if (current.watching) patch({ watching: false })
			if (stopping) return
			const detail = signal ? `signal ${signal}` : `code ${code}`
			reportWatcherFailure(outputTail(stderr) || `the build watcher exited with ${detail}`)
		})
	}

	return {
		async start(): Promise<BuildStatus> {
			stopping = false
			const built = existsSync(path.join(extensionDir, "manifest.json"))
			if (options.skipInitial && built) {
				patch({ phase: "ready", message: "using the existing build" })
			} else {
				try {
					await runBuild()
				} catch {
					// runBuild recorded the failure; the caller reads the failed status and the rebuilt files.
					return snapshot()
				}
			}
			startWatcher()
			return snapshot()
		},

		rebuild(): Promise<BuildStatus> {
			return runBuild()
		},

		status(): BuildStatus {
			return snapshot()
		},

		onRebuilt(listener: (status: BuildStatus) => void): void {
			listeners.push(listener)
		},

		async stop(): Promise<void> {
			stopping = true
			patch({ watching: false })
			const children = [watchProcess, buildProcess].filter(
				(child): child is ChildProcess => child !== undefined && child.exitCode === null && !child.killed,
			)
			watchProcess = undefined
			buildProcess = undefined
			for (const child of children) child.kill("SIGTERM")
		},
	}
}
