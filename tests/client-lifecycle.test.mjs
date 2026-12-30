import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'

const source = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')

function loadClient() {
  let registration
  let fetchImpl = async () => { throw new Error('fetch not stubbed') }
  const React = {
    createElement: (type, props) => ({ type, props }),
    useEffect() {},
    useMemo: callback => callback(),
    useRef: value => ({ current: value }),
    useState: value => [value, () => {}],
    useSyncExternalStore: getSnapshot => getSnapshot(),
  }
  const sandbox = {
    window: { __ModuleLoader__: { load: value => { registration = value } } },
    console,
    fetch: (...args) => fetchImpl(...args),
    setTimeout,
    clearTimeout,
  }
  vm.runInNewContext(source, sandbox, { filename: 'lib/client.js' })
  if (registration === undefined) throw new Error('client bundle did not register')
  const jsxRuntime = {
    jsx: (type, props) => ({ type, props }),
    jsxs: (type, props) => ({ type, props }),
    Fragment: 'Fragment',
  }
  const requireStub = (id) => {
    if (id === 'react') return React
    if (id === 'react/jsx-runtime') return jsxRuntime
    throw new Error(`unexpected client require: ${id}`)
  }
  return {
    registration,
    exports: registration.factory(requireStub),
    setFetch(impl) { fetchImpl = impl },
  }
}

const profile = {
  id: 'git|c:\\git|MINGW64',
  flavor: 'git',
  path: String.raw`C:\Git\usr\bin\bash.exe`,
  root: String.raw`C:\Git`,
  msystem: 'MINGW64',
  label: 'Git for Windows',
  valid: true,
}

const VIEW = {
  ok: true,
  platform: 'win32',
  settingsAvailable: true,
  bashPath: '',
  msystem: 'auto',
  compat: 'auto',
  candidates: [profile],
  recommended: profile,
  effective: profile,
  capability: { supported: true, backgroundJobs: true, bashAvailable: true, shellSandboxMode: 'workspace-write' },
  namespace: 'dsh-gitbash',
}

function response(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    async text() { return JSON.stringify(body) },
  }
}

function fakeScope(overrides = {}) {
  const snapshot = {
    status: 'ready',
    value: { bashPath: '', msystem: 'auto', compat: 'auto' },
    writable: true,
    revision: 1,
    base: {},
    user: {},
    ...overrides,
  }
  const listeners = new Set()
  return {
    snapshot,
    mutateOps: [],
    async mutate(ops) {
      this.mutateOps.push(ops)
      return true
    },
    async set() { return true },
    async unset() { return true },
    getSnapshot() { return snapshot },
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    emit() {
      for (const listener of [...listeners]) listener()
    },
  }
}

function slotsFake() {
  const entries = []
  let injectedKey
  return {
    entries,
    get injectedKey() { return injectedKey },
    inject(key, callback) {
      injectedKey = key
      return callback()
    },
    register(options, component) {
      const entry = { options, component, disposed: false }
      entries.push(entry)
      return () => { entry.disposed = true }
    },
  }
}

function contextFake({ slots, forms, locale }) {
  const effects = []
  const injections = []
  return {
    effects,
    injections,
    get(name) {
      if (name === 'slots') return slots
      if (name === 'locale') return locale
      if (name === 'configForms') return forms
      return undefined
    },
    effect(callback) {
      const dispose = callback()
      effects.push(dispose)
      return dispose
    },
    inject(services, callback) {
      injections.push({ services: [...services], callback })
    },
  }
}

const localeFake = {
  register() { return () => {} },
  bind() { return key => key },
}

const tick = () => new Promise(resolve => setTimeout(resolve, 0))

test('client bundle registers the package id and its entry exports', () => {
  const client = loadClient()
  assert.equal(client.registration.id, '@riverzh/dsh-gitbash')
  assert.equal(typeof client.exports.apply, 'function')
  assert.deepEqual(JSON.parse(JSON.stringify(client.exports.inject)), ['slots', 'locale', 'configForms'])
  assert.equal(typeof client.exports.decodeConfig, 'function')
  assert.equal(typeof client.exports.createRowController, 'function')
})

