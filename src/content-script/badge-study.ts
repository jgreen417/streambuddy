type Study = "quiet" | "ticket" | "circle"
const study: Study = "quiet"
const layouts = new WeakMap<HTMLElement, (width: number, height: number) => void>()
export function fitStudy(el: HTMLElement, rect: DOMRect) {
	layouts.get(el)?.(rect.width, rect.height)
}
export function studyBadge(
	el: HTMLElement,
	score: string,
	source: string,
	friends?: number,
	watched?: number,
	list?: boolean,
	mode: Study = study,
) {
	const five = source === "letterboxd"
	const provider = five ? "LB" : source === "imdb" ? "IMDb" : "TMDb"
	const ink = "#141619",
		paper = "#fff4d9",
		mint = "#a6f2d6"
	let last = ""
	function draw(w: number, h: number) {
		const tiny = w < 115 || h < 64,
			full = w >= 190 && h >= 92,
			large = w >= 320 && h >= 160
		const minimal = w < 48 || h < 30
		const key = [tiny, full, large, minimal, w >= 88].join()
		if (last === key) return
		last = key
		el.replaceChildren()
		const ticket = mode === "ticket" && !tiny
		const social = mode === "circle" && five
		Object.assign(el.style, {
			display: "inline-flex",
			padding: tiny ? "3px 5px" : ticket ? "0" : "4px 7px",
			flexWrap: "nowrap",
			gap: "0",
			background: ticket ? paper : "rgba(9,12,16,.89)",
			color: ticket ? ink : "#fff",
			fontFamily: "Arial,sans-serif",
			fontSize: (tiny ? 14 : large ? 19 : 16) + "px",
			fontWeight: "700",
			letterSpacing: "-.02em",
			lineHeight: "1",
			boxShadow: "0 1px 3px #0003",
			backdropFilter: "none",
			whiteSpace: "nowrap",
			textShadow: "none",
		})
		if (minimal) {
			el.style.padding = "3px"
			const point = document.createElement("span")
			point.style.cssText = "width:5px;height:5px;border-radius:50%;background:#fff4d9"
			el.append(point)
			return
		}
		const add = (value: string, css = "") => {
			const span = document.createElement("span")
			span.textContent = value
			span.style.cssText = "display:inline-flex;align-items:center;color:inherit;font:inherit;" + css
			el.append(span)
			return span
		}
		const lead = social && !tiny && friends
		if (ticket) {
			add(
				provider,
				"font-size:11px;font-weight:800;letter-spacing:0;background:#212126;color:#fff4d9;padding:5px;align-self:stretch;border-right:2px solid #ed885b",
			)
			add(score, "font-size:1.1em;padding:4px 2px 4px 6px")
		} else if (lead) {
			const pair = add("", "color:" + mint + ";margin-right:4px")
			pair.innerHTML =
				'<svg width="18" height="15" viewBox="0 0 18 15" fill="currentColor"><circle cx="6" cy="4" r="3"/><path d="M0 14a6 5 0 0 1 12 0ZM10 1a3 3 0 1 1 0 6q2-3 0-6M11 8q6 0 6 6h-4q0-4-2-6"/></svg>'
			add(friends.toFixed(1), "color:" + mint)
		} else {
			add(score)
		}
		if (!tiny || w >= 88)
			add(
				five ? "/5" : "/10",
				"font-size:11px;font-weight:500;letter-spacing:0;margin:3px " +
					(ticket ? "6px" : "0") +
					" 0 2px;color:" +
					(ticket ? "#554b40" : "#cbd0d7"),
			)
		if (!five && !ticket && !tiny) add(provider, "margin-left:6px;color:#ddd;font-size:11px;letter-spacing:0")
		if (social && !tiny) {
			if (watched !== undefined || list) {
				const mark = add("", "margin-left:7px;border-left:1px solid #ffffff45;padding-left:6px;color:#ffd591")
				mark.innerHTML =
					watched !== undefined
						? '<svg width="14" height="14" viewBox="0 0 14 14"><path d="M1 7l4 4 8-8" stroke="currentColor" stroke-width="2" fill="none"/></svg>'
						: '<svg width="11" height="14" viewBox="0 0 11 14"><path d="M1 1h9v12l-4.5-3L1 13Z" fill="currentColor"/></svg>'
				if (full && watched) add(watched.toFixed(1), "color:#ffd591;font-size:14px;margin-left:3px")
			}
		}
	}
	layouts.set(el, draw)
	draw(150, 85)
}
