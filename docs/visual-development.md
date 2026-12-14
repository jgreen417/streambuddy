# Visual development infrastructure

Automated before/after visual review for StreamBuddy. The pipeline lives in
[`e2e/design-review/`](../e2e/design-review/); the interactive lab ([`dev/visual-lab/`](../dev/visual-lab/),
`npm run lab`) remains the manual development counterpart. Opening a page by hand is not acceptance: the acceptance
workflow is *one command → concise JSON summary → one offline HTML report of paired screenshots*.

## Exact commands for the next coding agent

```sh
# setup / environment
npm run visual:doctor                                  # browser, build, fixtures, outputs (JSON with -- --json)
npm run visual:list -- --scope inspector               # stable scenario ids, viewports, descriptions

# 1. capture (or refresh) the default baseline for the current production implementation
npm run visual:baseline -- --all                       # writes baselines/default (72 scenarios, ~85 s)
npm run visual:baseline -- --scope inspector --name tuesday

# 2. compare working changes (default baseline is used automatically)
npm run visual:compare -- --scope badges               # 22 badge captures vs baselines/default (~37 s)
npm run visual:compare -- --scope inspector            # 18 inspector captures (~33 s)
npm run visual:compare -- --changed                    # only scopes impacted by the working tree's changes
npm run visual:compare -- --all                        # every scenario
npm run visual:compare -- --scope badges --json        # full ReviewSummary on stdout
npm run visual:compare -- --scope badges --open        # opens the offline report when done

# 3. compare historical revisions (base and target builds from exact commits, same driver)
npm run visual:compare -- --base-ref ba8d8fb --target-ref bd2d63f --scenario netflix.inspector.film.friends
npm run visual:compare -- --base-ref ba8d8fb --target-ref bd2d63f --scope inspector    # ~75 s for 18 pairs

# 4. reports and durable artefacts
npm run visual:report                                  # regenerate the latest run's report offline
npm run visual:report -- --run <runId> --open
# paired screenshots + per-pair diff:  e2e/.design-review/runs/<runId>/pairs/ , diff/ , before/ , after/
# machine-readable summary:            e2e/.design-review/runs/<runId>/summary.json  (+ summary.md, manifest.json,
#                                      measurements.json)
# offline report:                      e2e/.design-review/runs/<runId>/report.html
# default baseline PNGs:               e2e/.design-review/baselines/default/captures/

# 5. fastest targeted verification
npm run visual:test                                    # 114 unit tests, ~1 s
npx tsc -p e2e/design-review/tsconfig.json --noEmit
npx eslint e2e/design-review --no-cache
npm run visual:compare -- --scenario netflix.inspector.film.friends   # one scenario, ~10-15 s
npm run visual:verify                                  # browser-level evidence suite (~2-3 min)

# 6. design inventory (current design, offline, self-contained)
npm run visual:inventory   # → e2e/.design-review/inventory/badge-inventory.html
```

Exit codes: **0** successful review (visible changes are a normal result), **1** behavioural/placement regression or a
`--strict --budget-percent` breach, **2** invalid input, **3** infrastructure, **4** missing/incompatible baseline,
**5** corrupt artifact. JSON goes to stdout, logs to stderr; use `npm run --silent visual:…` when piping.

## The default baseline and ordinary comparisons

`npm run visual:baseline -- --all` captures all 72 scenarios from the current working tree and writes the named
baseline `default`. From then on every `visual:compare` that does not name a baseline compares the working tree
against `default`. The current `default` baseline covers all supported scenarios (badges, inspector, episodes,
playback, credits, popup, settings), so `npm run visual:compare -- --scope badges` works with no extra arguments.
Named baselines (`--name tuesday`) and `visual:approve` promote verified captures into an existing baseline,
preserving other entries and archiving the previous version under `e2e/.design-review/baselines/.previous/`.
`visual:clean -- --runs --keep N` only removes owned run directories; it never touches baselines.

## Scopes and files

| Scope | Scenario file | Covers |
|---|---|---|
| `badges` | `scenarios/badges.ts` | Netflix browse/Top 10/Continue Watching/episodes/narrow, looks (classic, glass clear/frosted, compact, friend labels/dots/trio/hidden, IMDb-only, dim, signed out), Prime carousel/channel logo/super carousel/hero, Max poster/landscape |
| `inspector` | `scenarios/inspector.ts` | card inspector: friends, signed-out, watched, watchlist, IMDb/TMDb fallbacks, availability collapsed/expanded/empty/error/retry, correction initial/results/selected/error, keyboard focus, left/right viewport clamping |
| `episodes` | `scenarios/episodes.ts` | episode chips and alignment at desktop/narrow/ultrawide |
| `playback` | `scenarios/playback.ts` | timer/notice overlay, undo, speed pill (real component source via esbuild) |
| `credits` | `scenarios/credits.ts` | after-credits review prompt: collapsed, expanded, signed out |
| `popup` | `scenarios/popup.ts` | toolbar popup at its native 340×600: tabs, connected/signed-out, stats, unsupported site, narrow |
| `settings` | `scenarios/settings.ts` | real settings routes and install-first-run pages |

