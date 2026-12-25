/**
 * Host-side compatibility for Windows shell path spellings.
 *
 * The client wrapper canonicalizes Assistant Markdown before DSH's resolver
 * sees it. This host layer covers the remaining consumers: old chat surfaces,
 * `/api/file`, DSH's file tools and workspace-file RPCs all eventually call
 * `ctx.fs.resolve` / `lstat`. Patch those two path-taking methods on the raw
 * filesystem service so an alias or a workspace-prefixed double root reaches
 * the same file. Existing paths always win; the alias is only attempted when
 * the literal path is absent.
 */
import { diag } from './diag.ts'
import { posixToWindows } from './env.ts'
import { normalizeLinkPath } from '../shared/linkpath.ts'
import type { HostContextLike } from './types.ts'

/** The path-taking methods of DSH's FileSystem service this layer needs. */
export interface FileSystemPathsLike {
  resolve(path: string, opts?: { cwd?: string; signal?: AbortSignal }): Promise<unknown>
  lstat(path: string, opts?: { cwd?: string }, signal?: AbortSignal): Promise<unknown>
  stat(target: unknown, signal?: AbortSignal): Promise<unknown>
}

/** One installed wrapper and the raw methods to restore. */
interface PatchedFileSystem {
  readonly raw: FileSystemPathsLike
  readonly originalResolve: FileSystemPathsLike['resolve']
  readonly originalLstat: FileSystemPathsLike['lstat']
  readonly wrappedResolve: FileSystemPathsLike['resolve']
  readonly wrappedLstat: FileSystemPathsLike['lstat']
}

/** Strip Cordis's traceable service proxy to the raw object whose methods it wraps. */
function rawFileSystem(value: unknown): FileSystemPathsLike | undefined {
  if (typeof value !== 'object' || value === null) return undefined
  const original = (value as Record<PropertyKey, unknown>)[Symbol.for('cordis.original')]
  const raw = (typeof original === 'object' && original !== null ? original : value) as Partial<FileSystemPathsLike>
  return typeof raw.resolve === 'function' && typeof raw.lstat === 'function' && typeof raw.stat === 'function'
    ? raw as FileSystemPathsLike
    : undefined
}

const WINDOWS_DRIVE_PATH = /^[A-Za-z]:[\\/]/u

/** Normalize one path argument with the same single spelling rules as the client. */
export function normalizeFsPath(path: string, cwd?: string): string {
  if (path.length === 0) return path
  const normalized = cwd !== undefined
    ? normalizeLinkPath(path, { cwd, windows: true })
    : path.startsWith('/') || /^[A-Za-z]:/.test(path)
      ? normalizeLinkPath(path, { windows: true })
      : path
  if (normalized === '~' || normalized.startsWith('~/') || normalized === '/tmp' || normalized.startsWith('/tmp/')) {
    return posixToWindows(normalized)
  }
  return normalized
}

/** Convert a path and a root to the same slash spelling, preserving character count. */
function slashed(value: string): string {
  return value.replaceAll('\\', '/')
}

/**
 * Paths formed by DSH's lexical resolver when a client treated `D/GitHub/...`
 * as relative: `<workspace>\\D/GitHub/...`. Only a known Workspace root can
 * authorize this repair, so an ordinary missing path never becomes a drive
 * path by itself.
 * @param path - an absolute, slash-normalized Windows path.
 * @param roots - known Session working directories.
 * @returns candidate absolute drive paths in discovery order.
 */
export function workspaceAliasCandidates(path: string, roots: Iterable<string>): string[] {
  const normalizedPath = slashed(path)
  if (!WINDOWS_DRIVE_PATH.test(normalizedPath)) return []
  const candidates = new Set<string>()
  for (const rawRoot of roots) {
    if (rawRoot.length === 0) continue
    const normalizedRoot = slashed(rawRoot).replace(/\/+$/u, '')
    if (!WINDOWS_DRIVE_PATH.test(normalizedRoot)) continue
    if (normalizedPath.length <= normalizedRoot.length + 1) continue
    if (normalizedPath.slice(0, normalizedRoot.length).toLowerCase() !== normalizedRoot.toLowerCase()) continue
    if (normalizedPath[normalizedRoot.length] !== '/') continue
    // A document preview can join the alias below its own subdirectory, not
    // only directly below the workspace root; check every boundary inside the
    // known root so that `<root>/docs/D/GitHub/...` also repairs.
    for (let index = normalizedRoot.length; index < path.length - 2; index += 1) {
      const separator = path[index]
      if (separator !== '/' && separator !== '\\') continue
      const tail = path.slice(index + 1)
      if (!/^[A-Za-z][\\/]/u.test(tail)) continue
      const candidate = normalizeLinkPath(tail, { cwd: rawRoot, windows: true })
      if (WINDOWS_DRIVE_PATH.test(candidate) && slashed(candidate) !== normalizedPath) candidates.add(candidate)
    }
  }
  return [...candidates]
}

