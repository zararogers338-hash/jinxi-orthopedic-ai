import type { VisionImage } from "../jinxi/contracts.ts"

export interface ModelCapabilities {
  provider: string
  model: string
  context_tokens: number
  modalities: Array<"text" | "image">
  tool_calls: boolean
  structured_output: boolean
  streaming: boolean
  reasoning: boolean
  embedding: boolean
  local: boolean
  latency_hint_ms: number
}

export interface ModelMessage {
  role: "user" | "assistant"
  content: string
}

export interface ModelRequest {
  system: string
  messages: ModelMessage[]
  images: VisionImage[]
  max_tokens?: number
}

export interface GenerateResult {
  content: string
  tokens_in: number
  tokens_out: number
  cost_usd: number
  stop_reason: "end_turn" | "max_tokens" | "other"
  raw_finish_reason: string
  model_id: string
}

export type ModelStreamEvent =
  | { type: "content"; token: string }
  | { type: "finish"; stop_reason: GenerateResult["stop_reason"]; raw_finish_reason: string }

export interface ModelAdapter {
  readonly id: string
  capabilities(): ModelCapabilities
  generate(request: ModelRequest, signal?: AbortSignal): Promise<GenerateResult>
  stream(request: ModelRequest, signal?: AbortSignal): AsyncGenerator<ModelStreamEvent>
  estimateCost(inputTokens: number, outputTokens: number): number
}