`--changed` maps changed files to scopes/services (badge/shared-style → badges+inspector; adapters → their service;
credits, playback, popup, settings rules; design tokens/unknown source widen). Documentation-only changes report
`no-relevant-tests` and are never counted as a pass.

## How a comparison runs

1. **Two real sources, one driver.** Historical runs build each side's Chrome extension in a temporary detached git
   worktree (dependencies are reused only when the ref's dependency declarations and lockfile match; otherwise the
   build is refused). Baseline runs use the named baseline's captured PNGs as "before". The current scenario/browser/
   capture/diff code drives both sides, and canonical content fingerprints (git blob hashes; no commit SHA in the
   build identity) refuse comparing the same build twice.
2. **Deterministic capture.** The real extension runs on the existing fixture pages through the visual harness; seeded
   ratings, local artwork, no live service. A scenario may fail/empty only its external boundary (provider/search).
   Waits are semantic (fonts, badge counts, inspector content, seeded-profile marker, stable boxes). Element regions
   are scrolled into the viewport and captured there when they fit; taller regions use a beyond-viewport CDP capture
   so the complete region is kept (the Netflix episode list). Frames are freed from animations/caret and captured
   until two consecutive frames are identical.
3. **Workers.** Default two workers (`--workers 1..4`); identical launches share pooled extension contexts (browser
   launch ~2.2 s → ~60 ms per capture after the first). `--no-cache` forces extension rebuilds.
4. **Comparison.** Equal-scale padded pixelmatch (threshold `--threshold`, default 0.1), labelled BEFORE/AFTER pair,
   high-contrast diff, pixel statistics + bounds, per-side geometry/behaviour results. A *regression* is a new
   target-side failure (exit 1); a placement failure both sides share is reported but is not counted as a regression.
5. **Report.** Self-contained HTML (images embedded; portable `report-assets/` bundle for >24 MB runs): filters,
   five screenshot modes, draggable split, zoom/enlarge, keyboard shortcuts. No server/CDN.

Measured timings on the development machine (final code): ordinary `--scope inspector` compare went from **112 s to
~41 s** and the historical two-build `--scope inspector` run from **225 s to ~88 s** after pooling browser contexts,
fixing a swallowed 30 s selector timeout in the availability scenario, and capturing element regions through the
viewport when possible (no beyond-viewport reflow). An ordinary `--scope badges` compare is ~48 s; the milestone pair
~14 s warm; a full 72-scenario baseline capture is ~110 s. Capture costs dominate; comparisons are ~0.1 s per pair
and reports 4–113 ms.

## Provenance and safety

Manifests record both sides' ref, SHA, dirty flag, content fingerprint, cache key, non-secret build flags and
environment; every capture records viewport, scenario version, PNG SHA-256, dimensions, and the run records the
fixture-stack and capture-driver fingerprints (used only to classify identical-source pixel differences as capture
noise — it can never hide a changed fixture, driver or source). Manifests use repo-relative paths. Nothing writes
outside the git-ignored `e2e/.design-review/`; no dependencies are installed, no credentials or live services are
touched, and nothing is pushed.

## Design inventory

`npm run visual:inventory` captures every rating-badge scenario in the current design — Netflix, Prime Video and HBO
Max; classic/glass-clear/glass-frosted/compact styles; friends labels/dots/trio/hidden; personal watched/watchlist/
seen states and signed-out; representative desktop, narrow, mobile and ultrawide viewports — and writes one
self-contained offline HTML file:
`e2e/.design-review/inventory/badge-inventory.html` (~5.7 MB, images embedded, no network). It is an inventory of the
current design, not a proposal: production styles are untouched.

## Limitations

- No live service is needed or contacted; captures are the existing fixture pages. Saved live pages (`e2e/sites`) are a
  separate private feed and are not required.
- Horizontal carousel rows may be wider than the page by design; the capture keeps the page-width part (there is
  nothing renderable beyond it) and does not warn. Vertical content outside the page document is reported.
- A pre-existing placement issue is recorded honestly: at a 900 px wide viewport two Netflix badge chips spill off
  narrow artwork (`netflix.badges.narrow` reports geometry `fail`, identical on both sides, not a regression).
- Matrix items not deterministically reproducible remain PENDING rather than claimed: inspector viewport.bottom,
  correction typing/empty variants, keyboard Tab/Shift+Tab sequencing, playback bedtime/autoplay, credits
  mobile/ultrawide, popup loading/error, settings validation/onboarding errors, extra services without fixtures.
- Component previews (`visual:preview`) are labelled `SIMULATED COMPONENT PREVIEW`; extension-mode preview reuses the
  lab. Generated runs/baselines/cache/inventory live under the git-ignored `e2e/.design-review/` (durable locally,
  not committed).
