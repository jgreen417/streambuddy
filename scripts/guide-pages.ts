import { mkdirSync, writeFileSync } from "node:fs"

// npm run guides: writes the answer pages under docs/ (one per service, and the Trim comparison) and docs/sitemap.xml.
// The pages answer the question people search for ("letterboxd ratings on netflix") in plain words first, so search
// engines and AI assistants can quote them. Edit the copy here, not in the generated HTML.

const SITE = "https://jgreen417.github.io/streambuddy/"
const CHECKED = { iso: "2026-12-30", text: "30 December 2026" }
const CHROME = "https://chromewebstore.google.com/detail/streambuddy-letterboxd-im/lieihlkbpleoeoaiagnfcegegjgeeojc"
const FIREFOX = "https://addons.mozilla.org/firefox/addon/streambuddy-ratings/"
const PRIVACY = "https://github.com/jgreen417/streambuddy/blob/main/PRIVACY.md"
const REQUEST = "https://docs.google.com/forms/d/e/1FAIpQLSe5fRBO6CdiuwK0kvUoFjVHwp3sXslugNYjXGM8M6MuOZy9uQ/viewform"
const POSTER = "https://image.tmdb.org/t/p/w342/"

type Item = { title: string; detail: string }
type Question = { q: string; a: string }
type Badge = { poster: string; score: string; band: 3 | 4 | 5; src?: "IMDb"; friends?: string; you?: string }

type ServicePage = {
	slug: string
	name: string
	// how the service is named mid-sentence when it differs ("the Prime Video website")
	site: string
	description: string
	answer: string
	native: string
	features: Item[]
	limits: Item[]
	questions: Question[]
	demo: Badge[]
}

const esc = (text: string) =>
	text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;")
// copy is written with **bold** marks
const rich = (text: string) => esc(text).replace(/\*\*(.+?)\*\*/g, "<b>$1</b>")

const store = (url: string, campaign: string) => `${url}?utm_source=guide&utm_campaign=${campaign}`

const posters = {
	a: "k3waqVXSnvCZWfJYNtdamTgTtTA.jpg",
	b: "uOOtwVbSr4QDjAGIifLDwpb2Pdl.jpg",
	c: "evKz85EKouVbIr51zy5fOtpNRPg.jpg",
	d: "eKfVzzEazSIjJMrw9ADa2x8ksLz.jpg",
	e: "6izwz7rsy95ARzTR3poZ8H6c5pp.jpg",
	f: "iuFNMS8U5cb6xfzi51Dbkovj7vM.jpg",
	g: "z0XiwdrCQ9yVIr4O0pxzaAYRxdW.jpg",
	h: "8Gxv8gSFCU0XGDykEGv7zR1n2ua.jpg",
	i: "kCGlIMHnOm8JPXq3rXM6c5wMxcT.jpg",
	j: "pPHpeI2X1qEd1CS1SeyrdhZ4qnT.jpg",
	k: "u68AjlvlutfEIcpmbYpKcdi09ut.jpg",
	l: "1ho0d4LNZw3Y0voeKmSvPSgJOJ2.jpg",
}

const demos: Badge[][] = [
	[
		{ poster: posters.a, score: "4.1", band: 5, friends: "4.2", you: "4.5" },
		{ poster: posters.b, score: "8.7", band: 5, src: "IMDb" },
		{ poster: posters.c, score: "4.2", band: 5 },
		{ poster: posters.d, score: "8.5", band: 4, src: "IMDb" },
		{ poster: posters.f, score: "3.7", band: 4 },
	],
	[
		{ poster: posters.e, score: "4.3", band: 5, friends: "4.1", you: "watchlist" },
		{ poster: posters.g, score: "8.8", band: 5, src: "IMDb" },
		{ poster: posters.h, score: "4.1", band: 5, friends: "4.0", you: "seen" },
		{ poster: posters.j, score: "8.7", band: 5, src: "IMDb" },
		{ poster: posters.l, score: "4.0", band: 5 },
	],
	[
		{ poster: posters.i, score: "3.9", band: 4, friends: "3.6", you: "watchlist" },
		{ poster: posters.k, score: "4.2", band: 5 },
		{ poster: posters.d, score: "8.5", band: 4, src: "IMDb" },
		{ poster: posters.a, score: "4.1", band: 5, friends: "4.2", you: "4.5" },
		{ poster: posters.b, score: "8.7", band: 5, src: "IMDb" },
	],
]

