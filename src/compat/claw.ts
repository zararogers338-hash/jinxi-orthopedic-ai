import type { OIRStore } from "../core/store.ts"
import { makeOIR } from "../core/store.ts"
import { sha256, stableId } from "../core/utils.ts"

export const YUHENG_AGENT_NAME = "obsidian-prompt-amplifier"
export const MAX_ACTIVE_AGENTS = 75
export const CLOUD_MEMBER_LIMIT_MAX = 6

export type CloudStatus = "FORMING" | "ACTIVE" | "REVIEWING" | "COMPLETED" | "FAILED" | "ABORTED" | "ARCHIVED" | "DESTROYED"
export type CloudType = "audit" | "engineering" | "research" | "evidence" | "release" | "red_team"
export interface AgentRef { id: string; agentType: string }
export interface CloudMember { ref: AgentRef; role: string; joined_at: number; released_at?: number; sealed_verdict?: string }
export interface Cloud {
  cloud_id: string
  cloud_type: CloudType
  purpose: string
  members: CloudMember[]
  member_limit: number
  token_budget: number
  tokens_used: number
  max_rounds: number
  rounds_used: number
  created_at: number
  expires_at: number
  status: CloudStatus
  audit_target?: string
  final_report?: string
}
export interface ClawMessage { id: string; session_id: string; from: string; to: string; kind: string; signature: string; payload: string; evidence_refs: string[]; round: number; at: number }
export interface ClawSession { session_id: string; cloud_id: string; party_a: string; party_b: string; max_rounds: number; messages: ClawMessage[]; closed_at?: number }
export interface CallLease { lease_id: string; cloud_id: string; agent_id: string; max_requests: number; max_tokens: number; used_requests: number; used_tokens: number; expires_at: number; revoked_at?: number }

export class ClawError extends Error {
  constructor(readonly code: string, message: string) { super(message); this.name = "ClawError" }
}

export class ClawManager {
  private readonly clouds = new Map<string, Cloud>()
  private readonly sessions = new Map<string, ClawSession>()
  private readonly leases = new Map<string, CallLease>()
  private readonly events: Array<{ sequence: number; at: number; type: string; cloud_id?: string; data: Record<string, unknown> }> = []

  constructor(private readonly store?: OIRStore, private readonly runId = "claw-governance") {}

  createCloud(input: { cloud_type: CloudType; purpose: string; token_budget: number; member_limit?: number; max_rounds?: number; max_lifetime_ms?: number; audit_target?: string }): Cloud {
    const memberLimit = input.member_limit ?? 4
    if (memberLimit < 1 || memberLimit > CLOUD_MEMBER_LIMIT_MAX) this.fail("CLOUD_MEMBER_LIMIT_REACHED", `member_limit must be 1..${CLOUD_MEMBER_LIMIT_MAX}`)
    if (input.token_budget <= 0) this.fail("BUDGET_EXHAUSTED", "token_budget must be positive")
    if (this.activeAgentCount() >= MAX_ACTIVE_AGENTS) this.fail("CAPACITY_HARD_STOP", "active agent ceiling reached")
    const now = Date.now()
    const cloud: Cloud = {
      cloud_id: stableId("cloud"), cloud_type: input.cloud_type, purpose: input.purpose, members: [], member_limit: memberLimit,
      token_budget: input.token_budget, tokens_used: 0, max_rounds: input.max_rounds ?? 8, rounds_used: 0,
      created_at: now, expires_at: now + (input.max_lifetime_ms ?? 30 * 60 * 1000), status: "FORMING", audit_target: input.audit_target,
    }
    this.clouds.set(cloud.cloud_id, cloud)
    this.record("cloud.created", { purpose: cloud.purpose }, cloud.cloud_id)
    return structuredClone(cloud)
  }

