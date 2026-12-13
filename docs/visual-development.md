# Visual development infrastructure

Automated before/after visual review for StreamBuddy. Implemented in [`e2e/design-review/`](../e2e/design-review/);
the interactive lab ([`dev/visual-lab/`](../dev/visual-lab/) — `npm run lab`) remains the development counterpart,
but opening a page by hand is not acceptance. This pipeline is: change a component → run one command → read a
concise JSON summary → open one offline HTML report of paired screenshots.

## Quick start

```sh
npm run visual:doctor                                   # environment, browser, build, fixture routing
npm run visual:list -- --scope inspector --json         # stable scenario ids, viewports, descriptions
npm run visual:compare -- --base-ref ba8d8fb --target-ref bd2d63f \
  --scenario netflix.inspector.film.friends             # historical before/after pair
npm run visual:compare -- --scope inspector --base-ref ba8d8fb --target-ref bd2d63f
npm run visual:baseline -- --scope inspector --name tuesday   # current working tree as a named baseline
npm run visual:compare -- --scope inspector                   # named baseline vs working tree
npm run visual:report -- --run <runId> --open           # regenerate the report offline
```

Every command runs from the checkout root, keeps JSON on stdout and logs on stderr, and writes only under the
git-ignored `e2e/.design-review/`. npm itself prints its `> script` banner on stdout; for machine-readable output pipe
with `npm run --silent visual:…` (or invoke `npx tsx e2e/design-review/cli.ts …` directly).

## Scopes and files

| Scope | Scenario file | What it covers | Product files |
|---|---|---|---|
| `badges` | `scenarios/badges.ts` | card badges: Netflix browse/Top 10/Continue Watching/episodes/narrow, looks (classic, glass clear/frosted, compact, friend labels/dots/trio/hidden, IMDb-only, dim), Prime carousel/channel logo/super carousel/hero/Top 10, Max poster/landscape | `src/content-script/badge.ts`, `page-feature-styles.ts`, service adapters, design tokens |
| `inspector` | `scenarios/inspector.ts` | the card inspector: friends, signed-out, watched, watchlist, IMDb/TMDb fallbacks, availability collapsed/expanded/empty/error/retry, correction initial/results/selected/error, keyboard focus, left/right viewport clamping | `src/content-script/inspector.ts`, `badge.ts`, `profile.ts`, `cache.ts` |
| `episodes` | `scenarios/episodes.ts` | episode chips and alignment at desktop/narrow/ultrawide | `src/utils/page-features.ts`, title-page reader |
| `playback` | `scenarios/playback.ts` | timer/notice overlay, undo, speed pill closed/open — real component source via esbuild | `src/playback/overlay.ts`, `engine.ts` |
| `credits` | `scenarios/credits.ts` | after-credits review prompt: collapsed, expanded, signed out | `src/content-script/credits.ts`, `credits-review.ts` |
| `popup` | `scenarios/popup.ts` | toolbar popup at its native 340×600 size: tabs, connected/signed-out, stats populated/empty, unsupported site, narrow | `src/ui/action-popup/**`, `src/stores/**` |
| `settings` | `scenarios/settings.ts` | real settings routes (experience, playback, account, backup, guide, changelog, install) and install-first-run | `src/ui/options-page/**` |

Changing a file selects scenarios automatically (`visual:compare --changed`): `badge.ts`/shared styles → badges +
inspector; `inspector.ts` → inspector; a service adapter → that service; credentials/credits → credits;
`overlay.ts`/playback engine → playback; popup/options-page → popup/settings; design tokens or unknown source files
widen to all scopes and say why. Documentation-only changes report "no relevant tests" and are never a pass.

## How a comparison works

1. **Two real sources, one driver.** A historical run builds each side's Chrome extension from the exact ref in a
   temporary detached git worktree (dependencies are reused only because the lockfiles/manifests agree; a mismatch is
   refused). A baseline run uses the named baseline's captured PNGs as the "before" side. The current scenario,
   browser and capture code drives both sides, so only the product source differs.