const ratings = (name: string): Item => ({
	title: "A score on every card",
	detail: `The Letterboxd average on films and the IMDb rating on series, on ${name}'s home rows, your list and search results. Search results can be sorted by rating.`,
})
const episodes = (where: string): Item => ({
	title: "IMDb ratings for every episode",
	detail: `A small IMDb score on each episode ${where}, with the best-rated episode of the season starred.`,
})
const friends: Item = {
	title: "Your friends' Letterboxd scores",
	detail:
		"Add your Letterboxd username and each film shows your friends' average, who rated it, your own stars and whether it's on your watchlist. Hover the badge for the details.",
}
const review: Item = {
	title: "A nudge to log it",
	detail: "When the credits roll on a film, a small pill offers to rate it on Letterboxd, with your friends' scores.",
}
const cutoff: Item = {
	title: "Hide what's low-rated",
	detail: "An optional cut-off hides titles below the score you choose, and watched films can fade back.",
}

const desktop = (name: string): Item => ({
	title: "Desktop browsers only",
	detail: `It runs in desktop Chrome and Firefox. Browser extensions can't reach the ${name} app on a TV, phone or tablet.`,
})
const matching: Item = {
	title: "Ratings depend on a match",
	detail:
		"streamBuddy matches each card's title to TMDb, Letterboxd and IMDb. When there's no confident match it shows nothing rather than a wrong score, and you can fix a wrong match from the badge (“Not this title?”).",
}

const common = (name: string): Question[] => [
	{
		q: "Is streamBuddy free?",
		a: "Yes. It's free and open source (GPL-3.0), with no paid tier, no account and nothing to sign up for.",
	},
	{
		q: "Do I need a Letterboxd account?",
		a: "No. Letterboxd averages and IMDb ratings show straight after install. A Letterboxd username, entered in the settings, adds your friends' scores, your own stars and your watchlist.",
	},
	{
		q: `Does it work in the ${name} app on my TV or phone?`,
		a: `No. streamBuddy is a browser extension, so it works when you watch ${name} in Chrome or Firefox on a computer.`,
	},
	{
		q: "Does streamBuddy collect my data?",
		a: "No. There's no developer server and no analytics. Ratings requests go straight from your browser to TMDb, Letterboxd and IMDb, and your settings and watch-time stats stay in your browser.",
	},
]

