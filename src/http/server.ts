import { basename, extname, join } from "node:path"
import { config } from "../config.ts"
import type { ChatLanguage, FailureRecord, RunRecord } from "../core/contracts.ts"
import { LocalPackageRegistry } from "../core/packages.ts"
import { PromptRegistry } from "../core/prompts.ts"
import { OIRStore, makeOIR } from "../core/store.ts"
import { ModelSettings } from "../core/settings.ts"
import { AppError, jsonResponse, normalizeRunId, sha256 } from "../core/utils.ts"
import { KimiVisionAdapter } from "../adapters/kimi.ts"
import { runJinxiAnalysis } from "../jinxi/analysis.ts"
import type { AnalysisInput, SupportedMime } from "../jinxi/contracts.ts"
import { buildResultChatRequest, normalizeLanguage } from "../jinxi/chat.ts"

interface UploadSlot {
  input: AnalysisInput
  createdAt: number
}

const store = new OIRStore()
const packages = new LocalPackageRegistry(store)
const prompts = new PromptRegistry(packages, store)
const modelSettings = new ModelSettings(store)
const model = new KimiVisionAdapter(() => modelSettings.connection())
const uploads = new Map<string, UploadSlot>()
const active = new Map<string, Promise<unknown>>()
const activeChats = new Set<string>()

function mime(file: File): SupportedMime {
  const type = file.type.toLowerCase().split(";")[0] ?? ""
  const extension = extname(file.name).toLowerCase()
  if ([".dcm", ".dicom"].includes(extension) || ["application/dicom", "image/dicom"].includes(type)) return "image/dicom"
  if ([".jpg", ".jpeg"].includes(extension) || type === "image/jpeg") return "image/jpeg"
  if (extension === ".png" || type === "image/png") return "image/png"
  if (extension === ".webp" || type === "image/webp") return "image/webp"
  throw new AppError(415, "IMAGE_TYPE_UNSUPPORTED", "Supported uploads: JPEG, PNG, WebP, DICOM")
}

function text(form: FormData, key: string, fallback = ""): string {
  const value = form.get(key)
  return value === null ? fallback : String(value).trim().slice(0, 6000)
}

function targets(form: FormData): string[] {
  const raw = text(form, "analysis_targets", "general orthopedic assessment")
  if (raw.startsWith("[")) {
    try {
      const parsed = JSON.parse(raw)
      if (Array.isArray(parsed)) return parsed.map(String).map((item) => item.trim()).filter(Boolean).slice(0, 20)
    } catch {}
  }
  return raw.split(",").map((item) => item.trim()).filter(Boolean).slice(0, 20)
}

async function inputFromRequest(request: Request): Promise<AnalysisInput> {
  const type = request.headers.get("content-type") ?? ""
  if (!type.toLowerCase().startsWith("multipart/form-data")) throw new AppError(400, "IMAGE_INVALID", "Expected multipart/form-data")
  const form = await request.formData()
  const file = form.get("image")
  if (!(file instanceof File)) throw new AppError(400, "IMAGE_INVALID", "multipart field 'image' is required")
  if (!file.size) throw new AppError(400, "IMAGE_INVALID", "Uploaded image is empty")
  if (file.size > config.maxUploadBytes) throw new AppError(413, "IMAGE_INVALID", `Image exceeds ${config.maxUploadBytes / 1024 / 1024} MB`)
  const bytes = new Uint8Array(await file.arrayBuffer())
  return {
    run_id: normalizeRunId(text(form, "run_id") || undefined),
    bytes,
    mime_type: mime(file),
    source_name: basename(file.name).slice(0, 180) || "study",
    clinical_context: text(form, "clinical_context"),
    analysis_targets: targets(form),
    body_region: text(form, "body_region", "orthopedic") || "orthopedic",
    output_language: normalizeLanguage(text(form, "output_language", "en")),
  }
}

function begin(input: AnalysisInput): void {
  const now = Date.now()
  const run: RunRecord = {
    run_id: input.run_id,
    status: "pending",
    source_name: input.source_name,
    source_mime: input.mime_type,
    source_sha256: sha256(input.bytes),
    body_region: input.body_region,
    created_at: now,
    updated_at: now,
  }
  store.beginRun(run)
  store.appendEvent(input.run_id, "run.created", { run_id: input.run_id, source_name: input.source_name, body_region: input.body_region })
}

