// The design-review pipeline's environment doctor: it answers "can this machine produce a real before/after comparison
// right now?" with a short, categorised list of checks — Node/npm/git, installed dependencies, writable output tree,
// a launchable Chromium (PLAYWRIGHT_BROWSERS_PATH included), a buildable extension, an installed extension that can
// open its welcome page, and the fixture router answering Netflix with real rating badges. Each failure carries a
// short remedy; the verbose detail goes to a log under e2e/.design-review/logs (never an environment dump).
import { existsSync } from "node:fs"
import { mkdir, readFile, rm, writeFile } from "node:fs/promises"
import path from "node:path"
import { ensureExtensionBuild, findCachedExtensionBuild } from "./build"
import { browserAvailability } from "./browser"
import type { BuildProvenance, EnvironmentFingerprint } from "./model"
import { LOGS_DIR, REPO_ROOT, RUNS_DIR, atomicWrite, relativeToRepo } from "./paths"
import { commandVersion, environmentFingerprint, git } from "./provenance"
import { EXTENSION_DIR, extensionId, launch } from "../visual/harness"

const MIN_NODE_MAJOR = 20
const REQUIRED_PACKAGES = ["playwright", "pixelmatch", "pngjs", "esbuild", "tsx"]
const FALLBACK_BROWSERS_PATH = "/tmp/sb-pw"
const FIXTURE_URL = "https://www.netflix.com/browse"
const BADGE_SELECTOR = ".sb-card-rating"

export interface DoctorCheck {
	name: string
	category: "environment" | "deps" | "outputs" | "browser" | "build" | "fixtures"
	ok: boolean
	detail: string
	remedy?: string
	logPath?: string
}

export interface DoctorReport {
	ok: boolean
	checks: DoctorCheck[]
	environment: EnvironmentFingerprint
	logPath: string
}

type CheckOutcome = { ok: boolean; detail: string; remedy?: string }

function safeMessage(error: unknown, limit = 300): string {
	const message = error instanceof Error ? error.message : String(error)
	return message.replace(/\s+/g, " ").trim().slice(0, limit) || "unknown error"
}

function timestamp(): string {
	return new Date().toISOString().replace(/[-:]/g, "").replace(/\..+$/, "Z")
}

async function missingPackages(): Promise<string[]> {
	const missing: string[] = []
	for (const name of REQUIRED_PACKAGES) {
		try {
			JSON.parse(await readFile(path.join(REPO_ROOT, "node_modules", name, "package.json"), "utf8"))
		} catch {
			missing.push(name)
		}
	}
	return missing
}

/** A built extension directory that the install/fixture checks can launch, from the build check or the visual suite. */
function extensionDirectoryFor(built: BuildProvenance | undefined): string | undefined {
	if (built) return built.extensionDir
	if (existsSync(path.join(EXTENSION_DIR, "manifest.json"))) return EXTENSION_DIR
	return undefined
}

/**
 * Runs every check and returns a report. Checks never throw: an unexpected error becomes a failed check in its own
 * category. The report's logPath points at the log that holds the same lines plus diagnostic detail.
 */