const services: ServicePage[] = [
	{
		slug: "netflix-ratings",
		name: "Netflix",
		site: "Netflix",
		description:
			"Netflix doesn't show Letterboxd or IMDb ratings. streamBuddy, a free Chrome and Firefox extension, adds them to every title, with your friends' Letterboxd scores.",
		answer:
			"**Netflix doesn't show Letterboxd or IMDb ratings.** To see them, install streamBuddy, a free extension for desktop Chrome and Firefox. Every film gets its Letterboxd average and every series its IMDb rating, in a small badge on the artwork. Add your Letterboxd username and your friends' scores appear beside it.",
		native:
			"Netflix ranks titles with its own recommendations, Top 10 rows and the thumbs you give titles yourself. It shows no score from Letterboxd, IMDb or any critics' site, so streamBuddy fills that gap on the website.",
		features: [
			ratings("Netflix"),
			friends,
			episodes("in a series' episode list"),
			review,
			{
				title: "Skips, if you want them",
				detail:
					"Intros, recaps, credits, “Are you still watching?” and ads on plans with ads are handled for you. Each one can be switched off, and a theme song you love can be kept per show.",
			},
			{
				title: "Speed that sticks",
				detail:
					"Netflix has its own speed menu. streamBuddy remembers the speed you pick and adds Shift + < and > shortcuts.",
			},
			{
				title: "A tidier home page",
				detail: "Hide Netflix's mobile-games rows (on by default) and, if you like, the Top 10 row.",
			},
			cutoff,
		],
		limits: [desktop("Netflix"), matching],
		questions: [
			{
				q: "Does Netflix show IMDb or Letterboxd ratings?",
				a: "No. Netflix shows its own recommendations and Top 10 rows, but no score from Letterboxd, IMDb or critics' sites. A browser extension such as streamBuddy adds them on the Netflix website.",
			},
			{
				q: "Why Letterboxd for films and IMDb for series?",
				a: "Letterboxd is a film diary, so its averages are the better guide to films, while it has little on TV. IMDb rates every series and episode. You can switch either to IMDb, Letterboxd or TMDb scores in the settings.",
			},
			...common("Netflix"),
		],
		demo: demos[0],
	},
	{
		slug: "prime-video-ratings",
		name: "Prime Video",
		site: "the Prime Video website",
		description:
			"Prime Video shows IMDb ratings only on some title pages, and nothing from Letterboxd. streamBuddy, a free Chrome and Firefox extension, puts both on every card.",
		answer:
			"**Prime Video shows an IMDb rating on many title pages, but not on the rows you browse, and nothing from Letterboxd.** streamBuddy, a free extension for desktop Chrome and Firefox, puts a score on every card: the Letterboxd average on films and the IMDb rating on series, with your Letterboxd friends' scores beside them.",
		native:
			"Amazon owns IMDb, so Prime Video shows an IMDb score on many title pages. You still have to open each title to see it, and there's nothing from Letterboxd. streamBuddy shows the score on the card itself, before you click.",
		features: [
			ratings("Prime Video"),
			friends,
			episodes("in a season's episode list"),
			review,
			{
				title: "Skips, if you want them",
				detail:
					"Intros, recaps, the next-up countdown and ads are handled for you, each with a small notice and one-tap Undo. Each one can be switched off.",
			},
			{
				title: "Faster playback",
				detail:
					"Prime Video's player has no speed menu. streamBuddy adds one to a small pill in the player, remembers your speed and keeps it through ads and new episodes.",
			},
			{
				title: "Hide what costs extra",
				detail: "Optionally hide titles you'd have to rent, buy or add a channel subscription for.",
			},
			cutoff,
		],
		limits: [
			desktop("Prime Video"),
			{
				title: "Supported Amazon sites",
				detail:
					"primevideo.com, and Prime Video on amazon.com, .co.uk, .de, .ca, .fr, .it, .es, .in and .co.jp. Other Amazon country sites aren't covered yet.",
			},
			matching,
		],
		questions: [
			{
				q: "Does Prime Video show IMDb ratings?",
				a: "On many title pages, yes, because Amazon owns IMDb. It doesn't show them on the rows you browse, and it shows nothing from Letterboxd. streamBuddy adds both to every card.",
			},
			{
				q: "Can I see Letterboxd ratings on Amazon Prime?",
				a: "Yes, with streamBuddy. Films on Prime Video show their Letterboxd average on the card, and your Letterboxd friends' scores once you add your username.",
			},
			...common("Prime Video"),
		],
		demo: demos[1],
	},
	{
		slug: "hbo-max-ratings",
		name: "HBO Max",
		site: "HBO Max",
		description:
			"HBO Max doesn't show Letterboxd or IMDb ratings. streamBuddy, a free Chrome and Firefox extension, adds them to every title, with your friends' Letterboxd scores.",
		answer:
			"**HBO Max doesn't show Letterboxd or IMDb ratings.** streamBuddy, a free extension for desktop Chrome and Firefox, adds them: the Letterboxd average on every film and the IMDb rating on every series, in a small badge on the artwork, plus an IMDb score on each episode.",
		native:
			"HBO Max sorts its catalogue into curated rows and shows no outside scores. That matters most for its mix of HBO series and older films, where a score tells you what's worth your evening.",
		features: [
			ratings("HBO Max"),
			friends,
			episodes("on a series page, sitting above the progress bar of episodes you've started"),
			review,
			{
				title: "Skips, if you want them",
				detail:
					"Intros, recaps, the up-next countdown, “Still watching?” and ads on the Basic with Ads plan are handled for you, each with a notice and one-tap Undo.",
			},
			{
				title: "Faster playback",
				detail:
					"HBO Max has no speed menu. streamBuddy adds one to a small pill in the player and remembers your speed between episodes.",
			},
			cutoff,
		],
		limits: [
			desktop("HBO Max"),
			{ title: "The website at hbomax.com", detail: "It works on play.hbomax.com and the older max.com address." },
			matching,
		],
		questions: [
			{
				q: "Does HBO Max show IMDb ratings?",
				a: "No. HBO Max shows no IMDb, Letterboxd or critics' scores. streamBuddy adds Letterboxd averages for films and IMDb ratings for series and episodes on the website.",
			},
			{
				q: "Does it still work now Max is called HBO Max again?",
				a: "Yes. streamBuddy runs on play.hbomax.com as well as the older max.com address.",
			},
			...common("HBO Max"),
		],
		demo: demos[2],
	},
	{
		slug: "disney-plus-ratings",
		name: "Disney+",
		site: "Disney+",
		description:
			"Disney+ doesn't show Letterboxd or IMDb ratings. streamBuddy, a free Chrome and Firefox extension, adds them to every title, with your friends' Letterboxd scores.",
		answer:
			"**Disney+ doesn't show Letterboxd or IMDb ratings.** streamBuddy, a free extension for desktop Chrome and Firefox, adds them to every card on the Disney+ website: the Letterboxd average on films, the IMDb rating on series, and your Letterboxd friends' scores once you add your username.",
		native:
			"Disney+ shows age ratings and its own collections, but no review scores. With Marvel, Star Wars, Pixar and a deep film back catalogue, a score helps tell the classics from the filler.",
		features: [
			ratings("Disney+"),
			friends,
			episodes("in a series' episode list"),
			review,
			{
				title: "Skips, if you want them",
				detail: "Intros, recaps and the end-card countdown are handled for you, and each can be switched off.",
			},
			{
				title: "Faster playback",
				detail:
					"Disney+ has no speed menu. streamBuddy adds one to a small pill in the player and remembers your speed.",
			},
			cutoff,
		],
		limits: [
			desktop("Disney+"),
			{ title: "No ad skipping", detail: "streamBuddy doesn't skip ads on Disney+." },
			matching,
		],
		questions: [
			{
				q: "Does Disney+ show IMDb ratings?",
				a: "No. Disney+ shows age ratings but no IMDb, Letterboxd or critics' scores. streamBuddy adds them on the Disney+ website.",
			},
			...common("Disney+"),
		],
		demo: demos[0],
	},
	{
		slug: "crunchyroll-ratings",
		name: "Crunchyroll",
		site: "Crunchyroll",
		description:
			"See IMDb ratings for anime series and episodes, and Letterboxd averages for anime films, on Crunchyroll with streamBuddy, a free Chrome and Firefox extension.",
		answer:
			"**Crunchyroll shows its own star ratings from Crunchyroll members, but nothing from IMDb or Letterboxd.** streamBuddy, a free extension for desktop Chrome and Firefox, adds the IMDb rating to every series and every episode, and the Letterboxd average to anime films.",
		native:
			"Crunchyroll's stars come from its own members, who mostly rate the shows they already love. IMDb's ratings give a wider view, and per-episode scores show which arcs are worth it.",
		features: [
			{
				title: "A score on every card",
				detail:
					"The IMDb rating on series and the Letterboxd average on films, on browse rows, the New Episodes row and search results.",
			},
			episodes("under the season picker"),
			friends,
			review,
			{
				title: "Skips, if you want them",
				detail:
					"Intros, recaps and credits on episodes, at the points Crunchyroll itself marks. Each can be switched off.",
			},
			{
				title: "Faster playback",
				detail: "A speed menu in a small pill in the player, with your speed remembered between episodes.",
			},
		],
		limits: [
			desktop("Crunchyroll"),
			{
				title: "Anime titles can be tricky to match",
				detail:
					"Series often have English and Japanese names, so now and then a title has no score. Fix a wrong match from the badge (“Not this title?”).",
			},
		],
		questions: [
			{
				q: "Can I see IMDb ratings on Crunchyroll?",
				a: "Yes, with streamBuddy. Each series card shows its IMDb rating and each episode its own IMDb score.",
			},
			{
				q: "Does it skip Crunchyroll ads?",
				a: "No. streamBuddy skips intros, recaps and credits on Crunchyroll, but not ads.",
			},
			...common("Crunchyroll"),
		],
		demo: demos[1],
	},
	{
		slug: "tubi-ratings",
		name: "Tubi",
		site: "Tubi",
		description:
			"Tubi doesn't show Letterboxd or IMDb ratings. streamBuddy, a free Chrome and Firefox extension, adds them to every title so you can find the good films in Tubi's huge free library.",
		answer:
			"**Tubi doesn't show Letterboxd or IMDb ratings.** streamBuddy, a free extension for desktop Chrome and Firefox, adds them to every card on tubitv.com: the Letterboxd average on films and the IMDb rating on series, so the good films in Tubi's huge free library stand out.",
		native:
			"Tubi has a very large, very mixed free catalogue, and its pages show no scores. That's where a score on every poster, and an optional cut-off that hides low-rated titles, help most.",
		features: [
			ratings("Tubi"),
			friends,
			episodes("in a season's episode list"),
			review,
			cutoff,
			{
				title: "Faster playback",
				detail: "A speed menu in a small pill in the player, with your speed remembered.",
			},
			{ title: "Optional ad skipping", detail: "Ad breaks can be skipped, and the setting can be switched off." },
		],
		limits: [
			desktop("Tubi"),
			{ title: "No intro skipping", detail: "Tubi's player has no skip buttons for intros or recaps." },
			matching,
		],
		questions: [
			{
				q: "Does Tubi show IMDb ratings?",
				a: "No. Tubi's website shows no IMDb, Letterboxd or critics' scores. streamBuddy adds them to every card.",
			},
			...common("Tubi"),
		],
		demo: demos[2],
	},
]

