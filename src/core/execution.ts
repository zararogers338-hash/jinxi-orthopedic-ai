import type { ExecutionStep, FailureCode, FailureRecord } from "./contracts.ts"
import type { OIRStore } from "./store.ts"
import { makeOIR } from "./store.ts"

export type ExecutionEmitter = (event: string, data: unknown) => void

export class ExecutionGraph {
  private readonly steps = new Map<string, ExecutionStep>()

  constructor(
    readonly runId: string,
    private readonly store: OIRStore,
    private readonly emit: ExecutionEmitter,
  ) {}

  snapshot(): ExecutionStep[] {
    return [...this.steps.values()]
  }

  async step<T>(
    id: string,
    label: string,
    operation: (attempt: number) => Promise<T> | T,
    options: { retries?: number; failureCode?: FailureCode; fallback?: () => Promise<T> | T } = {},
  ): Promise<T> {
    const step: ExecutionStep = { id, label, kind: options.retries ? "retry" : options.fallback ? "fallback" : "sequential", status: "pending", attempt: 0 }
    this.steps.set(id, step)
    const maxAttempts = 1 + Math.max(0, options.retries ?? 0)
    let lastError: unknown
    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      step.attempt = attempt
      step.status = "running"
      step.started_at = Date.now()
      this.record(step, "step.started")
      try {
        const result = await operation(attempt)
        step.status = "completed"
        step.completed_at = Date.now()
        this.record(step, "step.completed")
        return result
      } catch (error) {
        lastError = error
        const failure: FailureRecord = {
          code: options.failureCode ?? "INTERNAL_ERROR",
          message: error instanceof Error ? error.message : String(error),
          retryable: attempt < maxAttempts,
          strategy: attempt < maxAttempts ? "retry" : options.fallback ? "fallback" : "abort",
        }
        step.failure = failure
        this.record(step, attempt < maxAttempts ? "step.retry" : "step.failed")
      }
    }
    if (options.fallback) {
      const result = await options.fallback()
      step.status = "completed"
      step.completed_at = Date.now()
      this.record(step, "step.fallback.completed")
      return result
    }
    step.status = "failed"
    step.completed_at = Date.now()
    this.record(step, "step.failed")
    throw lastError
  }

  async boundedParallel<T>(id: string, label: string, operations: Array<() => Promise<T>>, concurrency = 2): Promise<T[]> {
    const output = new Array<T>(operations.length)
    let cursor = 0
    const workers = Array.from({ length: Math.min(Math.max(1, concurrency), operations.length) }, async () => {
      while (cursor < operations.length) {
        const index = cursor++
        const operation = operations[index]
        if (operation) output[index] = await operation()
      }
    })
    return this.step(id, label, async () => {
      await Promise.all(workers)
      return output
    })
  }

  checkpoint(name: string, payload: Record<string, unknown>): void {
    const object = makeOIR({ type: "Artifact", run_id: this.runId, status: "completed", payload: { kind: "checkpoint", name, ...payload } })
    this.store.putObject(object)
    this.emit("checkpoint", { id: object.id, name })
    this.store.appendEvent(this.runId, "checkpoint", { id: object.id, name })
  }

  private record(step: ExecutionStep, event: string): void {
    const data = { ...step }
    this.emit(event, data)
    this.store.appendEvent(this.runId, event, data)
    this.store.putObject(makeOIR({
      id: `step_${this.runId}_${step.id}`,
      type: "Step",
      run_id: this.runId,
      status: step.status,
      payload: data as unknown as Record<string, unknown>,
    }))
  }
}
