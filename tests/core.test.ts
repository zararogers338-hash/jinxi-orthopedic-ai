import { afterAll, describe, expect, test } from "bun:test"
import { unlinkSync } from "node:fs"
import { join } from "node:path"
import { parseAnalysisOutput, runJinxiAnalysis } from "../src/jinxi/analysis.ts"
import { pixelsToDataUrl } from "../src/imaging/dicom.ts"
import { validateManifest, LocalPackageRegistry } from "../src/core/packages.ts"
import { PromptRegistry } from "../src/core/prompts.ts"
import { OIRStore } from "../src/core/store.ts"
import { ModelSettings } from "../src/core/settings.ts"
import type { GenerateResult, ModelAdapter, ModelCapabilities, ModelRequest, ModelStreamEvent } from "../src/core/model.ts"
import type { AnalysisInput } from "../src/jinxi/contracts.ts"
import type { RunRecord } from "../src/core/contracts.ts"
import { ClawError, ClawManager, YUHENG_AGENT_NAME } from "../src/compat/claw.ts"
import { adaptYuhengToExecutionPlan, planWithYuheng } from "../src/compat/yuheng.ts"
import { buildResultChatRequest } from "../src/jinxi/chat.ts"

const tempFiles: string[] = []
function store(): OIRStore {
  const path = join(import.meta.dir, `test-${crypto.randomUUID()}.sqlite`)
  tempFiles.push(path, `${path}-wal`, `${path}-shm`)
  return new OIRStore(path)
}

afterAll(() => {
  for (const path of tempFiles) try { unlinkSync(path) } catch {}
})

describe("structured output", () => {
  test("extracts balanced fenced JSON and normalizes aliases", () => {
    const raw = `preface\n\`\`\`json\n${JSON.stringify({ result: {
      summary: "Possible cortical irregularity.",
      findings: [{ id: "f1", region: "left knee", type: "fracture", severity: "MODERATE", probability: "0.54", statement: "Subtle irregularity.", label: "OBSERVED" }],
      recommendations: "Dedicated views.",
    } })}\n\`\`\` trailing`
    const parsed = parseAnalysisOutput(raw)
    expect(parsed?.overall_impression).toBe("Possible cortical irregularity.")
    expect(parsed?.findings[0]?.severity).toBe("moderate")
    expect(parsed?.findings[0]?.epistemic_label).toBe("HYPOTHESIS")
    expect(parsed?.confidence_overall).toBeCloseTo(.54)
    expect(parsed?.recommendations).toEqual(["Dedicated views."])
  })

  test("does not accept a mid-string truncation", () => {
    expect(parseAnalysisOutput('```json\n{"overall_impression":"distal position of the')).toBeNull()
  })
})

describe("DICOM pixel normalization", () => {
  test("encodes 8-bit and 16-bit pixels as top-down 24-bit BMP labeled JPEG", () => {
    const eight = pixelsToDataUrl(Uint8Array.from([0, 255, 128, 64]).buffer, 2, 2, 8, undefined, undefined, "MONOCHROME2")
    const sixteen = pixelsToDataUrl(Uint16Array.from([0, 1000, 2000, 4000]).buffer, 2, 2, 16, 2000, 4000, "MONOCHROME2")
    expect(eight.mime).toBe("image/jpeg")
    expect(Buffer.from(eight.data, "base64").subarray(0, 2).toString("ascii")).toBe("BM")
    expect(Buffer.from(sixteen.data, "base64").subarray(0, 2).toString("ascii")).toBe("BM")
    expect(Buffer.from(sixteen.data, "base64").length).toBe(70)
  })
})

describe("package and prompt governance", () => {
  test("validates manifests and composes inspectable ordered layers", async () => {
    const db = store()
    const packages = new LocalPackageRegistry(db)
    await packages.refresh()
    const manifests = packages.list()
    expect(manifests.map((item) => item.id)).toEqual(["claw-compat", "core-runtime", "jinxi-orthopedic", "yuheng-coordinator"])
    expect(manifests.every((item) => validateManifest(item).valid)).toBeTrue()
    const prompts = new PromptRegistry(packages, db)
    await prompts.refresh()
    const composition = prompts.compose("run_prompt_test", ["core.research-constitution", "jinxi.medical-policy", "jinxi.orthopedic-xray"], {
      modality: "DX", body_part: "knee", view_position: "AP", analysis_targets: "fracture", clinical_context: "pain after fall", output_language: "English",
    })
    expect(composition.layers.map((layer) => layer.priority)).toEqual([100, 200, 300])
    expect(composition.final_prompt).toContain("<untrusted_clinical_context>")
    expect(composition.final_prompt).toContain("human_review_required is always true")
    expect(db.prompts("run_prompt_test")).toHaveLength(1)
    db.close()
  })
})

