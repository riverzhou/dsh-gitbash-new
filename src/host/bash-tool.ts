/**
 * The model-facing `bash` tool.
 *
 * It mirrors the official `@deepseek-ai/dsh-tool-bash` contract: the same
 * parameter vocabulary, the same closed output union, the same marker strings,
 * the same job/promote choreography, and the same `presentationMeta.cwd`. The
 * only deliberate divergence is the Windows sandbox story: Git Bash/MSYS2
 * cannot start under DSH's ACL restricted token, so the tool runs bash
 * unconfined and says so, instead of pretending to be confined.
 */
import type { BashProfile } from './discover.ts'
import { composeEnv, resolveWorkdir } from './env.ts'
import {
  approvalFor,
  approveEscalation,
  ESCALATION_TARGETS,
  escalationHintMarker,
  sandboxPermissionsDescription,
  validateEscalationArgs,
  type SandboxMode,
} from './escalation.ts'
import { clampTimeout, createBashExecution, type BashExecution } from './executor.ts'
import { processJob, processOutcome, processSources, ringDelta } from './jobs.ts'
import {
  toolArgsError,
  toolContextUnavailableError,
} from './errors.ts'
import {
  compatNote,
  parseExitStatus,
  renderPromoted,
  renderResult,
  type BackgroundValue,
  type BashValue,
  type ForegroundValue,
  type PromotedValue,
  type SandboxInfoLike,
} from './render.ts'
import type {
  ApprovalServiceLike,
  ContentBlockLike,
  GenericCallViewLike,
  GenericResultViewLike,
  JobReadLike,
  JobRegistryLike,
  JobViewLike,
  SandboxPolicyLike,
  SandboxPolicyServiceLike,
  ShellEnvServiceLike,
  ShellServiceLike,
  SubprocessServiceLike,
  TerminalCallViewLike,
  TerminalResultViewLike,
  ToolCallViewLike,
  ToolDefinitionLike,
  ToolExecutionLike,
  ToolResultLike,
  ToolResultViewLike,
  WorkingDirectoryServiceLike,
} from './types.ts'
import type { CompatMode } from '../shared/protocol.ts'

/** Runtime services the tool needs; all but subprocess are optional. */
export interface BashToolRuntime {
  readonly subprocess: SubprocessServiceLike
  readonly profile: BashProfile
  readonly compat: CompatMode
  readonly jobs?: JobRegistryLike | undefined
  readonly sandboxPolicy?: SandboxPolicyServiceLike | undefined
  readonly shell?: ShellServiceLike | undefined
  readonly shellEnv?: ShellEnvServiceLike | undefined
  readonly workingDirectory?: WorkingDirectoryServiceLike | undefined
  readonly approval?: ApprovalServiceLike | undefined
  /** Other bash install roots whose PATH entries must not leak into this profile. */
  readonly foreignRoots?: readonly string[] | undefined
  readonly warn?: (message: string) => void
}

/** Parsed tool arguments. */
interface BashArgs {
  command: string
  /** The model schema requires this label, but execution accepts its omission (DSH 0.3.0). */
  description?: string
  timeoutMs?: number
  workdir?: string
  run_in_background?: boolean
  sandbox_permissions?: string
  justification?: string
}

interface StartedJob {
  readonly id: string
  readonly process: () => BashExecution | undefined
  readonly stopped: () => string | undefined
  /** The original error of a registration whose preparation failed before the process published. */
  readonly failure: () => { error: unknown } | undefined
}

/** A structured abort recognized by the dispatcher. */
function toolAborted(): Error {
  const error = new Error('tool call aborted')
  error.name = 'AbortError'
  ;(error as { code?: string }).code = 'ABORTED'
  return error
}

/** Which optional argument groups the model schema advertises in this composition. */
interface AdvertisedArgs {
  readonly background: boolean
  readonly escalation: boolean
}

/**
 * Reject arguments the schema does not advertise before escalation pairing,
 * approval, or working-directory setup (DSH 0.3.0's `ToolArgsError` model).
 */
function rejectUnadvertisedArgs(args: BashArgs, advertised: AdvertisedArgs): void {
  if (!advertised.escalation) {
    const justification = args.justification
    const blankJustification = typeof justification === 'string' && justification.trim() === ''
    if (args.sandbox_permissions !== undefined
      || (justification !== undefined && !blankJustification)) {
      throw toolArgsError([
        'sandbox_permissions and justification are not available in this composition (no sandboxing executor to escalate)',
      ])
    }
  }
}

