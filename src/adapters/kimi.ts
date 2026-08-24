import { config } from "../config.ts"
import type { ModelConnection } from "../core/settings.ts"
import type { GenerateResult, ModelAdapter, ModelCapabilities, ModelRequest, ModelStreamEvent } from "../core/model.ts"

function stopReason(value: string): GenerateResult["stop_reason"] {
  return value === "stop" ? "end_turn" : value === "length" ? "max_tokens" : "other"
}

function body(request: ModelRequest, stream: boolean, connection: ModelConnection): Record<string, unknown> {
  let lastUserIndex = -1
  for (let index = request.messages.length - 1; index >= 0; index -= 1) {
    if (request.messages[index]?.role === "user") { lastUserIndex = index; break }
  }
  const conversation = request.messages.map((message, index) => {
    if (index !== lastUserIndex || !request.images.length) return { role: message.role, content: message.content }
    return {
      role: "user",
      content: [
        ...request.images.map((image) => ({ type: "image_url", image_url: { url: `data:${image.mime_type};base64,${image.data}` } })),
        { type: "text", text: message.content },
      ],
    }
  })
  return {
    model: connection.model,
    temperature: 1,
    max_tokens: request.max_tokens ?? connection.maxTokens,
    stream,
    messages: [
      { role: "system", content: request.system },
      ...(conversation.length ? conversation : [{ role: "user", content: "Analyze this image." }]),
    ],
  }
}

function defaultConnection(): ModelConnection {
  return { baseUrl: config.kimiBaseUrl, model: config.kimiModel, apiKey: config.kimiApiKey, maxTokens: config.kimiMaxTokens }
}

function requireConfiguration(connection: ModelConnection): void {
  if (!connection.apiKey) throw new Error("MODEL_UNAVAILABLE: API key is not configured")
}

export class KimiVisionAdapter implements ModelAdapter {
  readonly id = "model.kimi.vision"

  constructor(private readonly resolveConnection: () => ModelConnection = defaultConnection) {}

  capabilities(): ModelCapabilities {
    const connection = this.resolveConnection()
    return {
      provider: "openai-compatible",
      model: connection.model,
      context_tokens: 128_000,
      modalities: ["text", "image"],
      tool_calls: false,
      structured_output: false,
      streaming: true,
      reasoning: true,
      embedding: false,
      local: false,
      latency_hint_ms: 80_000,
    }
  }

  async generate(request: ModelRequest, signal?: AbortSignal): Promise<GenerateResult> {
    const connection = this.resolveConnection()
    requireConfiguration(connection)
    const response = await fetch(`${connection.baseUrl}/chat/completions`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${connection.apiKey}` },
      body: JSON.stringify(body(request, false, connection)),
      signal,
    })
    if (!response.ok) throw new Error(`MODEL_UNAVAILABLE: HTTP ${response.status} ${(await response.text()).slice(0, 800)}`)
    const payload = await response.json() as {
      choices?: Array<{ message?: { content?: string }; finish_reason?: string }>
      usage?: { prompt_tokens?: number; completion_tokens?: number }
    }
    const finish = payload.choices?.[0]?.finish_reason ?? "other"
    return {
      content: payload.choices?.[0]?.message?.content ?? "",
      tokens_in: payload.usage?.prompt_tokens ?? 0,
      tokens_out: payload.usage?.completion_tokens ?? 0,
      cost_usd: 0,
      stop_reason: stopReason(finish),
      raw_finish_reason: finish,
      model_id: connection.model,
    }
  }

  async *stream(request: ModelRequest, signal?: AbortSignal): AsyncGenerator<ModelStreamEvent> {
    const connection = this.resolveConnection()
    requireConfiguration(connection)
    const response = await fetch(`${connection.baseUrl}/chat/completions`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${connection.apiKey}` },
      body: JSON.stringify(body(request, true, connection)),
      signal,
    })
    if (!response.ok) throw new Error(`MODEL_UNAVAILABLE: HTTP ${response.status} ${(await response.text()).slice(0, 800)}`)
    if (!response.body) throw new Error("MODEL_UNAVAILABLE: stream has no body")
    const reader = response.body.getReader()
    const decoder = new TextDecoder()
    let buffer = ""
    let finished = false
    try {
      while (true) {
        const part = await reader.read()
        if (part.done) break
        buffer += decoder.decode(part.value, { stream: true })
        const lines = buffer.split(/\r?\n/)
        buffer = lines.pop() ?? ""
        for (const line of lines) {
          if (!line.startsWith("data:")) continue
          const raw = line.slice(5).trimStart()
          if (raw.trim() === "[DONE]") continue
          try {
            const chunk = JSON.parse(raw) as { choices?: Array<{ delta?: { content?: string; reasoning_content?: string }; finish_reason?: string | null }> }
            const choice = chunk.choices?.[0]
            if (choice?.delta?.content) yield { type: "content", token: choice.delta.content }
            if (choice?.finish_reason) {
              finished = true
              yield { type: "finish", stop_reason: stopReason(choice.finish_reason), raw_finish_reason: choice.finish_reason }
            }
          } catch {
            // Upstream reasoning records and malformed SSE records do not terminate content streaming.
          }
        }
      }
      if (!finished) yield { type: "finish", stop_reason: "other", raw_finish_reason: "connection_closed" }
    } finally {
      await reader.cancel().catch(() => undefined)
    }
  }

  estimateCost(): number {
    return 0
  }
}