type Guide = { slug: string; title: string; label: string }
const guides: Guide[] = [
	...services.map((s) => ({ slug: s.slug, title: `Ratings on ${s.name}`, label: s.name })),
	{ slug: "trim-vs-streambuddy", title: "Trim vs streamBuddy", label: "How it compares with Trim" },
]

function badge(b: Badge) {
	const col =
		b.friends !== undefined
			? `<span class="col"><span>friends <b>${b.friends}</b></span><span>you <b${/\d/.test(b.you ?? "") ? "" : ' class="wl"'}>${b.you}</b></span></span>`
			: ""
	const src = b.src ? `<span class="src">${b.src}</span>` : ""
	return `<div class="card"><img src="${POSTER}${b.poster}" alt="" loading="lazy" /><span class="badge"><span class="score s${b.band}">${b.score}</span>${src}${col}</span></div>`
}

const items = (list: Item[], className = "feats") =>
	`<ul class="${className}">${list.map((i) => `<li><div><b>${esc(i.title)}</b><span>${esc(i.detail)}</span></div></li>`).join("")}</ul>`

const faq = (questions: Question[]) =>
	questions.map((q) => `<details><summary>${esc(q.q)}</summary><p>${esc(q.a)}</p></details>`).join("")

function ld(page: { slug: string; title: string; description: string; questions: Question[] }) {
	const url = `${SITE}${page.slug}/`
	return JSON.stringify(
		{
			"@context": "https://schema.org",
			"@graph": [
				{
					"@type": "WebPage",
					"@id": url,
					url,
					name: page.title,
					description: page.description,
					dateModified: CHECKED.iso,
					isPartOf: { "@type": "WebSite", name: "streamBuddy", url: SITE },
					about: { "@type": "SoftwareApplication", name: "streamBuddy", url: SITE },
				},
				{
					"@type": "BreadcrumbList",
					itemListElement: [
						{ "@type": "ListItem", position: 1, name: "streamBuddy", item: SITE },
						{ "@type": "ListItem", position: 2, name: page.title, item: url },
					],
				},
				{
					"@type": "FAQPage",
					mainEntity: page.questions.map((q) => ({
						"@type": "Question",
						name: q.q,
						acceptedAnswer: { "@type": "Answer", text: q.a },
					})),
				},
			],
		},
		null,
		"\t",
	)
}