  joinCloud(cloudId: string, ref: AgentRef, role: string): Cloud {
    const cloud = this.live(cloudId)
    if (ref.agentType === YUHENG_AGENT_NAME) this.fail("CONTROL_PLANE_ENTITY_CANNOT_JOIN_CLOUD", "Yuheng remains on the control plane", cloudId)
    if (!new Set<CloudStatus>(["FORMING", "ACTIVE"]).has(cloud.status)) this.fail("CLOUD_NOT_ACTIVE", `cloud is ${cloud.status}`, cloudId)
    if (cloud.members.length >= cloud.member_limit) this.fail("CLOUD_MEMBER_LIMIT_REACHED", "cloud member limit reached", cloudId)
    for (const other of this.clouds.values()) {
      if (["FORMING", "ACTIVE", "REVIEWING"].includes(other.status) && other.members.some((member) => member.ref.id === ref.id && !member.released_at)) this.fail("AGENT_ALREADY_IN_ACTIVE_CLOUD", `agent belongs to ${other.cloud_id}`, cloudId)
    }
    if (cloud.audit_target) {
      const target = this.clouds.get(cloud.audit_target)
      if (target?.members.some((member) => member.ref.id === ref.id)) this.fail("SELF_AUDIT_FORBIDDEN", "target member cannot audit its own work", cloudId)
    }
    cloud.members.push({ ref: { ...ref }, role, joined_at: Date.now() })
    this.record("member.joined", { agent_id: ref.id, role }, cloudId)
    return structuredClone(cloud)
  }

  activate(cloudId: string): Cloud { return this.transition(cloudId, "ACTIVE", ["FORMING"]) }
  beginReview(cloudId: string): Cloud { return this.transition(cloudId, "REVIEWING", ["ACTIVE"]) }
  archive(cloudId: string): Cloud { return this.transition(cloudId, "ARCHIVED", ["COMPLETED", "FAILED", "ABORTED"]) }

  complete(cloudId: string, report: string): Cloud {
    const cloud = this.live(cloudId)
    if (!["ACTIVE", "REVIEWING"].includes(cloud.status)) this.fail("INVALID_STATE_TRANSITION", `cannot complete from ${cloud.status}`, cloudId)
    cloud.status = "COMPLETED"
    cloud.final_report = report
    this.release(cloud)
    this.record("cloud.completed", { report_sha256: sha256(report) }, cloudId)
    return structuredClone(cloud)
  }

  issueLease(cloudId: string, agentId: string, limits: { max_requests: number; max_tokens: number; ttl_ms: number }): CallLease {
    const cloud = this.live(cloudId)
    if (!cloud.members.some((member) => member.ref.id === agentId)) this.fail("MEMBER_NOT_FOUND", "lease agent is not a member", cloudId)
    if (limits.max_requests <= 0 || limits.max_tokens <= 0) this.fail("LEASE_EXHAUSTED", "lease limits must be positive", cloudId)
    const lease: CallLease = { lease_id: stableId("lease"), cloud_id: cloudId, agent_id: agentId, max_requests: limits.max_requests, max_tokens: limits.max_tokens, used_requests: 0, used_tokens: 0, expires_at: Date.now() + limits.ttl_ms }
    this.leases.set(lease.lease_id, lease)
    this.record("lease.issued", { lease_id: lease.lease_id, agent_id: agentId }, cloudId)
    return structuredClone(lease)
  }

  spend(leaseId: string, requests: number, tokens: number): CallLease {
    const lease = this.leases.get(leaseId)
    if (!lease || lease.revoked_at || lease.expires_at <= Date.now()) this.fail("LEASE_EXHAUSTED", "lease is missing, revoked or expired")
    const cloud = this.live(lease.cloud_id)
    if (lease.used_requests + requests > lease.max_requests || lease.used_tokens + tokens > lease.max_tokens) this.fail("LEASE_EXHAUSTED", "lease limit exceeded", cloud.cloud_id)
    if (cloud.tokens_used + tokens > cloud.token_budget) this.fail("BUDGET_EXHAUSTED", "cloud token budget exceeded", cloud.cloud_id)
    lease.used_requests += requests; lease.used_tokens += tokens; cloud.tokens_used += tokens
    this.record("lease.spent", { lease_id: leaseId, requests, tokens }, cloud.cloud_id)
    return structuredClone(lease)
  }

