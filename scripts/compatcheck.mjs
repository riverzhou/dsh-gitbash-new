/**
 * Contract drift check against the installed DSH desktop runtime.
 *
 * Third-party plugins cannot import DSH packages, so the guard is string-level:
 * read the deployed Host and Client bundles out of app.asar and assert the
 * contract tokens this plugin mirrors are still present. Run after a DSH
 * upgrade; a missing token means the plugin needs a compatibility update.
 *
 * The check also reads the running DSH version and verifies it satisfies the
 * plugin's `engines.dsh` range (the lower bound is also the current tested
 * baseline), so an old or out-of-range desktop cannot silently pass a contract
 * set it does not ship.
 *
 * Usage: `pnpm compatcheck` (or `node scripts/compatcheck.mjs <app.asar>`).
 */
import { existsSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'

/** Runtime range derived from this package's own `engines.dsh` (single source). */
const pluginManifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
const dshRange = pluginManifest.engines?.dsh
const rangeMatch = typeof dshRange === 'string' ? /^(\^|>=)\s*(\S+)$/.exec(dshRange.trim()) : null
if (rangeMatch === null) {
  console.error(`compatcheck: package.json engines.dsh must be a "^x.y.z" or ">=x.y.z" range; got ${JSON.stringify(dshRange)}`)
  process.exit(1)
}
const MINIMUM_DSH = rangeMatch[2]
const RANGE_OPERATOR = rangeMatch[1]

const argv = process.argv.slice(2)
const requireApp = argv.includes('--require')
const explicitPath = argv.find(value => !value.startsWith('--'))
const candidates = [
  explicitPath,
  process.env.DSH_APP_ASAR,
  process.env.LOCALAPPDATA === undefined
    ? undefined
    : join(process.env.LOCALAPPDATA, 'Programs', 'DeepSeek Harness', 'resources', 'app.asar'),
].filter(value => typeof value === 'string')

const asar = candidates.find(value => existsSync(value) && statSync(value).isFile())
if (asar === undefined) {
  const message = 'compatcheck: app.asar not found (set DSH_APP_ASAR or pass a path)'
  if (requireApp) {
    console.error(`${message}; --require makes this a failure`)
    process.exit(1)
  }
  console.log(`${message}; skipped`)
  process.exit(0)
}

const data = readFileSync(asar)
const headerSize = data.readUInt32LE(4)
const jsonSize = data.readUInt32LE(12)
const header = JSON.parse(data.subarray(16, 16 + jsonSize).toString('utf8'))
const base = 8 + headerSize

function entryOf(path) {
  let node = { files: header.files }
  for (const part of path.split('/').filter(Boolean)) {
    const children = node.files ?? node
    node = children[part]
    if (node === undefined) return undefined
  }
  return node
}

function fileOf(path) {
  const entry = entryOf(path)
  if (entry === undefined || entry.files !== undefined) return undefined
  const offset = Number(entry.offset)
  const size = Number(entry.size)
  return data.subarray(base + offset, base + offset + size).toString('utf8')
}

/** List all file paths below an ASAR directory. */
function filesUnder(directory) {
  const out = []
  const visit = (node, prefix) => {
    if (node === undefined) return
    if (node.files === undefined) {
      if (node.link === undefined) out.push(prefix)
      return
    }
    for (const [name, child] of Object.entries(node.files)) {
      visit(child, prefix.length === 0 ? name : `${prefix}/${name}`)
    }
  }
  visit(entryOf(directory), directory.replace(/\/+$/, ''))
  return out
}

/**
 * Official packages may split code across several `lib/*.js` chunks. Compare
 * against the package's complete deployed JavaScript, not just its entry file.
 */
function bundleText(directory) {
  const files = filesUnder(directory).filter(path => path.endsWith('.js'))
  if (files.length === 0) return undefined
  return files.map(path => fileOf(path) ?? '').join('\n')
}

/** Split a semver string into numeric core and prerelease identifiers. */
function parseVersion(value) {
  const match = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+.*)?$/.exec(value)
  if (match === null) return undefined
  return {
    core: [Number(match[1]), Number(match[2]), Number(match[3])],
    prerelease: match[4] === undefined ? [] : match[4].split('.'),
  }
}

