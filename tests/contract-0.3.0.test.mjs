/**
 * Behavioural contract checks against the real DSH 0.4.0-rc.2 ToolsService,
 * SystemPrompt and native root registry. These catch scope/layer mistakes that
 * a hand-written `ctx.tools` fake cannot: restrictions only filter inherited
 * registrations, while an agent-local registration would stay visible.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { Context } from '@deepseek-ai/cordis'
import Tools from '@deepseek-ai/dsh-tools'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import * as NativeRoot from '@deepseek-ai/dsh-tool-registry-native'
import { createScope } from '@deepseek-ai/dsh-scope'
import { registerGlobalBash, replaceTerminalTool } from '../lib/index.js'

const profile = {
  id: 'git|c:\\git|MINGW64',
  flavor: 'git',
  path: String.raw`C:\Git\bin\bash.exe`,
  root: String.raw`C:\Git`,
  msystem: 'MINGW64',
  label: 'Git for Windows',
  valid: true,
}
const settings = { bashPath: '', msystem: 'auto', compat: 'auto' }
const discovery = { candidates: [profile], recommended: profile, notes: [] }
const cache = { get: () => discovery, peek: () => discovery, refresh: () => discovery }

async function setup() {
  const ctx = new Context()
  // The real SystemPrompt waits for a projection registry at init. Assembly
  // without a Session only needs the registration handle, not session state.
  ctx.provide('sessionProjections', {
    register: () => ({ [Symbol.dispose]() {}, stateOf: () => ({}) }),
  })
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(Tools)
  await ctx.plugin(NativeRoot)
  ctx.provide('shell', { sandboxMode: 'workspace-write' })
  ctx.provide('subprocess', { spawn() { throw new Error('not spawned in contract test') } })
  ctx.provide('sandboxPolicy', {
    resolve: () => ({ mode: 'workspace-write', workspaceRoot: process.cwd() }),
  })
  ctx.provide('shellEnv', { collect: () => ({}) })
  ctx.provide('workingDirectory', { ensure: async () => process.cwd() })
  return ctx
}

async function guidanceText(ctx, scope) {
  const assembly = await ctx.systemPrompt.assemble({ scope })
  return assembly.sections.find(section => section.name === 'tool:bash')?.text
}

function registerDummyPwsh(ctx) {
  return ctx.tools.register({
    name: 'pwsh',
    description: 'dummy preset terminal',
    parameters: { type: 'object', properties: {} },
    output: { schema: { type: 'object' }, render: () => [] },
    execute: async () => ({}),
  })
}

test('real ToolsService accepts the definition and agent-scope restrictions hide inherited global bash', async () => {
  const ctx = await setup()
  try {
    const registration = registerGlobalBash({ host: ctx, settings: () => settings, cache })
    assert.deepEqual(registration.ensure(), { installed: true })
    assert.deepEqual(ctx.tools.getAll().map(tool => tool.name), ['bash'])
    const registeredTool = ctx.tools.getAll()[0]
    // A fresh Cordis service proxy is returned on every ctx.get(), yet the
    // same registration must be reused rather than re-created.
    assert.deepEqual(registration.ensure(), { installed: true })
    assert.equal(ctx.tools.getAll()[0], registeredTool)
    assert.equal((await guidanceText(ctx)).includes('Check the [exit code: N] marker'), true)

    const agentKey = {}
    const scope = createScope(ctx, agentKey)
    // A restriction is installed before the plugin tool exists. It still
    // filters the later global registration because bash is inherited.
    const tools = scope.ctx.get('tools')
    const lift = tools.restrict({ deny: ['bash'] })
    assert.deepEqual(ctx.tools.getAll(agentKey).map(tool => tool.name), [])
    assert.equal(await guidanceText(ctx, agentKey), '')

    // Repeating deny after registration still hides it, and lifting restores it.
    const liftAgain = tools.restrict({ deny: ['bash'] })
    assert.deepEqual(ctx.tools.getAll(agentKey), [])
    liftAgain()
    lift()
    assert.deepEqual(ctx.tools.getAll(agentKey).map(tool => tool.name), ['bash'])

    registration.dispose()
    assert.deepEqual(ctx.tools.getAll(), [])
    const retired = await guidanceText(ctx)
    assert.equal((retired ?? '').includes('Check the [exit code: N] marker'), false)
  } finally {
    await ctx.fiber.dispose()
  }
})

test('real ToolsService exposes the dynamic schema from the mutable host capabilities', async () => {
  const ctx = await setup()
  try {
    const services = {
      subprocess: { spawn() { throw new Error('not spawned in contract test') } },
      sandboxPolicy: { resolve: () => ({ mode: 'workspace-write', workspaceRoot: process.cwd() }) },
      shell: undefined,
      jobs: undefined,
      shellEnv: { collect: () => ({}) },
      workingDirectory: { ensure: async () => process.cwd() },
    }
    const host = {
      get(name) {
        return name === 'tools' ? ctx.tools : services[name]
      },
    }
    const registration = registerGlobalBash({ host, settings: () => settings, cache })
    assert.equal(registration.ensure().installed, true)
    const keys = () => Object.keys(ctx.tools.getAll()[0].parameters.properties)
    assert.deepEqual(keys(), ['description', 'command', 'timeoutMs', 'workdir'])

    services.shell = { sandboxMode: 'workspace-write' }
    services.jobs = { start() {}, wait: async () => {}, read() {}, kill() {}, remove() {} }
    assert.deepEqual(keys(), [
      'description', 'command', 'timeoutMs', 'workdir',
      'run_in_background', 'sandbox_permissions', 'justification',
    ])
    registration.dispose()
  } finally {
    await ctx.fiber.dispose()
  }
})

test('preset/parent restrictions survive the per-agent pwsh replacement', async () => {
  const ctx = await setup()
  try {
    const registration = registerGlobalBash({ host: ctx, settings: () => settings, cache })
    assert.deepEqual(registration.ensure(), { installed: true })
    const disposePwsh = registerDummyPwsh(ctx)

    const presetKey = {}
    const preset = createScope(ctx, presetKey)
    const restrictPreset = preset.ctx.get('tools').restrict({ deny: ['bash'] })

    const agent = { id: 'agent-1', session: { header: { cwd: process.cwd() } }, ctx: null }
    const scope = createScope(preset.ctx, agent, { parent: presetKey })
    agent.ctx = scope.ctx
    const attempt = replaceTerminalTool(ctx, agent, settings, profile)
    assert.equal(attempt.applied, true)
    assert.deepEqual(ctx.tools.getAll(agent).map(tool => tool.name), [])
    assert.equal(await guidanceText(ctx, agent), '')

    restrictPreset()
    assert.deepEqual(ctx.tools.getAll(agent).map(tool => tool.name), ['bash'])
    attempt.release?.()
    const restored = ctx.tools.getAll(agent).map(tool => tool.name)
    assert.equal(restored.includes('pwsh'), true)
    assert.equal(restored.includes('bash'), true)
    disposePwsh()
    registration.dispose()
  } finally {
    await ctx.fiber.dispose()
  }
})

test('a real preset offering no terminal tool gets the inherited bash denied', async () => {
  const ctx = await setup()
  try {
    const registration = registerGlobalBash({ host: ctx, settings: () => settings, cache })
    assert.deepEqual(registration.ensure(), { installed: true })
    const agent = { id: 'web-only', session: { header: { cwd: process.cwd() } }, ctx: null }
    const scope = createScope(ctx, agent)
    agent.ctx = scope.ctx
    const attempt = replaceTerminalTool(ctx, agent, settings, profile)
    assert.equal(attempt.applied, true)
    assert.deepEqual(ctx.tools.getAll(agent).map(tool => tool.name), [])
    assert.equal(await guidanceText(ctx, agent), '')
    attempt.release?.()
    assert.deepEqual(ctx.tools.getAll(agent).map(tool => tool.name), ['bash'])
    registration.dispose()
  } finally {
    await ctx.fiber.dispose()
  }
})