test('decodeConfig trims quoted paths and falls back on bad fields', () => {
  const client = loadClient()
  assert.deepEqual(JSON.parse(JSON.stringify(client.exports.decodeConfig({ bashPath: ' "C:\\Git\\bin\\bash.exe" ', msystem: 'UCRT64', compat: 'strict' }))), {
    bashPath: String.raw`C:\Git\bin\bash.exe`,
    msystem: 'UCRT64',
    compat: 'strict',
  })
  assert.deepEqual(JSON.parse(JSON.stringify(client.exports.decodeConfig({ msystem: 7, compat: null }))), {
    bashPath: '',
    msystem: 'auto',
    compat: 'auto',
  })
  assert.equal(client.exports.decodeConfig([]), undefined)
})

test('the settings row follows whileServed instead of seating immediately', () => {
  const client = loadClient()
  const slots = slotsFake()
  const servedCallbacks = []
  const forms = {
    get() { return fakeScope() },
    whileServed(namespaces, register) {
      assert.deepEqual([...namespaces], ['dsh-gitbash'])
      servedCallbacks.push(register)
      return () => {}
    },
  }
  client.exports.apply(contextFake({ slots, forms, locale: localeFake }))
  assert.equal(slots.entries.length, 0, 'row waits for the namespace to be served')
  assert.equal(servedCallbacks.length, 1)
  const release = servedCallbacks[0](new Set(['dsh-gitbash']))
  assert.equal(slots.entries.length, 1)
  assert.deepEqual(JSON.parse(JSON.stringify(slots.entries[0].options)), {
    name: 'settings.general.item', id: 'git-bash', order: 60, locale: 'dsh-gitbash',
  })
  assert.equal(typeof slots.entries[0].component, 'function')
  release()
  assert.equal(slots.entries[0].disposed, true)
  const releaseAgain = servedCallbacks[0](new Set(['dsh-gitbash']))
  assert.equal(slots.entries.length, 2, 'the row is re-seated when the namespace returns')
  releaseAgain()
})

test('plugin teardown disposes the watch and a fresh apply with a replacement provider seats its row', () => {
  const client = loadClient()
  const slots = slotsFake()
  const served = []
  let watchDisposed = false
  let off
  const forms = {
    get() { return fakeScope() },
    whileServed(namespaces, register) {
      served.push(register)
      return () => {
        watchDisposed = true
        off?.()
      }
    },
  }
  const ctx = contextFake({ slots, forms, locale: localeFake })
  client.exports.apply(ctx)
  assert.equal(served.length, 1, 'the provider is watched exactly once')
  off = served[0](new Set(['dsh-gitbash']))
  assert.equal(slots.entries.length, 1)
  for (const dispose of [...ctx.effects].reverse()) {
    if (typeof dispose === 'function') dispose()
  }
  assert.equal(watchDisposed, true, 'the provider watch is released with the plugin fiber')
  assert.equal(slots.entries[0].disposed, true, 'the row is removed with the plugin fiber')

  const replacementCtx = contextFake({
    slots,
    locale: localeFake,
    forms: {
      get() { return fakeScope() },
      whileServed(namespaces, register) {
        served.push(register)
        return () => {}
      },
    },
  })
  client.exports.apply(replacementCtx)
  assert.equal(served.length, 2, 'the replacement provider is watched')
  served[1](new Set(['dsh-gitbash']))
  assert.equal(slots.entries.length, 2, 'a fresh row is seated for the replacement provider')
  assert.equal(slots.entries[0].disposed, true, 'the old row stays released')
})

test('the store applies /state and merges a path+environment write atomically', async () => {
  const client = loadClient()
  const urls = []
  client.setFetch(async (url) => {
    urls.push(url)
    return response(VIEW)
  })
  const scope = fakeScope()
  const controller = client.exports.createRowController(scope)
  const stop = controller.start()
  await tick()
  let state = controller.store.getState()
  assert.equal(urls[0], 'api/dsh-gitbash/state', 'browser requests stay document-relative')
  assert.equal(state.status, 'ready')
  assert.equal(state.effective.id, profile.id)
  assert.equal(state.candidates.length, 1)
  await controller.setConfig({ bashPath: String.raw`C:\Git\usr\bin\bash.exe`, msystem: 'auto' })
  assert.deepEqual(JSON.parse(JSON.stringify(scope.mutateOps[0])), [
    { op: 'set', path: ['bashPath'], value: String.raw`C:\Git\usr\bin\bash.exe` },
    { op: 'set', path: ['msystem'], value: 'auto' },
  ])
  stop()
})