/** semver precedence comparison (numeric identifiers sort below alphanumeric). */
function comparePrerelease(a, b) {
  if (a.length === 0 && b.length === 0) return 0
  if (a.length === 0) return 1
  if (b.length === 0) return -1
  for (let index = 0; index < Math.max(a.length, b.length); index += 1) {
    const left = a[index]
    const right = b[index]
    if (left === undefined) return -1
    if (right === undefined) return 1
    const leftNumeric = /^\d+$/.test(left)
    const rightNumeric = /^\d+$/.test(right)
    if (leftNumeric && rightNumeric) {
      const difference = Number(left) - Number(right)
      if (difference !== 0) return difference < 0 ? -1 : 1
    } else if (leftNumeric !== rightNumeric) {
      return leftNumeric ? -1 : 1
    } else if (left !== right) {
      return left < right ? -1 : 1
    }
  }
  return 0
}

/** Compare two valid semver strings. */
function compareVersions(a, b) {
  for (let index = 0; index < 3; index += 1) {
    if (a.core[index] !== b.core[index]) return a.core[index] < b.core[index] ? -1 : 1
  }
  return comparePrerelease(a.prerelease, b.prerelease)
}

/** Whether a parsed version satisfies the supported floor/caret range forms. */
function satisfiesRange(current, minimum, operator) {
  if (compareVersions(current, minimum) < 0) return false
  if (operator === '>=') return true
  const [major, minor, patch] = minimum.core
  const upper = major > 0
    ? { core: [major + 1, 0, 0], prerelease: ['0'] }
    : minor > 0
      ? { core: [0, minor + 1, 0], prerelease: ['0'] }
      : { core: [0, 0, patch + 1], prerelease: ['0'] }
  return compareVersions(current, upper) < 0
}

