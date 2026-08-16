export type PlanStepType = "sequential" | "bounded_parallel" | "condition" | "retry" | "fallback" | "validate" | "human_gate" | "checkpoint"

export interface PlanStep {
  id: string
  type: PlanStepType
  capability: string
  label: string
  inputs: string[]
  outputs: string[]
  depends_on: string[]
  validator?: string
}

export interface ExecutionPlan {
  plan_id: string
  task_id: string
  mode: string
  complexity_score: number
  steps: PlanStep[]
  review_gates: string[]
  stop_conditions: string[]
  agent_count_estimate: string
  classification: string[]
  created_at: number
  source: "yuheng_v1_adapter" | "yuheng_v2_policy"
}

export interface YuhengAmplificationOutput {
  status: string
  task_id: string
  findings: Array<{
    classification: string[]
    complexity_score: { total: number; level: string; subscores: Record<string, number> }
    agent_count_estimate: string
    decision_path: {
      mode: string
      main_path: string[]
      review_gates: string[]
      stop_conditions: string[]
    }
  }>
}

/** Compatibility adapter for the original prompt-amplifier output. */
export function adaptYuhengToExecutionPlan(output: YuhengAmplificationOutput): ExecutionPlan | null {
  if (output.status !== "SUCCESS" || !output.findings.length) return null
  const finding = output.findings[0]!
  const main: PlanStep[] = finding.decision_path.main_path.map((capability, index) => ({
    id: `step_${index}`,
    type: "sequential",
    capability,
    label: capability,
    inputs: [],
    outputs: [],
    depends_on: index ? [`step_${index - 1}`] : [],
  }))
  const review: PlanStep[] = finding.decision_path.review_gates.map((capability, index) => {
    const offset = main.length + index
    return {
      id: `step_${offset}`,
      type: "validate",
      capability,
      label: capability,
      inputs: [],
      outputs: [],
      depends_on: offset ? [`step_${offset - 1}`] : [],
      validator: capability,
    }
  })
  return {
    plan_id: `plan_${output.task_id}`,
    task_id: output.task_id,
    mode: finding.decision_path.mode,
    complexity_score: finding.complexity_score.total,
    steps: [...main, ...review],
    review_gates: finding.decision_path.review_gates,
    stop_conditions: finding.decision_path.stop_conditions,
    agent_count_estimate: finding.agent_count_estimate,
    classification: finding.classification,
    created_at: Date.now(),
    source: "yuheng_v1_adapter",
  }
}

export interface PlanningInput {
  task_id: string
  classification: string[]
  complexity_score: number
  capabilities: string[]
  validators: string[]
  budget: { max_steps: number; max_parallel: number; max_model_calls: number }
  human_review_required: boolean
}

/** Yuheng v2 is deliberately finite: it selects capabilities and gates; it does not spawn agents. */
export function planWithYuheng(input: PlanningInput): ExecutionPlan {
  const selected = input.capabilities.slice(0, Math.max(1, input.budget.max_steps - input.validators.length - 1))
  const steps: PlanStep[] = selected.map((capability, index) => ({
    id: `step_${index}`,
    type: index === 0 || input.budget.max_parallel <= 1 ? "sequential" : "bounded_parallel",
    capability,
    label: capability,
    inputs: index ? [`step_${index - 1}.output`] : ["task"],
    outputs: [`${capability}.output`],
    depends_on: index ? [`step_${index - 1}`] : [],
  }))
  for (const validator of input.validators) {
    const index = steps.length
    steps.push({ id: `step_${index}`, type: "validate", capability: validator, label: validator, inputs: index ? [`step_${index - 1}.output`] : ["task"], outputs: [`${validator}.result`], depends_on: index ? [`step_${index - 1}`] : [], validator })
  }
  if (input.human_review_required) {
    const index = steps.length
    steps.push({ id: `step_${index}`, type: "human_gate", capability: "human.review", label: "Human review", inputs: index ? [`step_${index - 1}.output`] : ["task"], outputs: ["human.decision"], depends_on: index ? [`step_${index - 1}`] : [] })
  }
  return {
    plan_id: `plan_${input.task_id}`,
    task_id: input.task_id,
    mode: input.complexity_score >= 7 ? "DEEP_RESEARCH" : input.complexity_score >= 4 ? "FOCUSED_RESEARCH" : "RAPID_TRIAGE",
    complexity_score: input.complexity_score,
    steps: steps.slice(0, input.budget.max_steps),
    review_gates: input.validators,
    stop_conditions: ["task complete", "validation failed without retry", "budget exhausted", "human gate declined"],
    agent_count_estimate: "0 (deterministic runtime; Cloud opt-in only)",
    classification: input.classification,
    created_at: Date.now(),
    source: "yuheng_v2_policy",
  }
}

export function isHumanApprovalRequired(output: Pick<YuhengAmplificationOutput, "status">): boolean {
  return output.status === "HUMAN_APPROVAL_REQUIRED"
}
