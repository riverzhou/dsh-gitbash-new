/**
 * A minimal real `ctx.subprocess` adapter for integration tests: spawn with
 * Node's child_process, collect stdout/stderr, support terminate + abort.
 * Offsets are string indices (ASCII test payloads only).
 */
import { spawn, spawnSync } from 'node:child_process'
import { win32 } from 'node:path'

/** Mirrors DSH's SENSITIVE_ENV_PATTERN and DSH_* scrub for the test provider. */
const SENSITIVE_ENV_PATTERN = /KEY|PASSWORD|SECRET|TOKEN/i

function scrubbedParentEnv() {
  const env = {}
  for (const [key, value] of Object.entries(process.env)) {
    if (value === undefined) continue
    if (SENSITIVE_ENV_PATTERN.test(key) || key.toUpperCase().startsWith('DSH_')) continue
    env[key] = value
  }
  return env
}

function reader(state) {
  return {
    readFrom(from) {
      const text = state.text.slice(from)
      return {
        text,
        nextOffset: state.text.length,
        lossy: false,
      }
    },
  }
}

export function createRealSubprocess() {
  return {
    spawn(spec) {
      // Model the DSH provider: start from the scrubbed parent environment,
      // overlay the caller map, and delete entries whose value is undefined
      // (the tombstone contract composeEnv relies on).
      const env = { ...scrubbedParentEnv(), ...(spec.env ?? {}) }
      for (const [key, value] of Object.entries(env)) {
        if (value === undefined) delete env[key]
      }
      const child = spawn(spec.argv[0], spec.argv.slice(1), {
        cwd: spec.cwd,
        env,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      })
      const stdout = { text: '' }
      const stderr = { text: '' }
      child.stdout.setEncoding('utf8')
      child.stderr.setEncoding('utf8')
      child.stdout.on('data', chunk => { stdout.text += chunk })
      child.stderr.on('data', chunk => { stderr.text += chunk })
      const done = new Promise((resolve, reject) => {
        child.on('error', reject)
        child.on('close', (exitCode, signal) => resolve({ exitCode, signal }))
      })
      const terminate = () => {
        // The real provider owns the process tree. Node's child.kill() only
        // signals bash on Windows, so a foreground `bash -c 'sleep 5'` would
        // keep the pipes open until the child exits; taskkill /T models the
        // provider's job-object termination and keeps timeout tests honest.
        if (process.platform === 'win32' && child.pid !== undefined) {
          try {
            const systemRoot = process.env.SystemRoot ?? process.env.windir ?? 'C:\\Windows'
            const taskkill = win32.join(systemRoot, 'System32', 'taskkill.exe')
            const env = {
              SystemRoot: systemRoot,
              SystemDrive: process.env.SystemDrive ?? systemRoot.slice(0, 2),
              WINDIR: systemRoot,
              PATH: process.env.PATH ?? process.env.Path ?? win32.join(systemRoot, 'System32'),
              PATHEXT: process.env.PATHEXT ?? '.COM;.EXE;.BAT;.CMD',
              ...process.env.TEMP !== undefined ? { TEMP: process.env.TEMP } : {},
              ...process.env.TMP !== undefined ? { TMP: process.env.TMP } : {},
            }
            spawnSync(taskkill, ['/pid', String(child.pid), '/T', '/F'], {
              windowsHide: true,
              stdio: 'ignore',
              timeout: 2000,
              env,
            })
          } catch { /* fall through to kill */ }
        }
        try { child.kill() } catch { /* already gone */ }
      }
      if (spec.signal !== undefined) {
        if (spec.signal.aborted) terminate()
        else spec.signal.addEventListener('abort', terminate, { once: true })
      }
      return {
        collected: { stdout: reader(stdout), stderr: reader(stderr) },
        observed: { stdout: reader(stdout), stderr: reader(stderr) },
        done,
        terminate,
      }
    },
  }
}
