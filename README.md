# dsh-gitbash

**English** | [简体中文](README.zh.md)

A Windows terminal bridge for **DeepSeek Harness (DSH)**. It replaces the
model-facing `pwsh` tool with a real `bash` tool, with selectable **Git for
Windows** and **MSYS2** profiles, while keeping the official terminal-tool
behaviour: working directory, background jobs, timeout promotion, permission
escalation, terminal cards, PTC and `meta.cwd`.

This is the complete user manual and reference. It covers installation, daily
usage, the security model, settings, troubleshooting and development.

> **DSH 0.4.0-rc.2 baseline (`^0.4.0-rc.2`), plugin 0.5.1.** Windows 10/11 only.
> The plugin registers one plugin-scope `bash` tool with tool-owned guidance and
> reconciles each agent's visible tool surface: terminal presets hide `pwsh`;
> presets without a terminal explicitly deny the inherited `bash`. Preset
> switches, settings changes and pending agents re-sync automatically.

---

## Contents

- [What you get](#what-you-get)
- [Requirements](#requirements)
- [Install](#install)
- [Quick start](#quick-start)
- [Security model (read this first)](#security-model-read-this-first)
- [Using the bash tool](#using-the-bash-tool)
- [Shell profiles](#shell-profiles)
- [Settings](#settings)
- [Cookbook](#cookbook)
- [Troubleshooting](#troubleshooting)
- [Diagnostics](#diagnostics)
- [Compatibility and upgrades](#compatibility-and-upgrades)
- [Development](#development)
- [Limitations and non-goals](#limitations-and-non-goals)
- [License](#license)

---

## What you get

- **One `bash`, scoped to terminal presets**: a single plugin-scope registration
  with `ctx.tools`-owned guidance replaces pwsh where the preset actually
  offered `pwsh` (or PTC `run_code`). Those agents get
  `tools.restrict({ deny: ['pwsh'] })` and a retired prompt shadow. A preset
  with no terminal tool — the built-in `chat` or a custom Web-only preset —
  gets `restrict({ deny: ['bash'] })`, so the global tool never widens its
  policy. Preset, parent and subagent allow/deny filters still apply because
  bash is inherited. `agent-preset/selected` re-evaluates a changed preset,
  pending agents retry after settings/discovery changes, and live agents are
  reconciled when the plugin is enabled.
- **Two shell families, one selector**: Git for Windows (default priority) or
  MSYS2 (`UCRT64`, `MINGW64`, `CLANG64`, `CLANGARM64`, `MINGW32`, `MSYS`).
  Discovery reads the registry, `where.exe`, PATH and the usual install roots,
  validates the candidate with `bash --version`, and never proposes WSL's
  `bash.exe`.
- **Official DSH tool contract**: `description`, `command`, `timeoutMs`,
  `workdir`, `run_in_background`, `sandbox_permissions` / `justification`, POSIX
  and Windows-form workdirs, the same `[exit code: N]`, `[stderr]` and
  truncation spill markers, and `meta.cwd` for the terminal card. The model
  schema keeps `description` required, while execution/replay accepts its
  omission as DSH does. Repeated or weaker sandbox modes are no-ops;
  unadvertised escalation fields are `ToolArgsError`.
- **Background work**: `run_in_background` returns a job id; collect with
  `job_output`, stop with `job_kill`, and a foreground call past its deadline is
  promoted to a job instead of being killed. On DSH 0.4 a foreground job starts
  as an attached, hidden job and is detached into the visible roster when it is
  promoted; `job_list` does not show an ordinary foreground call while it runs.
- **Isolation instead of improvisation**: PATH entries from the other bash
  family are filtered out, `MSYSTEM` matches the selected profile, and Git's
  `bin\bash.exe` launcher is canonicalized to `usr\bin\bash.exe`, so the
  environment the plugin composes is the one that actually runs.
- **Windows-specific correctness**: the `signalNumber << 8` exit encoding
  becomes `[killed by signal: SIGTERM]`, and inherited Windows `PWD` /
  `OLDPWD` are tombstoned so `pwd` stays POSIX.
- **Windows shell paths everywhere**: `/d/...`, `/cygdrive/d/...`, `D/...`,
  `D:\...` and `<...>`-wrapped paths with spaces now mean the same file in
  Assistant Markdown (images/file cards/previews/context menus), the bash
  `workdir`, DSH file and workspace-file APIs, `/api/file`, and the Host
  compatibility layer for older chat surfaces and file tools. The single Host
  filesystem adapter normalizes the raw `ctx.fs` path methods; no client UI
  slot wrapper is needed, so the original renderer and React tree are
  untouched. POSIX paths are unchanged and no assistant prompt convention is
  required.
- **Native DSH display**: terminal cards, the Session panel, job cards and
  subagent cards are rendered by DSH
  itself — the plugin registers a `bash` tool with `meta.cwd` and one Host
  filesystem path adapter, it does not draw its own chat UI.
- **A compact settings row** with automatic discovery, an instant profile
  selector, compatibility mode, one-line warning and folded diagnostics.
- **Explicit security**: never silently widens permissions. `workspace-write`
  runs bash unconfined and labels the result with `[compat: ...]`, `read-only`
  refuses, and `strict` allows only `danger-full-access`. See
  [Security model](#security-model-read-this-first).
- **Verified on DSH 0.4.0-rc.2, plugin 0.5.1**: 205 unit/integration tests
  (including real `ToolsService` restriction and dynamic-schema contracts, a
  real React 19 render, apply wiring, job detach/PTC parent-token coverage and
  environment-scrub canaries), `selftest` 14 checks, and compatcheck against
  DSH 0.4.0-rc.2 (17 contract groups). An isolated DSH 0.4.0-rc.2 profile
  installed the packed 0.5.1 tarball, ran a real bash call, and produced the six
  current settings screenshots; the upgraded desktop profile earlier
  hot-reloaded 0.5.0 with a live bash call in that same process. Earlier
  isolated 0.3.x profile, Git/MSYS2 and Chromium evidence remains in
  [docs/SMOKE.md](docs/SMOKE.md).

---

## Requirements

| Item | Requirement |
|---|---|
| DSH | `^0.4.0-rc.2` (tested on desktop runtime `0.4.0-rc.2`) |
| Windows | Windows 10/11, x64; MSYS2 arm64 environments are also supported |
| bash provider | Git for Windows and/or MSYS2 |
| Node.js | `^24.22.3 \|\| >=26.13.1`, development/build only (the DSH 0.4.0 floor; DSH Desktop bundles v24.22.3) |
| Optional | Cygwin, best-effort and not recommended |

- Git Bash and MSYS2 both use the MSYS2 runtime. That runtime cannot start
  inside DSH's Windows ACL sandbox; this is an OS constraint, not a plugin bug
  (evidence in [docs/DESIGN.md](docs/DESIGN.md)).
- WSL's `bash.exe` is intentionally excluded. WSL is not Git Bash and does not
  fit this profile/environment model.

---

## Install

### Use the CLI that ships with DSH Desktop

Do **not** use an old global npm `dsh` (for example `0.1.7`); it does not know
the DSH 0.4 plugin/profile contract. Use the CLI under the desktop install:

```bat
set "DSH_CLI=%LOCALAPPDATA%\Programs\DeepSeek Harness\resources\runtime\cli\bin\dsh.cmd"
%DSH_CLI% --version
:: expect 0.4.0-rc.2 or newer within 0.4.x
```

Fully quit DSH Desktop before changing a profile.

### From a local checkout (development)

```bat
%DSH_CLI% plugin --profile desktop add link:D:/GitHub/dsh-gitbash-new
```

Reopen DSH, then hard-refresh the Web UI (`Ctrl+Shift+R`).

### From GitHub (after publishing)

```bat
%DSH_CLI% plugin --profile desktop add github:riverzhou/dsh-gitbash-new
```

### From npm (published)

```bat
%DSH_CLI% plugin --profile desktop add @riverzh/dsh-gitbash@0.5.1
```

Use `@riverzh/dsh-gitbash@latest` for the newest release.

### Upgrade

Use the same CLI, restart DSH, hard-refresh:

```bat
%DSH_CLI% plugin --profile desktop remove @riverzh/dsh-gitbash
%DSH_CLI% plugin --profile desktop add link:D:/GitHub/dsh-gitbash-new
```

For a released version, replace `link:...` with `@riverzh/dsh-gitbash@<version>`.

### Uninstall

```bat
%DSH_CLI% plugin --profile desktop remove @riverzh/dsh-gitbash
```

Restart DSH. The settings row disappears with the plugin. A `dsh-gitbash`
entry left in the profile's `cordis.patch.yml` is inert and can be deleted
manually.

### Do not run two “bash instead of pwsh” plugins

`dsh-tweaks`' `git-bash-terminal-tool` also hides `pwsh` and registers `bash`.
If it is already installed, remove or disable it first:

```bat
%DSH_CLI% plugin --profile desktop remove dsh-tweaks-git-bash-terminal-tool
```

When both are present they compete for the same model-visible `bash` name and
`pwsh` restriction; remove one instead of relying on load order. Check
`%TEMP%\dsh-gitbash.log` for the plugin's `replace:` lines if needed.

---

## Quick start

1. Install and restart DSH.
2. Open **Settings → General → Terminal tool (Git Bash / MSYS2)**.
3. Leave **Shell** at **Auto (recommended)**, or pick a specific Git/MSYS2
   profile.
4. Keep **Compat** at **Compatibility (recommended)** unless you
   want strict mode.
5. Start a session (or use an existing one after the plugin reload) and ask the
   model to run something:
   *“Use bash to print the shell, cwd and Git status.”*
6. Confirm the model calls `bash` (not `pwsh`) and the result carries the
   expected cwd.

The settings row on DSH `0.4.0-rc.2` with plugin 0.5.1, captured from an
isolated profile in real headless Chromium (2026-12-30). Each image is cropped
to the settings dialog (including its own left navigation); it contains no
conversation sidebar, account name, phone number or workspace list. The
Chinese README shows the Chinese UI; these are the English UI captures:

![Settings row, light theme, English](docs/images/settings-row-0.5.1-en-light.png)
![Settings row, dark theme, English](docs/images/settings-row-0.5.1-en-dark.png)
![Advanced and diagnostics expanded, English](docs/images/settings-row-0.5.1-en-advanced.png)

The Shell, Compatibility and MSYS2-environment controls use the current DSH
label/surface tokens (`--dsw-alias-label-primary`, `--dsw-alias-bg-layer-1/2`,
`--dsw-alias-border-l2`, `--dsw-alias-state-error-primary`). The matched
Chinese captures are `docs/images/settings-row-0.5.1-zh-{light,dark,advanced}.png`.
All 12 earlier screenshots (8 with account/workspace data and 4 outdated UI
captures, including one 0.3.0 capture) were removed from the current tree and
the current package; the historical smoke paragraphs remain. Older commits,
old tags and already-published historical npm tarballs still contain them (no
history rewrite or unpublish was done).

---

## Security model (read this first)

The MSYS2 runtime cannot start under DSH's Windows ACL sandbox: restricted
tokens break its named shared memory, signal pipe and `BaseNamedObjects`. Adding
the user SID defeats write confinement; lowering to Low integrity breaks
`BaseNamedObjects` again. There is no configuration in which Git Bash both runs
and stays inside that sandbox.

The plugin therefore makes the trade-off **explicit**:

| Session permission | `compat: auto` (default) | `compat: strict` |
|---|---|---|
| `danger-full-access` | bash runs normally | bash runs normally |
| `workspace-write` | bash runs **outside the file sandbox**, result carries `[compat: ...]` | **refused** |
| `read-only` | **refused** | **refused** |

- **File tools remain sandboxed** by DSH. Only the bash process is unconfined.
- Under `workspace-write` + `auto`, bash can write outside the workspace. Treat
  paths outside the workspace as read-only unless the user explicitly asks
  otherwise.
- The plugin never silently widens permissions. The warning is always in the
  settings row, the tool description and the system prompt; every unconfined
  result under `workspace-write` also carries the `[compat: ...]` note.
  (`danger-full-access` is already the unconfined mode, so it reports
  `sandbox.mode=danger-full-access` but adds no compatibility tail note.)
- `read-only` deliberately refuses rather than breaking the read-only promise.
- `strict` is for security-sensitive users: bash is available only under
  `danger-full-access`.
- A blocked call can be retried with `sandbox_permissions` plus a one-sentence
  `justification`; DSH asks the user for approval, and the wider mode applies to
  that call only.

---

## Using the bash tool

### Parameters

| Parameter | Type | Required | Notes |
|---|---|---|---|
| `description` | string | yes in the model schema | Clear 5–10 word description shown in the UI; execution/replay also accepts omission, matching the official `tool-bash` |
| `command` | string | yes | Executed as `bash -c '<command>'`; use POSIX syntax |
| `timeoutMs` | number | no | Positive; resolved by the mounted `ctx.shell` executor (defaults `120000`, cap `600000`) |
| `workdir` | string | no | Working directory; relative paths resolve against the session cwd |
| `run_in_background` | boolean | no | Return a job id immediately; no timeout applies |
| `sandbox_permissions` | `workspace-write` \| `danger-full-access` | no | Request a wider mode when the session policy blocks the command |
| `justification` | string | with escalation | One sentence for the user explaining why this command needs wider access |

`run_in_background` and `sandbox_permissions` are feature-detected from the
composed job/shell services. The standard web preset makes both available; a
minimal composition may expose only the basic parameters. The plugin follows
`ctx.shell.resolve()` for timeout/output budgets and `ctx.jobs` reports an
`exitCode` on completed jobs (a non-zero command exit is still a completed job).

The tool runs a **fresh shell for every call**; it is `bash -c`, not a persistent
PTY. Use `workdir` rather than `cd`.

### Result format

- stdout is returned as-is; stderr is appended under a `[stderr]` header.
- An empty result is `(no output)`.
- A non-zero exit adds `[exit code: N]` as the last line; a signal adds
  `[killed by signal: X]`. A successful foreground result usually has no exit
  marker; the terminal card shows the exit status pill.
- A timeout that kills the call adds `[timed out after Nms]`.
- A timeout that promotes the call adds
  `[still running after Nms; moved to background job <id>]`.
- Large output is truncated to the tail (64,000 bytes per stream by default)
  with `[output truncated; full output: <file>]`; the full output is spilled to
  a file (up to 64 MiB).
- The compatibility notice is
  `[compat: bash runs outside the DSH file sandbox (session mode workspace-write)]`.
  It is a deployment notice, **not** command stderr.
- A background start returns `started background job <id>` and no stdout; read
  it later with `job_output`.

`tool/result.meta.cwd` is the **Windows absolute path** actually used. Inside
bash, `pwd` is the MSYS POSIX form (for example `/d/project`).

### Working directory and paths

- No `workdir`: uses DSH's current session working directory.
- Relative `workdir`: resolved against the session cwd.
- Windows absolute paths (`C:\...`) and POSIX drive paths (`/c/...`, `/d/...`)
  are accepted; `/tmp` maps to the Windows temp directory.
- Other POSIX absolute paths (for example `/home/...`) are refused rather than
  guessed, because the Windows mapping is ambiguous. Drive-relative forms such
  as `C:foo` or `C:` are refused too; use `C:\...` or a relative path.
- UNC/device paths such as `\\server\share`, `\\?\...` and `//server/share`
  are refused for explicit `workdir` values (model-supplied paths must not
  block the host on synchronous network I/O). Directory checks are async and
  honor cancellation; an explicit path is still a local drive path or relative.
- Prefer POSIX paths inside commands; use `$VAR` and `${VAR:?}` instead of
  PowerShell syntax.

### Background jobs

- `run_in_background: true` returns a job id and continues the turn.
- Use `job_output` (with `wait: true` to block) and `job_kill` to collect or
  stop it. These are DSH's built-in job tools; the plugin registers the job as
  kind `bash`.
- The DSH Session panel / job cards show background work; the plugin does not
  draw its own cards.
- Background jobs have **no timeout**; stop them explicitly.

### Timeouts and promotion

- A normal foreground call is bounded by `timeoutMs` (default 120 s, cap 10 min).
- When the job service is available, a foreground timeout **promotes** the
  call to a background job instead of killing it; the result says so and gives
  the job id.
- If the job service is unavailable, the call is killed at the deadline and
  reported as timed out.

### Permission escalation

If the session policy blocks a command, retry with the narrowest wider mode and
a justification:

```text
sandbox_permissions: "workspace-write"   (or "danger-full-access")
justification: "Need to write the build cache under <path> because ..."
```

DSH asks the user for a strictly wider mode. Approval applies to that one call.
Requests for the current mode or a weaker mode keep the effective mode without
asking; on DSH an escalation field the composition does not advertise is a
`ToolArgsError` (`invalid arguments: ...`). In `compat: strict`,
`workspace-write` is refused by this plugin, so escalation must target
`danger-full-access`.

### Subagents, PTC and the UI

- A DSH subagent inherits the parent's tool layer. The plugin registers `bash`
  once on its plugin scope and uses `tools.register`'s tool-owned guidance, so
  parent/preset/subagent `tools.restrict({ allow/deny })` filters can hide or
  keep bash. It never registers a fresh agent-local bash that would bypass
  those filters. The plugin checks the agent's visible tool names before
  replacing: it hides `pwsh` (and retires its prompt) only when `pwsh` or PTC
  `run_code` was present. A terminal-less preset such as the built-in `chat`
  gets an explicit `deny:['bash']`; switching presets re-runs that decision.
- The child runs its own bash calls in its own session; the parent receives a
  subagent card/notice; DSH lists subagents in the **Session panel**. Use
  **View subagent** there to inspect the child conversation.
- PTC (`run_code`) sees the same `bash` tool; the plugin supplies presenters and
  `presentationMeta.cwd`. The Web UI derives terminal cards from the tool name,
  arguments, result markers and `meta.cwd`.

---

## Shell profiles

A profile is more than a `bash.exe` path; it carries the flavour, install root,
MSYS2 environment and PATH rules.

| Flavour | Selector label | `MSYSTEM` | bash path |
|---|---|---|---|
| Git for Windows | `Git for Windows` | always `MINGW64` | `<root>\usr\bin\bash.exe` |
| MSYS2 | `MSYS2 UCRT64`, `MSYS2 MINGW64`, … | the selected environment | `<root>\usr\bin\bash.exe` |
| Cygwin | `Cygwin` (experimental) | unset | `<root>\bin\bash.exe` |

- **Auto** prefers Git for Windows; without Git it picks the best installed
  MSYS2 environment (`UCRT64` first, then `MINGW64`, `CLANG64`, `CLANGARM64`,
  `MINGW32`, `MSYS`).
- Git for Windows has exactly one profile. MSYS2 has one profile **per
  installed environment**; all share the same `usr\bin\bash.exe`, so
  `bashPath` alone cannot distinguish them — `msystem` is persisted too.
- `MSYS2` environments must exist (`<root>\ucrt64\bin`, etc.). A missing
  environment makes that profile invalid rather than silently falling back.

### Git `bin\bash.exe` is canonicalized

Git for Windows ships two entry points:

- `bin\bash.exe` is a **launcher**. It resets `MSYSTEM` and PATH from the
  installation (Git 2.56 uses UCRT64), overriding the requested environment.
- `usr\bin\bash.exe` is the runtime and honours the environment we compose.

If you enter `<root>\bin\bash.exe`, the plugin normalizes the profile to
`<root>\usr\bin\bash.exe`. The effective path is shown in the settings row.
This was a real-machine bug: before normalization, a Git profile reported
`MSYSTEM=UCRT64`; after it, `MSYSTEM=MINGW64`.

### Environment isolation

| Profile | `MSYSTEM` | PATH prefix (before inherited PATH) |
|---|---|---|
| Git | `MINGW64` | `<root>\bin`, `<root>\usr\bin`, existing `<root>\ucrt64\bin` / `mingw64\bin` / `mingw32\bin` |
| MSYS2 | selected | `<environmentRoot>\bin`, `<root>\usr\bin`, `<root>\usr\local\bin` |
| Cygwin | unset | `<root>\bin` |

- Common overrides: `NO_COLOR=1`, `TERM=dumb`, `PAGER=cat`, `GIT_PAGER=cat`,
  `CHERE_INVOKING=1`.
- MSYS2 also gets `MSYS2_PATH_TYPE=inherit`.
- The other family's roots are filtered out. A Git session does not inherit
  `C:\msys64\usr\bin`; an MSYS2 session does not inherit Git's `usr\bin`.
- Inherited shell startup/function state is cleared (`BASH_ENV`, `ENV`,
  `BASH_FUNC_*`, `SHELLOPTS`, `BASHOPTS`, `CDPATH`, `GLOBIGNORE`,
  `POSIXLY_CORRECT`, `PS4`, `IFS`, …). A host shell cannot inject a startup
  script or exported function into every `bash -c`.
- An explicit MSYS2 environment `bin\bash.exe` path (for example
  `<root>\mingw64\bin\bash.exe`) infers `MINGW64` when `msystem=auto`; with an
  explicit mismatching `msystem` it is rejected instead of mixing the binary
  with another environment's `MSYSTEM`/PATH.
- `DSH_*` facts are merged last, so they win. `HOME`, `TMP`, `TEMP` and `LANG`
  are not overridden.

### Discovery order

The scanner **collects** install roots in this order: the configured
`bashPath` root → Git registry `InstallPath` (`HKLM` / `HKCU`) → `where git`
(derive the root from `git.exe`) → `where bash` → known roots (Git:
Program Files, LocalAppData, `C:\Git`, `D:\Git`; MSYS2: `C:\msys64`,
`D:\msys64`, LocalAppData, `C:\msys32`; Cygwin: `C:\cygwin64`, `C:\cygwin`) →
`bash.exe` / `git.exe` on `PATH`.

The final candidate list is **sorted separately** (not in collection order):
Git first, then MSYS2 environments UCRT64 → MINGW64 → CLANG64 → CLANGARM64 →
MINGW32 → MSYS, then Cygwin; within one flavour/environment valid profiles
before invalid ones, then by path. The recommendation is the first valid
candidate in that order. An explicitly configured `bashPath` stays highest
priority; if it is invalid the row reports the error instead of silently
falling back to a discovered profile.

WSL is excluded: `System32\bash.exe`, `Sysnative`, `WindowsApps`, `\\wsl$`
and `wsl.exe` are never candidates. Version probing runs only on **Refresh** or
**Test**, not when the settings page opens; the selector uses cached profiles.

---

## Settings

Open **Settings → General → Terminal tool (Git Bash / MSYS2)**. The default view
is intentionally small:

- **Shell** — `Auto (recommended)`, Git for Windows, or a specific MSYS2
  environment. Selecting an entry writes both the path and `msystem`.
- **Refresh** — rescans roots and probes `bash --version` for versions/badges.
- **Compat** — compatibility mode or strict mode; the one-line red
  warning explains the current trade-off.
- **Advanced & diagnostics** — manual path, **Use this path**, **Reset to auto**,
  **Test**, MSYS2 environment, and platform / sandbox capability / background jobs /
  last replacement. Applying a changed manual path resets `msystem` to `auto`
  in the same write, so a Git path is never validated against a stale MSYS2
  environment (and vice versa); the MSYS2 environment control is disabled while
  the effective profile is Git.

The badge at the top right shows the **effective** profile (which may differ
from a manually entered path after Git canonicalization).

### What is stored, and when it applies

Configuration is stored in the profile's `cordis.patch.yml`:

```yaml
- id: dsh-gitbash
  config:
    bashPath: 'C:\Program Files\Git\usr\bin\bash.exe'
    msystem: MINGW64
    compat: auto
```

- `bashPath: ''` means auto.
- `msystem` is `auto` or a concrete MSYS2 environment. A Git profile accepts
  only `auto` / `MINGW64`; any other value is reported as an invalid profile
  instead of being silently ignored.
- `compat` is `auto` or `strict`.
- Settings are read for every tool call: a save applies to subsequent bash
  calls in existing and new sessions. The profile/compatibility also follows
  changes made by editing the form; no session restart is required. A manual
  `cordis.patch.yml` edit still needs a DSH restart. Live agents are reconciled
  when this plugin is enabled or reloaded, and pending agents retry after a
  settings save or discovery refresh.
- The settings form is the normal path; hand-editing the patch also works but
  requires a DSH restart.

---

## Cookbook

### Check what the model is using

Ask:

> Use bash to print `$MSYSTEM`, `command -v bash`, `bash --version`, `pwd` and
> `git status`.

Expected: `MSYSTEM=MINGW64` for Git, or the selected environment for MSYS2;
`bash` resolves under the chosen install; `pwd` is POSIX and the terminal card
shows the Windows cwd.

### Run a long-lived server

Ask the model to start it with `run_in_background: true`, then collect logs
with `job_output` and stop it with `job_kill`. DSH's **Session panel**
shows the background task (and subagent entries).

### Use an MSYS2 toolchain

1. Install the environment in MSYS2 (for example `pacman -S --needed
   mingw-w64-ucrt-x86_64-gcc`).
2. Select **MSYS2 UCRT64** in **Shell**.
3. Ask the model to run `command -v gcc`; it should resolve under
   `C:\msys64\ucrt64\bin`.

### Let a subagent do the work

Ask the parent to use `subagent` with a child prompt that runs a bash command.
The child inherits the plugin-scope `bash` when its tool filter allows it; the
parent receives the child report and the Session panel shows a subagent entry.
Use **View subagent** to inspect the child.

### Fix “the Git session says UCRT64”

Set **Shell** back to **Auto** (or pick Git for Windows) and refresh. A manually
entered `bin\bash.exe` is canonicalized to `usr\bin\bash.exe`; if you still see
UCRT64, you are probably running an older plugin build or a stale session.

---

## Troubleshooting

| Symptom | What to do |
|---|---|
| Settings says no bash found | Install Git for Windows or MSYS2; click **Refresh**; or enter `<root>\usr\bin\bash.exe` manually (surrounding quotes are tolerated) |
| New session still has `pwsh` | Confirm DSH satisfies `^0.4.0-rc.2`, the plugin is in the profile bundles, and DSH was restarted; inspect `%TEMP%\dsh-gitbash.log` for `replace:` |
| A subagent or Chat session has no bash | Check the preset/child tool filter: inherited `bash` follows `tools.restrict` allow/deny, and the built-in Chat preset intentionally excludes terminal tools |
| Git session reports `MSYSTEM=UCRT64` | Old `bin\bash.exe` path/build; use Auto/Refresh; current builds canonicalize to `usr\bin\bash.exe` |
| MSYS2 environment not installed | Install it in MSYS2; the profile only lists environments whose `bin` directory exists |
| `CreateFileMapping ... Win32 error 5` / `couldn't create signal pipe` | The process was started inside the Windows ACL sandbox. This plugin runs bash unconfined in `compat: auto`; remove custom confinement or use a supported preset |
| `read-only` refuses bash | By design; switch the session to `workspace-write` or `danger-full-access` (or escalate) |
| Strict mode refuses `workspace-write` | Set compatibility to `auto`, switch the session to `danger-full-access`, or escalate to `danger-full-access` |
| Both pwsh and bash are gone after installing another plugin | Two plugins are competing; keep only one bash replacement (see [Install](#install)) |
| Background jobs are unavailable | The preset did not compose `ctx.jobs`; use the standard web preset or run in the foreground with a timeout |
| `job_kill` / `job_output` missing | They are separate DSH tools, not part of bash; ensure the jobs tool group is in the preset |
| Settings row is missing | DSH too old, plugin not loaded, or the Web client was not rebuilt/refreshed; restart DSH and hard-refresh |
| Cannot find the Git/MSYS2 selector, or changing it does not affect the next call | The selector is only in **Settings → General → Terminal tool (Git Bash / MSYS2)**; the built-in **Terminal** card is the separate UI-terminal plugin. Changes persist immediately and apply to subsequent tool calls |
| Path has spaces | Enter the absolute path; surrounding single/double quotes are tolerated and stripped |
| WSL bash is not listed | Intentional; WSL cannot be driven through this profile/environment model |
| Output seems cut off | Long output is tail-truncated; use the reported spill path for the full file |

---

## Diagnostics

- **Plugin log**: `%TEMP%\dsh-gitbash.log` (typically
  `C:\Users\<you>\AppData\Local\Temp\dsh-gitbash.log`). One line per event:
  `apply`, capability probing, `replace: registered global bash tool profile=...`,
  `replace: global bash tool ready`, `replace: applied agent=...` or
  `replace: skipped agent=...`.
- **Settings state**: `/api/dsh-gitbash/state` (authenticated), used by the
  row; `/discover` and `/validate` are also available to the client. They are
  not a public unauthenticated API.
- **DSH Developer Tools**: raw session events, message grouping and the Node
  backend are the authoritative view for job and subagent cards.
- **Compatibility check**: `pnpm compatcheck` reads the installed runtime
  version/manifest, enforces `engines.dsh`, checks that Node and schemastery
  match DSH, and compares all deployed `lib/*.js` chunks of the official Host
  and Client packages with the strings this plugin depends on (17 groups,
  including `dsh-jobs-local`'s `attached`/`detach` lifecycle), including DSH's
  `ToolArgsError` / `ToolContextUnavailableError` /
  `SandboxEscalationError` / `WorkingDirectoryError` / `ShellEnvError` messages,
  `JobError` / `SubprocessError` code lists, and current theme tokens. It uses
  standard `semver` with `includePrerelease: true` for the DSH range (mirroring
  DSH's loader), default semver for the Node range, and checks the
  **currently running Node** against `engines.node`. On this machine system
  Node v24.21.0 is below the plugin floor, so use the DSH-bundled Node:
  `ELECTRON_RUN_AS_NODE=1 "$DSH_NODE_EXECUTABLE" scripts/compatcheck.mjs --require`.
  A missing `app.asar` otherwise skips with exit 0.

For a full real-machine transcript, see [docs/SMOKE.md](docs/SMOKE.md).

---

## Compatibility and upgrades

- Baseline DSH: **0.4.0-rc.2** (`engines.dsh: ^0.4.0-rc.2`). The plugin uses
  structural projections of official services (`ctx.tools`,
  `ctx.systemPrompt`, `ctx.subprocess`, `ctx.jobs`, `ctx.sandboxPolicy`,
  `ctx.shell`, `ctx.shellEnv`, `ctx.workingDirectory`, `ctx.approval`,
  `ctx.configForms`, etc.) and does not import private DSH packages at runtime.
- Replacement needs `ctx.subprocess.spawn` **and** `ctx.sandboxPolicy.resolve`:
  bash is spawned outside DSH's confinement, so the policy service is the only
  source of the session mode. If either is missing, the plugin keeps the
  preset's `pwsh` and the settings row shows the missing capability.
- `bash` is registered once on the plugin scope with `guidance: { section:
  'tool:bash', order: 'TOOL_BASH', retirement: ... }`; `ctx.tools.register`
  renders that guidance only while the viewing scope resolves bash. Its
  `description`/`parameters` are live getters so jobs/shell capability changes
  update the model-facing schema; `execute` re-reads settings/profile. Each
  terminal-preset agent gets `restrict({ deny: ['pwsh'] })` plus a scoped
  `tool:pwsh` prompt shadow; a preset with no terminal tool gets
  `restrict({ deny: ['bash'] })` instead. This is why preset and subagent
  restrictions remain effective and custom Web-only presets are not widened.
- `agent/created`, `tools.restrict`, `tool:bash` / `tool:pwsh` section names,
  `agent-preset/selected`, `loader/volatile-update`, result markers and
  `meta.cwd` are the critical integration points. A wrong event name would be
  a silent no-op, so the test suite asserts the strings and the real service
  contracts.
- After upgrading DSH:
  1. `ELECTRON_RUN_AS_NODE=1 "$DSH_NODE_EXECUTABLE" scripts/compatcheck.mjs --require`
  2. `pnpm test`
  3. rebuild (`pnpm build`) if `src/` changed; the committed `lib/` must match
     `src/`
  4. restart DSH and hard-refresh the Web UI
- DSH 0.4 job contract: foreground bash calls register with `attached: true`;
  a timeout calls `jobs.detach()` before reading and promoting the job, while a
  settled foreground job is removed. The nested-call sandbox policy also passes
  the enclosing execution token (`parent`) so PTC escalation inheritance works.
- On 2026-12-30 the plugin was checked against DSH `0.4.0-rc.2`: the upgrade
  guides `v0.4.0-alpha.1` (job detach, Cordis event options, workspace
  environment/identity), `v0.4.0-alpha.2` (agent-loop create, workspace-files
  locations, session-stop ids, scroll/transcript slots), `v0.4.0-alpha.3`
  (LLM type maps) and `v0.4.0-rc.2` (POSIX new-file mode) were reviewed; only
  job detach and the sandbox-policy parent token touch this plugin. The
  workspace-files guide's `workspaceFiles` RPC signature is not called by the
  plugin; its `ctx.fs` path adapter remains compatible.
- Non-Windows does not register any behaviour: `package.json` declares
  `dsh.bundle.platforms: ["win32"]` (DSH Host admission) and
  `cordis.patch.yml` disables the entry when `process.platform !== 'win32'`.

**Verified on 2026-12-18 for plugin 0.3.1:** DSH `0.3.0-rc.4` (bundled Node
v24.22.3) in an isolated profile with a `link:` install of this checkout:
real Git Bash execution (`MINGW64`, exit code 3, compat note, `cwd`), a
completed background job with `exitCode: 3`, the assembled `tool:bash`
guidance, a standard session with `bash` and no `pwsh`, and a Chat session with
no terminal tools or guidance. Six cropped real-Chromium settings screenshots
(Chinese/English × light/dark/advanced) replace the old UI images. Live
MSYS2/subagent/approval runs and model assistant text were not repeated for
0.3.1 (the earlier 0.3.0 request ended in a provider 402 and assistant text is
not claimed); details and limits are in [docs/SMOKE.md](docs/SMOKE.md).
Earlier 0.2.x Git/MSYS2, approval, sandbox and UI evidence is historical.

---

## Development

```bash
pnpm install
pnpm build        # lib/index.js + lib/client.js
pnpm check        # tsc --noEmit
pnpm test         # node:test; 205 tests, including real Git/MSYS2 and real DSH ToolsService contracts
pnpm selftest     # pure-logic checks, no DSH needed (14 checks)
pnpm compatcheck  # contract-string check; requires a Node satisfying engines.node
```

These commands require a checkout: the published npm tarball ships the runtime
files and docs, not `tests/` or `scripts/`. For a release gate use DSH's bundled
Node: `ELECTRON_RUN_AS_NODE=1 "$DSH_NODE_EXECUTABLE" scripts/compatcheck.mjs --require`
(system Node 24.21.0 here is correctly rejected by `engines.node`); the check
fails instead of skipping a missing `app.asar`.

Real integration tests discover local Git/MSYS2 installations and skip when
absent. They exercise `MSYSTEM`, PATH isolation, exit codes, stderr, real child
bash, timeout, real `SIGTERM`/`SIGKILL` encoding, the optional MSYS2 toolchain
and the expected unconfined write outside the workspace. A drive-relative
`workdir` (`C:foo`) is rejected, as are UNC/device paths; use `C:\...` or a path
relative to the cwd. Directory checks are asynchronous and honor cancellation.

### Layout

```text
src/index.ts            host entry: apply, Config, routes, replacement
src/shared/protocol.ts  host/client wire types and route constants
src/shared/linkpath.ts  Windows shell path normalizer (single grammar)
src/host/               discovery, env, fs path adapter, executor, jobs, tool, routes
src/client/             settings row, store, API, locales
tests/                  unit + real integration tests
scripts/                selftest, compatcheck
docs/                   design, real-machine record, screenshots
lib/                    built output committed for link: installs
```

`src/` and `lib/` must stay in sync; `dsh plugin add link:` loads `lib/`.
`docs/` is indexed by [docs/README.md](docs/README.md); unregistered docs are
treated as nonexistent.

### Packaging

```bash
pnpm build
pnpm check
pnpm test
pnpm pack
```

The npm package is `@riverzh/dsh-gitbash` (the DSH entry id stays `dsh-gitbash`) with `engines.dsh = "^0.4.0-rc.2"` and
`engines.node = "^24.22.3 || >=26.13.1"`. It ships the host entry, client bundle, `lib/`, `src/`,
`cordis.patch.yml`, docs and both READMEs. `dsh.bundle.platforms` restricts the
bundle to Windows, so a non-Windows DSH skips it before the patch is read.

---

## Limitations and non-goals

- **One-shot bash**: every call is `bash -c`, not a persistent shell/PTY. The
  `minimal` preset's persistent shell is not preserved.
- **Windows sandbox incompatibility**: bash cannot run confined; see
  [Security model](#security-model-read-this-first). There is no safe toggle
  that makes MSYS2 run inside the ACL sandbox.
- **WSL excluded**; Cygwin is best-effort and experimental.
- **Local Windows host only**: the bash tool has no `host: 'bound'` routing; a
  call targeting a non-local DSH execution host is rejected safely
  (`HOST_UNSUPPORTED`) rather than run locally. Local sessions are unaffected.
- **Background jobs have no timeout**; stop them explicitly.
- **Output is tail-truncated**; use the spill file for full output.
- **Restrictions are authoritative**: a parent/preset/subagent filter that
  denies `bash` hides it from that scope, and Chat keeps its web-only tools.

---

## License

GNU General Public License v3.0 only (`GPL-3.0-only`). See [LICENSE](LICENSE).
