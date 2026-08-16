import { join } from "node:path"
import type { PromptAsset, PromptComposition, PromptLayerTrace } from "./contracts.ts"
import { sha256, stableId } from "./utils.ts"
import type { OIRStore } from "./store.ts"
import type { LocalPackageRegistry } from "./packages.ts"

function estimateTokens(text: string): number {
  return Math.ceil(text.length / 3.4)
}

function render(content: string, variables: Record<string, string>): string {
  return content.replace(/\{\{([a-zA-Z0-9_.-]+)\}\}/g, (_match, name: string) => variables[name] ?? "")
}

function assertPromptAsset(value: unknown): asserts value is PromptAsset {
  if (!value || typeof value !== "object") throw new Error("PROMPT_ASSET_INVALID")
  const asset = value as Record<string, unknown>
  for (const field of ["id", "name", "version", "scope", "content", "trust"]) {
    if (typeof asset[field] !== "string") throw new Error(`PROMPT_ASSET_INVALID:${field}`)
  }
  if (!Number.isFinite(asset.priority)) throw new Error("PROMPT_ASSET_INVALID:priority")
  if (!Array.isArray(asset.required_variables) || !Array.isArray(asset.allowed_variables)) throw new Error("PROMPT_ASSET_INVALID:variables")
}

export class PromptRegistry {
  private readonly assets = new Map<string, PromptAsset>()

  constructor(private readonly packages: LocalPackageRegistry, private readonly store: OIRStore) {}

  async refresh(): Promise<PromptAsset[]> {
    this.assets.clear()
    for (const manifest of this.packages.list()) {
      for (const relativePath of manifest.prompts) {
        const file = join(this.packages.root, manifest.id, relativePath)
        const value = await Bun.file(file).json()
        assertPromptAsset(value)
        this.assets.set(value.id, value)
      }
    }
    return this.list()
  }

  list(): PromptAsset[] {
    return [...this.assets.values()].sort((a, b) => a.priority - b.priority || a.id.localeCompare(b.id))
  }

  get(id: string): PromptAsset {
    const asset = this.assets.get(id)
    if (!asset) throw new Error(`PROMPT_NOT_FOUND:${id}`)
    return asset
  }

  compose(runId: string, ids: string[], variables: Record<string, string>): PromptComposition {
    const assets = ids.map((id) => this.get(id)).sort((a, b) => a.priority - b.priority)
    const layers: PromptLayerTrace[] = []
    const rendered: string[] = []
    for (const asset of assets) {
      const missing = asset.required_variables.filter((name) => !(name in variables))
      if (missing.length) throw new Error(`PROMPT_VARIABLE_MISSING:${asset.id}:${missing.join(",")}`)
      const unknown = Object.keys(variables).filter((name) => !asset.allowed_variables.includes(name) && asset.required_variables.includes(name) === false)
      const content = render(asset.content, variables)
      const tokens = estimateTokens(content)
      if (tokens > asset.token_budget) throw new Error(`PROMPT_BUDGET_EXCEEDED:${asset.id}:${tokens}/${asset.token_budget}`)
      rendered.push(`[PROMPT_LAYER id="${asset.id}" version="${asset.version}" scope="${asset.scope}" trust="${asset.trust}"]\n${content}\n[/PROMPT_LAYER]`)
      layers.push({
        id: asset.id,
        version: asset.version,
        scope: asset.scope,
        priority: asset.priority,
        sha256: sha256(content),
        estimated_tokens: tokens,
        trust: asset.trust,
      })
      if (unknown.length && asset.scope === "task") throw new Error(`PROMPT_VARIABLE_NOT_ALLOWED:${asset.id}:${unknown.join(",")}`)
    }
    const finalPrompt = rendered.join("\n\n")
    const composition: PromptComposition = {
      id: stableId("prompt"),
      run_id: runId,
      final_prompt: finalPrompt,
      final_sha256: sha256(finalPrompt),
      estimated_tokens: estimateTokens(finalPrompt),
      layers,
      variables,
      created_at: Date.now(),
    }
    this.store.savePrompt(composition)
    return composition
  }
}
