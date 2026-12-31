# Speed bench

How long streamBuddy takes to put badges on a page, and to fill in the hover card, timed on the saved site pages
(`e2e/sites`, in the private streambuddy-sites repo) with the built extension.

```sh
npm run speed:score                       # builds, runs the bench, prints the table
npx tsx e2e/speed/score.ts                # prints the last run again
SPEED_PAGES=prime-home SPEED_RUNS=1 npm run speed:score
```

Each page is opened three times (`SPEED_RUNS`), each time in a new browser with nothing cached, as a new viewer:
the built-in TMDb key, no Letterboxd account, the default score choices.

| Column | What it times, from the start of navigation |
|---|---|
| first visit, on screen 90% | until 90% of the badges in the window are drawn, nothing cached |
| first visit, all 90% | the same for every badge the first pass draws, including the screen ahead that is looked up early |
| repeat visit 90% | the on-screen badges again after a reload, from the cache |
| hover card full | from the pointer reaching a badge until the card shows its last score (it opens after 450 ms) |

The rating sites are answered by `stub.ts` after a fixed delay per site (TMDb 150 ms, IMDb 200 ms, Letterboxd
300 ms): a lookup costs its round trips, so the bench measures how requests are ordered and overlapped and how
much work the page does, not the real network. It also counts the requests sent to each site, which a change
mustn't raise without a reason. Every title is found, so badge counts here aren't the saved pages' `badges.txt`.

The table is each page's median over its runs, then the median over pages. To compare with another build, run it
into its own folder: `SPEED_EXTENSION=<unpacked build> SPEED_OUT=e2e/.results/speed-other npx playwright test -c
playwright.speed.config.ts`, then `npx tsx e2e/speed/score.ts e2e/.results/speed-other`.
