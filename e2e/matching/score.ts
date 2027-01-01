// npm run matching:score [-- --data <dir>] [--record] [--answers]
// Scores the most important thing streamBuddy does: putting the right rating on the right poster. Every card the
// extension's site code reads on the saved pages (npm run sites:report writes them to e2e/.sites) is run through the
// extension's own TMDb search and pick, and the title it lands on is checked against an answer key that doesn't come
// from streamBuddy: Wikidata, which links each service's own id for a title (Netflix's video id, Max's
// /movie/<uuid>, ...) to TMDb, plus hand-checked answers for cards Wikidata doesn't know.
//
// A wrong rating does more harm than none, so the score is (right - 2 x wrong) / checked. Coverage (cards that get a
// match at all) sits beside it, so the score can't be raised by showing fewer badges. Cards are split for good into a
// tuning set and a held-back set by a hash of their service id; judge a change on the held-back set.
//
// The data lives in the private streambuddy-sites repo (matching/), since the card titles come from signed-in pages:
//   answers.json  service id -> TMDb title, from Wikidata or checked by hand
//   tmdb.json     TMDb's replies to the searches, recorded once so every run sees the same answers
//   netflix.json  what Netflix's pathEvaluator says of each Netflix card (film or show, releaseYear), which the
//                 extension asks for live; saved pages can't answer it
// --answers asks Wikidata again for cards with no answer yet; --record asks TMDb for searches not yet recorded (needs
// TMDB_TOKEN, a v4 read token, or TMDB_KEY, a v3 key). Without them the run is offline and repeatable.
import { build } from "esbuild"
import { createHash } from "node:crypto"
import { existsSync, readdirSync, readFileSync } from "node:fs"
import { writeFile } from "node:fs/promises"
import path from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import type { ProbeReport } from "../sites/probe"
import { readNetflixFacts } from "../../src/utils/netflix-facts"

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..")
const REPORTS = path.join(ROOT, "e2e/.sites")
const args = process.argv.slice(2)
const flag = (name: string) => args.includes(name)
const option = (name: string) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined)
const DATA = path.resolve(option("--data") ?? path.join(ROOT, "e2e/.sites-fixtures/matching"))
const HELD_BACK_SHARE = 0.3

type Service = string
// what a title is on TMDb: "movie/603", "tv/1399", or "none" when it isn't there (a live channel, a promo)
type TmdbRef = string
type Answer = { tmdb: TmdbRef; from: "wikidata" | "hand"; label?: string; note?: string }
type Card = {
	service: Service
	id: string
	title: string | null
	mediaType: string | null
	year: string | null
	lang: string
	states: string[]
}

