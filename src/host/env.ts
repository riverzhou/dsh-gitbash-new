/**
 * Profile-specific environment and path handling for Windows bash.
 *
 * Git for Windows and MSYS2 need different `MSYSTEM`/`PATH` layouts even when
 * both end up executing the same `bash.exe` filename. These helpers are pure
 * (except for `os`/`path`), so they are unit-testable without DSH.
 */
import { existsSync } from 'node:fs'
import { stat as statAsync } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { normalize, resolve, sep } from 'node:path'
import { stripMatchingQuotes } from '../shared/protocol.ts'
import { normalizeLinkPath } from '../shared/linkpath.ts'
import type { BashProfile } from './discover.ts'

/** A workdir the caller asked for cannot be represented as a Windows cwd. */
export class BashPathError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'BashPathError'
  }
}

/** Model-friendly environment overrides shared by both flavors. */
export const ENV_OVERRIDES = {
  NO_COLOR: '1',
  TERM: 'dumb',
  PAGER: 'cat',
  GIT_PAGER: 'cat',
  CHERE_INVOKING: '1',
} as const

/** PATH entries the profile needs in front of the inherited PATH. */
export function profilePathEntries(profile: BashProfile): string[] {
  if (profile.flavor === 'git') {
    const entries = [join(profile.root, 'bin'), join(profile.root, 'usr', 'bin')]
    // Git for Windows 2.5x uses ucrt64; older installs use mingw64/mingw32.
    for (const env of ['ucrt64', 'mingw64', 'mingw32']) {
      const dir = join(profile.root, env, 'bin')
      if (existsSync(dir)) entries.push(dir)
    }
    return entries
  }
  if (profile.flavor === 'cygwin') {
    return [join(profile.root, 'bin')]
  }
  const entries: string[] = []
  if (profile.environmentRoot !== undefined) entries.push(join(profile.environmentRoot, 'bin'))
  entries.push(join(profile.root, 'usr', 'bin'))
  entries.push(join(profile.root, 'usr', 'local', 'bin'))
  return entries
}

/** Join with `\`, normalizing either input separator. */
function join(base: string, ...parts: string[]): string {
  return normalize([base.replace(/[\\/]+$/, ''), ...parts].join(sep))
}

/** Normalize a PATH entry for comparison. */
function pathKey(path: string): string {
  return normalize(path).replaceAll('/', '\\').toLowerCase()
}

/** True when `entry` is `root` or below it. */
function underRoot(entry: string, root: string): boolean {
  const key = pathKey(entry)
  const base = pathKey(root)
  return key === base || key.startsWith(`${base}\\`)
}

/**
 * Deduplicate a PATH list case-insensitively and drop entries that belong to
 * another bash installation. Mixing Git's `usr\bin` into MSYS2 (or MSYS2's
 * `usr\bin` into Git) silently swaps DLLs and tools; the selected profile must
 * own the front of PATH.
 */
export function composePath(
  profile: BashProfile,
  inherited: string | undefined,
  foreignRoots: readonly string[] = [],
): string {
  const selected = new Set(profilePathEntries(profile).map(pathKey))
  const seen = new Set<string>()
  const out: string[] = []
  const push = (entry: string): void => {
    const trimmed = stripMatchingQuotes(entry)
    if (trimmed.length === 0) return
    const key = pathKey(trimmed)
    if (seen.has(key)) return
    if (foreignRoots.some(root => underRoot(trimmed, root))) return
    // Static guards for standard installs the cache did not enumerate. Match
    // the install directory on any drive, not only C:.
    const underSelected = underRoot(trimmed, profile.root)
    const msysRoot = !underSelected && (
      key.includes('\\msys64\\') || key.includes('\\msys32\\')
      || key.includes('\\cygwin\\') || key.includes('\\cygwin64\\') || key.includes('\\cygwin32\\')
      || key.endsWith('\\cygwin') || key.endsWith('\\cygwin64') || key.endsWith('\\cygwin32')
    )
    const programFilesGit = key.includes('\\program files\\git\\')
      || key.includes('\\program files (x86)\\git\\')
    if (profile.flavor === 'git' && msysRoot) return
    if (profile.flavor === 'msys2' && programFilesGit) return
    if (profile.flavor === 'cygwin' && (msysRoot || programFilesGit)) return
    // Keep only this MSYS2 environment's own bin dirs; drop sibling envs.
    if (profile.flavor === 'msys2' && underRoot(trimmed, profile.root) && ![...selected].some(prefix => key === prefix)) return
    seen.add(key)
    out.push(trimmed)
  }
  for (const entry of profilePathEntries(profile)) push(entry)
  for (const entry of (inherited ?? '').split(';')) push(entry)
  return out.join(';')
}

/**
 * Build the child environment for one execution.
 *
 * The subprocess service merges this after its credential scrub, then merges
 * the managed `dshEnv` snapshot last, so `DSH_*` facts always win.
 */
