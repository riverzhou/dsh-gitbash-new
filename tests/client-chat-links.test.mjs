import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import vm from 'node:vm'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

const require = createRequire(import.meta.url)
const source = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')
const CWD = String.raw`D:\GitHub\GT7PS5UE5`
const PATH = 'D/GitHub/GT7PS5UE5/refs/a b.png'
const EXPECTED = 'D:/GitHub/GT7PS5UE5/refs/a b.png'

function loadClient() {
  let registration
  const sandbox = {
    window: { __ModuleLoader__: { load: value => { registration = value } } },
    console,
    setTimeout,
    clearTimeout,
    queueMicrotask,
  }
  vm.runInNewContext(source, sandbox, { filename: 'lib/client.js' })
  assert.ok(registration)
  const context = React.createContext({})
  const primitives = {
    MarkdownDelegateProvider: ({ children, ...delegate }) =>
      React.createElement(context.Provider, { value: delegate }, children),
    useMarkdownDelegate: () => React.useContext(context),
  }
  const exports = registration.factory(id => {
    if (id === 'react') return React
    if (id === 'react/jsx-runtime') return require('react/jsx-runtime')
    if (id === '@deepseek-ai/dsh-client-ui-primitives/client') return primitives
    throw new Error(`unexpected client require: ${id}`)
  })
  return { exports, primitives }
}

test('the assistant-step wrapper normalizes every Markdown delegate path operation', () => {
  const { exports, primitives } = loadClient()
  const calls = { resolve: [], address: [], open: [], trigger: [], propOpen: [], propResolve: [] }

  function Original(props) {
    const delegate = primitives.useMarkdownDelegate()
    const resolved = delegate.fileImages.resolve(PATH)
    const address = delegate.fileImages.resourceAddress(PATH)
    delegate.openFile(PATH, { line: 7 })
    delegate.getTriggerProps({ kind: 'file', path: PATH, line: 4 })
    props.openFile(PATH)
    props.resolveFilePath(PATH)
    return React.createElement('span', null, `${resolved}|${address}`)
  }

  const originalEntry = {
    component: Original,
    options: { key: 'assistant-step' },
    locale: 'chat',
    inject: () => ({}),
  }
  const slots = {
    entries: key => key === 'conversation.chat.node' ? [originalEntry] : [],
    inject() {},
    register() {},
  }
  const Component = exports.createAssistantNodeLinkComponent(slots)
  const outerDelegate = {
    fileImages: {
      fileDrag: null,
      labels: {},
      resolve: path => { calls.resolve.push(path); return `image:${path}` },
      resourceAddress: path => { calls.address.push(path); return `resource:${path}` },
    },
    openFile: path => { calls.open.push(path) },
    getTriggerProps: target => { calls.trigger.push(target); return {} },
  }
  const html = renderToStaticMarkup(
    React.createElement(
      primitives.MarkdownDelegateProvider,
      outerDelegate,
      React.createElement(Component, {
        cwd: CWD,
        resolveFilePath: path => { calls.propResolve.push(path); return path },
        openFile: path => { calls.propOpen.push(path) },
      }),
    ),
  )

  assert.match(html, /image:D:\/GitHub\/GT7PS5UE5\/refs\/a b\.png\|resource:D:\/GitHub\/GT7PS5UE5\/refs\/a b\.png/)
  assert.deepEqual(calls.resolve, [EXPECTED])
  assert.deepEqual(calls.address, [EXPECTED])
  assert.deepEqual(calls.open, [EXPECTED])
  assert.equal(calls.trigger.length, 1)
  assert.equal(calls.trigger[0].kind, 'file')
  assert.equal(calls.trigger[0].path, EXPECTED)
  assert.equal(calls.trigger[0].line, 4)
  assert.deepEqual(calls.propOpen, [EXPECTED])
  assert.deepEqual(calls.propResolve, [EXPECTED])
})

test('the slot wrapper shadows assistant-step at lower priority and copies its inject and locale', () => {
  const { exports } = loadClient()
  const originalInject = () => ({})
  const originalEntry = {
    component: () => null,
    options: { key: 'assistant-step', priority: 0 },
    locale: 'chat',
    inject: originalInject,
    children: { 'conversation.chat.reasoning.body': { kind: 'single', scope: 'session' } },
  }
  const entries = [originalEntry]
  const registered = []
  let disposedRegistrations = 0
  const slots = {
    entries: key => key === 'conversation.chat.node' ? entries : [],
    inject(key, callback) {
      assert.equal(key, 'conversation.chat.node')
      const inner = callback()
      return () => { inner?.() }
    },
    register(options, component) {
      registered.push({ options, component })
      entries.push({ component, options: { key: options.key, priority: options.priority } })
      return () => { disposedRegistrations += 1 }
    },
  }
  const dispose = exports.installAssistantLinkCompat(slots)
  assert.equal(registered.length, 1)
  assert.equal(registered[0].options.name, 'conversation.chat.node')
  assert.equal(registered[0].options.key, 'assistant-step')
  assert.equal(registered[0].options.priority, -1)
  assert.equal(registered[0].options.locale, 'chat')
  assert.equal(registered[0].options.inject, originalInject)
  assert.notEqual(registered[0].component, originalEntry.component)
  assert.equal(entries.find(entry => entry.component === registered[0].component).children, originalEntry.children)
  dispose()
  assert.equal(disposedRegistrations, 1)
})

test('the wrapper waits a microtask for the original entry when the slot is declared first', async () => {
  const { exports } = loadClient()
  const originalEntry = {
    component: () => null,
    options: { key: 'assistant-step' },
    locale: 'chat',
    inject: () => ({}),
  }
  const entries = []
  const registered = []
  const slots = {
    entries: key => key === 'conversation.chat.node' ? entries : [],
    inject(_key, callback) { callback(); return () => {} },
    register(options, component) { registered.push({ options, component }); return () => {} },
  }
  const dispose = exports.installAssistantLinkCompat(slots)
  assert.equal(registered.length, 0)
  entries.push(originalEntry)
  await new Promise(resolve => setTimeout(resolve, 0))
  assert.equal(registered.length, 1)
  assert.equal(registered[0].options.locale, 'chat')
  dispose()
})
