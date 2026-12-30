/**
 * Host-side compatibility for Windows shell path spellings.
 *
 * DSH's UI, `/api/file`, file tools and workspace-file RPCs all eventually
 * call `ctx.fs.resolve` / `lstat`. Patch those two path-taking methods on the
 * raw filesystem service so an alias or a workspace-prefixed double root
 * reaches the same file. Existing paths always win; the alias is only
 * attempted when the literal path is absent. This is the plugin's only path
 * compatibility seam: the client has no slot wrapper and no custom resolver.
 */
import { diag } from './diag.ts'
import { posixToWindows } from './env.ts'
import { normalizeLinkPath } from '../shared/linkpath.ts'
import type { HostContextLike } from './types.ts'
import { dirname as dirnamePath, resolve as resolvePath } from 'node:path'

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

/** Normalize one Host path argument with the shared Windows spelling grammar. */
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
 * @param path - an absolute Windows path (either slash spelling).
 * @param roots - known Session working directories.
 * @returns candidate absolute drive paths in discovery order.
 */
export function workspaceAliasCandidates(path: string, roots: Iterable<string>): string[] {
  const normalizedPath = slashed(path)
  if (!WINDOWS_DRIVE_PATH.test(normalizedPath)) return []
  const candidates = new Set<string>()
  for (const rawRoot of roots) {
    if (rawRoot.length === 0) continue
    const trimmedRoot = slashed(rawRoot).replace(/\/+$/u, '')
    // Keep one trailing separator for prefix checks; this also covers a
    // workspace rooted directly at a drive, e.g. D:\ (trimmedRoot === 'D:').
    const rootPrefix = `${trimmedRoot}/`
    if (!WINDOWS_DRIVE_PATH.test(rootPrefix)) continue
    if (normalizedPath.length <= rootPrefix.length) continue
    if (normalizedPath.slice(0, rootPrefix.length).toLowerCase() !== rootPrefix.toLowerCase()) continue
    // A document preview can join the alias below its own subdirectory, not
    // only directly below the workspace root; check every boundary inside the
    // known root so that `<root>/docs/D/GitHub/...` also repairs.
    for (let index = rootPrefix.length - 1; index < path.length - 2; index += 1) {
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

/** A bare drive-letter relative spelling such as `D/GitHub/...` or `A/file.txt`. */
function isRelativeDriveAlias(path: string): boolean {
  return /^[A-Za-z][\\/]/u.test(path)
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
      return await originalStat.call(raw, target, signal) !== undefined
    }

    const candidatesFor = (path: string, cwd: unknown): string[] => {
      if (!mayContainAliasSegment(path)) return []
      return workspaceAliasCandidates(path, collectRoots(cwd))
    }

    const relativeLiteralParentExists = async (path: string, cwd: string, signal: AbortSignal | undefined): Promise<boolean> => {
      const parent = resolvePath(cwd, dirnamePath(path))
      const parentTarget = await originalResolve.call(raw, parent, signal === undefined ? undefined : { signal })
      return await exists(parentTarget, signal)
    }

    /** Does the literal parent of an already-normalized absolute path exist? */
    const absoluteLiteralParentExists = async (
      path: string,
      opts: { cwd?: string; signal?: AbortSignal } | undefined,
    ): Promise<boolean> => {
      const parent = dirnamePath(path)
      const parentTarget = await originalResolve.call(
        raw,
        parent,
        opts?.signal === undefined ? undefined : { signal: opts.signal },
      )
      return await exists(parentTarget, opts?.signal)
    }

    const wrappedResolve: FileSystemPathsLike['resolve'] = async (path, opts) => {
      const cwd = typeof opts?.cwd === 'string' ? opts.cwd : undefined
      rememberRoot(cwd)
      const normalized = normalizeFsPath(path, cwd)
      // Bare drive-letter relative paths are ambiguous. If the literal
      // workspace-relative parent exists, it must keep winning over an alias to
      // another drive (e.g. a real `A` directory beside this file, including
      // when the target file inside it is about to be created).
      if (cwd !== undefined && normalized !== path && isRelativeDriveAlias(path)) {
        let parentExists = true
        try {
          parentExists = await relativeLiteralParentExists(path, cwd, opts?.signal)
        } catch (error) {
          if (opts?.signal?.aborted === true) throw error
          // A permission or metadata error is not evidence that the literal
          // parent is absent; preserve literal semantics.
        }
        if (parentExists) return originalResolve.call(raw, path, opts)
      }
      const candidates = candidatesFor(normalized, cwd)
      if (candidates.length === 0) return originalResolve.call(raw, normalized, opts)
      const literalTarget = await originalResolve.call(raw, normalized, opts)
      let literalExists = true
      try {
        literalExists = await exists(literalTarget, opts?.signal)
      } catch (error) {
        if (opts?.signal?.aborted === true) throw error
        // Same rule as above: an unreadable literal is still the literal path.
      }
      if (literalExists) return literalTarget
      // The path may be a workspace-prefixed alias candidate, e.g.
      // `<root>/A/new.txt` for a literal `<root>/A` directory. A new file in
      // an existing literal parent must stay literal just like the relative
      // `A/new.txt` case above; only else may a different drive win.
      if (WINDOWS_DRIVE_PATH.test(normalized)) {
        let parentExists = true
        try {
          parentExists = await absoluteLiteralParentExists(normalized, opts)
        } catch (error) {
          if (opts?.signal?.aborted === true) throw error
          // As above: an unreadable literal parent is not proof of absence.
        }
        if (parentExists) return literalTarget
      }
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
      if (cwd !== undefined && normalized !== path && isRelativeDriveAlias(path)) {
        let parentExists = true
        try {
          parentExists = await relativeLiteralParentExists(path, cwd, signal)
        } catch (error) {
          if (signal?.aborted === true) throw error
        }
        if (parentExists) return originalLstat.call(raw, path, opts, signal)
      }
      const result = await originalLstat.call(raw, normalized, opts, signal)
      if (result !== undefined) return result
      const candidates = candidatesFor(normalized, cwd)
      if (candidates.length === 0) return undefined
      if (WINDOWS_DRIVE_PATH.test(normalized)) {
        let parentExists = true
        try {
          parentExists = await absoluteLiteralParentExists(normalized, {
            ...opts,
            ...signal === undefined ? {} : { signal },
          })
        } catch (error) {
          if (signal?.aborted === true) throw error
        }
        if (parentExists) return undefined
      }
      for (const candidate of candidates) {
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