test('a stale /state response cannot overwrite a newer one', async () => {
  const client = loadClient()
  const pending = []
  client.setFetch(() => new Promise(resolve => { pending.push(resolve) }))
  const controller = client.exports.createRowController(fakeScope())
  const stop = controller.start()
  await tick()
  assert.equal(pending.length, 1)
  const newer = controller.refresh()
  await tick()
  assert.equal(pending.length, 2)
  pending[1](response({ ...VIEW, platform: 'NEW' }))
  await newer
  pending[0](response({ ...VIEW, platform: 'OLD' }))
  await tick()
  assert.equal(controller.store.getState().platform, 'NEW')
  stop()
})

test('a stale /validate response cannot overwrite a newer validation', async () => {
  const client = loadClient()
  const pending = []
  client.setFetch(url => {
    if (url.endsWith('/state')) return Promise.resolve(response(VIEW))
    if (url.endsWith('/validate')) return new Promise(resolve => { pending.push(resolve) })
    throw new Error(`unexpected request: ${url}`)
  })
  const controller = client.exports.createRowController(fakeScope())
  const stop = controller.start()
  await tick()
  const older = controller.validate(String.raw`C:\Draft\A\bash.exe`)
  const newer = controller.validate(String.raw`C:\Draft\B\bash.exe`)
  await tick()
  assert.equal(pending.length, 2)
  pending[1](response({ ok: true, profile: { ...profile, path: String.raw`C:\Draft\B\bash.exe` } }))
  await newer
  pending[0](response({ ok: true, problem: 'older draft is invalid' }))
  await older
  await tick()
  const state = controller.store.getState()
  assert.equal(state.error, undefined)
  assert.equal(state.notice, client.exports.NOTICE_VERSION_OK_UNSAVED)
  stop()
})

test('a stale /discover response cannot overwrite a newer scan', async () => {
  const client = loadClient()
  const pending = []
  client.setFetch(url => {
    if (url.endsWith('/state')) return Promise.resolve(response(VIEW))
    if (url.endsWith('/discover')) return new Promise(resolve => { pending.push(resolve) })
    throw new Error(`unexpected request: ${url}`)
  })
  const controller = client.exports.createRowController(fakeScope())
  const stop = controller.start()
  await tick()
  const older = controller.discover()
  const newer = controller.discover()
  await tick()
  assert.equal(pending.length, 2)
  pending[1](response({ ok: true, candidates: [profile], notes: ['newer scan'] }))
  await newer
  await tick()
  pending[0](response({ ok: true, candidates: [profile], notes: ['older scan'] }))
  await older
  await tick()
  assert.equal(controller.store.getState().notice, 'newer scan')
  stop()
})

test('changing the draft invalidates an in-flight validation result', async () => {
  const client = loadClient()
  const pending = []
  client.setFetch(url => {
    if (url.endsWith('/state')) return Promise.resolve(response(VIEW))
    if (url.endsWith('/validate')) return new Promise(resolve => { pending.push(resolve) })
    throw new Error(`unexpected request: ${url}`)
  })
  const controller = client.exports.createRowController(fakeScope())
  const stop = controller.start()
  await tick()
  const testing = controller.validate(String.raw`C:\Draft\bash.exe`)
  await tick()
  assert.equal(pending.length, 1)
  controller.invalidateValidation()
  assert.equal(controller.store.getState().validating, false)
  pending[0](response({ ok: true, profile }))
  await testing
  await tick()
  assert.equal(controller.store.getState().notice, undefined)
  assert.equal(controller.store.getState().error, undefined)
  stop()
})

