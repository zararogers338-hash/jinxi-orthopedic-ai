const byId = (id) => document.getElementById(id)
const make = (tag, className, text) => {
  const node = document.createElement(tag)
  if (className) node.className = className
  if (text !== undefined) node.textContent = String(text)
  return node
}

const ui = {
  dropZone: byId("dropZone"), fileInput: byId("fileInput"), fileRow: byId("fileRow"), fileType: byId("fileType"),
  fileName: byId("fileName"), fileMeta: byId("fileMeta"), removeFile: byId("removeFile"), bodyRegion: byId("bodyRegion"),
  analysisTargets: byId("analysisTargets"), clinicalContext: byId("clinicalContext"), runButton: byId("runButton"),
  runButtonTop: byId("runButtonTop"), newStudyButton: byId("newStudyButton"), viewerStage: byId("viewerStage"),
  basicViewer: byId("basicViewer"), cornerstoneViewer: byId("cornerstoneViewer"), viewportInfo: byId("viewportInfo"),
  viewportMode: byId("viewportMode"), runStatus: byId("runStatus"), statusMark: byId("statusMark"), statusTitle: byId("statusTitle"),
  statusTime: byId("statusTime"), statusDetail: byId("statusDetail"), executionSteps: byId("executionSteps"),
  resultRoot: byId("resultRoot"), analysisCounter: byId("analysisCounter"), serviceDot: byId("serviceDot"),
  serviceText: byId("serviceText"), themeButton: byId("themeButton"), toast: byId("toast"), runsBody: byId("runsBody"),
  traceSummary: byId("traceSummary"), traceGraph: byId("traceGraph"), packageList: byId("packageList"),
  promptLayers: byId("promptLayers"), promptContent: byId("promptContent"), copyPrompt: byId("copyPrompt"),
  commandButton: byId("commandButton"), commandPalette: byId("commandPalette"), commandInput: byId("commandInput"), commandList: byId("commandList"),
  settingsButton: byId("settingsButton"), settingsDrawer: byId("settingsDrawer"), closeSettings: byId("closeSettings"),
  modelSettingsForm: byId("modelSettingsForm"), settingsBaseUrl: byId("settingsBaseUrl"), settingsModel: byId("settingsModel"),
  settingsApiKey: byId("settingsApiKey"), toggleApiKey: byId("toggleApiKey"), settingsKeyState: byId("settingsKeyState"),
  settingsStatusDot: byId("settingsStatusDot"), settingsStatusText: byId("settingsStatusText"), settingsStatusMeta: byId("settingsStatusMeta"),
  settingsError: byId("settingsError"), resetModelSettings: byId("resetModelSettings"), saveModelSettings: byId("saveModelSettings"),
}

const state = {
  file: null, previewUrl: null, runId: "", result: null, abort: null, startedAt: 0, clock: null, tokenCount: 0,
  steps: new Map(), currentView: "study", finalPrompt: "", cornerstoneCore: null, dicomLoader: null,
  renderingEngine: null, loaderRegistered: false, workerBridge: false, imageSources: new Map(),
}

function toast(message) {
  ui.toast.textContent = message
  ui.toast.classList.add("visible")
  setTimeout(() => ui.toast.classList.remove("visible"), 1700)
}

