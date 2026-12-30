import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { composeEnv, composePath, posixToWindows, resolveWorkdir } from '../lib/index.js'

function profile(overrides) {
  return {
    id: 'test',
    flavor: 'git',
    path: 'C:\\Git\\bin\\bash.exe',
    root: 'C:\\Git',
    label: 'Git for Windows',
    valid: true,
    ...overrides,
  }
}

test('POSIX drive paths convert to Windows paths', () => {
  assert.equal(posixToWindows('/c/Users/River'), 'C:\\Users\\River')
  assert.equal(posixToWindows('/d/GitHub/dsh/gitbash'), 'D:\\GitHub\\dsh\\gitbash')
  assert.equal(posixToWindows('/cygdrive/e/ffmpeg/bin'), 'E:\\ffmpeg\\bin')
  assert.equal(posixToWindows('~'), process.env.USERPROFILE)
  assert.equal(posixToWindows('/tmp/x').toLowerCase().startsWith(tmpdir().toLowerCase()), true)
  assert.equal(posixToWindows('/home/river'), '/home/river')
})

test('resolveWorkdir accepts Windows, POSIX-drive, relative, and rejects unmapped POSIX', async t => {
  const root = mkdtempSync(join(tmpdir(), 'dsh-gitbash-workdir-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  mkdirSync(join(root, 'sub'))
  mkdirSync(join(root, 'A', 'sub'), { recursive: true })
  assert.equal(await resolveWorkdir(root, root), root)
  assert.equal(await resolveWorkdir('sub', root), join(root, 'sub'))
  assert.equal(await resolveWorkdir('A/sub', root), join(root, 'A', 'sub'))
  const drive = root.replace(/\\/g, '/').replace(/^([A-Za-z]):/, '/$1')
  assert.equal(await resolveWorkdir(drive, root), root)
  const slash = root.replace(/\\/g, '/')
  const noColon = slash.replace(/^([A-Za-z]):/, '$1')
  assert.equal(await resolveWorkdir(noColon, root), normalizeExpected(root))
  assert.equal(await resolveWorkdir(`<${slash}>`, root), normalizeExpected(root))
  assert.equal(await resolveWorkdir(undefined, slash.replace(/^([A-Za-z]):/, '/$1')), normalizeExpected(root))
  assert.equal(await resolveWorkdir('~', root), normalizeExpected(homedir()))
  assert.equal(await resolveWorkdir('/tmp', root), normalizeExpected(tmpdir()))
  assert.equal(await resolveWorkdir(`"${root}"`, undefined), root)
  assert.equal(await resolveWorkdir(`'${root}'`, undefined), root)
  await assert.rejects(resolveWorkdir('/home/river', root), /absolute POSIX path/)
  await assert.rejects(resolveWorkdir('C:foo', root), /drive-relative/)
  await assert.rejects(resolveWorkdir('C:', root), /drive-relative/)
  await assert.rejects(resolveWorkdir(join(root, 'missing'), root), /does not exist/)
})

function normalizeExpected(value) {
  return value.replace(/\//g, '\\')
}

test('resolveWorkdir rejects UNC/device paths before filesystem I/O', async () => {
  for (const value of [String.raw`\\server\share`, String.raw`\\?\C:\work`, '//server/share']) {
    await assert.rejects(resolveWorkdir(value, undefined), /UNC or device path/)
  }
})

test('resolveWorkdir honors an already-aborted signal before filesystem I/O', async () => {
  const controller = new AbortController()
  controller.abort(new Error('stop workdir lookup'))
  await assert.rejects(resolveWorkdir(process.cwd(), process.cwd(), controller.signal), /stop workdir lookup/)
})

test('resolveWorkdir rejects an in-flight directory stat when its signal aborts', async () => {
  const controller = new AbortController()
  const pending = resolveWorkdir(process.cwd(), process.cwd(), controller.signal)
  controller.abort(new Error('stop in-flight workdir lookup'))
  await assert.rejects(pending, /stop in-flight workdir lookup/)
})

test('Git profile composes MINGW64 and prefixes Git paths', () => {
  const env = composeEnv(profile(), { PATH: 'C:\\Windows\\System32;C:\\msys64\\usr\\bin' })
  assert.equal(env.MSYSTEM, 'MINGW64')
  assert.equal(env.NO_COLOR, '1')
  assert.equal(env.TERM, 'dumb')
  assert.equal(env.PATH.startsWith('C:\\Git\\bin;C:\\Git\\usr\\bin'), true)
  assert.equal(env.PATH.toLowerCase().includes('c:\\msys64\\usr\\bin'), false)
  assert.equal(env.PATH.includes('C:\\Windows\\System32'), true)
})

test('composeEnv drops inherited PWD/OLDPWD so bash derives POSIX paths', () => {
  const env = composeEnv(profile(), {
    PATH: 'C:\\Windows',
    PWD: 'C:\\work',
    OLDPWD: 'C:\\old',
  })
  // The tombstone must be present: the subprocess service filters undefined
  // entries, which removes the ambient value instead of re-exporting it.
  assert.equal(Object.hasOwn(env, 'PWD'), true)
  assert.equal(Object.hasOwn(env, 'OLDPWD'), true)
  assert.equal(env.PWD, undefined)
  assert.equal(env.OLDPWD, undefined)
})

test('MSYS2 profile composes its MSYSTEM and selected environment first', () => {
  const msys = profile({
    id: 'msys',
    flavor: 'msys2',
    root: 'C:\\msys64',
    path: 'C:\\msys64\\usr\\bin\\bash.exe',
    msystem: 'UCRT64',
    environmentRoot: 'C:\\msys64\\ucrt64',
    label: 'MSYS2 UCRT64',
  })
  const env = composeEnv(msys, {
    PATH: 'C:\\Program Files\\Git\\bin;C:\\msys64\\mingw64\\bin;C:\\Windows\\System32;C:\\msys64\\usr\\bin',
  })
  assert.equal(env.MSYSTEM, 'UCRT64')
  assert.equal(env.MSYS2_PATH_TYPE, 'inherit')
  const parts = env.PATH.split(';')
  assert.equal(parts[0], 'C:\\msys64\\ucrt64\\bin')
  assert.equal(parts[1], 'C:\\msys64\\usr\\bin')
  assert.equal(parts.includes('C:\\msys64\\mingw64\\bin'), false)
  assert.equal(parts.some(part => part.toLowerCase().includes('program files\\git')), false)
})

test('foreign roots are excluded from PATH', () => {
  const git = profile()
  const path = composePath(git, 'C:\\msys64\\ucrt64\\bin;C:\\Tools;C:\\Git\\bin', ['C:\\msys64'])
  assert.equal(path, 'C:\\Git\\bin;C:\\Git\\usr\\bin;C:\\Tools')
})

test('cross-drive static guards still exclude MSYS2/Git', () => {
  const git = profile()
  const gitPath = composePath(git, 'D:\\msys64\\usr\\bin;E:\\msys64\\usr\\bin;C:\\Tools')
  assert.equal(gitPath.includes('msys64'), false)
  const msys = profile({
    id: 'msys',
    flavor: 'msys2',
    root: 'C:\\msys64',
    path: 'C:\\msys64\\usr\\bin\\bash.exe',
    msystem: 'UCRT64',
    environmentRoot: 'C:\\msys64\\ucrt64',
    label: 'MSYS2 UCRT64',
  })
  const msysPath = composePath(msys, 'D:\\Program Files\\Git\\bin;C:\\Program Files (x86)\\Git\\usr\\bin;C:\\Tools')
  assert.equal(msysPath.toLowerCase().includes('git'), false)
})

test('composeEnv lets the managed DSH_* snapshot win', () => {
  const env = composeEnv(profile(), { PATH: 'C:\\Windows' }, { DSH_HOME: 'C:\\Users\\River\\.dsh' })
  assert.equal(env.DSH_HOME, 'C:\\Users\\River\\.dsh')
  assert.equal(env.MSYSTEM, 'MINGW64')
})

test('a Cygwin profile keeps its own bin and filters foreign roots', () => {
  const root = String.raw`C:\cygwin`
  const cygwin = profile({
    id: 'cyg',
    flavor: 'cygwin',
    root,
    path: `${root}\\bin\\bash.exe`,
    msystem: undefined,
    label: 'Cygwin',
  })
  const path = composePath(cygwin, `${root}\\bin;D:\\msys64\\usr\\bin;C:\\Windows`)
  const parts = path.split(';')
  assert.equal(parts.includes(`${root}\\bin`), true)
  assert.equal(parts.includes('C:\\Windows'), true)
  assert.equal(path.toLowerCase().includes('msys64'), false)
})

test('a Cygwin profile removes the inherited MSYS2/Git environment family', () => {
  const root = String.raw`C:\cygwin`
  const cygwin = profile({
    id: 'cyg',
    flavor: 'cygwin',
    root,
    path: `${root}\\bin\\bash.exe`,
    msystem: undefined,
    label: 'Cygwin',
  })
  const env = composeEnv(cygwin, {
    PATH: 'C:\\Windows',
    MSYSTEM: 'MINGW64',
    MSYS2_PATH_TYPE: 'inherit',
    MSYSTEM_PREFIX: '/mingw64',
    MSYSTEM_CARCH: 'x86_64',
    MSYSTEM_CHOST: 'x86_64-w64-mingw32',
    MSYSTEM_MINGW_TYPE: 'ucrt',
    MINGW_PREFIX: '/mingw64',
    MINGW_CHOST: 'x86_64-w64-mingw32',
    MINGW_PACKAGE_PREFIX: 'mingw-w64-x86_64',
  })
  // Tombstones, like PWD/OLDPWD: the subprocess service drops the ambient value.
  for (const key of [
    'MSYSTEM', 'MSYS2_PATH_TYPE', 'MSYSTEM_PREFIX', 'MSYSTEM_CARCH', 'MSYSTEM_CHOST',
    'MSYSTEM_MINGW_TYPE', 'MINGW_PREFIX', 'MINGW_CHOST', 'MINGW_PACKAGE_PREFIX',
  ]) {
    assert.equal(Object.hasOwn(env, key), true, key)
    assert.equal(env[key], undefined, key)
  }
})

test('an unmapped POSIX session cwd is rejected instead of falling onto the current drive', async () => {
  await assert.rejects(
    resolveWorkdir(undefined, '/home/river'),
    /session cwd .*absolute POSIX path without a drive mapping/,
  )
})

test('composeEnv clears inherited shell startup and option variables', () => {
  const env = composeEnv(profile({}), {
    PATH: String.raw`C:\Windows`,
    BASH_ENV: String.raw`C:\evil.sh`,
    ENV: String.raw`C:\evil.sh`,
    CDPATH: String.raw`C:\somewhere`,
    GLOBIGNORE: '*',
    POSIXLY_CORRECT: '1',
    SHELLOPTS: 'xtrace',
    BASHOPTS: 'globstar',
    BASH_COMPAT: '4.2',
    BASH_XTRACEFD: '9',
    PS4: '$(evil)',
    PROMPT_COMMAND: 'evil',
    IFS: ':',
    'BASH_FUNC_evil%%': '() { :; }',
  })
  for (const key of ['BASH_ENV', 'ENV', 'CDPATH', 'GLOBIGNORE', 'POSIXLY_CORRECT', 'SHELLOPTS', 'BASHOPTS', 'BASH_COMPAT', 'BASH_XTRACEFD', 'PS4', 'PROMPT_COMMAND', 'IFS', 'BASH_FUNC_evil%%']) {
    assert.equal(Object.hasOwn(env, key), true, key)
    assert.equal(env[key], undefined, key)
  }
})

test('composeEnv carries only explicit overrides, never ambient credentials or DSH variables', () => {
  const env = composeEnv(profile(), {
    PATH: String.raw`C:\Windows`,
    DEEPSEEK_API_KEY: 'canary-api-key',
    MY_SECRET_TOKEN: 'canary-secret',
    DSH_SHELL: 'instrumented',
  }, { DSH_HOME: String.raw`C:\Users\River\.dsh` })
  for (const key of ['DEEPSEEK_API_KEY', 'MY_SECRET_TOKEN', 'DSH_SHELL']) {
    assert.equal(Object.hasOwn(env, key), false, key)
    assert.equal(JSON.stringify(env).includes('canary'), false)
  }
  assert.equal(env.DSH_HOME, String.raw`C:\Users\River\.dsh`)
})
