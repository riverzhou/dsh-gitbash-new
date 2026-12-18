/**
 * Per-agent replacement: hide the preset's `pwsh`, register this plugin's
 * `bash`, and shadow the PowerShell prompt section.
 *
 * `agent/created` is serial and awaited by the agent runtime, so the tool and
 * prompt are installed before the first model request. Every action is scoped
 * to `agent.ctx`; a child agent inherits the parent layer and also runs this
 * listener in its own scope (the parent restriction makes `pwsh` unknown or
 * already denied, so the child either re-registers harmlessly or keeps the
 * inherited replacement).
 */
import type { TerminalToolSettings } from './types.ts'
import type { BashProfile, DiscoveryCache } from './discover.ts'
import { normalizePathKey, resolveEffectiveProfile } from './discover.ts'
import { readSettings } from './settings.ts'
import { createBashTool, type BashToolRuntime } from './bash-tool.ts'
import { diag } from './diag.ts'
import type {
  AgentPresetsLike,
  AgentContextLike,
  AgentLike,
  ApprovalServiceLike,
  HostContextLike,
  JobRegistryLike,
  SandboxPolicyServiceLike,
  ShellEnvServiceLike,
  ShellServiceLike,
  SubprocessServiceLike,
  SystemPromptLike,
  ToolDefinitionLike,
  ToolRuntimeLike,
  WorkingDirectoryServiceLike,
} from './types.ts'

/** The preset's Windows terminal tool name. */
export const PWSH_TOOL_NAME = 'pwsh'

/** Official prompt-section names/orders (DSH 0.3.0). */
export const ORDER_TOOL_PWSH = 1010

/** The official pwsh-tool retirement notice used by the scoped prompt shadow. */
export const PWSH_RETIREMENT = 'The pwsh tool is no longer available. Its guidance no longer applies.'

/** One replacement attempt. */
export interface ReplaceAttempt {
  readonly applied: boolean
  readonly reason?: string
}

/** Services visible from the agent scope. */
interface Capability {
  readonly tools?: ToolRuntimeLike
  readonly systemPrompt?: SystemPromptLike
}

/** Read a service without letting a missing/throwing `get` break the listener. */
function readService<T>(ctx: { get?(name: string): unknown }, name: string): T | undefined {
  try {
    const value = typeof ctx.get === 'function' ? ctx.get(name) : undefined
    return value === undefined || value === null ? undefined : value as T
  } catch {
    return undefined
  }
}

/** Probe the scoped services required for replacement. */
export function probeCapability(agentCtx: AgentContextLike): Capability {
  const tools = readService<ToolRuntimeLike>(agentCtx, 'tools')
  const systemPrompt = readService<SystemPromptLike>(agentCtx, 'systemPrompt')
  const usableTools = tools !== undefined
    && typeof tools.register === 'function'
    && typeof tools.restrict === 'function'
    ? tools
    : undefined
  const usablePrompt = systemPrompt !== undefined && typeof systemPrompt.section === 'function'
    ? systemPrompt
    : undefined
  return {
    ...usableTools !== undefined ? { tools: usableTools } : {},
    ...usablePrompt !== undefined ? { systemPrompt: usablePrompt } : {},
  }
}

/** Read a prompt order, falling back to the current constant. */
function sectionOrder(prompt: SystemPromptLike, name: string, fallback: number): number {
  try {
    const value = prompt.getSectionOrder(name)
    return typeof value === 'number' && Number.isFinite(value) ? value : fallback
  } catch {
    return fallback
  }
}