function shell(page: {
	slug: string
	title: string
	h1: string
	description: string
	questions: Question[]
	body: string
}) {
	const url = `${SITE}${page.slug}/`
	const others = guides
		.filter((g) => g.slug !== page.slug)
		.map((g) => `<li><a href="../${g.slug}/">${esc(g.label)}<small>${esc(g.title)}</small></a></li>`)
		.join("")
	return `<!doctype html>
<!-- Written by scripts/guide-pages.ts (npm run guides): edit the copy there. -->
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${esc(page.title)} - streamBuddy</title>
<meta name="description" content="${esc(page.description)}" />
<link rel="canonical" href="${url}" />
<meta property="og:type" content="article" />
<meta property="og:site_name" content="streamBuddy" />
<meta property="og:title" content="${esc(page.h1)}" />
<meta property="og:description" content="${esc(page.description)}" />
<meta property="og:url" content="${url}" />
<meta property="og:image" content="${SITE}media/og/${page.slug}.jpg" />
<meta property="og:image:width" content="1200" />
<meta property="og:image:height" content="630" />
<meta name="twitter:card" content="summary_large_image" />
<meta name="theme-color" content="#121110" />
<link rel="icon" href="../media/icon-128.png" />
<link rel="preload" href="../media/bricolage.woff2" as="font" type="font/woff2" crossorigin />
<link rel="stylesheet" href="../media/guide.css" />
</head>
<body>
<header class="top">
<a class="brand" href="../"><img class="mark" src="../media/logo.svg" alt="" width="30" height="30" />streamBuddy</a>
<a class="btn primary small" href="${store(CHROME, page.slug)}">Add to Chrome</a>
</header>
<main class="wrap">
${page.body}
<section>
<h2>Questions</h2>
${faq(page.questions)}
</section>
<section>
<h2>More guides</h2>
<ul class="others">${others}</ul>
</section>
<footer>
<p><a href="../">streamBuddy home</a><a href="https://github.com/jgreen417/streambuddy">Source and issues</a><a href="${REQUEST}">Request a service or feature</a><a href="${PRIVACY}">Privacy</a></p>
<p>streamBuddy is an independent project and is not affiliated with or endorsed by Letterboxd, IMDb, Netflix, Amazon, Warner Bros. Discovery, Disney, Crunchyroll, Tubi or Trim. Ratings belong to their respective sites. This product uses the TMDb API but is not endorsed or certified by TMDb. Posters come from TMDb, and the scores and friends shown are examples.</p>
</footer>
</main>
<script type="application/ld+json">
${ld(page)}
</script>
</body>
</html>
`
}