/** Validate everything the parameter schema cannot express. */
function validateBashArgs(args: BashArgs, effectiveMode: SandboxMode | undefined, advertised: AdvertisedArgs): void {
  if (args.command.trim().length === 0) {
    throw toolArgsError(['invalid command: expected a non-empty string'])
  }
  if (args.description?.trim().length === 0) {
    throw toolArgsError(['invalid description: expected a non-empty string'])
  }
  if (args.timeoutMs !== undefined && (!Number.isFinite(args.timeoutMs) || args.timeoutMs <= 0)) {
    throw toolArgsError([`invalid timeoutMs: expected a positive number, got ${JSON.stringify(args.timeoutMs)}`])
  }
  rejectUnadvertisedArgs(args, advertised)
  // The official rule: repeating the call's effective mode needs no pairing.
  if (args.sandbox_permissions !== undefined && args.sandbox_permissions === effectiveMode) return
  const justification = args.sandbox_permissions === undefined && args.justification?.trim() === ''
    ? undefined
    : args.justification
  validateEscalationArgs(args.sandbox_permissions, justification)
}

/** The parameter properties in schema-walk order (the model-facing order). */
const ARGUMENT_ORDER = ['description', 'command', 'timeoutMs', 'workdir', 'run_in_background', 'sandbox_permissions', 'justification'] as const

/** Read one string argument, reporting the official violation text on a type mismatch. */
function readString(raw: Record<string, unknown>, key: string, violations: string[]): string | undefined {
  const value = raw[key]
  if (value === undefined) return undefined
  if (typeof value !== 'string') {
    violations.push(`"${key}" must be a string`)
    return undefined
  }
  return value
}

/**
 * Read the typed arguments from the dispatcher's raw record.
 *
 * `defineTool` normally validates the author's parameter DSL before `execute`;
 * this tool returns raw JSON Schema instead, so it reproduces the same
 * `ToolArgsError` violations (and their schema-walk order) itself. That keeps
 * the model-facing text identical to the official `bash` tool on DSH 0.3.
 */
function parseArgs(raw: unknown, advertised: AdvertisedArgs): BashArgs {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw toolArgsError(['"arguments" must be an object'])
  }
  const record = raw as Record<string, unknown>
  const violations: string[] = []
  // `description` is required in the model-facing schema, but defineTool's
  // execution/replay schema accepts its omission (DSH 0.3.0). Only `command`
  // is required before a tool body runs.
  if (record.command === undefined) violations.push('missing required property "command"')
  const values: Record<string, unknown> = {}
  for (const key of ARGUMENT_ORDER) {
    const value = record[key]
    if (value !== undefined) values[key] = value
  }
  const description = readString(values, 'description', violations)
  const command = readString(values, 'command', violations)
  const timeout = values.timeoutMs
  if (timeout !== undefined && typeof timeout !== 'number') violations.push('"timeoutMs" must be a number')
  const workdir = readString(values, 'workdir', violations)
  const background = values.run_in_background
  if (advertised.background && background !== undefined && typeof background !== 'boolean') {
    violations.push('"run_in_background" must be a boolean')
  }
  let sandboxPermissions: string | undefined
  let justification: string | undefined
  if (advertised.escalation) {
    sandboxPermissions = readString(values, 'sandbox_permissions', violations)
    // The official schema's enum is enforced by defineTool; this raw-schema tool
    // must enforce it itself when the composition advertises the field.
    if (sandboxPermissions !== undefined && !ESCALATION_TARGETS.includes(sandboxPermissions as SandboxMode)) {
      violations.push(`"sandbox_permissions" must be one of ${JSON.stringify([...ESCALATION_TARGETS])}`)
    }
    justification = readString(values, 'justification', violations)
  } else {
    // Unadvertised fields reach execute unchanged through the open parameter
    // schema. Keep them for the body's ToolArgsError, without validating a
    // type/enum the schema never advertised.
    if (values.sandbox_permissions !== undefined) sandboxPermissions = values.sandbox_permissions as string
    if (values.justification !== undefined) justification = values.justification as string
  }
  if (violations.length > 0) throw toolArgsError(violations)
  return {
    command: command as string,
    ...description !== undefined ? { description } : {},
    ...timeout !== undefined ? { timeoutMs: timeout as number } : {},
    ...workdir !== undefined ? { workdir } : {},
    ...background === true ? { run_in_background: true } : {},
    ...sandboxPermissions !== undefined ? { sandbox_permissions: sandboxPermissions } : {},
    ...justification !== undefined ? { justification } : {},
  }
}

/** The Windows compatibility policy shared by the static tool description and guidance. */
export const WINDOWS_COMPAT_GUIDANCE = 'On Windows, compatibility mode `auto` runs bash outside the DSH file sandbox when the session mode is workspace-write, because the MSYS2 runtime cannot start under the Windows restricted token; strict compatibility allows bash only under danger-full-access. Treat paths outside the workspace as read-only unless the user explicitly asks otherwise.'

