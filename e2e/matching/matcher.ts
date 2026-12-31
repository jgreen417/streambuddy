// streamBuddy's own TMDb search and pick (utils/lookup.ts searchTitle), bundled by score.ts with the extension's
// messaging swapped for bridge-stub.ts, so the scorer runs exactly the code the extension runs.
export { searchTitle } from "@/utils/lookup"
export { tmdb } from "./bridge-stub"
