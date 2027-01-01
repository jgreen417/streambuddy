# Chrome Web Store listing

Paste these into the Developer Dashboard. Character limits are noted where the store enforces them.

## Store listing tab

**Name** (from the manifest, 39 of 75 characters): streamBuddy - Letterboxd & IMDb Ratings

Keep service names out of the title: Chrome's keyword-spam policy covers titles, and 1.1.0 was already rejected for keyword-heavy copy. The services go in the summary and description instead.

**Summary** (132 max, currently 123; name a few services, not all of them: Chrome rejected 1.1.0's full list as excessive keywords):
> Letterboxd and IMDb ratings on Netflix, Disney+, Prime Video and more: friends' scores, episode ratings and intro skipping.

**Category:** Entertainment

**Language:** English (Australia), or English

**Description:**

Keep lists of brand names out of the description, including the not-affiliated line. Chrome rejected 1.4.0 for excessive keywords (Yellow Argon) over a disclaimer that named eight brands in a row, as it rejected 1.1.0 for listing every service. Name a few services once, in the first sentence, and say "ratings sites" or "streaming services" elsewhere.

> streamBuddy shows Letterboxd and IMDb ratings on Netflix, Disney+, Prime Video and more of the streaming sites you already use. Every title card gets one clear score, with your friends' ratings beside it. Hover to see the other scores side by side, with the year and genres.
>
> Scores your way
> • One score on every poster, with separate choices for films and for series
> • Audience or critic scores, whichever you trust more
> • Rotten Tomatoes critics' scores in the hover card, once you allow access to that site
> • Ratings for every episode of a season
> • An optional cut-off that hides low-rated titles, and sort-by-rating on search pages
>
> Your friends, on the poster (optional)
> • Connect your Letterboxd profile to see friends' average rating on matched films, and who rated them
> • Your own stars on films you've logged, with watchlisted films marked
> • A review pill as the credits roll, with your friends' ratings and a one-click way to add your own
> • Share your rating as a story-sized image made from the film's poster, to copy or save. Nothing is uploaded.
>
> Watch without the fiddly bits
> • Optional automatic skipping of supported intro, recap and credits controls, with a short notice, Undo, and Stop skipping for a show whose intro you love
> • Optional skipping of ads on services that show an ad timer
> • Speed that sticks: remembered per service and kept on the next episode, with Shift + < / > shortcuts
> • A time pill that shows when the episode ends, with a sleep timer
> • Optional handling of "Still watching?" prompts, and an optional pause after a few episodes autoplay in a row; available controls vary by service and title
>
> Trying other sites (beta)
> • On a few streaming sites streamBuddy doesn't fully support yet, a small card offers to try ratings and speed control there. It stays off until you turn it on for that site, and some posters may be missed.
>
> Stats
> • Weekly watch time by service, plus watchlist films that are streaming now
>
> Setup takes two minutes
> Ratings work straight after install. Adding your profile name to see friends' ratings is optional.
>
> Private by design
> No streamBuddy account, no developer server and no analytics. Ratings requests go straight from your browser to the ratings sites. Your settings use your browser's sync storage, and watch-time stats stay on your device.
>
> streamBuddy is free and open source (GPL-3.0). It started from the Streaming enhanced extension by Dreamlinerm. If it helps you pick better films, you can support it at ko-fi.com/joshgreen48454. It is an independent project, not affiliated with or endorsed by any streaming service or ratings site. This product uses the TMDb API but is not endorsed or certified by TMDb.

**Graphics:**

| Asset | Size | Status |
|---|---|---|
| Store icon | 128×128 PNG | Ready: `src/assets/Logo/icon-128.png` (96×96 mark with 16px transparent padding, as the store asks) |
| Screenshots | 1280×800 PNG | Ready: the five files below, in this order |
| Small promo tile | 440×280 PNG | Ready: `store/promo-small.png` (December 2026, capsule badge) |
| Marquee promo tile (optional) | 1400×560 PNG | Ready: `store/promo-marquee.png` (December 2026, hover card) |

**Screenshots** (1280×800, upload in this order, replacing the current ones). Rendered from the extension in the visual-check harness over saved service pages, with real Letterboxd, IMDb and Rotten Tomatoes scores; the files are kept outside the repo:
1. `1-ratings.png`: "Letterboxd and IMDb ratings on every title", Netflix rows with the score badge and friends' ratings
2. `2-hover-card.png`: "Hover for every score", the hover card on Netflix
3. `3-episodes.png`: "Scores for every episode", a Netflix season with IMDb episode ratings
4. `4-skip-speed.png`: "Skip intros and ads, and set your own speed", the player controls, skip notice and popup
5. `5-services.png`: "Works on Prime Video, HBO Max, Tubi and more"

**Links:**
- Homepage: https://github.com/jgreen417/streambuddy
- Support: https://github.com/jgreen417/streambuddy/issues

## Privacy practices tab

**Single purpose:**
> Show film and TV ratings from Letterboxd and IMDb on streaming sites, with playback conveniences (skip intro and speed) for those same sites.

**Permission justifications:**

| Permission | Justification |
|---|---|
| `storage` | Saves the user's settings, Letterboxd username and TMDb key, and a local cache of ratings so titles aren't looked up repeatedly. |
| `activeTab` | Lets the toolbar popup see which streaming service the current tab is on, so it can show that service's settings. |
| Host: `letterboxd.com` | Fetches public film pages for ratings and, if the user enters a username, their public diary, watchlist and friends' ratings. |
| Host: `caching.graphql.imdb.com` | Fetches IMDb ratings and Metascores for titles, and IMDb ratings for episodes. |
| Optional host: `www.rottentomatoes.com` | Asked for only when the user accepts streamBuddy's one-time Rotten Tomatoes offer or switches it on in the popup. Searches Rotten Tomatoes for a title's Tomatometer score. |
| Beta hosts: Apple TV+, Paramount+, Hulu, Peacock, Stan, Binge, Mubi, the Criterion Channel, Plex | A beta for streaming services streamBuddy doesn't fully support yet. It is off by default: on these sites a small card offers to turn it on, and "No thanks" stops it asking on that site for good. Until the user turns it on for a site, nothing is read or changed there. Once on, it reads title names under posters to show ratings and adds speed control to the playing video. |
| Content scripts on Netflix, Prime Video/Amazon, HBO Max, Disney+, Crunchyroll and Tubi | Reads title names to place rating badges, and finds the player's skip buttons and ad timer to skip intros, credits and ads. Prime Video is hosted on Amazon's domains, so those are included. On Netflix it asks Netflix's own site, the way Netflix's pages do, whether each card is a film or a show, its year and, for an episode, its series, and keeps those answers on the device. On HBO Max, Prime Video and Disney+ a small page script reads the service's own playback responses for the end-credits time, so the review pill appears as the credits start; it only reads those responses, changes nothing and sends nothing anywhere. On Crunchyroll it reads Crunchyroll's public skip-times file for the episode playing, the same one Crunchyroll's player loads. On Tubi it reads the credits and ad-break times from the data Tubi writes into its own page, loading that page again from tubitv.com once Tubi has moved on to the next title. |

**Remote code:** No. All code is in the package. Nothing is fetched and run with eval.

**Data usage** (tick these boxes):
- **Personally identifiable information:** yes. The optional Letterboxd username is stored in browser sync storage and used to request that public profile from Letterboxd.
- **Website content:** yes. Title names on streaming pages are sent to TMDb, Letterboxd and IMDb to look up ratings, and to Rotten Tomatoes if the user allows it.
- **Authentication information:** yes. streamBuddy's built-in TMDb key, or the user's own if they add one, is sent only to api.themoviedb.org.
- **Web history:** yes. The extension keeps a local record of recently displayed streaming titles and their URLs for its Stats tab, and reads the current streaming tab to select service settings. It does not read general browser history.
- **User activity:** yes. Watch time by day and service is recorded locally for the Stats tab. It is never sent to the developer.
- Everything else (health, financial, location, communications): no.

Local processing and browser sync storage still count as data handling for Chrome Web Store disclosure. See https://developer.chrome.com/docs/webstore/program-policies/user-data-faq.

Then tick all three certifications: data isn't sold, isn't used for unrelated purposes, and isn't used for creditworthiness.

**Privacy policy URL:** https://github.com/jgreen417/streambuddy/blob/main/PRIVACY.md

## Distribution tab

- **Visibility:** Public, or Unlisted for a soft launch
- **Pricing:** Free
- **Regions:** All

## Reviewer notes (test instructions field)

> Ratings work straight after install with streamBuddy's built-in TMDb key; no account or setup is needed. A Letterboxd username is optional (any public profile works). Ratings appear on title cards on netflix.com, primevideo.com, play.hbomax.com, disneyplus.com, crunchyroll.com and tubitv.com (Tubi is free, no sign-in). The hover card appears when you hover a score. Rotten Tomatoes is off until allowed: a one-time card on a streaming page offers it, and its Allow opens a streamBuddy page whose button makes Chrome ask for rottentomatoes.com. It can also be switched on in the toolbar popup. The beta sites (Apple TV+, Paramount+, Hulu, Peacock, Stan, Binge, Mubi, the Criterion Channel, Plex) show only a small "Try the beta" card until it is turned on for that site.

---

# Firefox Add-ons (addons.mozilla.org) listing

Submit at https://addons.mozilla.org/developers/addon/submit/ and choose "On this site".

**Files to upload:**
1. **Add-on:** `release/firefox-1.0.0.zip`. Build it with `npm run build:release:firefox`.
2. **Source code:** when asked "Do you need to submit source code?", answer **Yes**, because the add-on is bundled by Vite. Upload `release/streambuddy-source.zip`, made with `npm run build:source` from a clean, committed checkout.

**Compatibility:** Firefox (desktop) only.

**Name** (50 max, from the manifest, 39): streamBuddy - Letterboxd & IMDb Ratings

**Add-on URL:** `streambuddy-ratings` (`streambuddy` was taken)

**Summary** (250 max):
> Letterboxd and IMDb ratings on Netflix, Disney+, Prime Video and more: your friends' scores on every poster, an IMDb rating on every episode, and optional skipping of intros, recaps and credits. Free, open source, no tracking.

**Description:** reuse the Chrome description above. AMO supports basic Markdown, so the sentence-case headings can become `**bold**`.

**Categories** (up to 2): Photos, Music & Videos · Search Tools

**Tags:** letterboxd, imdb, netflix, ratings, movies

**Support email:** your own (a separate address is fine). **Support site:** https://github.com/jgreen417/streambuddy/issues

**Licence:** GNU General Public License v3.0

**Privacy policy:** AMO asks for the policy text itself, not a link. Paste the contents of `PRIVACY.md`.

**Notes to reviewer:**
> streamBuddy is built from the uploaded source with Vite. To reproduce the package:
>
> 1. Node.js 24 and npm 11 (built with Node 24.21.0, npm 11.19.0).
> 2. `npm ci`
> 3. `npm run build:release:firefox`
> 4. The unpacked add-on is in `release/firefox/` and the zip is `release/firefox-1.0.0.zip`.
>
> Release builds embed streamBuddy's shared TMDb key from the `STREAMBUDDY_TMDB_KEY` environment variable (given in these notes); `.env` is not used. Ratings work without setup. A Letterboxd username is optional (any public profile works). Ratings appear on title cards on netflix.com, primevideo.com, play.hbomax.com, disneyplus.com and crunchyroll.com once signed in.
>
> Permissions: storage and activeTab, plus host access to letterboxd.com and caching.graphql.imdb.com for ratings, optional access to www.rottentomatoes.com (asked for only when the user allows Rotten Tomatoes), and content scripts on Netflix, Prime Video, HBO Max, Disney+, Crunchyroll and Tubi, plus an off-by-default beta on nine more streaming sites (listed in the manifest) that reads only title names under posters and the playing video's speed once the user turns it on for a site. On HBO Max, Prime Video and Disney+ a page script reads only the service's own playback responses, for the end-credits time; on Crunchyroll the content script reads Crunchyroll's public skip-times file; on Tubi it reads the credits and ad-break times from Tubi's own page data, loading that page again from tubitv.com once Tubi has moved on to the next title. Data collection: website content (title names sent to TMDb, Letterboxd and IMDb to look up ratings) and authentication info (the built-in or user's own TMDb key and the Letterboxd username, sent only to those services). Nothing goes to the developer.
>
> The single linter warning (innerHTML) is in Vue's runtime (`runtime-dom.esm-bundler.js`), not in streamBuddy's code.

**Before submitting, test in Firefox:** load `release/firefox/manifest.json` via `about:debugging` → This Firefox → Load Temporary Add-on. Then check badges on Netflix, Prime Video, HBO Max, Disney+, Crunchyroll and Tubi, the welcome page, and the popup.