/** The official bash-tool retirement notice paired with our tool-owned guidance. */
export const TOOL_BASH_RETIREMENT = 'The bash tool is no longer available. Its guidance no longer applies.'

/** The official bash exit-code guidance shared by our tool-owned prompt section. */
export const TOOL_BASH_TEXT = 'Check the [exit code: N] marker on every bash result; investigate failures before moving on.'

/** The model-facing description, adapted to the features actually available. */
function bashDescription(background: boolean, promote: boolean, escalation: boolean): string {
  const features: string[] = [
    'Execute a bash command (`bash -c`) through Git Bash or MSYS2 on Windows and return its stdout/stderr.',
    'Each call runs in a fresh shell; pass `workdir` instead of using `cd`.',
    'Use POSIX paths (`/c/...`, `/d/...`) and `$VAR`; do not use PowerShell syntax or `C:\\` backslash paths.',
    'Managed `$DSH_*` variables expose current harness environment facts.',
    'Long output is truncated to its tail; the full output is saved to a file whose path is reported when available.',
    'Provide `description` before `command` in the arguments.',
    'Before any delete or move, verify that the resolved absolute target path is the intended one; never run it against a computed path you have not checked.',
    'An unset variable expands to an empty string, so guard variables in such paths with `${VAR:?}`.',
    WINDOWS_COMPAT_GUIDANCE,
    'In compatibility mode `auto`, a trailing `[compat: ...]` line is a deployment notice, not command output.',
  ]
  if (background) {
    features.push('Use `run_in_background` for long-running work; collect with job_output and stop with job_kill.')
  }
  if (promote) {
    features.push('When a foreground call reaches its timeout, the command moves to the background instead of being killed.')
  }
  if (escalation) {
    features.push('If the session policy blocks this command, retry once with `sandbox_permissions` (the narrowest wider mode) plus a one-sentence `justification`; the user is asked for approval.')
  }
  return features.join(' ')
}

/** Parameter JSON Schema (the tool registry takes raw JSON Schema here). */
function bashParameters(background: boolean, promotion: boolean, escalation: readonly SandboxMode[]): unknown {
  const properties: Record<string, unknown> = {
    description: {
      type: 'string',
      description: 'Clear, concise description of what this command does in active voice, 5-10 words (shown in the UI). '
        + 'Examples: "ls" → "List files in current directory"; "git status" → "Show working tree status"; '
        + '"npm install" → "Install package dependencies".',
    },
    command: { type: 'string', description: 'The bash command to execute.' },
    timeoutMs: {
      type: 'number',
      description: promotion
        ? 'Timeout in milliseconds. The executor applies its configured default and cap; on expiry the command moves to the background as a job instead of being killed.'
        : 'Timeout in milliseconds. The executor applies its configured default and cap, and kills the command on expiry.',
    },
    workdir: {
      type: 'string',
      description: 'Working directory for this command. Defaults to the session workspace; a relative path is resolved against it.',
    },
  }
  if (background) {
    properties.run_in_background = {
      type: 'boolean',
      description: 'Run in the background and return a job id immediately (collect with job_output, stop with job_kill). No timeout applies.',
    }
  }
  if (escalation.length > 0) {
    properties.sandbox_permissions = {
      type: 'string',
      enum: [...escalation],
      description: sandboxPermissionsDescription('command'),
    }
    properties.justification = {
      type: 'string',
      description: 'Required with sandbox_permissions: one sentence for the user explaining why this exact command needs the wider access. Use the language of the user’s current request.',
    }
  }
  // The official schema lists `description` before `command` (it labels the
  // call in the UI) and marks it required first; keep the same order.
  return { type: 'object', properties, required: ['description', 'command'] }
}

