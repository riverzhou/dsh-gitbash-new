import test from 'node:test'
import assert from 'node:assert/strict'
import { normalizeLinkPath } from '../lib/index.js'

const CWD = String.raw`D:\GitHub\GT7PS5UE5`
const ROOT = 'D:/GitHub/GT7PS5UE5'
const OUTSIDE = 'D:/GitHub/other'

function variants(root, tail, winTail) {
  return [
    [`${root}/${tail}`, `${root}/${tail}`],
    [`D:\\GitHub\\${root.endsWith('GT7PS5UE5') ? 'GT7PS5UE5' : 'other'}\\${winTail}`,
      `D:\\GitHub\\${root.endsWith('GT7PS5UE5') ? 'GT7PS5UE5' : 'other'}\\${winTail}`],
    [`${root.slice(0, 1)}/${root.slice(3)}/${tail}`, `${root}/${tail}`],
    [`/${root.slice(0, 1)}/${root.slice(3)}/${tail}`, `${root}/${tail}`],
    [`/${root.slice(0, 1).toLowerCase()}/${root.slice(3)}/${tail}`, `${root}/${tail}`],
    [`/cygdrive/${root.slice(0, 1).toLowerCase()}/${root.slice(3)}/${tail}`, `${root}/${tail}`],
    [`<${root}/${tail}>`, `${root}/${tail}`],
    [`< /D/${root.slice(3)}/${tail} >`, `${root}/${tail}`],
  ]
}

test('normalizeLinkPath handles every Windows shell spelling with and without spaces', () => {
  for (const [tail, winTail] of [
    ['refs/faultmap_r234.png', String.raw`refs\faultmap_r234.png`],
    ['refs/fault map r234.png', String.raw`refs\fault map r234.png`],
  ]) {
    for (const [input, expected] of [
      ...variants(ROOT, tail, winTail),
      ...variants(OUTSIDE, tail, winTail),
    ]) {
      assert.equal(normalizeLinkPath(input, { cwd: CWD }), expected, input)
    }
  }
})

test('normalizeLinkPath accepts another drive only when its colon-less letter is upper case', () => {
  assert.equal(normalizeLinkPath('E/work/a b.png', { cwd: CWD }), 'E:/work/a b.png')
  assert.equal(normalizeLinkPath('/E/work/a b.png', { cwd: CWD }), 'E:/work/a b.png')
  assert.equal(normalizeLinkPath('/e/work/a b.png', { cwd: CWD }), 'E:/work/a b.png')
  assert.equal(normalizeLinkPath('/cygdrive/e/work/a b.png', { cwd: CWD }), 'E:/work/a b.png')
})

test('normalizeLinkPath leaves ordinary relative paths and POSIX spellings alone', () => {
  assert.equal(normalizeLinkPath('refs/a b.png', { cwd: CWD }), 'refs/a b.png')
  assert.equal(normalizeLinkPath('a/b.txt', { cwd: CWD }), 'a/b.txt')
  assert.equal(normalizeLinkPath('src/a.ts', { cwd: CWD }), 'src/a.ts')
  assert.equal(normalizeLinkPath('/D/GitHub/a b.png', { cwd: '/work' }), '/D/GitHub/a b.png')
  assert.equal(normalizeLinkPath('D/GitHub/a.png', { cwd: '/work' }), 'D/GitHub/a.png')
  assert.equal(normalizeLinkPath('<D:/GitHub/a b.png>', { cwd: '/work' }), '<D:/GitHub/a b.png>')
  assert.equal(normalizeLinkPath('relative.png'), 'relative.png')
  assert.equal(normalizeLinkPath('D:/GitHub/a.png'), 'D:/GitHub/a.png')
})