function failure(runId: string, error: unknown): FailureRecord {
  const message = error instanceof Error ? error.message : String(error)
  const code = message.split(":")[0] as FailureRecord["code"]
  const known = new Set(["MODEL_TIMEOUT", "MODEL_REFUSAL", "MODEL_UNAVAILABLE", "OUTPUT_SCHEMA_INVALID", "TOOL_FAILURE", "TOOL_TIMEOUT", "DEPENDENCY_MISSING", "VALIDATION_FAILED", "EVIDENCE_INSUFFICIENT", "CONTEXT_OVERFLOW", "BUDGET_EXHAUSTED", "PERMISSION_DENIED", "HUMAN_REQUIRED", "CONFLICT_UNRESOLVED", "IMAGE_INVALID", "IMAGE_TYPE_UNSUPPORTED", "DICOM_PARSE_FAILED"])
  const record: FailureRecord = {
    code: known.has(code) ? code : "INTERNAL_ERROR",
    message,
    retryable: ["MODEL_TIMEOUT", "MODEL_UNAVAILABLE", "OUTPUT_SCHEMA_INVALID"].includes(code),
    strategy: code === "OUTPUT_SCHEMA_INVALID" ? "human" : "abort",
  }
  store.updateRun(runId, "failed", undefined, record)
  store.appendEvent(runId, "run.error", record)
  store.putObject(makeOIR({ type: "Failure", run_id: runId, status: "failed", payload: record as unknown as Record<string, unknown> }))
  return record
}

async function execute(input: AnalysisInput, streaming: boolean, emit?: (event: string, data: unknown) => void, signal?: AbortSignal) {
  store.updateRun(input.run_id, "running")
  try {
    return await runJinxiAnalysis(input, { store, prompts, model }, { streaming, emit, signal })
  } catch (error) {
    throw failure(input.run_id, error)
  } finally {
    uploads.delete(input.run_id)
    active.delete(input.run_id)
  }
}

const encoder = new TextEncoder()
function sse(event: string, data: unknown): Uint8Array {
  const value = typeof data === "string" ? data : JSON.stringify(data)
  const lines = value.split(/\r?\n/).map((line) => `data: ${line}\n`).join("")
  return encoder.encode(`event: ${event}\n${lines}\n`)
}

function completedRun(runId: string): RunRecord {
  const run = store.getRun(runId)
  if (!run) throw new AppError(404, "EVIDENCE_INSUFFICIENT", `Run not found: ${runId}`)
  if (!run.result || !["completed", "needs_review"].includes(run.status)) {
    throw new AppError(409, "EVIDENCE_INSUFFICIENT", "Result chat is available only after the analysis has completed.")
  }
  return run
}

async function chatPayload(request: Request): Promise<{ content: string; language: ChatLanguage }> {
  const contentType = request.headers.get("content-type")?.toLowerCase() ?? ""
  if (!contentType.startsWith("application/json")) throw new AppError(415, "VALIDATION_FAILED", "Expected application/json")
  const payload = await request.json() as Record<string, unknown>
  const content = String(payload.content ?? "").trim()
  if (!content || content.length > 2000) throw new AppError(400, "VALIDATION_FAILED", "Chat message must contain 1-2000 characters.")
  return { content, language: normalizeLanguage(payload.language, "en") }
}

function chatStream(run: RunRecord, content: string, language: ChatLanguage, signal: AbortSignal): Response {
  const body = new ReadableStream<Uint8Array>({
    async start(controller) {
      const send = (event: string, data: unknown) => {
        try { controller.enqueue(sse(event, data)) } catch {}
      }
      try {
        const userMessage = store.appendChatMessage({ run_id: run.run_id, role: "user", content, language })
        send("chat.user", userMessage)
        const history = store.chatThread(run.run_id, 12).messages
        const request = buildResultChatRequest(run, history, language)
        let responseContent = ""
        let modelId = model.capabilities().model
        for await (const event of model.stream(request, signal)) {
          if (event.type === "content") {
            responseContent += event.token
            send("chat.token", { token: event.token })
          } else {
            modelId = model.capabilities().model
          }
        }
        const clean = responseContent.trim()
        if (!clean) throw new Error("MODEL_UNAVAILABLE: chat model returned no content")
        const assistantMessage = store.appendChatMessage({ run_id: run.run_id, role: "assistant", content: clean, language, model_id: modelId })
        send("chat.message", assistantMessage)
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        send("chat.error", { error: message.split(":")[0] || "INTERNAL_ERROR", message })
      } finally {
        activeChats.delete(run.run_id)
        send("done", "")
        try { controller.close() } catch {}
      }
    },
  })
  return new Response(body, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
      "X-Content-Type-Options": "nosniff",
    },
  })
}