describe("runtime model settings", () => {
  test("persists connection overrides without exposing the API key", () => {
    const db = store()
    const settings = new ModelSettings(db)
    const view = settings.update({ base_url: "https://fixture.example/v1/", model: "fixture-vision", api_key: "fixture-secret" })
    expect(view.base_url).toBe("https://fixture.example/v1")
    expect(view.model).toBe("fixture-vision")
    expect(view.api_key_configured).toBeTrue()
    expect(view.api_key_source).toBe("saved")
    expect((view as unknown as Record<string, unknown>).api_key).toBe(undefined)
    expect(settings.connection().apiKey).toBe("fixture-secret")
    const reloaded = new ModelSettings(db)
    expect(reloaded.connection().model).toBe("fixture-vision")
    reloaded.reset()
    expect(reloaded.publicView().api_key_source).not.toBe("saved")
    db.close()
  })
})

describe("preserved governance adapters", () => {
  test("Cloud & Claw enforces control-plane, exclusivity, budget and signed messaging", () => {
    const manager = new ClawManager()
    const first = manager.createCloud({ cloud_type: "research", purpose: "bounded review", token_budget: 1000, member_limit: 2, max_rounds: 2 })
    expect(() => manager.joinCloud(first.cloud_id, { id: "yuheng", agentType: YUHENG_AGENT_NAME }, "member")).toThrow(ClawError)
    manager.joinCloud(first.cloud_id, { id: "a", agentType: "researcher" }, "primary")
    manager.joinCloud(first.cloud_id, { id: "b", agentType: "reviewer" }, "review")
    const second = manager.createCloud({ cloud_type: "engineering", purpose: "other", token_budget: 100 })
    expect(() => manager.joinCloud(second.cloud_id, { id: "a", agentType: "researcher" }, "duplicate")).toThrow("agent belongs")
    manager.activate(first.cloud_id)
    const lease = manager.issueLease(first.cloud_id, "a", { max_requests: 2, max_tokens: 300, ttl_ms: 5000 })
    expect(manager.spend(lease.lease_id, 1, 200).used_tokens).toBe(200)
    expect(() => manager.spend(lease.lease_id, 1, 200)).toThrow("lease limit")
    const claw = manager.openClaw(first.cloud_id, "a", "b")
    const message = manager.send(claw.session_id, { from: "a", to: "b", kind: "evidence_pack", payload: "bounded", evidence_refs: ["evidence_1"] })
    expect(message.signature).toHaveLength(64)
    expect(manager.log().some((event) => event.type === "governance.rejected")).toBeTrue()
  })

  test("audit Cloud rejects target members and Yuheng produces finite plans", () => {
    const manager = new ClawManager()
    const target = manager.createCloud({ cloud_type: "research", purpose: "target", token_budget: 100 })
    manager.joinCloud(target.cloud_id, { id: "author", agentType: "researcher" }, "author")
    manager.activate(target.cloud_id)
    manager.complete(target.cloud_id, "report")
    const audit = manager.createCloud({ cloud_type: "audit", purpose: "independent audit", token_budget: 100, audit_target: target.cloud_id })
    expect(() => manager.joinCloud(audit.cloud_id, { id: "author", agentType: "researcher" }, "auditor")).toThrow("cannot audit")

    const plan = planWithYuheng({ task_id: "t1", classification: ["medical"], complexity_score: 6, capabilities: ["decode", "vision", "persist"], validators: ["schema", "medical"], budget: { max_steps: 6, max_parallel: 2, max_model_calls: 2 }, human_review_required: true })
    expect(plan.steps.length).toBeLessThanOrEqual(6)
    expect(plan.steps.at(-1)?.type).toBe("human_gate")
    expect(plan.agent_count_estimate).toContain("0")

    const adapted = adaptYuhengToExecutionPlan({ status: "SUCCESS", task_id: "legacy", findings: [{ classification: ["research"], complexity_score: { total: 4, level: "medium", subscores: {} }, agent_count_estimate: "2", decision_path: { mode: "FOCUSED_RESEARCH", main_path: ["search", "synthesize"], review_gates: ["validate"], stop_conditions: ["done"] } }] })
    expect(adapted?.steps.map((step) => step.type)).toEqual(["sequential", "sequential", "validate"])
  })
})

class RepairingModel implements ModelAdapter {
  readonly id = "test.vision"
  calls = 0
  constructor(private readonly streaming = false) {}
  capabilities(): ModelCapabilities {
    return { provider: "test", model: "fixture-vision", context_tokens: 10000, modalities: ["text", "image"], tool_calls: false, structured_output: false, streaming: true, reasoning: true, embedding: false, local: true, latency_hint_ms: 1 }
  }
  valid(): string {
    return JSON.stringify({
      overall_impression: "Subtle cortical irregularity at the lateral tibial plateau.",
      findings: [{ finding_id: "f1", body_region: "left knee", finding_type: "suspected fracture", severity: "moderate", confidence: .54, description: "Subtle cortical irregularity without gross displacement.", requires_follow_up: true, epistemic_label: "OBSERVED" }],
      recommendations: ["Specialist review and dedicated orthogonal views."], confidence_overall: .54,
    })
  }
  async generate(_request: ModelRequest): Promise<GenerateResult> {
    this.calls += 1
    const repaired = this.calls > 1 || this.streaming
    return { content: repaired ? this.valid() : '```json\n{"overall_impression":"truncated', tokens_in: 2, tokens_out: 2, cost_usd: 0, stop_reason: repaired ? "end_turn" : "max_tokens", raw_finish_reason: repaired ? "stop" : "length", model_id: "fixture-vision" }
  }
  async *stream(): AsyncGenerator<ModelStreamEvent> {
    yield { type: "content", token: '```json\n{"overall_impression":"truncated' }
    yield { type: "finish", stop_reason: "max_tokens", raw_finish_reason: "length" }
  }
  estimateCost(): number { return 0 }
}