/** Build the tool's runtime from the host services. */
function buildToolRuntime(
  host: HostContextLike,
  profile: BashProfile,
  settings: TerminalToolSettings,
  foreignRoots: readonly string[],
): { runtime: BashToolRuntime } | { reason: string } {
  const subprocess = readService<SubprocessServiceLike>(host, 'subprocess')
  if (subprocess === undefined || typeof subprocess.spawn !== 'function') {
    return { reason: 'ctx.subprocess.spawn is not available' }
  }
  // The tool resolves the session mode through `ctx.sandboxPolicy` itself: bash
  // is spawned unconfined, so that service is the only source of the standing
  // mode. Without it every call would have to fail closed, which is a worse
  // outcome than leaving the preset's `pwsh` in place.
  const sandboxPolicy = readService<SandboxPolicyServiceLike>(host, 'sandboxPolicy')
  if (sandboxPolicy === undefined || typeof sandboxPolicy.resolve !== 'function') {
    return { reason: 'ctx.sandboxPolicy.resolve is not available' }
  }
  const jobs = readService<JobRegistryLike>(host, 'jobs')
  const shell = readService<ShellServiceLike>(host, 'shell')
  const shellEnv = readService<ShellEnvServiceLike>(host, 'shellEnv')
  const workingDirectory = readService<WorkingDirectoryServiceLike>(host, 'workingDirectory')
  const approval = readService<ApprovalServiceLike>(host, 'approval')
  return {
    runtime: {
      subprocess,
      profile,
      compat: settings.compat,
      ...jobs !== undefined && typeof jobs.start === 'function' ? { jobs } : {},
      sandboxPolicy,
      ...shell !== undefined ? { shell } : {},
      ...shellEnv !== undefined && typeof shellEnv.collect === 'function' ? { shellEnv } : {},
      ...workingDirectory !== undefined && typeof workingDirectory.ensure === 'function' ? { workingDirectory } : {},
      ...approval !== undefined && typeof approval.request === 'function' ? { approval } : {},
      foreignRoots,
      warn: (message: string) => diag(`tool: ${message}`),
    },
  }
}

/** Resolve the current cross-profile PATH exclusions from the discovery cache. */
function foreignRootsOf(cache: DiscoveryCache, profile: BashProfile): string[] {
  const roots = [...new Set(cache.get().candidates.map(candidate => candidate.root))]
  return roots.filter(root => normalizePathKey(root) !== normalizePathKey(profile.root))
}

/** Result of ensuring the plugin-scope `bash` tool is registered. */
export interface GlobalBashEnsureResult {
  readonly installed: boolean
  readonly reason?: string
}

/** A plugin-scope tool registration shared by every agent and inherited restrictions. */
export interface GlobalBashRegistration {
  /** Register the single `bash` tool if needed; later agents may retry after settings become valid. */
  ensure(): GlobalBashEnsureResult
  /** Withdraw the global tool (and its tool-owned guidance) on plugin unload. */
  dispose(): void
}

/**
 * Register `bash` once on the plugin (global) scope instead of registering it
 * into each agent's own layer. This is essential in DSH 0.3: `tools.restrict`
 * filters inherited registrations only, so an agent-local `bash` would bypass
 * a preset, parent, or subagent tool filter that denies/allows shell tools.
 *
 * The registered definition is a thin dispatcher: before every execution it
 * re-resolves the live volatile settings/profile and builds the concrete tool
 * for that call, while the public schema and plugin-owned guidance stay one
 * stable registration. `ctx.tools.register` keeps that guidance visible only
 * while the viewing scope can resolve `bash`.
 */
export function registerGlobalBash(options: {
  readonly host: HostContextLike
  readonly settings: () => TerminalToolSettings
  readonly cache: DiscoveryCache
}): GlobalBashRegistration {
  const { host, settings, cache } = options
  let release: (() => void) | undefined
  let disposed = false

  const ensure = (): GlobalBashEnsureResult => {
    if (disposed) return { installed: false, reason: 'the plugin is unloading' }
    if (process.platform !== 'win32') return { installed: false, reason: 'platform is not win32' }
    if (release !== undefined) return { installed: true }
    const tools = readService<ToolRuntimeLike>(host, 'tools')
    if (tools === undefined || typeof tools.register !== 'function') {
      return { installed: false, reason: 'ctx.tools.register is not available' }
    }
    const current = settings()
    const resolved = resolveEffectiveProfile(current, cache, false)
    if (resolved.profile === undefined) {
      return { installed: false, reason: resolved.problem ?? 'no usable bash profile' }
    }
    const built = buildToolRuntime(host, resolved.profile, current, foreignRootsOf(cache, resolved.profile))
    if ('reason' in built) return { installed: false, reason: built.reason }
    const base = createBashTool(built.runtime)
    const tool: ToolDefinitionLike = {
      ...base,
      async execute(rawArgs: Record<string, unknown>, exec) {
        // Volatile settings are read for each call. This keeps a single global
        // tool definition without freezing the shell profile chosen at the
        // first agent's creation.
        const latest = settings()
        const next = resolveEffectiveProfile(latest, cache, false)
        if (next.profile === undefined) throw new Error(next.problem ?? 'no usable bash profile')
        const active = buildToolRuntime(host, next.profile, latest, foreignRootsOf(cache, next.profile))
        if ('reason' in active) throw new Error(active.reason)
        return createBashTool(active.runtime).execute(rawArgs, exec)
      },
    }
    try {
      const dispose = tools.register(tool)
      if (typeof dispose !== 'function') return { installed: false, reason: 'ctx.tools.register returned no disposer' }
      release = once(dispose)
    } catch (error) {
      return { installed: false, reason: `ctx.tools.register failed: ${messageOf(error)}` }
    }
    diag(`replace: registered global bash tool profile=${resolved.profile.id} compat=${current.compat}`)
    return { installed: true }
  }

  const dispose = (): void => {
    if (disposed) return
    disposed = true
    const current = release
    release = undefined
    current?.()
  }
  return { ensure, dispose }
}

