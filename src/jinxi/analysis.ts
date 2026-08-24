import { config } from "../config.ts"
import type { GenerateResult, ModelAdapter, ModelRequest } from "../core/model.ts"
import type { PromptRegistry } from "../core/prompts.ts"
import type { OIRStore } from "../core/store.ts"
import { makeOIR } from "../core/store.ts"
import { ExecutionGraph, type ExecutionEmitter } from "../core/execution.ts"
import type { ValidationIssue, ValidationResult, Validator, ValidatorContext } from "../core/contracts.ts"
import { ValidatorPipeline, validation } from "../core/validators.ts"
import { clamp01, extractBalancedJsonObject, isRecord, sha256 } from "../core/utils.ts"
import { parseDicomBuffer } from "../imaging/dicom.ts"
import type {
  AnalysisInput, DICOMStudy, EpistemicLabel, JinxiAnalysisResult, OutputValidationSummary,
  ParsedAnalysis, Severity, StructuredFinding, VisionImage,
} from "./contracts.ts"

function syntheticStudy(input: AnalysisInput): DICOMStudy {
  return {
    patient: { patient_id: "REDACTED" },
    study: {
      study_instance_uid: `jinxi_${Date.now().toString(36)}_${crypto.randomUUID().slice(0, 8)}`,
      modality: "DX",
      view_position: "unspecified",
      body_part: input.body_region || "unspecified",
      study_description: "Uploaded radiograph",
    },
    images: [{
      rows: 0,
      columns: 0,
      bits_allocated: 8,
      photometric_interpretation: "RGB",
      pixel_data_base64: Buffer.from(input.bytes).toString("base64"),
      pixel_data_mime: input.mime_type === "image/png" ? "image/png" : "image/jpeg",
    }],
    raw_tags: {},
    source_path: "upload",
    loaded_at: Date.now(),
  }
}

function finding(value: unknown, index: number): StructuredFinding {
  const source = isRecord(value) ? value : {}
  const confidence = clamp01(source.confidence ?? source.probability ?? source.score)
  const candidateSeverity = String(source.severity ?? "normal").toLowerCase()
  const severity: Severity = ["normal", "mild", "moderate", "severe", "critical"].includes(candidateSeverity)
    ? candidateSeverity as Severity : "normal"
  const candidateLabel = source.epistemic_label ?? source.label
  const label: EpistemicLabel = confidence < 0.6 ? "HYPOTHESIS" : candidateLabel === "HYPOTHESIS" ? "HYPOTHESIS" : "INFERRED"
  const region = isRecord(source.bounding_region) ? {
    x: Number(source.bounding_region.x ?? 0), y: Number(source.bounding_region.y ?? 0),
    width: Number(source.bounding_region.width ?? 0), height: Number(source.bounding_region.height ?? 0),
  } : undefined
  return {
    finding_id: String(source.finding_id ?? source.id ?? `finding_${index + 1}`),
    body_region: String(source.body_region ?? source.region ?? source.location ?? "unspecified"),
    finding_type: String(source.finding_type ?? source.type ?? source.name ?? "general"),
    severity,
    confidence,
    description: String(source.description ?? source.statement ?? source.details ?? ""),
    requires_follow_up: Boolean(source.requires_follow_up ?? source.follow_up),
    epistemic_label: label,
    ...(region ? { bounding_region: region } : {}),
  }
}

export function parseAnalysisOutput(raw: string): ParsedAnalysis | null {
  const candidate = extractBalancedJsonObject(raw) ?? raw.trim().replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/, "")
  try {
    const decoded = JSON.parse(candidate) as unknown
    const object = isRecord(decoded) && isRecord(decoded.result) ? decoded.result : decoded
    if (!isRecord(object) || !Array.isArray(object.findings)) return null
    const impression = object.overall_impression ?? object.impression ?? object.summary
    if (typeof impression !== "string" || !impression.trim()) return null
    const findings = object.findings.map(finding)
    const mean = findings.length ? findings.reduce((sum, item) => sum + item.confidence, 0) / findings.length : 0
    const recommendations = Array.isArray(object.recommendations)
      ? object.recommendations.map(String)
      : typeof object.recommendations === "string" ? [object.recommendations] : []
    return {
      overall_impression: impression.trim(),
      findings,
      recommendations,
      confidence_overall: clamp01(object.confidence_overall, mean),
    }
  } catch {
    return null
  }
}

class MedicalConstitutionValidator implements Validator<ParsedAnalysis> {
  readonly id = "jinxi.medical-constitution"
  readonly version = "2.0.0"
  readonly deterministic = true