const ctas = (campaign: string) => `<div class="ctas">
<a class="btn primary" href="${store(CHROME, campaign)}">Add to Chrome</a>
<a class="btn ghost" href="${store(FIREFOX, campaign)}">Add to Firefox</a>
</div>
<p class="fine">Free and open source. No account, no server, no analytics.</p>`

function servicePage(s: ServicePage) {
	const h1 = `How to see Letterboxd and IMDb ratings on ${s.name}`
	const body = `<p class="crumbs"><a href="../">streamBuddy</a> / Guides / ${esc(s.name)}</p>
<h1>${esc(h1)}</h1>
<p class="answer">${rich(s.answer)}</p>
${ctas(s.slug)}
<p class="updated">Checked against streamBuddy 1.3.0 on ${CHECKED.text}.</p>
<figure class="demo">
<div class="row">${s.demo.map(badge).join("")}</div>
<figcaption>How the badges look: a score alone, an IMDb score on a series, and a film with your friends' average and your own mark.</figcaption>
</figure>
<section>
<h2>Set it up in a minute</h2>
<ol class="steps">
<li><div><b>Add streamBuddy to your browser</b><span>Use the Add to Chrome or Add to Firefox button above. It's free, on desktop Chrome and Firefox 140 or later.</span></div></li>
<li><div><b>Open ${esc(s.site)} in that browser</b><span>Reload any ${esc(s.name)} tab that was already open. Scores appear on the cards as the rows load.</span></div></li>
<li><div><b>Optionally, add your Letterboxd username</b><span>On the welcome page or in settings, for your friends' scores, your own stars and your watchlist. It stays in your browser.</span></div></li>
</ol>
</section>
<section>
<h2>What you get on ${esc(s.name)}</h2>
${items(s.features)}
</section>
<section>
<h2>What ${esc(s.name)} shows on its own</h2>
<p>${esc(s.native)}</p>
</section>
<section>
<h2>Good to know</h2>
${items(s.limits, "feats limits")}
</section>`
	return shell({
		slug: s.slug,
		title: h1,
		h1,
		description: s.description,
		questions: s.questions,
		body,
	})
}

