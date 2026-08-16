interface ImportMeta {
  readonly dir: string
}

declare const process: {
  readonly argv: string[]
  readonly execPath: string
  env: Record<string, string | undefined>
  exitCode?: number
}

declare class Buffer extends Uint8Array {
  static from(value: string | ArrayBuffer | ArrayBufferView, encoding?: string): Buffer
  subarray(begin?: number, end?: number): Buffer
  toString(encoding?: string): string
}

declare namespace Bun {
  interface BunFile extends Blob {
    exists(): Promise<boolean>
    json<T = unknown>(): Promise<T>
    delete(): Promise<void>
  }

  class CryptoHasher {
    constructor(algorithm: string)
    update(value: string | ArrayBuffer | ArrayBufferView): this
    digest(encoding: "hex"): string
  }

  interface Server {
    readonly hostname: string
    readonly port: number
    readonly url: URL
    stop(force?: boolean): void
  }

  interface ServeOptions {
    hostname?: string
    port?: number
    idleTimeout?: number
    maxRequestBodySize?: number
    fetch(request: Request): Response | Promise<Response>
  }

  const env: Record<string, string | undefined>
  const main: string
  function file(path: string): BunFile
  function write(path: string, value: string | Blob | ArrayBuffer | ArrayBufferView): Promise<number>
  function serve(options: ServeOptions): Server
}

declare module "node:path" {
  export function basename(path: string, suffix?: string): string
  export function dirname(path: string): string
  export function extname(path: string): string
  export function join(...parts: string[]): string
  export function resolve(...parts: string[]): string
}

declare module "node:fs" {
  export interface Dirent {
    readonly name: string
    isDirectory(): boolean
  }
  export function cpSync(source: string, destination: string, options?: Record<string, unknown>): void
  export function mkdirSync(path: string, options?: Record<string, unknown>): unknown
  export function readFileSync(path: string): Uint8Array
  export function readdirSync(path: string, options: { withFileTypes: true }): Dirent[]
  export function statSync(path: string): { size: number }
  export function unlinkSync(path: string): void
}

declare module "node:fs/promises" {
  interface Dirent {
    readonly name: string
    isDirectory(): boolean
  }
  export function readdir(path: string, options: { withFileTypes: true }): Promise<Dirent[]>
}

declare module "bun:sqlite" {
  interface Changes {
    changes: number
    lastInsertRowid: number | bigint
  }
  class Statement {
    run(...parameters: unknown[]): Changes
    get(...parameters: unknown[]): unknown
    all(...parameters: unknown[]): unknown[]
  }
  export class Database {
    constructor(path: string, options?: { create?: boolean; strict?: boolean })
    exec(sql: string): unknown
    prepare(sql: string): Statement
    transaction<TArgs extends unknown[], TResult>(callback: (...args: TArgs) => TResult): (...args: TArgs) => TResult
    close(throwOnError?: boolean): void
  }
}

declare module "bun:test" {
  interface Matchers {
    readonly not: Matchers
    toBe(value: unknown): void
    toBeCloseTo(value: number): void
    toBeLessThanOrEqual(value: number): void
    toBeNull(): void
    toBeTrue(): void
    toContain(value: unknown): void
    toEqual(value: unknown): void
    toHaveLength(value: number): void
    toThrow(value?: unknown): void
  }
  export function afterAll(callback: () => unknown | Promise<unknown>): void
  export function describe(name: string, callback: () => unknown): void
  export function expect(value: unknown): Matchers
  export function test(name: string, callback: () => unknown | Promise<unknown>): void
}
