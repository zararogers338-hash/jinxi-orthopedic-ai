import { readdir } from "node:fs/promises"
import { join } from "node:path"
import { config } from "../config.ts"
import type { PackageManifest, PermissionSpec } from "./contracts.ts"
import { isRecord } from "./utils.ts"
import type { OIRStore } from "./store.ts"

const packageKinds = new Set(["skill", "agent", "tool", "model-adapter", "workflow", "validator", "policy", "ui-extension", "vertical-profile"])

export function validateManifest(value: unknown): { valid: boolean; errors: string[]; manifest?: PackageManifest } {
  const errors: string[] = []
  if (!isRecord(value)) return { valid: false, errors: ["manifest must be an object"] }
  for (const field of ["id", "name", "version", "kind", "description", "compatibility", "trust_level"] as const) {
    if (typeof value[field] !== "string" || !String(value[field]).trim()) errors.push(`${field} is required`)
  }
  if (typeof value.id === "string" && !/^[a-z0-9][a-z0-9._-]{2,127}$/.test(value.id)) errors.push("id must be a stable lowercase package identity")
  if (typeof value.version === "string" && !/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(value.version)) errors.push("version must be semantic version")
  if (typeof value.kind === "string" && !packageKinds.has(value.kind)) errors.push("kind is unsupported")
  if (value.schema_version !== "1.0.0") errors.push("schema_version must be 1.0.0")
  if (!isRecord(value.permissions)) errors.push("permissions are required")
  if (!isRecord(value.dependencies)) errors.push("dependencies must be an object")
  for (const field of ["prompts", "tools", "validators", "ui_extensions"] as const) {
    if (!Array.isArray(value[field])) errors.push(`${field} must be an array`)
  }
  if (!isRecord(value.entrypoints)) errors.push("entrypoints must be an object")
  return errors.length ? { valid: false, errors } : { valid: true, errors, manifest: value as unknown as PackageManifest }
}

export class LocalPackageRegistry {
  private readonly manifests = new Map<string, PackageManifest>()

  constructor(private readonly store: OIRStore, readonly root = config.packagesPath) {}

  async refresh(): Promise<PackageManifest[]> {
    this.manifests.clear()
    const entries = await readdir(this.root, { withFileTypes: true }).catch(() => [])
    for (const entry of entries) {
      if (!entry.isDirectory()) continue
      const path = join(this.root, entry.name, "manifest.json")
      try {
        const result = validateManifest(await Bun.file(path).json())
        if (!result.valid || !result.manifest) continue
        this.manifests.set(result.manifest.id, result.manifest)
        this.store.syncPackage(result.manifest)
      } catch {
        // Invalid local packages remain disabled and are surfaced by CLI validate.
      }
    }
    return this.list()
  }

  list(): PackageManifest[] {
    return [...this.manifests.values()].sort((a, b) => a.id.localeCompare(b.id))
  }

  get(id: string): PackageManifest | undefined {
    return this.manifests.get(id)
  }

  packagePath(id: string): string {
    const manifest = this.manifests.get(id)
    if (!manifest) throw new Error(`PACKAGE_NOT_FOUND: ${id}`)
    const directory = [...this.manifests.entries()].find(([packageId]) => packageId === id)?.[0]
    return join(this.root, directory ?? id)
  }

  states(): Array<{ manifest: PackageManifest; enabled: boolean; updated_at: number }> {
    return this.store.packageStates()
  }

  enable(id: string, enabled: boolean): boolean {
    return this.store.setPackageEnabled(id, enabled)
  }
}

export const noPermissions: PermissionSpec = {
  filesystem: { read: [], write: [] },
  network: { allowed: false, domains: [] },
  subprocess: false,
  gpu: false,
  secrets: [],
  sensitive_data: false,
}
