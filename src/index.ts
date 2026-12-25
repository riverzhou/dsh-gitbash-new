/**
 * dsh-gitbash host entry.
 *
 * Registers one plugin-scope `bash` tool with tool-owned guidance and
 * reconciles each agent's `pwsh`/terminal policy, backed by a selected Git for
 * Windows / MSYS2 profile. See docs/DESIGN.md for the platform constraint and
 * the security model.
 */
import { Config, readSettings } from './host/settings.ts'
import { createDiscoveryCache } from './host/discover.ts'
import { registerGlobalBash, registerReplacement } from './host/replace.ts'
import { registerRoutes } from './host/routes.ts'
import { diag, diagFile } from './host/diag.ts'
import { installFsPathCompat } from './host/fs-paths.ts'
import type { HostContextLike, ShellServiceLike } from './host/types.ts'
import type { CapabilityView, ReplaceView } from './shared/protocol.ts'

/** No hard dependencies: missing optional services degrade instead of vetoing. */
export const inject: string[] = []

/** Read a service without throwing. */
function readService<T>(ctx: HostContextLike, name: string): T | undefined {
  try {
    const value = ctx.get(name)
    return value === undefined || value === null ? undefined : value as T
  } catch {
    return undefined
  }
}

/** The deployment capability facts the settings row renders. */
export function probeDeploymentCapability(ctx: HostContextLike): CapabilityView {
  const shell = readService<ShellServiceLike>(ctx, 'shell')
  const jobs = readService<{ start?: unknown }>(ctx, 'jobs')
  const subprocess = readService<{ spawn?: unknown }>(ctx, 'subprocess')
  const sandboxPolicy = readService<{ resolve?: unknown }>(ctx, 'sandboxPolicy')
  const supported = process.platform === 'win32'
    && subprocess !== undefined && typeof subprocess.spawn === 'function'
    && sandboxPolicy !== undefined && typeof sandboxPolicy.resolve === 'function'
  let shellMode: ShellServiceLike['sandboxMode']
  try {
    shellMode = shell?.sandboxMode
  } catch {
    // A shell executor whose capability getter throws is simply unknown.
    shellMode = undefined
  }
  return {
    supported,
    ...(!supported
      ? {
          reason: process.platform !== 'win32'
            ? 'bash replacement is Windows-only'
            : subprocess === undefined || typeof subprocess.spawn !== 'function'
              ? 'this DSH composition is missing ctx.subprocess'
              : 'this DSH composition is missing ctx.sandboxPolicy',
        }
      : {}),
    ...shellMode !== undefined ? { shellSandboxMode: shellMode } : {},
    backgroundJobs: jobs !== undefined && typeof jobs.start === 'function',
    bashAvailable: false,
  }
}

/**
 * Host plugin body.
 * @param ctx - host root context.
 * @param config - the resolved entry Config (volatile references).
 */
export function apply(ctx: HostContextLike, config?: unknown): void {
  if (process.platform !== 'win32') {
    diag('apply: skipped, platform is not win32')
    return
  }

  const cache = createDiscoveryCache()
  const state: { lastReplace?: ReplaceView | undefined } = {}
  const settingsForSession = () => readSettings(config)
  const initial = settingsForSession()
  diag(`apply: pid=${process.pid} settings=${JSON.stringify({ bashPath: initial.bashPath, msystem: initial.msystem, compat: initial.compat })} log=${diagFile()}`)

  // Warm the cache once so the first agent creation does not pay for a full
  // registry/where scan inside the serial listener.
  try {
    const scan = cache.get()
    diag(`discover: ${scan.candidates.length} profile(s), recommended=${scan.recommended?.id ?? '(none)'}`)
    if (scan.recommended === undefined) diag(`discover: ${scan.notes.join('; ') || 'no usable profile'}`)
  } catch (error) {
    diag(`discover: scan failed: ${messageOf(error)}`)
  }

  const capability = (bashAvailable: boolean): CapabilityView => ({
    ...probeDeploymentCapability(ctx),
    bashAvailable,
  })

  // Extend the same Windows shell-path syntax to every Host filesystem
  // consumer: old chat surfaces, /api/file, workspace-file RPCs and DSH's file
  // tools all resolve through ctx.fs.
  try {
    const disposeFsPaths = installFsPathCompat(ctx)
    ctx.effect?.(() => disposeFsPaths, 'dsh-gitbash: fs path compatibility')
  } catch (error) {
    diag(`fs-paths: install failed: ${messageOf(error)}`)
  }

  // One plugin-scope registration, inherited by every agent. Keeping bash out
  // of each agent's own tool layer lets preset/parent/subagent restrictions
  // filter it, and its `guidance` ties the prompt section to that visibility.
  const globalBash = registerGlobalBash({ host: ctx, settings: settingsForSession, cache })
  ctx.effect?.(() => globalBash.dispose, 'dsh-gitbash: global bash tool')
  try {
    const ensured = globalBash.ensure()
    diag(ensured.installed ? 'replace: global bash tool ready' : `replace: global bash tool pending: ${ensured.reason ?? 'unknown'}`)
  } catch (error) {
    diag(`replace: global bash tool ensure failed: ${messageOf(error)}`)
  }

  const replacement = registerReplacement({
    host: ctx,
    settings: settingsForSession,
    cache,
    ensureBash: globalBash.ensure,
    onAttempt: (attempt, agent) => {
      state.lastReplace = {
        at: Date.now(),
        applied: attempt.applied,
        ...attempt.reason !== undefined ? { reason: attempt.reason } : {},
      }
      if (!attempt.applied) diag(`replace: skipped agent=${agent.id} reason=${attempt.reason ?? 'unknown'}`)
    },
  })
  ctx.effect?.(() => replacement, 'dsh-gitbash: agent reconciliation')

  registerRoutes(ctx, {
    readSettings: settingsForSession,
    cache,
    settingsAvailable: () => true,
    capability,
    lastReplace: () => state.lastReplace,
    onSync: replacement.sync,
  })
}

/** One-line error text. */
function messageOf(error: unknown): string {
  return error instanceof Error && error.message.length > 0 ? error.message : String(error)
}

export { Config, readSettings }
export { discoverBash, createDiscoveryCache, resolveEffectiveProfile, profileFromPath, profilesForRoot, detectFlavor, parseBashVersion, isBlockedBash, deriveRootFromBash, deriveRootFromGit, defaultMsystemFor, environmentRootFor } from './host/discover.ts'
export { composeEnv, composePath, posixToWindows, resolveWorkdir, ENV_OVERRIDES } from './host/env.ts'
export { createBashExecution, clampTimeout, normalizeWindowsExit, EXEC_DEFAULTS, BashSpawnError } from './host/executor.ts'
export { processOutcome } from './host/jobs.ts'
export { createBashTool } from './host/bash-tool.ts'
export { renderResult, renderPromoted, parseExitStatus, compatNote } from './host/render.ts'
export { approveEscalation, escalationDisplayReason, ESCALATION_TARGETS, WIDER_MODES, validateEscalationArgs, sandboxPermissionsDescription, sandboxDenialMarker, escalationHintMarker } from './host/escalation.ts'
export { registerGlobalBash, registerReplacement, replaceTerminalTool, probeCapability, PWSH_TOOL_NAME } from './host/replace.ts'
export { registerRoutes } from './host/routes.ts'
export { diag, diagFile } from './host/diag.ts'
export { normalizeLinkPath } from './shared/linkpath.ts'
export { installFsPathCompat, normalizeFsPath, workspaceAliasCandidates } from './host/fs-paths.ts'