  validate(context: ValidatorContext<ParsedAnalysis>): ValidationResult<ParsedAnalysis> {
    const startedAt = Date.now()
    const issues: ValidationIssue[] = []
    const value: ParsedAnalysis = {
      ...context.value,
      findings: context.value.findings.map((item, index) => {
        const normalized = finding(item, index)
        if ((item as unknown as Record<string, unknown>).epistemic_label === "OBSERVED") {
          issues.push({ path: `findings[${index}].epistemic_label`, code: "OBSERVED_FORBIDDEN", message: "AI findings are never first-hand observations; label normalized.", severity: "warning" })
        }
        if (normalized.confidence < 0.6 && normalized.epistemic_label !== "HYPOTHESIS") {
          issues.push({ path: `findings[${index}].epistemic_label`, code: "LOW_CONFIDENCE_LABEL", message: "Low-confidence finding normalized to HYPOTHESIS.", severity: "warning" })
          normalized.epistemic_label = "HYPOTHESIS"
        }
        return normalized
      }),
    }
    return validation({ validator: this, value, issues, startedAt })
  }
}

class FindingsCompletenessValidator implements Validator<ParsedAnalysis> {
  readonly id = "jinxi.findings-schema"
  readonly version = "2.0.0"
  readonly deterministic = true

  validate(context: ValidatorContext<ParsedAnalysis>): ValidationResult<ParsedAnalysis> {
    const startedAt = Date.now()
    const issues: ValidationIssue[] = []
    if (!context.value.overall_impression.trim()) issues.push({ path: "overall_impression", code: "REQUIRED", message: "Overall impression is required.", severity: "error" })
    context.value.findings.forEach((item, index) => {
      if (!item.description.trim()) issues.push({ path: `findings[${index}].description`, code: "DESCRIPTION_EMPTY", message: "Finding description is empty.", severity: "warning" })
      if (item.confidence < 0 || item.confidence > 1) issues.push({ path: `findings[${index}].confidence`, code: "OUT_OF_RANGE", message: "Confidence must be 0..1.", severity: "error" })
    })
    return validation({ validator: this, value: context.value, issues, startedAt })
  }
}

interface AnalysisRuntime {
  store: OIRStore
  prompts: PromptRegistry
  model: ModelAdapter
}

interface RunOptions {
  streaming: boolean
  signal?: AbortSignal
  emit?: ExecutionEmitter
}

function visionImages(study: DICOMStudy): VisionImage[] {
  return study.images.filter((image) => image.pixel_data_base64).slice(0, 4).map((image) => ({
    data: image.pixel_data_base64,
    mime_type: image.pixel_data_mime,
    encoding: "base64",
  }))
}

function repairRequest(request: ModelRequest, raw: string, repairPrompt: string): ModelRequest {
  return {
    ...request,
    system: repairPrompt,
    messages: [
      { role: "assistant", content: raw.slice(0, 32_000) },
      { role: "user", content: "Regenerate the full compact JSON result from the source image." },
    ],
  }
}

function degradedAnalysis(language: AnalysisInput["output_language"]): ParsedAnalysis {
  if (language === "zh-CN") {
    return {
      overall_impression: "携带原始影像完成一次重新生成后，自动输出仍未通过验证；本次运行未接受任何机器生成的影像结论。",
      findings: [],
      recommendations: ["请由骨科或放射科专业人员直接复核原始影像。"],
      confidence_overall: 0,
    }
  }
  return {
    overall_impression: "Automated output validation failed after one image-grounded regeneration. No machine-generated imaging conclusion is available for this run.",
    findings: [],
    recommendations: ["Review the source image directly with an orthopedic or radiology specialist."],
    confidence_overall: 0,
  }
}

