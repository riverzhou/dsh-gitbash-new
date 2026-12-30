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

const defaultSettings = { bashPath: '', msystem: 'auto', compat: 'auto' }
const workdir = process.cwd()

function fakeTools({ restrictThrows = false, visible = ['pwsh'] } = {}) {
  const registrations = []
  const restrictions = []
  const released = []
  const state = { visible: [...visible] }
  return {
    registrations,
    restrictions,
    released,
    state,
    setVisible(names) { state.visible = [...names] },
    getAll() { return state.visible.map(name => ({ name })) },
    restrict(filter) {
      restrictions.push(filter)
      if (restrictThrows) throw new Error('pwsh is not restrictable')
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

function fakeHost({ tools = fakeTools(), agents, services = {} } = {}) {
  const listeners = []
  const effects = []
  const subprocess = createFakeSubprocess({ stdout: 'ok\n' })
  const state = {
    shell: { sandboxMode: 'workspace-write' },
    sandboxPolicy: { resolve: () => ({ mode: 'workspace-write', workspaceRoot: workdir }) },
    shellEnv: { collect: () => ({ DSH_HOME: String.raw`C:\Users\River\.dsh` }) },
    workingDirectory: { ensure: async () => workdir },
    ...services,
  }
  return {
    tools,
    subprocess,
    services: state,
    listeners,
    effects,
    get(name) {
      if (name === 'tools') return tools
      if (name === 'subprocess') return subprocess
      if (name === 'agents') return agents
      return state[name]
    },
    on(event, listener) {
      const entry = { event, listener, active: true }
      listeners.push(entry)
      return () => { entry.active = false }
    },
    effect(callback, label) {
      const dispose = callback()
      effects.push({ dispose, label })
      return dispose
    },
    emit(event, ...args) {
      for (const entry of listeners) {
        if (entry.active && entry.event === event) entry.listener(...args)
      }
    },
  }
}

function fakeAgent(tools, prompt, id = 'agent-1') {
  const disposers = []
  return {
    id,
    session: { id: `session-${id}`, header: { cwd: workdir } },
    ctx: {
      get(name) {
        if (name === 'tools') return tools
        if (name === 'systemPrompt') return prompt
        return undefined
      },
      effect(callback) {
        const inner = callback()
        let done = false
        const dispose = () => {
          if (done) return
          done = true
          const index = disposers.indexOf(dispose)
          if (index >= 0) disposers.splice(index, 1)
          if (typeof inner === 'function') inner()
        }
        disposers.push(dispose)
        return dispose
      },
    },
    disposers,
  }
}

function agentsRegistry(initial = []) {
  const items = [...initial]
  return {
    items,
    list() { return items },
    get(id) { return items.find(agent => agent.id === id) },
  }
}

function discoveryCache(initial) {
  let current = initial
  return {
    get: () => current,
    peek: () => current,
    refresh: () => current,
    set(next) { current = next },
  }
}

const validDiscovery = { candidates: [profile], recommended: profile, notes: [] }
const invalidDiscovery = { candidates: [], recommended: undefined, notes: ['no usable bash profile'] }

function execution() {
  return {
    agent: { id: 'agent-1', session: { id: 's1', header: { cwd: workdir } }, ctx: {} },
    callId: 'call-1',
    rootCallId: 'root-1',
    signal: new AbortController().signal,
  }
}

test('global bash is registered once with tool-owned guidance and disposes idempotently', () => {
  const host = fakeHost()
  const registration = registerGlobalBash({ host, settings: () => defaultSettings, cache: discoveryCache(validDiscovery) })
  assert.equal(registration.ensure().installed, true)
  assert.equal(host.tools.registrations.length, 1)
  const tool = host.tools.registrations[0]
  assert.equal(tool.name, 'bash')
  assert.equal(tool.guidance.section, 'tool:bash')
  assert.equal(tool.guidance.order, 'TOOL_BASH')
  assert.equal(tool.guidance.text.includes('Check the [exit code: N] marker'), true)
  assert.equal(tool.guidance.text.includes('outside the DSH file sandbox'), true)
  assert.equal(tool.guidance.retirement, 'The bash tool is no longer available. Its guidance no longer applies.')
  assert.equal(registration.ensure().installed, true)
  assert.equal(host.tools.registrations.length, 1)
  registration.dispose()
  registration.dispose()
  assert.deepEqual(host.tools.released, ['register:bash'])
})

test('global bash follows a replaced ToolsService instance', () => {
  const host = fakeHost()
  const first = host.tools
  const registration = registerGlobalBash({ host, settings: () => defaultSettings, cache: discoveryCache(validDiscovery) })
  assert.equal(registration.ensure().installed, true)
  assert.equal(first.registrations.length, 1)

  const second = fakeTools()
  const originalGet = host.get
  host.get = name => name === 'tools' ? second : originalGet(name)
  assert.equal(registration.ensure().installed, true)
  assert.equal(first.released.includes('register:bash'), true)
  assert.equal(second.registrations.length, 1)
  assert.equal(registration.ensure().installed, true)
  assert.equal(second.registrations.length, 1, 'the replacement service registration is reused')
  registration.dispose()
  assert.equal(second.released.includes('register:bash'), true)
})

test('the global tool schema updates when jobs/shell services appear or disappear', () => {
  const host = fakeHost({ services: { shell: undefined } })
  const registration = registerGlobalBash({ host, settings: () => defaultSettings, cache: discoveryCache(validDiscovery) })
  assert.equal(registration.ensure().installed, true)
  const tool = host.tools.registrations[0]
  assert.deepEqual(Object.keys(tool.parameters.properties), ['description', 'command', 'timeoutMs', 'workdir'])
  assert.equal(tool.parameters.properties.run_in_background, undefined)

  host.services.shell = { sandboxMode: 'workspace-write' }
  host.services.jobs = {
    start() {}, async wait() {}, read() {}, kill() {}, remove() {},
  }
  assert.deepEqual(Object.keys(tool.parameters.properties), [
    'description', 'command', 'timeoutMs', 'workdir',
    'run_in_background', 'sandbox_permissions', 'justification',
  ])
  assert.equal(tool.parameters.properties.sandbox_permissions.enum.join(','), 'workspace-write,danger-full-access')
  assert.equal(tool.presentCall({ command: 'x', run_in_background: true }).card, 'generic')

  delete host.services.jobs
  delete host.services.shell
  assert.deepEqual(Object.keys(tool.parameters.properties), ['description', 'command', 'timeoutMs', 'workdir'])
  assert.equal(tool.parameters.properties.sandbox_permissions, undefined)
  registration.dispose()
})

test('the global tool re-reads live settings for each execution and accepts omitted description', async () => {
  const host = fakeHost()
  let current = { ...defaultSettings }
  const registration = registerGlobalBash({ host, settings: () => current, cache: discoveryCache(validDiscovery) })
  assert.equal(registration.ensure().installed, true)
  const tool = host.tools.registrations[0]
  const value = await tool.execute({ command: 'echo ok' }, execution())
  assert.equal(value.kind, 'foreground')
  assert.equal(value.stdout.text, 'ok\n')

  current = { ...current, compat: 'strict' }
  await assert.rejects(tool.execute({ command: 'echo ok' }, execution()), /strict compatibility mode/)
  registration.dispose()
})

test('switching to an invalid profile removes the global tool and a later valid profile re-registers it', () => {
  const host = fakeHost()
  let current = { ...defaultSettings }
  const registration = registerGlobalBash({ host, settings: () => current, cache: discoveryCache(validDiscovery) })
  assert.equal(registration.ensure().installed, true)
  assert.equal(host.tools.registrations.length, 1)

  current = { ...current, bashPath: String.raw`C:\Missing\bash.exe` }
  assert.equal(registration.ensure().installed, false)
  assert.deepEqual(host.tools.released, ['register:bash'])
  assert.equal(registration.ensure().installed, false)

  current = { ...defaultSettings }
  assert.equal(registration.ensure().installed, true)
  assert.equal(host.tools.registrations.length, 2)
})

test('a composition without sandboxPolicy refuses to register the global bash tool', () => {
  const host = fakeHost({ services: { sandboxPolicy: undefined } })
  const registration = registerGlobalBash({ host, settings: () => defaultSettings, cache: discoveryCache(validDiscovery) })
  const result = registration.ensure()
  assert.equal(result.installed, false)
  assert.match(result.reason ?? '', /ctx\.sandboxPolicy\.resolve is not available/)
  assert.equal(host.tools.registrations.length, 0)
})

test('ensure catches a throwing discovery cache instead of breaking apply', () => {
  const cache = { get() { throw new Error('discovery exploded') }, peek: () => undefined, refresh() { throw new Error('discovery exploded') } }
  const registration = registerGlobalBash({ host: fakeHost(), settings: () => defaultSettings, cache })
  const result = registration.ensure()
  assert.equal(result.installed, false)
  assert.match(result.reason ?? '', /ensure failed: discovery exploded/)
})

test('terminal presets hide pwsh and shadow its prompt; release restores both without host effects', () => {
  const host = fakeHost()
  const agentTools = fakeTools({ visible: ['pwsh'] })
  const prompt = fakePrompt()
  const agent = fakeAgent(agentTools, prompt)
  const attempt = replaceTerminalTool(host, agent, defaultSettings, profile)
  assert.equal(attempt.applied, true)
  assert.equal(typeof attempt.release, 'function')
  assert.deepEqual(agentTools.restrictions[0], { deny: [PWSH_TOOL_NAME] })
  assert.equal(agentTools.registrations.length, 0)
  assert.equal(prompt.sections.length, 1)
  assert.equal(prompt.sections[0].name, 'tool:pwsh')
  assert.equal(prompt.sections[0].text, '')
  assert.equal(prompt.sections[0].order, 1010)
  assert.equal(prompt.sections[0].retirement, 'The pwsh tool is no longer available. Its guidance no longer applies.')
  // Agent-scope effects own the cleanup; no per-agent permanent host effect is registered.
  assert.equal(host.effects.length, 0)
  assert.equal(agent.disposers.length, 2)

  attempt.release()
  attempt.release()
  assert.equal(agentTools.released.filter(item => item === 'restrict').length, 1)
  assert.equal(prompt.released.filter(item => item === 'section:tool:pwsh').length, 1)
})

test('a preset with no terminal tool explicitly denies the inherited global bash', () => {
  const host = fakeHost()
  const agentTools = fakeTools({ visible: [] })
  const prompt = fakePrompt()
  const agent = fakeAgent(agentTools, prompt)
  const attempt = replaceTerminalTool(host, agent, defaultSettings, profile)
  assert.equal(attempt.applied, true)
  assert.deepEqual(agentTools.restrictions[0], { deny: ['bash'] })
  assert.equal(prompt.sections.length, 0)
  attempt.release()
  assert.equal(agentTools.released.includes('restrict'), true)
})

test('PTC run_code counts as a terminal preset and does not get the bash-deny branch', () => {
  const host = fakeHost()
  const agentTools = fakeTools({ visible: ['run_code'] })
  const agent = fakeAgent(agentTools, fakePrompt())
  const attempt = replaceTerminalTool(host, agent, defaultSettings, profile)
  assert.equal(attempt.applied, true)
  assert.deepEqual(agentTools.restrictions[0], { deny: ['pwsh'] })
  attempt.release()
})

test('an already-hidden pwsh is reported without half-registration', () => {
  const host = fakeHost()
  const tools = fakeTools({ visible: ['pwsh'], restrictThrows: true })
  const prompt = fakePrompt()
  const attempt = replaceTerminalTool(host, fakeAgent(tools, prompt), defaultSettings, profile)
  assert.equal(attempt.applied, false)
  assert.match(attempt.reason ?? '', /pwsh is not restrictable/)
  assert.equal(prompt.sections.length, 0)
})

test('an invalid profile is skipped', () => {
  const attempt = replaceTerminalTool(fakeHost(), fakeAgent(fakeTools(), fakePrompt()), defaultSettings, {
    ...profile,
    valid: false,
    problem: 'not installed',
  })
  assert.equal(attempt.applied, false)
  assert.equal(attempt.reason, 'not installed')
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
    get(name) { return name === 'subprocess' ? { spawn() {} } : undefined },
  }
  const degraded = probeDeploymentCapability(noPolicy)
  assert.equal(degraded.supported, false)
  assert.match(degraded.reason ?? '', /ctx\.sandboxPolicy/)
})

test('registerReplacement reconciles on agent/created and reports the attempt', () => {
  const host = fakeHost()
  const agentTools = fakeTools({ visible: ['pwsh'] })
  const prompt = fakePrompt()
  const agent = fakeAgent(agentTools, prompt)
  const attempts = []
  const global = registerGlobalBash({ host, settings: () => defaultSettings, cache: discoveryCache(validDiscovery) })
  const replacement = registerReplacement({
    host,
    settings: () => defaultSettings,
    cache: discoveryCache(validDiscovery),
    ensureBash: global.ensure,
    onAttempt: (attempt, target) => attempts.push({ attempt, target }),
  })
  assert.equal(attempts.length, 0)
  host.emit('agent/created', { agent })
  assert.equal(attempts.length, 1)
  assert.equal(attempts[0].attempt.applied, true)
  assert.equal(attempts[0].target.id, 'agent-1')
  assert.equal(host.tools.registrations.length, 1)
  assert.equal(agentTools.restrictions.length, 1)
  replacement()
  global.dispose()
})

test('a failed first reconciliation retries after settings become valid and the global tool appears', () => {
  const host = fakeHost()
  const agentTools = fakeTools({ visible: ['pwsh'] })
  const prompt = fakePrompt()
  const agent = fakeAgent(agentTools, prompt)
  const agents = agentsRegistry([agent])
  host.get = ((original) => name => name === 'agents' ? agents : original(name))(host.get)
  const cache = discoveryCache(invalidDiscovery)
  let current = { ...defaultSettings, bashPath: String.raw`C:\Missing\bash.exe` }
  const attempts = []
  const global = registerGlobalBash({ host, settings: () => current, cache })
  const replacement = registerReplacement({
    host,
    settings: () => current,
    cache,
    ensureBash: global.ensure,
    onAttempt: (attempt, target) => attempts.push({ attempt, target }),
  })
  assert.equal(attempts.length, 1)
  assert.equal(attempts[0].attempt.applied, false)
  assert.equal(agentTools.restrictions.length, 0)
  assert.equal(host.tools.registrations.length, 0)

  current = { ...defaultSettings }
  cache.set(validDiscovery)
  host.emit('loader/volatile-update', [['bashPath']])
  assert.equal(attempts.length, 2)
  assert.equal(attempts[1].attempt.applied, true)
  assert.equal(host.tools.registrations.length, 1)
  assert.deepEqual(agentTools.restrictions[0], { deny: ['pwsh'] })
  assert.equal(prompt.sections.at(-1).name, 'tool:pwsh')
  replacement()
  global.dispose()
})

test('invalid settings withdraw global bash and restore pwsh for active agents', () => {
  const host = fakeHost()
  const agentTools = fakeTools({ visible: ['pwsh'] })
  const prompt = fakePrompt()
  const agent = fakeAgent(agentTools, prompt)
  const agents = agentsRegistry([agent])
  host.get = ((original) => name => name === 'agents' ? agents : original(name))(host.get)
  const cache = discoveryCache(validDiscovery)
  let current = { ...defaultSettings }
  const global = registerGlobalBash({ host, settings: () => current, cache })
  const replacement = registerReplacement({
    host,
    settings: () => current,
    cache,
    ensureBash: global.ensure,
    onAttempt: () => {},
  })
  assert.equal(host.tools.registrations.length, 1)
  assert.equal(agentTools.restrictions.length, 1)

  current = { ...current, bashPath: String.raw`C:\Missing\bash.exe` }
  host.emit('loader/volatile-update')
  assert.equal(agentTools.released.includes('restrict'), true)
  assert.equal(host.tools.released.includes('register:bash'), true)

  current = { ...defaultSettings }
  host.emit('loader/volatile-update')
  assert.equal(host.tools.registrations.length, 2)
  assert.equal(agentTools.restrictions.length, 2)
  replacement()
  global.dispose()
})

test('a newly created agent retries agents that were pending from an earlier failure', () => {
  const host = fakeHost()
  const agentTools = fakeTools({ visible: ['pwsh'] })
  const prompt = fakePrompt()
  const oldAgent = fakeAgent(agentTools, prompt, 'old-agent')
  const newAgent = fakeAgent(agentTools, prompt, 'new-agent')
  let installed = false
  const attempts = []
  const replacement = registerReplacement({
    host,
    settings: () => defaultSettings,
    cache: discoveryCache(validDiscovery),
    ensureBash: () => installed ? { installed: true } : { installed: false, reason: 'not ready yet' },
    onAttempt: attempt => attempts.push(attempt),
  })
  host.emit('agent/created', { agent: oldAgent })
  assert.equal(attempts.at(-1).applied, false)
  assert.equal(agentTools.restrictions.length, 0)

  installed = true
  host.emit('agent/created', { agent: newAgent })
  assert.equal(attempts.at(-1).applied, true)
  // Both the new agent and the earlier pending agent are now active.
  assert.equal(agentTools.restrictions.length, 2)
  replacement()
})

test('uninspectable tool state is fail-closed and retried after the root recovers', () => {
  const host = fakeHost()
  const agentTools = fakeTools({ visible: ['pwsh'] })
  const originalGetAll = agentTools.getAll
  let broken = true
  agentTools.getAll = () => {
    if (broken) throw new Error('ToolCompositionError')
    return originalGetAll()
  }
  const prompt = fakePrompt()
  const agent = fakeAgent(agentTools, prompt)
  const agents = agentsRegistry([agent])
  host.get = ((original) => name => name === 'agents' ? agents : original(name))(host.get)
  const global = registerGlobalBash({ host, settings: () => defaultSettings, cache: discoveryCache(validDiscovery) })
  const replacement = registerReplacement({
    host,
    settings: () => defaultSettings,
    cache: discoveryCache(validDiscovery),
    ensureBash: global.ensure,
    onAttempt: () => {},
  })
  assert.deepEqual(agentTools.restrictions.at(-1), { deny: ['bash'] })
  assert.equal(prompt.sections.length, 0)
  assert.equal(agent.disposers.length, 1)

  broken = false
  const newTools = fakeTools({ visible: ['pwsh'] })
  const newPrompt = fakePrompt()
  const newAgent = fakeAgent(newTools, newPrompt, 'new-agent')
  host.emit('agent/created', { agent: newAgent })
  assert.deepEqual(agentTools.restrictions.at(-1), { deny: ['pwsh'] })
  assert.equal(prompt.sections.length, 1)
  // The provisional effect was removed before adding the replacement effects.
  assert.equal(agent.disposers.length, 2)
  assert.deepEqual(newTools.restrictions.at(-1), { deny: ['pwsh'] })
  assert.equal(newPrompt.sections.length, 1)
  replacement()
  global.dispose()
})

test('ensure withdraws a live registration when discovery or a required service fails, then recovers', () => {
  const host = fakeHost()
  const agentTools = fakeTools({ visible: ['pwsh'] })
  const prompt = fakePrompt()
  const agent = fakeAgent(agentTools, prompt)
  const agents = agentsRegistry([agent])
  const getHost = host.get
  host.get = ((original) => name => name === 'agents' ? agents : original(name))(getHost)
  const cache = discoveryCache(validDiscovery)
  const cacheGet = cache.get
  let brokenCache = false
  cache.get = () => {
    if (brokenCache) throw new Error('discovery exploded')
    return cacheGet()
  }
  const global = registerGlobalBash({ host, settings: () => defaultSettings, cache })
  const replacement = registerReplacement({
    host,
    settings: () => defaultSettings,
    cache,
    ensureBash: global.ensure,
    onAttempt: () => {},
  })
  assert.equal(host.tools.registrations.length, 1)
  assert.equal(agentTools.restrictions.length, 1)

  brokenCache = true
  host.emit('loader/volatile-update')
  assert.equal(host.tools.released.includes('register:bash'), true)
  assert.equal(agentTools.released.includes('restrict'), true)

  brokenCache = false
  host.emit('loader/volatile-update')
  assert.equal(host.tools.registrations.length, 2)
  assert.equal(agentTools.restrictions.length, 2)

  // Simulate a required service disappearing after a successful registration.
  host.get = name => name === 'subprocess' ? undefined : getHost(name)
  replacement.sync()
  assert.equal(host.tools.released.filter(item => item === 'register:bash').length, 2)
  assert.equal(agentTools.released.filter(item => item === 'restrict').length, 2)

  host.get = getHost
  replacement.sync()
  assert.equal(host.tools.registrations.length, 3)
  assert.equal(agentTools.restrictions.length, 3)
  replacement()
  global.dispose()
})

test('preset switches re-sync the terminal policy in both directions', async () => {
  const host = fakeHost()
  const agentTools = fakeTools({ visible: ['pwsh'] })
  const prompt = fakePrompt()
  const agent = fakeAgent(agentTools, prompt, 'switch-agent')
  const agents = agentsRegistry([agent])
  host.get = ((original) => name => name === 'agents' ? agents : original(name))(host.get)
  const cache = discoveryCache(validDiscovery)
  const global = registerGlobalBash({ host, settings: () => defaultSettings, cache })
  const replacement = registerReplacement({
    host,
    settings: () => defaultSettings,
    cache,
    ensureBash: global.ensure,
    onAttempt: () => {},
  })
  assert.deepEqual(agentTools.restrictions[0], { deny: ['pwsh'] })
  assert.equal(agent.disposers.length, 2)

  // Chat-like preset: no pwsh/run_code. Old pwsh restriction+shadow release;
  // inherited global bash is denied so the preset keeps no terminal.
  agentTools.setVisible([])
  host.emit('agent-preset/selected', 'switch-agent', 'chat')
  assert.deepEqual(agentTools.restrictions.at(-1), { deny: ['bash'] })
  assert.equal(agentTools.released.includes('restrict'), true)
  assert.equal(prompt.released.includes('section:tool:pwsh'), true)
  assert.equal(agent.disposers.length, 1)

  // Standard-like preset returns: bash deny releases and pwsh is hidden again.
  agentTools.setVisible(['pwsh'])
  host.emit('agent-preset/selected', 'switch-agent', 'standard')
  assert.deepEqual(agentTools.restrictions.at(-1), { deny: ['pwsh'] })
  assert.equal(prompt.sections.at(-1).name, 'tool:pwsh')
  assert.equal(agent.disposers.length, 2)
  replacement()
  assert.equal(agent.disposers.length, 0)
  global.dispose()
})

test('agent disposal and replacement disposal release active restrictions and listeners', () => {
  const host = fakeHost()
  const agents = agentsRegistry([])
  host.get = ((original) => name => name === 'agents' ? agents : original(name))(host.get)
  const agentTools = fakeTools({ visible: ['pwsh'] })
  const agent = fakeAgent(agentTools, fakePrompt())
  agents.items.push(agent)
  const global = registerGlobalBash({ host, settings: () => defaultSettings, cache: discoveryCache(validDiscovery) })
  const replacement = registerReplacement({
    host,
    settings: () => defaultSettings,
    cache: discoveryCache(validDiscovery),
    ensureBash: global.ensure,
    onAttempt: () => {},
  })
  assert.equal(agentTools.released.length, 0)
  host.emit('agent/disposed', { agent })
  assert.equal(agentTools.released.includes('restrict'), true)

  const agentB = fakeAgent(fakeTools({ visible: ['pwsh'] }), fakePrompt(), 'b')
  agents.items.push(agentB)
  host.emit('agent/created', { agent: agentB })
  assert.equal(agentB.ctx.get('tools').restrictions.length, 1)
  replacement()
  assert.equal(agentB.ctx.get('tools').released.includes('restrict'), true)
  assert.equal(host.listeners.every(entry => !entry.active), true)
  global.dispose()
})

test('registerReplacement does not hide pwsh when ensureBash is unavailable', () => {
  const host = fakeHost()
  const agentTools = fakeTools({ visible: ['pwsh'] })
  const agent = fakeAgent(agentTools, fakePrompt())
  const attempts = []
  const replacement = registerReplacement({
    host,
    settings: () => defaultSettings,
    cache: discoveryCache(validDiscovery),
    ensureBash: () => ({ installed: false, reason: 'tools unavailable' }),
    onAttempt: attempt => attempts.push(attempt),
  })
  host.emit('agent/created', { agent })
  assert.equal(attempts.at(-1).reason, 'tools unavailable')
  assert.equal(agentTools.restrictions.length, 0)
  assert.equal(agentTools.registrations.length, 0)
  replacement()
})
