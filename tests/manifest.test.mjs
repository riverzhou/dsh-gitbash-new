/**
 * Packaging contract for DSH 0.4.0.
 *
 * 0.3.0 keeps the `dsh.bundle.platforms` admission gate, requires Node
 * 24.22.3+ (or 26.13.1+) and ships React 19 in the Web module table. These
 * tests pin the fields a DSH upgrade can invalidate silently: a wrong or absent
 * platform list publishes a bundle DSH will refuse to load on Windows, and a
 * floor below the installed runtime hides an incompatibility until boot.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { satisfies } from 'semver'

const root = fileURLToPath(new URL('../', import.meta.url))
const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))

test('bundle declares the win32 Host platform', () => {
  assert.deepEqual(manifest.dsh.bundle.platforms, ['win32'])
  assert.equal(typeof manifest.dsh.bundle.patch, 'string')
  assert.equal(existsSync(join(root, manifest.dsh.bundle.patch)), true)
})

test('bundle patch keeps the second platform gate', () => {
  const patch = readFileSync(join(root, 'cordis.patch.yml'), 'utf8')
  assert.equal(patch.includes("process.platform !== 'win32'"), true)
})

test('web client half and npm entry points are declared', () => {
  assert.equal(manifest.dsh.client.platform, 'web')
  assert.equal(manifest.main, 'lib/index.js')
  assert.equal(manifest.exports['.'], './lib/index.js')
  assert.equal(manifest.exports['./client'], './lib/client.js')
  // No hand-written .d.ts is shipped; the previous src/*.ts type entries were
  // not consumable (they import .ts paths and client-only react).
  assert.equal(manifest.types, undefined)
  assert.equal(manifest.exports['.'].types, undefined)
})

test('release identity and shipped files are pinned', () => {
  assert.equal(manifest.name, '@riverzh/dsh-gitbash')
  assert.equal(manifest.version, '0.5.0')
  assert.equal(manifest.license, 'GPL-3.0-only')
  assert.equal(manifest.publishConfig?.access, 'public')
  for (const required of [
    'lib', 'src', 'cordis.patch.yml', 'README.md', 'README.zh.md',
    'CHANGELOG.md', 'LICENSE', 'docs',
  ]) {
    assert.equal(manifest.files.includes(required), true, required)
  }
})

test('dsh range targets the 0.4.0-rc.2 baseline and is parseable by compatcheck', () => {
  assert.equal(manifest.engines.dsh, '^0.4.0-rc.2')
  // compatcheck derives its tested lower bound from this same field.
  const script = readFileSync(join(root, 'scripts/compatcheck.mjs'), 'utf8')
  assert.equal(script.includes("pluginManifest.engines?.dsh"), true)
})

test('node range follows the DSH 0.3.0 workspace requirement', () => {
  assert.equal(manifest.engines.node, '^24.22.3 || >=26.13.1')
})

test('runtime ranges follow DSH loader semver semantics (prereleases participate)', () => {
  const dsh = { includePrerelease: true }
  assert.equal(satisfies('0.4.0-rc.2', manifest.engines.dsh, dsh), true)
  assert.equal(satisfies('0.4.0-rc.3', manifest.engines.dsh, dsh), true)
  assert.equal(satisfies('0.4.0', manifest.engines.dsh, dsh), true)
  assert.equal(satisfies('0.4.9', manifest.engines.dsh, dsh), true)
  assert.equal(satisfies('0.4.1-rc.1', manifest.engines.dsh, dsh), true)
  assert.equal(satisfies('0.5.0-rc.1', manifest.engines.dsh, dsh), false)
  assert.equal(satisfies('0.5.0', manifest.engines.dsh, dsh), false)
  assert.equal(satisfies('0.3.0-rc.5', manifest.engines.dsh, dsh), false)
  assert.equal(satisfies('24.22.3', manifest.engines.node), true)
  assert.equal(satisfies('26.13.1', manifest.engines.node), true)
  assert.equal(satisfies('24.21.0', manifest.engines.node), false)
  assert.equal(satisfies('25.0.0', manifest.engines.node), false)
})

test('client toolchain and shared schemastery track the running DSH', () => {
  assert.equal(manifest.dependencies['@deepseek-ai/schemastery'], '~3.21.0')
  assert.equal(manifest.devDependencies['@deepseek-ai/cordis'], '~4.3.0')
  for (const pkg of ['dsh-scope', 'dsh-system-prompt', 'dsh-tool-registry-native', 'dsh-tools']) {
    assert.equal(manifest.devDependencies[`@deepseek-ai/${pkg}`], '0.4.0-rc.2')
  }
  assert.equal(manifest.devDependencies.react, '^19.3.1')
  assert.equal(manifest.devDependencies['react-dom'], '^19.3.1')
  assert.equal(manifest.devDependencies['@types/react'], '~19.3.2')
  assert.equal(manifest.devDependencies['@types/react-dom'], '~19.3.0')
})
