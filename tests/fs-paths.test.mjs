import test from 'node:test'
import assert from 'node:assert/strict'
import { homedir, tmpdir } from 'node:os'
import { win32 } from 'node:path'
import { Context, Service } from '@deepseek-ai/cordis'
import {
  installFsPathCompat, normalizeFsPath, workspaceAliasCandidates,
} from '../lib/index.js'

const CWD = String.raw`D:\GitHub\GT7PS5UE5`
const CANONICAL = 'D:/GitHub/GT7PS5UE5/refs/a b.png'
const DOUBLE_ROOT = String.raw`D:\GitHub\GT7PS5UE5\D/GitHub/GT7PS5UE5/refs/a b.png`

function key(path) {
  return path.replaceAll('\\', '/').toLowerCase()
}

function fromCwd(path, opts) {
  return win32.isAbsolute(path) ? path : win32.resolve(opts?.cwd ?? CWD, path)
}

function makeFakeFileSystem(files) {
  const existing = new Set()
  for (const file of files) {
    let path = key(file)
    while (path.length > 0) {
      existing.add(path)
      const separator = path.lastIndexOf('/')
      if (separator <= 2) break
      path = path.slice(0, separator)
    }
  }
  const originals = {}
  const fs = {
    originals,
    resolve(path, opts) {
      path = fromCwd(path, opts)
      return Promise.resolve({ displayPath: path, targetKey: path })
    },
    lstat(path, opts) {
      path = fromCwd(path, opts)
      return Promise.resolve(existing.has(key(path)) ? { path } : undefined)
    },
    stat(target) {
      return Promise.resolve(existing.has(key(target.displayPath)) ? { type: 'file' } : undefined)
    },
  }
  originals.resolve = fs.resolve
  originals.lstat = fs.lstat
  originals.stat = fs.stat
  return fs
}

function makeContext(fs) {
  const listeners = []
  const agent = { session: { header: { cwd: CWD } } }
  return {
    get(name) {
      if (name === 'fs') return fs
      if (name === 'agents') return { list: () => [agent] }
      if (name === 'workingDirectory') return { get: () => CWD }
      return undefined
    },
    on(event, listener) {
      const entry = { event, listener, active: true }
      listeners.push(entry)
      return () => { entry.active = false }
    },
    listeners,
  }
}

test('normalizeFsPath reuses the single link-path rules and maps Git Bash home/tmp', () => {
  assert.equal(normalizeFsPath('/D/GitHub/GT7PS5UE5/refs/a b.png', CWD), CANONICAL)
  assert.equal(normalizeFsPath('D/GitHub/GT7PS5UE5/refs/a b.png', CWD), CANONICAL)
  assert.equal(normalizeFsPath('<D:/GitHub/GT7PS5UE5/refs/a b.png>', CWD), CANONICAL)
  assert.equal(normalizeFsPath(String.raw`\\?\C:\work\a.txt`, CWD), String.raw`\\?\C:\work\a.txt`)
  assert.equal(normalizeFsPath('a/b.txt'), 'a/b.txt')
  assert.equal(normalizeFsPath('/tmp/x').toLowerCase().startsWith(tmpdir().toLowerCase()), true)
  assert.equal(normalizeFsPath('~/x').toLowerCase().startsWith(homedir().toLowerCase()), true)
})

test('workspaceAliasCandidates only repairs a known workspace prefix', () => {
  assert.deepEqual(workspaceAliasCandidates(String.raw`D:\GitHub\GT7PS5UE5\D/GitHub/GT7PS5UE5/refs/a b.png`, [CWD]),
    [CANONICAL])
  assert.deepEqual(workspaceAliasCandidates('D:/GitHub/GT7PS5UE5/docs/D/GitHub/GT7PS5UE5/refs/a b.png', [CWD]),
    [CANONICAL])
  assert.deepEqual(workspaceAliasCandidates(CANONICAL, [CWD]), [])
  assert.deepEqual(workspaceAliasCandidates(String.raw`C:\other\D/GitHub/a.png`, [CWD]), [])
  assert.deepEqual(workspaceAliasCandidates('D:/D/GitHub/GT7PS5UE5/refs/a b.png', ['D:\\']), [CANONICAL])
})

test('the host filesystem adapter normalizes /D aliases and repairs old-client double roots', async () => {
  const fs = makeFakeFileSystem([CANONICAL])
  const ctx = makeContext(fs)
  const dispose = installFsPathCompat(ctx)
  try {
    const fromAlias = await fs.resolve('/D/GitHub/GT7PS5UE5/refs/a b.png', { signal: new AbortController().signal })
    assert.equal(fromAlias.displayPath, CANONICAL)
    assert.equal((await fs.lstat('/D/GitHub/GT7PS5UE5/refs/a b.png'))?.path, CANONICAL)
    assert.equal((await fs.resolve('D/GitHub/GT7PS5UE5/refs/a b.png', { cwd: CWD })).displayPath, CANONICAL)
    assert.equal((await fs.lstat('<D:/GitHub/GT7PS5UE5/refs/a b.png>', { cwd: CWD }))?.path, CANONICAL)

    const fromDoubleRoot = await fs.resolve(DOUBLE_ROOT)
    assert.equal(fromDoubleRoot.displayPath, CANONICAL)
    assert.equal((await fs.lstat(DOUBLE_ROOT))?.path, CANONICAL)

    const missing = await fs.resolve('D:/GitHub/GT7PS5UE5/refs/missing.png')
    assert.equal(missing.displayPath, 'D:/GitHub/GT7PS5UE5/refs/missing.png')
    assert.equal(await fs.lstat('D:/GitHub/GT7PS5UE5/refs/missing.png'), undefined)
  } finally {
    dispose()
  }
  assert.equal(fs.resolve, fs.originals.resolve)
  assert.equal(fs.lstat, fs.originals.lstat)
  assert.equal(ctx.listeners.every(entry => !entry.active), true)
})

