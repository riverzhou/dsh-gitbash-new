import test from 'node:test'
import assert from 'node:assert/strict'
import {
  PWSH_TOOL_NAME,
  probeDeploymentCapability,
  registerGlobalBash,
  registerReplacement,
  replaceTerminalTool,
} from '../lib/index.js'
import { createFakeSubprocess } from './helpers/fake-subprocess.mjs'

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
const workdir = process.cwd()

function fakeTools({ restrictThrows = false } = {}) {
  const registrations = []
  const restrictions = []
  const released = []
  return {
    registrations,
    restrictions,
    released,
    restrict(filter) {
      restrictions.push(filter)
      if (restrictThrows) throw new Error('unknown global tool "pwsh"')
      return () => released.push('restrict')
    },
    register(definition) {
      registrations.push(definition)
      return () => released.push(`register:${definition.name}`)
    },
  }
}

function fakePrompt() {
  const sections = []
  const released = []
  return {
    sections,
    released,
    section(entry) {
      sections.push(entry)
      return () => released.push(`section:${entry.name}`)
    },
    getSectionOrder(name) {
      return name === 'TOOL_PWSH' ? 1010 : 1000
    },
  }
}

function fakeHost({ tools = fakeTools(), agents } = {}) {
  const listeners = []
  const effects = []
  const subprocess = createFakeSubprocess({ stdout: 'ok\n' })
  return {
    tools,
    subprocess,
    listeners,
    effects,
    get(name) {
      if (name === 'tools') return tools
      if (name === 'subprocess') return subprocess
      if (name === 'shell') return { sandboxMode: 'workspace-write' }
      if (name === 'sandboxPolicy') return { resolve: () => ({ mode: 'workspace-write', workspaceRoot: workdir }) }
      if (name === 'shellEnv') return { collect: () => ({ DSH_HOME: String.raw`C:\Users\River\.dsh` }) }
      if (name === 'workingDirectory') return { ensure: async () => workdir }
      if (name === 'agents') return agents
      return undefined
    },
    on(event, listener) {
      listeners.push({ event, listener })
      return () => {}
    },
    effect(callback, label) {
      const dispose = callback()
      effects.push({ dispose, label })
      return dispose
    },
  }
}

function fakeAgent(tools, prompt, extras = {}) {
  const disposers = []
  return {
    id: 'agent-1',
    session: { id: 's1', header: { cwd: workdir } },
    ctx: {
      get(name) {
        if (name === 'tools') return tools
        if (name === 'systemPrompt') return prompt
        if (name in extras) return extras[name]
        return undefined
      },
      effect(callback) {
        const dispose = callback()
        if (typeof dispose === 'function') disposers.push(dispose)
      },
    },
    disposers,
  }
}

const discovery = { candidates: [profile], recommended: profile, notes: [] }
const cache = {
  get: () => discovery,
  peek: () => discovery,
  refresh: () => discovery,
}

function execution() {
  return {
    agent: { id: 'agent-1', session: { id: 's1', header: { cwd: workdir } }, ctx: {} },
    callId: 'call-1',
    rootCallId: 'root-1',
    signal: new AbortController().signal,
  }
}

test('global bash is registered once with tool-owned guidance and obeys inherited scope filters', () => {
  const host = fakeHost()
  const registration = registerGlobalBash({ host, settings: () => settings, cache })
  assert.equal(registration.ensure().installed, true)
  assert.equal(host.tools.registrations.length, 1)
  const tool = host.tools.registrations[0]
  assert.equal(tool.name, 'bash')
  assert.equal(tool.guidance.section, 'tool:bash')
  assert.equal(tool.guidance.order, 'TOOL_BASH')
  assert.equal(tool.guidance.text.includes('Check the [exit code: N] marker'), true)
  assert.equal(tool.guidance.text.includes('outside the DSH file sandbox'), true)
  assert.equal(tool.guidance.retirement, 'The bash tool is no longer available. Its guidance no longer applies.')
  // The guidance is owned by ctx.tools.register; no duplicate manual section is needed.
  assert.equal(registration.ensure().installed, true)
  assert.equal(host.tools.registrations.length, 1)
  registration.dispose()
  registration.dispose()
  assert.deepEqual(host.tools.released, ['register:bash'])
})

