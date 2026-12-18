/**
 * Wiring regression for the top-level host entry. The unit helpers are tested
 * directly elsewhere; this exercises apply()'s composition, pending-agent
 * retry after a settings change, route state and complete disposal.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { apply, discoverBash } from '../lib/index.js'
import { createFakeSubprocess } from './helpers/fake-subprocess.mjs'

function makeTools() {
  const registrations = []
  const restrictions = []
  const released = []
  return {
    registrations,
    restrictions,
    released,
    getAll() { return [{ name: 'pwsh' }, { name: 'bash' }] },
    register(definition) {
      registrations.push(definition)
      return () => released.push(`register:${definition.name}`)
    },
    restrict(filter) {
      restrictions.push(filter)
      return () => released.push('restrict')
    },
  }
}

function makePrompt() {
  const sections = []
  return {
    sections,
    section(entry) { sections.push(entry); return () => {} },
    getSectionOrder() { return 1010 },
  }
}

function makeHost({ tools, agents }) {
  const listeners = []
  const effects = []
  const routes = new Map()
  const subprocess = createFakeSubprocess({ stdout: 'ok\n' })
  const services = {
    shell: { sandboxMode: 'workspace-write' },
    sandboxPolicy: { resolve: () => ({ mode: 'workspace-write', workspaceRoot: process.cwd() }) },
    shellEnv: { collect: () => ({}) },
    workingDirectory: { ensure: async () => process.cwd() },
  }
  const host = {
    listeners,
    effects,
    routes,
    tools,
    get(name) {
      if (name === 'tools') return tools
      if (name === 'subprocess') return subprocess
      if (name === 'agents') return agents
      if (name === 'connection') {
        return {
          fetch: {
            register(route) {
              routes.set(route.path, route)
              return () => routes.delete(route.path)
            },
          },
        }
      }
      return services[name]
    },
    on(event, listener) {
      const entry = { event, listener, active: true }
      listeners.push(entry)
      return () => { entry.active = false }
    },
    effect(callback) {
      const dispose = callback()
      effects.push(dispose)
      return dispose
    },
    emit(event, ...args) {
      for (const entry of listeners) {
        if (entry.active && entry.event === event) entry.listener(...args)
      }
    },
  }
  return host
}

test('apply composes global bash, routes and pending-agent retry, then disposes all', { skip: process.platform !== 'win32' }, async t => {
  const discovery = discoverBash({ full: true })
  if (discovery.recommended === undefined) {
    t.skip('this machine has no usable Git Bash / MSYS2 profile')
    return
  }
  const tools = makeTools()
  const prompt = makePrompt()
  const agents = {
    items: [],
    list() { return this.items },
    get(id) { return this.items.find(agent => agent.id === id) },
  }
  const host = makeHost({ tools, agents })
  const config = { bashPath: String.raw`C:\definitely-missing\bash.exe`, msystem: 'auto', compat: 'auto' }
  apply(host, config)
  assert.equal(tools.registrations.length, 0, 'an invalid path must not register bash')
  assert.equal(host.routes.size, 3)

  const disposers = []
  const agent = {
    id: 'apply-agent',
    session: { id: 'apply-session', header: { cwd: process.cwd() } },
    ctx: {
      get(name) {
        if (name === 'tools') return tools
        if (name === 'systemPrompt') return prompt
        return undefined
      },
      effect(callback) {
        const dispose = callback()
        if (typeof dispose === 'function') disposers.push(dispose)
      },
    },
  }
  agents.items.push(agent)
  host.emit('agent/created', { agent })
  assert.equal(tools.restrictions.length, 0, 'no pwsh shadow while the profile is invalid')

  config.bashPath = ''
  host.emit('loader/volatile-update', [['bashPath']])
  assert.equal(tools.registrations.filter(tool => tool.name === 'bash').length, 1)
  assert.deepEqual(tools.restrictions.at(-1), { deny: ['pwsh'] }, 'old agent is retried and only bash remains')
  assert.equal(disposers.length, 2)

  const route = host.routes.get('/api/dsh-gitbash/state')
  assert.ok(route)
  const response = await route.fetch({ async json() { return {} } })
  const state = await response.json()
  assert.equal(state.ok, true)
  assert.equal(state.lastReplace.applied, true)

  for (const dispose of [...host.effects].reverse()) {
    if (typeof dispose === 'function') dispose()
  }
  assert.equal(tools.released.includes('register:bash'), true)
  assert.equal(tools.released.includes('restrict'), true)
  assert.equal(host.routes.size, 0)
  assert.equal(host.listeners.every(entry => !entry.active), true)
})
