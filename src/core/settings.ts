import { config } from "../config.ts"
import type { OIRStore } from "./store.ts"
import { AppError, isRecord } from "./utils.ts"

const MODEL_CONNECTION_KEY = "model.connection"

interface PersistedModelConnection {
  base_url: string
  model: string
  api_key?: string
}

export interface ModelConnection {
  baseUrl: string
  model: string
  apiKey: string
  maxTokens: number
}

export interface PublicModelSettings {
  provider: "openai-compatible"
  base_url: string
  model: string
  api_key_configured: boolean
  api_key_source: "saved" | "environment" | "missing"
  updated_at: number | null
}

function normalizeBaseUrl(value: unknown): string {
  const raw = String(value ?? "").trim()
  if (!raw || raw.length > 2048) throw new AppError(400, "VALIDATION_FAILED", "API base URL is required and must be shorter than 2048 characters")
  let parsed: URL
  try { parsed = new URL(raw) } catch { throw new AppError(400, "VALIDATION_FAILED", "API base URL must be a valid absolute URL") }
  if (!["http:", "https:"].includes(parsed.protocol)) throw new AppError(400, "VALIDATION_FAILED", "API base URL must use http or https")
  if (parsed.username || parsed.password) throw new AppError(400, "VALIDATION_FAILED", "Credentials must be entered in the API key field, not embedded in the URL")
  parsed.hash = ""
  parsed.search = ""
  return parsed.toString().replace(/\/+$/, "")
}

function normalizeModel(value: unknown): string {
  const model = String(value ?? "").trim()
  if (!/^[A-Za-z0-9][A-Za-z0-9._:/@-]{0,127}$/.test(model)) {
    throw new AppError(400, "VALIDATION_FAILED", "Model ID must be 1-128 characters and use letters, numbers, dot, dash, underscore, slash, colon or @")
  }
  return model
}

function normalizeApiKey(value: unknown): string {
  const key = String(value ?? "").trim()
  if (key.length > 4096) throw new AppError(400, "VALIDATION_FAILED", "API key is too long")
  return key
}

export class ModelSettings {
  constructor(private readonly store: OIRStore) {}

  private saved(): { data: PersistedModelConnection; updated_at: number } | null {
    const row = this.store.getSetting<unknown>(MODEL_CONNECTION_KEY)
    if (!row || !isRecord(row.data)) return null
    const baseUrl = typeof row.data.base_url === "string" ? row.data.base_url : config.kimiBaseUrl
    const model = typeof row.data.model === "string" ? row.data.model : config.kimiModel
    const data: PersistedModelConnection = { base_url: baseUrl, model }
    if (typeof row.data.api_key === "string") data.api_key = row.data.api_key
    return { data, updated_at: row.updated_at }
  }

  connection(): ModelConnection {
    const saved = this.saved()?.data
    return {
      baseUrl: saved?.base_url || config.kimiBaseUrl,
      model: saved?.model || config.kimiModel,
      apiKey: saved && Object.hasOwn(saved, "api_key") ? saved.api_key ?? "" : config.kimiApiKey,
      maxTokens: config.kimiMaxTokens,
    }
  }

  publicView(): PublicModelSettings {
    const saved = this.saved()
    const connection = this.connection()
    const savedKey = Boolean(saved && Object.hasOwn(saved.data, "api_key"))
    return {
      provider: "openai-compatible",
      base_url: connection.baseUrl,
      model: connection.model,
      api_key_configured: Boolean(connection.apiKey),
      api_key_source: connection.apiKey ? (savedKey ? "saved" : "environment") : "missing",
      updated_at: saved?.updated_at ?? null,
    }
  }

  update(value: unknown): PublicModelSettings {
    if (!isRecord(value)) throw new AppError(400, "VALIDATION_FAILED", "Expected a JSON settings object")
    const previous = this.saved()?.data
    const next: PersistedModelConnection = {
      base_url: normalizeBaseUrl(value.base_url),
      model: normalizeModel(value.model),
    }
    if (value.clear_api_key === true) next.api_key = ""
    else if (typeof value.api_key === "string" && value.api_key.trim()) next.api_key = normalizeApiKey(value.api_key)
    else if (previous && Object.hasOwn(previous, "api_key")) next.api_key = previous.api_key ?? ""
    this.store.setSetting(MODEL_CONNECTION_KEY, next)
    return this.publicView()
  }

  reset(): PublicModelSettings {
    this.store.deleteSetting(MODEL_CONNECTION_KEY)
    return this.publicView()
  }
}