/**
 * Apply the per-agent half of the replacement: hide the inherited `pwsh`, and
 * shadow its prompt section, rolling back on a partial failure. The `bash`
 * tool itself is registered once on the plugin scope by
 * {@link registerGlobalBash}, so preset and subagent `tools.restrict` filters
 * still apply to it.
 */
export function replaceTerminalTool(
  host: HostContextLike,
  agent: AgentLike,
  _settings: TerminalToolSettings,
  profile: BashProfile,
  _foreignRoots: readonly string[] = [],
): ReplaceAttempt {
  if (process.platform !== 'win32') return { applied: false, reason: 'platform is not win32' }
  if (!profile.valid) return { applied: false, reason: profile.problem ?? 'bash profile is invalid' }
  const agentCtx = agent.ctx
  if (agentCtx === undefined || agentCtx === null) return { applied: false, reason: 'agent has no scoped context' }
  const presets = readService<AgentPresetsLike>(agentCtx, 'agentPresets')
  try {
    if (presets !== undefined && typeof presets.composedPreset === 'function'
      && presets.composedPreset(agentCtx) === 'chat') {
      return { applied: false, reason: 'the chat preset deliberately excludes terminal tools' }
    }
  } catch {
    // Preset discovery is optional; continue with the capability checks below.
  }
  const capability = probeCapability(agentCtx)
  if (capability.tools === undefined) return { applied: false, reason: 'ctx.tools.register/restrict is not available' }
  if (capability.systemPrompt === undefined) return { applied: false, reason: 'ctx.systemPrompt.section is not available' }

  let releaseRestriction: (() => void) | undefined
  try {
    releaseRestriction = capability.tools.restrict({ deny: [PWSH_TOOL_NAME] })
  } catch (error) {
    return { applied: false, reason: `pwsh is not restrictable here (already hidden?): ${messageOf(error)}` }
  }

  const releases: (() => void)[] = [once(releaseRestriction)]
  try {
    const orderPwsh = sectionOrder(capability.systemPrompt, 'TOOL_PWSH', ORDER_TOOL_PWSH)
    releases.push(once(capability.systemPrompt.section({
      name: 'tool:pwsh',
      order: orderPwsh,
      text: '',
      retirement: PWSH_RETIREMENT,
    })))
    for (const release of releases) {
      // The agent scope owns the normal lifetime; the plugin effect also
      // releases it when this plugin is disabled/replaced at runtime, so a
      // live agent cannot keep an unconfined bash after unload.
      try {
        agentCtx.effect?.(() => release, 'dsh-gitbash: replacement')
      } catch {
        // The registration is live; plugin-scope cleanup still frees it.
      }
      try {
        host.effect?.(() => release, 'dsh-gitbash: replacement (plugin scope)')
      } catch {
        // The registration is live; agent-scope cleanup still frees it.
      }
    }
    diag(`replace: applied agent=${agent.id} profile=${profile.id} (global bash, pwsh hidden)`)
    return { applied: true }
  } catch (error) {
    for (const release of [...releases].reverse()) {
      try {
        release()
      } catch {
        // Keep rolling back the rest.
      }
    }
    diag(`replace: failed agent=${agent.id}: ${messageOf(error)}`)
    return { applied: false, reason: messageOf(error) }
  }
}

