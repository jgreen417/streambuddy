# Visual checks

Checks the rating badges, the credits prompt, the episode chips, the player's skip notices, speed pill and time pill
(`overlay.visual.ts`, which bundles `src/playback/overlay.ts` on its own), the toolbar popup and the settings pages without
opening a streaming site or a real browser. CI runs them on every pull request (`.github/workflows/visual.yml`).

## What a run does

1. Builds the Chrome extension as a store build (`global-setup.ts`).
2. Loads it into headless Chromium and opens saved copies of the sites (`fixtures/`): Netflix's standard, Top 10,
   Continue Watching, episode and narrow cards; Prime's carousel cards (with and without the prime or a channel logo),
   large cards, super carousel (also hovered, when Prime redraws the card around the badge), Top 10 and hero; Max's
   posters and landscape tiles; Netflix's player at the credits; and a Netflix series page with its episode list. The
   popup and settings pages (`pages.visual.ts`) open from the extension itself, at a fixed date so the Stats tab draws
   the same every run. Every request is answered by `harness.ts`, with ratings seeded from `ratings.ts`, so nothing
   touches the network or needs an account.
3. Measures every badge against the placement spec (`geometry.ts`): 3px from the artwork's right edge and from its top
   (Netflix) or bottom (Prime, Max), 3px above Prime's channel logo, inside the artwork, and corners concentric with
   the artwork's.
4. Checks what each overlay and page should do: the credits pill and card, the skip notices, the speed pill and the time pill menu, the
   popup's tabs, every settings page opening, the card inspector's links and the episode chips' alignment.

No screenshots are compared: pixel comparisons broke on font and timing noise far more often than they caught a real
problem. Look at a visual change in the browser before merging it.

## When a check fails

Placement failures name the card and the gap, for example `Past Lives: 5px from the top, want 3px`. The
**visual-report** artifact has the HTML report: open `index.html`.

## Running locally

```sh
npm run test:visual
npx playwright show-report e2e/.report
```

## Adding a case

- A new card layout: add its markup to the site's fixture, mark the artwork with `data-sb-art` and
  `data-sb-corner="top|bottom"`, give the title a rating in `ratings.ts`, and bump the site's badge count in
  `sites.ts`. Prime's cards must stay on one line with no whitespace inside them, as Prime serves them.
- A new setting: add an entry to `LOOKS` in `cards.visual.ts`.
- A new settings page: add its route to `pages.visual.ts`.
- A new overlay (the after-credits pill): add a test in `credits.visual.ts` on the player fixture; its states are
  already listed there as pending tests.
