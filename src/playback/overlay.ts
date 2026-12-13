import { cssDeclarations } from "@/design/tokens"
import { installPageFont } from "@/utils/page-feature-styles"

// streamBuddy's in-player UI: a notice pill (bottom left, above the player's own timeline) and one time pill at the top
// centre, shown with the player's own controls, whose menu holds the speed presets and the sleep timer. They live in one
// shadow root so the site's CSS can't reach them, and the host moves into whichever element is fullscreen.

const STYLE = `
:host { all: initial; ${cssDeclarations()} }
.layer { position: absolute; inset: 0; pointer-events: none; z-index: 2147483000;
	font: 500 14px/1.35 var(--sb-font-page);
	color: var(--sb-text); -webkit-font-smoothing: antialiased; }
.pill { pointer-events: auto; display: flex; align-items: center; gap: 10px;
	background: var(--sb-glass-dark); border: 1px solid var(--sb-line-raised);
	box-shadow: var(--sb-shadow-float); border-radius: var(--sb-radius-pill);
	backdrop-filter: blur(14px); -webkit-backdrop-filter: blur(14px); }
.notice { position: absolute; left: 32px; bottom: 152px; max-width: min(560px, calc(100% - 64px));
	padding: 6px 8px 6px 18px; gap: 4px; opacity: 0; transform: translateY(8px);
	transition: opacity 0.18s ease, transform 0.18s ease; }
.notice.show { opacity: 1; transform: none; }
.notice.bare { padding: 6px 16px; }
.notice:not(.bare) .text { margin-right: 4px; }
.notice .text { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
button { all: unset; cursor: pointer; padding: 6px 12px; border-radius: var(--sb-radius-pill); font-weight: 600; font-size: 13px;
	color: var(--sb-text); background: var(--sb-surface-raised); white-space: nowrap; }
button:hover { background: var(--sb-line-hover); }
button:focus-visible { outline: 2px solid var(--sb-focus); outline-offset: 2px; }
button.quiet { padding: 3px 9px; font-size: 12px; background: transparent; color: var(--sb-text);
	box-shadow: inset 0 0 0 1px var(--sb-line-hover); }
button.quiet:hover { color: var(--sb-text); background: var(--sb-hairline); }
/* a notice's actions are words: the main one in white, the quiet one muted */
.notice button, .notice button.quiet { padding: 6px 8px; font-size: 13px; background: transparent; box-shadow: none; }
.notice button.quiet { color: var(--sb-text-muted); font-weight: 500; }
.notice button:hover { color: var(--sb-text); background: var(--sb-hairline); }
/* top centre (or just past the site's own title), level with the player's own top-bar buttons */
.bar { position: absolute; left: var(--top-bar-x, 50%); top: var(--top-bar-y, 40px);
	transform: translate(var(--top-bar-shift, -50%), -50%);
	display: flex; align-items: stretch; gap: 8px; }
/* shown with the player's own controls */
.time { position: relative; padding: 4px; opacity: 0; pointer-events: none; transition: opacity 0.2s ease; }
.time.show, .time.open, .time:hover, .time:focus-within { opacity: 1; pointer-events: auto; }
.time .rate { color: var(--sb-text-soft); }
.time .value { display: flex; align-items: center; gap: 8px; background: transparent; font-weight: 500;
	font-variant-numeric: tabular-nums; }
.time .value b { font-weight: 700; }
.time .icon { display: flex; }
.time .icon svg { width: 16px; height: 16px; }
.time .chevron { display: flex; margin-left: -2px; transition: transform 0.2s ease; }
.time .chevron svg { width: 14px; height: 14px; }
.time.open .chevron { transform: rotate(180deg); }
.time-menu { position: absolute; top: calc(100% + 8px); left: 50%; transform: translateX(-50%); min-width: 272px;
	padding: 8px; display: flex; flex-direction: column; gap: 2px; background: var(--sb-glass-dark);
	border: 1px solid var(--sb-line-raised); border-radius: var(--sb-radius-lg); box-shadow: var(--sb-shadow-float);
	backdrop-filter: blur(14px); -webkit-backdrop-filter: blur(14px); }
.time-menu .head { padding: 4px 12px 4px; color: var(--sb-text-muted); font-size: 12px; font-weight: 600; }
.time-menu .speeds { display: flex; gap: 2px; padding: 0 2px 2px; }
.time-menu .speeds button { flex: 1; padding: 6px 0; text-align: center; background: transparent; font-weight: 600;
	font-variant-numeric: tabular-nums; }
.time-menu .speeds button:hover { background: var(--sb-line-hover); }
.time-menu .speeds button[aria-pressed="true"] { background: var(--sb-selected); }
.time-menu .status { display: flex; align-items: center; justify-content: space-between; gap: 8px;
	padding: 2px 2px 6px 12px; font-size: 13px; }
.time-menu .opt { display: flex; justify-content: space-between; background: transparent;
	border-radius: var(--sb-radius-md); font-weight: 500; }
.time-menu .opt:hover { background: var(--sb-line-hover); }
.time-menu .check { color: var(--sb-accent); }
.time-menu .rule { height: 1px; margin: 4px 8px; background: var(--sb-line-raised); }
@media (prefers-reduced-motion: reduce) { .notice, .time, .time .chevron { transition: none; } }
`

