import test from 'node:test'
import assert from 'node:assert/strict'
import { copyFileSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { registerRoutes } from '../lib/index.js'
const ROUTE_STATE = '/api/dsh-gitbash/state'
const ROUTE_DISCOVER = '/api/dsh-gitbash/discover'
const ROUTE_VALIDATE = '/api/dsh-gitbash/validate'

const profile = {
  id: 'git|c:\\git|MINGW64',
  flavor: 'git',
  path: 'C:\\Git\\bin\\bash.exe',
  root: 'C:\\Git',
  msystem: 'MINGW64',
  label: 'Git for Windows',
  valid: true,
}

const settings = { bashPath: '', msystem: 'auto', compat: 'auto' }
const discovered = { candidates: [profile], recommended: profile, notes: [] }
const cache = {
  get: () => discovered,
  peek: () => discovered,
  refresh: () => ({ candidates: [profile], recommended: profile, notes: ['scanned'] }),
}

function harness(overrideSettings = settings, overrideCache = cache, extra = {}) {
  const routes = []
  const ctx = {
    get(name) {
      if (name === 'connection') return { fetch: { register: route => { routes.push(route); return () => {} } } }
      return undefined
    },
    on() { return () => {} },
    effect(callback) { callback() },
  }
  registerRoutes(ctx, {
    readSettings: () => overrideSettings,
    cache: overrideCache,
    settingsAvailable: () => true,
    capability: bashAvailable => ({ supported: true, backgroundJobs: true, bashAvailable, shellSandboxMode: 'workspace-write' }),
    lastReplace: () => ({ at: 1, applied: true }),
    ...extra,
  })
  return { routes, ctx }
}

test('registers the three exact /api routes', () => {
  const { routes } = harness()
  assert.deepEqual(routes.map(route => route.path).sort(), [ROUTE_DISCOVER, ROUTE_STATE, ROUTE_VALIDATE].sort())
  assert.ok(routes.every(route => route.methods.includes('POST') && route.requestBody === 'buffered'))
})

test('state returns settings, effective profile and capability', async () => {
  const { routes } = harness()
  const state = routes.find(route => route.path === ROUTE_STATE)
  const response = await state.fetch(new Request('http://x/', { method: 'POST', body: '{}' }))
  const body = await response.json()
  assert.equal(response.status, 200)
  assert.equal(body.ok, true)
  assert.equal(body.effective.path, 'C:\\Git\\bin\\bash.exe')
  assert.equal(body.candidates.length, 1)
  assert.equal(body.capability.shellSandboxMode, 'workspace-write')
  assert.equal(body.capability.bashAvailable, true)
  assert.equal(body.lastReplace.applied, true)
})

test('discover returns candidates and notes', async () => {
  const { routes } = harness()
  const discover = routes.find(route => route.path === ROUTE_DISCOVER)
  const response = await discover.fetch(new Request('http://x/', { method: 'POST', body: JSON.stringify({ savedPath: 'C:\\Git\\bin\\bash.exe', msystem: 'auto' }) }))
  const body = await response.json()
  assert.equal(body.ok, true)
  assert.equal(body.candidates[0].id, profile.id)
  assert.deepEqual(body.notes, ['scanned'])
})

test('validate accepts a bad body without throwing', async () => {
  const { routes } = harness()
  const validate = routes.find(route => route.path === ROUTE_VALIDATE)
  const response = await validate.fetch(new Request('http://x/', { method: 'POST', body: 'not json' }))
  const body = await response.json()
  assert.equal(body.ok, true)
  assert.equal(body.problem, 'bashPath is empty')
})

test('validate turns a failed version probe into a problem instead of a successful profile', { skip: process.platform !== 'win32' }, async () => {
  const root = mkdtempSync(join(tmpdir(), 'dsh-gitbash-route-invalid-'))
  const bin = join(root, 'usr', 'bin')
  mkdirSync(bin, { recursive: true })
  const bash = join(bin, 'bash.exe')
  copyFileSync(join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'where.exe'), bash)
  try {
    const { routes } = harness()
    const validate = routes.find(route => route.path === ROUTE_VALIDATE)
    const response = await validate.fetch(new Request('http://x/', {
      method: 'POST',
      body: JSON.stringify({ path: bash, msystem: 'auto' }),
    }))
    const body = await response.json()
    assert.equal(body.ok, true)
    assert.equal(body.profile, undefined)
    assert.equal(typeof body.problem, 'string')
    assert.equal(body.problem.length > 0, true)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('state exposes why a configured path is unusable', async () => {
  const { routes } = harness({ bashPath: String.raw`C:\missing\bash.exe`, msystem: 'auto', compat: 'auto' })
  const state = routes.find(route => route.path === ROUTE_STATE)
  const response = await state.fetch(new Request('http://x/', { method: 'POST', body: '{}' }))
  const body = await response.json()
  assert.equal(body.ok, true)
  assert.equal(body.effective, undefined)
  assert.match(body.problem, /does not exist/)
  assert.equal(body.candidates.length, 1)
})

test('a throwing ctx.get does not break route registration', () => {
  const ctx = {
    get() { throw new Error('service unavailable') },
    on() { return () => {} },
    effect(callback) { callback() },
  }
  assert.doesNotThrow(() => registerRoutes(ctx, {
    readSettings: () => settings,
    cache,
    settingsAvailable: () => true,
    capability: () => ({ supported: true, backgroundJobs: true, bashAvailable: true }),
    lastReplace: () => undefined,
  }))
})

test('a cold /state does not scan and reports bash unavailable consistently', async () => {
  let scans = 0
  const cold = {
    get() { scans += 1; return discovered },
    peek() { return undefined },
    refresh() { scans += 1; return discovered },
  }
  const { routes } = harness(settings, cold)
  const state = routes.find(route => route.path === ROUTE_STATE)
  const response = await state.fetch(new Request('http://x/', { method: 'POST', body: '{}' }))
  const body = await response.json()
  assert.equal(response.status, 200)
  assert.equal(scans, 0)
  assert.deepEqual(body.candidates, [])
  assert.equal(body.capability.bashAvailable, false)
  assert.match(body.problem, /discovery has not completed/)
})

test('cold /state skips onSync so a cold-cache request cannot trigger a full discovery', async () => {
  let scans = 0
  let syncs = 0
  const cold = {
    peek() { return undefined },
    get() { scans += 1; return discovered },
    refresh() { scans += 1; return discovered },
  }
  const { routes } = harness(settings, cold, { onSync: () => { syncs += 1 } })
  const state = routes.find(route => route.path === ROUTE_STATE)
  const response = await state.fetch(new Request('http://x/', { method: 'POST', body: '{}' }))
  assert.equal((await response.json()).ok, true)
  assert.equal(syncs, 0)
  assert.equal(scans, 0)
})

test('warm /state and /discover invoke onSync for pending-agent retries', async () => {
  let syncs = 0
  const { routes } = harness(settings, cache, { onSync: () => { syncs += 1 } })
  const state = routes.find(route => route.path === ROUTE_STATE)
  await state.fetch(new Request('http://x/', { method: 'POST', body: '{}' }))
  assert.equal(syncs, 1)
  const discover = routes.find(route => route.path === ROUTE_DISCOVER)
  await discover.fetch(new Request('http://x/', { method: 'POST', body: '{}' }))
  assert.equal(syncs, 2)
})