const checks = [
  {
    path: 'dsh/node_modules/@deepseek-ai/dsh-tool-bash/lib',
    label: 'tool-bash (bash tool + markers)',
    tokens: [
      'name: "bash"',
      'tool:bash',
      'getSectionOrder("TOOL_BASH")',
      'Check the [exit code: N] marker on every bash result; investigate failures before moving on.',
      'presentationMeta',
      'toolName: "bash"',
      '[exit code: ',
      '[killed by signal: ',
      '[stderr]',
      '[output truncated; full output: ',
      // DSH dropped the promoted hand-off sentence; this exact template must hold.
      '${promoted.timeoutMs}ms; moved to background job ${promoted.jobId}]`',
      'run_in_background',
      'sandbox_permissions',
      'sandboxPermissionsDescription',
      // Current DSH error identities the plugin mirrors (ToolArgsError prefix,
      // JobError, ToolContextUnavailableError, SubprocessError, failure hook).
      'invalid command: expected a non-empty string',
      'invalid description: expected a non-empty string',
      'invalid timeoutMs: expected a positive number, got ',
      '(enableRunInBackground: false)',
      'background jobs unavailable: load @deepseek-ai/dsh-jobs and @deepseek-ai/dsh-tool-jobs',
      'sandbox_permissions and justification are not available in this composition (no sandboxing executor to escalate)',
      'Commands may run under a file sandbox',
      'The bash tool is no longer available. Its guidance no longer applies.',
      'host: "bound"',
      'subprocessSpawnFailure',
      'failure: () => hooks?.failure()',
    ],
  },
  {
    path: 'dsh/node_modules/@deepseek-ai/dsh-agent/lib/index.js',
    label: 'agent (agent/created)',
    tokens: ['agent/created'],
  },
  {
    // The replacement target itself: if this name or prompt section moves, the
    // plugin would keep registering bash while leaving pwsh visible.
    path: 'dsh/node_modules/@deepseek-ai/dsh-tool-pwsh/lib',
    label: 'tool-pwsh (replacement target)',
    tokens: [
      'name: "pwsh"',
      'tool:pwsh',
      'getSectionOrder("TOOL_PWSH")',
      'The pwsh tool is no longer available. Its guidance no longer applies.',
    ],
  },
  {
    path: 'dsh/node_modules/@deepseek-ai/dsh-system-prompt/lib',
    label: 'system-prompt (orders)',
    tokens: ['TOOL_BASH: 1e3', 'TOOL_PWSH: 1010', 'getSectionOrder'],
  },
  {
    path: 'dsh/node_modules/@deepseek-ai/dsh-tools/lib',
    label: 'tools (scoped register/restrict + error identities)',
    tokens: [
      'tools.restrict() requires a scoped context',
      'tool "${name}" must declare output { schema, render, presentationMeta? }',
      'restrict(filter)',
      'register(tool)',
      'ToolArgsError',
      'ToolContextUnavailableError',
      'INVALID_ARGS',
      'invalid arguments: ',
    ],
  },
  {
    path: 'dsh/node_modules/@deepseek-ai/dsh-jobs/lib',
    label: 'jobs (JobError codes)',
    tokens: [
      'JOB_ERROR_CODES',
      'JOB_OWNER_NOT_LIVE',
      'JOB_OWNER_REGISTRY_UNAVAILABLE',
      'JOB_CONTROLLER_UNAVAILABLE',
      'JOB_NOT_FOUND',
      'JOB_FOREIGN_SESSION',
      'JOB_LIMIT_REACHED',
    ],
    forbidden: ['JOB_BACKGROUND_DISABLED'],
  },
  {
    path: 'dsh/node_modules/@deepseek-ai/dsh-subprocess/lib',
    label: 'subprocess (SubprocessError codes)',
    tokens: [
      'SUBPROCESS_SPAWN_NOT_FOUND',
      'SUBPROCESS_SPAWN_FAILED',
      'subprocessSpawnFailure',
      'cannot start ',
    ],
  },
  {
    path: 'dsh/node_modules/@deepseek-ai/dsh-working-directory/lib',
    label: 'working-directory (WorkingDirectoryError codes)',
    tokens: [
      'WORKING_DIRECTORY_UNAVAILABLE',
      'WORKING_DIRECTORY_INVALID',
      'WORKING_DIRECTORY_NOT_FOUND',
      'working-directory/access',
    ],
  },
  {
    path: 'dsh/node_modules/@deepseek-ai/dsh-shell-env/lib',
    label: 'shell-env (ShellEnvError code)',
    tokens: ['SHELL_ENV_CONTRIBUTION_INVALID'],
  },
  {
    path: 'dsh/node_modules/@deepseek-ai/dsh-sandbox/lib',
    label: 'sandbox (escalation vocabulary/locales/codes)',
    tokens: [
      '[sandbox: file access denied under ',
      '[sandbox: escalation available',
      'Allow this operation with ',
      '允许本次操作使用 ',
      '権限でこの操作を許可します',
      'Permitir esta operación con permisos',
      'Autoriser cette opération avec les permissions',
      'Diesen Vorgang mit ',
      'Разрешить эту операцию с правами',
      'Permitir esta operação com permissões',
      'SANDBOX_ESCALATION_INVALID_ARGUMENT',
      'SANDBOX_ESCALATION_UNAVAILABLE',
      'SANDBOX_ESCALATION_REJECTED',
      'SANDBOX_ESCALATION_CANCELLED',
      'unsupported sandbox escalation from ',
    ],
  },
  {
    path: 'dsh/node_modules/@deepseek-ai/dsh-client-ui-settings/lib',
    label: 'client configForms',
    tokens: ['configForms', 'whileServed', 'mutate'],
  },
  {
    path: 'dsh/node_modules/@deepseek-ai/dsh-client-ui-settings-general/lib',
    label: 'client settings.general.item',
    tokens: ['settings.general.item', 'configForms.get'],
  },
  {
    path: 'dsh/node_modules/@deepseek-ai/dsh-client-ui-theme/lib',
    label: 'client theme tokens',
    tokens: [
      '--dsw-alias-label-primary',
      '--dsw-alias-bg-layer-1',
      '--dsw-alias-bg-layer-2',
      '--dsw-alias-border-l2',
      '--dsw-alias-state-error-primary',
    ],
  },
]

