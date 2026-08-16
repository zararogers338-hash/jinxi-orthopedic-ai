import { dirname, join } from "node:path"

function boundedInt(value: string | undefined, fallback: number, min: number, max: number): number {
  const parsed = Number(value)
  return Number.isInteger(parsed) && parsed >= min && parsed <= max ? parsed : fallback
}

function resolveAppRoot(): string {
  const configuredRoot = Bun.env.JINXI_ROOT?.trim()
  if (configuredRoot) return configuredRoot

  // Bun standalone executables expose bundled modules from B:/~BUN/..., while
  // process.execPath remains the real installed executable path.
  if (/^[A-Za-z]:[\\/]~BUN[\\/]/i.test(Bun.main)) return dirname(process.execPath)

  return join(import.meta.dir, "..")
}

export const appRoot = resolveAppRoot()

export const config = Object.freeze({
  host: Bun.env.HOST?.trim() || "127.0.0.1",
  port: boundedInt(Bun.env.PORT, 3000, 1, 65535),
  kimiApiKey: Bun.env.KIMI_API_KEY?.trim() || "",
  kimiBaseUrl: (Bun.env.KIMI_BASE_URL?.trim() || "https://api.kimi.com/coding/v1").replace(/\/+$/, ""),
  kimiModel: Bun.env.KIMI_MODEL?.trim() || "kimi-for-coding",
  kimiMaxTokens: boundedInt(Bun.env.KIMI_MAX_TOKENS, 8192, 1024, 32768),
  maxUploadBytes: boundedInt(Bun.env.JINXI_MAX_UPLOAD_MB, 50, 1, 200) * 1024 * 1024,
  uploadTtlMs: 15 * 60 * 1000,
  databasePath: Bun.env.JINXI_DB_PATH?.trim() || join(appRoot, "data", "jinxi.sqlite"),
  packagesPath: Bun.env.JINXI_PACKAGES_PATH?.trim() || join(appRoot, "packages"),
  webPath: Bun.env.JINXI_WEB_PATH?.trim() || join(appRoot, "web"),
  version: "2.0.0",
})