async function createChat(request: Request, runId: string): Promise<Response> {
  const run = completedRun(runId)
  if (!modelSettings.publicView().api_key_configured) throw new AppError(503, "MODEL_UNAVAILABLE", "API key is not configured. Open Model settings before using Result Chat.")
  if (activeChats.has(runId)) throw new AppError(409, "CONFLICT_UNRESOLVED", "A chat response is already running for this result.")
  const input = await chatPayload(request)
  activeChats.add(runId)
  if (request.headers.get("accept")?.includes("text/event-stream")) return chatStream(run, input.content, input.language, request.signal)
  try {
    const userMessage = store.appendChatMessage({ run_id: runId, role: "user", content: input.content, language: input.language })
    const history = store.chatThread(runId, 12).messages
    const generated = await model.generate(buildResultChatRequest(run, history, input.language), request.signal)
    const content = generated.content.trim()
    if (!content) throw new Error("MODEL_UNAVAILABLE: chat model returned no content")
    const message = store.appendChatMessage({ run_id: runId, role: "assistant", content, language: input.language, model_id: generated.model_id })
    return jsonResponse({ run_id: runId, user_message: userMessage, message })
  } finally {
    activeChats.delete(runId)
  }
}

function eventStream(runId: string): Response {
  const existing = store.getRun(runId)
  if (!existing) return jsonResponse({ error: "RUN_NOT_FOUND", run_id: runId }, 404)
  const slot = uploads.get(runId)
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      let closed = false
      const send = (event: string, data: unknown) => {
        if (closed) return
        try { controller.enqueue(sse(event, data)) } catch { closed = true }
      }
      const keepAlive = setInterval(() => {
        if (!closed) {
          try { controller.enqueue(encoder.encode(`: keepalive ${Date.now()}\n\n`)) } catch { closed = true }
        }
      }, 15_000)
      ;(keepAlive as unknown as { unref?: () => void }).unref?.()

      const finish = () => {
        clearInterval(keepAlive)
        if (!closed) {
          send("done", "")
          try { controller.close() } catch {}
        }
        closed = true
      }

      if (existing.status === "completed" || existing.status === "needs_review") {
        for (const event of store.events(runId)) send(event.event, event.data)
        if (existing.result) send("run.result", existing.result)
        finish()
        return
      }
      if (!slot) {
        send("run.error", { code: "EVIDENCE_INSUFFICIENT", message: "Upload expired before execution." })
        finish()
        return
      }
      if (active.has(runId)) {
        send("run.status", { run_id: runId, status: "running", message: "Run is active in another stream; reconnect to the result endpoint." })
        finish()
        return
      }
      const promise = execute(slot.input, true, send).catch((error) => send("run.error", error)).finally(finish)
      active.set(runId, promise)
    },
  })
  return new Response(body, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
      "X-Content-Type-Options": "nosniff",
    },
  })
}

async function createRun(request: Request, wait: boolean): Promise<Response> {
  const input = await inputFromRequest(request)
  begin(input)
  if (wait) return jsonResponse(await execute(input, false, undefined, request.signal))
  uploads.set(input.run_id, { input, createdAt: Date.now() })
  return jsonResponse({
    run_id: input.run_id,
    upload_id: input.run_id,
    status: "pending",
    events_url: `/api/runs/${encodeURIComponent(input.run_id)}/events`,
    result_url: `/api/runs/${encodeURIComponent(input.run_id)}`,
    trace_url: `/api/oir/trace/${encodeURIComponent(input.run_id)}`,
    chat_url: `/api/runs/${encodeURIComponent(input.run_id)}/chat`,
  }, 202)
}

function staticResponse(name: "index.html" | "styles.css" | "app.js" | "i18n.js"): Response {
  const file = Bun.file(join(config.webPath, name))
  const type = name.endsWith(".html") ? "text/html; charset=utf-8" : name.endsWith(".css") ? "text/css; charset=utf-8" : "text/javascript; charset=utf-8"
  return new Response(file, { headers: { "Content-Type": type, "Cache-Control": "no-cache", "X-Content-Type-Options": "nosniff" } })
}

