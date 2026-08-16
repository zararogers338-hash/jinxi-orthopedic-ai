import type { ValidationIssue, ValidationResult, Validator, ValidatorContext } from "./contracts.ts"

export class ValidatorPipeline<T> {
  constructor(private readonly validators: Validator<T>[]) {}

  async run(context: ValidatorContext<T>): Promise<{ value: T; passed: boolean; results: ValidationResult<T>[] }> {
    let value = context.value
    const results: ValidationResult<T>[] = []
    for (const validator of this.validators) {
      const result = await validator.validate({ ...context, value })
      value = result.value
      results.push(result)
      if (!result.passed && result.issues.some((issue) => issue.severity === "error")) break
    }
    return { value, passed: results.every((result) => result.passed), results }
  }
}

export function validation<T>(input: {
  validator: Validator<T>
  value: T
  issues: ValidationIssue[]
  startedAt: number
}): ValidationResult<T> {
  return {
    validator_id: input.validator.id,
    validator_version: input.validator.version,
    deterministic: input.validator.deterministic,
    passed: input.issues.every((issue) => issue.severity !== "error"),
    value: input.value,
    issues: input.issues,
    duration_ms: Date.now() - input.startedAt,
  }
}