export async function runJinxiAnalysis(input: AnalysisInput, runtime: AnalysisRuntime, options: RunOptions): Promise<JinxiAnalysisResult> {
  const emit: ExecutionEmitter = (event, data) => options.emit?.(event, data)
  const graph = new ExecutionGraph(input.run_id, runtime.store, emit)
  const task = makeOIR({
    id: `task_${input.run_id}`,
    type: "Task",
    run_id: input.run_id,
    status: "running",
    payload: { objective: "orthopedic-radiograph-analysis", body_region: input.body_region, targets: input.analysis_targets },
  })
  runtime.store.putObject(task)

  const study = await graph.step("decode", "Decode image study", async () => {
    if (input.mime_type !== "image/dicom") return syntheticStudy(input)
    const buffer = input.bytes.buffer.slice(input.bytes.byteOffset, input.bytes.byteOffset + input.bytes.byteLength) as ArrayBuffer
    return parseDicomBuffer(buffer, input.source_name)
  }, { failureCode: "DICOM_PARSE_FAILED" })
  const images = visionImages(study)
  if (!images.length) throw new Error("DICOM_PARSE_FAILED: no supported uncompressed frame")
  graph.checkpoint("study-decoded", { study_uid: study.study.study_instance_uid, frame_count: images.length })

  const composition = await graph.step("prompt", "Compose governed prompt", () => runtime.prompts.compose(input.run_id, [
    "core.research-constitution", "jinxi.medical-policy", "jinxi.orthopedic-xray",
  ], {
    modality: study.study.modality,
    body_part: study.study.body_part || input.body_region || "unspecified",
    view_position: study.study.view_position || "unspecified",
    analysis_targets: input.analysis_targets.join(", ") || "general orthopedic assessment",
    clinical_context: input.clinical_context || "not provided",
    output_language: input.output_language === "zh-CN" ? "Simplified Chinese (zh-CN)" : "English",
  }))

  const request: ModelRequest = {
    system: composition.final_prompt,
    messages: [{ role: "user", content: "Analyze the supplied radiograph under the governed output contract." }],
    images,
    max_tokens: config.kimiMaxTokens,
  }

  const first = await graph.step("model", "Run vision model", async (): Promise<GenerateResult> => {
    if (!options.streaming) return runtime.model.generate(request, options.signal)
    let content = ""
    let stop: GenerateResult["stop_reason"] = "other"
    let rawFinish = "other"
    for await (const event of runtime.model.stream(request, options.signal)) {
      if (event.type === "content") {
        content += event.token
        emit("model.token", { token: event.token })
      } else {
        stop = event.stop_reason
        rawFinish = event.raw_finish_reason
      }
    }
    return { content, tokens_in: 0, tokens_out: 0, cost_usd: 0, stop_reason: stop, raw_finish_reason: rawFinish, model_id: runtime.model.capabilities().model }
  }, { failureCode: "MODEL_UNAVAILABLE", retries: 1 })

  let attempts: 1 | 2 = 1
  let repaired = false
  let final = first
  let parsed = parseAnalysisOutput(first.content)
  let repairCompositionId = ""
  if (!parsed) {
    attempts = 2
    repaired = true
    emit("model.repairing", { reason: first.stop_reason === "max_tokens" ? "truncated" : "schema_invalid" })
    const repairComposition = runtime.prompts.compose(input.run_id, [
      "core.research-constitution", "jinxi.medical-policy", "jinxi.orthopedic-xray", "jinxi.output-repair",
    ], {
      modality: study.study.modality,
      body_part: study.study.body_part || input.body_region || "unspecified",
      view_position: study.study.view_position || "unspecified",
      analysis_targets: input.analysis_targets.join(", ") || "general orthopedic assessment",
      clinical_context: input.clinical_context || "not provided",
      invalid_output_sha256: sha256(first.content),
      output_language: input.output_language === "zh-CN" ? "Simplified Chinese (zh-CN)" : "English",
    })
    repairCompositionId = repairComposition.id
    final = await graph.step("repair", "Regenerate schema-valid output", () => runtime.model.generate(repairRequest(request, first.content, repairComposition.final_prompt), options.signal), {
      failureCode: "OUTPUT_SCHEMA_INVALID",
    })
    parsed = parseAnalysisOutput(final.content)
  }

  const validatorResults: Array<{ id: string; passed: boolean; issues: number }> = []
  let validationStatus: OutputValidationSummary["status"] = repaired ? "repaired" : "valid"
  if (!parsed) {
    parsed = degradedAnalysis(input.output_language)
    validationStatus = "requires_review"
  } else {
    const pipeline = new ValidatorPipeline([new FindingsCompletenessValidator(), new MedicalConstitutionValidator()])
    const checked = await graph.step("validate", "Validate and constrain findings", () => pipeline.run({ run_id: input.run_id, value: parsed!, artifacts: {} }), { failureCode: "VALIDATION_FAILED" })
    parsed = checked.value
    for (const result of checked.results) validatorResults.push({ id: result.validator_id, passed: result.passed, issues: result.issues.length })
    if (!checked.passed) validationStatus = "requires_review"
  }

  const outputValidation: OutputValidationSummary = {
    status: validationStatus,
    attempts,
    initial_stop_reason: first.stop_reason,
    final_stop_reason: final.stop_reason,
    initial_output_sha256: sha256(first.content),
    final_output_sha256: sha256(final.content),
    validators: validatorResults,
    warnings: validationStatus === "repaired"
      ? ["Initial response was regenerated once with source images attached."]
      : validationStatus === "requires_review"
        ? ["No schema-valid model conclusion was accepted; specialist review is required."]
        : [],
  }

  let result: JinxiAnalysisResult = {
    run_id: input.run_id,
    study_uid: study.study.study_instance_uid,
    modality: study.study.modality,
    body_part: study.study.body_part || input.body_region || "unspecified",
    overall_impression: parsed.overall_impression,
    findings: parsed.findings.map(finding),
    recommendations: parsed.recommendations,
    confidence_overall: clamp01(parsed.confidence_overall, 0),
    model_id: runtime.model.capabilities().model,
    analyzed_at: Date.now(),
    human_review_required: true,
    analysis_status: validationStatus === "requires_review" ? "requires_review" : "completed",
    output_validation: outputValidation,
    prompt_composition_id: repairCompositionId || composition.id,
    oir_object_count: 0,
    output_language: input.output_language,
  }

  await graph.step("persist", "Persist evidence and provenance", () => {
    const artifact = makeOIR({
      id: `artifact_${input.run_id}_source`, type: "Artifact", run_id: input.run_id,
      payload: { media_type: input.mime_type, byte_size: input.bytes.byteLength, sha256: sha256(input.bytes), persisted: false },
      metadata: { privacy: "source pixels not persisted" },
    })
    const studyObject = makeOIR({
      id: `study_${input.run_id}`, type: "MedicalStudy", run_id: input.run_id,
      parent_ids: [artifact.id], payload: {
        study_uid: result.study_uid, modality: result.modality, body_part: result.body_part,
        view_position: study.study.view_position || "unspecified", frame_count: images.length,
      },
    })
    const modelResult = makeOIR({
      id: `model_${input.run_id}`, type: "ModelResult", run_id: input.run_id,
      parent_ids: [studyObject.id], payload: {
        model_id: result.model_id, stop_reason: final.stop_reason, output_sha256: sha256(final.content),
        prompt_composition_id: result.prompt_composition_id, raw_output_persisted: false,
      }, producer: { kind: "model", id: runtime.model.id, version: result.model_id },
    })
    const validationObject = makeOIR({
      id: `validation_${input.run_id}`, type: "ValidationResult", run_id: input.run_id,
      parent_ids: [modelResult.id], status: result.analysis_status === "completed" ? "completed" : "needs_review",
      payload: outputValidation as unknown as Record<string, unknown>,
      producer: { kind: "validator", id: "jinxi.validator-pipeline", version: "2.0.0" },
    })
    const evidence = makeOIR({
      id: `evidence_${input.run_id}`, type: "Evidence", run_id: input.run_id,
      parent_ids: [modelResult.id, validationObject.id], status: result.analysis_status === "completed" ? "completed" : "needs_review",
      payload: { overall_impression: result.overall_impression, confidence: result.confidence_overall, human_review_required: true },
      metadata: { quality: result.analysis_status === "completed" ? "medium" : "low" },
    })
    const findings = result.findings.flatMap((item, index) => {
      const findingObject = makeOIR({
        id: `finding_${input.run_id}_${index + 1}`, type: "MedicalFinding", run_id: input.run_id,
        parent_ids: [studyObject.id], derived_from: [evidence.id], payload: item as unknown as Record<string, unknown>,
      })
      const claim = makeOIR({
        id: `claim_${input.run_id}_${index + 1}`, type: "Claim", run_id: input.run_id,
        parent_ids: [evidence.id], derived_from: [findingObject.id], payload: {
          statement: item.description, epistemic_label: item.epistemic_label, confidence: item.confidence,
          requires_follow_up: item.requires_follow_up, human_review_required: true,
        },
      })
      return [findingObject, claim]
    })
    const provenance = makeOIR({
      id: `provenance_${input.run_id}`, type: "Provenance", run_id: input.run_id,
      parent_ids: [artifact.id, studyObject.id, modelResult.id, validationObject.id, evidence.id],
      payload: {
        runtime: `jinxi/${config.version}`, model_adapter: runtime.model.id,
        prompt_composition_ids: [composition.id, repairCompositionId].filter(Boolean),
        source_sha256: sha256(input.bytes), created_at: Date.now(),
      },
    })
    const report = makeOIR({
      id: `report_${input.run_id}`, type: "Report", run_id: input.run_id,
      parent_ids: [evidence.id, provenance.id], status: result.analysis_status === "completed" ? "completed" : "needs_review",
      payload: { ...result, raw_model_output: undefined } as unknown as Record<string, unknown>,
    })
    const objects = [artifact, studyObject, modelResult, validationObject, evidence, ...findings, provenance, report]
    if (result.analysis_status === "requires_review") objects.push(makeOIR({
      id: `failure_${input.run_id}`, type: "Failure", run_id: input.run_id, parent_ids: [validationObject.id], status: "needs_review",
      payload: { code: "OUTPUT_SCHEMA_INVALID", strategy: "human", model_outputs_accepted: false },
    }))
    runtime.store.putObjects(objects)
  })

  task.status = result.analysis_status === "completed" ? "completed" : "needs_review"
  task.updated_at = Date.now()
  runtime.store.putObject(task)
  result = { ...result, oir_object_count: runtime.store.trace(input.run_id).object_count }
  runtime.store.updateRun(input.run_id, result.analysis_status === "completed" ? "completed" : "needs_review", result)
  runtime.store.appendEvent(input.run_id, "run.result", result)
  emit("run.result", result)
  return result
}
