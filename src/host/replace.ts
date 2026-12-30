/**
 * Terminal-tool replacement: one plugin-scope `bash` tool with tool-owned
 * guidance, plus per-agent reconciliation of the inherited `pwsh`/terminal
 * surface.
 *
 * DSH 0.3's `tools.restrict` filters only inherited tools, so `bash` must live
 * in the plugin (global) scope. Each agent is reconciled against the preset it
 * actually composes: presets with a terminal tool (`pwsh` or PTC's `run_code`)
 * hide `pwsh` and its prompt; presets without any terminal tool explicitly deny
 * the inherited `bash` so a global registration never widens their tool policy.
 * Preset switches (`agent-preset/selected`) and settings volatility trigger
 * reconciliation again.
 */
import type { TerminalToolSettings } from './types.ts'
import type { BashProfile, DiscoveryCache } from './discover.ts'
import { normalizePathKey, resolveEffectiveProfile } from './discover.ts'
import { readSettings } from './settings.ts'
import { createBashTool, type BashToolRuntime } from './bash-tool.ts'
import { diag } from './diag.ts'
import type {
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
  /** Idempotent release for this agent's restriction/prompt contributions. */
  readonly release?: () => void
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
 * into each agent's own layer. An agent-local registration would bypass the
 * preset, parent and subagent `tools.restrict` filters in DSH 0.3.
 *
 * The definition is a live dispatcher:
 * - `execute` resolves the current volatile settings/profile and current host
 *   services for every call;
 * - `description`, `parameters`, `presentCall` and `presentResult` are getters
 *   rebuilding the concrete capability view from the current services, so a
 *   late `jobs` / sandboxing `shell` service is advertised as soon as it exists
 *   (and no longer advertised when it disappears);
 * - `ctx.tools.register` keeps the static guidance visible only while the
 *   viewing scope resolves `bash`.
 */
export function registerGlobalBash(options: {
  readonly host: HostContextLike
  readonly settings: () => TerminalToolSettings
  readonly cache: DiscoveryCache
}): GlobalBashRegistration {
  const { host, settings, cache } = options
  let release: (() => void) | undefined
  let fallbackTool: ToolDefinitionLike | undefined
  let installedOn: unknown
  let disposed = false

  const withdraw = (reason: string): void => {
    const old = release
    if (old === undefined) return
    release = undefined
    installedOn = undefined
    old()
    diag(`replace: global bash tool unregistered (${reason})`)
  }

  const ensure = (): GlobalBashEnsureResult => {
    if (disposed) return { installed: false, reason: 'the plugin is unloading' }
    if (process.platform !== 'win32') return { installed: false, reason: 'platform is not win32' }
    try {
      const current = settings()
      const resolved = resolveEffectiveProfile(current, cache, false)
      if (resolved.profile === undefined) {
        // Settings may have been changed to an invalid path while a previous
        // profile was active. Do not leave a guaranteed-failing bash offered.
        withdraw(resolved.problem ?? 'no usable profile')
        return { installed: false, reason: resolved.problem ?? 'no usable bash profile' }
      }
      const tools = readService<ToolRuntimeLike>(host, 'tools')
      if (tools === undefined || typeof tools.register !== 'function') {
        withdraw('ctx.tools.register is not available')
        return { installed: false, reason: 'ctx.tools.register is not available' }
      }
      const built = buildToolRuntime(host, resolved.profile, current, foreignRootsOf(cache, resolved.profile))
      if ('reason' in built) {
        withdraw(built.reason)
        return { installed: false, reason: built.reason }
      }
      // A live registration is only reusable while the required services are
      // still present. Checked above on every call, so a removed subprocess or
      // sandboxPolicy withdraws the stale tool instead of advertising a
      // guaranteed-failing bash. Cordis `ctx.get('tools')` returns a fresh
      // proxy, so compare the raw service behind `cordis.original`: a replaced
      // ToolsService must receive its own registration, not inherit the old
      // service's effect.
      const toolsIdentity = serviceIdentity(tools)
      if (release !== undefined) {
        if (installedOn === toolsIdentity) return { installed: true }
        withdraw('ctx.tools service was replaced')
      }
      const base = createBashTool(built.runtime)
      fallbackTool = base

      /** Build the concrete tool for the live settings/services; fall back for schema-only reads. */
      const concreteTool = (requireProfile: boolean): ToolDefinitionLike => {
        try {
          const latest = settings()
          const next = resolveEffectiveProfile(latest, cache, false)
          if (next.profile === undefined) throw new Error(next.problem ?? 'no usable bash profile')
          const active = buildToolRuntime(host, next.profile, latest, foreignRootsOf(cache, next.profile))
          if ('reason' in active) throw new Error(active.reason)
          return createBashTool(active.runtime)
        } catch (error) {
          if (requireProfile) throw error
          return fallbackTool as ToolDefinitionLike
        }
      }

      const tool: ToolDefinitionLike = {
        name: 'bash',
        get description() {
          return concreteTool(false).description
        },
        get parameters() {
          return concreteTool(false).parameters
        },
        ...base.guidance !== undefined ? { guidance: base.guidance } : {},
        output: base.output,
        async execute(rawArgs: Record<string, unknown>, exec) {
          return concreteTool(true).execute(rawArgs, exec)
        },
        presentCall(args: unknown) {
          return concreteTool(false).presentCall?.(args)
        },
        presentResult(args: unknown, result) {
          const current = concreteTool(false)
          if (current.presentResult === undefined) return undefined
          // `result` is structurally a ToolResultLike; import-only type was
          // erased above, so keep this explicit cast narrowly scoped.
          return current.presentResult(args, result as Parameters<NonNullable<ToolDefinitionLike['presentResult']>>[1])
        },
      }
      try {
        const disposer = tools.register(tool)
        if (typeof disposer !== 'function') return { installed: false, reason: 'ctx.tools.register returned no disposer' }
        release = once(disposer)
        installedOn = toolsIdentity
      } catch (error) {
        return { installed: false, reason: `ctx.tools.register failed: ${messageOf(error)}` }
      }
      diag(`replace: registered global bash tool profile=${resolved.profile.id} compat=${current.compat}`)
      return { installed: true }
    } catch (error) {
      const reason = `ensure failed: ${messageOf(error)}`
      withdraw(reason)
      return { installed: false, reason }
    }
  }

  const dispose = (): void => {
    if (disposed) return
    disposed = true
    const current = release
    release = undefined
    installedOn = undefined
    current?.()
  }
  return { ensure, dispose }
}

/**
 * Whether this agent's preset actually offered a terminal before our global
 * replacement was visible. `pwsh` covers Standard/Minimal/Cordis; `run_code`
 * covers the PTC root (whose `getAll` lists only the program entry). The
 * `unknown` result is fail-closed: the caller temporarily denies bash and
 * leaves the agent pending until the root can be inspected again.
 */
function detectTerminalTool(tools: ToolRuntimeLike, agent: AgentLike): 'terminal' | 'none' | 'unknown' {
  try {
    if (typeof tools.getAll === 'function') {
      const list = tools.getAll(agent)
      if (Array.isArray(list)) {
        return list.some(tool => tool !== null && typeof tool === 'object'
          && (tool.name === PWSH_TOOL_NAME || tool.name === 'run_code')) ? 'terminal' : 'none'
      }
    }
  } catch {
    // Try the narrower `get` probe below; if that also fails the result is
    // unknown (not assumed to be a terminal preset).
  }
  try {
    if (typeof tools.get === 'function') {
      return tools.get(PWSH_TOOL_NAME, agent) !== undefined || tools.get('run_code', agent) !== undefined
        ? 'terminal' : 'none'
    }
  } catch {
    // Fall through to the fail-closed unknown result.
  }
  return 'unknown'
}

/**
 * Apply the per-agent half of the terminal policy, rolling back on a partial
 * failure. A preset that offers a terminal gets `pwsh` restricted and its
 * prompt shadowed. A preset that offers no terminal gets the inherited global
 * `bash` explicitly denied instead, so a custom terminal-less preset is never
 * widened by this plugin.
 */
export function replaceTerminalTool(
  _host: HostContextLike,
  agent: AgentLike,
  _settings: TerminalToolSettings,
  profile: BashProfile,
  _foreignRoots: readonly string[] = [],
): ReplaceAttempt {
  if (process.platform !== 'win32') return { applied: false, reason: 'platform is not win32' }
  if (!profile.valid) return { applied: false, reason: profile.problem ?? 'bash profile is invalid' }
  const agentCtx = agent.ctx
  if (agentCtx === undefined || agentCtx === null) return { applied: false, reason: 'agent has no scoped context' }
  const capability = probeCapability(agentCtx)
  if (capability.tools === undefined) return { applied: false, reason: 'ctx.tools.register/restrict is not available' }

  const terminal = detectTerminalTool(capability.tools, agent)
  const prompt = capability.systemPrompt
  if (terminal === 'terminal' && prompt === undefined) {
    return { applied: false, reason: 'ctx.systemPrompt.section is not available' }
  }
  const releases: (() => void)[] = []
  const registerRelease = (release: () => void): void => {
    const idempotent = once(release)
    let cleanup: () => void = idempotent
    try {
      if (typeof agentCtx.effect === 'function') {
        const returned = agentCtx.effect(() => idempotent, 'dsh-gitbash: replacement')
        if (typeof returned === 'function') {
          // The Cordis effect disposer removes the effect from the agent fiber
          // as well as calling the returned release; save it so preset switches
          // do not accumulate no-op effects on a long-lived agent.
          cleanup = once(() => {
            try {
              const pending = (returned as () => unknown)()
              if (pending !== undefined && typeof (pending as Promise<void>).catch === 'function') {
                void (pending as Promise<void>).catch(error => diag(`replace: effect dispose failed: ${messageOf(error)}`))
              }
            } catch (error) {
              diag(`replace: effect dispose failed: ${messageOf(error)}`)
            }
          })
        }
      }
    } catch {
      // The registration is live; the controller's active map still frees it.
    }
    releases.push(cleanup)
  }

  try {
    if (terminal === 'unknown') {
      // We cannot prove this preset has a terminal. Denying the inherited bash
      // is conservative for both kinds of preset and leaves pwsh intact; the
      // controller stores this release and keeps the agent pending for retry.
      registerRelease(capability.tools.restrict({ deny: ['bash'] }))
      diag(`replace: pending agent=${agent.id} (could not inspect tools; bash hidden)`)
    } else if (terminal === 'none') {
      registerRelease(capability.tools.restrict({ deny: ['bash'] }))
      diag(`replace: applied agent=${agent.id} (no terminal tool in preset; bash hidden)`)
    } else {
      if (prompt === undefined) {
        return { applied: false, reason: 'ctx.systemPrompt.section is not available' }
      }
      registerRelease(capability.tools.restrict({ deny: [PWSH_TOOL_NAME] }))
      const orderPwsh = sectionOrder(prompt, 'TOOL_PWSH', ORDER_TOOL_PWSH)
      registerRelease(prompt.section({
        name: 'tool:pwsh',
        order: orderPwsh,
        text: '',
        retirement: PWSH_RETIREMENT,
      }))
      diag(`replace: applied agent=${agent.id} profile=${profile.id} (global bash, pwsh hidden)`)
    }
    const release = once(() => {
      for (const undo of [...releases].reverse()) undo()
    })
    return terminal === 'unknown'
      ? { applied: false, reason: 'could not inspect agent tools; bash hidden pending retry', release }
      : { applied: true, release }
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

/** Options for the per-agent reconciler. */
export interface ReplaceListenerOptions {
  readonly host: HostContextLike
  /** The live config reader (volatile fields are stable references). */
  readonly settings: () => TerminalToolSettings
  readonly cache: DiscoveryCache
  readonly onAttempt: (attempt: ReplaceAttempt, agent: AgentLike) => void
  /** Ensure the single plugin-scope bash tool exists before reconciling an agent. */
  readonly ensureBash: () => GlobalBashEnsureResult
}

/** Callable disposer exposed by {@link registerReplacement}. */
export interface ReplacementController {
  /** Stop listeners and release every live agent's restriction/prompt contributions. */
  (): void
  /** Reconcile live/pending agents with current settings, cache, services and presets. */
  sync(): void
}

/** Extract the agent from an `agent/created`/`agent/disposed` payload. */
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

/** Live-agent registry basics (ctx.agents), when composed. */
interface AgentsLike {
  list?(): unknown[]
  get?(id: string): unknown
}

/**
 * Register the per-agent reconciler: `agent/created` reconciliation, preset
 * switch re-sync, live-agent settings retry and plugin-unload cleanup.
 */
export function registerReplacement(options: ReplaceListenerOptions): ReplacementController {
  let disposed = false
  const active = new Map<AgentLike, (() => void) | undefined>()
  const pending = new Set<AgentLike>()
  const listeners: (() => void)[] = []

  const listen = (event: string, listener: (...args: unknown[]) => unknown): void => {
    try {
      const off = options.host.on(event, listener)
      if (typeof off === 'function') listeners.push(once(off as () => void))
    } catch (error) {
      diag(`replace: could not listen for ${event}: ${messageOf(error)}`)
    }
  }

  const report = (attempt: ReplaceAttempt, agent: AgentLike): void => {
    try {
      options.onAttempt(attempt, agent)
    } catch (error) {
      diag(`replace: onAttempt failed for agent=${agent.id}: ${messageOf(error)}`)
    }
  }

  const releaseAgent = (agent: AgentLike): void => {
    const release = active.get(agent)
    active.delete(agent)
    pending.delete(agent)
    try {
      release?.()
    } catch (error) {
      diag(`replace: release failed for agent=${agent.id}: ${messageOf(error)}`)
    }
  }

  const releaseAllActive = (remember = false): void => {
    for (const agent of [...active.keys()]) {
      releaseAgent(agent)
      if (remember) pending.add(agent)
    }
  }

  const agentsService = (): AgentsLike | undefined => readService<AgentsLike>(options.host, 'agents')

  const liveAgents = (): AgentLike[] => {
    const registry = agentsService()
    const out: AgentLike[] = []
    if (registry !== undefined && typeof registry.list === 'function') {
      try {
        for (const candidate of registry.list()) {
          const agent = readAgent({ agent: candidate })
          if (agent !== null) out.push(agent)
        }
      } catch (error) {
        diag(`replace: live-agent scan failed: ${messageOf(error)}`)
      }
    }
    return out
  }

  const reconcileAgent = (agent: AgentLike): void => {
    if (disposed) return
    if (active.has(agent)) {
      if (!pending.has(agent)) return
      // A provisional restriction (unknown tool surface) is retried: remove
      // the old deny before inspecting the root again.
      releaseAgent(agent)
    }
    let ensured: GlobalBashEnsureResult
    try {
      ensured = options.ensureBash()
    } catch (error) {
      ensured = { installed: false, reason: messageOf(error) }
    }
    if (!ensured.installed) {
      // The global tool is gone/invalid. Never leave older agents hiding pwsh
      // without a replacement terminal; they return to the preset's own tool.
      releaseAllActive(true)
      pending.add(agent)
      report({
        applied: false,
        reason: ensured.reason ?? 'the plugin-scope bash tool is not registered',
      }, agent)
      return
    }
    let settings: TerminalToolSettings
    let resolved: ReturnType<typeof resolveEffectiveProfile>
    try {
      settings = options.settings()
      resolved = resolveEffectiveProfile(settings, options.cache, false)
    } catch (error) {
      pending.add(agent)
      report({ applied: false, reason: messageOf(error) }, agent)
      return
    }
    if (resolved.profile === undefined) {
      pending.add(agent)
      report({ applied: false, reason: resolved.problem ?? 'no usable bash profile' }, agent)
      return
    }
    const foreignRoots = foreignRootsOf(options.cache, resolved.profile)
    const attempt = replaceTerminalTool(options.host, agent, settings, resolved.profile, foreignRoots)
    if (attempt.release !== undefined) {
      active.set(agent, attempt.release)
      if (attempt.applied) pending.delete(agent)
      else pending.add(agent)
    } else if (attempt.applied) {
      pending.delete(agent)
    } else {
      pending.add(agent)
    }
    report(attempt, agent)
  }

  const resolveAgentById = (id: string): AgentLike | undefined => {
    const registry = agentsService()
    if (registry !== undefined && typeof registry.get === 'function') {
      try {
        const agent = readAgent({ agent: registry.get(id) })
        if (agent !== null) return agent
      } catch {
        // Fall back to a list scan below.
      }
    }
    return liveAgents().find(agent => agent.id === id)
  }

  const resyncAgent = (agent: AgentLike): void => {
    if (disposed) return
    releaseAgent(agent)
    reconcileAgent(agent)
  }

  const sync = (): void => {
    if (disposed) return
    let ensured: GlobalBashEnsureResult
    try {
      ensured = options.ensureBash()
    } catch (error) {
      ensured = { installed: false, reason: messageOf(error) }
    }
    if (!ensured.installed) releaseAllActive(true)
    const candidates = new Set<AgentLike>([...pending, ...liveAgents()])
    for (const agent of candidates) reconcileAgent(agent)
  }

  listen('agent/created', (payload) => {
    const agent = readAgent(payload)
    const waiting = [...pending]
    if (agent !== null) reconcileAgent(agent)
    // A new agent is also a natural reconciliation point: if a previous agent
    // was waiting for the profile/tool to become available, retry it now.
    for (const pendingAgent of waiting) {
      if (pendingAgent !== agent) reconcileAgent(pendingAgent)
    }
  })
  listen('agent/disposed', (payload) => {
    const agent = readAgent(payload)
    if (agent !== null) releaseAgent(agent)
  })
  listen('agent-preset/selected', (...args) => {
    if (disposed) return
    const first = args[0]
    const id = typeof first === 'string'
      ? first
      : (typeof first === 'object' && first !== null && typeof (first as { id?: unknown }).id === 'string'
          ? (first as { id: string }).id
          : undefined)
    if (id === undefined) return
    const agent = resolveAgentById(id)
    if (agent !== undefined) resyncAgent(agent)
  })
  listen('loader/volatile-update', () => {
    sync()
  })

  // Apply to agents that already exist when the plugin is enabled or reloaded.
  sync()

  const dispose = (): void => {
    if (disposed) return
    disposed = true
    releaseAllActive()
    pending.clear()
    for (const off of listeners.splice(0).reverse()) {
      try {
        off()
      } catch {
        // Keep disposing the remaining listeners.
      }
    }
  }
  const controller = (() => { dispose() }) as ReplacementController
  controller.sync = sync
  return controller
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

/** Identity of the raw Cordis service behind a possibly fresh traceable proxy. */
function serviceIdentity(value: unknown): unknown {
  if (typeof value !== 'object' || value === null) return value
  const original = (value as Record<PropertyKey, unknown>)[Symbol.for('cordis.original')]
  return original === undefined ? value : original
}

/** Re-export for tests. */
export { readSettings }