function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 ** 2) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 ** 2).toFixed(1)} MB`
}

function isDicom(file) {
  const extension = file.name.split(".").pop().toLowerCase()
  return ["dcm", "dicom"].includes(extension) || ["application/dicom", "image/dicom"].includes(file.type)
}

function formatTime(ms) {
  const seconds = Math.max(0, Math.floor(ms / 1000))
  return `${String(Math.floor(seconds / 60)).padStart(2, "0")}:${String(seconds % 60).padStart(2, "0")}`
}

function status(kind, title, detail, mark) {
  ui.runStatus.className = `run-status ${kind}`
  ui.statusTitle.textContent = title
  ui.statusDetail.textContent = detail
  ui.statusMark.textContent = mark || (kind === "done" ? "●" : kind === "error" ? "×" : kind === "running" ? "◐" : "○")
}

function startClock() {
  clearInterval(state.clock)
  state.startedAt = Date.now()
  state.tokenCount = 0
  ui.statusTime.textContent = "00:00"
  state.clock = setInterval(() => { ui.statusTime.textContent = formatTime(Date.now() - state.startedAt) }, 1000)
}

function stopClock() {
  clearInterval(state.clock)
  state.clock = null
  if (state.startedAt) ui.statusTime.textContent = formatTime(Date.now() - state.startedAt)
}

function setView(name) {
  state.currentView = name
  document.querySelectorAll("[data-view-panel]").forEach((node) => node.classList.toggle("active", node.dataset.viewPanel === name))
  document.querySelectorAll("[data-view]").forEach((node) => node.classList.toggle("active", node.dataset.view === name))
  if (name === "runs") loadRuns()
  if (name === "trace") loadTrace()
  if (name === "packages") loadPackages()
  if (name === "prompts") loadPrompts()
  window.scrollTo({ top: 0 })
}

document.querySelectorAll("[data-view]").forEach((button) => button.addEventListener("click", () => setView(button.dataset.view)))
document.querySelector("[data-command='study']").addEventListener("click", () => setView("study"))

function setTheme(theme) {
  document.documentElement.dataset.theme = theme
  const dark = theme === "film"
  ui.themeButton.setAttribute("aria-pressed", String(dark))
  ui.themeButton.setAttribute("aria-label", dark ? "切换浅色模式" : "切换暗黑模式")
  ui.themeButton.title = dark ? "Light mode" : "Dark mode"
  localStorage.setItem("jinxi.theme", theme)
}
setTheme(localStorage.getItem("jinxi.theme") === "film" ? "film" : "paper")
ui.themeButton.addEventListener("click", () => setTheme(document.documentElement.dataset.theme === "paper" ? "film" : "paper"))

function applyServiceStatus(model, configured) {
  ui.serviceDot.className = `service-dot ${configured ? "ready" : "error"}`
  ui.serviceText.textContent = `${model || "MODEL"} / ${configured ? "READY" : "KEY REQUIRED"}`
}

function renderModelSettings(payload) {
  applyServiceStatus(payload.model, payload.api_key_configured)
  ui.settingsStatusDot.className = `service-dot ${payload.api_key_configured ? "ready" : "error"}`
  ui.settingsStatusText.textContent = `${payload.model} / ${payload.api_key_configured ? "READY" : "KEY REQUIRED"}`
  const source = payload.api_key_source === "saved" ? "LOCAL SAVED KEY" : payload.api_key_source === "environment" ? "SESSION ENVIRONMENT KEY" : "NO KEY"
  ui.settingsStatusMeta.textContent = `${payload.base_url} / ${source}`
  ui.settingsBaseUrl.value = payload.base_url
  ui.settingsModel.value = payload.model
  ui.settingsApiKey.value = ""
  ui.settingsApiKey.placeholder = payload.api_key_configured ? "••••••••  KEEP CURRENT" : "输入密钥"
  ui.settingsKeyState.textContent = payload.api_key_configured ? `已配置 · ${source}` : "未配置"
}

function settingsError(message = "") {
  ui.settingsError.textContent = message
  ui.settingsError.hidden = !message
}

async function loadModelSettings() {
  settingsError()
  const response = await fetch("/api/settings/model", { cache: "no-store" })
  if (!response.ok) throw new Error(await parseError(response))
  const payload = await response.json()
  renderModelSettings(payload)
  return payload
}

async function openModelSettings() {
  if (!ui.settingsDrawer.open) ui.settingsDrawer.showModal()
  ui.settingsButton.setAttribute("aria-expanded", "true")
  ui.settingsStatusText.textContent = "LOADING CONNECTION"
  ui.settingsStatusMeta.textContent = "—"
  try {
    await loadModelSettings()
    requestAnimationFrame(() => ui.settingsBaseUrl.focus())
  } catch (error) {
    settingsError(error.message || String(error))
    ui.settingsStatusDot.className = "service-dot error"
    ui.settingsStatusText.textContent = "SETTINGS UNAVAILABLE"
  }
}

ui.settingsButton.addEventListener("click", openModelSettings)
ui.closeSettings.addEventListener("click", () => ui.settingsDrawer.close())
ui.settingsDrawer.addEventListener("close", () => {
  ui.settingsButton.setAttribute("aria-expanded", "false")
  ui.settingsApiKey.value = ""
  ui.settingsApiKey.type = "password"
  ui.toggleApiKey.textContent = "SHOW"
  settingsError()
})
ui.settingsDrawer.addEventListener("click", (event) => {
  const bounds = ui.settingsDrawer.getBoundingClientRect()
  if (event.clientX < bounds.left) ui.settingsDrawer.close()
})
ui.toggleApiKey.addEventListener("click", () => {
  const reveal = ui.settingsApiKey.type === "password"
  ui.settingsApiKey.type = reveal ? "text" : "password"
  ui.toggleApiKey.textContent = reveal ? "HIDE" : "SHOW"
})
ui.modelSettingsForm.addEventListener("submit", async (event) => {
  event.preventDefault()
  settingsError()
  ui.saveModelSettings.disabled = true
  ui.saveModelSettings.textContent = "SAVING…"
  try {
    const next = { base_url: ui.settingsBaseUrl.value.trim(), model: ui.settingsModel.value.trim() }
    if (ui.settingsApiKey.value.trim()) next.api_key = ui.settingsApiKey.value.trim()
    const response = await fetch("/api/settings/model", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(next),
    })
    if (!response.ok) throw new Error(await parseError(response))
    renderModelSettings(await response.json())
    toast("MODEL CONNECTION SAVED")
  } catch (error) {
    settingsError(error.message || String(error))
  } finally {
    ui.saveModelSettings.disabled = false
    ui.saveModelSettings.textContent = "SAVE CONNECTION"
  }
})
ui.resetModelSettings.addEventListener("click", async () => {
  if (!confirm("Restore process defaults and remove the locally saved model connection?")) return
  settingsError()
  ui.resetModelSettings.disabled = true
  try {
    const response = await fetch("/api/settings/model", { method: "DELETE" })
    if (!response.ok) throw new Error(await parseError(response))
    renderModelSettings(await response.json())
    toast("MODEL DEFAULTS RESTORED")
  } catch (error) {
    settingsError(error.message || String(error))
  } finally { ui.resetModelSettings.disabled = false }
})

async function health() {
  try {
    const response = await fetch("/api/health", { cache: "no-store" })
    const payload = await response.json()
    applyServiceStatus(payload.model?.model, Boolean(payload.ok && payload.api_key_configured))
  } catch {
    ui.serviceDot.className = "service-dot error"
    ui.serviceText.textContent = "OFFLINE"
  }
}
health()

function destroyRenderer() {
  if (state.renderingEngine) {
    try { state.renderingEngine.destroy() } catch {}
    state.renderingEngine = null
  }
  state.imageSources.clear()
}

function resetViewer() {
  destroyRenderer()
  if (state.previewUrl) URL.revokeObjectURL(state.previewUrl)
  state.previewUrl = null
  ui.basicViewer.classList.add("active")
  ui.cornerstoneViewer.classList.remove("active")
  ui.viewportMode.textContent = "RENDERER / BASIC"
}

function emptyViewer() {
  ui.viewerStage.replaceChildren()
  const empty = make("div", "viewer-empty")
  empty.append(make("div", "xray-grid"), make("strong", "", "NO STUDY LOADED"), make("span", "", "Drop a radiograph in the input column."))
  ui.viewerStage.append(empty)
  ui.viewportInfo.textContent = "SOURCE / —"
}

function showBasic() {
  if (!state.file) return emptyViewer()
  destroyRenderer()
  ui.basicViewer.classList.add("active")
  ui.cornerstoneViewer.classList.remove("active")
  ui.viewportMode.textContent = "RENDERER / BASIC"
  ui.viewerStage.replaceChildren()
  if (isDicom(state.file)) {
    const empty = make("div", "viewer-empty")
    empty.append(make("div", "xray-grid"), make("strong", "", "DICOM PART 10 READY"), make("span", "", "Select DICOM TOOLS to render the study."))
    ui.viewerStage.append(empty)
  } else {
    if (!state.previewUrl) state.previewUrl = URL.createObjectURL(state.file)
    const image = make("img")
    image.alt = "Uploaded radiograph"
    image.src = state.previewUrl
    ui.viewerStage.append(image, make("span", "viewer-tag", "SOURCE / LOCAL MEMORY"))
  }
}

function selectFile(file) {
  if (!file) return
  if (file.size > 50 * 1024 * 1024) return status("error", "FILE REJECTED", "Maximum upload size is 50 MB.")
  const extension = file.name.split(".").pop().toLowerCase()
  if (!["jpg", "jpeg", "png", "webp", "dcm", "dicom"].includes(extension) && !["image/jpeg", "image/png", "image/webp", "application/dicom", "image/dicom"].includes(file.type)) {
    return status("error", "FILE REJECTED", "Use JPEG, PNG, WebP or DICOM.")
  }
  resetViewer()
  state.file = file
  state.result = null
  state.runId = ""
  ui.fileType.textContent = isDicom(file) ? "DCM" : extension.toUpperCase().slice(0, 4)
  ui.fileName.textContent = file.name
  ui.fileMeta.textContent = `${formatBytes(file.size)} / LOCAL MEMORY`
  ui.fileRow.classList.remove("hidden")
  ui.runButton.disabled = false
  ui.runButtonTop.disabled = false
  ui.viewportInfo.textContent = `SOURCE / ${file.name.toUpperCase()}`
  status("idle", "READY", "Image loaded. Configure context and run the analysis.")
  ui.resultRoot.className = "result-root empty"
  ui.resultRoot.replaceChildren(make("p", "", "Ready for a governed orthopedic analysis run."))
  ui.analysisCounter.textContent = "00 FINDINGS"
  showBasic()
}

function clearStudy() {
  if (state.abort) state.abort.abort()
  resetViewer()
  state.file = null
  state.result = null
  state.runId = ""
  ui.fileInput.value = ""
  ui.fileRow.classList.add("hidden")
  ui.runButton.disabled = true
  ui.runButtonTop.disabled = true
  ui.executionSteps.replaceChildren()
  state.steps.clear()
  ui.resultRoot.className = "result-root empty"
  ui.resultRoot.replaceChildren(make("p", "", "Structured impression, findings, validation and OIR provenance will appear here."))
  ui.analysisCounter.textContent = "00 FINDINGS"
  status("idle", "READY", "Load an image to begin a governed research run.")
  ui.statusTime.textContent = "00:00"
  emptyViewer()
}

ui.dropZone.addEventListener("click", () => ui.fileInput.click())
ui.dropZone.addEventListener("keydown", (event) => { if (["Enter", " "].includes(event.key)) { event.preventDefault(); ui.fileInput.click() } })
ui.fileInput.addEventListener("change", () => selectFile(ui.fileInput.files?.[0]))
for (const eventName of ["dragenter", "dragover"]) ui.dropZone.addEventListener(eventName, (event) => { event.preventDefault(); ui.dropZone.classList.add("drag") })
for (const eventName of ["dragleave", "drop"]) ui.dropZone.addEventListener(eventName, (event) => { event.preventDefault(); ui.dropZone.classList.remove("drag") })
ui.dropZone.addEventListener("drop", (event) => selectFile(event.dataTransfer?.files?.[0]))
ui.removeFile.addEventListener("click", clearStudy)
ui.newStudyButton.addEventListener("click", clearStudy)
ui.basicViewer.addEventListener("click", showBasic)

function form() {
  const value = new FormData()
  value.append("image", state.file, state.file.name)
  value.append("body_region", ui.bodyRegion.value)
  value.append("analysis_targets", ui.analysisTargets.value)
  value.append("clinical_context", ui.clinicalContext.value.trim())
  return value
}

function constrainResult(raw) {
  if (!raw || typeof raw !== "object" || typeof raw.overall_impression !== "string" || !Array.isArray(raw.findings)) throw new Error("Result did not pass client schema validation.")
  const findings = raw.findings.map((item, index) => {
    const confidence = Math.max(0, Math.min(1, Number.isFinite(Number(item.confidence)) ? Number(item.confidence) : .5))
    const severity = ["normal", "mild", "moderate", "severe", "critical"].includes(String(item.severity).toLowerCase()) ? String(item.severity).toLowerCase() : "normal"
    return {
      finding_id: String(item.finding_id || `finding_${index + 1}`), body_region: String(item.body_region || "unspecified"),
      finding_type: String(item.finding_type || "general"), severity, confidence,
      description: String(item.description || ""), requires_follow_up: Boolean(item.requires_follow_up),
      epistemic_label: confidence < .6 ? "HYPOTHESIS" : item.epistemic_label === "HYPOTHESIS" ? "HYPOTHESIS" : "INFERRED",
    }
  })
  return {
    ...raw, findings, recommendations: Array.isArray(raw.recommendations) ? raw.recommendations.map(String) : [],
    confidence_overall: Math.max(0, Math.min(1, Number(raw.confidence_overall) || 0)), human_review_required: true,
  }
}

function meter(value) {
  const root = make("span", "meter")
  const fill = make("i")
  fill.style.width = `${Math.round(value * 100)}%`
  root.append(fill)
  return root
}

function renderResult(raw) {
  const result = constrainResult(raw)
  state.result = result
  state.runId = result.run_id
  ui.resultRoot.className = "result-root"
  ui.resultRoot.replaceChildren()
  ui.analysisCounter.textContent = `${String(result.findings.length).padStart(2, "0")} FINDINGS`

  const kicker = make("div", "result-kicker")
  kicker.append(make("span", "", "OVERALL IMPRESSION"), make("span", "", `${Math.round(result.confidence_overall * 100)}% CONFIDENCE`))
  ui.resultRoot.append(kicker, make("p", "impression", result.overall_impression))
  const meta = make("div", "result-meta")
  for (const text of [`${result.modality} / ${result.body_part}`, result.model_id, `${result.oir_object_count} OIR OBJECTS`, "HUMAN REVIEW REQUIRED"]) meta.append(make("span", "", text))
  ui.resultRoot.append(meta)

  if (result.output_validation?.status === "repaired" || result.analysis_status === "requires_review") {
    const review = result.analysis_status === "requires_review"
    ui.resultRoot.append(make("div", `validation-note${review ? " review" : ""}`, review
      ? "Two model outputs failed validation. No automated clinical conclusion was accepted."
      : "The initial response was incomplete. The source image was attached to one regeneration and the final output passed validation."))
  }

  const heading = make("div", "section-row")
  heading.append(make("span", "", "FINDINGS"), make("span", "", String(result.findings.length).padStart(2, "0")))
  ui.resultRoot.append(heading)
  result.findings.forEach((item) => {
    const details = make("details", "finding")
    const summary = make("summary")
    const line = make("div", "finding-line")
    line.append(make("span", `severity ${item.severity}`))
    const text = make("div")
    text.append(make("div", "finding-title", item.body_region), make("div", "finding-type", `${item.finding_type} / ${item.severity}`))
    line.append(text, make("div", "finding-score", `${Math.round(item.confidence * 100)}%`))
    const metrics = make("div", "finding-metrics")
    metrics.append(meter(item.confidence), make("span", "label", item.epistemic_label))
    if (item.requires_follow_up) metrics.append(make("span", "label", "FOLLOW-UP"))
    summary.append(line, metrics)
    details.append(summary, make("div", "finding-description", item.description || "No description supplied."))
    ui.resultRoot.append(details)
  })

  if (result.recommendations.length) {
    const row = make("div", "section-row")
    row.append(make("span", "", "RECOMMENDATIONS"), make("span", "", String(result.recommendations.length).padStart(2, "0")))
    const list = make("ol", "recommendations")
    result.recommendations.forEach((item) => list.append(make("li", "", item)))
    ui.resultRoot.append(row, list)
  }
  const actions = make("div", "result-actions")
  const copy = make("button", "micro-button", "COPY RUN ID")
  copy.addEventListener("click", async () => { await navigator.clipboard.writeText(result.run_id); toast("RUN ID COPIED") })
  const trace = make("button", "micro-button", "OPEN TRACE")
  trace.addEventListener("click", () => setView("trace"))
  const prompt = make("button", "micro-button", "INSPECT PROMPT")
  prompt.addEventListener("click", () => setView("prompts"))
  actions.append(copy, trace, prompt)
  ui.resultRoot.append(actions)
}

function updateStep(raw, eventName) {
  const id = raw.id || "unknown"
  const current = state.steps.get(id) || { id, label: raw.label || id, status: "pending", attempt: 1 }
  Object.assign(current, raw)
  if (eventName.includes("completed")) current.status = "completed"
  if (eventName.includes("failed")) current.status = "failed"
  if (eventName.includes("retry")) current.status = "running"
  state.steps.set(id, current)
  ui.executionSteps.replaceChildren()
  state.steps.forEach((step) => {
    const row = make("div", `step ${step.status}`)
    row.append(make("span", "step-mark", step.status === "completed" ? "●" : step.status === "failed" ? "×" : "○"), make("span", "", step.label), make("span", "", `A${step.attempt || 1}`))
    ui.executionSteps.append(row)
  })
}

function parseBlock(block) {
  let event = "message"
  const data = []
  block.split("\n").forEach((line) => {
    if (line.startsWith("event:")) event = line.slice(6).trim()
    else if (line.startsWith("data:")) data.push(line.slice(5).replace(/^ /, ""))
  })
  const value = data.join("\n")
  try { return { event, data: JSON.parse(value) } } catch { return { event, data: value } }
}

function handleEvent(event, data) {
  if (event.startsWith("step.")) updateStep(data, event)
  else if (event === "model.token") {
    state.tokenCount += 1
    status("running", `STREAMING / ${state.tokenCount} TOKENS`, "Validated JSON content is arriving. Reasoning tokens remain private.")
  } else if (event === "model.repairing") {
    status("running", "VALIDATION RETRY", "Initial output was incomplete. Re-analyzing once with the source image attached.")
  } else if (event === "run.result") {
    renderResult(data)
    status(data.analysis_status === "requires_review" ? "error" : "done", data.analysis_status === "requires_review" ? "HUMAN REVIEW GATE" : "RUN COMPLETE", data.output_validation?.status === "repaired" ? "Completed after one image-grounded schema regeneration." : "Evidence, validation and provenance were persisted.")
  } else if (event === "run.error") {
    throw new Error(data.message || data.error || "Run failed")
  }
}

async function consumeEvents(url, signal) {
  const response = await fetch(url, { headers: { Accept: "text/event-stream" }, signal })
  if (!response.ok || !response.body) throw new Error(`Event stream HTTP ${response.status}`)
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ""
  while (true) {
    const part = await reader.read()
    if (part.done) break
    buffer += decoder.decode(part.value, { stream: true }).replace(/\r\n/g, "\n")
    let boundary
    while ((boundary = buffer.indexOf("\n\n")) >= 0) {
      const block = buffer.slice(0, boundary)
      buffer = buffer.slice(boundary + 2)
      if (!block || block.startsWith(":")) continue
      const parsed = parseBlock(block)
      if (parsed.event === "done") return
      handleEvent(parsed.event, parsed.data)
    }
  }
}

async function parseError(response) {
  try { const value = await response.json(); return value.message || value.error || `HTTP ${response.status}` } catch { return `HTTP ${response.status}` }
}

async function runAnalysis() {
  if (!state.file) return
  if (state.abort) state.abort.abort()
  state.abort = new AbortController()
  state.steps.clear()
  ui.executionSteps.replaceChildren()
  ui.resultRoot.className = "result-root empty"
  ui.resultRoot.replaceChildren(make("p", "", "The runtime is decoding the study and composing governed prompt layers."))
  ui.runButton.disabled = true
  ui.runButtonTop.disabled = true
  ui.runButton.textContent = "CANCEL RUN"
  startClock()
  status("running", "REASONING", "The first content token may take 60–80 seconds. Keep-alives preserve the connection.")
  try {
    const mode = document.querySelector('input[name="mode"]:checked').value
    if (mode === "blocking") {
      const response = await fetch("/api/runs?wait=true", { method: "POST", body: form(), signal: state.abort.signal })
      if (!response.ok) throw new Error(await parseError(response))
      renderResult(await response.json())
      status("done", "RUN COMPLETE", "Evidence, validation and provenance were persisted.")
    } else {
      const response = await fetch("/api/runs", { method: "POST", body: form(), signal: state.abort.signal })
      if (!response.ok) throw new Error(await parseError(response))
      const run = await response.json()
      state.runId = run.run_id
      await consumeEvents(run.events_url, state.abort.signal)
      if (!state.result) {
        const resultResponse = await fetch(run.result_url)
        const record = await resultResponse.json()
        if (record.result) renderResult(record.result)
      }
    }
  } catch (error) {
    if (error.name === "AbortError") status("error", "RUN ABORTED", "The client stopped waiting for this run.")
    else status("error", "RUN FAILED", error.message || String(error))
  } finally {
    stopClock()
    ui.runButton.disabled = !state.file
    ui.runButtonTop.disabled = !state.file
    ui.runButton.textContent = "RUN ANALYSIS"
  }
}

ui.runButton.addEventListener("click", () => state.clock && state.abort ? state.abort.abort() : runAnalysis())
ui.runButtonTop.addEventListener("click", runAnalysis)

async function loadRuns() {
  ui.runsBody.replaceChildren()
  try {
    const payload = await (await fetch("/api/runs?limit=60", { cache: "no-store" })).json()
    if (!payload.runs?.length) {
      const row = make("tr"); const cell = make("td", "", "NO RUNS RECORDED"); cell.colSpan = 5; row.append(cell); ui.runsBody.append(row); return
    }
    payload.runs.forEach((run) => {
      const row = make("tr")
      row.append(make("td", "", run.run_id), make("td", "", run.source_name), make("td", "", run.body_region), make("td", "status-text", run.status), make("td", "", new Date(run.updated_at).toLocaleString()))
      row.addEventListener("click", () => {
        state.runId = run.run_id
        if (run.result) renderResult(run.result)
        setView("trace")
      })
      ui.runsBody.append(row)
    })
  } catch (error) {
    const row = make("tr"); const cell = make("td", "", error.message); cell.colSpan = 5; row.append(cell); ui.runsBody.append(row)
  }
}

function summarizePayload(payload) {
  const text = JSON.stringify(payload)
  return text.length > 220 ? `${text.slice(0, 220)}…` : text
}

async function loadTrace() {
  ui.traceGraph.replaceChildren()
  if (!state.runId) { ui.traceSummary.textContent = "SELECT A COMPLETED RUN"; return }
  try {
    const trace = await (await fetch(`/api/oir/trace/${encodeURIComponent(state.runId)}`, { cache: "no-store" })).json()
    ui.traceSummary.textContent = `${trace.run_id} / ${trace.object_count} OBJECTS / ${trace.edges.length} RELATIONS`
    trace.objects.forEach((object) => {
      const node = make("article", "trace-node")
      const head = make("div", "trace-node-head")
      head.append(make("span", "", object.type.toUpperCase()), make("span", "", object.status.toUpperCase()))
      node.append(head, make("h3", "", object.id), make("p", "", summarizePayload(object.payload)))
      ui.traceGraph.append(node)
    })
  } catch (error) { ui.traceSummary.textContent = `TRACE ERROR / ${error.message}` }
}

async function loadPackages() {
  ui.packageList.replaceChildren()
  try {
    const payload = await (await fetch("/api/packages", { cache: "no-store" })).json()
    payload.packages.forEach((entry) => {
      const item = make("article", "package")
      const title = make("div"); title.append(make("h3", "", entry.manifest.name), make("p", "", entry.manifest.description))
      const identity = make("div", "package-data", `${entry.manifest.id}\nV${entry.manifest.version}\n${entry.manifest.kind}`); identity.style.whiteSpace = "pre-line"
      const metadata = make("div", "package-data", `TRUST / ${entry.manifest.trust_level}\nDEPENDENCIES / ${Object.keys(entry.manifest.dependencies).length}\nPERMISSIONS / ${entry.manifest.permissions.sensitive_data ? "SENSITIVE DATA" : "STANDARD"}`); metadata.style.whiteSpace = "pre-line"
      const toggle = make("button", `package-toggle${entry.enabled ? " enabled" : ""}`, entry.enabled ? "ENABLED" : "DISABLED")
      toggle.addEventListener("click", async () => {
        await fetch(`/api/packages/${encodeURIComponent(entry.manifest.id)}/${entry.enabled ? "disable" : "enable"}`, { method: "POST" })
        loadPackages()
      })
      item.append(title, identity, metadata, toggle)
      ui.packageList.append(item)
    })
  } catch (error) { ui.packageList.append(make("p", "", error.message)) }
}

async function loadPrompts() {
  ui.promptLayers.replaceChildren()
  ui.copyPrompt.disabled = true
  state.finalPrompt = ""
  if (!state.runId) { ui.promptContent.textContent = "SELECT A RUN WITH A PROMPT COMPOSITION."; return }
  try {
    const payload = await (await fetch(`/api/prompts/${encodeURIComponent(state.runId)}`, { cache: "no-store" })).json()
    const composition = payload.compositions?.at(-1)
    if (!composition) { ui.promptContent.textContent = "NO PROMPT COMPOSITION FOUND."; return }
    state.finalPrompt = composition.final_prompt
    ui.promptContent.textContent = composition.final_prompt
    ui.copyPrompt.disabled = false
    composition.layers.forEach((layer, index) => {
      const item = make("button", `prompt-layer${index === 0 ? " active" : ""}`)
      item.append(make("strong", "", `${String(layer.priority).padStart(3, "0")} / ${layer.id}`), make("span", "", `V${layer.version} · ${layer.scope} · ${layer.estimated_tokens} TOKENS · ${layer.trust}`), make("span", "", layer.sha256.slice(0, 24)))
      item.addEventListener("click", () => {
        document.querySelectorAll(".prompt-layer").forEach((node) => node.classList.remove("active")); item.classList.add("active")
        ui.promptContent.textContent = `LAYER TRACE\n\nID: ${layer.id}\nVERSION: ${layer.version}\nSCOPE: ${layer.scope}\nPRIORITY: ${layer.priority}\nTRUST: ${layer.trust}\nTOKENS: ${layer.estimated_tokens}\nSHA256: ${layer.sha256}\n\nFINAL COMPOSITION\n\n${composition.final_prompt}`
      })
      ui.promptLayers.append(item)
    })
  } catch (error) { ui.promptContent.textContent = `PROMPT ERROR / ${error.message}` }
}

byId("refreshRuns").addEventListener("click", loadRuns)
byId("refreshTrace").addEventListener("click", loadTrace)
byId("refreshPackages").addEventListener("click", loadPackages)
ui.copyPrompt.addEventListener("click", async () => { await navigator.clipboard.writeText(state.finalPrompt); toast("FINAL PROMPT COPIED") })

function installWorkerBridge() {
  if (state.workerBridge) return
  const NativeWorker = window.Worker
  function SameOriginWorker(url, options) {
    const absolute = new URL(String(url), location.href)
    if (absolute.origin !== location.origin) {
      const bootstrap = new Blob([`import ${JSON.stringify(absolute.href)};`], { type: "text/javascript" })
      const bootstrapUrl = URL.createObjectURL(bootstrap)
      const worker = new NativeWorker(bootstrapUrl, { ...options, type: "module" })
      setTimeout(() => URL.revokeObjectURL(bootstrapUrl), 30000)
      return worker
    }
    return new NativeWorker(url, options)
  }
  SameOriginWorker.prototype = NativeWorker.prototype
  Object.setPrototypeOf(SameOriginWorker, NativeWorker)
  window.Worker = SameOriginWorker
  state.workerBridge = true
}

async function loadCornerstone() {
  if (state.cornerstoneCore && state.dicomLoader) return
  installWorkerBridge()
  const [coreModule, loaderModule] = await Promise.all([
    import("https://esm.sh/@cornerstonejs/core@5.7.0?target=es2022"),
    import("https://esm.sh/@cornerstonejs/dicom-image-loader@5.7.0?target=es2022"),
  ])
  state.cornerstoneCore = coreModule
  state.dicomLoader = loaderModule.default || loaderModule
  if (coreModule.init && (!coreModule.isCornerstoneInitialized || !coreModule.isCornerstoneInitialized())) await coreModule.init()
  const init = state.dicomLoader.init || loaderModule.init
  if (init) await init({ maxWebWorkers: Math.max(1, Math.min(4, navigator.hardwareConcurrency || 2)) })
  else state.dicomLoader.wadouri?.register?.()
}

function registerBrowserLoader() {
  if (state.loaderRegistered) return
  state.cornerstoneCore.imageLoader.registerImageLoader("jinxi", (imageId) => ({
    promise: new Promise((resolve, reject) => {
      const image = new Image()
      image.onload = () => {
        const canvas = document.createElement("canvas")
        canvas.width = image.naturalWidth; canvas.height = image.naturalHeight
        const context = canvas.getContext("2d", { willReadFrequently: true })
        if (!context) return reject(new Error("Canvas context unavailable"))
        context.drawImage(image, 0, 0)
        const pixels = context.getImageData(0, 0, canvas.width, canvas.height)
        resolve({
          imageId, minPixelValue: 0, maxPixelValue: 255, slope: 1, intercept: 0, windowCenter: 127, windowWidth: 256,
          numComps: 4, color: true, rgba: true, invert: false, columnPixelSpacing: 1, rowPixelSpacing: 1,
          width: canvas.width, height: canvas.height, rows: canvas.height, columns: canvas.width,
          sizeInBytes: pixels.data.byteLength, getPixelData: () => pixels.data, getCanvas: () => canvas, voiLUTFunction: "LINEAR",
        })
      }
      image.onerror = () => reject(new Error("Browser image decode failed"))
      image.src = state.imageSources.get(imageId)
    }), cancelFn() {},
  }))
  state.loaderRegistered = true
}

async function showCornerstone() {
  if (!state.file) return
  ui.cornerstoneViewer.disabled = true
  ui.viewerStage.replaceChildren(make("div", "viewer-empty", "LOADING DICOM TOOLCHAIN…"))
  try {
    await loadCornerstone()
    destroyRenderer()
    let imageId
    if (isDicom(state.file)) {
      const manager = state.dicomLoader.wadouri?.fileManager
      if (!manager) throw new Error("DICOM file manager did not initialize")
      imageId = manager.add(state.file)
    } else {
      registerBrowserLoader()
      if (!state.previewUrl) state.previewUrl = URL.createObjectURL(state.file)
      imageId = `jinxi:${Date.now()}-${Math.random().toString(36).slice(2)}`
      state.imageSources.set(imageId, state.previewUrl)
    }
    ui.viewerStage.replaceChildren()
    const viewport = make("div")
    viewport.id = "cornerstone"
    ui.viewerStage.append(viewport)
    const engineId = `jinxi-engine-${Date.now()}`
    const viewportId = `jinxi-viewport-${Date.now()}`
    state.renderingEngine = new state.cornerstoneCore.RenderingEngine(engineId)
    state.renderingEngine.enableElement({ viewportId, type: state.cornerstoneCore.Enums.ViewportType.STACK, element: viewport })
    const stack = state.renderingEngine.getViewport(viewportId)
    await stack.setStack([imageId])
    stack.render()
    ui.basicViewer.classList.remove("active")
    ui.cornerstoneViewer.classList.add("active")
    ui.viewportMode.textContent = "RENDERER / CORNERSTONE3D"
    ui.viewerStage.append(make("span", "viewer-tag", "STACK / W-L ENABLED"))
  } catch (error) {
    const empty = make("div", "viewer-empty")
    empty.append(make("strong", "", "RENDERER ERROR"), make("span", "", error.message || String(error)))
    ui.viewerStage.replaceChildren(empty)
  } finally { ui.cornerstoneViewer.disabled = false }
}
ui.cornerstoneViewer.addEventListener("click", showCornerstone)

const commands = [
  { label: "New study", hint: "N", run: clearStudy },
  { label: "Run analysis", hint: "R", run: runAnalysis },
  { label: "Open study", hint: "01", run: () => setView("study") },
  { label: "Open run history", hint: "02", run: () => setView("runs") },
  { label: "Open evidence trace", hint: "03", run: () => setView("trace") },
  { label: "Open capabilities", hint: "04", run: () => setView("packages") },
  { label: "Inspect prompt", hint: "05", run: () => setView("prompts") },
  { label: "Open model settings", hint: ",", run: openModelSettings },
  { label: "Toggle paper / film", hint: "T", run: () => ui.themeButton.click() },
  { label: "Copy current run ID", hint: "C", run: async () => { if (state.runId) { await navigator.clipboard.writeText(state.runId); toast("RUN ID COPIED") } } },
]

function renderCommands(query = "") {
  ui.commandList.replaceChildren()
  commands.filter((command) => command.label.toLowerCase().includes(query.toLowerCase())).forEach((command, index) => {
    const button = make("button", `command-item${index === 0 ? " active" : ""}`)
    button.type = "button"
    button.append(make("span", "", command.label), make("kbd", "", command.hint))
    button.addEventListener("click", () => { ui.commandPalette.close(); command.run() })
    ui.commandList.append(button)
  })
}

function openCommands() {
  renderCommands()
  ui.commandPalette.showModal()
  ui.commandInput.value = ""
  requestAnimationFrame(() => ui.commandInput.focus())
}
ui.commandButton.addEventListener("click", openCommands)
ui.commandInput.addEventListener("input", () => renderCommands(ui.commandInput.value))
ui.commandInput.addEventListener("keydown", (event) => {
  if (event.key === "Enter") {
    event.preventDefault()
    ui.commandList.querySelector(".command-item")?.click()
  }
})
document.addEventListener("keydown", (event) => {
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") { event.preventDefault(); openCommands() }
  if (!event.ctrlKey && !event.metaKey && event.key.toLowerCase() === "n" && !["INPUT", "TEXTAREA"].includes(document.activeElement.tagName)) clearStudy()
})

emptyViewer()
