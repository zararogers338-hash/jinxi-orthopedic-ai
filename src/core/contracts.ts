export type OIRType =
  | "Task" | "Step" | "Claim" | "Evidence" | "Artifact" | "Measurement"
  | "Decision" | "Conflict" | "Failure" | "Uncertainty" | "ValidationResult"
  | "Dependency" | "Provenance" | "HumanInput" | "ToolResult" | "ModelResult"
  | "PromptComposition" | "MedicalStudy" | "MedicalFinding" | "Report"

export type OIRStatus = "pending" | "running" | "completed" | "failed" | "needs_review" | "aborted"

export interface OIRObject<T = Record<string, unknown>> {
  id: string
  type: OIRType
  schema_version: "2.0.0"
  object_version: number
  run_id: string
  parent_ids: string[]
  derived_from: string[]
  status: OIRStatus
  created_at: number
  updated_at: number
  producer: ProducerRef
  payload: T
  metadata: Record<string, unknown>
}

export interface ProducerRef {
  kind: "runtime" | "model" | "tool" | "validator" | "human"
  id: string
  version: string
}

export type FailureCode =
  | "MODEL_TIMEOUT" | "MODEL_REFUSAL" | "MODEL_UNAVAILABLE" | "OUTPUT_SCHEMA_INVALID"
  | "TOOL_FAILURE" | "TOOL_TIMEOUT" | "DEPENDENCY_MISSING" | "VALIDATION_FAILED"
  | "EVIDENCE_INSUFFICIENT" | "CONTEXT_OVERFLOW" | "BUDGET_EXHAUSTED"
  | "PERMISSION_DENIED" | "HUMAN_REQUIRED" | "CONFLICT_UNRESOLVED"
  | "IMAGE_INVALID" | "IMAGE_TYPE_UNSUPPORTED" | "DICOM_PARSE_FAILED" | "INTERNAL_ERROR"

export interface FailureRecord {
  code: FailureCode
  message: string
  retryable: boolean
  strategy: "retry" | "fallback" | "degrade" | "replan" | "human" | "abort"
  details?: Record<string, unknown>
}

export type PromptScope = "constitution" | "runtime" | "vertical" | "capability" | "task" | "validator"
export type TrustBoundary = "trusted_instruction" | "user_input" | "retrieved_content" | "tool_output" | "external_content"

export interface PromptAsset {
  id: string
  name: string
  version: string
  scope: PromptScope
  priority: number
  content: string
  required_variables: string[]
  allowed_variables: string[]
  dependencies: string[]
  compatibility: string
  token_budget: number
  trust: TrustBoundary
  override: "deny" | "append" | "replace-lower-priority"
}

export interface PromptLayerTrace {
  id: string
  version: string
  scope: PromptScope
  priority: number
  sha256: string
  estimated_tokens: number
  trust: TrustBoundary
}

export interface PromptComposition {
  id: string
  run_id: string
  final_prompt: string
  final_sha256: string
  estimated_tokens: number
  layers: PromptLayerTrace[]
  variables: Record<string, string>
  created_at: number
}

export interface PermissionSpec {
  filesystem: { read: string[]; write: string[] }
  network: { allowed: boolean; domains: string[] }
  subprocess: boolean
  gpu: boolean
  secrets: string[]
  sensitive_data: boolean
}

export interface ToolContract {
  id: string
  version: string
  description: string
  input_schema: Record<string, unknown>
  output_schema: Record<string, unknown>
  side_effects: string[]
  permissions: PermissionSpec
  deterministic: boolean
  timeout_ms: number
  retry: { max_attempts: number; backoff_ms: number }
  failure_modes: FailureCode[]
  validators: string[]
  provenance: "required" | "optional"
}

export type PackageKind = "skill" | "agent" | "tool" | "model-adapter" | "workflow" | "validator" | "policy" | "ui-extension" | "vertical-profile"

export interface PackageManifest {
  schema_version: "1.0.0"
  id: string
  name: string
  version: string
  kind: PackageKind
  description: string
  compatibility: string
  trust_level: "core" | "verified" | "local" | "untrusted"
  enabled_by_default: boolean
  dependencies: Record<string, string>
  permissions: PermissionSpec
  prompts: string[]
  tools: string[]
  validators: string[]
  ui_extensions: string[]
  entrypoints: Record<string, string>
}

export interface ValidatorContext<T> {
  run_id: string
  value: T
  artifacts: Record<string, unknown>
}

export interface ValidationIssue {
  path: string
  code: string
  message: string
  severity: "info" | "warning" | "error"
}

export interface ValidationResult<T = unknown> {
  validator_id: string
  validator_version: string
  passed: boolean
  deterministic: boolean
  value: T
  issues: ValidationIssue[]
  duration_ms: number
}

export interface Validator<T> {
  id: string
  version: string
  deterministic: boolean
  validate(context: ValidatorContext<T>): Promise<ValidationResult<T>> | ValidationResult<T>
}

export type ExecutionStepKind = "sequential" | "bounded_parallel" | "condition" | "retry" | "fallback" | "validate" | "human_gate" | "checkpoint"
export interface ExecutionStep {
  id: string
  label: string
  kind: ExecutionStepKind
  status: OIRStatus
  attempt: number
  started_at?: number
  completed_at?: number
  failure?: FailureRecord
}

export interface RunRecord {
  run_id: string
  status: OIRStatus
  source_name: string
  source_mime: string
  source_sha256: string
  body_region: string
  created_at: number
  updated_at: number
  result?: unknown
  failure?: FailureRecord
}

export type ChatLanguage = "zh-CN" | "en"
export type ChatRole = "user" | "assistant"

export interface ChatMessageRecord {
  message_id: string
  run_id: string
  role: ChatRole
  content: string
  language: ChatLanguage
  model_id?: string
  created_at: number
}

export interface ChatThreadRecord {
  run_id: string
  created_at: number
  updated_at: number
  messages: ChatMessageRecord[]
}