export type NoticeAction = { label: string; quiet?: boolean; run: () => void }
export type TimeMenuState = {
	isEpisode: boolean
	// the speed presets, where streamBuddy handles the speed (players without a speed menu of their own)
	speed?: { rate: number; presets: number[] }
	sleepAt?: string
	sleepMinutes?: number
	stopAtEnd: boolean
}
export type TimeMenuActions = {
	setSpeed: (rate: number) => void
	setSleep: (minutes: number) => void
	setEnd: () => void
	cancel: () => void
}

export class PlayerOverlay {
	private host = document.createElement("div")
	private root = this.host.attachShadow({ mode: "open" })
	private layer = document.createElement("div")
	private notice = document.createElement("div")
	private bar = document.createElement("div")
	private noticeTimer: ReturnType<typeof setTimeout> | undefined
	private time: HTMLDivElement | null = null
	private timeValue: HTMLButtonElement | null = null
	private timeMenu: HTMLDivElement | null = null
	private timeOpener: (() => void) | null = null

	constructor(private findPlayerRoot: () => HTMLElement | null) {
		installPageFont()
		this.host.setAttribute("data-streambuddy", "player")
		const style = document.createElement("style")
		style.textContent = STYLE
		this.layer.className = "layer"
		this.notice.className = "notice pill"
		this.notice.setAttribute("role", "status")
		this.notice.setAttribute("aria-live", "polite")
		this.notice.addEventListener("mouseenter", () => clearTimeout(this.noticeTimer))
		this.notice.addEventListener("mouseleave", () => this.hideNoticeSoon(2500))
		this.bar.className = "bar"
		this.layer.append(this.notice, this.bar)
		this.root.append(style, this.layer)
		document.addEventListener("pointerdown", (event) => {
			if (this.timeMenu && !event.composedPath().includes(this.host)) this.closeTimeMenu()
		})
		this.host.addEventListener("keydown", (event) => {
			if (event.key !== "Escape" || !this.timeMenu) return
			event.preventDefault()
			this.closeTimeMenu()
		})
	}

	// keep the overlay inside the player (or the fullscreen element) as the site re-renders
	attach() {
		const parent = (document.fullscreenElement as HTMLElement | null) ?? this.findPlayerRoot()
		if (!parent) return false
		if (this.host.parentElement !== parent) {
			if (getComputedStyle(parent).position === "static") parent.style.position = "relative"
			Object.assign(this.host.style, { position: "absolute", inset: "0", pointerEvents: "none", zIndex: "2147483000" })
			parent.append(this.host)
		}
		return true
	}
	// the time pill sits level with the player's own top bar, centred, unless that would cover the bar's own title
	// (Disney+ writes the film's name across the top left): then it starts just past it
	alignTo(anchor: HTMLElement | null) {
		if (!anchor || !this.host.isConnected) return
		const box = anchor.getBoundingClientRect()
		if (!box.height) return
		const host = this.host.getBoundingClientRect()
		const middle = box.top + box.height / 2 - host.top
		this.layer.style.setProperty("--top-bar-y", `${Math.round(middle)}px`)
		const width = this.bar.offsetWidth
		const centred = host.width / 2 - width / 2
		// the text itself: a title's box can run well past its words
		const words = document.createRange()
		words.selectNodeContents(anchor)
		const right = words.getBoundingClientRect().right || box.right
		const pastAnchor = right - host.left + 16
		const left = centred < pastAnchor ? Math.min(pastAnchor, host.width - width - 16) : centred
		this.layer.style.setProperty("--top-bar-x", `${Math.round(left)}px`)
		this.layer.style.setProperty("--top-bar-shift", "0")
	}
	detach() {
		this.closeTimeMenu()
		this.host.remove()
	}