export function composeEnv(
  profile: BashProfile,
  inherited: NodeJS.ProcessEnv,
  dshEnv?: Record<string, string>,
  foreignRoots: readonly string[] = [],
): NodeJS.ProcessEnv {
  // The host process may export a Windows `PWD` (for example `D:\work`). Bash
  // trusts an inherited `PWD` when it matches the cwd and then reports that
  // Windows form as `$PWD`/`pwd`, breaking POSIX path expectations. Explicit
  // `undefined` tombstones make the subprocess service drop the ambient values
  // so the shell derives the POSIX path from its real cwd. The same tombstone
  // keeps an inherited `MSYSTEM`/`MSYS2_PATH_TYPE` out of a Cygwin (or a
  // mismatched) session; each flavor that needs them sets its own.
  const env: NodeJS.ProcessEnv = {
    ...ENV_OVERRIDES,
    PWD: undefined,
    OLDPWD: undefined,
    MSYSTEM: undefined,
    MSYS2_PATH_TYPE: undefined,
    // MSYS2/Git shells export a whole family of environment descriptors.
    // Inherited ones can contradict the newly selected MSYSTEM, especially
    // when DSH was launched from another Git Bash/MSYS2 environment.
    MSYSTEM_PREFIX: undefined,
    MSYSTEM_CARCH: undefined,
    MSYSTEM_CHOST: undefined,
    MSYSTEM_MINGW_TYPE: undefined,
    MINGW_PREFIX: undefined,
    MINGW_CHOST: undefined,
    MINGW_PACKAGE_PREFIX: undefined,
    // A host shell may export startup/option variables that silently change
    // every `bash -c`: BASH_ENV is sourced before the command, PS4/CDPATH/
    // GLOBIGNORE alter shell semantics, and POSIXLY_CORRECT/BASH_COMPAT switch
    // modes. The plugin owns the shell environment, so clear them.
    BASH_ENV: undefined,
    ENV: undefined,
    CDPATH: undefined,
    GLOBIGNORE: undefined,
    POSIXLY_CORRECT: undefined,
    SHELLOPTS: undefined,
    BASHOPTS: undefined,
    BASH_COMPAT: undefined,
    BASH_XTRACEFD: undefined,
    PS4: undefined,
    PROMPT_COMMAND: undefined,
    IFS: undefined,
  }
  // Exported bash functions are imported from `BASH_FUNC_*` entries and can
  // override every command in the child shell. The host environment may carry
  // them; remove each inherited name explicitly (the subprocess service merges
  // the scrubbed parent beneath this map).
  for (const key of Object.keys(inherited)) {
    if (/^BASH_FUNC_/i.test(key)) env[key] = undefined
  }
  if (profile.flavor === 'git') {
    env.MSYSTEM = 'MINGW64'
  } else if (profile.flavor === 'msys2') {
    if (profile.msystem === undefined) {
      throw new BashPathError('MSYS2 profile is missing its environment (UCRT64 / MINGW64 / …)')
    }
    env.MSYSTEM = profile.msystem
    env.MSYS2_PATH_TYPE = 'inherit'
  }
  env.PATH = composePath(profile, inherited.PATH ?? inherited.Path, foreignRoots)
  return { ...env, ...dshEnv }
}

/**
 * Convert a model-supplied POSIX path to a Windows absolute path.
 *
 * Supported: `/c/...`, `/cygdrive/c/...`, `/tmp/...`, `~`, `~/...`.
 * An absolute POSIX path without a drive mapping (`/home/...`) throws: Git's
 * `/home` mapping differs from MSYS2's, so guessing would be worse than a
 * clear error.
 */
export function posixToWindows(input: string): string {
  if (input === '/tmp' || input.startsWith('/tmp/')) {
    return resolve(tmpdir(), input.slice('/tmp/'.length).replaceAll('/', sep))
  }
  if (input === '~' || input.startsWith('~/')) {
    return resolve(homedir(), input.slice(2).replaceAll('/', sep))
  }
  const cygdrive = /^\/cygdrive\/([a-zA-Z])(\/.*)?$/.exec(input)
  if (cygdrive?.[1] !== undefined) {
    return `${cygdrive[1].toUpperCase()}:${(cygdrive[2] ?? '\\').replaceAll('/', sep)}`
  }
  const drive = /^\/([a-zA-Z])(\/.*)?$/.exec(input)
  if (drive?.[1] !== undefined) {
    return `${drive[1].toUpperCase()}:${(drive[2] ?? '\\').replaceAll('/', sep)}`
  }
  return input
}

/** True for a Windows drive/UNC absolute path. */
export function isWindowsAbsolute(path: string): boolean {
  return /^[a-zA-Z]:[\\/]/.test(path) || path.startsWith('\\\\')
}

/** True for a POSIX absolute path. */
function isPosixAbsolute(path: string): boolean {
  return path.startsWith('/')
}