/** A fast reject so normal absolute paths never query the agent roots. */
function mayContainAliasSegment(path: string): boolean {
  return /[\\/][A-Za-z][\\/]/u.test(path)
}

/**
 * Install the raw-filesystem path adapter for this plugin lifetime.
 * @param ctx - the Host root context.
 * @returns an idempotent disposer that restores patched raw methods.
 */
export function installFsPathCompat(ctx: HostContextLike): () => void {
  const patched = new Map<FileSystemPathsLike, PatchedFileSystem>()
  const roots = new Set<string>()
  let active = true

  const rememberRoot = (root: unknown): void => {
    if (typeof root === 'string' && WINDOWS_DRIVE_PATH.test(root)) roots.add(root)
  }

  const collectRoots = (cwd: unknown): string[] => {
    rememberRoot(cwd)
    try {
      const workingDirectory = ctx.get('workingDirectory') as
        { get?: (session: unknown) => unknown } | undefined
      const agents = ctx.get('agents') as
        { list?: () => readonly { session?: { header?: { cwd?: string } } }[] } | undefined
      for (const agent of agents?.list?.() ?? []) {
        try {
          rememberRoot(workingDirectory?.get?.(agent.session))
        } catch {
          // A temporarily unavailable projection does not hide the header fallback.
        }
        rememberRoot(agent.session?.header?.cwd)
      }
    } catch (error) {
      diag(`fs-paths: root discovery failed: ${error instanceof Error ? error.message : String(error)}`)
    }
    return [...roots]
  }

  const install = (value: unknown): void => {
    const raw = rawFileSystem(value)
    if (raw === undefined || patched.has(raw)) return
    const originalResolve = raw.resolve
    const originalLstat = raw.lstat
    const originalStat = raw.stat

    const exists = async (target: unknown, signal: AbortSignal | undefined): Promise<boolean> => {
      try {
        return await originalStat.call(raw, target, signal) !== undefined
      } catch (error) {
        if (signal?.aborted === true) throw error
        return false
      }
    }

    const candidatesFor = (path: string, cwd: unknown): string[] => {
      if (!mayContainAliasSegment(path)) return []
      return workspaceAliasCandidates(path, collectRoots(cwd))
    }

    const wrappedResolve: FileSystemPathsLike['resolve'] = async (path, opts) => {
      const cwd = typeof opts?.cwd === 'string' ? opts.cwd : undefined
      rememberRoot(cwd)
      const normalized = normalizeFsPath(path, cwd)
      const candidates = candidatesFor(normalized, cwd)
      if (candidates.length === 0) return originalResolve.call(raw, normalized, opts)
      const literalTarget = await originalResolve.call(raw, normalized, opts)
      let literalExists = true
      try {
        literalExists = await exists(literalTarget, opts?.signal)
      } catch (error) {
        if (opts?.signal?.aborted === true) throw error
      }
      if (literalExists) return literalTarget
      for (const candidate of candidates) {
        try {
          const target = await originalResolve.call(raw, candidate, opts)
          if (await exists(target, opts?.signal)) return target
        } catch (error) {
          if (opts?.signal?.aborted === true) throw error
        }
      }
      return literalTarget
    }

    const wrappedLstat: FileSystemPathsLike['lstat'] = async (path, opts, signal) => {
      const cwd = typeof opts?.cwd === 'string' ? opts.cwd : undefined
      rememberRoot(cwd)
      const normalized = normalizeFsPath(path, cwd)
      const result = await originalLstat.call(raw, normalized, opts, signal)
      if (result !== undefined) return result
      for (const candidate of candidatesFor(normalized, cwd)) {
        try {
          const found = await originalLstat.call(raw, candidate, opts, signal)
          if (found !== undefined) return found
        } catch (error) {
          if (signal?.aborted === true) throw error
        }
      }
      return undefined
    }

    raw.resolve = wrappedResolve
    raw.lstat = wrappedLstat
    patched.set(raw, { raw, originalResolve, originalLstat, wrappedResolve, wrappedLstat })
  }

  const onService = (name: unknown, value: unknown): void => {
    if (name === 'fs') install(value)
  }

  try {
    install(ctx.get('fs'))
  } catch (error) {
    diag(`fs-paths: initial service read failed: ${error instanceof Error ? error.message : String(error)}`)
  }
  const unlisten = ctx.on('internal/service', onService)
  return () => {
    if (!active) return
    active = false
    if (typeof unlisten === 'function') unlisten()
    for (const record of patched.values()) {
      if (record.raw.resolve === record.wrappedResolve) record.raw.resolve = record.originalResolve
      if (record.raw.lstat === record.wrappedLstat) record.raw.lstat = record.originalLstat
    }
    patched.clear()
    roots.clear()
  }
}