  openClaw(cloudId: string, a: string, b: string): ClawSession {
    const cloud = this.live(cloudId)
    if (cloud.status !== "ACTIVE") this.fail("CLOUD_NOT_ACTIVE", "Claw requires ACTIVE cloud", cloudId)
    const ids = new Set(cloud.members.map((member) => member.ref.id))
    if (!ids.has(a) || !ids.has(b) || a === b) this.fail("MEMBER_NOT_FOUND", "Claw parties must be distinct members", cloudId)
    const session: ClawSession = { session_id: stableId("claw"), cloud_id: cloudId, party_a: a, party_b: b, max_rounds: cloud.max_rounds, messages: [] }
    this.sessions.set(session.session_id, session)
    this.record("claw.opened", { session_id: session.session_id, a, b }, cloudId)
    return structuredClone(session)
  }

  send(sessionId: string, input: { from: string; to: string; kind: string; payload: string; evidence_refs?: string[] }): ClawMessage {
    const session = this.sessions.get(sessionId)
    if (!session || session.closed_at) this.fail("CLAW_CLOSED", "Claw session is closed")
    if (!new Set([session.party_a, session.party_b]).has(input.from) || !new Set([session.party_a, session.party_b]).has(input.to) || input.from === input.to) this.fail("PERMISSION_DENIED", "message parties do not match the Claw")
    const round = session.messages.length + 1
    if (round > session.max_rounds) this.fail("CLAW_ROUND_LIMIT", "Claw round limit reached", session.cloud_id)
    const signature = sha256(JSON.stringify({ from: input.from, to: input.to, kind: input.kind, payload: input.payload, evidence_refs: input.evidence_refs ?? [], round }))
    const message: ClawMessage = { id: stableId("message"), session_id: sessionId, from: input.from, to: input.to, kind: input.kind, payload: input.payload, evidence_refs: input.evidence_refs ?? [], round, at: Date.now(), signature }
    session.messages.push(message)
    const cloud = this.clouds.get(session.cloud_id)!
    cloud.rounds_used = Math.max(cloud.rounds_used, round)
    this.record("claw.message", { message_id: message.id, signature, kind: message.kind, evidence_refs: message.evidence_refs }, session.cloud_id)
    return structuredClone(message)
  }

  getCloud(id: string): Cloud { return structuredClone(this.requireCloud(id)) }
  listClouds(): Cloud[] { return [...this.clouds.values()].map((cloud) => structuredClone(cloud)) }
  log() { return structuredClone(this.events) }

  private requireCloud(id: string): Cloud { const cloud = this.clouds.get(id); if (!cloud) this.fail("CLOUD_NOT_FOUND", `cloud not found: ${id}`); return cloud }
  private live(id: string): Cloud { const cloud = this.requireCloud(id); if (cloud.expires_at <= Date.now()) this.fail("CLOUD_EXPIRED", "cloud lifetime exceeded", id); return cloud }
  private activeAgentCount(): number { const ids = new Set<string>(); for (const cloud of this.clouds.values()) if (["FORMING", "ACTIVE", "REVIEWING"].includes(cloud.status)) cloud.members.forEach((member) => { if (!member.released_at) ids.add(member.ref.id) }); return ids.size }
  private transition(id: string, status: CloudStatus, allowed: CloudStatus[]): Cloud { const cloud = this.live(id); if (!allowed.includes(cloud.status)) this.fail("INVALID_STATE_TRANSITION", `${cloud.status} -> ${status}`, id); const from = cloud.status; cloud.status = status; this.record("cloud.transition", { from, to: status }, id); return structuredClone(cloud) }
  private release(cloud: Cloud): void { const at = Date.now(); cloud.members = cloud.members.map((member) => ({ ...member, released_at: at })); for (const lease of this.leases.values()) if (lease.cloud_id === cloud.cloud_id && !lease.revoked_at) lease.revoked_at = at }
  private record(type: string, data: Record<string, unknown>, cloudId?: string): void {
    const event = { sequence: this.events.length + 1, at: Date.now(), type, cloud_id: cloudId, data }
    this.events.push(event)
    if (this.store) this.store.putObject(makeOIR({ type: type.includes("rejected") ? "ValidationResult" : "Decision", run_id: this.runId, status: type.includes("rejected") ? "failed" : "completed", payload: event as unknown as Record<string, unknown> }))
  }
  private fail(code: string, message: string, cloudId?: string): never { this.record("governance.rejected", { code, message }, cloudId); throw new ClawError(code, message) }
}