// Every claim about Trim is from its own pages, checked on CHECKED: its Chrome Web Store listing, gettrim.cc, its
// Firefox Add-ons listing and its privacy policy (all linked under "Sources" on the page).
const TRIM_CWS = "https://chromewebstore.google.com/detail/trim-imdb-rating-on-netfl/lpgajkhkagnpdjklmpgjeplmgffnhhjj"
const TRIM_SITE = "https://gettrim.cc/"
const TRIM_AMO = "https://addons.mozilla.org/firefox/addon/trim-imdb-ratings-on-netflix/"
const TRIM_PRIVACY = "https://goodmovies.io/trim/privacy-policy"

const rows: [string, string, string][] = [
	[
		"Scores shown",
		"IMDb and Rotten Tomatoes (critics and audience); Metacritic too in the Firefox listing",
		"Letterboxd average on films, IMDb rating on series; TMDb or one source everywhere if you prefer",
	],
	[
		"Letterboxd",
		"Not mentioned in its listing or site",
		"Letterboxd averages, your friends' scores, your own stars and watchlist marks",
	],
	["Episode ratings", "Not mentioned", "IMDb score on every episode, best of the season starred"],
	[
		"Services",
		"Netflix, Prime Video, Disney+ and HBO Max; the Firefox listing also names Hulu, Apple TV and Peacock",
		"Netflix, Prime Video, HBO Max, Disney+, Crunchyroll and Tubi",
	],
	[
		"Hide low-rated titles",
		"Fade by IMDb, Rotten Tomatoes audience score and year; hide single titles with “Not interested”",
		"Hide below a score you choose; watched films can fade back",
	],
	[
		"Netflix extras",
		"Hidden genres in a dropdown, a “best” view and sorting in grid views",
		"Hide the mobile-games and Top 10 rows; sort search results by rating",
	],
	["Intro and credits skipping", "Not mentioned", "Intros, recaps, credits, “Still watching?” and ads, each optional"],
	[
		"Playback speed",
		"[ and ] shortcuts on Netflix, Prime Video, Disney+ and HBO Max",
		"Remembered per service, Shift + < and > shortcuts, and a speed menu where the player has none",
	],
	["Price", "Free to install; some features need Trim Premium", "Free, with no paid tier"],
	["Source code", "No public source that we could find", "Open source, GPL-3.0"],
	[
		"Your data",
		"Its store listing declares no data collection; its privacy policy says it may collect device and country information and process data on its servers",
		"No developer server and no analytics; requests go straight to TMDb, Letterboxd and IMDb",
	],
	["Browsers", "Desktop Chrome; also listed on Firefox Add-ons", "Desktop Chrome and Firefox"],
	["Users and rating", "50,000 Chrome users, 3.3 stars from 383 ratings", "18 Chrome users, 5.0 stars from 1 rating"],
]

const trimQuestions: Question[] = [
	{
		q: "What's the difference between Trim and streamBuddy?",
		a: "Trim shows IMDb and Rotten Tomatoes scores and has extra Netflix browsing tools such as hidden genres. streamBuddy shows Letterboxd averages for films and IMDb ratings for series, with your Letterboxd friends' scores, episode ratings and intro skipping, and it is open source with no paid tier.",
	},
	{
		q: "Is there a Trim alternative with Letterboxd ratings?",
		a: "streamBuddy is one. It puts the Letterboxd average on every film on Netflix, Prime Video, HBO Max, Disney+, Crunchyroll and Tubi, and your friends' scores once you add your Letterboxd username.",
	},
	{
		q: "Can I use both?",
		a: "You can, but both draw a badge in the corner of each card, so they may overlap. Try one at a time.",
	},
	...common("Netflix").slice(0, 2),
]