test('the global tool re-reads live settings for each execution and accepts omitted description', async () => {
  const host = fakeHost()
  let current = { ...settings }
  const registration = registerGlobalBash({ host, settings: () => current, cache })
  assert.equal(registration.ensure().installed, true)
  const tool = host.tools.registrations[0]
  const value = await tool.execute({ command: 'echo ok' }, execution())
  assert.equal(value.kind, 'foreground')
  assert.equal(value.stdout.text, 'ok\n')

  // The same tool registration follows a later compatibility change instead
  // of freezing the first agent's volatile settings.
  current = { ...current, compat: 'strict' }
  await assert.rejects(tool.execute({ command: 'echo ok' }, execution()), /strict compatibility mode/)
  registration.dispose()
})

test('a composition without sandboxPolicy refuses to register the global bash tool', () => {
  const host = fakeHost()
  const withoutPolicy = {
    ...host,
    get(name) {
      return name === 'sandboxPolicy' ? undefined : host.get(name)
    },
  }
  const registration = registerGlobalBash({ host: withoutPolicy, settings: () => settings, cache })
  const result = registration.ensure()
  assert.equal(result.installed, false)
  assert.match(result.reason ?? '', /ctx\.sandboxPolicy\.resolve is not available/)
  assert.equal(host.tools.registrations.length, 0)
})

test('replacement hides inherited pwsh and shadows its prompt without registering a local bash', () => {
  const host = fakeHost()
  const agentTools = fakeTools()
  const prompt = fakePrompt()
  const agent = fakeAgent(agentTools, prompt)
  const global = registerGlobalBash({ host, settings: () => settings, cache })
  assert.equal(global.ensure().installed, true)
  assert.equal(host.tools.registrations.length, 1)

  const attempt = replaceTerminalTool(host, agent, settings, profile)
  assert.equal(attempt.applied, true)
  assert.deepEqual(agentTools.restrictions[0], { deny: [PWSH_TOOL_NAME] })
  assert.equal(agentTools.registrations.length, 0, 'bash stays in the plugin scope, not the agent own layer')
  assert.equal(prompt.sections.length, 1)
  const pwsh = prompt.sections[0]
  assert.equal(pwsh.name, 'tool:pwsh')
  assert.equal(pwsh.text, '')
  assert.equal(pwsh.order, 1010)
  assert.equal(pwsh.retirement, 'The pwsh tool is no longer available. Its guidance no longer applies.')
  assert.equal(typeof host.tools.registrations[0].guidance, 'object')
  global.dispose()
})

test('an already-hidden pwsh is reported without half-registration', () => {
  const host = fakeHost()
  const tools = fakeTools({ restrictThrows: true })
  const prompt = fakePrompt()
  const agent = fakeAgent(tools, prompt)
  const attempt = replaceTerminalTool(host, agent, settings, profile)
  assert.equal(attempt.applied, false)
  assert.match(attempt.reason ?? '', /pwsh is not restrictable/)
  assert.equal(prompt.sections.length, 0)
})

test('an invalid profile is skipped', () => {
  const attempt = replaceTerminalTool(fakeHost(), fakeAgent(fakeTools(), fakePrompt()), settings, {
    ...profile,
    valid: false,
    problem: 'not installed',
  })
  assert.equal(attempt.applied, false)
  assert.equal(attempt.reason, 'not installed')
})

test('the built-in chat preset is left untouched', () => {
  const agentTools = fakeTools()
  const prompt = fakePrompt()
  const presets = { composedPreset: () => 'chat' }
  const attempt = replaceTerminalTool(fakeHost(), fakeAgent(agentTools, prompt, { agentPresets: presets }), settings, profile)
  assert.equal(attempt.applied, false)
  assert.match(attempt.reason ?? '', /chat preset/)
  assert.equal(agentTools.restrictions.length, 0)
  assert.equal(prompt.sections.length, 0)
})

