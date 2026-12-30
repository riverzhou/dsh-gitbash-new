import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const client = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')
const rowSource = readFileSync(new URL('../src/client/row.tsx', import.meta.url), 'utf8')

test('settings controls keep the DSH theme-token contract', () => {
  // Native <select> popups on Windows do not inherit a transparent surface;
  // both the control and its options must carry the theme tokens. A fallback
  // keeps old hosts readable when the tokens are absent.
  assert.equal(client.includes('--dsw-alias-bg-layer-2'), true)
  assert.equal(client.includes('--dsw-alias-bg-layer-1'), true)
  assert.equal(client.includes('--dsw-alias-label-primary'), true)
  assert.equal(client.includes('--dsw-alias-brand-text'), false)
  assert.equal(client.includes('--dsw-alias-border-l2'), true)
  assert.equal(client.includes('--dsw-alias-state-error-primary'), true)
  assert.equal(client.includes('CanvasText'), true)

  // Both the control and the option style blocks must carry the pair; a bundle
  // containing the token somewhere else would not keep native popups readable.
  const selectStyle = rowSource.slice(rowSource.indexOf('  select: {'), rowSource.indexOf('  option: {'))
  const optionStyle = rowSource.slice(rowSource.indexOf('  option: {'), rowSource.indexOf('  input: {'))
  for (const style of [selectStyle, optionStyle]) {
    assert.equal(style.includes('--dsw-alias-bg-layer-2'), true)
    assert.equal(style.includes('--dsw-alias-label-primary'), true)
  }
})
