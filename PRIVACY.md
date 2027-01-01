# streamBuddy privacy policy

_Last updated: 22 October 2026_

streamBuddy is a browser extension that shows film and TV ratings on streaming sites. It has no server, no analytics and no advertising. The developer never receives your data.

## What streamBuddy stores, and where

All of the following stays in your browser's extension storage. "Synced" items travel only through your own browser account's sync, if you have it turned on.

| Data | Where | Why |
|---|---|---|
| Your settings | Synced | So your preferences follow you between devices |
| Your Letterboxd username and your own TMDb key, if you add one | Synced | To look up ratings and your Letterboxd profile |
| A cache of title lookups and ratings | This device, refreshed after 30 days, cleared after 90 | So ratings load instantly and sites aren't asked twice |
| What Netflix says of titles you've browsed there (film or show, year, and an episode's series) | This device, the latest 5,000 titles | So Netflix cards are rated without asking Netflix again |
| A copy of your public Letterboxd diary and watchlist | This device | To mark films you've seen or watchlisted |
| Watch time per day and service, and estimated time saved by skipping | This device, last 120 days | For the Stats tab |
| Recently displayed titles and their streaming-page URLs | This device, last 7 days, up to 25 titles | For the Stats tab |
| Titles you corrected with "Not this title?" (the card's title and the TMDb title you picked) | This device | To keep showing the right rating |
| The name you put on "Share" images | This device | So the next image has it already |
| Your playback speed for each service | This device | To keep the speed you chose |
| The season and episode you last watched of each show | This device, the latest 200 shows | For "Up to S2 E3 · 14 episodes left" in the hover card |
| Shows you've told not to skip ("Stop skipping" on a skip notice) | Synced | So those shows keep their intros or credits |
| Small interface notes: your language and theme, which notices you've dismissed or opened, the last version's "what's new", whether TMDb turned a key away, and when a ratings site last asked streamBuddy to slow down | This device | So the settings pages and popup remember them |

Uninstalling streamBuddy deletes all of it. You can also erase it with "Reset" on the Backup page in settings.

Removing streamBuddy opens a short, optional form asking why, and "Request a service or feature" opens a form asking which streaming service or feature to add next. Both are Google Forms. streamBuddy adds nothing to either link, so the developer only sees what you type. Like any website, Google receives the usual details of a page visit, such as your IP address and browser, under [Google's privacy policy](https://policies.google.com/privacy).

## What streamBuddy sends, and to whom

streamBuddy contacts these services directly from your browser, only to show ratings and where a title is streaming:

- **The Movie Database (api.themoviedb.org):** the titles shown on the streaming page, with streamBuddy's built-in TMDb key or your own, to identify each film or show; when you hover a badge, that title's TMDb ID, to fetch its length, director or creators, leads, a show's episode counts and a still (the still from image.tmdb.org, sent without the streaming page's address), and to list where else it's streaming (TMDb returns every country's list; streamBuddy picks your region's from your browser language without sending it); anything you search for under "Not this title?"; and when you choose "Share" on the credits card, that film's TMDb ID, to fetch its director, poster and a still (from image.tmdb.org) for the image.
- **Letterboxd (letterboxd.com):** requests for film pages, and for your public profile, diary, watchlist and friends' ratings if you've entered a username.
- **IMDb (caching.graphql.imdb.com):** IMDb IDs, to fetch IMDb ratings, Metascores (IMDb carries Metacritic's score) and episode ratings.
- **Rotten Tomatoes (www.rottentomatoes.com):** the title's name, to find its Tomatometer for the hover card. You can switch Rotten Tomatoes off in the toolbar popup.
- **Crunchyroll (static.crunchyroll.com):** on a Crunchyroll player page, the ID of the episode or film playing, to fetch its intro and credits times, the same file Crunchyroll's own player loads.

These requests go straight from your browser to those services, under their own privacy policies. streamBuddy doesn't send your browsing, watch history or any identifier to the developer or anyone else.

## What streamBuddy doesn't do

- It doesn't sell data or share it for advertising. The service requests and browser sync described above support its features.
- It doesn't use data for advertising, credit or anything unrelated to its ratings, playback, watchlist and local statistics features.
- It runs only on Netflix, Prime Video (including Amazon's sites, where Prime Video is hosted), HBO Max, Disney+, Crunchyroll and Tubi. On those pages it reads title names and the player's controls, to show ratings and to skip intros or ads. On Netflix it asks Netflix's own site, the way Netflix's pages do, whether each card is a film or a show, its year and, for an episode, its series, so the right title is looked up. On HBO Max, Prime Video and Disney+ it also reads the service's own playback responses for the time the end credits start, so the review pill appears on cue. On Crunchyroll it reads the same intro and credits times Crunchyroll's own player loads, from Crunchyroll's public skip-times file. On Tubi it reads the credits and ad-break times from the data Tubi writes into its own page, loading that page again from tubitv.com once Tubi has moved on to the next title. Those times are kept only while the page is open and are never sent anywhere.
- It also loads, as a beta, on a few other streaming sites (Apple TV+, Paramount+, Hulu, Peacock, Stan, Binge, Mubi, the Criterion Channel and Plex). The beta is off until you turn it on for a site, from the small card it shows there or from the toolbar popup; until then it only shows that card, and "No thanks" stops it asking on that site. Once on, it reads only title names under posters, to show ratings, and the size and speed of the video playing, for speed control.
- It doesn't collect your name, email, payment details or passwords.

streamBuddy's use and transfer of information adheres to the Chrome Web Store User Data Policy, including its Limited Use requirements. The developer does not receive or read extension user data. Data is transferred only to the services described above to provide the features you use, and through your browser account's sync when enabled.

## Contact

Questions: open an issue at https://github.com/jgreen417/streambuddy/issues.