export async function runDoctor(
	options: { skipBuild?: boolean; log?: (line: string) => void } = {},
): Promise<DoctorReport> {
	const log = options.log ?? (() => {})
	const lines: string[] = []
	const checks: DoctorCheck[] = []
	let builtExtension: BuildProvenance | undefined
	let browserVersion = "unknown"

	const record = async (
		name: string,
		category: DoctorCheck["category"],
		runCheck: () => Promise<CheckOutcome>,
	): Promise<void> => {
		let check: DoctorCheck
		try {
			check = { name, category, ...(await runCheck()) }
		} catch (error) {
			check = {
				name,
				category,
				ok: false,
				detail: safeMessage(error),
				remedy: "see the doctor log for details",
			}
		}
		checks.push(check)
		const line = `[${check.ok ? "ok" : "fail"}] ${check.category}/${check.name}: ${check.detail}`
		lines.push(line)
		log(line)
		if (check.remedy) {
			const remedy = `  remedy: ${check.remedy}`
			lines.push(remedy)
			log(remedy)
		}
	}

	lines.push(`# design-review doctor — ${new Date().toISOString()}`)
	lines.push(`platform: ${process.platform} ${process.arch}; node: ${process.version}`)

	// environment -----------------------------------------------------------------------------------------------------
	await record("node", "environment", async () => {
		const major = Number(process.versions.node.split(".")[0])
		const ok = Number.isFinite(major) && major >= MIN_NODE_MAJOR
		return {
			ok,
			detail: `Node ${process.version} (>= ${MIN_NODE_MAJOR} required)`,
			remedy: ok ? undefined : `install Node ${MIN_NODE_MAJOR} or newer (see .nvmrc / package.json)`,
		}
	})

	await record("npm", "environment", async () => {
		const version = await commandVersion("npm", ["--version"])
		const ok = version !== "unknown"
		return {
			ok,
			detail: ok ? `npm ${version}` : "npm was not found on PATH",
			remedy: ok ? undefined : "install npm or put it on PATH",
		}
	})

	await record("git", "environment", async () => {
		const version = await commandVersion("git", ["--version"])
		let repository: boolean
		try {
			repository = (await git(["rev-parse", "--is-inside-work-tree"])) === "true"
		} catch {
			repository = false
		}
		const ok = version !== "unknown" && repository
		return {
			ok,
			detail: ok
				? `${version}; repository resolves`
				: version === "unknown"
					? "git was not found on PATH"
					: "the working directory is not a git checkout",
			remedy: ok ? undefined : "install git and run the pipeline from the repository checkout",
		}
	})

	// dependencies ----------------------------------------------------------------------------------------------------
	await record("dependencies", "deps", async () => {
		const missing = await missingPackages()
		const ok = missing.length === 0
		return {
			ok,
			detail: ok ? `${REQUIRED_PACKAGES.join(", ")} are installed` : `missing: ${missing.join(", ")}`,
			remedy: ok ? undefined : "run npm ci",
		}
	})

	// outputs ---------------------------------------------------------------------------------------------------------
	await record("outputs writable", "outputs", async () => {
		await mkdir(RUNS_DIR, { recursive: true })
		const probe = path.join(RUNS_DIR, `.doctor-probe-${process.pid}-${Date.now()}`)
		await writeFile(probe, "ok\n")
		await rm(probe, { force: true })
		return { ok: true, detail: `wrote and removed a probe file under ${relativeToRepo(RUNS_DIR)}` }
	})

	// browser ---------------------------------------------------------------------------------------------------------
	const detectedBrowsersPath = process.env.PLAYWRIGHT_BROWSERS_PATH
	await record("chromium", "browser", async () => {
		if (detectedBrowsersPath && !existsSync(detectedBrowsersPath)) {
			return {
				ok: false,
				detail: `PLAYWRIGHT_BROWSERS_PATH points at a missing directory: ${detectedBrowsersPath}`,
				remedy: `set PLAYWRIGHT_BROWSERS_PATH to an installed Playwright browsers directory or run npx playwright install chromium`,
			}
		}
		let availability = await browserAvailability()
		let fallback = ""
		if (!availability.ok && !detectedBrowsersPath) {
			// documented fallback for this repository's CI image: retry once with the shared browsers directory
			process.env.PLAYWRIGHT_BROWSERS_PATH = FALLBACK_BROWSERS_PATH
			try {
				availability = await browserAvailability()
				if (availability.ok) fallback = ` (fallback: PLAYWRIGHT_BROWSERS_PATH=${FALLBACK_BROWSERS_PATH})`
			} finally {
				if (detectedBrowsersPath === undefined) delete process.env.PLAYWRIGHT_BROWSERS_PATH
				else process.env.PLAYWRIGHT_BROWSERS_PATH = detectedBrowsersPath
			}
		}
		if (availability.ok) {
			browserVersion = availability.browser ?? "unknown"
			return {
				ok: true,
				detail: `Chromium ${browserVersion} launches; PLAYWRIGHT_BROWSERS_PATH=${detectedBrowsersPath ?? "(unset)"}${fallback}`,
			}
		}
		return {
			ok: false,
			detail: `${availability.error ?? "Chromium did not launch"}; PLAYWRIGHT_BROWSERS_PATH=${detectedBrowsersPath ?? "(unset)"}`,
			remedy: "run npx playwright install chromium (or export PLAYWRIGHT_BROWSERS_PATH to the installed browsers)",
		}
	})

	// build -----------------------------------------------------------------------------------------------------------
	const buildCheckLog = path.join(LOGS_DIR, `doctor-build-${timestamp()}.log`)
	await record("extension build", "build", async () => {
		if (options.skipBuild) {
			builtExtension = (await findCachedExtensionBuild({ ref: "HEAD", mode: "worktree" })) ?? undefined
			return {
				ok: true,
				detail: builtExtension
					? `skipped (--skip-build); using the cached working-tree build at ${relativeToRepo(builtExtension.extensionDir)}`
					: "skipped (--skip-build) and no cached working-tree build was found",
				remedy: builtExtension ? undefined : "run the doctor without --skip-build to build the extension once",
			}
		}
		const buildLines: string[] = []
		builtExtension = await ensureExtensionBuild({
			ref: "HEAD",
			mode: "worktree",
			log: (line) => {
				buildLines.push(line)
				log(line)
			},
		})
		await atomicWrite(buildCheckLog, `${buildLines.join("\n")}\n`)
		return {
			ok: true,
			detail:
				`working tree ${builtExtension.sha.slice(0, 7)}${builtExtension.dirty ? " (dirty)" : " (clean)"}; ` +
				`${builtExtension.cacheHit ? "cache hit" : "built"} in ${builtExtension.buildMs} ms; ` +
				`${relativeToRepo(builtExtension.extensionDir)}`,
		}
	})
	if (!checks[checks.length - 1].ok) builtExtension = undefined

	// extension worker/install readiness -------------------------------------------------------------------------------
	await record("extension installation", "build", async () => {
		const dir = extensionDirectoryFor(builtExtension)
		if (!dir) {
			return {
				ok: false,
				detail: "no built extension is available to launch",
				remedy: "run the doctor without --skip-build",
			}
		}
		const { context, profileDir } = await launch({ extensionDir: dir, headless: true })
		try {
			const id = extensionId(context)
			if (!id) return { ok: false, detail: "the extension loaded but no welcome page appeared" }
			return { ok: true, detail: `the extension loaded (id ${id}) and opened its welcome page` }
		} finally {
			await context.close().catch(() => {})
			await rm(profileDir, { recursive: true, force: true }).catch(() => {})
		}
	})

	// fixture routing -------------------------------------------------------------------------------------------------
	await record("fixture routing", "fixtures", async () => {
		const dir = extensionDirectoryFor(builtExtension)
		if (!dir) {
			return {
				ok: false,
				detail: "no built extension is available to launch",
				remedy: "run the doctor without --skip-build",
			}
		}
		const { context, profileDir } = await launch({ extensionDir: dir, headless: true })
		try {
			const page = await context.newPage()
			await page.goto(FIXTURE_URL, { waitUntil: "load", timeout: 30_000 })
			await page.locator(BADGE_SELECTOR).first().waitFor({ state: "visible", timeout: 20_000 })
			const count = await page.locator(BADGE_SELECTOR).count()
			return { ok: count > 0, detail: `the Netflix fixture drew ${count} rating badges` }
		} finally {
			await context.close().catch(() => {})
			await rm(profileDir, { recursive: true, force: true }).catch(() => {})
		}
	})

	// environment fingerprint and log ----------------------------------------------------------------------------------
	const environment = await environmentFingerprint(browserVersion).catch((): EnvironmentFingerprint => ({
		os: `${process.platform} ${process.arch}`,
		arch: process.arch,
		node: process.version,
		playwright: "unknown",
		browser: browserVersion,
		deviceScaleFactor: 1,
		locale: "en-US",
		timezone: "UTC",
		badgeFont: "unknown",
	}))
	lines.push(
		`environment: ${environment.os}; node ${environment.node}; playwright ${environment.playwright}; ` +
			`browser ${environment.browser}; badge font ${environment.badgeFont}`,
	)
	const logPath = path.join(LOGS_DIR, `doctor-${timestamp()}-${process.pid}.log`)
	await atomicWrite(logPath, `${lines.join("\n")}\n`)
	for (const check of checks) {
		if (!check.ok) check.logPath = logPath
	}
	const ok = checks.every((check) => check.ok)
	if (!ok)
		log(`doctor found ${checks.filter((check) => !check.ok).length} failing check(s); log: ${relativeToRepo(logPath)}`)
	return { ok, checks, environment, logPath }
}
