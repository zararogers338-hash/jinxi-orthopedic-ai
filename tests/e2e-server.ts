export {}

const mockPort = 39221
const serverPort = 39222
const database = `./tests/e2e-${crypto.randomUUID()}.sqlite`
const temperatures: number[] = []
const modelIds: string[] = []
const authorizationHeaders: string[] = []
let initialCalls = 0
let repairCalls = 0
let chatCalls = 0

const truncated = '```json\n{"overall_impression":"Two radiographs. The distal cortical margin'
const valid = JSON.stringify({
  overall_impression: "Subtle cortical irregularity at the lateral tibial plateau.",
  findings: [{ finding_id: "f1", body_region: "left knee", finding_type: "suspected fracture", severity: "moderate", confidence: .52, description: "Subtle lateral plateau cortical irregularity without gross displacement.", requires_follow_up: true, epistemic_label: "OBSERVED" }],
  recommendations: ["Specialist review and dedicated orthogonal views."],
  confidence_overall: .52,
})

const mock = Bun.serve({
  hostname: "127.0.0.1",
  port: mockPort,
  async fetch(request) {
    const body = await request.json() as { model?: string; stream?: boolean; temperature?: number; messages?: Array<{ role?: string; content?: unknown }> }
    temperatures.push(Number(body.temperature))
    modelIds.push(String(body.model))
    authorizationHeaders.push(request.headers.get("authorization") ?? "")
    const chat = body.messages?.some((message) => message.role === "system" && typeof message.content === "string" && message.content.includes("JINXI Result Chat")) ?? false
    if (chat) {
      chatCalls += 1
      const answer = "Finding f1 is a stored HYPOTHESIS and still requires specialist review."
      if (body.stream) {
        const frames = [
          { choices: [{ delta: { content: "Finding f1 is a stored " }, finish_reason: null }] },
          { choices: [{ delta: { content: "HYPOTHESIS and still requires specialist review." }, finish_reason: null }] },
          { choices: [{ delta: {}, finish_reason: "stop" }] },
        ].map((frame) => `data: ${JSON.stringify(frame)}\n\n`).join("") + "data: [DONE]\n\n"
        return new Response(frames, { headers: { "Content-Type": "text/event-stream" } })
      }
      return Response.json({ choices: [{ message: { content: answer }, finish_reason: "stop" }], usage: { prompt_tokens: 80, completion_tokens: 16 } })
    }
    const repair = body.messages?.some((message) => message.role === "assistant") ?? false
    if (repair) {
      repairCalls += 1
      return Response.json({ choices: [{ message: { content: `result follows\n\`\`\`json\n${valid}\n\`\`\`` }, finish_reason: "stop" }], usage: { prompt_tokens: 40, completion_tokens: 80 } })
    }
    initialCalls += 1
    if (body.stream) {
      const frames = [
        { choices: [{ delta: { reasoning_content: "private" }, finish_reason: null }] },
        { choices: [{ delta: { content: truncated }, finish_reason: null }] },
        { choices: [{ delta: {}, finish_reason: "length" }] },
      ].map((frame) => `data: ${JSON.stringify(frame)}\n\n`).join("") + "data: [DONE]\n\n"
      return new Response(frames, { headers: { "Content-Type": "text/event-stream" } })
    }
    return Response.json({ choices: [{ message: { content: truncated }, finish_reason: "length" }], usage: { prompt_tokens: 20, completion_tokens: 8192 } })
  },
})

process.env.PORT = String(serverPort)
process.env.HOST = "127.0.0.1"
process.env.KIMI_API_KEY = "fixture-key"
process.env.KIMI_BASE_URL = `http://127.0.0.1:${mockPort}/coding/v1`
process.env.JINXI_DB_PATH = database

const serverModule = await import(`../src/http/server.ts?e2e=${Date.now()}`)
const server = await serverModule.createJinxiServer()
const base = `http://127.0.0.1:${serverPort}`

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message)
}

function form(outputLanguage?: string): FormData {
  const bytes = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64")
  const value = new FormData()
  value.append("image", new File([bytes], "knee.png", { type: "image/png" }))
  value.append("body_region", "knee")
  value.append("analysis_targets", "fracture, alignment")
  value.append("clinical_context", "fall with knee pain")
  if (outputLanguage) value.append("output_language", outputLanguage)
  return value
}

