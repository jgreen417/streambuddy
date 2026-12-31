# Poster matching score

How often streamBuddy puts the right rating on the right poster, measured on the saved pages in streambuddy-sites.

```sh
npm run sites:report -- ../streambuddy-sites/captures   # what the site code reads on every saved page
npm run matching:score -- --data ../streambuddy-sites/matching
```

Each card the site code reads is run through the extension's own TMDb search and pick (`utils/lookup.ts`
`searchTitle`, unchanged), and the title it lands on is checked against an answer key that doesn't come from
streamBuddy:

- **Wikidata**, which links each service's own id for a title (the card's link, or Netflix's `data-videoid`) to TMDb.
- **Hand-checked answers** for cards Wikidata doesn't know, judged from the card's own artwork where a title has
  namesakes. Each carries a note saying how it was decided.

Every card is graded right, wrong or blank (no match, so no badge). A wrong rating misleads, so the score is
`(right - 2 x wrong) / checked`. Coverage, the share of cards that get a match at all, is reported beside it so the
score can't be raised by showing fewer badges. Cards are split for good into a tuning set and a held-back set (30%)
by a hash of their service id: work from the tuning set's list of wrong cards, and judge a change on the held-back set.

Netflix cards carry no year or type, so the extension asks Netflix's pathEvaluator for each card (see
`src/utils/netflix-videos.ts`). Saved pages can't answer that, so the answers are in `matching/netflix.json`
(video id -> `type`, `releaseYear`), fetched once in a signed-in browser with the same request.

TMDb's replies are recorded in `matching/tmdb.json` (only the fields the pick reads), so a run is offline and gives
the same answer every time. A change that sends new searches needs `--record` with `TMDB_TOKEN` (a v4 read token) or
`TMDB_KEY` set; `--answers` asks Wikidata about cards with no answer yet. Behind a proxy, Node's fetch also needs
`NODE_USE_ENV_PROXY=1`.

The data lives in the private streambuddy-sites repo because the card titles come from signed-in pages.

Limits: coverage counts a TMDb match, not a drawn badge (a match with no score on any site shows nothing); the key
leans towards well-known titles, which Wikidata knows better; saved pages are one moment of each service.
