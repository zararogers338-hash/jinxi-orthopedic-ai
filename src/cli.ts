import { cpSync, mkdirSync, readFileSync, readdirSync, statSync } from "node:fs"
import { basename, join, resolve } from "node:path"
import { config } from "./config.ts"
import { LocalPackageRegistry, validateManifest } from "./core/packages.ts"
import { OIRStore } from "./core/store.ts"
import { ModelSettings } from "./core/settings.ts"
import { sha256 } from "./core/utils.ts"

const args = process.argv.slice(2)
const store = new OIRStore()
const modelSettings = new ModelSettings(store)
const registry = new LocalPackageRegistry(store)
await registry.refresh()

function output(value: unknown): void {
  console.log(typeof value === "string" ? value : JSON.stringify(value, null, 2))
}

function option(name: string, fallback = ""): string {
  const index = args.indexOf(name)
  return index >= 0 ? args[index + 1] ?? fallback : fallback
}

function files(root: string, current = root): Array<{ path: string; sha256: string; bytes: number }> {
  const result: Array<{ path: string; sha256: string; bytes: number }> = []
  for (const entry of readdirSync(current, { withFileTypes: true })) {
    const full = join(current, entry.name)
    if (entry.isDirectory()) result.push(...files(root, full))
    else {
      const bytes = new Uint8Array(readFileSync(full))
      result.push({ path: full.slice(root.length + 1).replaceAll("\\", "/"), sha256: sha256(bytes), bytes: statSync(full).size })
    }
  }
  return result
}

async function runImage(path: string): Promise<void> {
  const file = Bun.file(resolve(path))
  if (!(await file.exists())) throw new Error(`Image not found: ${path}`)
  const form = new FormData()
  form.append("image", new File([await file.arrayBuffer()], basename(path), { type: file.type || "application/octet-stream" }))
  form.append("body_region", option("--region", "general orthopedic"))
  form.append("analysis_targets", option("--targets", "alignment, fracture, joint space, hardware, soft tissue"))
  form.append("clinical_context", option("--context"))
  const base = option("--server", `http://${config.host}:${config.port}`)
  const response = await fetch(`${base}/api/runs?wait=true`, { method: "POST", body: form })
  const payload = await response.json()
  if (!response.ok) throw new Error(JSON.stringify(payload))
  output(payload)
}

async function main(): Promise<void> {
  const [command, subcommand, target] = args
  if (!command || command === "help" || command === "--help") {
    output(`JINXI / 2.0

  jinxi run <image> [--region knee] [--targets "fracture,alignment"] [--server URL]
  jinxi inspect <run-id>
  jinxi trace <run-id>
  jinxi replay <run-id>
  jinxi runs
  jinxi capability list
  jinxi tool list
  jinxi model list
  jinxi package list|inspect|validate|build|enable|disable [package-id]
  jinxi prompt inspect <run-id>
  jinxi validator run <run-id>`)
    return
  }
  if (command === "run" && subcommand) return runImage(subcommand)
  if (command === "inspect" && subcommand) return output(store.getRun(subcommand) ?? { error: "RUN_NOT_FOUND" })
  if (command === "trace" && subcommand) return output(store.trace(subcommand))
  if (command === "replay" && subcommand) return output({ run_id: subcommand, events: store.events(subcommand) })
  if (command === "runs") return output(store.listRuns(100))
  if (command === "model" && subcommand === "list") {
    const selected = modelSettings.publicView()
    return output([{ id: "model.kimi.vision", provider: selected.provider, model: selected.model, base_url: selected.base_url, modalities: ["text", "image"], streaming: true, configured: selected.api_key_configured, api_key_source: selected.api_key_source }])
  }
  if (command === "tool" && subcommand === "list") return output(registry.list().flatMap((manifest) => manifest.tools.map((id) => ({ id, package: manifest.id, version: manifest.version }))))
  if (command === "capability" && subcommand === "list") return output(registry.states().map((entry) => ({ id: entry.manifest.id, kind: entry.manifest.kind, version: entry.manifest.version, enabled: entry.enabled })))
  if (command === "prompt" && subcommand === "inspect" && target) return output(store.prompts(target))
  if (command === "validator" && subcommand === "run" && target) {
    const trace = store.trace(target)
    const validators = trace.objects.filter((object) => object.type === "ValidationResult")
    return output({ run_id: target, passed: validators.length > 0 && validators.every((object) => object.status === "completed"), validators })
  }
  if (command === "package" && subcommand === "list") return output(registry.states())
  if (command === "package" && subcommand === "inspect" && target) return output(registry.get(target) ?? { error: "PACKAGE_NOT_FOUND" })
  if (command === "package" && subcommand === "enable" && target) return output({ id: target, enabled: true, updated: registry.enable(target, true) })
  if (command === "package" && subcommand === "disable" && target) return output({ id: target, enabled: false, updated: registry.enable(target, false) })
  if (command === "package" && subcommand === "validate") {
    if (target) {
      const path = target.endsWith(".json") ? resolve(target) : join(config.packagesPath, target, "manifest.json")
      return output({ path, ...validateManifest(await Bun.file(path).json()) })
    }
    const results = await Promise.all(registry.list().map(async (manifest) => ({ id: manifest.id, ...validateManifest(await Bun.file(join(config.packagesPath, manifest.id, "manifest.json")).json()) })))
    return output(results)
  }
  if (command === "package" && subcommand === "build" && target) {
    const manifest = registry.get(target)
    if (!manifest) throw new Error(`PACKAGE_NOT_FOUND: ${target}`)
    const source = join(config.packagesPath, target)
    const destination = resolve(option("--out", join(import.meta.dir, "..", "build", `${target}-${manifest.version}`)))
    mkdirSync(destination, { recursive: true })
    cpSync(source, destination, { recursive: true, force: true })
    const inventory = files(destination)
    await Bun.write(join(destination, "BUILD.json"), JSON.stringify({ package: target, version: manifest.version, built_at: Date.now(), files: inventory }, null, 2))
    return output({ package: target, destination, files: inventory.length })
  }
  throw new Error(`Unknown command: ${args.join(" ")}`)
}

try {
  await main()
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error))
  process.exitCode = 1
} finally {
  store.close()
}