	showNotice(text: string, actions: NoticeAction[] = [], duration = 6000) {
		if (!this.attach()) return
		const label = document.createElement("span")
		label.className = "text"
		label.textContent = text
		const buttons = actions.map((action) => {
			const button = document.createElement("button")
			button.type = "button"
			button.textContent = action.label
			if (action.quiet) button.className = "quiet"
			button.addEventListener("click", (event) => {
				event.stopPropagation()
				event.preventDefault()
				action.run()
				this.hideNoticeSoon(0)
			})
			return button
		})
		this.notice.replaceChildren(label, ...buttons)
		this.notice.classList.toggle("bare", !buttons.length)
		this.notice.classList.add("show")
		this.hideNoticeSoon(duration)
	}
	private hideNoticeSoon(delay: number) {
		clearTimeout(this.noticeTimer)
		this.noticeTimer = setTimeout(() => this.notice.classList.remove("show"), delay)
	}

	// the time pill: when the title ends, then the speed where it isn't 1× and the sleep timer where one is set; click
	// for the speed presets and the sleep timer
	renderTime(parts: string[], label: string, onOpen: () => void) {
		if (!this.attach()) return
		if (!this.time) {
			this.time = document.createElement("div")
			this.time.className = "time pill"
			this.timeValue = document.createElement("button")
			this.timeValue.type = "button"
			this.timeValue.className = "value"
			this.timeValue.setAttribute("aria-haspopup", "dialog")
			this.timeValue.addEventListener("click", (event) => {
				event.stopPropagation()
				if (this.timeMenu) this.closeTimeMenu()
				else this.timeOpener?.()
			})
			this.time.append(this.timeValue)
			this.bar.append(this.time)
		}
		this.timeOpener = onOpen
		const [main, ...rest] = parts
		const icon = document.createElement("span")
		icon.className = "icon"
		icon.innerHTML = `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" aria-hidden="true"><circle cx="8" cy="8" r="6"/><path d="M8 4.5V8l2.2 1.3"/></svg>`
		const copy = document.createElement("span")
		const strong = document.createElement("b")
		strong.textContent = main
		copy.append(strong)
		if (rest.length) copy.append(el("span", "rate", ` · ${rest.join(" · ")}`))
		const chevron = document.createElement("span")
		chevron.className = "chevron"
		chevron.innerHTML = `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4.5 6.5 8 10l3.5-3.5"/></svg>`
		this.timeValue?.replaceChildren(icon, copy, chevron)
		if (this.timeValue) {
			this.timeValue.title = label
			this.timeValue.setAttribute("aria-label", `${parts.join(", ")}. ${label}`)
			this.timeValue.setAttribute("aria-expanded", String(!!this.timeMenu))
		}
	}
	// shown while the player's own controls are, and while its menu is open
	showTime(show: boolean) {
		this.time?.classList.toggle("show", show)
	}
	removeTime() {
		this.closeTimeMenu()
		this.time?.remove()
		this.time = null
		this.timeValue = null
		this.timeOpener = null
	}
	openTimeMenu(state: TimeMenuState, actions: TimeMenuActions) {
		if (!this.time) return
		this.closeTimeMenu()
		const menu = document.createElement("div")
		menu.className = "time-menu"
		menu.setAttribute("role", "dialog")
		menu.setAttribute("aria-label", state.speed ? "Speed and sleep timer" : "Sleep timer")
		if (state.speed) {
			menu.append(el("div", "head", "Speed"))
			const speeds = el("div", "speeds")
			speeds.setAttribute("role", "group")
			speeds.setAttribute("aria-label", "Playback speed")
			for (const preset of state.speed.presets) {
				const button = el("button", "", `${formatRate(preset)}×`)
				button.type = "button"
				button.setAttribute("aria-pressed", String(Math.abs(preset - state.speed.rate) < 0.01))
				button.addEventListener("click", (event) => {
					event.stopPropagation()
					this.closeTimeMenu()
					actions.setSpeed(preset)
				})
				speeds.append(button)
			}
			menu.append(speeds, el("div", "rule"))
		}
		menu.append(el("div", "head", "Sleep timer"))
		if (state.sleepAt || state.stopAtEnd) {
			const status = document.createElement("div")
			status.className = "status"
			const text = document.createElement("span")
			if (state.sleepAt) {
				text.append("Pausing at ")
				const at = document.createElement("b")
				at.textContent = state.sleepAt
				text.append(at)
			} else text.textContent = `Stopping after this ${state.isEpisode ? "episode" : "film"}`
			const cancel = document.createElement("button")
			cancel.type = "button"
			cancel.className = "quiet"
			cancel.textContent = "Cancel"
			cancel.addEventListener("click", (event) => {
				event.stopPropagation()
				this.closeTimeMenu()
				actions.cancel()
			})
			status.append(text, cancel)
			menu.append(status)
		}
		for (const minutes of [15, 30, 45, 60]) {
			const option = document.createElement("button")
			option.type = "button"
			option.className = "opt"
			option.append(`${minutes} minutes`)
			if (state.sleepMinutes === minutes) {
				const check = document.createElement("span")
				check.className = "check"
				check.textContent = "✓"
				option.append(check)
			}
			option.addEventListener("click", (event) => {
				event.stopPropagation()
				this.closeTimeMenu()
				actions.setSleep(minutes)
			})
			menu.append(option)
		}
		menu.append(el("div", "rule"))
		const end = document.createElement("button")
		end.type = "button"
		end.className = "opt"
		end.append(`End of the ${state.isEpisode ? "episode" : "film"}`)
		if (state.stopAtEnd) {
			const check = document.createElement("span")
			check.className = "check"
			check.textContent = "✓"
			end.append(check)
		}
		end.addEventListener("click", (event) => {
			event.stopPropagation()
			this.closeTimeMenu()
			actions.setEnd()
		})
		menu.append(end)
		this.time.append(menu)
		this.timeMenu = menu
		// centred under the pill, but kept inside the player where the pill sits near its edge
		const player = this.host.getBoundingClientRect()
		const box = menu.getBoundingClientRect()
		const nudge = Math.max(player.left + 8 - box.left, Math.min(0, player.right - 8 - box.right))
		if (nudge) menu.style.transform = `translateX(calc(-50% + ${Math.round(nudge)}px))`
		this.time.classList.add("open")
		this.timeValue?.setAttribute("aria-expanded", "true")
		;(menu.querySelector<HTMLButtonElement>('[aria-pressed="true"]') ?? menu.querySelector("button"))?.focus()
	}
	// the pill fades again once its menu closes, and keyboard focus goes back to the pill rather than the page
	closeTimeMenu() {
		if (!this.timeMenu) return
		const hadFocus = this.timeMenu.contains(this.root.activeElement)
		this.timeMenu.remove()
		this.timeMenu = null
		this.time?.classList.remove("open")
		this.timeValue?.setAttribute("aria-expanded", "false")
		if (hadFocus) this.timeValue?.focus()
	}
}

export const formatRate = (rate: number) => (Number.isInteger(rate) ? String(rate) : rate.toFixed(2).replace(/0$/, ""))

const CLOCK = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" })
export const formatClock = (at: number) => CLOCK.format(new Date(at))

export function formatSaved(seconds: number) {
	const s = Math.max(0, Math.round(seconds))
	return s >= 60 ? `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}` : `${s}s`
}

function el<K extends "div" | "span" | "button">(tag: K, className: string, text = "") {
	const element = document.createElement(tag)
	element.className = className
	if (text) element.textContent = text
	return element
}
