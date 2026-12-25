/**
 * Render the registered settings component with the real React 19 / JSX runtime
 * from the page seed table. The older lifecycle tests use a minimal React stub,
 * which cannot catch a React 18/19 module or JSX-runtime mismatch.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import vm from 'node:vm'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

const source = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')
const require = createRequire(import.meta.url)
const { createContext, createElement, useContext } = React
const MarkdownDelegateContext = createContext({})
const primitives = {
  MarkdownDelegateProvider: ({ children, ...delegate }) =>
    createElement(MarkdownDelegateContext.Provider, { value: delegate }, children),
  useMarkdownDelegate: () => useContext(MarkdownDelegateContext),
}

test('the settings row renders through the real React 19 page-seed modules', () => {
  assert.equal(React.version.split('.')[0], '19')
  let registration
  const sandbox = {
    window: { __ModuleLoader__: { load: value => { registration = value } } },
    console,
    fetch: async () => { throw new Error('SSR must not fetch') },
    setTimeout,
    clearTimeout,
  }
  vm.runInNewContext(source, sandbox, { filename: 'lib/client.js' })
  assert.ok(registration)
  const exports = registration.factory(id => (
    id === '@deepseek-ai/dsh-client-ui-primitives/client' ? primitives : require(id)
  ))
  let component
  const scope = {
    getSnapshot: () => ({
      status: 'ready',
      value: { bashPath: '', msystem: 'auto', compat: 'auto' },
      writable: true,
      revision: 1,
      base: {},
      user: {},
    }),
    subscribe: () => () => {},
  }
  const slots = {
    inject(_key, callback) { return callback() },
    register(_options, next) {
      component = next
      return () => {}
    },
  }
  const forms = {
    get: () => scope,
    whileServed(_namespaces, callback) { return callback(new Set(['dsh-gitbash'])) },
  }
  const locale = {
    register: () => () => {},
    bind: () => key => key,
  }
  exports.apply({
    get(name) {
      if (name === 'slots') return slots
      if (name === 'locale') return locale
      if (name === 'configForms') return forms
      return undefined
    },
    effect(callback) { return callback() },
  })
  assert.equal(typeof component, 'function')
  const markup = renderToStaticMarkup(React.createElement(component, {}))
  assert.match(markup, /title/)
  assert.match(markup, /shell/)
  assert.match(markup, /compat/)
  assert.match(markup, /<select/)
})
