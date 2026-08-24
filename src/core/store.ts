import { Database } from "bun:sqlite"
import { mkdirSync } from "node:fs"
import { dirname } from "node:path"
import { config } from "../config.ts"
import type { ChatLanguage, ChatMessageRecord, ChatRole, ChatThreadRecord, OIRObject, OIRStatus, OIRType, PackageManifest, ProducerRef, PromptComposition, RunRecord } from "./contracts.ts"
import { stableId } from "./utils.ts"

mkdirSync(dirname(config.databasePath), { recursive: true })

export class OIRStore {
  readonly database: Database

  constructor(path = config.databasePath) {
    this.database = new Database(path, { create: true, strict: true })
    this.database.exec("PRAGMA journal_mode = WAL")
    this.database.exec("PRAGMA foreign_keys = ON")
    this.database.exec("PRAGMA busy_timeout = 5000")
    this.migrate()
  }

  private migrate(): void {
    this.database.exec(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version INTEGER PRIMARY KEY,
        name TEXT NOT NULL,
        applied_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS oir_objects (
        id TEXT PRIMARY KEY,
        type TEXT NOT NULL,
        run_id TEXT NOT NULL,
        data JSON NOT NULL,
        created_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_oir_run ON oir_objects(run_id, created_at, type);
      CREATE TABLE IF NOT EXISTS runs (
        run_id TEXT PRIMARY KEY,
        status TEXT NOT NULL,
        source_name TEXT NOT NULL,
        source_mime TEXT NOT NULL,
        source_sha256 TEXT NOT NULL,
        body_region TEXT NOT NULL,
        result JSON,
        failure JSON,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_runs_updated ON runs(updated_at DESC);
      CREATE TABLE IF NOT EXISTS run_events (
        sequence INTEGER PRIMARY KEY AUTOINCREMENT,
        run_id TEXT NOT NULL,
        event TEXT NOT NULL,
        data JSON NOT NULL,
        created_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_events_run ON run_events(run_id, sequence);
      CREATE TABLE IF NOT EXISTS prompt_compositions (
        id TEXT PRIMARY KEY,
        run_id TEXT NOT NULL,
        data JSON NOT NULL,
        created_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_prompt_run ON prompt_compositions(run_id, created_at);
      CREATE TABLE IF NOT EXISTS package_state (
        package_id TEXT PRIMARY KEY,
        version TEXT NOT NULL,
        enabled INTEGER NOT NULL,
        manifest JSON NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS app_settings (
        key TEXT PRIMARY KEY,
        data JSON NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS chat_threads (
        run_id TEXT PRIMARY KEY,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        FOREIGN KEY(run_id) REFERENCES runs(run_id) ON DELETE CASCADE
      );
      CREATE TABLE IF NOT EXISTS chat_messages (
        message_id TEXT PRIMARY KEY,
        run_id TEXT NOT NULL,
        role TEXT NOT NULL CHECK(role IN ('user','assistant')),
        content TEXT NOT NULL,
        language TEXT NOT NULL CHECK(language IN ('zh-CN','en')),
        model_id TEXT,
        created_at INTEGER NOT NULL,
        FOREIGN KEY(run_id) REFERENCES chat_threads(run_id) ON DELETE CASCADE
      );
      CREATE INDEX IF NOT EXISTS idx_chat_messages_run ON chat_messages(run_id, created_at, message_id);
      INSERT OR IGNORE INTO schema_migrations(version, name, applied_at)
      VALUES (1, 'jinxi-foundation', unixepoch('subsec') * 1000);
      INSERT OR IGNORE INTO schema_migrations(version, name, applied_at)
      VALUES (2, 'result-grounded-chat', unixepoch('subsec') * 1000);
    `)
  }

  beginRun(run: RunRecord): void {
    this.database.prepare(`
      INSERT INTO runs(run_id,status,source_name,source_mime,source_sha256,body_region,result,failure,created_at,updated_at)
      VALUES(?,?,?,?,?,?,?,?,?,?)
    `).run(run.run_id, run.status, run.source_name, run.source_mime, run.source_sha256, run.body_region, null, null, run.created_at, run.updated_at)
  }

  updateRun(runId: string, status: OIRStatus, result?: unknown, failure?: unknown): void {
    this.database.prepare("UPDATE runs SET status=?, result=?, failure=?, updated_at=? WHERE run_id=?")
      .run(status, result === undefined ? null : JSON.stringify(result), failure === undefined ? null : JSON.stringify(failure), Date.now(), runId)
  }

  getRun(runId: string): RunRecord | null {
    const row = this.database.prepare("SELECT * FROM runs WHERE run_id=?").get(runId) as Record<string, unknown> | null
    return row ? this.decodeRun(row) : null
  }

  listRuns(limit = 30): RunRecord[] {
    const safeLimit = Math.min(100, Math.max(1, Math.floor(limit)))
    return (this.database.prepare("SELECT * FROM runs ORDER BY updated_at DESC LIMIT ?").all(safeLimit) as Array<Record<string, unknown>>)
      .map((row) => this.decodeRun(row))
  }

  private decodeRun(row: Record<string, unknown>): RunRecord {
    return {
      run_id: String(row.run_id),
      status: String(row.status) as OIRStatus,
      source_name: String(row.source_name),
      source_mime: String(row.source_mime),
      source_sha256: String(row.source_sha256),
      body_region: String(row.body_region),
      created_at: Number(row.created_at),
      updated_at: Number(row.updated_at),
      ...(row.result ? { result: JSON.parse(String(row.result)) } : {}),
      ...(row.failure ? { failure: JSON.parse(String(row.failure)) } : {}),
    }
  }

  putObject(object: OIRObject): void {
    this.database.prepare("INSERT OR REPLACE INTO oir_objects(id,type,run_id,data,created_at) VALUES(?,?,?,?,?)")
      .run(object.id, object.type, object.run_id, JSON.stringify(object), object.created_at)
  }

  putObjects(objects: OIRObject[]): void {
    const insert = this.database.prepare("INSERT OR REPLACE INTO oir_objects(id,type,run_id,data,created_at) VALUES(?,?,?,?,?)")
    this.database.transaction((items: OIRObject[]) => {
      for (const object of items) insert.run(object.id, object.type, object.run_id, JSON.stringify(object), object.created_at)
    })(objects)
  }

  trace(runId: string): { run_id: string; object_count: number; objects: OIRObject[]; edges: Array<{ from: string; to: string; relation: string }> } {
    const rows = this.database.prepare("SELECT data FROM oir_objects WHERE run_id=? ORDER BY created_at,id").all(runId) as Array<{ data: string }>
    const objects = rows.map((row) => JSON.parse(row.data) as OIRObject)
    const edges = objects.flatMap((object) => [
      ...object.parent_ids.map((parent) => ({ from: parent, to: object.id, relation: "parent" })),
      ...object.derived_from.map((source) => ({ from: source, to: object.id, relation: "derived_from" })),
    ])
    return { run_id: runId, object_count: objects.length, objects, edges }
  }

  appendEvent(runId: string, event: string, data: unknown): number {
    const result = this.database.prepare("INSERT INTO run_events(run_id,event,data,created_at) VALUES(?,?,?,?)")
      .run(runId, event, JSON.stringify(data), Date.now())
    return Number(result.lastInsertRowid)
  }

  events(runId: string, after = 0): Array<{ sequence: number; event: string; data: unknown; created_at: number }> {
    const rows = this.database.prepare("SELECT sequence,event,data,created_at FROM run_events WHERE run_id=? AND sequence>? ORDER BY sequence")
      .all(runId, after) as Array<{ sequence: number; event: string; data: string; created_at: number }>
    return rows.map((row) => ({ ...row, data: JSON.parse(row.data) }))
  }

  savePrompt(composition: PromptComposition): void {
    this.database.prepare("INSERT OR REPLACE INTO prompt_compositions(id,run_id,data,created_at) VALUES(?,?,?,?)")
      .run(composition.id, composition.run_id, JSON.stringify(composition), composition.created_at)
  }

  prompts(runId: string): PromptComposition[] {
    return (this.database.prepare("SELECT data FROM prompt_compositions WHERE run_id=? ORDER BY created_at").all(runId) as Array<{ data: string }>)
      .map((row) => JSON.parse(row.data) as PromptComposition)
  }

  syncPackage(manifest: PackageManifest): void {
    const existing = this.database.prepare("SELECT enabled FROM package_state WHERE package_id=?").get(manifest.id) as { enabled: number } | null
    const enabled = existing ? existing.enabled : manifest.enabled_by_default ? 1 : 0
    this.database.prepare("INSERT OR REPLACE INTO package_state(package_id,version,enabled,manifest,updated_at) VALUES(?,?,?,?,?)")
      .run(manifest.id, manifest.version, enabled, JSON.stringify(manifest), Date.now())
  }

  packageStates(): Array<{ manifest: PackageManifest; enabled: boolean; updated_at: number }> {
    const rows = this.database.prepare("SELECT manifest,enabled,updated_at FROM package_state ORDER BY package_id").all() as Array<{ manifest: string; enabled: number; updated_at: number }>
    return rows.map((row) => ({ manifest: JSON.parse(row.manifest), enabled: row.enabled === 1, updated_at: row.updated_at }))
  }

  setPackageEnabled(packageId: string, enabled: boolean): boolean {
    const result = this.database.prepare("UPDATE package_state SET enabled=?,updated_at=? WHERE package_id=?").run(enabled ? 1 : 0, Date.now(), packageId)
    return result.changes > 0
  }

  getSetting<T>(key: string): { data: T; updated_at: number } | null {
    const row = this.database.prepare("SELECT data,updated_at FROM app_settings WHERE key=?").get(key) as { data: string; updated_at: number } | null
    return row ? { data: JSON.parse(row.data) as T, updated_at: Number(row.updated_at) } : null
  }

  setSetting<T>(key: string, data: T): number {
    const updatedAt = Date.now()
    this.database.prepare("INSERT OR REPLACE INTO app_settings(key,data,updated_at) VALUES(?,?,?)")
      .run(key, JSON.stringify(data), updatedAt)
    return updatedAt
  }

  deleteSetting(key: string): boolean {
    return this.database.prepare("DELETE FROM app_settings WHERE key=?").run(key).changes > 0
  }

  appendChatMessage(input: {
    run_id: string
    role: ChatRole
    content: string
    language: ChatLanguage
    model_id?: string
  }): ChatMessageRecord {
    const now = Date.now()
    const message: ChatMessageRecord = {
      message_id: stableId("chat_message"),
      run_id: input.run_id,
      role: input.role,
      content: input.content,
      language: input.language,
      ...(input.model_id ? { model_id: input.model_id } : {}),
      created_at: now,
    }
    this.database.transaction(() => {
      this.database.prepare("INSERT OR IGNORE INTO chat_threads(run_id,created_at,updated_at) VALUES(?,?,?)")
        .run(input.run_id, now, now)
      this.database.prepare("UPDATE chat_threads SET updated_at=? WHERE run_id=?").run(now, input.run_id)
      this.database.prepare("INSERT INTO chat_messages(message_id,run_id,role,content,language,model_id,created_at) VALUES(?,?,?,?,?,?,?)")
        .run(message.message_id, message.run_id, message.role, message.content, message.language, message.model_id ?? null, message.created_at)
    })()
    return message
  }

  chatThread(runId: string, limit = 100): ChatThreadRecord {
    const safeLimit = Math.min(200, Math.max(1, Math.floor(limit)))
    const thread = this.database.prepare("SELECT created_at,updated_at FROM chat_threads WHERE run_id=?").get(runId) as { created_at: number; updated_at: number } | null
    const rows = this.database.prepare(`
      SELECT message_id,run_id,role,content,language,model_id,created_at FROM (
        SELECT message_id,run_id,role,content,language,model_id,created_at
        FROM chat_messages WHERE run_id=? ORDER BY created_at DESC,message_id DESC LIMIT ?
      ) ORDER BY created_at,message_id
    `).all(runId, safeLimit) as Array<Record<string, unknown>>
    const messages = rows.map((row): ChatMessageRecord => ({
      message_id: String(row.message_id),
      run_id: String(row.run_id),
      role: String(row.role) as ChatRole,
      content: String(row.content),
      language: String(row.language) as ChatLanguage,
      ...(row.model_id ? { model_id: String(row.model_id) } : {}),
      created_at: Number(row.created_at),
    }))
    return {
      run_id: runId,
      created_at: Number(thread?.created_at ?? 0),
      updated_at: Number(thread?.updated_at ?? 0),
      messages,
    }
  }

  clearChat(runId: string): number {
    let removed = 0
    this.database.transaction(() => {
      removed = this.database.prepare("DELETE FROM chat_messages WHERE run_id=?").run(runId).changes
      this.database.prepare("DELETE FROM chat_threads WHERE run_id=?").run(runId)
    })()
    return removed
  }

  close(): void {
    this.database.close(false)
  }
}

export function makeOIR<T extends Record<string, unknown>>(input: {
  type: OIRType
  run_id: string
  payload: T
  id?: string
  parent_ids?: string[]
  derived_from?: string[]
  status?: OIRStatus
  producer?: ProducerRef
  metadata?: Record<string, unknown>
  created_at?: number
}): OIRObject<T> {
  const now = input.created_at ?? Date.now()
  return {
    id: input.id ?? stableId(input.type.toLowerCase()),
    type: input.type,
    schema_version: "2.0.0",
    object_version: 1,
    run_id: input.run_id,
    parent_ids: input.parent_ids ?? [],
    derived_from: input.derived_from ?? [],
    status: input.status ?? "completed",
    created_at: now,
    updated_at: now,
    producer: input.producer ?? { kind: "runtime", id: "jinxi.runtime", version: config.version },
    payload: input.payload,
    metadata: input.metadata ?? {},
  }
}
