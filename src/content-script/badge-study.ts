type Study = "credits" | "orbit" | "pennant" | "edge"
const study: Study = "orbit"
const layouts = new WeakMap<HTMLElement, (w: number, h: number) => void>()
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
	const max = source === "letterboxd" ? 5 : 10
	const provider = max === 5 ? "LB" : source === "imdb" ? "IMDb" : "TMDb"
	const tone = Number(score) / max >= 0.8 ? "#89ffcf" : Number(score) / max >= 0.6 ? "#ffdc87" : "#ff987a"
	let last = ""
	let events = new AbortController()
	function draw(w: number, h: number) {
		const small = w < 125 || h < 70,
			micro = w < 56 || h < 32
		const key = [small, micro].join()
		if (last === key) return
		last = key
		events.abort()
		events = new AbortController()
		el.replaceChildren()
		Object.assign(el.style, {
			padding: "0",
			background: "none",
			boxShadow: "none",
			backdropFilter: "none",
			flexWrap: "nowrap",
			whiteSpace: "nowrap",
			color: "white",
			fontFamily: "Arial,sans-serif",
			letterSpacing: "normal",
		})
		const part = (label: string, css: string, root = el) => {
			const node = document.createElement("span")
			node.textContent = label
			node.style.cssText = "display:flex;align-items:center;justify-content:center;line-height:1;" + css
			root.append(node)
			return node
		}
		if (micro) {
			part("", "background:" + tone + ";width:10px;height:10px;border:2px solid #15141a;border-radius:50%")
			return
		}
		if (mode === "edge") {
			const bar = part(
				"",
				"flex-direction:column;align-items:flex-end;padding:3px;min-height:24px;justify-content:flex-start",
			)
			const track = part(
				"",
				"height:4px;width:" +
					(small ? 30 : 52) +
					"px;background:#141419cc;justify-content:flex-start;box-shadow:0 0 0 1px #1119;border-radius:4px",
				bar,
			)
			part(
				"",
				"height:100%;border-radius:4px;background:" + tone + ";width:" + (Number(score) / max) * 100 + "%",
				track,
			)
			const detail = part(
				score + "/" + max + "  " + provider,
				"font-size:13px;padding:4px 6px;margin-top:3px;background:#101015ef;border-radius:3px",
				bar,
			)
			detail.hidden = true
			detail.style.display = "none"
			const reveal = () => {
				detail.style.display = el.matches(":hover,:focus-within") ? "flex" : "none"
			}
			for (const event of ["pointerenter", "pointerleave", "focus", "blur"])
				el.addEventListener(event, reveal, { signal: events.signal })
			reveal()
		} else if (mode === "credits") {
			const wrap = part("", "position:relative;isolation:isolate;padding:3px 6px 5px;text-shadow:0 1px 3px #000")
			part(
				"",
				"position:absolute;inset:-3px -3px -20px -36px;z-index:-1;background:radial-gradient(ellipse at right top,#08080bf5 5%,#08080bbd 39%,transparent 72%);pointer-events:none",
				wrap,
			)
			if (!small)
				part("★", "font-size:14px;color:#ffe4aa;text-shadow:0 1px 3px #000,0 0 4px #000;margin-right:4px", wrap)
			part(score, "font:italic bold " + (small ? 17 : 24) + "px/1 Georgia", wrap)
			part("/" + max, "font:12px Georgia;margin:5px 0 0 3px", wrap)
		} else if (mode === "orbit") {
			const size = small ? 31 : 38
			const ring = part(
				"",
				`width:${size}px;height:${size}px;border-radius:50%;background:conic-gradient(${tone} ${(Number(score) / max) * 100}%,#ffffff38 0),#101015;box-shadow:0 0 0 2px #101015;margin:3px`,
			)
			const disk = part(
				"",
				`width:${size - 5}px;height:${size - 5}px;background:#101015;border-radius:50%;flex-direction:column`,
				ring,
			)
			part(score, "font-size:" + (small ? 14 : 17) + "px;font-weight:800;letter-spacing:-.5px", disk)
			if (!small) part("/" + max, "font-size:10px;color:" + tone, disk)
		} else {
			const social = friends && !small
			const flag = part(
				"",
				`background:${list ? "#ffbc82" : watched !== undefined ? "#a7eddc" : "#fff0c8"};color:#181419;flex-direction:column;padding:4px 5px 11px;margin-right:5px;clip-path:polygon(0 0,100% 0,100% 100%,50% calc(100% - 7px),0 100%)`,
			)
			if (!small)
				part(list ? "SAVED" : watched !== undefined ? "SEEN" : provider, "font-size:10px;letter-spacing:.4px", flag)
			part(score, "font-size:" + (small ? 14 : 18) + "px;letter-spacing:-.6px;margin:2px 0", flag)
			if (social) part("♥ " + friends.toFixed(1), "font-size:11px;border-top:1px solid #0004;padding-top:3px", flag)
		}
	}
	layouts.set(el, draw)
	draw(180, 100)
}