// The service's own id for a card, in the form Wikidata stores it, with the Wikidata properties to look it up by
const IDS: Record<string, { parse: (link: string) => string | undefined; properties: string[] }> = {
	Netflix: { parse: (link) => /(?:videoid:|jbv=|\/title\/|\/watch\/)(\d+)/.exec(link)?.[1], properties: ["P1874"] },
	Amazon: { parse: (link) => /\/detail\/(?:[^/]+\/)?([A-Z0-9]{10,})/.exec(link)?.[1], properties: ["P8055"] },
	HBO: { parse: (link) => /\/((?:movie|show)\/[0-9a-f-]{36})/.exec(link)?.[1], properties: ["P8298"] },
	Disney: { parse: (link) => /(entity-[0-9a-f-]{36})/.exec(link)?.[1], properties: ["P13902"] },
	Tubi: { parse: (link) => /\/(?:movies|series|tv-shows)\/(\d+)/.exec(link)?.[1], properties: ["P7760", "P7761"] },
	Crunchyroll: { parse: (link) => /\/(?:series|watch)\/([A-Z0-9]+)/.exec(link)?.[1], properties: ["P11330"] },
	// the beta sites, one per host; those Wikidata has no id for are answered by hand, keyed by the link's path
	"Beta tv.apple.com": { parse: (link) => /\/(umc\.cmc\.[a-z0-9]+)/.exec(link)?.[1], properties: ["P9586", "P9751"] },
	"Beta www.paramountplus.com": { parse: (link) => /\/video\/([\w-]+)/.exec(link)?.[1], properties: ["P13147"] },
	"Beta watch.plex.tv": { parse: betaPath, properties: [] },
	"Beta www.stan.com.au": { parse: betaPath, properties: [] },
	"Beta mubi.com": { parse: betaPath, properties: [] },
}
// a beta site's link less its language and query: /en-GB/movie/hush-2016 -> /movie/hush-2016
function betaPath(link: string) {
	return (
		link
			.replace(/^[a-z]+:\/\/[^/]+/i, "")
			.replace(/[?#].*$/, "")
			.replace(/^\/(?:[a-z]{2}(?:-[a-z]{2})?\/)+/i, "/") || undefined
	)
}
// the beta's cards are told apart by the site they're on
const serviceOf = (report: ProbeReport) =>
	report.service === "Beta" ? `Beta ${new URL(report.url).hostname}` : report.service

const readJson = <T>(file: string, fallback: T): T =>
	existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as T) : fallback
const writeJson = (file: string, data: unknown) => writeFile(file, `${JSON.stringify(data, null, "\t")}\n`)

// what Netflix's pathEvaluator said of each card's video id (netflix.json), read the way the extension reads it
const netflix = readJson<Record<string, { type?: string; releaseYear?: number }>>(path.join(DATA, "netflix.json"), {})
function withNetflixFacts(service: string, id: string | undefined, mediaType: string | null, year: string | null) {
	const said = service === "Netflix" && id ? netflix[id] : undefined
	if (!said) return { mediaType, year }
	const facts = readNetflixFacts(said.type, said.releaseYear)
	return { mediaType: mediaType ?? facts.mediaType, year: year ?? facts.year }
}

// one entry per title per service, however many rows and pages it appears in
function readCards(): { cards: Card[]; unread: number } {
	const byKey = new Map<string, Card>()
	let unread = 0
	for (const file of readdirSync(REPORTS).filter((name) => name.endsWith(".json"))) {
		const report = JSON.parse(readFileSync(path.join(REPORTS, file), "utf8")) as ProbeReport & { lang?: string | null }
		const service = serviceOf(report)
		const parse = IDS[service]?.parse
		if (!parse || !report.ratesCards) continue
		for (const card of report.cards as Array<
			ProbeReport["cards"][number] & { link?: string | null; year?: string | null }
		>) {
			const id = card.link ? parse(card.link) : undefined
			// a card with no id of its own can't be checked; keyed by its title so it still counts once for coverage
			const key = `${service}|${id ?? `title:${card.title}`}`
			if (!id && !card.title) {
				unread++
				continue
			}
			const known = byKey.get(key)
			if (known) {
				known.states.push(file.replace(/\.json$/, ""))
				known.title ??= card.title
				continue
			}
			byKey.set(key, {
				service,
				id: id ?? "",
				title: card.title,
				...withNetflixFacts(report.service, id, card.mediaType, card.year ?? null),
				lang: report.lang || "en-US",
				states: [file.replace(/\.json$/, "")],
			})
		}
	}
	return { cards: [...byKey.values()], unread }
}

async function sparql(query: string) {
	const response = await fetch("https://query.wikidata.org/sparql", {
		method: "POST",
		headers: {
			"User-Agent": "streambuddy-matching-score/1.0",
			Accept: "application/sparql-results+json",
			"Content-Type": "application/x-www-form-urlencoded",
		},
		body: new URLSearchParams({ query }),
	})
	if (!response.ok) throw new Error(`Wikidata answered ${response.status}`)
	return ((await response.json()) as { results: { bindings: Record<string, { value: string }>[] } }).results.bindings
}

// Wikidata's TMDb id for each service id it knows; a title it links to both a film and a show is left out as unsure
async function askWikidata(cards: Card[], answers: Record<string, Answer>) {
	for (const [service, { properties }] of Object.entries(IDS)) {
		if (!properties.length) continue
		const ids = [
			...new Set(cards.filter((c) => c.service === service && c.id && !answers[`${service}|${c.id}`]).map((c) => c.id)),
		]
		for (let i = 0; i < ids.length; i += 150) {
			const values = ids
				.slice(i, i + 150)
				.map((id) => JSON.stringify(id))
				.join(" ")
			const rows = await sparql(`SELECT ?id ?movie ?tv ?label WHERE {
				VALUES ?id { ${values} } VALUES ?p { ${properties.map((p) => `wdt:${p}`).join(" ")} }
				?item ?p ?id. OPTIONAL { ?item wdt:P4947 ?movie } OPTIONAL { ?item wdt:P4983 ?tv }
				OPTIONAL { ?item rdfs:label ?label FILTER(LANG(?label) = "en") } }`)
			const found = new Map<string, { refs: Set<string>; label?: string }>()
			for (const row of rows) {
				const entry = found.get(row.id.value) ?? { refs: new Set<string>(), label: row.label?.value }
				if (row.movie) entry.refs.add(`movie/${row.movie.value}`)
				if (row.tv) entry.refs.add(`tv/${row.tv.value}`)
				found.set(row.id.value, entry)
			}
			for (const [id, { refs, label }] of found)
				if (refs.size === 1) answers[`${service}|${id}`] = { tmdb: [...refs][0], from: "wikidata", label }
		}
	}
}

// TMDb, recorded: a search not yet recorded is asked live under --record, and fails the run otherwise
const TRIMMED = [
	"id",
	"media_type",
	"original_language",
	"title",
	"name",
	"original_title",
	"original_name",
	"release_date",
	"first_air_date",
	"vote_count",
	"popularity",
]
function tmdbReplies(record: boolean) {
	const file = path.join(DATA, "tmdb.json")
	const replies = readJson<Record<string, unknown>>(file, {})
	let added = 0
	const token = process.env.TMDB_TOKEN
	const key = process.env.TMDB_KEY
	const answer = async (url: string) => {
		const at = url.replace("https://api.themoviedb.org/3/", "")
		if (at in replies) return replies[at]
		if (!record) throw new Error(`no recorded TMDb reply for ${at}; run with --record`)
		if (!token && !key) throw new Error("--record needs TMDB_TOKEN or TMDB_KEY")
		const response = await fetch(
			key ? `${url}&api_key=${key}` : url,
			token ? { headers: { Authorization: `Bearer ${token}` } } : {},
		)
		if (!response.ok) throw new Error(`TMDb answered ${response.status} for ${at}`)
		const data = (await response.json()) as { results?: Record<string, unknown>[] }
		// only what the pick reads is kept
		const kept = {
			results: (data.results ?? []).map((item) =>
				Object.fromEntries(TRIMMED.filter((k) => k in item).map((k) => [k, item[k]])),
			),
		}
		replies[at] = kept
		added++
		return kept
	}
	return { answer, save: () => (added ? writeJson(file, replies) : undefined) }
}

async function loadMatcher() {
	const out = path.join(ROOT, "e2e/.sites/matcher.mjs")
	await build({
		entryPoints: [path.join(ROOT, "e2e/matching/matcher.ts")],
		bundle: true,
		format: "esm",
		platform: "node",
		outfile: out,
		define: { __SIDELOAD__: "false" },
		alias: {
			"@": path.join(ROOT, "src"),
			"webext-bridge/content-script": path.join(ROOT, "e2e/matching/bridge-stub.ts"),
		},
		logLevel: "error",
	})
	return (await import(pathToFileURL(out).href)) as typeof import("./matcher")
}

const heldBack = (card: Card) =>
	createHash("sha1")
		.update(`${card.service}|${card.id || card.title}`)
		.digest()[0] /
		256 <
	HELD_BACK_SHARE

type Graded = Card & {
	got: TmdbRef | null
	gotTitle?: string
	answer?: Answer
	grade: "right" | "wrong" | "blank" | "unchecked" | "unread"
}

async function main() {
	if (!existsSync(REPORTS)) throw new Error("no probe reports: run npm run sites:report -- <captures> first")
	const { cards } = readCards()
	const answersFile = path.join(DATA, "answers.json")
	const answers = readJson<Record<string, Answer>>(answersFile, {})
	if (flag("--answers")) {
		await askWikidata(cards, answers)
		await writeJson(answersFile, Object.fromEntries(Object.entries(answers).sort()))
	}
	const replies = tmdbReplies(flag("--record"))
	const matcher = await loadMatcher()
	matcher.tmdb.answer = replies.answer
	const graded: Graded[] = []
	for (const card of cards) {
		const answer = card.id ? answers[`${card.service}|${card.id}`] : undefined
		if (!card.title) {
			graded.push({ ...card, got: null, answer, grade: "unread" })
			continue
		}
		// the scan passes over these (scan.ts), so they never get a badge
		const skipped = card.title.includes("Netflix") || card.title.includes("Prime Video")
		const match = skipped ? null : await matcher.searchTitle(card.title, card.mediaType, card.year, card.lang)
		const got = match ? `${card.mediaType ?? match.media_type}/${match.id}` : null
		const gotTitle = match
			? `${match.title ?? match.name} (${(match.release_date || match.first_air_date || "").slice(0, 4)})`
			: undefined
		const grade = !answer
			? "unchecked"
			: answer.tmdb === "none"
				? got
					? "wrong"
					: "right"
				: !got
					? "blank"
					: got === answer.tmdb
						? "right"
						: "wrong"
		graded.push({ ...card, got, gotTitle, answer, grade })
	}
	await replies.save()
	await writeFile(path.join(REPORTS, "matching.json"), JSON.stringify(graded, null, "\t"))
	const table = summary(graded)
	await writeFile(path.join(REPORTS, "matching.md"), table)
	console.log(table)
}

function line(name: string, rows: Graded[]) {
	const n = (grade: Graded["grade"]) => rows.filter((row) => row.grade === grade).length
	const [right, wrong, blank] = [n("right"), n("wrong"), n("blank")]
	const checked = right + wrong + blank
	const matched = rows.filter((row) => row.got).length
	// only matches that drew a badge: a card rightly left without one isn't a shown match
	const rightShown = rows.filter((row) => row.grade === "right" && row.got).length
	const pct = (a: number, b: number) => (b ? `${((100 * a) / b).toFixed(1)}%` : "-")
	const score = checked ? ((right - 2 * wrong) / checked).toFixed(3) : "-"
	return `| ${name} | ${rows.length} | ${pct(matched, rows.length)} | ${checked} | ${right} | ${wrong} | ${blank} | ${pct(rightShown, rightShown + wrong)} | ${score} |`
}

function summary(graded: Graded[]) {
	const header =
		"| | cards | coverage | checked | right | wrong | blank | right of shown | score |\n|---|---|---|---|---|---|---|---|---|"
	const services = [...new Set(graded.map((row) => row.service))].sort()
	const block = (rows: Graded[]) =>
		[
			header,
			...services.map((s) =>
				line(
					s,
					rows.filter((r) => r.service === s),
				),
			),
			line("**all**", rows),
		].join("\n")
	const wrong = graded.filter((row) => row.grade === "wrong" && !heldBack(row))
	return [
		"## Held-back set (judge changes here)",
		block(graded.filter(heldBack)),
		"",
		"## Tuning set",
		block(graded.filter((row) => !heldBack(row))),
		"",
		"coverage: cards that get a TMDb match, so a badge if the title has a score. score: (right - 2 x wrong) / checked.",
		"",
		"## Wrong in the tuning set",
		...wrong.map(
			(row) =>
				`- ${row.service} "${row.title}" -> ${row.gotTitle} [${row.got}], answer ${row.answer?.tmdb}${row.answer?.label ? ` (${row.answer.label})` : ""}`,
		),
		"",
	].join("\n")
}

await main()
