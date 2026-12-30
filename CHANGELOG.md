# Changelog

All notable changes to this project are documented here. One version per
entry; the Git history is the evidence.

## 0.5.1 — 2026-12-30

### Full audit fixes, tests, and current DSH 0.4 screenshots

- **Host filesystem safety**: for an absolute path whose literal parent exists
  (for example `<workspace>\A\new.txt` with a real `A` directory), the adapter
  now keeps that literal path even when `A:\new.txt` also exists; `resolve` and
  `lstat` agree. This completes the 0.4.2 relative-path fix for absolute paths.
- **Discovery and environment**: a drive-root install derives `D:\` instead of
  drive-relative `D:`; automatic discovery only accepts roots with a real
  Git/MSYS2/Cygwin marker and `where.exe` now searches PATH only; manual paths
  remain supported. `composeEnv` also tombstones `MSYSTEM_PREFIX`,
  `MSYSTEM_CARCH`, `MSYSTEM_CHOST`, `MSYSTEM_MINGW_TYPE`, `MINGW_PREFIX`,
  `MINGW_CHOST`, and `MINGW_PACKAGE_PREFIX`; an unmapped POSIX session cwd is
  rejected instead of silently becoming a current-drive path.
- **Service/lifecycle correctness**: `registerGlobalBash` tracks the raw
  Cordis `ToolsService` identity and re-registers when that service instance is
  replaced. Agentless calls honor `ctx.shell.resolve`'s default `workdir`;
  promoted presenters accept fractional millisecond timeouts; `stopJob` waits
  with the call's resolved `timeoutMs`.
- **Client correctness**: controls are disabled until the initial `/state`
  completes; editing a draft invalidates in-flight or displayed Test results;
  an unsaved-draft success notice survives a stale saved problem across
  `/state` refreshes; config changes from another window trigger a refresh;
  testing the auto effective path is reported as an unsaved draft.
- **Regression suite**: 205 tests (up from 190), covering real Cordis
  ToolsService re-registration, job order/cancel-detach, stale
  `/validate`/`/discover`, real integration skip semantics, exact PWD lines,
  stopped/startup-failure markers and the new client races. `selftest` 14/14.
  `compatcheck` expands to 17 groups (adds `dsh-jobs-local`, slots renderer,
  locale, React page seed, and `parent: exec.parent.token`) and reports
  environment failures separately from contract drift.
- **Documentation and screenshots**: synchronized AGENTS, README/README.zh,
  DESIGN, SMOKE and docs index with DSH 0.4.0-rc.2; replaced the six 0.3.1
  screenshots with fresh 824×800 captures from an isolated DSH 0.4.0-rc.2
  profile (Chinese/English × light/dark/advanced), containing no account name,
  phone number or workspace list.

## 0.5.0 — 2026-12-30

### DSH 0.4.0-rc.2 compatibility

- Declare `engines.dsh: ^0.4.0-rc.2`; align `@deepseek-ai/schemastery` to
  `~3.21.0`, Cordis to `~4.3.0` and the dev DSH contract packages to
  `0.4.0-rc.2`. On DSH 0.4.0-rc.2 the previous 0.4.2 package was rejected as
  `incompatible-version` because its range stopped at 0.3.x.
- Adopt the DSH 0.4 foreground job lifecycle: register foreground jobs with
  `attached: true`, call `jobs.detach()` before reading a timed-out job, and
  detach still-running jobs after an aborted/stopped call. Settled foreground
  jobs still use `remove()`. `JobSpec` now carries the validated `description`.
- Forward the enclosing PTC execution token (`exec.parent.token`) into
  `ctx.sandboxPolicy.resolve({ parent })`, so nested bash calls inherit the
  parent's approved sandbox escalation.
- Move the `sandboxPermissionsDescription` / `ESCALATION_SCHEMA_FIELDS` contract
  checks to `dsh-sandbox`, where DSH 0.4 now provides them.
- Reviewed the installed DSH upgrade guides through `0.4.0-rc.2`; 190 tests
  (including the new job detach and PTC parent-token coverage), selftest 14/14
  and `compatcheck --require` pass. The 0.5.0 tarball hot-reloaded in the
  upgraded DSH process and a live bash call succeeded.
  See [docs/SMOKE.md](docs/SMOKE.md) for the DSH 0.4.0-rc.2 upgrade record.

## 0.4.2 — 2026-12-26

### Complete literal priority for new files in single-letter directories

- 0.4.1 checked whether the literal file existed; creating a *new* file such
  as `A/new.txt` inside an existing workspace `A` directory could still be
  redirected to the `A:` drive. The adapter now checks the literal parent
  directory and keeps the workspace-relative path for new files too
  (`resolve` and `lstat` both follow the same decision).
- Tests cover both existing and yet-to-be-created files in a literal
  single-letter directory; total 189.

## 0.4.1 — 2026-12-26

### Path-adapter edge correctness from review

- A literal workspace-relative path such as `A/file.txt` or workdir `A/sub`
  now wins over the ambiguous bare-drive alias `A:/...` when the literal path
  exists. This fixes existing single-letter top-level directories being
  redirected to another drive.
- `workspaceAliasCandidates` normalizes trailing separators and also handles a
  workspace rooted at a drive (`D:\`); stat/metadata errors are no longer
  treated as proof that a literal path is absent.
- Stale client-wrapper comments and docs were corrected after the 0.4.0
  removal; the tests/doc counts are 188.

## 0.4.0 — 2026-12-26

### One path adapter, no client UI wrapper

- **Removed the 0.3.2 client slot wrapper**: no `assistant-step` shadow entry,
  no copied slot metadata, no React Markdown delegate wrapper, and no
  `dsh.client.inject`/`external` dependencies. The original DSH chat React
  tree is untouched again.
- **One Host path seam**: Assistant Markdown now reaches the same
  `ctx.fs.resolve` / `lstat` adapter as `/api/file`, workspace-file RPCs and
  DSH file tools. The adapter also repairs alias segments below a known
  workspace root (for example a document preview path
  `<root>/docs/D/GitHub/...`), still preferring an existing literal path.
- **Workdir and legacy MSYS session cwd** keep using the shared
  `normalizeLinkPath`; POSIX and security behavior are unchanged.
- The package client manifest is back to `{ "platform": "web" }`; the Web
  bundle again requires only React page seeds.

## 0.3.3 — 2026-12-26

### Windows shell paths across the Host

- **Workdir and session cwd**: `resolveWorkdir` now uses the shared
  `normalizeLinkPath` rules, so `D/...`, `/d/...`, `/cygdrive/d/...`,
  `D:\...`, angle-wrapped paths and `~/...` / `/tmp` all resolve; a legacy
  MSYS-form session cwd is normalized before it becomes a spawn cwd.
- **Host filesystem compatibility**: the plugin installs raw `ctx.fs.resolve`
  / `lstat` adapters (also for a service supplied later through
  `internal/service`). `/api/file`, DSH file tools, workspace-file RPCs and
  old chat/user-message/document-preview surfaces now normalize aliases and
  repair known-workspace double-root paths. Literal existing paths always win;
  candidates are tried only when the literal path is absent.
- The existing single entry (`normalizeLinkPath`) stays the only spelling
  grammar; no Agent prompt convention is required and POSIX semantics are
  untouched. Tests now cover the Host adapter through a real Cordis service
  proxy and the workdir alias matrix (190 total).

## 0.3.2 — 2026-12-26

### Assistant Markdown path normalization (client)

- **Git Bash / MSYS2 link spellings**: the Web client now normalizes
  `/d/...`, `/cygdrive/d/...`, colon-less `D/...`, `D:\...` and
  angle-wrapped spaced paths in assistant Markdown before DSH's existing
  renderer resolves them. Images, file cards, hover previews, context menu
  paths and file opens all receive the drive-qualified path; POSIX workspaces
  are unchanged and no assistant prompt convention is needed.
- The fix is a transparent wrapper around the original `assistant-step` node
  renderer: it shadows the keyed slot, copies the original locale/inject/child
  declarations, and supplies a nested Markdown delegate whose path operations
  normalize first. It does not redraw Chat UI and reuses the external
  `@deepseek-ai/dsh-client-ui-primitives/client` module so the React context is
  shared; `dsh.client.inject` waits for ui-chat and `dsh.client.external`
  declares the primitives import.

## 0.3.1 — 2026-12-18

Full release-blocking audit of the DSH 0.3 sync before publication. `0.3.1`
is the first public npm release of the 0.3 line; `0.3.0` stayed a local commit.
Requires DSH `^0.3.0-rc.4` and Node `^24.22.3 || >=26.13.1` unchanged.

### Tool policy and lifecycle (round-2 audit)

- **Terminal presets only**: after the global registration, each agent is
  reconciled from the tools it actually had before replacement. A preset with
  `pwsh` or PTC `run_code` gets `restrict({deny:['pwsh']})` and the retired
  `tool:pwsh` prompt shadow; a terminal-less preset (built-in `chat` or a custom
  Web-only preset) gets `restrict({deny:['bash']})`. The old hard-coded chat-id
  skip is gone, so a global `bash` no longer widens custom presets.
- **Preset switches and retries**: listens to `agent-preset/selected` and
  `agent/disposed`, releases the previous restriction/shadow before
  reclassifying, and remembers agents that failed because the profile or global
  tool was not ready. Pending agents are retried from `/state`, `/discover`,
  `loader/volatile-update`, new `agent/created` events and controller `sync()`.
  With an invalid profile, the global tool is withdrawn and active agents get
  their preset `pwsh` back instead of being left with a broken bash.
- **Live schema and settings**: the global tool's `description`, `parameters`,
  `presentCall` and `presentResult` now rebuild from current jobs/shell
  capabilities (verified with the real ToolsService); `execute` already re-reads
  volatile settings/profile. Late or removed job/shell services no longer leave
  a frozen model schema. `ensure()` catches discovery/registration throws and
  `ensureBash` is required for a replacement controller.
- **No per-agent plugin effect leak**: releases are owned by
  `agent.ctx.effect` plus a controller active map; plugin unload and preset
  switches dispose idempotently, `agent/disposed` removes entries, and there are
  no per-agent `host.effect` registrations on the long-lived plugin fiber.
  The disposer returned by `agent.ctx.effect` is now also retained and invoked,
  so repeated preset switches do not accumulate no-op effects on the agent fiber.
- **Fail-closed after diagnosis failures**: terminal detection is tri-state
  (`terminal` / `none` / `unknown`); an uninspectable tool root temporarily
  denies bash, remains pending and is reclassified after recovery. A live global
  registration is checked against `tools.register` / `subprocess.spawn` /
  `sandboxPolicy.resolve` on every ensure; any ensure failure or exception now
  withdraws the old registration, restores active agents' pwsh and can register
  again when services/discovery recover. `/state` only runs pending-agent sync
  when `DiscoveryCache.peek()` has a snapshot, so it cannot cold-trigger full
  discovery. A newly created agent also retries earlier pending agents.

### Safety, client and release gates

- **Async workdir**: explicit model `workdir` values reject UNC/device paths
  and validate local directories with async `fs.promises.stat` honoring the
  call's AbortSignal; `resolveWorkdir` is now async. This prevents an
  unreachable SMB path from blocking the DSH event loop. Ambient credentials and
  `DSH_*` are scrubbed in the real-subprocess test provider (canary-tested).
- **Fail-closed compat read**: a throwing volatile `compat.get()` falls back
  to `strict` instead of `auto`; `bashPath`/`msystem` keep their safe fallbacks.
- **Client races and malformed responses**: draft-test success notice is no
  longer hidden by a stale saved-path problem; `/validate` must return exactly
  one valid `profile` or string `problem`; `/state` required primitive shapes are
  checked; overlapping saves have a monotonic token so an older failure cannot
  overwrite a newer success; all controls and the path Enter/Apply handler use
  the same `discovering`-aware disabled state.
- **Tool edge alignment**: non-object execute arguments yield the official
  `ToolArgsError INVALID_ARGS: "arguments" must be an object`; an empty truncated
  stream starts directly with the truncation notice (DSH 0.3 `streamText`).
- **compatcheck**: uses real `semver` for the DSH range with
  `includePrerelease: true` (matching DSH's loader) and default semver for the
  Node `||` range; missing/non-string runtime `version` fails; the running Node must satisfy
  `engines.node`; Electron-as-Node disables ASAR path virtualization before
  reading the archive. System Node 24.21.0 now correctly fails, so the gate
  runs with DSH's bundled Node 24.22.3. `semver` is a dev dependency only.
- **workspace/lockfile hygiene**: pruned 19 obsolete testkit
  `minimumReleaseAgeExclude` entries; only the 16 still in the lockfile remain.
- Version raised to `0.3.1` with the manifest test pin.

### Screenshots, privacy and docs

- Removed 12 tracked historical screenshots **from the current tree and 0.3.1
  package**: eight contained a real account name and personal workspace/session
  data, and four showed obsolete UI (including one 0.3.0 capture). Older commits/tags and already
  published 0.2.x npm tarballs still contain those files; no git history
  rewrite/force-push or npm unpublish was performed. Added six clean 0.3.1
  screenshots (Chinese/English × light/dark/advanced), cropped to the settings
  dialog from an isolated profile: 824×800 each.
- README/README.zh (install pin, live tool-face policy, Session panel wording,
  compat-note conditions, discovery order, diagnostics, Node/compatcheck
  instructions), AGENTS.md (current state, directory, audit contracts), DESIGN
  (architecture, replacement contract, schema/discovery/dynamic behavior) and
  SMOKE (new 0.3.1 section with audit closure, probe results, limits) are in
  sync. Fixed stale docs from the first audit: 0.3.x version references, the
  old per-agent architecture diagram, "every unconfined result gets [compat]"
  (only workspace-write compat does), duplicated log lines, Job/focus typo, and
  the local-checkout wording.

### Verification

- 178/178 `node:test`, selftest 14/14, 13 compatcheck groups and manifest
  checks on DSH Node v24.22.3; `tsc --noEmit` and build clean.
- The packed npm tarball (40 files, 597,946 bytes) was installed into a second
  isolated DSH profile (not a link): `/api/dsh-gitbash/state` returned the Git
  profile and 7 candidates, a standard session had 31 tools with bash and no
  pwsh, real foreground/background commands returned exit code 3 (background
  `exitCode: 3`), and Chat had zero tools/no guidance.
- Isolated real DSH 0.3.0-rc.4 + 0.3.1 link build: standard has 31 tools, `bash`
  but no `pwsh`; Chat has no tools and no bash guidance. Real foreground
  `echo ...; exit 3` returned `MSYSTEM=MINGW64`, exit 3 and the compat note;
  background `echo LIVE031_BG; exit 3` completed with `exitCode: 3` and
  `detail: "exit code: 3"`; guidance contained the official exit hint + Windows
  compat text.
- Real Chromium/DSH UI: six current settings screenshots in both languages;
  we did not rerun MSYS2, subagent, approval/read-only/strict UI or native
  select-popup captures for 0.3.1. Model assistant text was not retested; it
  remains subject to the earlier provider 402 and is not claimed.

## 0.3.0 — 2026-12-18

DSH `0.3.0-rc.4` sync release (declared `^0.3.0-rc.4`, tested against DSH Desktop
`0.3.0-rc.4` and the same-version local `deepseek-harness` checkout `9e7a095561`). The baseline
moves from DSH 0.2.2-rc.3 to DSH 0.3.0-rc.4; Node follows DSH's
`^24.22.3 || >=26.13.1` requirement and the Web client follows the React 19
page-seed runtime.

### Tool registry and scope (DSH 0.3)

- **One plugin-scope `bash` tool, not one per agent.** DSH 0.3's
  `tools.restrict` filters only inherited registrations; registering bash in
  `agent.ctx` bypassed preset/parent/subagent allow/deny filters. `bash` now
  lives once on the plugin scope and carries
  `guidance: { section:'tool:bash', order:'TOOL_BASH', retirement:... }`, so
  `ctx.tools.register` shows its prompt only while the viewing scope resolves
  the tool. The per-agent listener now only hides `pwsh` and shadows its prompt.
- **Restrictions are tested against the real `ToolsService`/`SystemPrompt`**
  (`tests/contract-0.3.0.test.mjs`): a deny installed before/after plugin load,
  and a parent/preset deny, hide the inherited bash and empty its guidance.
- **Live agents are retrofitted** on plugin apply via `ctx.get('agents')?.list()`;
  the built-in `chat` preset (web tools only) is explicitly skipped.
- **Settings are live for execution**: a plugin-scope dispatcher resolves the
  latest volatile settings/profile for every call, so saving the form affects
  subsequent calls in existing and new sessions.
- `bashDescription` gained 0.3's file-sandbox wording, and its guidance combines
  the official exit-code reminder with the Windows compatibility notice;
  `tool:bash:windows` is no longer a separate manual section. The pwsh prompt
  shadow now carries the official retirement notice.

### DSH 0.3 contracts

- **Optional execution `description`**: the model schema still requires
  `description` before `command`, but execute/replay accepts its omission (as
  official `defineTool` does in 0.3.0-rc.4). Empty/blank descriptions still
  fail; missing `command` is the only execution-required violation.
- **Argument validation order**: unadvertised `sandbox_permissions` /
  `justification` are now `ToolArgsError`/`INVALID_ARGS` before pairing,
  approval, or cwd setup, with the current official message. Enum checks remain
  for advertised fields; presenter replay is soft-validated and returns
  `undefined` for invalid logged args.
- **Escalation semantics**: a request for the current or a weaker mode keeps
  the effective mode without prompting (including in `strict` compatibility);
  only strictly wider modes ask for approval. Unknown targets report
  `unsupported sandbox escalation from "<effective>" to "<requested>"`.
- **Executor budgets**: foreground/background calls call the mounted
  `ctx.shell.resolve()` for `timeoutMs` and `stdoutMaxBytes` (falling back to
  the old 120 s / 600 s cap when unavailable) instead of ignoring deployment
  shell configuration; spawn still uses `ctx.subprocess` directly.
- **Job exitCode**: completed job outcomes carry
  `exitCode: proc.exitCode ?? 0` and `detail: exit code: N`, aligning with DSH
  0.3 `JobView.exitCode` and the job activity UI.
- **Local-only host safety**: bash intentionally omits `host:'bound'`; a call
  targeting a remote execution host fails safely with `HOST_UNSUPPORTED` and
  never runs on the local machine (documented limitation; not implemented
  remote routing).

### Client and packaging

- **React 19**: devDependencies now include `react`/`react-dom` `^19.3.1`,
  `@types/react ~19.3.2`, `@types/react-dom ~19.3`; React and JSX runtime stay
  external to the bundle. New `tests/client-react19.test.mjs` renders the
  registered row through the real React 19 + `react-dom/server`.
- **Client dependency lifecycle**: `export const inject` is now
  `['slots','locale','configForms']` (the official client-plugin pattern). The
  duplicated eager `ctx.inject(['configForms'])` watch that tore down and
  reinstalled the row on initial apply was removed; provider replacement is
  handled by Cordis restarting the plugin and disposing its effects. Dead
  `webUiSettings` / `settingsScope` binder paths were removed.
- **Document-relative API**: browser `fetch` calls use `api/dsh-gitbash/...`
  (like official client RPC); Host routes remain absolute `/api/...`, so
  subpath/custom carriers resolve under the DSH mount.
- **Theme tokens**: select/option/input text uses the current public
  `--dsw-alias-label-primary` (old `--dsw-alias-brand-text` is no longer in
  `cordis_inspect Theme.listTokens`); all five current tokens are checked by
  `compatcheck`.
- Settings copy now says changes apply to subsequent tool calls.
- Manifest: version `0.3.0`, `engines.dsh: ^0.3.0-rc.4`,
  `engines.node: ^24.22.3 || >=26.13.1`, `@deepseek-ai/schemastery ~3.20.1`,
  build target `node24`. Official DSH/Schemastery/React 19 packages are dev
  dependencies only for real-contract tests; the runtime dependency is still
  only schemastery.
- **compatcheck** now parses `^`/`>=` ranges against the deployed DSH CLI
  manifest, checks Node engine and schemastery parity, recursively scans every
  `lib/*.js` chunk (fixing shared-chunk false negatives), drops obsolete
  `JOB_BACKGROUND_DISABLED` / old register signature assertions, and adds
  0.3 messages plus current theme tokens: 13 deployed-check groups.

### Verification

- **150/150** `node:test` tests, **14** `selftest` checks, `tsc --noEmit` clean
  under DSH Desktop's bundled Node **v24.22.3**; `compatcheck --require` passes
  on runtime `0.3.0-rc.4` with 13 groups and manifest checks.
- **Isolated real DSH 0.3.0-rc.4 smoke** (`.tmp/dsh-home`, profile
  `gitbash-audit`, `link:` install; desktop profile untouched): `/state` 200
  with Git `MINGW64` and 7 candidates; real `bash.execute` through the host
  produced `LIVE030_BASH` / `MSYSTEM=MINGW64` / POSIX cwd with compat note;
  a background job (`exit 3`) settled `completed` with `exitCode: 3`; a 200 ms
  prompt promoted and later settled with `exitCode: 0`; model request
  `request/header` contained `bash` and no `pwsh`, and system prompt contained
  the new guidance without PowerShell text. A real `chat` preset probe reported
  `preset=chat`, no bash, and no bash guidance.
- **Real headless Chromium (v158, CDP)** rendered DSH 0.3.0's new Settings modal
  and General section: plugin title, Shell, Compatibility, red warning,
  Advanced & diagnostics, current version `0.3.0-rc.4`, zero console/page
  errors; screenshot `docs/images/settings-row-0.3.0.png` (removed in 0.3.1
  because it was replaced by the current bilingual/theme set).
- Docs: README/README.zh, DESIGN (§4/§7/§12.7), SMOKE, AGENTS §0/§6 and docs
  index updated to the new baseline and behavior.

### Not covered

- The model provider returned HTTP 402 quota errors for both tested providers
  after the request was assembled; no assistant text turn is claimed. Tool
  execution was verified through a temporary real-DSH probe plugin.
- Not re-run live on 0.3.0: MSYS2 profile calls, subagent live flow,
  read-only/approval/strict UI, light/dark toggle, open native select screenshot,
  and remote execution host routing (local-only by design; expected safe
  rejection, untested live).
- The DSH Windows restricted-token experiment was not repeated on 0.3.0; the
  sandbox compatibility rationale remains the historical OS-level evidence and
  explicit product decision.
- The machine's system Node remains v24.21.0 (below the new engine floor);
  pnpm prints an engine warning. All Node-version-sensitive gates were run via
  DSH's bundled v24.22.3 runtime instead.

## 0.2.8 — 2026-11-14

Full audit release. Three independent read-only audits (host contracts,
client/UI, tests/docs/packaging) were run against the 0.2.7 tree; every
confirmed finding was fixed and covered by a regression test where possible.
Highlights:

### Security and correctness

- **Discovery no longer executes bare system tool names.** `where.exe` and
  `reg.exe` now run from `<SystemRoot>\System32` with a minimal Windows
  environment (no DSH/API credentials). Previously a model-writable `where.exe`
  or `reg.exe` in the host cwd could win the Windows search order and receive
  the DSH process environment on plugin load or Settings → Refresh.
- **Discovery cannot block on network PATH entries.** Only drive-absolute PATH
  entries are probed; `/state` uses `DiscoveryCache.peek()` and never starts a
  cold synchronous scan inside a request. `/discover` remains the explicit
  user-triggered full scan.
- **Official null exit status.** A settled foreground call without an exit code
  now emits `[exit code: null]`, the marker the rc.3 Web terminal card parses
  as its "no exit code" pill. `[exit status unavailable]` is still consumed on
  replay of older sessions, but the presenter no longer sends a fake exit code.
- **`sandbox_permissions` enum is validated** when advertised, producing the
  official `"sandbox_permissions" must be one of [...]` ToolArgsError instead
  of a later escalation error. Strict compatibility refuses a workspace-write
  grant **before** any approval prompt (the grant can never be honored).
- **`BashSpawnError` keeps the provider error as `cause`**; `stopJob` uses the
  correct reason for preparation timeouts; a failed consuming job read is
  reported instead of fabricating an empty promoted result; read-only/strict
  refusals no longer advertise escalation a composition does not have.
- **Diagnostics stay one line per event**; provider/error text with CR/LF can
  no longer forge entries in `%TEMP%\dsh-gitbash.log`.

### Lifecycle

- **Plugin unload clears the replacement.** Tool/prompt registrations are
  released from both the agent scope and the plugin context through an
  idempotent `once()`; disabling or live-updating the plugin no longer leaves
  an unconfined `bash` in existing agents.
- **The settings row really follows `configForms.whileServed`.** The primary
  path registers through the namespace lifecycle, disposes the row when the
  namespace disappears, and re-seats it when it returns. The previous code
  seated from `configForms.get()` first, so the `whileServed` branch was dead.
- **Client request sequencing.** A stale `/state`, `/validate`, or `/discover`
  response can no longer overwrite a newer one. A save invalidates an in-flight
  Test and clears its spinner; a failed passive refresh keeps a save/test error
  instead of replacing it with a network message; a new `problem` clears a stale
  success notice; overlapping saves keep `saving` true until the last one
  settles.
- **configForms replacement is re-watched.** The row now installs
  `whileServed` through a scoped `configForms` injection, tracks the watch
  disposer, and re-watches a replaced provider; `seatRow` compares the scope
  so a provider reload releases the old row instead of keeping a disposed form.
  (Namespace withdrawal/re-add was already covered.)
- **Safer API client**: requires `ok: true`, rejects malformed 200 bodies,
  reports the HTTP status on empty bodies, bounds ordinary requests with
  `AbortSignal.timeout(20s)`, and gives the synchronous full `/discover` scan
  60s.
- **Settings row UX**: controls are disabled while the namespace is not served
  or while loading (with an accurate message), labels are associated for screen
  readers, status and errors are announced, the warning text uses the host error
  color, long values wrap instead of overflowing, and Test validates the draft
  path with the same `msystem: auto` normalization Apply uses, without dropping
  the saved effective profile on a draft failure. Path and environment controls
  are locked during an in-flight Test. A Test of the auto/effective path is
  reported as the saved profile, not as an unsaved draft. Malformed
  `lastReplace` / `shellSandboxMode` / optional strings are rejected before
  React can render them.
- **Quote normalization** is shared between decode and the manual-path write, so
  a pasted quoted path no longer silently resets the selected MSYS2 environment.

### Packaging and release

- Version **0.2.8**; `publishConfig.access = "public"`; removed the broken
  `types` entries (they pointed at `.ts` sources that require
  `allowImportingTsExtensions` and client-only `react`, and no `.d.ts` was
  shipped). Manifest tests now pin the version and required `files`.
- `compatcheck --require` makes a missing `app.asar` a release failure instead
  of a silent skip.
- The integration subprocess adapter now models the provider's scrubbed-parent
  env merge/tombstones and tree kill, so the `PWD` tombstone and timeout tests
  are meaningful; the MSYS2 gcc test marks a skip instead of passing empty.

### Tests and docs

- **136 tests** (up from 111), including the new `tests/regression-0.2.8.test.mjs`
  and Node-side client lifecycle/store tests; `pnpm selftest` is async-aware and
  has 13 checks.
- Fresh DSH `0.2.2-rc.3` light/dark settings-row screenshots
  (`docs/images/settings-row-0.2.8-light.png`, `-dark.png`; removed in 0.3.1
  because the old screenshots contained account/workspace data); README/README.zh
  fact-checked (minimum DSH, rc.3 scope, test counts, screenshot provenance).
- AGENTS §6.1/§6.34 corrected for the non-existent child-agent skip and the
  fact that DSH records only plugin error messages (not `error.info`).
- DESIGN: sandboxPolicy is mandatory for replacement, verification wording no
  longer claims tests avoid `lib/`, and the module/verification tables were
  brought in line with the tree.

### Not covered

- npm provenance/attestation requires a CI identity; this release is published
  from the local authenticated npm session (no attestation).
- Real-machine HMR/namespace-withdrawal, Windows high-contrast mode, and a
  fresh native-open drop-down capture (the existing dark/light open-list
  captures are from 0.2.1; the tokens are unchanged and the closed controls are
  re-captured in 0.2.8).
- Git-profile/subagent/read-only/approval live runs on rc.3 were not repeated;
  the rc.1 evidence and the unit/integration suites cover them.

## 0.2.7 — 2026-11-14

DSH 0.2.2-rc.3 sync release. The plugin now mirrors the rc.3 shell error
model, preserves preparation failures, and raises its DSH floor to
`>=0.2.2-rc.3`. No client-visible change: the rc.3 client settings/slot
contracts are source-identical to rc.2.

### Changed

- **Argument errors (rc.3)**: the tool now reproduces the official
  `ToolArgsError` model experience: `invalid arguments: ` prefix,
  `missing required property "<key>"` and `"<key>" must be a string|number|boolean`
  violations in schema-walk order, joined with `; `, plus
  `name = "ToolArgsError"` / `code = "INVALID_ARGS"`. Empty
  command/description/timeout keep their official messages under the same
  prefix.
- **Composition errors (rc.3)**: a forced `run_in_background` without a job
  runtime now reports the official
  `background jobs unavailable: load @deepseek-ai/dsh-jobs and @deepseek-ai/dsh-tool-jobs`
  (`ToolContextUnavailableError` / `TOOL_CONTEXT_UNAVAILABLE`), and
  `sandbox_permissions` without an escalation-capable composition reports
  `SandboxEscalationError` / `SANDBOX_ESCALATION_UNAVAILABLE`.
- **Failure fidelity (rc.3)**: `processJob` keeps the original preparation
  error and exposes `failure()`; a foreground call whose job failed before
  publishing its process rethrows that error (`BashSpawnError`, cancellation)
  instead of a generic `new Error(view.detail)`.
- **Fail closed on session facts**: `workingDirectory.ensure` errors
  (`WORKING_DIRECTORY_*`) and `shellEnv.collect` errors
  (`SHELL_ENV_CONTRIBUTION_INVALID`) now fail the call instead of falling back
  to the recorded cwd or an empty environment. A `cancelled` escalation whose
  call signal aborted rethrows the cancellation, so the registry records
  `aborted` rather than a sandbox error.
- **Schema parity**: parameter `required` order is `["description","command"]`
  and the description label lists the official `npm install` example.
- **Error identities**: new `src/host/errors.ts` mirrors the rc.3
  `HarnessError` subclass names/codes on plain Errors. A third-party plugin
  cannot import `@deepseek-ai/dsh-error`, so DSH still does not record
  `error.info`; the visible message and name/code match.
- **Floor and contract check**: `engines.dsh` is `>=0.2.2-rc.3`;
  `compatcheck` now also asserts the rc.3 tool-bash messages, jobs
  (`JOB_*`), subprocess (`SUBPROCESS_SPAWN_*`), working-directory,
  shell-env and sandbox-escalation codes against the deployed bundles.

### Tests

- 111 tests (up from 97): argument error identity/order, schema order and
  examples, missing job runtime, escalation identities and cancelled-abort
  rethrow, job spawn-failure rethrow, workingDirectory/shellEnv fail-closed.
- Selftest 10/10; `compatcheck` passes against desktop runtime
  `0.2.2-rc.3` (floor `0.2.2-rc.3`) across 12 deployed bundles.
- Live on DSH `0.2.2-rc.3` (`gitbash-uitest` profile): `/api/dsh-gitbash/state`,
  a 40-tool catalog with `bash` and no `pwsh`, MSYS2 UCRT64 bash with
  `[compat: ...]` and `meta.cwd`, a background job, timeout promotion, and
  `Error: invalid arguments: invalid timeoutMs: expected a positive number, got 0`.
  See `docs/SMOKE.md`.

### Not covered

- The rc.3 settings row was not re-rendered in a browser; the client
  `configForms` / `slots` / locale sources are unchanged between rc.2 and
  rc.3, and the previous rc.1 UI evidence still applies.
- Git-profile live calls, subagents and the read-only/approval UI were not
  re-run on rc.3; they remain covered by the unit tests and the rc.1 smoke.

## 0.2.6 — 2026-11-06

Third audit release. No DSH contract change; hardens inherited shell state,
MSYS2 path inference, client row lifecycle and job/presenter diagnostics.

### Fixed

- **Inherited shell state**: `composeEnv` now tombstones `BASH_ENV`, `ENV`,
  `BASH_FUNC_*`, `SHELLOPTS`, `BASHOPTS`, `CDPATH`, `GLOBIGNORE`,
  `POSIXLY_CORRECT`, `BASH_COMPAT`, `BASH_XTRACEFD`, `PS4`, `PROMPT_COMMAND`
  and `IFS`. A host shell can no longer inject a startup script or exported
  function into every `bash -c`. Verified end-to-end by starting DSH with a
  hostile `BASH_ENV` and `BASH_FUNC_evil`; the child reported `BASH_ENV=UNSET`,
  `CLEAN`, `FUNC_GONE`, and no marker file was created.
- **MSYS2 environment-bin paths**: a manual `<root>\<env>\bin\bash.exe` now
  infers that environment when `msystem=auto`; an explicit mismatching
  `msystem` is rejected. Previously a UCRT64 binary could run with MINGW64's
  `MSYSTEM`/PATH.
- **Client row lifecycle**: the `whileServed` callback now returns the slot
  disposer (the official contract), and `seatRow` returns a release function
  owned by `ctx.effect`; the row unregisters when the namespace disappears and
  can be seated again. Late `inject` callbacks and form snapshots are guarded.
- **Stale candidates**: a successful `/state` with an empty `candidates` list
  now clears the old list instead of leaving uninstalled profiles in the Shell
  dropdown. `recommended` is cleared the same way.
- **Provider failure after spawn** is reported as a failed job with the provider
  message, not a bare `killed`; `BashExecution.failure` exposes it.
- **Presenter fallbacks**: background results are recognized from their
  acknowledgement text when the tool value is absent; promoted markers are
  recognized even when a DSH spill-policy footer follows them.
- **Getter/service hardening**: a throwing `shell.sandboxMode` getter cannot
  break tool creation; store snapshots/subscriptions and client late injection
  are guarded.
- **Single source**: `COMPAT_MODES` moved to `shared/protocol.ts`; the row
  renders its options from it. Dead `state.applied`/`agents` fields removed.

### Tests

- 97 tests (up from 95): inherited shell env clearing, MSYS2 env-bin inference
  and mismatch rejection, provider failure → failed outcome, background
  acknowledgement presenter fallback, promoted marker with spill footer.
- Live on DSH `0.2.2-rc.1`: real Chromium read-only refusal; approval allow/deny;
  workspace-write escalation labeling; 108,894-byte output spill with tail and
  truncation notice; live `job_kill`; `/tmp` workdir; hostile `BASH_ENV`
  clearing; final clean settings row (3 selects, no console errors). See
  `docs/SMOKE.md`.
- 0.2.4's 31/31 scenario + 15/15 UI checks and 0.2.5's 13/13 manual-path flow
  remain part of the evidence.

### Not covered

- The 0.2.2 restricted-token MSYS2 experiment was not re-run; DESIGN §2.1 is a
  source-level review.
- No local Cygwin installation; Cygwin paths are unit/logic-covered only.

## 0.2.5 — 2026-11-06

Second audit release. No DSH contract change; hardens path/UI/provider edges
found by a second pass over every source file and the client bundle.

### Fixed

- **Manual path vs. MSYS2 environment**: applying a changed manual path now
  writes `bashPath` + `msystem: auto` in one `configForms.mutate`. Previously a
  stale `UCRT64` value made a newly entered Git path invalid (and a stale
  `MINGW64` did the same for MSYS2). The MSYS2 environment control is disabled
  while the effective profile is Git.
- **Drive-relative `workdir`**: `C:foo` / `C:` are rejected. Node resolved them
  against the host's C: current directory, so the command could run somewhere
  other than the session workspace.
- **Cygwin + concrete `msystem`** is rejected with a clear problem instead of
  silently dropping the setting.
- **Presenter fallback**: a promoted result is recognized even when the
  external bridge does not receive the tool `value` (DSH 0.2.2's `ToolResult`
  has only `content`/`isError`/`meta`); a background result is recognized from
  `value.kind` or `run_in_background`. This avoids drawing a running job as an
  exit-0 terminal card.
- **Discovery probe isolation**: `bash --version` now runs with `env: {}`.
  Discovery can reach a `bash.exe` found on PATH; it must not receive the DSH
  host's credentials/tokens.
- **Provider/early-service robustness**: a throwing volatile config getter
  falls back to defaults; a throwing `ctx.get` in route registration or client
  plugin `apply` no longer breaks plugin load; duplicate slot injection after
  HMR is caught.

### Changed

- `pnpm test` / `pnpm selftest` now build first (`pretest`/`preselftest`), so
  tests can never pass against a stale `lib/`.
- `tsconfig` enables `noUnusedLocals` / `noUnusedParameters`; dead imports,
  `DEFAULT_CONFIG` and the unused duplicate test key are gone.
- Docs updated for the manual-path behavior, drive-relative `workdir`, probe
  environment and the second audit record.

### Tests

- 95 tests (up from 90): promoted/background presenter fallbacks, drive-relative
  `workdir`, Cygwin `msystem` rejection, throwing config getter, throwing
  `ctx.get`.
- Live on DSH `0.2.2-rc.1`: 13/13 real settings-page checks (Git → manual MSYS2
  → manual Git; disabled/enabled environment control), Git/MSYS2 discovery
  7/7 with the empty probe environment, direct/promote/signal/background API
  checks, and the new drive-relative rejection. See `docs/SMOKE.md`.

### Not covered

- `read-only` real-UI click and the escalation approval dialog remain
  unit-covered.
- The 0.2.2 restricted-token MSYS2 experiment was not re-run; DESIGN §2.1 is a
  source-level review.

## 0.2.4 — 2026-11-06

Audit release on top of the published `0.2.3`. No DSH contract drift; the
changes harden failure paths, remove duplicated constants, and make the
documentation match the implementation.

### Fixed

- **A composition without `ctx.sandboxPolicy` no longer installs a dead
  `bash`**: the replacement now requires `ctx.sandboxPolicy.resolve` (bash runs
  outside DSH's confinement, so this service is the only source of the session
  mode), keeps `pwsh` otherwise, and the settings row shows the missing
  capability. The previous build registered `bash` and failed on every call.
- **`bashPath` must be absolute**: a relative path is rejected instead of being
  resolved against the DSH host's current directory, which would silently
  change the selected profile when the host cwd changed.
- **Inherited `MSYSTEM` / `MSYS2_PATH_TYPE` are tombstoned**, like `PWD` and
  `OLDPWD`. A Cygwin profile can no longer inherit `MSYSTEM` from the host.
- **Client `/api` errors**: the carrier's 401/auth responses are plain text;
  the row now reads the body and reports the status plus a bounded excerpt
  instead of a `JSON.parse` exception.
- **`compatcheck` now also checks the replacement target** (`dsh-tool-pwsh`:
  `name: "pwsh"`, `tool:pwsh`, `getSectionOrder("TOOL_PWSH")`) so the plugin
  cannot silently stop hiding the tool it replaces.
- **Shell-neutral error text**: read-only/strict/spawn errors say “bash”, not
  “Git Bash”, because the same path serves MSYS2 and Cygwin.

### Changed

- **Single-source constants**: `MSYSTEMS`, `MSYSTEM_SETTINGS`, `FLAVOR_LABELS`
  and `stripMatchingQuotes` now live only in `src/shared/protocol.ts`; the host
  discovery/config and the client row/store reference them. The MSYS2
  environment order and the YAML quote handling can no longer drift between
  host and browser.
- **Dead code removed** (`renderJobRead`, `outcomeDetail`, `isForeground`,
  `approvalOf`, a host-side `profileLabel`) and the approval ingredients are
  built by the shared `approvalFor` helper.
- **Docs corrected**: the fail-closed behavior when `sandboxPolicy` is missing,
  the escalation advertisement conditions, the synthetic timeout text
  (`[exit status unavailable]`), the Git/`msystem` mismatch rule, the full
  MSYS2 preference order, and the integration-test scope (real SIGTERM/SIGKILL,
  outside-workspace write, optional gcc; job mocks are unit tests).

### Tests

- 90 tests (up from 82): missing-`sandboxPolicy` replacement/capability,
  read-only escalation, foreground-with-jobs settlement, Cygwin environment
  tombstones, absolute `bashPath`, real SIGKILL, outside-workspace write and
  the optional MSYS2 toolchain check.
- Live audit on DSH `0.2.2-rc.1` (independent profile): 31/31 API/scenario
  checks (Git/MSYS2, promote, background + `job_output`, signal, relative
  workdir, subagent) and 15/15 settings-page checks (clean load, MSYS2 switch,
  strict round-trip, advanced diagnostics, no console/network errors). Strict
  refusal was also exercised from a real session. See `docs/SMOKE.md`.
- The published npm artifact (`@riverzh/dsh-gitbash@0.2.4`, the `latest` tag) was
  installed into a clean profile and exercised once: `/state` reported a
  supported Git deployment and the model ran a real `bash` call (`NPM_024_OK`,
  `MSYSTEM=MINGW64`).

### Not covered

- The Windows ACL sandbox experiment (“MSYS2 under the restricted token”) was
  not re-run on 0.2.2; the source-level review in `docs/DESIGN.md` §2.1 stands.
- `read-only` and the escalation approval dialog remain unit-covered rather
  than clicked through the real UI.

## 0.2.3 — 2026-11-06

DSH 0.2.2 synchronization. Baseline moves to desktop runtime `0.2.2-rc.1`
(source checkout `dsh-v0.2.2-rc.1`); the plugin now requires DSH `>=0.2.2-0`.

### Changed

- **Promoted result text** follows the official 0.2.2 renderer: a foreground
  call that moves to the background ends at
  `[still running after <t>ms; moved to background job <id>]`. The old
  “The command keeps running…” hand-off sentence is gone because DSH 0.2.2
  moved that guidance into the `tool:jobs` prompt section.
- `engines.dsh` is `>=0.2.2-0` and `engines.node` is `>=24.9.0`, matching the
  DSH 0.2.2 workspace floor; `@deepseek-ai/schemastery` is `~3.19.0`.
- `package.json.dsh.bundle.platforms` is `["win32"]`: DSH 0.2.2 rejects or
  skips the bundle on non-Windows Hosts before reading `cordis.patch.yml`
  (the patch gate remains as the second line of defence).

### Added

- Escalation approval text now covers all eight DSH 0.2.2 locales
  (`en`, `zh`, `ja`, `es`, `fr`, `de`, `ru`, `pt`) with the official strings;
  previously only `en`/`zh` were supplied and every other UI language fell
  back to English.
- `compatcheck` reads the deployed `dsh/package.json`, enforces the floor from
  this package's `engines.dsh`, and checks Host **and Client** bundles
  (`tool-bash`, `agent`, `system-prompt`, `tools`, `sandbox`,
  `client-ui-settings`, `client-ui-settings-general`), including the new
  promoted template and all eight escalation locale strings.
- Packaging tests for the 0.2.2 manifest fields (`dsh.bundle.platforms`,
  engine floors, patch platform gate, client entry points).
- Real-machine smoke on DSH `0.2.2-rc.1`: Git and MSYS2 direct calls, a
  promoted call (new text), background job + `job_output`, a continuable
  subagent, and the real settings row (UI switch to MSYS2 UCRT64) — recorded
  in `docs/SMOKE.md` with a fresh screenshot.

### Tests

- 82 tests (up from 75): promote-without-guidance, compat-note placement,
  eight-locale escalation text, and the packaging contract.

### Not covered

- The Windows ACL sandbox still uses `DISABLE_MAX_PRIVILEGE |
  WRITE_RESTRICTED` in 0.2.2 (only `LUA_TOKEN` was dropped); the
  “MSYS2 cannot start confined” conclusion is re-checked at source level, not
  re-run on 0.2.2. The compatibility-mode security model is unchanged.
- `read-only` / `strict` real-UI refusal and the approval dialog remain
  unit-covered, as in 0.2.2.

## 0.2.2 — 2026-10-18

### Fixed

- **Settings dropdown contrast**: the native Shell, Compatibility and
  MSYS2-environment `<select>` popups rendered a white list with the dark
  theme's white text (white-on-white). The row now paints both the control and
  every `<option>` with DSH surface/text/border tokens, falling back to
  `Canvas`/`CanvasText`; the closed control and the open list are verified in
  both light and dark themes.
- **Windows signal exits**: MSYS2/Git Bash encode death-by-signal as
  `signalNumber << 8` in the Windows exit code (`kill -TERM $$` → 3840,
  `kill -KILL $$` → 2304), while Node reports `signal: null` on Windows. The
  executor normalizes that encoding, so a foreground result now ends with
  `[killed by signal: SIGTERM]` and a background job settles as
  `killed, signal: SIGTERM` instead of `[exit code: 3840]` / `completed`.
  Normal bash exits are masked to 0..255; non-multiples of 256 (for example
  `0xC0000005`) stay exit codes.
- **Stale `PWD`/`OLDPWD`**: the host process can export a Windows `PWD`
  (`D:\work`). Bash trusts it when it matches the cwd and then reports a
  Windows-form `$PWD`, so `pwd` returned `D:/...` in an MSYS2 session. The
  composed child environment now carries explicit `undefined` tombstones for
  both variables; bash derives the POSIX path from the real cwd.
- Tests: 75 (up from 69), including a real Git Bash signal regression, a
  Windows-PWD/`$PWD` regression, fake-provider normalization cases, and a
  client-bundle theme-token guard.

### Changed

- Version `0.2.2`; README/README.zh install pins, settings screenshots for both
  themes, and `docs/SMOKE.md` evidence.

## 0.2.1 — 2026-10-18

Audit-fix release. The package is now licensed under **GPL-3.0-only** (was
MIT), and the confirmed defects from the code audit are fixed.

### Fixed

- **Fail-closed sandbox policy**: an invalid/undefined `ctx.sandboxPolicy.resolve`
  result no longer falls through to `danger-full-access`; bash refuses to run
  without a known `read-only` / `workspace-write` / `danger-full-access` mode.
- **Invalid `compat` values** no longer silently degrade to `auto`; an unknown
  non-empty string is treated as `strict` (typos stay safe).
- **MSYS2/Git root derivation**: `ucrt64`, `clang64`, `clangarm64`, `mingw64`,
  `mingw32` and `usr\bin` `git.exe`/`bash.exe` layouts now derive the install
  root correctly instead of the environment directory.
- **Background startup failures**: an MSYS2 fatal startup signature is detected
  in the executor outcome, so background jobs report `failed` instead of
  `completed, exit code: 0`; foreground and job results agree.
- **Job registry errors**: `registry.wait` failures stay real errors (only an
  actual abort becomes `AbortError`); `registry.kill`/`remove` failures are
  best-effort and no longer mask the original cause.
- **PATH isolation**: MSYS2/Cygwin/Git static guards now match install roots on
  any drive, not only `C:`.
- **Settings diagnostics**: `/api/dsh-gitbash/state` now returns `problem` when
  the configured path is unusable; the row shows it instead of only “no path”.
- **Settings writes**: path + `msystem` are written through one atomic
  `configForms.mutate`; a successful refresh clears stale errors; `start()`
  resets its disposed flag for React StrictMode.
- **Quoted paths**: single/double quotes are stripped consistently in settings,
  discovery, validation and `workdir`.
- **Null exit**: no more `[exit code: null]`; an unavailable status is rendered
  as `[exit status unavailable]`.
- **Startup false positives**: startup signatures are only classified when
  stdout is empty, so a legitimate command printing the phrase is not failed.
- **Cancellation**: the spawn abort controller is aborted together with
  `terminate()`; a provider rejection caused by that abort is not reclassified
  as a spawn error.
- Integration tests no longer hardcode `D:\GitHub\dsh-gitbash-new`.

### Changed

- Version `0.2.1`; npm package name remains `@riverzh/dsh-gitbash`.
- License: MIT → **GPL-3.0-only**; `LICENSE` replaced with the GNU GPL v3 text.
- README/README.zh.md: npm install section and GPL wording.
- 69 tests (up from 59): policy fail-closed, background startup, registry
  errors, cross-drive PATH, state problem, quoted paths, null exit, startup
  false positive and abort-signal regressions.

## 0.2.0 — 2026-10-18

First public release, published as `@riverzh/dsh-gitbash`. `0.1.0` was the internal implementation baseline; the
following is what is new in the published package.

### Added

- Compact settings row (`settings.general.item`): a Shell selector fed by
  cached profiles (`Auto` / Git / each MSYS2 environment), a compatibility
  switch, a one-line safety warning, and a folded **Advanced & diagnostics**
  section for manual path, test, environment and status.
- `/api/dsh-gitbash/state` now returns cached `candidates` and `recommended`,
  so opening Settings does not wait for a scan. **Refresh** still probes
  `bash --version`.
- Real-machine verification on DSH `0.2.1-rc.2`: Git for Windows and MSYS2
  UCRT64 each exercised through direct bash, background jobs
  (`job/registered` / `job/settled`, `job_output`) and subagents (child bash,
  parent notification), plus the Web UI settings switch and native
  background/subagent cards. Screenshots live in `docs/images/`.
- Bilingual manuals: `README.md` (English) and `README.zh.md` (简体中文),
  both covering installation, security, the bash/job/subagent contract,
  Git/MSYS2 profiles, settings, cookbook, troubleshooting and development.
- Unit coverage for the `/api` routes and for Git `bin` → `usr\bin`
  canonicalization; total suite is 59 tests.

### Fixed

- **Git `bin\bash.exe` reset `MSYSTEM`**: the launcher re-derived the
  environment from the installation (Git 2.56 → UCRT64), overriding the
  requested `MINGW64`. `profileFromPath` now normalizes Git's `bin\bash.exe`
  to `usr\bin\bash.exe`; a Git session reports `MSYSTEM=MINGW64`.
- The compatibility notice is now shell-neutral:
  `[compat: bash runs outside the DSH file sandbox (...)]` instead of naming
  only Git Bash (MSYS2 uses the same path).

### Changed

- Node engine aligned with DSH 0.2.1:
  `^22.19.0 || >=24.0.0`.
- Repository metadata and documented GitHub install command use
  `riverzhou/dsh-gitbash-new`.
- `files` includes `README.zh.md`, so npm packages ship both manuals.

### Security

- Documented and enforced the Windows sandbox/MSYS2 incompatibility: bash is
  never silently confined. `compat: auto` runs bash unconfined under
  `workspace-write` with a result note; `read-only` refuses; `strict` allows
  only `danger-full-access`. File tools remain sandboxed.

## 0.1.0 — 2026-10-18

Internal implementation baseline (not published to npm).

### Added

- Per-agent replacement of the preset `pwsh` tool with a `bash` tool, scoped to
  `agent/created`; `tool:pwsh` prompt section shadowed and a Windows-specific
  safety section added.
- Git for Windows, MSYS2 (UCRT64 / MINGW64 / CLANG64 / CLANGARM64 / MINGW32 /
  MSYS) and best-effort Cygwin profiles, with WSL hard exclusion, registry /
  known-root / `where` / PATH discovery, and version probing.
- Profile-specific environment composition: `MSYSTEM`, PATH isolation between
  Git/MSYS2, `NO_COLOR` / `TERM=dumb` / pager overrides, `DSH_*` pass-through.
- Official `tool-bash`-shaped tool contract: `description` / `command` /
  `timeoutMs` / `workdir` / `run_in_background` / `sandbox_permissions` /
  `justification`; closed `oneOf` output schema; marker-compatible rendering;
  `presentationMeta.cwd`; terminal/generic card presenters.
- Background jobs through `ctx.jobs`, foreground-as-job, timeout promotion and
  one consuming read on promotion.
- Official escalation semantics (`workspace-write` / `danger-full-access`),
  approval routing, and the compatibility-mode security model.
- Initial settings row (`settings.general.item`) with path field, auto
  discovery, MSYS2 environment selection, compatibility mode, test action and
  `/api/dsh-gitbash/{state,discover,validate}` routes.
- Diagnostics at `%TEMP%\dsh-gitbash.log`; unit, executor, replacement, tool
  and real Git/MSYS2 integration tests; `selftest` and `compatcheck` scripts.

### Security

- Documented the Windows sandbox/MSYS2 incompatibility and the explicit
  compatibility-mode policy; no silent permission widening.