2. **Deterministic capture.** The real extension runs on the existing fixture pages through the visual harness
   (`e2e/visual/harness.ts`): seeded ratings/friends, fixed fixture HTML, local artwork, no live service. External
   boundaries can be failed/emptied per scenario (`provider-error`, `provider-empty`, `search-error`,
   `search-empty`) and nothing else about the page changes. Waits are semantic (fonts, badge counts, inspector
   content, stable boxes); no arbitrary sleeps.
3. **Paired review.** Before/after PNGs are compared on an equal-scale padded canvas with pixelmatch (colour
   sensitivity 0.1, `--threshold` to change), and the run writes `before/`, `after/`, `pairs/` (labelled BEFORE/AFTER
   side by side), `diff/` (high-contrast changed pixels), `diagnostics/`, `manifest.json`, `report.html`,
   `summary.json`, `summary.md`.
4. **Offline report.** A self-contained HTML file (images embedded; larger runs fall back to a portable
   `report-assets/` folder) that opens from Finder with no server: filters (search/scope/service/viewport/status,
   changed-only/failures-only/hide-unchanged), screenshot modes (before, after, pair, diff, draggable split), zoom,
   enlarge, prev/next, and keyboard shortcuts (J/K/arrows, 1–5, F, Escape). Section 8 of the recovered spec has the
   full contract.

## Exit codes

| Code | Meaning |
|---|---|
| 0 | review succeeded — visible changes are a normal result |
| 1 | behavioural or geometry regression (or a `--strict --budget-percent` breach) |
| 2 | invalid input: unknown flags/filters/combinations, empty selection, unreadable ref |
| 3 | infrastructure: browser/build/fixture failure |
| 4 | missing or incompatible baseline (including scenario version drift) |
| 5 | corrupt or incomplete artifact (bad PNG, manifest, hash mismatch) |

## Provenance and safety

Every run records both sides' ref, resolved SHA, dirty flag, content fingerprint, build cache key and non-secret
build flags; every capture records viewport, scenario version, PNG SHA-256, dimensions and environment (OS, Node,
Playwright, browser, font hash, DPR), and every run records the fixture-stack and capture-driver fingerprints so an
"identical source" noise classification can never hide a changed fixture or driver. Baselines are immutable unless captured with `--replace` or promoted with
`visual:approve` (atomic, previous version preserved under `baselines/.previous/`). `visual:clean` only removes
owned run directories, refuses traversal/symlinks, and never touches baselines. The pipeline never edits `src/`,
never pushes, never installs dependencies, and never opens a live service.

## Evidence

`npm run visual:test` runs the pipeline's unit tests (PNG diff edge cases and defect detection, baseline
protection/promotion/corruption, CLI filters/exit codes, changed-file mapping, report escaping/offline behaviour,
scenario registry). `npm run visual:verify` runs the browser-level evidence: the milestone historical pair, the four
inspector pairs (including the old build's missing retry control recorded as a behaviour difference), three-run
capture noise per mode, deliberate defect detection, the offline report opened from `file://`, offline
regeneration, a disposable baseline compared with the same source, changed-selection mapping, CLI JSON/exit codes
and worktree cleanup. Evidence JSON: `e2e/.design-review/verify/evidence.json`.

## Troubleshooting

- **Doctor fails at browser launch** — set `PLAYWRIGHT_BROWSERS_PATH` (the pipeline respects it, and falls back to
  `/tmp/sb-pw` when present); on macOS a Crashpad/bootstrap permission error before extension load is an environment
  failure, not a product bug.
- **"refusing to compare the same build twice"** — the two refs resolve to the same source fingerprint; pass a
  different `--target-ref`, or `--allow-same-source` for a deliberate diagnostic run.
- **Missing/incompatible baseline (4)** — a scenario version changed or the baseline lacks captures for the
  selection: re-run `visual:baseline -- --replace` (or `visual:approve` from a verified run).
- **Noisy historical pairs** — check the warnings: different badge-font hash, browser, device scale or OS are
  flagged; historic differences in font rasterisation are informational, semantic/geometry failures are not.
- **No captures directory for saved live pages** — the pipeline runs on fixtures by design; saved live pages are a
  separate private feed (`e2e/sites`) and are not required.
