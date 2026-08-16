export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

export function asText(value: unknown, fallback = ""): string {
  if (value === undefined || value === null) return fallback
  return String(value).trim() || fallback
}

export function clamp01(value: unknown, fallback = 0.5): number {
  const candidate = typeof value === "string" && value.trim() ? Number(value) : value
  const number = typeof candidate === "number" && Number.isFinite(candidate) ? candidate : fallback
  return Math.min(1, Math.max(0, number))
}

export function sha256(value: string | Uint8Array): string {
  return new Bun.CryptoHasher("sha256").update(value).digest("hex")
}

export function stableId(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}_${crypto.randomUUID().replaceAll("-", "").slice(0, 12)}`
}

export function normalizeRunId(value?: unknown): string {
  if (value === undefined || value === null || String(value).trim() === "") return stableId("run_jinxi")
  const id = String(value).trim()
  if (!/^[A-Za-z0-9_.:-]{1,128}$/.test(id)) throw new Error("RUN_ID_INVALID")
  return id
}

export function jsonResponse(data: unknown, status = 200): Response {
  return Response.json(data, {
    status,
    headers: {
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  })
}

export function extractBalancedJsonObject(raw: string): string | null {
  const text = raw.replace(/^\uFEFF/, "")
  let start = -1
  let depth = 0
  let inString = false
  let escaped = false
  for (let index = 0; index < text.length; index += 1) {
    const character = text[index]
    if (start < 0) {
      if (character === "{") {
        start = index
        depth = 1
      }
      continue
    }
    if (inString) {
      if (escaped) escaped = false
      else if (character === "\\") escaped = true
      else if (character === '"') inString = false
      continue
    }
    if (character === '"') inString = true
    else if (character === "{") depth += 1
    else if (character === "}") {
      depth -= 1
      if (depth === 0) return text.slice(start, index + 1)
    }
  }
  return null
}

export class AppError extends Error {
  constructor(
    readonly status: number,
    readonly code: FailureCode,
    message: string,
    readonly details?: Record<string, unknown>,
  ) {
    super(message)
    this.name = "AppError"
  }
}

import type { FailureCode } from "./contracts.ts"