test('an external config change invalidates an in-flight draft validation', async () => {
  const client = loadClient()
  const pending = []
  client.setFetch(url => {
    if (url.endsWith('/state')) return Promise.resolve(response(VIEW))
    if (url.endsWith('/validate')) return new Promise(resolve => { pending.push(resolve) })
    throw new Error(`unexpected request: ${url}`)
  })
  const scope = fakeScope()
  const controller = client.exports.createRowController(scope)
  const stop = controller.start()
  await tick()
  const testing = controller.validate(String.raw`C:\Draft\bash.exe`)
  await tick()
  assert.equal(pending.length, 1)
  scope.snapshot.value = { bashPath: String.raw`C:\New\bash.exe`, msystem: 'auto', compat: 'auto' }
  scope.emit()
  await tick()
  pending[0](response({ ok: true, profile }))
  await testing
  await tick()
  const state = controller.store.getState()
  assert.equal(state.config.bashPath, String.raw`C:\New\bash.exe`)
  assert.equal(state.notice, undefined)
  assert.equal(state.error, undefined)
  stop()
})

test('a refresh does not hide a validated unsaved draft behind a saved problem', async () => {
  const client = loadClient()
  client.setFetch(async url => {
    if (url.endsWith('/state')) {
      return response({
        ...VIEW,
        bashPath: String.raw`C:\bad\bash.exe`,
        effective: undefined,
        problem: 'saved path does not exist',
      })
    }
    if (url.endsWith('/validate')) return response({ ok: true, profile })
    throw new Error(`unexpected request: ${url}`)
  })
  const scope = fakeScope({ value: { bashPath: String.raw`C:\bad\bash.exe`, msystem: 'auto', compat: 'auto' } })
  const controller = client.exports.createRowController(scope)
  const stop = controller.start()
  await tick()
  await controller.validate(String.raw`C:\Draft\good.exe`)
  assert.equal(controller.store.getState().notice, client.exports.NOTICE_VERSION_OK_UNSAVED)
  await controller.refresh()
  assert.equal(controller.store.getState().problem, 'saved path does not exist')
  assert.equal(controller.store.getState().notice, client.exports.NOTICE_VERSION_OK_UNSAVED)
  stop()
})

test('testing the auto-discovered effective path reports an unsaved draft with msystem auto', async () => {
  const client = loadClient()
  const validateBodies = []
  client.setFetch(async (url, init) => {
    if (url.endsWith('/state')) return response(VIEW)
    if (url.endsWith('/validate')) {
      validateBodies.push(JSON.parse(init.body))
      return response({ ok: true, profile })
    }
    throw new Error(`unexpected request: ${url}`)
  })
  const controller = client.exports.createRowController(fakeScope())
  const stop = controller.start()
  await tick()
  await controller.validate(profile.path)
  assert.equal(controller.store.getState().notice, client.exports.NOTICE_VERSION_OK_UNSAVED)
  assert.equal(validateBodies[0].msystem, 'auto')
  stop()
})

test('a config change from another window refreshes the effective profile', async () => {
  const client = loadClient()
  let stateCalls = 0
  client.setFetch(async url => {
    if (!url.endsWith('/state')) throw new Error(`unexpected request: ${url}`)
    stateCalls += 1
    const nextPath = String.raw`C:\New\bash.exe`
    return response({
      ...VIEW,
      bashPath: stateCalls === 1 ? '' : nextPath,
      effective: stateCalls === 1 ? profile : { ...profile, id: 'git|c:\\new|MINGW64', path: nextPath, root: String.raw`C:\New` },
    })
  })
  const scope = fakeScope()
  const controller = client.exports.createRowController(scope)
  const stop = controller.start()
  await tick()
  assert.equal(controller.store.getState().effective.path, profile.path)
  scope.snapshot.value = { bashPath: String.raw`C:\New\bash.exe`, msystem: 'auto', compat: 'auto' }
  scope.emit()
  await tick()
  await tick()
  assert.equal(controller.store.getState().config.bashPath, String.raw`C:\New\bash.exe`)
  assert.equal(controller.store.getState().effective.path, String.raw`C:\New\bash.exe`)
  assert.equal(stateCalls, 2)
  stop()
})

test('a passive refresh keeps a save error and clears a stale notice on a problem', async () => {
  const client = loadClient()
  const pending = []
  client.setFetch(() => new Promise(resolve => { pending.push(resolve) }))
  const scope = fakeScope()
  const controller = client.exports.createRowController(scope)
  const stop = controller.start()
  await tick()
  scope.mutate = async () => { throw new Error('revision conflict') }
  await controller.setConfig({ compat: 'strict' })
  assert.match(controller.store.getState().error, /revision conflict/)
  pending[0](response(VIEW))
  await tick()
  assert.equal(controller.store.getState().error, 'revision conflict')

  // A failed passive refresh must not replace the user-owned save error.
  client.setFetch(async () => { throw new Error('network down') })
  await controller.refresh()
  assert.match(controller.store.getState().error, /revision conflict/)

  client.setFetch(async () => response({ ...VIEW, effective: undefined, problem: 'bashPath does not exist' }))
  await controller.refresh()
  assert.equal(controller.store.getState().notice, undefined)
  stop()
})