/** Options for the `agent/created` listener. */
export interface ReplaceListenerOptions {
  readonly host: HostContextLike
  /** The live config reader (volatile fields are stable references). */
  readonly settings: () => TerminalToolSettings
  readonly cache: DiscoveryCache
  readonly onAttempt: (attempt: ReplaceAttempt, agent: AgentLike) => void
  readonly seen?: WeakSet<object>
  /** Ensure the single plugin-scope bash tool exists before hiding pwsh for this agent. */
  readonly ensureBash?: () => GlobalBashEnsureResult
}

/** Extract the agent from an `agent/created` payload. */
function readAgent(payload: unknown): AgentLike | null {
  if (typeof payload !== 'object' || payload === null) return null
  const agent = (payload as Record<string, unknown>).agent
  if (typeof agent !== 'object' || agent === null) return null
  const record = agent as Record<string, unknown>
  if (typeof record.id !== 'string') return null
  if (typeof record.ctx !== 'object' || record.ctx === null) return null
  if (typeof record.session !== 'object' || record.session === null) return null
  return agent as unknown as AgentLike
}

/** Register the per-agent listener. */
export function registerReplacement(options: ReplaceListenerOptions): () => void {
  const seen = options.seen ?? new WeakSet<object>()
  const listener = (payload: unknown): void => {
    try {
      const agent = readAgent(payload)
      if (agent === null) return
      if (seen.has(agent as object)) return
      seen.add(agent as object)
      const settings = options.settings()
      const resolved = resolveEffectiveProfile(settings, options.cache, false)
      if (resolved.profile === undefined) {
        const attempt: ReplaceAttempt = { applied: false, reason: resolved.problem ?? 'no usable bash profile' }
        diag(`replace: skipped agent=${agent.id}: ${attempt.reason ?? 'unknown'}`)
        options.onAttempt(attempt, agent)
        return
      }
      const profile = resolved.profile
      if (options.ensureBash !== undefined) {
        let ensured: GlobalBashEnsureResult
        try {
          ensured = options.ensureBash()
        } catch (error) {
          ensured = { installed: false, reason: messageOf(error) }
        }
        if (!ensured.installed) {
          const attempt: ReplaceAttempt = {
            applied: false,
            reason: ensured.reason ?? 'the plugin-scope bash tool is not registered',
          }
          diag(`replace: skipped agent=${agent.id}: ${attempt.reason ?? 'unknown'}`)
          options.onAttempt(attempt, agent)
          return
        }
      }
      const foreignRoots = foreignRootsOf(options.cache, profile)
      const attempt = replaceTerminalTool(options.host, agent, settings, profile, foreignRoots)
      options.onAttempt(attempt, agent)
    } catch (error) {
      // A notification listener must never break agent creation.
      diag(`replace: listener failed: ${messageOf(error)}`)
    }
  }
  const dispose = options.host.on('agent/created', listener)
  // DSH 0.3 keeps live agents across a plugin recomposition. Idempotently
  // apply the pwsh restriction/prompt shadow to agents that already exist.
  const agents = readService<{ list?: () => unknown[] }>(options.host, 'agents')
  if (agents !== undefined && typeof agents.list === 'function') {
    try {
      for (const agent of agents.list()) listener({ agent })
    } catch (error) {
      diag(`replace: live-agent scan failed: ${messageOf(error)}`)
    }
  }
  return typeof dispose === 'function' ? dispose as () => void : () => undefined
}

/** Make one release idempotent across the agent and plugin scopes. */
function once(release: () => void): () => void {
  let done = false
  return () => {
    if (done) return
    done = true
    try {
      release()
    } catch {
      // A partially torn-down layer must not block the remaining releases.
    }
  }
}

/** One-line error text. */
function messageOf(error: unknown): string {
  return error instanceof Error && error.message.length > 0 ? error.message : String(error)
}

/** Re-export for tests. */
export { readSettings }