async function handler(request: Request): Promise<Response> {
  const url = new URL(request.url)
  try {
    if (request.method === "GET" && url.pathname === "/") return await staticResponse("index.html")
    if (request.method === "GET" && url.pathname === "/styles.css") return await staticResponse("styles.css")
    if (request.method === "GET" && url.pathname === "/app.js") return await staticResponse("app.js")
    if (request.method === "GET" && url.pathname === "/i18n.js") return await staticResponse("i18n.js")
    if (request.method === "GET" && ["/health", "/api/health"].includes(url.pathname)) return jsonResponse({
      ok: true, service: "jinxi-orthopedic-ai", version: config.version,
      model: model.capabilities(), api_key_configured: modelSettings.publicView().api_key_configured,
      database: config.databasePath, packages: packages.states().length,
    })
    if (request.method === "GET" && url.pathname === "/api/settings/model") return jsonResponse(modelSettings.publicView())
    if (request.method === "PUT" && url.pathname === "/api/settings/model") {
      const contentType = request.headers.get("content-type")?.toLowerCase() ?? ""
      if (!contentType.startsWith("application/json")) throw new AppError(415, "VALIDATION_FAILED", "Expected application/json")
      return jsonResponse(modelSettings.update(await request.json()))
    }
    if (request.method === "DELETE" && url.pathname === "/api/settings/model") return jsonResponse(modelSettings.reset())
    if (request.method === "POST" && url.pathname === "/api/runs") return await createRun(request, url.searchParams.get("wait") === "true")
    if (request.method === "POST" && url.pathname === "/analyze") return await createRun(request, true)
    if (request.method === "POST" && url.pathname === "/upload") return await createRun(request, false)
    if (request.method === "GET" && url.pathname === "/api/runs") return jsonResponse({ runs: store.listRuns(Number(url.searchParams.get("limit") || 30)) })

    const eventMatch = url.pathname.match(/^\/api\/runs\/([^/]+)\/events$/)
    if (request.method === "GET" && eventMatch?.[1]) return eventStream(decodeURIComponent(eventMatch[1]))
    if (request.method === "GET" && url.pathname === "/analyze/stream") {
      const runId = url.searchParams.get("upload_id") || url.searchParams.get("run_id")
      return runId ? eventStream(runId) : jsonResponse({ error: "RUN_ID_REQUIRED" }, 400)
    }
    const chatMatch = url.pathname.match(/^\/api\/runs\/([^/]+)\/chat$/)
    if (chatMatch?.[1]) {
      const runId = decodeURIComponent(chatMatch[1])
      if (request.method === "GET") {
        completedRun(runId)
        return jsonResponse(store.chatThread(runId))
      }
      if (request.method === "POST") return await createChat(request, runId)
      if (request.method === "DELETE") {
        completedRun(runId)
        if (activeChats.has(runId)) throw new AppError(409, "CONFLICT_UNRESOLVED", "Cannot clear chat while a response is running.")
        return jsonResponse({ run_id: runId, cleared: store.clearChat(runId) })
      }
    }
    const runMatch = url.pathname.match(/^\/api\/runs\/([^/]+)$/)
    if (request.method === "GET" && runMatch?.[1]) {
      const run = store.getRun(decodeURIComponent(runMatch[1]))
      return run ? jsonResponse(run) : jsonResponse({ error: "RUN_NOT_FOUND" }, 404)
    }
    const traceMatch = url.pathname.match(/^\/(?:api\/)?oir\/trace\/([^/]+)$/)
    if (request.method === "GET" && traceMatch?.[1]) return jsonResponse(store.trace(decodeURIComponent(traceMatch[1])))
    const promptMatch = url.pathname.match(/^\/api\/prompts\/([^/]+)$/)
    if (request.method === "GET" && promptMatch?.[1]) return jsonResponse({ run_id: decodeURIComponent(promptMatch[1]), compositions: store.prompts(decodeURIComponent(promptMatch[1])) })
    if (request.method === "GET" && url.pathname === "/api/packages") return jsonResponse({ packages: packages.states() })
    const packageMatch = url.pathname.match(/^\/api\/packages\/([^/]+)\/(enable|disable)$/)
    if (request.method === "POST" && packageMatch?.[1] && packageMatch[2]) {
      const enabled = packageMatch[2] === "enable"
      return jsonResponse({ id: packageMatch[1], enabled, updated: packages.enable(packageMatch[1], enabled) })
    }
    if (request.method === "GET" && url.pathname === "/favicon.ico") return new Response(null, { status: 204 })
    return jsonResponse({ error: "NOT_FOUND", path: url.pathname }, 404)
  } catch (error) {
    if (error instanceof AppError) return jsonResponse({ error: error.code, message: error.message, details: error.details }, error.status)
    const record = error as Partial<FailureRecord>
    return jsonResponse({ error: record.code ?? "INTERNAL_ERROR", message: record.message ?? String(error) }, 500)
  }
}

export async function createJinxiServer() {
  await packages.refresh()
  await prompts.refresh()
  const timer = setInterval(() => {
    const cutoff = Date.now() - config.uploadTtlMs
    for (const [id, slot] of uploads) if (slot.createdAt < cutoff && !active.has(id)) uploads.delete(id)
  }, 60_000)
  ;(timer as unknown as { unref?: () => void }).unref?.()
  return Bun.serve({
    hostname: config.host,
    port: config.port,
    idleTimeout: 255,
    maxRequestBodySize: config.maxUploadBytes + 2 * 1024 * 1024,
    fetch: handler,
  })
}

export const runtimeState = { store, packages, prompts, model, modelSettings }