let failed = false

const runtimeManifest = fileOf('dsh/node_modules/@deepseek-ai/dsh/package.json')
let runtimeVersion
let runtimePackage
if (runtimeManifest === undefined) {
  console.error('FAIL missing bundle: dsh/package.json')
  failed = true
} else {
  try {
    runtimePackage = JSON.parse(runtimeManifest)
    runtimeVersion = runtimePackage.version
  } catch {
    console.error('FAIL dsh/package.json is not valid JSON')
    failed = true
  }
}

const minimum = parseVersion(MINIMUM_DSH)
if (minimum === undefined) {
  console.error(`compatcheck: package.json engines.dsh floor is not valid semver: ${JSON.stringify(MINIMUM_DSH)}`)
  process.exit(1)
}
if (typeof runtimeVersion === 'string') {
  const current = parseVersion(runtimeVersion)
  if (current === undefined) {
    console.error(`FAIL dsh runtime version is not semver: ${JSON.stringify(runtimeVersion)}`)
    failed = true
  } else if (!satisfiesRange(current, minimum, RANGE_OPERATOR)) {
    console.error(`FAIL dsh runtime ${runtimeVersion} does not satisfy the plugin range ${JSON.stringify(dshRange)}`)
    failed = true
  } else {
    console.log(`ok   dsh runtime ${runtimeVersion} (range ${dshRange})`)
  }
}

if (runtimePackage !== undefined) {
  if (runtimePackage.engines?.node !== pluginManifest.engines?.node) {
    console.error(`FAIL plugin engines.node ${JSON.stringify(pluginManifest.engines?.node)} differs from DSH ${JSON.stringify(runtimePackage.engines?.node)}`)
    failed = true
  } else {
    console.log(`ok   node engine matches DSH (${pluginManifest.engines.node})`)
  }
  const runtimeSchema = runtimePackage.dependencies?.['@deepseek-ai/schemastery']
  if (runtimeSchema !== pluginManifest.dependencies?.['@deepseek-ai/schemastery']) {
    console.error(`FAIL plugin schemastery ${JSON.stringify(pluginManifest.dependencies?.['@deepseek-ai/schemastery'])} differs from DSH ${JSON.stringify(runtimeSchema)}`)
    failed = true
  } else {
    console.log(`ok   schemastery matches DSH (${runtimeSchema})`)
  }
}

for (const check of checks) {
  const text = check.path.endsWith('.js') ? fileOf(check.path) : bundleText(check.path)
  if (text === undefined) {
    console.error(`FAIL missing bundle: ${check.path}`)
    failed = true
    continue
  }
  const missing = check.tokens.filter(token => !text.includes(token))
  if (missing.length > 0) {
    console.error(`FAIL ${check.label}: missing ${missing.map(token => JSON.stringify(token)).join(', ')}`)
    failed = true
  } else {
    console.log(`ok   ${check.label} (${check.tokens.length} tokens)`)
  }
  const forbidden = (check.forbidden ?? []).filter(token => text.includes(token))
  if (forbidden.length > 0) {
    console.error(`FAIL ${check.label}: obsolete ${forbidden.map(token => JSON.stringify(token)).join(', ')}`)
    failed = true
  }
}

if (failed) {
  console.error('\ncompatcheck failed: the deployed DSH contract drifted; inspect docs/DESIGN.md §4 and update the plugin.')
  process.exit(1)
}
console.log(`\ncompatcheck ok (${asar})`)