async function runtimeFor(db: OIRStore, model: ModelAdapter) {
  const packages = new LocalPackageRegistry(db)
  await packages.refresh()
  const prompts = new PromptRegistry(packages, db)
  await prompts.refresh()
  return { store: db, prompts, model }
}

function input(runId: string): AnalysisInput {
  return {
    run_id: runId,
    bytes: Uint8Array.from(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64")),
    mime_type: "image/png",
    source_name: "fixture.png",
    clinical_context: "fall with knee pain",
    analysis_targets: ["fracture", "alignment"],
    body_region: "knee",
    output_language: "en",
  }
}

function begin(db: OIRStore, value: AnalysisInput): void {
  const now = Date.now()
  const run: RunRecord = { run_id: value.run_id, status: "pending", source_name: value.source_name, source_mime: value.mime_type, source_sha256: "fixture", body_region: value.body_region, created_at: now, updated_at: now }
  db.beginRun(run)
}

describe("end-to-end research pipeline", () => {
  test("repairs blocking truncation and persists governed OIR", async () => {
    const db = store()
    const model = new RepairingModel()
    const value = input("run_blocking_fixture")
    begin(db, value)
    const result = await runJinxiAnalysis(value, await runtimeFor(db, model), { streaming: false })
    expect(model.calls).toBe(2)
    expect(result.output_validation.status).toBe("repaired")
    expect(result.findings[0]?.epistemic_label).toBe("HYPOTHESIS")
    expect(result.human_review_required).toBeTrue()
    const trace = db.trace(value.run_id)
    expect(trace.objects.some((object) => object.type === "Evidence")).toBeTrue()
    expect(trace.objects.some((object) => object.type === "ValidationResult")).toBeTrue()
    expect(trace.objects.some((object) => object.type === "Provenance")).toBeTrue()
    expect(JSON.stringify(trace)).not.toContain("truncated")
    db.close()
  })

  test("repairs streamed truncation and emits repair/result events", async () => {
    const db = store()
    const model = new RepairingModel(true)
    const value = input("run_stream_fixture")
    begin(db, value)
    const events: string[] = []
    const result = await runJinxiAnalysis(value, await runtimeFor(db, model), { streaming: true, emit: (event) => events.push(event) })
    expect(events).toContain("model.token")
    expect(events).toContain("model.repairing")
    expect(events).toContain("run.result")
    expect(result.output_validation.attempts).toBe(2)
    expect(result.analysis_status).toBe("completed")
    db.close()
  })
})

describe("result-grounded chat", () => {
  test("stores chat separately and builds a bounded immutable-result request", () => {
    const db = store()
    const now = Date.now()
    const run: RunRecord = {
      run_id: "run_chat_fixture", status: "completed", source_name: "knee.png", source_mime: "image/png",
      source_sha256: "source-hash", body_region: "knee", created_at: now, updated_at: now,
      result: { overall_impression: "Possible irregularity.", findings: [{ finding_id: "f1", confidence: .54, epistemic_label: "HYPOTHESIS" }], human_review_required: true },
    }
    db.beginRun({ ...run, result: undefined })
    db.updateRun(run.run_id, "completed", run.result)
    db.appendChatMessage({ run_id: run.run_id, role: "user", content: "Explain f1", language: "en" })
    db.appendChatMessage({ run_id: run.run_id, role: "assistant", content: "f1 is a hypothesis.", language: "en", model_id: "fixture-chat" })
    const thread = db.chatThread(run.run_id)
    expect(thread.messages).toHaveLength(2)
    const request = buildResultChatRequest(db.getRun(run.run_id)!, thread.messages, "zh-CN")
    expect(request.system).toContain("immutable structured result")
    expect(request.system).toContain('"finding_id":"f1"')
    expect(request.system).toContain("Answer in concise Simplified Chinese")
    expect(request.system).not.toContain("source-hash")
    expect(request.images).toHaveLength(0)
    expect(request.messages.map((message) => message.role)).toEqual(["user", "assistant"])
    expect(db.clearChat(run.run_id)).toBe(2)
    expect(db.chatThread(run.run_id).messages).toHaveLength(0)
    db.close()
  })
})
