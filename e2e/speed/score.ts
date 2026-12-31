// Summarises the speed bench's last run (e2e/.results/speed): each page's median over its runs, then the median over
// pages. npm run speed:score runs the bench and prints this; `tsx e2e/speed/score.ts` prints it again.
import { readdirSync, readFileSync } from "node:fs"
import path from "node:path"
import type { Run } from "./speed.bench"

const DIR = path.resolve(process.argv[2] ?? "e2e/.results/speed")
const median = (values: number[]) => {
	const sorted = values.filter(Number.isFinite).sort((a, b) => a - b)
	if (!sorted.length) return Number.NaN
	const mid = Math.floor(sorted.length / 2)
	return Math.round(sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2)
}
const COLUMNS = {
	"first visit, on screen 90%": (run: Run) => run.cold.t90,
	"first visit, all 90%": (run: Run) => run.cold.allT90,
	"repeat visit 90%": (run: Run) => run.warm.t90,
	"repeat, after cards appear 90%": (run: Run) => run.late?.t90 ?? Number.NaN,
	"hover card full": (run: Run) => median(run.hover.map((hover) => hover.full)),
	badges: (run: Run) => run.cold.badges,
	"TMDb requests": (run: Run) => run.requests["api.themoviedb.org"] ?? 0,
	"Letterboxd requests": (run: Run) => run.requests["letterboxd.com"] ?? 0,
	"IMDb requests": (run: Run) => run.requests["caching.graphql.imdb.com"] ?? 0,
}
const pages = readdirSync(DIR)
	.filter((file) => file.endsWith(".json"))
	.map((file) => file.replace(/\.json$/, ""))
	.sort()
const rows = pages.map((name) => {
	const runs: Run[] = JSON.parse(readFileSync(path.join(DIR, `${name}.json`), "utf8"))
	return { name, ...Object.fromEntries(Object.entries(COLUMNS).map(([key, read]) => [key, median(runs.map(read))])) }
})
const overall = Object.fromEntries(
	Object.keys(COLUMNS).map((key) => [key, median(rows.map((row) => row[key as keyof typeof row] as number))]),
)
console.table([...rows, { name: "MEDIAN", ...overall }])
console.log(
	`score (median ms, lower is faster): first visit on screen ${overall["first visit, on screen 90%"]}, ` +
		`first visit all ${overall["first visit, all 90%"]}, repeat ${overall["repeat visit 90%"]}, after cards appear ${overall["repeat, after cards appear 90%"]}, hover card ${overall["hover card full"]}`,
)