/** The closed output schema (standard JSON Schema; output schemas are not the parameter DSL). */
function bashOutputSchema(): unknown {
  const compatProperties = {
    compat: { type: 'boolean' },
    sessionMode: { type: 'string' },
  }
  return {
    oneOf: [
      {
        type: 'object',
        additionalProperties: false,
        required: ['kind', 'jobId', 'cwd'],
        properties: {
          kind: { type: 'string', const: 'background' },
          jobId: { type: 'string' },
          cwd: { type: 'string' },
          ...compatProperties,
        },
      },
      {
        type: 'object',
        additionalProperties: false,
        required: ['kind', 'cwd', 'jobId', 'timeoutMs', 'output'],
        properties: {
          kind: { type: 'string', const: 'promoted' },
          cwd: { type: 'string' },
          jobId: { type: 'string' },
          timeoutMs: { type: 'number' },
          output: { type: 'string' },
          ...compatProperties,
        },
      },
      {
        type: 'object',
        additionalProperties: false,
        required: ['kind', 'cwd', 'exitCode', 'signal', 'timedOut', 'aborted', 'timeoutMs', 'stdout', 'stderr'],
        properties: {
          kind: { type: 'string', const: 'foreground' },
          cwd: { type: 'string' },
          exitCode: { oneOf: [{ type: 'integer' }, { type: 'null' }] },
          signal: { oneOf: [{ type: 'string' }, { type: 'null' }] },
          timedOut: { type: 'boolean' },
          aborted: { type: 'boolean' },
          stopped: { type: 'string' },
          timeoutMs: { type: 'number' },
          stdout: {
            type: 'object',
            additionalProperties: false,
            required: ['text', 'truncated'],
            properties: {
              text: { type: 'string' },
              truncated: { type: 'boolean' },
              spillPath: { type: 'string' },
            },
          },
          stderr: {
            type: 'object',
            additionalProperties: false,
            required: ['text', 'truncated'],
            properties: {
              text: { type: 'string' },
              truncated: { type: 'boolean' },
              spillPath: { type: 'string' },
            },
          },
          sandbox: {
            type: 'object',
            additionalProperties: false,
            required: ['mode', 'denied'],
            properties: {
              mode: { type: 'string' },
              denied: { type: 'boolean' },
              enforcement: { type: 'string' },
              runnerFailed: { type: 'boolean' },
            },
          },
          ...compatProperties,
        },
      },
    ],
  }
}

/**
 * Soft validation for replay-only presenters, mirroring `defineTool`'s
 * execution schema (command required, description optional, optional fields
 * checked only when advertised). Invalid logged arguments fall back to the
 * generic presenter instead of throwing or drawing a fabricated card.
 */
function presentationRecord(args: unknown, advertised: AdvertisedArgs): Record<string, unknown> | undefined {
  if (typeof args !== 'object' || args === null || Array.isArray(args)) return undefined
  const record = args as Record<string, unknown>
  if (typeof record.command !== 'string') return undefined
  if (record.description !== undefined && typeof record.description !== 'string') return undefined
  if (record.timeoutMs !== undefined && typeof record.timeoutMs !== 'number') return undefined
  if (record.workdir !== undefined && typeof record.workdir !== 'string') return undefined
  if (advertised.background && record.run_in_background !== undefined && typeof record.run_in_background !== 'boolean') {
    return undefined
  }
  if (advertised.escalation) {
    if (record.sandbox_permissions !== undefined
      && (typeof record.sandbox_permissions !== 'string'
        || !ESCALATION_TARGETS.includes(record.sandbox_permissions as SandboxMode))) {
      return undefined
    }
    if (record.justification !== undefined && typeof record.justification !== 'string') return undefined
  }
  return record
}

/** Present a call to external UI bridges. The Web UI derives its own card. */
function presentCall(args: unknown, advertised: AdvertisedArgs): ToolCallViewLike | undefined {
  const record = presentationRecord(args, advertised)
  if (record === undefined) return undefined
  const command = record.command as string
  if (record.run_in_background === true) {
    const view: GenericCallViewLike = {
      card: 'generic',
      title: command,
      kind: 'execute',
      rawInput: command,
      ...typeof record.description === 'string' ? { content: [{ type: 'text', text: record.description }] } : {},
    }
    return view
  }
  const view: TerminalCallViewLike = {
    card: 'terminal',
    title: command,
    ...typeof record.description === 'string' ? { description: record.description } : {},
    ...typeof record.workdir === 'string' ? { cwd: record.workdir } : {},
  }
  return view
}

/** Present a completed result to external UI bridges. */
function presentResult(args: unknown, result: ToolResultLike, advertised: AdvertisedArgs): ToolResultViewLike | undefined {
  const block = result.content.length === 1 ? result.content[0] : undefined
  if (block === undefined || block.type !== 'text') return undefined
  const raw = block.text
  const record = presentationRecord(args, advertised)
  if (record === undefined) return undefined
  const kind = (result.value as { kind?: unknown } | undefined)?.kind
  const isBackground = record.run_in_background === true
    || kind === 'background'
    || /^started background job [^\n]+(?:\n|$)/.test(raw)
  const isPromoted = kind === 'promoted'
    // DSH 0.3's ToolResult carries `content`/`isError`/`meta`, not the tool
    // value, so an external bridge may not receive `value`. Recognize the
    // promoted marker as a fallback; otherwise a running job would be shown as
    // a terminal card with a bogus exit-0 pill.
    || /(?:^|\n)\[still running after \d+(?:\.\d+)?ms; moved to background job [^\]\n]+\]/.test(raw)
  if (isBackground || isPromoted || result.isError === true) {
    const view: GenericResultViewLike = {
      card: 'generic',
      content: [{ type: 'text', text: `\`\`\`console\n${raw.replace(/\n+$/, '')}\n\`\`\`` }],
    }
    return view
  }
  const parsed = parseExitStatus(raw)
  const view: TerminalResultViewLike = 'signal' in parsed
    ? { card: 'terminal', output: parsed.body, signal: parsed.signal }
    : parsed.exitCode === null
      // The terminal view's exitCode is a number; an explicit null exit is
      // rendered as a pill-less terminal (the Web card shows "no exit code").
      ? { card: 'terminal', output: parsed.body }
      : { card: 'terminal', output: parsed.body, exitCode: parsed.exitCode }
  return view
}