/** Normalize a session directory reported by the Host, including a legacy MSYS spelling. */
function normalizeSessionCwd(raw: string): string {
  const normalized = normalizeLinkPath(raw, { windows: true })
  if (isWindowsAbsolute(normalized)) return normalized
  if (isPosixAbsolute(normalized) || normalized === '~' || normalized.startsWith('~/')) {
    const converted = posixToWindows(normalized)
    if (isWindowsAbsolute(converted)) return converted
    // Do not hand an unmapped POSIX path to node:path.normalize on Windows:
    // `\home\user` would silently become a path on the current drive.
    throw new BashPathError(
      `session cwd ${JSON.stringify(raw)} is an absolute POSIX path without a drive mapping; `
      + 'use a Windows path (C:\\...) or a path under /c, /d, /tmp, or ~',
    )
  }
  return normalized
}

/**
 * Resolve the effective spawn cwd (always a Windows absolute path).
 *
 * @param requested - the model's `workdir` argument, if any.
 * @param sessionCwd - the session's current directory from `workingDirectory`.
 * @returns the absolute Windows directory, normalized.
 * @throws BashPathError when the directory does not exist or cannot be mapped.
 */
export async function resolveWorkdir(
  requested: string | undefined,
  sessionCwd: string | undefined,
  signal?: AbortSignal,
): Promise<string> {
  const rawBase = sessionCwd !== undefined && sessionCwd.length > 0 ? sessionCwd : process.cwd()
  const base = normalizeSessionCwd(rawBase)
  if (requested === undefined || requested.trim().length === 0) {
    return assertDirectory(base, signal)
  }
  const value = stripMatchingQuotes(requested)
  // Model-supplied UNC/device paths can block host event-loop filesystem calls
  // on unreachable SMB servers. Only local drive-absolute or relative paths
  // are accepted here; a host-selected UNC session cwd still works without an
  // explicit `workdir` override.
  if (/^[\\/]{2}/.test(value)) {
    throw new BashPathError(
      `workdir ${JSON.stringify(value)} uses a UNC or device path; use a local drive path such as C:\\... or a path relative to the session cwd`,
    )
  }
  if (/^[a-zA-Z]:/.test(value) && !isWindowsAbsolute(value)) {
    throw new BashPathError(
      `workdir ${JSON.stringify(value)} is drive-relative; use an absolute path such as C:\\... or a path relative to the session cwd`,
    )
  }
  // Accept the shared Windows shell spellings: D/GitHub,
  // /D/GitHub, /cygdrive/d/GitHub, D:\GitHub and angle-wrapped paths.
  const normalized = normalizeLinkPath(value, { cwd: base, windows: true })
  if (normalized !== value && /^[A-Za-z][\\/]/.test(value)) {
    // A literal workspace-relative `A/sub` directory must beat the ambiguous
    // drive alias `A:/sub`; fall through only when the literal path is absent.
    try {
      return await assertDirectory(resolve(base, value), signal)
    } catch (error) {
      if (signal?.aborted) throw error
      if (!(error instanceof BashPathError) || !error.message.includes('does not exist')) throw error
    }
  }
  let windows: string | undefined
  if (isWindowsAbsolute(normalized)) {
    windows = normalized
  } else if (isPosixAbsolute(normalized) || normalized === '~' || normalized.startsWith('~/')) {
    const converted = posixToWindows(normalized)
    if (!isWindowsAbsolute(converted)) {
      throw new BashPathError(
        `workdir ${JSON.stringify(value)} is an absolute POSIX path without a drive mapping; `
        + 'use a Windows path (C:\\...) or a path under /c, /d, /tmp, or ~',
      )
    }
    windows = converted
  } else {
    windows = resolve(base, normalized)
  }
  return assertDirectory(windows, signal)
}

/** Normalize and asynchronously require an existing directory, honoring cancellation. */
async function assertDirectory(rawPath: string, signal?: AbortSignal): Promise<string> {
  if (signal?.aborted) signal.throwIfAborted()
  const absolute = normalize(rawPath)
  let onAbort: (() => void) | undefined
  const stat = statAsync(absolute)
  try {
    let info
    if (signal !== undefined) {
      let aborted: Promise<never>
      aborted = new Promise<never>((_, reject) => {
        onAbort = () => {
          try {
            signal.throwIfAborted()
          } catch (error) {
            reject(error)
          }
        }
        signal.addEventListener('abort', onAbort, { once: true })
      })
      info = await Promise.race([stat, aborted])
    } else {
      info = await stat
    }
    if (!info.isDirectory()) {
      throw new BashPathError(`workdir is not a directory: ${absolute}`)
    }
  } catch (error) {
    if (signal?.aborted) signal.throwIfAborted()
    if (error instanceof BashPathError) throw error
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      throw new BashPathError(`workdir does not exist: ${absolute}`)
    }
    throw new BashPathError(`workdir is not accessible: ${absolute}: ${error instanceof Error ? error.message : String(error)}`)
  } finally {
    if (onAbort !== undefined) signal?.removeEventListener('abort', onAbort)
  }
  return absolute
}
