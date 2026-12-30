// The card a beta site shows until the viewer answers it: what the beta does, and a way to turn it on or say no for
// good. It lives in a shadow root at the bottom right, so the site's CSS can't reach it and it covers little.
import { cssDeclarations } from "@/design/tokens"
import { installPageFont } from "@/utils/page-feature-styles"
import type { BetaSite } from "@/constants/streamingServices"
import logo from "@/assets/Logo/icon.svg?raw"

const STYLE = `
* { box-sizing: border-box; }
.card { position: fixed; right: 20px; bottom: 20px; z-index: 9999; width: 320px; padding: 14px 14px 12px;
	border: 1px solid var(--sb-line-glass-soft); border-radius: 18px; background: var(--sb-glass-panel);
	-webkit-backdrop-filter: var(--sb-blur-panel); backdrop-filter: var(--sb-blur-panel); box-shadow: var(--sb-shadow-glass-edge);
	color: var(--sb-text); font: 500 13px/1.4 var(--sb-font-page); animation: arrive 260ms var(--sb-ease-arrive); }
@keyframes arrive { from { opacity: 0; transform: translateY(8px); } }
@media (prefers-reduced-motion: reduce) { .card { animation: none; } }
.top { display: flex; align-items: center; gap: 8px; padding-right: 26px; }
.logo { display: flex; width: 22px; height: 22px; } .logo svg { width: 100%; height: 100%; }
.top strong { font-size: 14px; font-weight: 700; }
.tag { padding: 1px 6px; border: 1px solid var(--sb-accent-line); border-radius: 999px; color: var(--sb-accent);
	font-size: 10px; font-weight: 700; letter-spacing: .06em; text-transform: uppercase; }
p { margin: 8px 0 12px; color: var(--sb-glass-text-muted); }
.actions { display: flex; align-items: center; gap: 14px; }
button { padding: 0; border: 0; background: none; color: var(--sb-glass-text-muted); font: inherit; font-weight: 600; cursor: pointer; }
button:hover { color: var(--sb-text); }
button:focus-visible { outline: 2px solid var(--sb-focus); outline-offset: 2px; border-radius: 6px; }
.on { padding: 6px 12px; border-radius: 8px; background: var(--sb-accent); color: var(--sb-text-on-accent); }
.on:hover { color: var(--sb-text-on-accent); filter: brightness(1.08); }
.close { position: absolute; top: 10px; right: 10px; display: grid; place-items: center; width: 26px; height: 26px;
	border-radius: 50%; font-size: 16px; line-height: 1; }
.close:hover { background: var(--sb-surface-raised); }
`

// answer: true to turn the beta on, false for "No thanks" (the × only hides the card until the next visit)
export function showBetaPrompt(site: BetaSite, answer: (on: boolean) => void) {
	installPageFont()
	const host = document.createElement("div")
	host.id = "sb-beta-prompt"
	const root = host.attachShadow({ mode: "open" })
	const style = document.createElement("style")
	style.textContent = `:host { all: initial; ${cssDeclarations()} } ${STYLE}`
	const card = document.createElement("section")
	card.className = "card"
	card.setAttribute("role", "dialog")
	card.setAttribute("aria-label", `streamBuddy beta on ${site.name}`)

	const top = document.createElement("div")
	top.className = "top"
	// the bundled logo, drawn inline so a site's image rules can't block it
	const icon = document.createElement("span")
	icon.className = "logo"
	icon.innerHTML = logo
	const title = document.createElement("strong")
	title.textContent = `streamBuddy on ${site.name}`
	const tag = document.createElement("span")
	tag.className = "tag"
	tag.textContent = "Beta"
	top.append(icon, title, tag)

	const text = document.createElement("p")
	text.textContent = "Adds ratings and speed control here. Some posters may be missed."

	const actions = document.createElement("div")
	actions.className = "actions"
	const button = (label: string, className: string, onClick: () => void) => {
		const element = document.createElement("button")
		element.type = "button"
		element.className = className
		element.textContent = label
		element.addEventListener("click", () => {
			hide()
			onClick()
		})
		return element
	}
	actions.append(
		button("Try the beta", "on", () => answer(true)),
		button("No thanks", "no", () => answer(false)),
	)
	const close = button("×", "close", () => {})
	close.setAttribute("aria-label", "Not now")
	close.title = "Not now"

	card.append(top, text, actions, close)
	root.append(style, card)
	// a site that renders its page again after loading (Binge) throws the card out with it: put it back
	const keep = setInterval(() => {
		if (!host.isConnected) document.body.append(host)
	}, 1_000)
	function hide() {
		clearInterval(keep)
		host.remove()
	}
	document.body.append(host)
	return hide
}
