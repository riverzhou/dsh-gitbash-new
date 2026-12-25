/**
 * Normalize the Windows shell spellings an assistant can put in Markdown
 * destinations. The client renders these paths with the Host's DSH resolver,
 * which expects a drive-qualified Windows path for a Windows workspace.
 */

/** Whether a path uses a Windows drive or UNC prefix. */
function isWindowsStylePath(value: string): boolean {
  return /^[A-Za-z]:[/\\]/.test(value) || value.startsWith('\\\\')
}

/** Options selecting the path grammar used to read an authored destination. */
export interface LinkPathOptions {
  /** Session directory; its Windows spelling enables Windows shell-path aliases. */
  readonly cwd?: string | undefined
  /** Explicit Windows semantics for callers that know the platform. */
  readonly windows?: boolean | undefined
}

/** Drop one Markdown destination wrapping pair; Windows cannot name a file with those characters. */
function stripDestinationAngles(value: string): string {
  return value.length >= 2 && value.startsWith('<') && value.endsWith('>') ? value.slice(1, -1).trim() : value
}

/**
 * Convert the drive spellings produced by Windows shells into a drive-qualified
 * path: `/d/...`, `/cygdrive/d/...`, and the colon-less `d/...`.
 * @param value - the path without Markdown destination wrappers.
 * @param cwdDrive - the Session drive letter, `null` for a non-drive Windows root, or `undefined` when no directory is known.
 * @returns the drive-qualified path, or `undefined` for a non-alias path.
 */
function windowsDriveAlias(value: string, cwdDrive: string | null | undefined): string | undefined {
  const cygdrive = /^\/cygdrive\/([A-Za-z])(?:\/(.*))?$/u.exec(value)
  if (cygdrive !== null) {
    const [, letter, rest] = cygdrive
    return `${letter?.toUpperCase() ?? ''}:/${(rest ?? '').replaceAll('\\', '/')}`
  }
  const rooted = /^\/([A-Za-z])(?:\/(.*))?$/u.exec(value)
  if (rooted !== null) {
    const [, letter, rest] = rooted
    return `${letter?.toUpperCase() ?? ''}:/${(rest ?? '').replaceAll('\\', '/')}`
  }
  const drive = /^([A-Za-z])[/\\](.*)$/u.exec(value)
  if (drive !== null && cwdDrive !== null) {
    const [, letter = '', rest = ''] = drive
    if (cwdDrive === undefined || letter.toLowerCase() === cwdDrive || /^[A-Z]$/u.test(letter)) {
      return `${letter.toUpperCase()}:/${rest.replaceAll('\\', '/')}`
    }
  }
  return undefined
}

/**
 * Normalize a Markdown destination copied from Git Bash / MSYS2 into a
 * drive-qualified Windows path when the session or caller selects Windows.
 * POSIX workspaces pass their destinations through unchanged.
 * @param path - the authored or parsed file destination.
 * @param options - the Workspace context that decides whether Windows aliases apply.
 * @returns the Windows drive-qualified path for an alias, else the input path.
 */
export function normalizeLinkPath(path: string, options: LinkPathOptions = {}): string {
  const unwrapped = stripDestinationAngles(path)
  const windows = options.windows === true
    || (options.cwd !== undefined && isWindowsStylePath(options.cwd))
  if (!windows) return path
  if (isWindowsStylePath(unwrapped)) return unwrapped
  const cwdDrive = options.cwd === undefined
    ? undefined
    : /^([A-Za-z]):[/\\]/u.exec(options.cwd)?.[1]?.toLowerCase() ?? null
  return windowsDriveAlias(unwrapped, cwdDrive) ?? unwrapped
}
