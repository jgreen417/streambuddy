// StreamBuddy Visual Lab — control panel controller.
//
// Classic script (no modules) served at /panel.js by the loopback panel server. Reads the documented JSON API
// (/api/states, /api/status, /api/events and the POST mutation routes), renders the state library and controls,
// and keeps the panel live through SSE with a 2s status poll as the fallback.

;(function () {
	"use strict"

	var POLL_INTERVAL_MS = 2000
	var RECONNECT_DELAY_MS = 8000
	var TOAST_DURATION_MS = 5000
	var TOAST_ERROR_DURATION_MS = 8000

	var VIEWPORT_PRESETS = {
		desktop: { width: 1440, height: 900 },
		laptop: { width: 1280, height: 800 },
		tablet: { width: 1024, height: 768 },
		phone: { width: 390, height: 844 },
	}

	var elements = {}

	var state = {
		states: [],
		selectedId: null,
		libraryCapturesDir: "",
		libraryProblems: [],
		status: null,
		eventSource: null,
		pollTimer: null,
		reconnectTimer: null,
		toastTimer: null,
	}

	// ---------------------------------------------------------------------------------------------
	// DOM helpers — every lookup is nullable so a partial page never throws.
	// ---------------------------------------------------------------------------------------------

	function byId(id) {
		return document.getElementById(id)
	}

	function qs(selector, root) {
		return (root || document).querySelector(selector)
	}

	function qsa(selector, root) {
		return Array.prototype.slice.call((root || document).querySelectorAll(selector))
	}

	function setText(element, text) {
		if (element) element.textContent = text
	}

	function show(element, visible) {
		if (element) element.hidden = !visible
	}

	function setDisabled(element, disabled) {
		if (!element) return
		if (element.dataset && element.dataset.busy === "true") {
			element.disabled = true
			return
		}
		element.disabled = Boolean(disabled)
	}

	function clearChildren(element) {
		if (!element) return
		while (element.firstChild) element.removeChild(element.firstChild)
	}

	function field(root, name) {
		return qs('[data-field="' + name + '"]', root)
	}

	function cacheElements() {
		elements.sessionPill = byId("session-pill")
		elements.buildPill = byId("build-pill")
		elements.capturesDir = byId("captures-dir")
		elements.toast = byId("toast")

		elements.stateGroups = byId("state-groups")
		elements.statesSummary = byId("states-summary")
		elements.statesEmpty = byId("states-empty")
		elements.capturesNote = byId("captures-note")
		elements.capturesNoteText = byId("captures-note-text")
		elements.problems = byId("problems")
		elements.problemsList = byId("problems-list")

		elements.stateDetails = byId("state-details")
		elements.selectedEmpty = byId("selected-empty")
		elements.selectedName = byId("selected-name")
		elements.selectedKind = byId("selected-kind")
		elements.selectedService = byId("selected-service")
		elements.selectedId = byId("selected-id")
		elements.selectedUrl = byId("selected-url")
		elements.selectedViewport = byId("selected-viewport")
		elements.selectedBadges = byId("selected-badges")
		elements.selectedInteractive = byId("selected-interactive")
		elements.selectedCaptureWrap = byId("selected-capture-wrap")
		elements.selectedCaptureDir = byId("selected-capture-dir")
		elements.selectedLimitsWrap = byId("selected-limits-wrap")
		elements.selectedLimitations = byId("selected-limitations")
		elements.controlsHint = byId("controls-hint")

		elements.viewport = byId("field-viewport")
		elements.profile = byId("field-profile")
		elements.badgeStyle = byId("field-badge-style")
		elements.friendsStyle = byId("field-friends-style")
		elements.ratingSources = byId("field-rating-sources")
		elements.signedIn = byId("field-signed-in")
		elements.interactive = byId("field-interactive")

		elements.refreshButton = qs('[data-action="refresh-states"]')
		elements.openButton = qs('[data-action="open-state"]')
		elements.applyButton = qs('[data-action="apply-config"]')
		elements.reloadButton = qs('[data-action="reload-page"]')
		elements.rebuildButton = qs('[data-action="rebuild-extension"]')
		elements.shotButton = qs('[data-action="take-shot"]')
		elements.inspectButton = qs('[data-action="check-inspector"]')

		elements.sessionPhase = byId("session-phase")
		elements.sessionState = byId("session-state")
		elements.sessionUrl = byId("session-url")
		elements.sessionBadges = byId("session-badges")
		elements.statusUpdated = byId("status-updated")
		elements.inspectorReport = byId("inspector-report")
		elements.inspectorTitle = byId("inspector-title")
		elements.inspectorMessage = byId("inspector-message")
		elements.inspectorBadges = byId("inspector-badges")
		elements.inspectorEmpty = byId("inspector-empty")
		elements.buildMessage = byId("build-message")
		elements.buildFinished = byId("build-finished")
		elements.buildExtension = byId("build-extension")
		elements.sessionError = byId("session-error")
		elements.sessionErrorText = byId("session-error-text")
		elements.shots = byId("shots")
		elements.shotsEmpty = byId("shots-empty")
	}

	// ---------------------------------------------------------------------------------------------
	// Formatting
	// ---------------------------------------------------------------------------------------------

	function formatViewport(viewport) {
		if (!viewport || typeof viewport.width !== "number" || typeof viewport.height !== "number") return "unknown"
		return viewport.width + " × " + viewport.height
	}

	function formatClock(iso) {
		if (!iso) return ""
		var date = new Date(iso)
		if (isNaN(date.getTime())) return String(iso)
		return date.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit", second: "2-digit" })
	}

	function formatBadges(count) {
		if (typeof count !== "number") return "badges unknown"
		if (count === 1) return "1 badge"
		return count + " badges"
	}

	function pluralize(count, singular) {
		return count + " " + singular + (count === 1 ? "" : "s")
	}

	function kindLabel(kind) {
		return kind === "capture" ? "capture" : "fixture"
	}

	// ---------------------------------------------------------------------------------------------
	// HTTP
	// ---------------------------------------------------------------------------------------------

	function requestJson(path, options) {
		return fetch(path, options).then(function (response) {
			return response.text().then(function (text) {
				var payload = null
				if (text) {
					try {
						payload = JSON.parse(text)
					} catch {
						payload = null
					}
				}
				if (!response.ok) {
					var message =
						payload && typeof payload.error === "string" && payload.error
							? payload.error
							: "Request failed with status " + response.status
					throw new Error(message)
				}
				return payload
			})
		})
	}

	function postJson(path, body) {
		return requestJson(path, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify(body || {}),
		})
	}

	function reportError(error) {
		var message = error && error.message ? error.message : String(error)
		if (error && error.name === "TypeError" && /fetch/i.test(message)) {
			message = "Could not reach the visual lab server. Is `npm run lab` still running?"
		}
		showToast(message, "error")
	}

	// ---------------------------------------------------------------------------------------------
	// Toast
	// ---------------------------------------------------------------------------------------------

	function showToast(message, tone) {
		var element = elements.toast
		if (!element) return
		element.textContent = message
		element.dataset.tone = tone || "info"
		element.hidden = false
		if (state.toastTimer) window.clearTimeout(state.toastTimer)
		var duration = tone === "error" ? TOAST_ERROR_DURATION_MS : TOAST_DURATION_MS
		state.toastTimer = window.setTimeout(function () {
			state.toastTimer = null
			element.hidden = true
		}, duration)
	}

	// ---------------------------------------------------------------------------------------------
	// State loading and selection
	// ---------------------------------------------------------------------------------------------

	function findState(stateId) {
		for (var index = 0; index < state.states.length; index += 1) {
			if (state.states[index].id === stateId) return state.states[index]
		}
		return null
	}

	function captureCount() {
		return state.states.filter(function (item) {
			return item.kind === "capture"
		}).length
	}

	function ensureSelection() {
		if (state.selectedId && findState(state.selectedId)) return
		var fixtures = state.states.filter(function (item) {
			return item.kind === "fixture"
		})
		var next = fixtures[0] || state.states[0] || null
		state.selectedId = next ? next.id : null
	}

	function loadStates(refresh) {
		return requestJson(refresh ? "/api/states?refresh=1" : "/api/states").then(function (payload) {
			var states = payload && Array.isArray(payload.states) ? payload.states : []
			state.states = states
			if (payload && typeof payload.capturesDir === "string" && payload.capturesDir) {
				state.libraryCapturesDir = payload.capturesDir
			}
			state.libraryProblems = payload && Array.isArray(payload.problems) ? payload.problems : []
			ensureSelection()
			renderLibrary()
			renderDetails()
			renderProblems()
			renderCapturesDir()
			syncControls()
		})
	}

	function loadStatus() {
		return requestJson("/api/status").then(function (payload) {
			if (payload && typeof payload === "object") applyStatus(payload)
		})
	}

	function applyStatus(status) {
		if (!status || typeof status !== "object") return
		state.status = status
		renderHeader(status)
		renderStatusPanel(status)
		renderShots(status)
		renderProblems()
		renderCapturesDir()
		renderCapturesNote(captureCount())
		syncControls()
	}

	function readConfig() {
		var viewportName = elements.viewport ? elements.viewport.value : ""
		var interactive = false
		if (elements.interactive && !elements.interactive.disabled) interactive = Boolean(elements.interactive.checked)
		return {
			// "" means "as the state was authored or captured"; the lab falls back to the state's own viewport
			viewport: VIEWPORT_PRESETS[viewportName] || null,
			profile: elements.profile ? elements.profile.value : "mixed",
			settings: {
				badgeStyle: elements.badgeStyle ? elements.badgeStyle.value : "classic",
				friendsStyle: elements.friendsStyle ? elements.friendsStyle.value : "labels",
				ratingSources: elements.ratingSources ? elements.ratingSources.value : "both",
				signedIn: elements.signedIn ? Boolean(elements.signedIn.checked) : true,
			},
			interactive: interactive,
		}
	}

	// ---------------------------------------------------------------------------------------------
	// Rendering — header
	// ---------------------------------------------------------------------------------------------

	function renderHeader(status) {
		var session = status.session && typeof status.session === "object" ? status.session : {}
		var build = status.build && typeof status.build === "object" ? status.build : {}
		renderPhasePill(elements.sessionPill, "session", session.phase || "idle", sessionTitle(session))
		renderPhasePill(elements.buildPill, "build", build.phase || "idle", buildTitle(build))
	}

	function sessionTitle(session) {
		if (session.stateId) return "open state: " + session.stateId + (session.url ? " — " + session.url : "")
		if (session.url) return session.url
		return "no session open"
	}

	function buildTitle(build) {
		var parts = []
		if (build.extensionDir) parts.push("extension: " + build.extensionDir)
		parts.push(build.watching ? "watching source changes" : "not watching")
		return parts.join(" — ")
	}

	function renderPhasePill(element, label, phase, title) {
		if (!element) return
		element.textContent = label + ": " + phase
		element.dataset.phase = phase
		element.title = title || ""
	}

	// ---------------------------------------------------------------------------------------------
	// Rendering — captures directory and problems
	// ---------------------------------------------------------------------------------------------

	function currentCapturesDir() {
		var status = state.status
		if (status && typeof status.capturesDir === "string" && status.capturesDir) return status.capturesDir
		return state.libraryCapturesDir || ""
	}

	function renderCapturesDir() {
		var dir = currentCapturesDir()
		if (!elements.capturesDir) return
		elements.capturesDir.textContent = dir || "no captures directory configured"
		elements.capturesDir.title = dir || ""
	}

	function renderProblems() {
		var problems = []
		var add = function (message) {
			if (typeof message !== "string" || !message || problems.indexOf(message) !== -1) return
			problems.push(message)
		}
		state.libraryProblems.forEach(add)
		if (state.status && Array.isArray(state.status.problems)) state.status.problems.forEach(add)
		if (!elements.problems) return
		show(elements.problems, problems.length > 0)
		if (problems.length === 0) {
			clearChildren(elements.problemsList)
			return
		}
		clearChildren(elements.problemsList)
		problems.forEach(function (message) {
			if (!elements.problemsList) return
			var item = document.createElement("li")
			item.textContent = message
			elements.problemsList.appendChild(item)
		})
	}

	// ---------------------------------------------------------------------------------------------
	// Rendering — state library
	// ---------------------------------------------------------------------------------------------

	function groupByService(states) {
		var order = []
		var groups = {}
		states.forEach(function (item) {
			var name = item.serviceName || item.service || "Unknown service"
			if (!groups[name]) {
				groups[name] = { serviceName: name, states: [] }
				order.push(name)
			}
			groups[name].states.push(item)
		})
		return order.map(function (name) {
			return groups[name]
		})
	}

	function renderLibrary() {
		var states = state.states
		var captures = captureCount()
		var services = groupByService(states).length
		var summary
		if (states.length === 0) {
			summary = "No saved states were found."
		} else if (captures > 0) {
			summary =
				states.length +
				" states across " +
				pluralize(services, "service") +
				" · " +
				pluralize(captures, "captured page")
		} else {
			summary = pluralize(states.length, "fixture state") + " · no captured pages yet"
		}
		setText(elements.statesSummary, summary)
		show(elements.statesEmpty, states.length === 0)
		renderCapturesNote(captures)
		if (!elements.stateGroups) return
		clearChildren(elements.stateGroups)
		groupByService(states).forEach(function (group) {
			elements.stateGroups.appendChild(renderGroup(group))
		})
	}

	function renderCapturesNote(captures) {
		if (!elements.capturesNote) return
		show(elements.capturesNote, captures === 0 && state.states.length > 0)
		if (!elements.capturesNoteText) return
		var dir = currentCapturesDir()
		if (dir) {
			elements.capturesNoteText.textContent =
				"No captured states were found in " +
				dir +
				". Captured states need a directory in the e2e/sites capture format (npm run sites:capture writes one); the fixture states below work without one."
		} else {
			elements.capturesNoteText.textContent =
				"No captures directory is configured. Captured states need a directory from e2e/sites captures (npm run sites:capture, a private signed-in browser session); the fixture states below work without one."
		}
	}

	function renderGroup(group) {
		var section = document.createElement("section")
		section.className = "state-group"

		var head = document.createElement("header")
		head.className = "state-group__head"
		var title = document.createElement("h3")
		title.className = "state-group__title"
		title.textContent = group.serviceName
		var count = document.createElement("span")
		count.className = "state-group__count"
		count.textContent = pluralize(group.states.length, "state")
		head.appendChild(title)
		head.appendChild(count)

		var grid = document.createElement("div")
		grid.className = "states"
		group.states.forEach(function (item) {
			var card = renderStateCard(item)
			if (card) grid.appendChild(card)
		})

		section.appendChild(head)
		section.appendChild(grid)
		return section
	}

	function renderStateCard(item) {
		var template = byId("state-card-template")
		var source = template && template.content ? qs('[data-action="select-state"]', template.content) : null
		if (!source) return null
		var card = source.cloneNode(true)
		var selected = item.id === state.selectedId
		card.dataset.stateId = item.id
		card.classList.toggle("is-selected", selected)
		card.setAttribute("aria-pressed", selected ? "true" : "false")

		setText(field(card, "name"), item.name || item.id)
		var kind = kindLabel(item.kind)
		card.dataset.kind = kind
		setText(field(card, "kind"), kind)
		var kindChip = field(card, "kind")
		if (kindChip) kindChip.dataset.kind = kind

		setText(field(card, "url"), item.url || "")
		setText(field(card, "badges"), formatBadges(item.badges))
		setText(field(card, "viewport"), formatViewport(item.viewport))

		var interactive = field(card, "interactive")
		if (interactive) {
			interactive.textContent = item.interactive ? "interactive" : "static"
			interactive.title = item.interactive
				? "Runs the site's own code from its recording."
				: kind === "capture"
					? "Frozen capture; the site's own code does not run."
					: "Fixture page replay with no network."
			interactive.classList.toggle("meta-item--on", Boolean(item.interactive))
		}

		var limitations = field(card, "limitations")
		if (limitations) {
			var count = Array.isArray(item.limitations) ? item.limitations.length : 0
			show(limitations, count > 0)
			if (count > 0) limitations.textContent = pluralize(count, "known limitation")
		}

		renderThumbnail(card, item)
		return card
	}

	function renderThumbnail(card, item) {
		var wrap = field(card, "thumb-wrap")
		var image = field(card, "thumb")
		if (!wrap || !image) return
		if (item.kind !== "capture" || !item.id) {
			show(wrap, false)
			return
		}
		show(wrap, true)
		image.alt = "Saved screenshot of " + (item.name || item.id)
		image.loading = "lazy"
		image.addEventListener("load", function () {
			wrap.dataset.loaded = "true"
		})
		image.addEventListener("error", function () {
			show(wrap, false)
		})
		image.src = "/api/state-shot?id=" + encodeURIComponent(item.id)
	}

	function selectState(stateId) {
		if (!findState(stateId)) return
		state.selectedId = stateId
		qsa('[data-action="select-state"]', elements.stateGroups).forEach(function (card) {
			var selected = card.dataset.stateId === stateId
			card.classList.toggle("is-selected", selected)
			card.setAttribute("aria-pressed", selected ? "true" : "false")
		})
		renderDetails()
		syncControls()
	}

	// ---------------------------------------------------------------------------------------------
	// Rendering — selected state details
	// ---------------------------------------------------------------------------------------------

	function renderDetails() {
		var selected = findState(state.selectedId)
		show(elements.stateDetails, Boolean(selected))
		show(elements.selectedEmpty, !selected)
		if (!selected) {
			setText(elements.controlsHint, "Configure and open the selected state.")
			return
		}
		setText(
			elements.controlsHint,
			"Configure and open " + (selected.name || selected.id) + " · " + selected.serviceName,
		)
		setText(elements.selectedName, selected.name || selected.id)
		var kind = kindLabel(selected.kind)
		setText(elements.selectedKind, kind)
		if (elements.selectedKind) elements.selectedKind.dataset.kind = kind
		setText(elements.selectedService, selected.serviceName || selected.service || "")
		setText(elements.selectedId, selected.id)
		setText(elements.selectedUrl, selected.url || "unknown")
		if (elements.selectedUrl) elements.selectedUrl.title = selected.url || ""
		setText(elements.selectedViewport, formatViewport(selected.viewport))
		setText(elements.selectedBadges, formatBadges(selected.badges))
		setText(
			elements.selectedInteractive,
			selected.interactive
				? "Runs the site's own code from the recording"
				: kind === "capture"
					? "Frozen replay — the site's own code does not run"
					: "Fixture replay — no network needed",
		)

		if (elements.selectedCaptureWrap) {
			show(elements.selectedCaptureWrap, Boolean(selected.captureDir))
			if (elements.selectedCaptureDir) {
				elements.selectedCaptureDir.textContent = selected.captureDir || ""
				elements.selectedCaptureDir.title = selected.captureDir || ""
			}
		}

		var limitations = Array.isArray(selected.limitations) ? selected.limitations : []
		show(elements.selectedLimitsWrap, limitations.length > 0)
		clearChildren(elements.selectedLimitations)
		limitations.forEach(function (limitation) {
			if (!elements.selectedLimitations) return
			var item = document.createElement("li")
			item.textContent = limitation
			elements.selectedLimitations.appendChild(item)
		})
	}

	// ---------------------------------------------------------------------------------------------
	// Rendering — status panel
	// ---------------------------------------------------------------------------------------------

	function renderStatusPanel(status) {
		var session = status.session && typeof status.session === "object" ? status.session : {}
		var build = status.build && typeof status.build === "object" ? status.build : {}

		setText(elements.sessionPhase, session.phase || "idle")
		setText(elements.sessionState, session.stateId || "—")
		setText(elements.sessionUrl, session.url || "—")
		if (elements.sessionUrl) elements.sessionUrl.title = session.url || ""
		setText(elements.sessionBadges, typeof session.badges === "number" ? String(session.badges) : "0")

		renderInspector(session.inspector)
		renderBuild(build)

		var errorText = typeof session.error === "string" ? session.error : ""
		show(elements.sessionError, Boolean(errorText))
		setText(elements.sessionErrorText, errorText)

		var updated = "Updated " + formatClock(new Date().toISOString())
		setText(elements.statusUpdated, updated)
	}

	function renderInspector(report) {
		if (!report || typeof report !== "object") {
			show(elements.inspectorReport, false)
			show(elements.inspectorEmpty, true)
			return
		}
		show(elements.inspectorReport, true)
		show(elements.inspectorEmpty, false)
		if (elements.inspectorReport) {
			elements.inspectorReport.classList.toggle("report--ok", Boolean(report.ok))
			elements.inspectorReport.classList.toggle("report--fail", !report.ok)
		}
		setText(elements.inspectorTitle, report.ok ? report.title || "Inspector opened" : "Inspector check failed")
		setText(elements.inspectorMessage, report.message || "")
		setText(elements.inspectorBadges, formatBadges(report.badgeCount) + " on page")
	}

	function renderBuild(build) {
		setText(elements.buildMessage, build.message || "No build output yet.")
		var finished = build.finishedAt ? "finished " + formatClock(build.finishedAt) : "not finished yet"
		setText(elements.buildFinished, finished)
		if (elements.buildFinished) elements.buildFinished.title = build.finishedAt || ""
		var extension = build.extensionDir ? "extension: " + build.extensionDir : ""
		show(elements.buildExtension, Boolean(extension))
		setText(elements.buildExtension, extension)
		if (elements.buildExtension) elements.buildExtension.title = build.extensionDir || ""
	}

	function renderShots(status) {
		var shots = Array.isArray(status.shots) ? status.shots.slice() : []
		shots.sort(function (left, right) {
			return String(right.at || "").localeCompare(String(left.at || ""))
		})
		show(elements.shotsEmpty, shots.length === 0)
		if (!elements.shots) return
		clearChildren(elements.shots)
		shots.forEach(function (shot) {
			var item = document.createElement("a")
			item.className = "shot"
			item.href = shot.url
			item.target = "_blank"
			item.rel = "noopener"
			item.title = shot.file
			var image = document.createElement("img")
			image.className = "shot__image"
			image.src = shot.url
			image.loading = "lazy"
			image.alt = "Screenshot of " + (shot.stateId || "the open page") + " taken " + formatClock(shot.at)
			image.addEventListener("error", function () {
				show(item, false)
			})
			var caption = document.createElement("span")
			caption.className = "shot__caption mono"
			caption.textContent = formatClock(shot.at)
			item.appendChild(image)
			item.appendChild(caption)
			if (elements.shots) elements.shots.appendChild(item)
		})
	}

	// ---------------------------------------------------------------------------------------------
	// Controls state
	// ---------------------------------------------------------------------------------------------

	function syncControls() {
		var status = state.status
		var session = status && status.session ? status.session : null
		var build = status && status.build ? status.build : null
		var phase = session ? session.phase : "idle"
		var ready = phase === "ready"
		var opening = phase === "opening"
		var hasSession = phase === "idle" ? false : true
		var selected = findState(state.selectedId)
		var canInteract = Boolean(selected && selected.kind === "capture" && selected.interactive)

		if (elements.interactive) {
			elements.interactive.disabled = !canInteract
			if (!canInteract) elements.interactive.checked = false
			elements.interactive.title = canInteract
				? "Replay the capture by running the site's own code from its recording."
				: "Only captured states with a recording can run the site's own code."
		}

		setDisabled(elements.openButton, !selected || opening)
		setDisabled(elements.applyButton, !selected || opening || !hasSession)
		setDisabled(elements.reloadButton, !ready)
		setDisabled(elements.shotButton, !ready)
		setDisabled(elements.inspectButton, !ready)
		setDisabled(elements.rebuildButton, Boolean(build && build.phase === "building"))

		if (elements.openButton) {
			elements.openButton.title = selected ? "Open " + (selected.name || selected.id) : "Select a state first"
		}
		if (elements.applyButton) {
			elements.applyButton.title = hasSession
				? "Reopen the selected state with this configuration"
				: "Open a state before applying changes"
		}
	}

	// ---------------------------------------------------------------------------------------------
	// Actions
	// ---------------------------------------------------------------------------------------------

	function runAction(button, action) {
		if (button && button.dataset.busy === "true") return Promise.resolve()
		var originalLabel = button ? button.textContent : ""
		if (button) {
			button.dataset.busy = "true"
			button.disabled = true
			button.setAttribute("aria-busy", "true")
			button.textContent = "Working…"
		}
		return Promise.resolve()
			.then(action)
			.catch(reportError)
			.then(function () {
				if (!button) return
				button.dataset.busy = "false"
				button.removeAttribute("aria-busy")
				button.textContent = originalLabel
				button.disabled = false
				syncControls()
			})
	}

	function handleRefreshStates() {
		return runAction(elements.refreshButton, function () {
			return loadStates(true)
				.then(function () {
					return loadStatus()
				})
				.then(function () {
					showToast("State library refreshed.", "info")
				})
		})
	}

	function sendOpen(button, verb) {
		return runAction(button, function () {
			var selected = findState(state.selectedId)
			if (!selected) throw new Error("Select a state from the library first.")
			var config = readConfig()
			var body = {
				stateId: selected.id,
				profile: config.profile,
				settings: config.settings,
				interactive: config.interactive,
			}
			if (config.viewport) body.viewport = config.viewport
			return postJson("/api/open", body).then(function (payload) {
				if (payload && payload.status) applyStatus(payload.status)
				return loadStatus().then(function () {
					showToast((verb === "apply" ? "Reopened " : "Opened ") + (selected.name || selected.id), "success")
				})
			})
		})
	}

	function handleOpen() {
		return sendOpen(elements.openButton, "open")
	}

	function handleApply() {
		return sendOpen(elements.applyButton, "apply")
	}

	function handleReload() {
		return runAction(elements.reloadButton, function () {
			return postJson("/api/reload", {}).then(function (payload) {
				if (payload && payload.status) applyStatus(payload.status)
				return loadStatus().then(function () {
					showToast("Page reloaded.", "success")
				})
			})
		})
	}

	function handleRebuild() {
		return runAction(elements.rebuildButton, function () {
			showToast("Rebuilding the extension — this can take a few seconds…", "info")
			return postJson("/api/rebuild", {}).then(function (payload) {
				if (payload && payload.status) applyStatus(payload.status)
				return loadStatus().then(function () {
					showToast("Extension rebuilt.", "success")
				})
			})
		})
	}

	function handleShot() {
		return runAction(elements.shotButton, function () {
			return postJson("/api/shot", {}).then(function (shot) {
				var file = shot && shot.file ? shot.file : "screenshot"
				return loadStatus().then(function () {
					showToast("Screenshot saved: " + file, "success")
				})
			})
		})
	}

	function handleInspect() {
		return runAction(elements.inspectButton, function () {
			return postJson("/api/inspect", {}).then(function (report) {
				renderInspector(report)
				return loadStatus().then(function () {
					if (report && report.ok) {
						showToast("Inspector opened: " + (report.title || "title read"), "success")
					} else {
						showToast("Inspector check failed: " + ((report && report.message) || "unknown error"), "error")
					}
				})
			})
		})
	}

	// ---------------------------------------------------------------------------------------------
	// Live updates — SSE with a polling fallback
	// ---------------------------------------------------------------------------------------------

	function handleEvent(raw) {
		if (typeof raw !== "string" || !raw) return
		var payload
		try {
			payload = JSON.parse(raw)
		} catch {
			return
		}
		if (!payload || typeof payload !== "object") return
		if (payload.type === "status" && payload.status) {
			applyStatus(payload.status)
			return
		}
		if (payload.type === "log") return
		if (payload.session && payload.build) applyStatus(payload)
	}

	function startPolling() {
		if (state.pollTimer) return
		state.pollTimer = window.setInterval(function () {
			loadStatus().catch(function () {})
		}, POLL_INTERVAL_MS)
	}

	function stopPolling() {
		if (!state.pollTimer) return
		window.clearInterval(state.pollTimer)
		state.pollTimer = null
	}

	function disconnectEvents() {
		if (!state.eventSource) return
		state.eventSource.close()
		state.eventSource = null
	}

	function scheduleReconnect() {
		if (state.reconnectTimer || state.eventSource) return
		state.reconnectTimer = window.setTimeout(function () {
			state.reconnectTimer = null
			connectEvents()
		}, RECONNECT_DELAY_MS)
	}

	function connectEvents() {
		if (typeof window.EventSource !== "function") {
			startPolling()
			return
		}
		if (state.eventSource) return
		var source = new window.EventSource("/api/events")
		state.eventSource = source
		source.onmessage = function (message) {
			handleEvent(message.data)
		}
		source.addEventListener("status", function (message) {
			handleEvent(message.data)
		})
		source.addEventListener("open", function () {
			stopPolling()
		})
		source.addEventListener("error", function () {
			disconnectEvents()
			startPolling()
			scheduleReconnect()
		})
	}

	// ---------------------------------------------------------------------------------------------
	// Wiring
	// ---------------------------------------------------------------------------------------------

	function bindControls() {
		if (elements.refreshButton) elements.refreshButton.addEventListener("click", handleRefreshStates)
		if (elements.openButton) elements.openButton.addEventListener("click", handleOpen)
		if (elements.applyButton) elements.applyButton.addEventListener("click", handleApply)
		if (elements.reloadButton) elements.reloadButton.addEventListener("click", handleReload)
		if (elements.rebuildButton) elements.rebuildButton.addEventListener("click", handleRebuild)
		if (elements.shotButton) elements.shotButton.addEventListener("click", handleShot)
		if (elements.inspectButton) elements.inspectButton.addEventListener("click", handleInspect)

		if (elements.stateGroups) {
			elements.stateGroups.addEventListener("click", function (event) {
				var target = event.target
				var card =
					target && typeof target.closest === "function" ? target.closest('[data-action="select-state"]') : null
				if (!card || !elements.stateGroups.contains(card)) return
				selectState(card.dataset.stateId)
			})
		}
	}

	function init() {
		cacheElements()
		bindControls()
		loadStates().catch(reportError)
		loadStatus().catch(reportError)
		connectEvents()
	}

	if (document.readyState === "loading") {
		document.addEventListener("DOMContentLoaded", init)
	} else {
		init()
	}
})()
