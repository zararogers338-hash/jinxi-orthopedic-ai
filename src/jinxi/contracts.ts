export type SupportedMime = "image/jpeg" | "image/png" | "image/webp" | "image/dicom"
export type Severity = "normal" | "mild" | "moderate" | "severe" | "critical"
export type EpistemicLabel = "INFERRED" | "HYPOTHESIS"
export type OutputLanguage = "zh-CN" | "en"

export interface DICOMPatientInfo {
  patient_id: string
  patient_name?: string
  birth_date?: string
  sex?: string
}

export interface DICOMStudyInfo {
  study_instance_uid: string
  modality: string
  study_date?: string
  study_description?: string
  body_part?: string
  view_position?: string
  institution_name?: string
}

export interface DICOMImage {
  rows: number
  columns: number
  bits_allocated: number
  photometric_interpretation: string
  pixel_spacing?: [number, number]
  window_center?: number
  window_width?: number
  pixel_data_base64: string
  pixel_data_mime: "image/jpeg" | "image/png"
}

export interface DICOMStudy {
  patient: DICOMPatientInfo
  study: DICOMStudyInfo
  images: DICOMImage[]
  raw_tags: Record<string, unknown>
  source_path: string
  loaded_at: number
}

export interface StructuredFinding {
  finding_id: string
  body_region: string
  finding_type: string
  severity: Severity
  confidence: number
  description: string
  requires_follow_up: boolean
  epistemic_label: EpistemicLabel
  bounding_region?: { x: number; y: number; width: number; height: number }
}

export interface ParsedAnalysis {
  overall_impression: string
  findings: StructuredFinding[]
  recommendations: string[]
  confidence_overall: number
}

export interface OutputValidationSummary {
  status: "valid" | "repaired" | "requires_review"
  attempts: 1 | 2
  initial_stop_reason: "end_turn" | "max_tokens" | "other"
  final_stop_reason: "end_turn" | "max_tokens" | "other"
  initial_output_sha256: string
  final_output_sha256: string
  validators: Array<{ id: string; passed: boolean; issues: number }>
  warnings: string[]
}

export interface JinxiAnalysisResult {
  run_id: string
  study_uid: string
  modality: string
  body_part: string
  overall_impression: string
  findings: StructuredFinding[]
  recommendations: string[]
  confidence_overall: number
  model_id: string
  analyzed_at: number
  human_review_required: true
  analysis_status: "completed" | "requires_review"
  output_validation: OutputValidationSummary
  prompt_composition_id: string
  oir_object_count: number
  output_language: OutputLanguage
}

export interface AnalysisInput {
  run_id: string
  bytes: Uint8Array
  mime_type: SupportedMime
  source_name: string
  clinical_context: string
  analysis_targets: string[]
  body_region: string
  output_language: OutputLanguage
}

export interface VisionImage {
  data: string
  mime_type: "image/png" | "image/jpeg" | "image/webp"
  encoding: "base64"
}