/** The runtime result of one tool execution. */
export function createBashTool(runtime: BashToolRuntime): ToolDefinitionLike {
  const backgroundEnabled = runtime.jobs !== undefined && typeof runtime.jobs.start === 'function'
  const promote = backgroundEnabled && typeof runtime.jobs?.wait === 'function'
    && typeof runtime.jobs?.read === 'function'
    && typeof runtime.jobs?.kill === 'function'
    && typeof runtime.jobs?.remove === 'function'
  let shellMode: string | undefined
  try {
    shellMode = runtime.shell?.sandboxMode
  } catch {
    // A shell executor whose capability getter throws cannot advertise
    // escalation; the policy service still decides every call.
    shellMode = undefined
  }
  const escalationModes: readonly SandboxMode[] = shellMode !== undefined && runtime.sandboxPolicy !== undefined
    ? ESCALATION_TARGETS
    : []
  const description = bashDescription(backgroundEnabled, promote, escalationModes.length > 0)
  const parameters = bashParameters(backgroundEnabled, promote, escalationModes)
  const outputSchema = bashOutputSchema()
  const advertised: AdvertisedArgs = {
    background: backgroundEnabled,
    escalation: escalationModes.length > 0,
  }

  const resolvePolicy = (exec: ToolExecutionLike): SandboxPolicyLike => {
    if (runtime.sandboxPolicy === undefined) {
      throw new Error(
        'sandbox policy service is unavailable; refusing to run bash without a known session mode '
        + '(read-only / workspace-write / danger-full-access)',
      )
    }
    const resolved = runtime.sandboxPolicy.resolve({
      ...exec.agent !== undefined ? { session: exec.agent.session } : {},
      ...exec.parent?.token !== undefined ? { parent: exec.parent.token } : {},
    })
    const validModes: readonly SandboxMode[] = ['read-only', 'workspace-write', 'danger-full-access']
    if (resolved === undefined || resolved === null || !validModes.includes(resolved.mode as SandboxMode)) {
      throw new Error(
        'sandbox policy is unavailable or invalid; refusing to run bash without a known session mode '
        + '(read-only / workspace-write / danger-full-access)',
      )
    }
    return resolved
  }

  const resolveCwd = async (exec: ToolExecutionLike): Promise<string | undefined> => {
    let cwd: string | undefined
    if (exec.agent !== undefined && runtime.workingDirectory !== undefined) {
      try {
        cwd = await runtime.workingDirectory.ensure(exec.agent, exec.signal)
      } catch (error) {
        if (exec.signal.aborted || (error instanceof Error && error.name === 'AbortError')) throw toolAborted()
        // DSH reports WORKING_DIRECTORY_* failures instead of
        // silently returning the recorded directory. Falling back here would
        // run the command in a directory the session no longer has, so the
        // call fails exactly like the official bash tool.
        throw error
      }
    }
    if (cwd === undefined) cwd = exec.agent?.session.header?.cwd
    return cwd
  }

  /**
   * Follow the official executor's resolved timeout/output budget. `pwsh-sandbox`
   * (the mounted Windows `ctx.shell`) supplies the deployment configuration even
   * though this plugin intentionally spawns Git Bash/MSYS2 itself.
   */
  const resolveLimits = (
    args: BashArgs,
    cwd: string | undefined,
    jobBacked: boolean,
  ): { timeoutMs: number; stdoutMaxBytes?: number; workdir?: string } => {
    if (runtime.shell !== undefined && typeof runtime.shell.resolve === 'function') {
      const spec = runtime.shell.resolve({
        command: args.command,
        ...cwd !== undefined ? { workdir: cwd } : {},
        ...args.timeoutMs !== undefined ? { timeoutMs: args.timeoutMs } : {},
        onExpiry: jobBacked ? 'none' : 'kill',
      })
      if (typeof spec.timeoutMs === 'number' && Number.isFinite(spec.timeoutMs) && spec.timeoutMs > 0) {
        return {
          timeoutMs: spec.timeoutMs,
          ...typeof spec.stdoutMaxBytes === 'number' && Number.isFinite(spec.stdoutMaxBytes) && spec.stdoutMaxBytes > 0
            ? { stdoutMaxBytes: spec.stdoutMaxBytes }
            : {},
          ...typeof spec.workdir === 'string' && spec.workdir.length > 0 ? { workdir: spec.workdir } : {},
        }
      }
    }
    return {
      timeoutMs: clampTimeout(args.timeoutMs),
      ...cwd !== undefined ? { workdir: cwd } : {},
    }
  }

  const collectDshEnv = (exec: ToolExecutionLike): Record<string, string> => {
    // A ShellEnvError for an invalid contribution must fail the call: the DSH
    // environment facts the model relies on would otherwise be missing.
    return runtime.shellEnv?.collect(exec) ?? {}
  }

  const startJob = (
    args: BashArgs,
    exec: ToolExecutionLike,
    env: NodeJS.ProcessEnv,
    cwd: string,
    timeoutMs: number,
    stdoutMaxBytes: number | undefined,
    attached = false,
  ): StartedJob => {
    const registry = runtime.jobs
    if (registry === undefined) {
      throw toolContextUnavailableError('background jobs unavailable: load @deepseek-ai/dsh-jobs and @deepseek-ai/dsh-tool-jobs')
    }
    let process: BashExecution | undefined
    let stopped: string | undefined
    let hooks: { failure(): { error: unknown } | undefined } | undefined
    const owner = exec.agent?.id
    const id = registry.start({
      kind: 'bash',
      label: args.command,
      ...args.description !== undefined ? { description: args.description } : {},
      ...owner !== undefined ? { owner } : {},
      toolCall: { callId: exec.callId, rootCallId: exec.rootCallId ?? exec.callId },
      ...attached ? { attached: true } : {},
      output: processSources(() => process),
      run: () => {
        const job = processJob(
          async (signal) => {
            process = createBashExecution(runtime.subprocess, runtime.profile, {
              command: args.command,
              cwd,
              env,
              onExpiry: 'none',
              timeoutMs,
              signal,
              ...stdoutMaxBytes !== undefined ? { stdoutMaxBytes } : {},
            })
            return process
          },
          processOutcome,
        )
        hooks = job
        return {
          done: job.done,
          cancel: (reason) => {
            stopped = reason
            job.cancel(reason)
          },
        }
      },
    })
    return {
      id,
      process: () => process,
      stopped: () => stopped,
      // `run` settles the preparation asynchronously; this reads the hooks at
      // call time, so a failure recorded after registration is still visible.
      failure: () => hooks?.failure(),
    }
  }

  const stopJob = async (
    registry: JobRegistryLike,
    id: string,
    owner: string | undefined,
    reason: string,
    timeoutMs: number,
  ): Promise<JobViewLike> => {
    try {
      registry.kill(id, owner, reason)
    } catch {
      // The job may already be gone; the wait below decides its state.
    }
    try {
      const settled = await registry.wait(id, timeoutMs, owner)
      if (settled.status !== 'running' && settled.status !== 'stopping') {
        try {
          registry.remove(id, owner)
        } catch {
          // Cleanup is best-effort; the process is already settled.
        }
      } else {
        try {
          registry.detach?.(id, owner)
        } catch {
          // A concurrent settlement may win the race; the job stays visible.
        }
      }
      return settled
    } catch {
      return { id, kind: 'bash', label: '', status: 'killed', startedAt: Date.now(), output: { total: 0, earliest: 0 } }
    }
  }

  const waitOnJob = async (
    registry: JobRegistryLike,
    attached: StartedJob,
    exec: ToolExecutionLike,
    timeoutMs: number,
    cwd: string,
    compat: boolean,
    sessionMode: string | undefined,
  ): Promise<BashValue> => {
    const owner = exec.agent?.id
    let view: JobViewLike
    try {
      view = await registry.wait(attached.id, timeoutMs, owner, exec.signal)
    } catch (error) {
      await stopJob(registry, attached.id, owner, 'tool call aborted', timeoutMs)
      if (exec.signal.aborted || (error instanceof Error && error.name === 'AbortError')) throw toolAborted()
      throw error instanceof Error ? error : new Error(String(error))
    }
    if (view.status === 'running' || view.status === 'stopping') {
      if (attached.process() === undefined) {
        await stopJob(registry, attached.id, owner, 'timed out during preparation', timeoutMs)
        const synthetic: ForegroundValue = {
          kind: 'foreground',
          cwd,
          exitCode: null,
          signal: null,
          timedOut: true,
          aborted: false,
          timeoutMs,
          stdout: { text: '', truncated: false },
          stderr: { text: '', truncated: false },
          sandbox: { mode: 'danger-full-access', denied: false },
          ...compat ? { compat: true, ...sessionMode !== undefined ? { sessionMode } : {} } : {},
        }
        return synthetic
      }
      // A consuming read can race an external removal; report that error
      // instead of fabricating an empty "still running" result.
      // DSH 0.4 registers foreground jobs as attached and hidden; detach moves
      // the timed-out job into the visible background roster before reading.
      registry.detach?.(attached.id, owner)
      const read: JobReadLike = registry.read(attached.id, owner)
      const output = ringDelta(read.chunks)
      const lossy = read.lossy
      const spill = read.job.output.spillPaths ?? []
      const promoted: PromotedValue = {
        kind: 'promoted',
        cwd,
        jobId: attached.id,
        timeoutMs,
        output: lossy
          ? `${output}${output.length > 0 && !output.endsWith('\n') ? '\n' : ''}[some output was dropped from memory; full output: ${spill.length > 0 ? spill.join(', ') : '(unavailable)'}]`
          : output,
        ...compat ? { compat: true, ...sessionMode !== undefined ? { sessionMode } : {} } : {},
      }
      return promoted
    }
    try {
      registry.remove(attached.id, owner)
    } catch {
      // The registry may have removed the settled job itself.
    }
    const process = attached.process()
    if (process === undefined) {
      // No process was published: the starter failed before the spawn. Keep the
      // original error (class/message) exactly as the foreground projection
      // would have thrown; a kill before the spawn has only its detail.
      const failure = attached.failure()
      throw failure === undefined ? new Error(view.detail ?? 'the bash job failed before its process was published') : failure.error
    }
    const result = await process.result()
    const stopped = attached.stopped()
    return {
      ...result,
      sandbox: { mode: 'danger-full-access', denied: false },
      ...stopped !== undefined ? { stopped } : {},
      ...compat ? { compat: true, ...sessionMode !== undefined ? { sessionMode } : {} } : {},
    }
  }

  return {
    name: 'bash',
    description,
    parameters,
    guidance: {
      section: 'tool:bash',
      order: 'TOOL_BASH',
      text: `${TOOL_BASH_TEXT} ${WINDOWS_COMPAT_GUIDANCE}`,
      retirement: TOOL_BASH_RETIREMENT,
    },
    output: {
      schema: outputSchema,
      render(_args: unknown, value: unknown): readonly ContentBlockLike[] {
        const typed = value as BashValue
        const backgroundNote = typed.kind === 'background' ? compatNote(typed) : undefined
        const text = typed.kind === 'background'
          ? `started background job ${typed.jobId}${backgroundNote !== undefined ? `\n${backgroundNote}` : ''}`
          : typed.kind === 'promoted'
            ? renderPromoted(typed)
            : renderResult(typed)
        return [{ type: 'text', text }]
      },
      presentationMeta(_args: unknown, value: unknown): unknown {
        const cwd = (value as { cwd?: unknown } | undefined)?.cwd
        return typeof cwd === 'string' ? { cwd } : undefined
      },
    },
    async execute(rawArgs: Record<string, unknown>, exec: ToolExecutionLike): Promise<BashValue> {
      const args = parseArgs(rawArgs, advertised)
      const standingPolicy = resolvePolicy(exec)
      const standingMode: SandboxMode = standingPolicy.mode
      validateBashArgs(args, standingMode, advertised)
      // Strict compatibility cannot honor a workspace-write grant. Intercept
      // only a genuine escalation from read-only with the field advertised; a
      // same-mode request reaches the ordinary strict refusal below, and a
      // weaker target is the official no-op in approveEscalation.
      if (runtime.compat === 'strict' && standingMode === 'read-only'
        && escalationModes.length > 0 && args.sandbox_permissions === 'workspace-write') {
        throw new Error(
          'bash cannot honor a workspace-write grant in strict compatibility mode: the MSYS2 runtime is blocked by the Windows file sandbox. '
          + 'Retry with sandbox_permissions: "danger-full-access" plus a justification, '
          + 'or set Settings → General → Terminal tool → Compatibility to auto and use a workspace-write session.',
        )
      }
      let approvedMode: SandboxMode | undefined
      // The composition guard belongs to the paired request only, exactly as
      // the official tool: repeating the effective mode needs no escalation
      // surface, and a lone `sandbox_permissions` is a pairing error.
      if (args.sandbox_permissions !== undefined && args.justification !== undefined) {
        approvedMode = await approveEscalation(
          {
            requestedMode: args.sandbox_permissions,
            justification: args.justification,
            effectiveMode: standingMode,
            subject: 'command',
          },
          approvalFor(exec, runtime.approval),
        )
      }
      const mode = approvedMode ?? standingMode
      const retryAdvice = escalationModes.length === 0
        ? 'This composition does not advertise sandbox escalation.'
        : runtime.compat === 'strict'
          ? 'Retry with sandbox_permissions: "danger-full-access" plus a justification.'
          : 'Retry with sandbox_permissions: "workspace-write"/"danger-full-access" plus a justification.'
      let compat = false
      let sessionMode: string | undefined
      if (mode === 'read-only') {
        throw new Error(
          'bash cannot run in a read-only session: the Windows sandbox cannot start the MSYS2 runtime, and running unconfined would break the read-only promise. '
          + 'Switch the session permission to '
          + (runtime.compat === 'strict' ? 'danger-full-access.' : 'workspace-write (compatibility mode) or danger-full-access.')
          + ' ' + retryAdvice,
        )
      }
      if (mode === 'workspace-write') {
        if (runtime.compat === 'strict') {
          throw new Error(
            'bash cannot run under the Windows file sandbox: the MSYS2 runtime is blocked by the restricted token. '
            + 'This deployment is in strict compatibility mode. Set Settings → General → Terminal tool → Compatibility to auto, or switch the session to danger-full-access. '
            + retryAdvice,
          )
        }
        compat = true
        sessionMode = mode
      }
      const explicitWorkdir = args.workdir !== undefined && args.workdir.trim().length > 0
      let requestedCwd: string | undefined
      try {
        const sessionCwd = await resolveCwd(exec)
        requestedCwd = !explicitWorkdir && sessionCwd === undefined
          ? undefined
          : await resolveWorkdir(args.workdir, sessionCwd, exec.signal)
      } catch (error) {
        if (exec.signal.aborted || (error instanceof Error && error.name === 'AbortError')) throw toolAborted()
        throw error
      }
      const env = composeEnv(runtime.profile, process.env, collectDshEnv(exec), runtime.foreignRoots ?? [])
      const jobBacked = args.run_in_background === true || (promote && runtime.jobs !== undefined)
      const limits = resolveLimits(args, requestedCwd, jobBacked)
      const cwd = limits.workdir ?? requestedCwd ?? process.cwd()
      const timeoutMs = limits.timeoutMs
      const stdoutMaxBytes = limits.stdoutMaxBytes
      const sandbox: SandboxInfoLike = { mode: 'danger-full-access', denied: false }

      if (args.run_in_background === true) {
        if (!backgroundEnabled) {
          // The schema omits `run_in_background` in this composition, yet an
          // undeclared key still reaches execute; reject it the way the
          // official tool does when no job runtime is mounted.
          throw toolContextUnavailableError('background jobs unavailable: load @deepseek-ai/dsh-jobs and @deepseek-ai/dsh-tool-jobs')
        }
        if (exec.signal.aborted) throw toolAborted()
        const attached = startJob(args, exec, env, cwd, timeoutMs, stdoutMaxBytes)
        const value: BackgroundValue = {
          kind: 'background',
          jobId: attached.id,
          cwd,
          ...compat ? { compat: true, ...sessionMode !== undefined ? { sessionMode } : {} } : {},
        }
        return value
      }

      if (promote && runtime.jobs !== undefined) {
        let attached: StartedJob | undefined
        try {
          attached = startJob(args, exec, env, cwd, timeoutMs, stdoutMaxBytes, typeof runtime.jobs.detach === 'function')
        } catch (error) {
          runtime.warn?.(`bash: job registration refused, running in the foreground with the timeout kill instead: ${String(error)}`)
        }
        if (attached !== undefined) {
          return await waitOnJob(runtime.jobs, attached, exec, timeoutMs, cwd, compat, sessionMode)
        }
      }

      const execution = createBashExecution(runtime.subprocess, runtime.profile, {
        command: args.command,
        cwd,
        env,
        onExpiry: 'kill',
        timeoutMs,
        signal: exec.signal,
        ...stdoutMaxBytes !== undefined ? { stdoutMaxBytes } : {},
      })
      const result = await execution.result()
      if (result.aborted) throw toolAborted()
      return {
        ...result,
        sandbox,
        ...compat ? { compat: true, ...sessionMode !== undefined ? { sessionMode } : {} } : {},
      }
    },
    presentCall(args: unknown) {
      return presentCall(args, advertised)
    },
    presentResult(args: unknown, result: ToolResultLike) {
      return presentResult(args, result, advertised)
    },
  }
}

/** Re-exported for tests and the compat checker. */
export { ESCALATION_TARGETS, escalationHintMarker }