test('deployment capability requires both subprocess and sandboxPolicy', () => {
  const withServices = {
    get(name) {
      if (name === 'subprocess') return { spawn() {} }
      if (name === 'sandboxPolicy') return { resolve() {} }
      return undefined
    },
  }
  const healthy = probeDeploymentCapability(withServices)
  if (process.platform === 'win32') assert.equal(healthy.supported, true)
  const noPolicy = {
    get(name) {
      return name === 'subprocess' ? { spawn() {} } : undefined
    },
  }
  const degraded = probeDeploymentCapability(noPolicy)
  assert.equal(degraded.supported, false)
  assert.match(degraded.reason ?? '', /ctx\.sandboxPolicy/)
})

test('registerReplacement ensures the global tool on agent/created and reports the attempt', () => {
  const host = fakeHost()
  const agentTools = fakeTools()
  const prompt = fakePrompt()
  const agent = fakeAgent(agentTools, prompt)
  const attempts = []
  const global = registerGlobalBash({ host, settings: () => settings, cache })
  registerReplacement({
    host,
    settings: () => settings,
    cache,
    ensureBash: global.ensure,
    onAttempt: (attempt, target) => attempts.push({ attempt, target }),
  })
  assert.equal(host.listeners[0].event, 'agent/created')
  host.listeners[0].listener({ agent })
  assert.equal(attempts.length, 1)
  assert.equal(attempts[0].attempt.applied, true)
  assert.equal(attempts[0].target.id, 'agent-1')
  assert.equal(host.tools.registrations.length, 1)
  assert.equal(agentTools.restrictions.length, 1)
  global.dispose()
})

test('registerReplacement skips an agent when the global tool cannot be ensured', () => {
  const host = fakeHost()
  const agentTools = fakeTools()
  const agent = fakeAgent(agentTools, fakePrompt())
  const attempts = []
  registerReplacement({
    host,
    settings: () => settings,
    cache,
    ensureBash: () => ({ installed: false, reason: 'no usable bash profile' }),
    onAttempt: attempt => attempts.push(attempt),
  })
  host.listeners[0].listener({ agent })
  assert.equal(attempts.length, 1)
  assert.equal(attempts[0].applied, false)
  assert.equal(attempts[0].reason, 'no usable bash profile')
  assert.equal(agentTools.restrictions.length, 0)
  assert.equal(agentTools.registrations.length, 0)
})

test('registerReplacement applies to existing live agents after a live plugin load', () => {
  const existingTools = fakeTools()
  const existingPrompt = fakePrompt()
  const existing = fakeAgent(existingTools, existingPrompt)
  const host = fakeHost({ agents: { list: () => [existing] } })
  const attempts = []
  registerReplacement({
    host,
    settings: () => settings,
    cache,
    ensureBash: () => ({ installed: true }),
    onAttempt: (attempt, target) => attempts.push({ attempt, target }),
  })
  assert.equal(attempts.length, 1)
  assert.equal(attempts[0].target, existing)
  assert.equal(attempts[0].attempt.applied, true)
  assert.deepEqual(existingTools.restrictions[0], { deny: ['pwsh'] })
})

test('the plugin-scope effects release the per-agent restriction and prompt shadow when the plugin unloads', () => {
  const host = fakeHost()
  const tools = fakeTools()
  const prompt = fakePrompt()
  const agent = fakeAgent(tools, prompt)
  const attempt = replaceTerminalTool(host, agent, settings, profile)
  assert.equal(attempt.applied, true)
  assert.equal(host.effects.length > 0, true)
  for (const { dispose } of [...host.effects].reverse()) {
    if (typeof dispose === 'function') dispose()
  }
  assert.equal(tools.released.includes('restrict'), true)
  assert.equal(prompt.released.includes('section:tool:pwsh'), true)
  // Releasing twice is safe (the plugin and the agent scope both own a release).
  for (const { dispose } of host.effects) {
    if (typeof dispose === 'function') dispose()
  }
  assert.equal(tools.released.filter(item => item === 'restrict').length, 1)
})
