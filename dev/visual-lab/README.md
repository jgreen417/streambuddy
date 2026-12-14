# Visual lab

A local development environment for StreamBuddy's visual UI. It opens a saved streaming-service page in Chromium
with the real built extension, entirely from local copies, so badges, card inspector, popup-era styling and the rest
of the visual layer can be developed without opening Netflix, Prime Video or Max, and without an account, network or
API key.

```sh
npm run lab
```

The command builds (or reuses) the store-style extension into `e2e/.build/chrome`, opens a loopback control panel
(printed as `StreamBuddy visual lab: http://127.0.0.1:<port>`), and waits. Pick a state, press **Open state**, and a
Chromium window opens at the page's original address with the extension running on the saved page. Edit
`src/`, save, and the lab rebuilds the extension and reopens the page.

The lab is a development tool, not a test runner or a release path: it never edits `src/`, never ships, and the panel
is loopback-only.

## What it can open

| State kind | Where it comes from | Needs captures? |
|---|---|---|
| **Fixture** | the existing pages in `e2e/visual/fixtures/` (Netflix browse and title page, Prime storefront, Max home), served by the existing visual harness router | no |
| **Capture** | page states saved from the live sites in the `e2e/sites` capture format: `meta.json`, `page.html`, `resources.json` + `resources/`, `images.json`, `feeds.json`, and optional `probe.json`, `shot.png`, `badges.txt` (private fixtures repo only) and, for a state saved with `--record`, `recording.json` + `recording/` + `storage.json` | yes |

Fixture states are always listed, so a clean checkout always has something to open. Captured states are listed when
a captures directory is given:

```sh
npm run lab -- --captures ~/streambuddy-firefox-test/captures
# or
SB_LAB_CAPTURES=~/streambuddy-firefox-test/captures npm run lab
```

The saved pages live in the private `jgreen417/streambuddy-sites` repository (CI checks them out into
`e2e/.sites-fixtures`). This repository does not ship any captures, and no live service is reachable from the lab:
without a captures directory the panel says so instead of pretending. To create captures, follow
[`e2e/sites/README.md`](../../e2e/sites/README.md) — `npm run sites:capture` in a signed-in capture browser.

Captured states open through the existing replay engine: frozen pages are served as saved (`routeCapture`), and a
state saved with `--record` (which has `recording.json` + `recording/`) can run the site's own code from the recording
(`routeRecording`): tick **Interactive capture**. Site scripts never reach the network; the extension's own api lookups (ratings, TMDb, Letterboxd,
IMDb, site data feeds) are answered locally with deterministic fixtures.

## The panel

- **State library** — every fixture and captured state, grouped by service, with the capture's own screenshot when
  one was saved.
- **Session controls** — viewport (desktop / laptop / tablet / phone), ratings profile (`mixed`, `high`, `low`), badge
  style, friends style, rating sources, signed-in toggle, and the interactive flag for recorded captures. Apply
  re-opens the state with those choices.
- **Actions** — Reload page, Rebuild extension, Screenshot (kept in `dev/.lab/shots/` and shown in the panel), and
  **Check inspector**: hover the first card and report the card inspector's title. That inspector check is the
  vertical slice — Netflix fixture → real extension → 27 badges → existing inspector, end to end.
- **Status** — session phase and badge count, build phase/message, missing captures directory, inspector report and
  screenshot strip.

The panel server is a small `node:http` loopback server with a JSON API (see `.agent-work/ARCHITECTURE.md` for the
endpoint table). It binds `127.0.0.1`, rejects non-loopback `Host` headers and cross-origin POSTs, validates bodies
and never lists directories.

## Fixture ratings

Both state kinds seed the extension's `DBCache` with fictional ratings, so no title is looked up live:
fixtures use `e2e/visual/ratings.ts` `SEEDS`, captured states use `seedsFor()` over the probe's card titles. The
`mixed` / `high` / `low` profiles rewrite those seeds (see `profiles.ts`) to show the badge colour range. Seeded
entries carry `cacheVersion: 3` and a matching `sources` value, or the extension would treat them as stale.

## Verifying the lab

```sh
npm run lab:verify   # headless end-to-end acceptance run, writes a screenshot to dev/.lab/shots/
npm run lab:test     # unit tests: capture scanning, rating profiles, panel API server
npx tsc -p dev/visual-lab/tsconfig.json --noEmit
```

`lab:verify` starts the real lab, drives the panel HTTP API the way the panel does and opens the panel page itself.
It proves, in order: the fixture library; the Netflix page with 27 badges and the card inspector opening with a real
title; ratings profile, viewport, badge setting, reload, extension rebuild and screenshot; Prime (14 badges) and Max
(9) coverage; the idle/unknown-state/missing-shot paths; and that the panel page loads, lists states and drives a
session. It exits non-zero if any check fails.

## Layout

```
dev/visual-lab/
  model.ts     shared types and module contracts
  library.ts   fixture states + e2e/sites capture scanning
  fixtures.ts  the bundled fixture page states
  build.ts     extension build + rebuild watcher (e2e/.build)
  profiles.ts  mixed/high/low fictional rating profiles
  session.ts   development Chromium: replay routing, storage seeding, screenshots, inspector check
  server.ts    loopback panel server (JSON API + SSE)
  panel/       the control panel's HTML/CSS/JS (no build step)
  lab.ts       orchestrator (serialises panel actions)
  cli.ts       `npm run lab`
  verify.ts    `npm run lab:verify`
```

Output (screenshots under `dev/.lab/shots/`, scratch state under `dev/.lab/`) is git-ignored; each development browser
runs on a throwaway profile in the OS temp directory that is removed when the session closes. The extension build is the visual suite's own
`e2e/.build/chrome`, built by `e2e/visual/global-setup.ts`, and the browser is launched by
`e2e/visual/harness.ts` `launch()`, so the lab reuses the saved-page and extension machinery rather than duplicating
it.

## Limits

- Saved pages are one moment of a page with the site's scripts removed; site hover cards, menus and transitions do not
  run in a frozen capture (use a recording for those). Video and DRM are not captured.
- A capture contains only what was loaded: responsive breakpoints, other rows, other states and missing assets are not
  invented. The panel reports the capture's own limitations.
- The lab changes nothing in production code or manifests; the extension it loads is the same store-style build the
  visual suite checks.
- Live capture remains a separate step (`npm run sites:capture`) that needs a signed-in capture browser, by design: the
  lab itself is fully offline.