test('a malformed /state body lands in the row error instead of crashing it', async () => {
  const client = loadClient()
  client.setFetch(async () => response({ ok: true }))
  const controller = client.exports.createRowController(fakeScope())
  const stop = controller.start()
  await tick()
  assert.equal(controller.store.getState().status, 'error')
  assert.match(controller.store.getState().error, /unexpected \/state response/)
  stop()
})

test('validate tests the draft path and keeps the saved effective profile on a draft failure', async () => {
  const client = loadClient()
  const requests = []
  client.setFetch(async (url, options) => {
    const body = JSON.parse(options.body)
    requests.push({ url, body })
    if (url.endsWith('/state')) return response(VIEW)
    if (url.endsWith('/validate')) return response({ ok: true, problem: 'draft is invalid' })
    return response({ ok: true, candidates: [], notes: [] })
  })
  const controller = client.exports.createRowController(fakeScope())
  const stop = controller.start()
  await tick()
  const before = controller.store.getState().effective
  await controller.validate(String.raw`C:\Draft\bash.exe`)
  const request = requests.find(item => item.url.endsWith('/validate'))
  assert.equal(request.body.path, String.raw`C:\Draft\bash.exe`)
  assert.equal(request.body.msystem, 'auto', 'a draft is tested with Apply semantics')
  assert.equal(controller.store.getState().error, 'draft is invalid')
  assert.equal(controller.store.getState().effective, before, 'a draft failure must not clear the saved profile')
  // A later passive refresh does not erase the validate-owned error.
  client.setFetch(async () => response(VIEW))
  await controller.refresh()
  assert.equal(controller.store.getState().error, 'draft is invalid')
  stop()
})

test('a save during an in-flight Test clears the validating flag and drops the Test', async () => {
  const client = loadClient()
  const pendingValidate = []
  client.setFetch(async (url) => {
    if (url.endsWith('/validate')) return new Promise(resolve => { pendingValidate.push(resolve) })
    return response(VIEW)
  })
  const controller = client.exports.createRowController(fakeScope())
  const stop = controller.start()
  await tick()
  const testing = controller.validate(String.raw`C:\Draft\bash.exe`)
  await tick()
  assert.equal(controller.store.getState().validating, true)
  await controller.setConfig({ bashPath: String.raw`C:\Git\usr\bin\bash.exe`, msystem: 'auto' })
  assert.equal(controller.store.getState().validating, false, 'save releases the abandoned Test spinner')
  pendingValidate[0](response({ ok: true, profile }))
  await testing
  assert.equal(controller.store.getState().validating, false)
  stop()
})

test('a Test with an empty draft in auto mode validates the effective path', async () => {
  const client = loadClient()
  const requests = []
  client.setFetch(async (url, options) => {
    if (url.endsWith('/state')) return response(VIEW)
    requests.push(JSON.parse(options.body))
    return response({ ok: true, profile })
  })
  const controller = client.exports.createRowController(fakeScope())
  const stop = controller.start()
  await tick()
  await controller.validate()
  assert.equal(requests.at(-1).path, profile.path)
  assert.equal(requests.at(-1).msystem, 'auto')
  assert.equal(controller.store.getState().notice, client.exports.NOTICE_VERSION_OK)
  stop()
})

test('malformed lastReplace/shellSandboxMode state is rejected instead of crashing the row', async () => {
  const client = loadClient()
  client.setFetch(async () => response({ ...VIEW, lastReplace: null }))
  const controller = client.exports.createRowController(fakeScope())
  const stop = controller.start()
  await tick()
  assert.equal(controller.store.getState().status, 'error')
  stop()

  client.setFetch(async () => response({ ...VIEW, capability: { ...VIEW.capability, shellSandboxMode: {} } }))
  const second = client.exports.createRowController(fakeScope())
  const stop2 = second.start()
  await tick()
  assert.equal(second.store.getState().status, 'error')
  stop2()
})

