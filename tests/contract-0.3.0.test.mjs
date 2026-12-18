/**
 * Behavioural contract checks against the real DSH 0.3.0-rc.4 ToolsService,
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

test('real ToolsService accepts the definition and agent-scope restrictions hide inherited global bash', async () => {
  const ctx = await setup()
  try {
    const registration = registerGlobalBash({ host: ctx, settings: () => settings, cache })
    assert.deepEqual(registration.ensure(), { installed: true })
    assert.deepEqual(ctx.tools.getAll().map(tool => tool.name), ['bash'])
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
  } finally {
    await ctx.fiber.dispose()
  }
})

test('preset/parent restrictions survive the per-agent pwsh replacement', async () => {
  const ctx = await setup()
  try {
    const registration = registerGlobalBash({ host: ctx, settings: () => settings, cache })
    assert.deepEqual(registration.ensure(), { installed: true })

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
    registration.dispose()
  } finally {
    await ctx.fiber.dispose()
  }
})
