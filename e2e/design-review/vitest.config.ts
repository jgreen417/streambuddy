import path from "node:path"
import { defineConfig } from "vitest/config"

// The repository's main Vitest config deliberately excludes e2e/. The design-review pipeline's unit tests live under
// e2e/design-review/tests, so they get their own tiny Node-environment config and a dedicated npm script.
export default defineConfig({
	root: path.resolve(import.meta.dirname, "../.."),
	test: {
		include: ["e2e/design-review/tests/**/*.test.ts"],
		environment: "node",
		globals: false,
	},
})
