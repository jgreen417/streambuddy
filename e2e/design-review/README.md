# design-review — automated before/after visual review

One typed pipeline for proving a StreamBuddy change visually: capture the same scenarios against two real builds
(historical refs, or a named baseline and the working tree), compare the PNGs, and read one offline HTML report.
`docs/visual-development.md` is the developer guide; this file is the module map and the contract for adding work.

```sh
npm run visual:doctor
npm run visual:compare -- --base-ref ba8d8fb --target-ref bd2d63f --scenario netflix.inspector.film.friends
npm run visual:compare -- --scope inspector
npm run visual:baseline -- --scope inspector --name tuesday
npm run visual:report -- --open
npm run visual:test && npm run visual:verify
npm run visual:inventory    # offline badge-design inventory → e2e/.design-review/inventory/badge-inventory.html
```

## Module map

| File | Responsibility |
|---|---|
| `model.ts` | frozen types: `ScenarioDefinition`, capture/manifest/summary/baseline shapes, exit codes |
| `paths.ts` | `e2e/.design-review/{baselines,runs,cache}` layout, atomic writes, path-traversal guards |
| `provenance.ts` | git ref resolution, working-tree/committed content fingerprints, environment fingerprint |
| `build.ts` | temporary detached worktree builds for historical refs, build cache keyed by content, distinct-side guard |
| `browser.ts` | one capture driver over the existing visual harness; boundary overrides for provider/search failures; screenshots |
| `components.ts` | actual-source component bundles (overlay, inspector) for component captures and preview |
| `scenarios/` | the registry content: `badges`, `inspector`, `episodes`, `playback`, `credits`, `popup`, `settings`, shared `helpers.ts` |
| `registry.ts` | validates the scenario list and applies OR-within/AND-between selection |
| `capture.ts` | bounded-concurrency capture of a selection for one side; per-capture failures instead of aborts |
| `diff.ts` | padded-margin PNG comparison, high-contrast diff, labelled BEFORE/AFTER pair (no new dependencies) |
| `storage.ts` | immutable named baselines, atomic promotion with a recoverable previous version, run cleanup |
| `changed.ts` | changed-file → scope/service/scenario mapping (`--changed`) |
| `summary.ts` | `ReviewSummary` (`summary.json`) and concise `summary.md` |
| `report.ts` | self-contained/portable offline HTML report and offline regeneration |
| `inventory.ts` | standalone offline HTML inventory of every current rating-badge scenario (auxiliary tooling) |
| `compare.ts` | orchestration: selection, builds, captures, comparisons, tolerance rules, exit codes |
| `cli-args.ts`, `cli.ts` | the one typed CLI; validation and the `visual:*` commands |
| `dev/visual-lab` (lab) | interactive counterpart, reused by `visual:preview --mode extension`; not rebuilt here |

## Adding a scenario

1. Add one `ScenarioDefinition` entry to the matching scope module (no switch statements anywhere):
   stable `id` (`<service>.<scope>.<subject>.<state>`), bumped `version` when the interaction/target changes, scope,
   service, description, tags, the viewports it applies to, the product files it depends on, optional settings /
   signed-in / route override, and `open`.
2. Implement `setup` (semantic interactions only — hover, click, waits from `scenarios/helpers.ts`), `assertReady`
   (throw unless the state under test is on screen), `captureTarget` (element/union with margins, or page), and
   `measure`/`verify` where the spec has placement or behaviour expectations.
3. Add structural coverage to `tests/scenarios.test.ts` if it is a new kind of entry, then:
   `npx vitest run --config e2e/design-review/vitest.config.ts` and `npx tsc -p e2e/design-review/tsconfig.json`.
4. Capture a baseline for the scope (`visual:baseline -- --scope <scope> --replace`) only after reviewing the
   report. The durable `default` baseline is refreshed with `visual:baseline -- --all --replace`.

## Conventions

- No arbitrary sleeps, no live services, no unseeded data, no `src/` edits.
- Every generated path goes through `paths.resolveInside`; every summary/report string is escaped.
- A regression (semantic/geometry) is exit 1; capture failures are infrastructure (3); corrupt artifacts are 5.
- `npm run visual:test` for the unit tests; `npm run visual:verify` for browser-level evidence
  (`e2e/.design-review/verify/evidence.json`).