function sseResult(text: string): any {
  const block = text.split("\n\n").find((item) => item.startsWith("event: run.result"))
  assert(block, "run.result SSE block missing")
  const data = block.split("\n").filter((line) => line.startsWith("data:")).map((line) => line.slice(5).trimStart()).join("\n")
  return JSON.parse(data)
}

try {
  const health = await (await fetch(`${base}/api/health`)).json() as any
  assert(health.ok && health.api_key_configured, "health did not report configured model")
  const initialSettings = await (await fetch(`${base}/api/settings/model`)).json() as any
  assert(initialSettings.api_key_configured && initialSettings.api_key_source === "environment", "environment model settings were not loaded")
  assert(!("api_key" in initialSettings) && !("apiKey" in initialSettings), "settings endpoint exposed the API key")
  const savedSettingsResponse = await fetch(`${base}/api/settings/model`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ base_url: `http://127.0.0.1:${mockPort}/coding/v1/`, model: "fixture-vision-selected", api_key: "fixture-key-2" }),
  })
  assert(savedSettingsResponse.status === 200, `settings update returned ${savedSettingsResponse.status}`)
  const savedSettings = await savedSettingsResponse.json() as any
  assert(savedSettings.model === "fixture-vision-selected" && savedSettings.api_key_source === "saved", "settings override was not applied")
  assert(!("api_key" in savedSettings), "saved settings response exposed the API key")
  const updatedHealth = await (await fetch(`${base}/api/health`)).json() as any
  assert(updatedHealth.model.model === "fixture-vision-selected" && updatedHealth.api_key_configured, "health did not follow the selected model")
  const html = await (await fetch(base)).text()
  const css = await (await fetch(`${base}/styles.css`)).text()
  const js = await (await fetch(`${base}/app.js`)).text()
  const i18n = await (await fetch(`${base}/i18n.js`)).text()
  assert(html.includes("Orthopedic study") && html.includes("Prompt inspector") && html.includes("Model settings") && html.includes("chatDrawer") && html.includes("languageButton"), "workbench HTML is incomplete")
  assert(css.includes("--bg: #f7f7f5") && css.includes(".theme-glyph") && css.includes(".settings-drawer") && css.includes(".chat-drawer") && !css.includes("box-shadow:"), "Ollama-minimal design rules are not present")
  assert(js.includes("@cornerstonejs/core") && js.includes("constrainResult") && js.includes("/api/settings/model") && js.includes("consumeChatEvents"), "viewer/client settings, chat, or constraint code is missing")
  assert(i18n.includes('"zh-CN"') && i18n.includes("chat.open") && i18n.includes("study.title"), "bilingual dictionary is incomplete")

  const blockingResponse = await fetch(`${base}/api/runs?wait=true`, { method: "POST", body: form() })
  assert(blockingResponse.status === 200, `blocking returned ${blockingResponse.status}`)
  const blocking = await blockingResponse.json() as any
  assert(blocking.output_validation.status === "repaired", "blocking truncation was not repaired")
  assert(blocking.findings[0].epistemic_label === "HYPOTHESIS", "blocking constitutional constraint failed")
  assert(blocking.human_review_required === true, "human review constraint failed")

  const createResponse = await fetch(`${base}/api/runs`, { method: "POST", body: form("zh-CN") })
  assert(createResponse.status === 202, `stream create returned ${createResponse.status}`)
  const created = await createResponse.json() as any
  assert(created.run_id && created.upload_id === created.run_id, "run handles are incomplete")
  const stream = await (await fetch(`${base}${created.events_url}`)).text()
  assert(stream.includes("event: model.token"), "content token event missing")
  assert(stream.includes("event: model.repairing"), "repair phase event missing")
  assert(stream.includes("event: done"), "done event missing")
  const streamed = sseResult(stream)
  assert(streamed.output_validation.status === "repaired", "stream truncation was not repaired")
  assert(streamed.findings[0].epistemic_label === "HYPOTHESIS", "stream constitutional constraint failed")
  assert(streamed.output_language === "zh-CN", "selected output language was not persisted")

  const chatResponse = await fetch(`${base}/api/runs/${encodeURIComponent(created.run_id)}/chat`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "text/event-stream" },
    body: JSON.stringify({ content: "Explain f1", language: "en" }),
  })
  assert(chatResponse.status === 200, `chat returned ${chatResponse.status}`)
  const chatStream = await chatResponse.text()
  assert(chatStream.includes("event: chat.user") && chatStream.includes("event: chat.token") && chatStream.includes("event: chat.message") && chatStream.includes("event: done"), "chat SSE lifecycle is incomplete")
  assert(chatStream.includes("Finding f1") && chatStream.includes("HYPOTHESIS"), "chat was not grounded in the stored result")
  const chatHistory = await (await fetch(`${base}/api/runs/${encodeURIComponent(created.run_id)}/chat`)).json() as any
  assert(chatHistory.messages.length === 2 && chatHistory.messages[0].role === "user" && chatHistory.messages[1].role === "assistant", "chat history was not persisted")
  const unchangedRun = await (await fetch(`${base}/api/runs/${encodeURIComponent(created.run_id)}`)).json() as any
  assert(unchangedRun.result.findings[0].finding_id === "f1" && !("messages" in unchangedRun.result), "chat mutated the original run result")
  const clearedChat = await (await fetch(`${base}/api/runs/${encodeURIComponent(created.run_id)}/chat`, { method: "DELETE" })).json() as any
  assert(clearedChat.cleared === 2, "chat history was not cleared independently")

  const trace = await (await fetch(`${base}${created.trace_url}`)).json() as any
  const types = new Set(trace.objects.map((object: any) => object.type))
  for (const type of ["Task", "Step", "Artifact", "MedicalStudy", "ModelResult", "ValidationResult", "Evidence", "MedicalFinding", "Claim", "Provenance", "Report"]) assert(types.has(type), `OIR type missing: ${type}`)
  assert(!JSON.stringify(trace).includes("distal cortical margin"), "raw model output leaked into OIR")

  const prompts = await (await fetch(`${base}/api/prompts/${encodeURIComponent(created.run_id)}`)).json() as any
  assert(prompts.compositions.length === 2, `expected initial+repair prompt compositions, got ${prompts.compositions.length}`)
  assert(prompts.compositions[1].layers.length === 4, "repair prompt layer trace is incomplete")
  const packages = await (await fetch(`${base}/api/packages`)).json() as any
  assert(packages.packages.length === 4, "package registry is incomplete")
  assert(packages.packages.find((entry: any) => entry.manifest.id === "claw-compat")?.enabled === false, "Claw compatibility package should be opt-in")
  assert(packages.packages.filter((entry: any) => entry.manifest.id !== "claw-compat").every((entry: any) => entry.enabled), "default runtime packages are not enabled")

  assert(initialCalls === 2 && repairCalls === 2 && chatCalls === 1, `unexpected model call counts ${initialCalls}/${repairCalls}/${chatCalls}`)
  assert(temperatures.every((value) => value === 1), "Kimi temperature invariant failed")
  assert(modelIds.every((value) => value === "fixture-vision-selected"), "selected model was not used upstream")
  assert(authorizationHeaders.every((value) => value === "Bearer fixture-key-2"), "saved API key was not used upstream")
  const resetSettings = await (await fetch(`${base}/api/settings/model`, { method: "DELETE" })).json() as any
  assert(resetSettings.model === "kimi-for-coding" && resetSettings.api_key_source === "environment", "settings reset did not restore environment defaults")
  console.log(JSON.stringify({
    health: { status: 200, packages: health.packages },
    ui: { html: true, css: "ollama-minimal", theme_toggle: true, language_toggle: true, settings_drawer: true, chat_drawer: true, client_constraints: true, cornerstone: true },
    settings: { selected_model: savedSettings.model, key_exposed: false, reset_source: resetSettings.api_key_source },
    blocking: { validation: blocking.output_validation.status, label: blocking.findings[0].epistemic_label },
    streaming: { token: true, repairing: true, result: true, done: true, validation: streamed.output_validation.status },
    chat: { calls: chatCalls, persisted: true, grounded: true, cleared: true },
    oir: { objects: trace.object_count, types: [...types].sort() },
    prompts: { compositions: prompts.compositions.length, repair_layers: prompts.compositions[1].layers.length },
    upstream: { initial_calls: initialCalls, repair_calls: repairCalls, temperature: [...new Set(temperatures)] },
  }, null, 2))
} finally {
  server.stop(true)
  mock.stop(true)
  serverModule.runtimeState.store.close()
  await Bun.file(database).delete().catch(() => undefined)
  await Bun.file(`${database}-wal`).delete().catch(() => undefined)
  await Bun.file(`${database}-shm`).delete().catch(() => undefined)
}