test('an existing literal path wins over an ambiguous alias repair for writes and reads', async () => {
  const literal = 'D:/GitHub/GT7PS5UE5/A/file.txt'
  const lookalikeDrive = 'A:/file.txt'
  const fs = makeFakeFileSystem([literal, lookalikeDrive])
  const ctx = makeContext(fs)
  const dispose = installFsPathCompat(ctx)
  try {
    const target = await fs.resolve(literal)
    assert.equal(target.displayPath, literal)
    assert.equal((await fs.lstat(literal))?.path, literal)
  } finally {
    dispose()
  }
})

test('a relative single-letter directory wins over a bare-drive alias', async () => {
  const literal = 'D:/GitHub/GT7PS5UE5/A/file.txt'
  const lookalikeDrive = 'A:/file.txt'
  const fs = makeFakeFileSystem([literal, lookalikeDrive])
  const ctx = makeContext(fs)
  const dispose = installFsPathCompat(ctx)
  try {
    const target = await fs.resolve('A/file.txt', { cwd: CWD })
    assert.equal(key(target.displayPath), key(literal))
    assert.equal(key((await fs.lstat('A/file.txt', { cwd: CWD }))?.path), key(literal))
    // With no literal path, the same spelling still resolves to the drive alias.
    const alias = await fs.resolve('D/GitHub/GT7PS5UE5/refs/a b.png', { cwd: CWD })
    assert.equal(alias.displayPath, CANONICAL)
  } finally {
    dispose()
  }
})

test('creating a new file inside an existing relative single-letter directory stays literal', async () => {
  const literalDir = 'D:/GitHub/GT7PS5UE5/A'
  const lookalikeDriveFile = 'A:/new.txt'
  const fs = makeFakeFileSystem([literalDir, lookalikeDriveFile])
  const ctx = makeContext(fs)
  const dispose = installFsPathCompat(ctx)
  try {
    const target = await fs.resolve('A/new.txt', { cwd: CWD })
    assert.equal(key(target.displayPath), key(`${literalDir}/new.txt`))
    assert.equal(await fs.lstat('A/new.txt', { cwd: CWD }), undefined)
  } finally {
    dispose()
  }
})

test('creating a new file under an absolute single-letter workspace directory stays literal', async () => {
  const literalDir = 'D:/GitHub/GT7PS5UE5/A'
  const literal = `${literalDir}/new.txt`
  const lookalikeDriveFile = 'A:/new.txt'
  // A: also contains nested paths so nested alias candidates are exercised.
  const nested = 'A:/nested/new.txt'
  const literalNestedDir = `${literalDir}/nested`
  const fs = makeFakeFileSystem([literalDir, literalNestedDir, lookalikeDriveFile, nested])
  const ctx = makeContext(fs)
  const dispose = installFsPathCompat(ctx)
  try {
    const target = await fs.resolve(literal)
    assert.equal(key(target.displayPath), key(literal))
    assert.equal(await fs.lstat(literal), undefined)
    const nestedLiteral = `${literalDir}/nested/new.txt`
    const nestedTarget = await fs.resolve(nestedLiteral)
    assert.equal(key(nestedTarget.displayPath), key(nestedLiteral))
    assert.equal(await fs.lstat(nestedLiteral), undefined)
  } finally {
    dispose()
  }
})

test('a filesystem service provided after the plugin is patched through internal/service', async () => {
  const fs = makeFakeFileSystem([CANONICAL])
  const listeners = []
  const ctx = {
    get(name) { return name === 'fs' ? undefined : undefined },
    on(event, listener) {
      const entry = { event, listener, active: true }
      listeners.push(entry)
      return () => { entry.active = false }
    },
  }
  const dispose = installFsPathCompat(ctx)
  try {
    const entry = listeners.find(item => item.event === 'internal/service')
    assert.ok(entry)
    entry.listener('fs', fs)
    const target = await fs.resolve('/D/GitHub/GT7PS5UE5/refs/a b.png')
    assert.equal(target.displayPath, CANONICAL)
  } finally {
    dispose()
  }
})

test('the adapter patches the raw Cordis service behind a traceable proxy', async () => {
  class FakeServiceFs extends Service {
    constructor(ctx) {
      super(ctx, 'fs')
      this.existing = new Set([CANONICAL.toLowerCase()])
    }
    async resolve(path) { return { displayPath: path, targetKey: path } }
    async lstat(path) { return this.existing.has(key(path)) ? { path } : undefined }
    async stat(target) { return this.existing.has(key(target.displayPath)) ? { type: 'file' } : undefined }
  }
  const ctx = new Context()
  const raw = new FakeServiceFs(ctx)
  assert.notEqual(ctx.get('fs'), raw)
  const dispose = installFsPathCompat(ctx)
  try {
    assert.equal((await ctx.get('fs').resolve('/D/GitHub/GT7PS5UE5/refs/a b.png')).displayPath, CANONICAL)
  } finally {
    dispose()
  }
})