test('a successful draft Test remains visible while the saved profile still has a problem', async () => {
  const client = loadClient()
  client.setFetch(async (url) => {
    if (url.endsWith('/state')) {
      return response({ ...VIEW, bashPath: String.raw`C:\Missing\bash.exe`, effective: undefined, problem: 'saved path is invalid' })
    }
    return response({ ok: true, profile })
  })
  const controller = client.exports.createRowController(fakeScope())
  const stop = controller.start()
  await tick()
  await controller.validate(profile.path)
  const state = controller.store.getState()
  assert.equal(state.problem, 'saved path is invalid')
  assert.equal(state.notice, client.exports.NOTICE_VERSION_OK_UNSAVED)
  assert.equal(state.error, undefined)
  assert.equal(client.exports.shouldShowNotice(state), true)
  assert.equal(client.exports.shouldShowNotice({ notice: 'network error', problem: 'saved path is invalid' }), false)
  assert.equal(client.exports.shouldShowNotice({ notice: 'network error', problem: undefined }), true)
  stop()
})

test('malformed validate responses never claim success or overwrite the effective profile', async () => {
  for (const payload of [
    { ok: true },
    { ok: true, problem: 42 },
    { ok: true, profile: null },
    { ok: true, problem: 'bad', profile },
    { ok: true, profile: { ...profile, valid: false, problem: 'not a GNU bash build' } },
  ]) {
    const client = loadClient()
    client.setFetch(async (url) => url.endsWith('/state') ? response(VIEW) : response(payload))
    const controller = client.exports.createRowController(fakeScope())
    const stop = controller.start()
    await tick()
    const before = controller.store.getState().effective
    await controller.validate(profile.path)
    const state = controller.store.getState()
    assert.equal(state.status, 'ready')
    assert.match(state.error, /unexpected \/validate response/)
    assert.equal(state.notice, undefined)
    assert.equal(state.effective, before)
    stop()
  }
})

test('an older overlapping save failure cannot overwrite a newer successful save', async () => {
  const client = loadClient()
  const mutations = []
  const scope = fakeScope()
  scope.mutate = ops => new Promise(resolve => { mutations.push({ ops, resolve }) })
  client.setFetch(async (url) => url.endsWith('/state') ? response(VIEW) : response({ ok: true }))
  const controller = client.exports.createRowController(scope)
  const stop = controller.start()
  await tick()
  const first = controller.setConfig({ compat: 'strict' })
  await tick()
  const second = controller.setConfig({ compat: 'auto' })
  await tick()
  assert.equal(mutations.length, 2)
  mutations[1].resolve(true)
  await second
  mutations[0].resolve(false)
  await first
  const state = controller.store.getState()
  assert.equal(state.config.compat, 'auto')
  assert.equal(state.error, undefined)
  assert.equal(state.saving, false)
  stop()
})

test('required /state fields are rejected when their primitive shape is malformed', async () => {
  for (const malformed of [
    { ...VIEW, bashPath: {} },
    { ...VIEW, settingsAvailable: 'yes' },
    { ...VIEW, msystem: 7 },
    { ...VIEW, compat: [] },
    { ...VIEW, namespace: null },
    { ...VIEW, msystem: 'bogus' },
    { ...VIEW, compat: 'yolo' },
    { ...VIEW, candidates: [{ ...profile, flavor: 'bogus' }] },
    { ...VIEW, lastReplace: { applied: true, at: 'yesterday' } },
  ]) {
    const client = loadClient()
    client.setFetch(async () => response(malformed))
    const controller = client.exports.createRowController(fakeScope())
    const stop = controller.start()
    await tick()
    assert.match(controller.store.getState().error, /unexpected \/state response/)
    stop()
  }

  const client = loadClient()
  client.setFetch(async (url) => url.endsWith('/discover')
    ? response({ ok: true, candidates: [], notes: [7] })
    : response(VIEW))
  const controller = client.exports.createRowController(fakeScope())
  const stop = controller.start()
  await tick()
  await controller.discover()
  assert.match(controller.store.getState().error, /unexpected \/discover response/)
  stop()
})