function trimPage() {
	const h1 = "Trim vs streamBuddy: which ratings extension should you use?"
	const table = rows
		.map(
			([what, trim, buddy]) => `<tr><th scope="row">${esc(what)}</th><td>${esc(trim)}</td><td>${esc(buddy)}</td></tr>`,
		)
		.join("")
	const body = `<p class="crumbs"><a href="../">streamBuddy</a> / Guides / Trim vs streamBuddy</p>
<h1>${esc(h1)}</h1>
<p class="answer"><b>Pick Trim if you want IMDb and Rotten Tomatoes scores and extra Netflix browsing tools.</b> <b>Pick streamBuddy if you use Letterboxd,</b> want episode ratings or intro skipping, or prefer a free, open-source extension with no server. This page is written by streamBuddy's developer, so every Trim fact below links to Trim's own pages.</p>
${ctas("trim-vs-streambuddy")}
<p class="updated">Checked against Trim 8.05 and streamBuddy 1.3.0 on ${CHECKED.text}.</p>
<section>
<h2>Side by side</h2>
<div class="table"><table><thead><tr><th scope="col"></th><th scope="col">Trim</th><th scope="col">streamBuddy</th></tr></thead><tbody>${table}</tbody></table></div>
</section>
<section>
<h2>Which to choose</h2>
<div class="pick">
<div><h3>Choose Trim if</h3><ul><li>You go by Rotten Tomatoes or IMDb scores on films</li><li>You want Netflix's hidden genres and a “best of genre” view</li><li>You watch on Hulu, Apple TV or Peacock, which its Firefox listing names</li><li>You'd rather use something with a long track record and many users</li></ul></div>
<div><h3>Choose streamBuddy if</h3><ul><li>You log films on Letterboxd and want your friends' scores on the poster</li><li>You want an IMDb score on every episode</li><li>You watch Crunchyroll or Tubi</li><li>You want intro, recap and credits skipping in the same extension</li><li>You want it free and open source, with no server and no analytics</li></ul></div>
</div>
</section>
<section>
<h2>Sources</h2>
<ul class="sources">
<li>Trim: <a href="${TRIM_CWS}">Chrome Web Store listing</a></li>
<li>Trim: <a href="${TRIM_SITE}">gettrim.cc</a></li>
<li>Trim: <a href="${TRIM_AMO}">Firefox Add-ons listing</a></li>
<li>Trim: <a href="${TRIM_PRIVACY}">privacy policy</a></li>
<li>streamBuddy: <a href="${CHROME}">Chrome Web Store listing</a></li>
<li>streamBuddy: <a href="https://github.com/jgreen417/streambuddy">source code</a></li>
<li>streamBuddy: <a href="${PRIVACY}">privacy policy</a></li>
</ul>
<p>Spot something out of date? <a href="https://github.com/jgreen417/streambuddy/issues">Open an issue</a> and it will be fixed.</p>
</section>`
	return shell({
		slug: "trim-vs-streambuddy",
		title: "Trim vs streamBuddy: IMDb and Letterboxd ratings extensions compared",
		h1,
		description:
			"An honest comparison of Trim and streamBuddy, two extensions that add ratings to Netflix and other streaming sites: scores, services, skipping, price and privacy.",
		questions: trimQuestions,
		body,
	})
}

const docs = new URL("../docs/", import.meta.url)
for (const s of services) {
	mkdirSync(new URL(`${s.slug}/`, docs), { recursive: true })
	writeFileSync(new URL(`${s.slug}/index.html`, docs), servicePage(s))
}
mkdirSync(new URL("trim-vs-streambuddy/", docs), { recursive: true })
writeFileSync(new URL("trim-vs-streambuddy/index.html", docs), trimPage())

const urls = ["", ...guides.map((g) => `${g.slug}/`)]
writeFileSync(
	new URL("sitemap.xml", docs),
	`<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urls.map((u) => `\t<url>\n\t\t<loc>${SITE}${u}</loc>\n\t\t<lastmod>${CHECKED.iso}</lastmod>\n\t</url>`).join("\n")}
</urlset>
`,
)
