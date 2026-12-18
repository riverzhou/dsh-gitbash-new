# 真机冒烟记录 — 2026-10-18（0.2.1-rc.2）/ 2026-11-06（0.2.2-rc.1；0.2.4/0.2.5/0.2.6 审计回归）/ 2026-11-14（0.2.2-rc.3 同步复验）/ 2026-12-18（DSH 0.3.0-rc.4 同步）

> 目标：在**真实的 DSH** 里验证插件加载、设置路由、per-agent 替换、
> 模型工具目录、bash 执行与 `meta.cwd`。不是单元测试的替代品；可复跑。

## 环境

| 项 | 值 |
|---|---|
| DSH | `0.2.1-rc.2`（Desktop 自带 CLI：`resources/runtime/cli/bin/dsh.cmd`） |
| OS | Windows 10 19045 x64 |
| Git for Windows | 2.56.0；bash 5.3.15 |
| MSYS2 | 5.3.20（UCRT64） |
| 测试 profile | `gitbash-test-web`（从 `web` 模板创建，bundles = base + web-app + dsh-gitbash） |
| 服务 | `http://127.0.0.1:55999`（独立端口，不影响桌面 55824） |

## 复跑步骤

> 原始测试 profile `gitbash-test-web` 已清理；复跑时先用 web 模板新建一个 profile，
> 把本仓库 `link:` 进去，端口可自选。下面的命令保留当时的 URL/cookie 形式，token
> 已过期，仅作为流程证据。


```bat
:: 1. 从 web 模板创建测试 profile（只需一次）
dsh --profile gitbash-test-web --from-default-profile web --dump-config

:: 2. 链接本仓库
dsh plugin --profile gitbash-test-web add link:D:/GitHub/dsh-gitbash-new

:: 3. 启动独立 Web 服务
dsh --profile gitbash-test-web --port 55999 --no-open
```

浏览器打开打印出来的 `?token=...` URL（或 curl 先取 cookie），然后：

```bash
# state：插件加载 + profile 发现 + 路由
curl -b cookie -X POST http://127.0.0.1:55999/api/dsh-gitbash/state \
  -H 'content-type: application/json' -d '{}'

# 创建会话（触发 agent/created → 替换）
curl -b cookie -X POST http://127.0.0.1:55999/api/session/create \
  -H 'content-type: application/json' \
  -d '{"type":"client-request","rpcId":"smoke-create","method":"session/create","payload":{"args":{"request":{}}}}'

# 发一个只让模型调用 bash 的 prompt
curl -b cookie -X POST http://127.0.0.1:55999/api/session/prompt \
  -H 'content-type: application/json' \
  -d '{"type":"client-request","rpcId":"smoke-prompt","method":"session/prompt","payload":{"args":{"request":{"requestId":"smoke-1","sessionId":"<id>","mode":"queue","content":[{"type":"text","text":"Call the bash tool with command exactly \\"echo LIVE_BASH_OK\\", description \\"live bash smoke\\", then report the exact stdout."}],"clientTimeZone":"Asia/Shanghai"}}}}'
```

再用 `session/page`（`throughSeq` 取 `session/list` 的 `asOfSeq`）读取事件。

## 观察结果

### 1. 插件加载与 profile 发现

`/api/dsh-gitbash/state` 返回（节选）：

```json
{
  "ok": true,
  "platform": "win32",
  "settingsAvailable": true,
  "capability": {
    "supported": true,
    "shellSandboxMode": "workspace-write",
    "backgroundJobs": true,
    "bashAvailable": true
  },
  "effective": {
    "id": "git|c:\\program files\\git|MINGW64",
    "flavor": "git",
    "path": "C:\\Program Files\\Git\\usr\\bin\\bash.exe",
    "msystem": "MINGW64",
    "valid": true
  },
  "lastReplace": { "at": 1792281296408, "applied": true }
}
```

诊断日志：

```text
apply: pid=... settings={"bashPath":"","msystem":"auto","compat":"auto"}
discover: 7 profile(s), recommended=git|c:\program files\git|MINGW64
routes: registered /api/dsh-gitbash/state
routes: registered /api/dsh-gitbash/discover
routes: registered /api/dsh-gitbash/validate
replace: applied agent=session-... profile=git|c:\program files\git|MINGW64 compat=auto
```

### 2. 模型工具目录

`request/header.tools` 中出现 `name: "bash"`；**没有 `pwsh`**（整个事件流 `pwsh` 命中 0 次）。
`bash.parameters` 是标准 JSON Schema（`required: ["command","description"]`）。
`system/message` 只包含 `tool:bash` 与 `tool:bash:windows`，没有 PowerShell 提示词。

### 3. 工具调用与结果

模型调用：

```json
{ "name": "bash", "arguments": "{\"command\": \"echo LIVE_BASH_OK\", \"description\": \"live bash smoke\"}" }
```

工具结果（`tool/result`）：

```json
{
  "content": [{ "type": "text", "text": "LIVE_BASH_OK\n[compat: Git Bash runs outside the DSH file sandbox (session mode workspace-write)]" }],
  "isError": false,
  "meta": { "cwd": "D:\\GitHub\\dsh-gitbash-new" }
}
```

- `LIVE_BASH_OK` 是真实 stdout。
- `[compat: ...]` 是**部署提示**，不是 stderr；模型回复中把它称为 “trailing note on stderr”，但它来自我们的渲染器，位于 stdout 之后。
- `meta.cwd` 是绝对 Windows 路径（Web 终端卡片依赖它）。
- `turn/end` = `completed`；`tool/result.isError=false`。

助手最终回复（节选）：

```text
The bash tool executed successfully.
**Exact stdout:** `LIVE_BASH_OK`
```

## 未覆盖 / 后续

> 本节记录**首次冒烟（仅 Git 直接调用）时**的状态。其中 MSYS2 模型回合、
> 两套环境的后台任务/子智能体、UI 卡片都已在下方“追加”节覆盖。

- read-only / strict / 提权审批仍未在真机 UI 点过；由单元测试覆盖决策表，
  正式安装后按 README 的权限表复核。
- `job_kill` / 超时 promote 的 UI 未在本轮单独点过；job 逻辑由单元测试与官方
  job 契约覆盖。
- 截图中的 `[compat: Git Bash ...]` 是当时文本；当前实现已泛化为
  `[compat: bash ...]`，机制与位置不变。

---

## 追加：Git / MSYS2 全链路 + UI 显示（2026-10-18 08:0x）

测试 profile：`gitbash-e2e`（web 模板 + `link:D:/GitHub/dsh-gitbash-new`），端口 `56001`；
模型 `deepseek-flash`；每个场景独立会话，避免历史串扰。

### 结果矩阵

| 场景 | Git for Windows | MSYS2 UCRT64 |
|---|---|---|
| 直接 bash | ✅ `GIT_OK` / `MSYSTEM=MINGW64` | ✅ `MSYS2_OK` / `MSYSTEM=UCRT64` |
| 后台任务 | ✅ job `bash-2928682190734a06`；`job_output(wait=true)` → `BG_OK` + `completed, exit code: 0` | ✅ job `bash-f3faa97635d24518`；同样 `BG_OK` |
| 子智能体 | ✅ child `941bee08-9491-4697-af47-62e832080c72`；child bash → `SUBAGENT_GIT_OK` | ✅ child `964108f7-a4e1-462d-a454-3107b1710176`；child bash → `SUBAGENT_MSYS2_OK` |
| 子会话工具目录 | ✅ `bash` 在、`pwsh` 不在 | ✅ 同左 |
| `meta.cwd` | ✅ `D:\GitHub\dsh-gitbash-new` | ✅ 同左 |

后台事件（Git 示例）：

```text
job/registered  jobId=bash-2928682190734a06  owner=session-5844...  kind=bash
                toolCall={ callId: call_00_SlL..., rootCallId: call_00_SlL... }
job/settled     status=completed  cause=producer  detail="exit code: 0"
```

子智能体（Git 示例）：

```text
parent tool/call    subagent { description: "subagent bash smoke", prompt: "..." }
parent tool/result  started subagent 941bee08-...
parent catalog      [{ id: 941bee08-..., mode: continuable, label: "subagent bash smoke" }]
child tool/call     bash { command: "echo SUBAGENT_GIT_OK" }
child tool/result   "SUBAGENT_GIT_OK\n[compat: ...]"  meta.cwd=D:\GitHub\dsh-gitbash-new
child send_message  -> parent session-dce...
parent notice       子代理收尾消息原文照录，含 SUBAGENT_GIT_OK
```

MSYS2 子智能体同样走 `subagent` → child `964108f7-...` → `bash` → `SUBAGENT_MSYS2_OK`
→ `send_message` 回父会话；父会话第二轮通知里出现结果。

### Git `bin` launcher 的修复

真机首次把 `msystem: auto` + `bashPath: C:\Program Files\Git\bin\bash.exe` 组合时，
子进程里 `MSYSTEM` 仍是 `UCRT64`。定位：Git 2.56 的 `bin\bash.exe` 是 launcher，
会按安装自带的 UCRT64 重置 `MSYSTEM`/PATH，覆盖我们传入的 `MINGW64`；
`usr\bin\bash.exe` 才遵守环境。

修复：`profileFromPath` 对 Git 的 `bin\bash.exe` 自动归一化到 `usr\bin\bash.exe`
（存在时）。修复后同一配置实测 `MSYSTEM=MINGW64`。

### UI 显示验证

- 设置页：`账号菜单 → 设置 → 通用设置`，截图 `docs/images/settings-row.png`；
  折叠态只有 Shell 选择、兼容选择、一行红字警告；高级/诊断折叠。
- 在 UI 的 Shell 下拉里实际切换到 Git，读回 `/api/dsh-gitbash/state`：
  `effective.id=git|...|MINGW64`、`bashPath=C:\Program Files\Git\usr\bin\bash.exe`、
  `msystem=MINGW64`；再切回 MSYS2 UCRT64，读回一致。说明设置表单写入/刷新链路正常。
- UI 会话（MSYS2）标题栏显示 `1 个子智能体`、`1 个后台任务`；
  展开工作步骤后可见：
  - `运行命令 · UI background smoke` 卡片：`dsh-gitbash-new  sleep 2; echo UI_BG_OK`；
  - `读取任务输出 · bash-... · 已完成`；
  - `已协调子智能体并调用工具` / `创建子智能体 · ... · 已启动` / `查看子智能体 · 1 个智能体`。
- 截图：`docs/images/ui-session-summary.png`、`ui-background-card.png`、`ui-subagent-card.png`。
- Git 的 UI 卡片未单独截图；工具名、参数、结果标记、`meta.cwd` 与 MSYS2 完全同形
  （同一 `bash` 工具定义），事件层已逐条核对。

---

## 追加：Windows 信号与 `PWD` 回归（2026-10-18 09:2x）

测试 profile `gitbash-uitest`（web 模板 + `dsh-context` + `dshmarket` +
`link:D:/GitHub/dsh-gitbash-new`），端口 `56023`；设置页选 **MSYS2 UCRT64**，
会话权限 `workspace-write`。修复前同一命令的真机结果为：

- 直连：`PWD=D:/GitHub/dsh-gitbash-new`，最后一行 `[exit code: 3840]`；
- 后台：job 状态 `completed, exit code: 3840`（应为 `killed, signal: SIGTERM`）。

修复后（重新 `pnpm build` 并重启测试 profile）逐字结果：

```text
# 直连：printf 'PWD=%s\n' "$PWD"; pwd; echo DIRECT_BEFORE; kill -TERM $$
PWD=/d/GitHub/dsh-gitbash-new
/d/GitHub/dsh-gitbash-new
DIRECT_BEFORE
[compat: bash runs outside the DSH file sandbox (session mode workspace-write)]
[killed by signal: SIGTERM]

# 后台：echo BG_BEFORE; sleep 1; kill -TERM $$
job bash-edc3acd9ffda4f1d
BG_BEFORE
[status: killed, signal: SIGTERM]
```

- 直连/后台/子智能体均保持 `MSYSTEM=UCRT64`；`workspace-write` 的 compat 尾注仍在。
- `pnpm test` 75/75（新增真实 Git Bash 信号、宿主 Windows `PWD`、客户端主题 token 回归）。
- 未覆盖：`SIGQUIT`（`kill -QUIT $$` 在 Git Bash 下正常退出 0，不构成信号编码样本）；
  read-only/strict 的实机拒绝仍由既有单测覆盖。

---

## 追加：设置页浅色/深色（2026-10-18 09:3x）

同一测试 profile，用真实 Chromium 打开 **设置 → 通用 → 终端工具（Git Bash / MSYS2）**，
点击 Shell 下拉截图；再点 **外观 → 深色/浅色** 重复。

修复前（深色）：原生弹层是白底，文字继承主题白色 → 除选中项外全部白底白字；
闭控件也是透明背景。修复后三个 `<select>`（Shell / 兼容 / MSYS2 环境）的闭控件、
每个 `<option>`、展开弹层均跟随主题：

| 主题 | 闭控件 / option 背景 | 文字 | 边框 |
|---|---|---|---|
| 深色 | `rgb(44, 44, 46)` | `rgb(249, 250, 251)` | `rgba(255,255,255,0.12)` |
| 浅色 | `rgb(255, 255, 255)` | `rgb(15, 17, 21)` | `rgba(0,0,0,0.10)` |

真实点击截图：

![深色主题：Shell 下拉](images/settings-dropdown-dark.png)
![浅色主题：Shell 下拉](images/settings-dropdown-light.png)

- 闭控件与弹层都由 `--dsw-alias-bg-layer-2` / `--dsw-alias-brand-text` /
  `--dsw-alias-border-l2` 驱动（fallback `Canvas` / `CanvasText`），不是写死颜色；
  `html[style="color-scheme: dark|light"]` 切换时自动跟随。
- 高级与诊断展开后，手动路径输入框、MSYS2 环境下拉、按钮与状态表在两种主题下
  都逐项截图检查；输入框使用 `--dsw-alias-bg-layer-1`。
- 未覆盖：Windows 高对比度模式、第三方主题插件；这两种情况仍走 fallback 系统色。

---

## 0.2.2-rc.1 全链路复验（2026-11-06）

> 目的：DSH 升级到 `0.2.2-rc.1` 后，把插件 `0.2.3` 放进**独立测试 profile**
> 重新跑一遍契约、工具目录、promote/后台/子智能体与真实设置页；桌面 profile 不动。

### 环境

| 项 | 值 |
|---|---|
| DSH | `0.2.2-rc.1`（Desktop 自带 CLI：`resources/runtime/cli/bin/dsh.cmd`） |
| OS | Windows 10 19045 x64 |
| Git for Windows | 2.56.0；bash 5.3.15 |
| MSYS2 | 5.3.20（UCRT64） |
| Node | v24.21.0 |
| 插件 | 仓库当前构建 `0.2.3`，`link:D:/GitHub/dsh-gitbash-new` |
| 测试 profile | `gitbash-022`（从 `web` 模板创建，bundles = base + web-app + dsh-gitbash） |
| 服务 | `http://127.0.0.1:56123`（独立端口，不影响桌面会话） |
| 浏览器 | 本机 Chrome 157（headless + CDP，真实 DOM 与截图） |

### 复跑步骤

```bat
:: 1. 从 web 模板创建测试 profile（会重建同名 profile）
dsh --profile gitbash-022 --from-default-profile web --dump-config

:: 2. 链接当前仓库
dsh plugin --profile gitbash-022 add link:D:/GitHub/dsh-gitbash-new

:: 3. 启动独立 Web 服务
dsh --profile gitbash-022 --port 56123 --no-open
```

用打印出的 `?token=...` URL 登录（curl 保存 cookie），然后：

```bash
# state
curl -b cookie -X POST http://127.0.0.1:56123/api/dsh-gitbash/state \
  -H 'content-type: application/json' -d '{}'

# 创建会话（rpc 参数以 0.2.2 的 typert 描述符为准：create/prompt/page 用 request，
# list 用 _request）
curl -b cookie -X POST http://127.0.0.1:56123/api/session/create \
  -H 'content-type: application/json' \
  -d '{"type":"client-request","rpcId":"c1","method":"session/create","payload":{"args":{"request":{}}}}'

curl -b cookie -X POST http://127.0.0.1:56123/api/session/prompt \
  -H 'content-type: application/json' \
  -d '{"type":"client-request","rpcId":"p1","method":"session/prompt","payload":{"args":{"request":{"requestId":"r1","sessionId":"<id>","mode":"queue","content":[{"type":"text","text":"..."}],"clientTimeZone":"Asia/Shanghai"}}}}'

# 读事件
curl -b cookie -X POST http://127.0.0.1:56123/api/session/page \
  -H 'content-type: application/json' \
  -d '{"type":"client-request","rpcId":"g1","method":"session/page","payload":{"args":{"request":{"address":{"kind":"session","sessionId":"<id>"},"throughSeq":30,"maxMessages":200}}}}'
```

### 结果

**1. 装载、发现、工具目录**

`/api/dsh-gitbash/state`（节选）：

```json
{
  "ok": true,
  "platform": "win32",
  "settingsAvailable": true,
  "effective": { "id": "git|c:\\program files\\git|MINGW64", "msystem": "MINGW64", "valid": true },
  "candidates": [ 7 profiles: Git + 6 MSYS2 envs ],
  "recommended": { "id": "git|c:\\program files\\git|MINGW64" },
  "capability": { "supported": true, "shellSandboxMode": "workspace-write", "backgroundJobs": true },
  "namespace": "dsh-gitbash"
}
```

`request/header.tools`：32 个工具，含 `bash`，**不含 `pwsh`**；整个事件流 `"pwsh"` 命中 0。
`system/message` 含 `tool:bash` 的 `[exit code: N]` 句，不含 PowerShell 提示词。

**2. 直连 bash（Git）**

```text
command: echo LIVE022_OK; echo MSYSTEM=$MSYSTEM; pwd
result:  LIVE022_OK
         MSYSTEM=MINGW64
         /d/GitHub/dsh-gitbash-new
         [compat: bash runs outside the DSH file sandbox (session mode workspace-write)]
meta:    { "cwd": "D:\\GitHub\\dsh-gitbash-new" }
job:     bash-6a5f7be2d47140af  completed, exit code: 0
```

**3. promote（0.2.2 新文本）**

`timeoutMs: 1500` + `sleep 5`，1.5 s 后工具返回：

```text
PROMOTE_BEFORE
[compat: bash runs outside the DSH file sandbox (session mode workspace-write)]
[still running after 1500ms; moved to background job bash-5745d7e38bd748e7]
```

没有旧的 “The command keeps running…” 交接句——与官方 `tool-bash` 0.2.2 的
`renderPromoted` 逐字一致；job 在 5 s 后 `completed, exit code: 0`。

**4. 后台 + `job_output`**

```text
bash { command: "sleep 1; echo BG022_OK", run_in_background: true }
→ started background job bash-e7aef4709fc24fbd
job_output { job_id, wait: true }
→ BG022_OK
  [status: completed, exit code: 0]
```

**5. 子智能体**

父会话 `subagent` → child `5d5dc315-9f5f-4b71-bafa-bd51547cdeee`（continuable）；
child 工具目录同样只有 `bash`，`echo SUB022_OK` 成功，`send_message` 把结果送回父会话。
child 的 `tool/result` 同样带 `[compat: ...]`。

**6. 设置页（真实 UI）**

Chrome 打开测试 profile，账号菜单 → 设置 → 通用设置：插件行完整渲染
（标题、Git/MSYS2 Shell 选择、兼容模式、红字提示、高级与诊断、`当前版本：0.2.2-rc.1`）。

![0.2.2 设置行（深色）](images/settings-row-0.2.2.png)

在 UI 里把 Shell 切到 `MSYS2 UCRT64` 后，`/api/dsh-gitbash/state` 读回：

```json
{ "bashPath": "C:\\msys64\\usr\\bin\\bash.exe", "msystem": "UCRT64",
  "effective": { "id": "msys2|c:\\msys64|UCRT64" } }
```

新会话实测 `echo MSYS2_PROFILE_OK; echo MSYSTEM=$MSYSTEM` →
`MSYS2_PROFILE_OK` / `MSYSTEM=UCRT64`；高级与诊断显示
`平台 win32 / 沙箱能力 workspace-write / 后台任务 可用 / 最近替换 已替换`。
浏览器 console 无错误、无失败请求。

**7. compatcheck**

```text
ok   dsh runtime 0.2.2-rc.1 (floor 0.2.2-0)
ok   tool-bash / agent / system-prompt / tools / sandbox / client configForms / settings.general.item
compatcheck ok
```

### 未覆盖 / 后续

- 0.2.2 上**未**重跑“受限令牌启动 MSYS2”；沙箱结论仍以 0.2.1-rc.2 实测为准
  （0.2.2 仅去掉 `LUA_TOKEN`，写限制令牌未变；见 DESIGN §2.1）。
- read-only / strict 的实机拒绝、提权审批弹窗未在本轮点击；由单元测试覆盖。
- 浅色主题截图沿用 0.2.1 的设置行渲染路径；0.2.2 本轮只截深色。
- 测试 profile `gitbash-022` 已在验证后删除；桌面 profile 仍使用 npm 上已发布的
  `0.2.2`，未在验证中改动。复跑按上面的步骤重建。

---

## 0.2.4 审计回归（2026-11-06）

> 目的：在 0.2.3 发布后的全面代码/文档审计中，用**最终构建**重跑关键路径，并补上
> 之前只由单测覆盖的 strict、信号、workdir 与真实设置页。独立 profile
> `gitbash-audit`（web 模板 + `link:` 当前仓库），端口 `56124`。

### 自动化场景（31/31）

自写 Node 驱动器逐个会话发送精确 prompt，按 `session/page` 事件断言：

```text
31/31 checks passed
```

| 场景 | 断言 |
|---|---|
| state / discover / validate | supported=true；7/7 profile 探测到版本；有效路径返回 profile；无效路径返回 problem |
| Git 直连 | 工具目录含 `bash`、无 `pwsh`；`AUDIT_GIT_OK` / `MSYSTEM=MINGW64` / `/d/...`；`meta.cwd`；无 exit marker |
| promote | `PROMOTE_START`；`[still running after 1000ms; moved to background job bash-…]`；无交接句；compat 在标记前 |
| 后台 + `job_output` | `started background job`；`AUDIT_BG_OK`；`[status: completed, exit code: 0]` |
| 信号 | `SIGNAL_BEFORE`；`[killed by signal: SIGTERM]`；无 `exit code: 3840` |
| 相对 workdir | 模型传 `workdir: "src"`；`pwd` 与 `meta.cwd` 都在 `<workspace>\src` |
| 子智能体 | child 会话工具目录含 `bash`、无 `pwsh`；`AUDIT_CHILD_OK`；父会话收到 `send_message` |

### 设置页（真实 Chromium，干净加载，15/15）

```text
15/15 checks passed
```

![0.2.4 审计回归：设置行（MSYS2 UCRT64，深色）](images/settings-row-0.2.4.png)

- 行渲染：三组下拉（Shell 8 项 / 兼容 2 项 / MSYS2 7 项）、红字提示、高级诊断。
- UI 切到 `MSYS2 UCRT64` → `/state` 读回
  `bashPath=C:\msys64\usr\bin\bash.exe`、`msystem=UCRT64`；新会话
  `FINAL_MSYS2_OK` / `MSYSTEM=UCRT64`。
- UI 切 `严格模式` → `/state` 读回 `compat=strict`；新会话调用 bash 返回
  `bash cannot run under the Windows file sandbox…`（命令未执行）。再切回
  `兼容模式`，`/state` 读回 `compat=auto`。
- 高级诊断：`平台 win32 / 沙箱能力 workspace-write / 后台任务 可用 / 最近替换 已替换`。
- 干净加载无 console 错误、无失败请求。测试过程中一次“同页导航到新 token”的
  stale-page 复现会在 DSH 客户端出现 `sessions service unavailable`；换全新
  Chrome profile 后不再出现，判定为测试驱动器的导航竞态，不是插件行为。

### 其他

- `/validate` 对相对路径返回 `bashPath must be an absolute path`（0.2.4 新校验）。
- 持久化：profile `cordis.patch.yml` 读回 `bashPath` / `msystem` / `compat` 三项。
- 发布产物：从 npm 安装 `@riverzh/dsh-gitbash@0.2.4`（`latest`）到独立 profile，
  `/state` 返回 effective Git / capability supported，直连 bash 返回
  `NPM_024_OK` / `MSYSTEM=MINGW64`；41 个文件的 tarball 含 `lib/`、`cordis.patch.yml`
  与文档。
- 单测 90/90；selftest 10/10；compatcheck 8 组通过（含 `tool-pwsh` 替换目标）。
- 测试 profile `gitbash-audit` / `gitbash-npm24` 与临时浏览器目录已在验证后清理；
  桌面 profile 未改动。

---

## 0.2.5 第二轮审计回归（2026-11-06）

> 目的：再一轮深度审计后的手工路径/发现/工作目录修复，独立 profile
> `gitbash-r2`（web 模板 + `link:` 当前仓库），端口 `56126`。

### 设置页手动路径（真实 Chromium，13/13）

| 检查 | 结果 |
|---|---|
| 初始生效 profile | ✅ Git；MSYS2 环境下拉 **disabled** |
| 手填 `C:\msys64\usr\bin\bash.exe` 并点“使用此路径” | ✅ `msystem=auto`，生效 MSYS2 UCRT64，下拉启用 |
| 手填 `C:\Program Files\Git\usr\bin\bash.exe` | ✅ `msystem=auto`，生效 Git，下拉再次禁用 |
| 浏览器 | ✅ 无 console 错误、无失败请求 |

![0.2.5 审计回归：手动路径与高级诊断](images/settings-row-0.2.5.png)

### API / 发现

- Git 直连：`R2_OK` / `MSYSTEM=MINGW64` / `pwd`，compat 尾注。
- promote：`[still running after 1000ms; moved to background job …]`，无交接句。
- 信号：`[killed by signal: SIGTERM]`。
- 后台 + `job_output`：`R2_BG_OK` / `[status: completed, exit code: 0]`。
- 盘符相对 workdir：模型传 `workdir:"C:foo"` → 工具报
  `workdir "C:foo" is drive-relative; …`，命令未执行。
- `/discover` 用空环境探测：7/7 profile 返回版本（Git 5.3.15、MSYS2 5.3.20）。
- 单测 95/95；selftest 10/10；compatcheck 8 组。
- 测试 profile 与临时浏览器目录已在验证后清理。

---

## 0.2.6 第三轮审计回归（2026-11-06）

> 独立 profile `gitbash-r3`（web 模板 + `link:` 当前仓库，端口 `56128`），
> 真实 Chromium 会话；额外用 `BASH_ENV` + `BASH_FUNC_evil` 启动一次 DSH。

### read-only / 提权 / 拒绝（真实 UI 审批）

| 检查 | 结果 |
|---|---|
| read-only 下 bash | ✅ `Error: bash cannot run in a read-only session…`；`READONLY_SHOULD_NOT_RUN` 未执行 |
| 提权到 danger 并“允许一次” | ✅ `ESCALATION_APPROVED` 成功；真实 danger，无 compat 尾注 |
| 提权到 danger 并“拒绝” | ✅ 命令未执行；模型收到 `the user rejected escalating…` |
| 提权到 workspace-write 并允许 | ✅ `WW_APPROVED`，结果带 `[compat: bash runs outside … workspace-write]` |

### 生命周期 / 输出 / 环境

| 检查 | 结果 |
|---|---|
| 大输出 | ✅ `seq 1 20000` → 108,894 字节 spill 文件；模型结果保留尾部 `20000` 与 `[output truncated; full output: …]` |
| job kill | ✅ `sleep 30` 后台 job 被 kill；`job_output` = `[status: killed, killed before exit; audit kill]` |
| `/tmp` workdir | ✅ `pwd=/tmp`、`TEMP=/tmp` |
| 恶意 `BASH_ENV` / 导出函数 | ✅ 以 `BASH_ENV` + `BASH_FUNC_evil` 启动 DSH；命令输出 `BASH_ENV=UNSET`、`CLEAN`、`FUNC_GONE`，marker 未生成 |
| 最终设置行（全新 Chromium） | ✅ 行存在、3 个下拉、无 console 错误；复用旧页面出现的 DSH session/HMR 错误不计入插件 |

- 单测 97/97；selftest 10/10；compatcheck 8 组通过。
- 未覆盖：0.2.2 受限令牌启动 MSYS2 重跑；Cygwin 无本机安装。
- 测试 profile / 临时浏览器目录已在验证后清理。

---

## 0.2.2-rc.3 同步复验 / 0.2.8 审计（2026-11-14）

> 目的：DSH 升级到 `0.2.2-rc.3` 后，用仓库当前构建（插件 `0.2.8`）复验
> 插件装载、工具目录、bash/compat、后台/promote 与 rc.3 的新错误文本。
> 使用已有的 `gitbash-uitest` profile（`link:D:/GitHub/dsh-gitbash-new`），
> 独立端口 `56127`；桌面 profile 与桌面会话不动。

### 环境

| 项 | 值 |
|---|---|
| DSH | `0.2.2-rc.3`（Desktop 自带 CLI：`resources/runtime/cli/bin/dsh.cmd`） |
| 插件 | 仓库当前构建 `0.2.8`，`link:D:/GitHub/dsh-gitbash-new` |
| 测试 profile | `gitbash-uitest`（config：MSYS2 UCRT64；bundles 含 `dsh-gitbash`） |
| 服务 | `http://127.0.0.1:56127`（独立端口） |
| 模型 | `deepseek-flash` / `deepseek-official` |

### 复跑命令

```bat
set "DSH_CLI=%LOCALAPPDATA%\Programs\DeepSeek Harness\resources\runtime\cli\bin\dsh.cmd"
%DSH_CLI% --profile gitbash-uitest --port 56127 --no-open
```

打开打印的 `?token=...` URL 取 cookie；随后
`POST /api/dsh-gitbash/state`、`session/create`、`session/prompt`、
`session/page`。request 形状与 0.2.2 相同（`payload.args.request`）。

### 结果

**1. 装载与发现**

`/api/dsh-gitbash/state` 返回 `effective.id = msys2|c:\msys64|UCRT64`，
7 个候选（Git + 6 个 MSYS2 环境），`capability.backgroundJobs = true`。
路由 200，无鉴权错误。

**2. 工具目录与 system prompt**

`request/header.tools` 共 40 个工具，含 `bash`、**不含 `pwsh`**。
`bash.parameters.required = ["description","command"]`，properties 依次为
`description,command,timeoutMs,workdir,run_in_background,sandbox_permissions,justification`
——证明加载的是 0.2.8 的新构建（0.2.6 的 required 顺序相反）。
system prompt 含 `Check the [exit code: N] marker…`，不含 PowerShell 文案。

**3. 直连 bash（MSYS2）**

```text
bash { command: "echo LIVE027_OK; echo MSYSTEM=$MSYSTEM; printf 'PWD=%s\n' \"$PWD\"; pwd", description: "live bash smoke 0.2.7" }
→ LIVE027_OK
  MSYSTEM=UCRT64
  PWD=/d/GitHub/dsh-gitbash-new
  /d/GitHub/dsh-gitbash-new
  [compat: bash runs outside the DSH file sandbox (session mode workspace-write)]
meta: { "cwd": "D:\\GitHub\\dsh-gitbash-new" }
job:  bash-6c771719ca2140bf  completed, exit code: 0
```

**4. 后台 + promote**

```text
bash { command: "sleep 1; echo BG027_OK", description: "background smoke", run_in_background: true }
→ started background job bash-365018a227ec4a00
  [compat: bash runs outside the DSH file sandbox (session mode workspace-write)]
job_output { wait: true } → BG027_OK / [status: completed, exit code: 0]

bash { command: "echo PROMO027_BEFORE; sleep 3; echo PROMO027_AFTER", description: "promote smoke", timeoutMs: 1000 }
→ PROMO027_BEFORE
  [compat: bash runs outside the DSH file sandbox (session mode workspace-write)]
  [still running after 1000ms; moved to background job bash-5d57d4948cd84692]
job_output { wait: true } → PROMO027_AFTER / [status: completed, exit code: 0]
```

promote 文本与 rc.3 官方 `renderPromoted` 逐字一致（无旧交接句）；
job 事件为 `job/registered` → `job/settled`（`cause: producer`，
`detail: exit code: 0`）。

**5. rc.3 参数错误文本**

```text
bash { command: "echo ARG027", description: "arg smoke", timeoutMs: 0 }
→ Error: invalid arguments: invalid timeoutMs: expected a positive number, got 0   (isError: true)
```

与官方 `ToolArgsError` 的 model experience 一致；因为第三方插件无法
import `@deepseek-ai/dsh-error`，该 `tool/result` 没有 `error.info` 字段
（可见消息与 name/code 已对齐，见 AGENTS §6.34）。

**6. compatcheck**

```text
ok   dsh runtime 0.2.2-rc.3 (floor 0.2.2-rc.3)
ok   tool-bash / agent / tool-pwsh / system-prompt / tools / jobs /
     subprocess / working-directory / shell-env / sandbox /
     client configForms / settings.general.item
compatcheck ok
```

**7. 设置行 light/dark（真实 Chromium/CDP）**

同一 profile 的 DSH 0.2.2-rc.3 页面，经 设置 → 通用设置 打开插件行：
默认紧凑视图、Shell/兼容下拉、红色兼容提示、高级与诊断、页脚
`当前版本：0.2.2-rc.3`；在 General 的浅色/深色按钮之间切换后分别截图：

![0.2.8 设置行（浅色）](images/settings-row-0.2.8-light.png)
![0.2.8 设置行（深色）](images/settings-row-0.2.8-dark.png)

**8. 最终构建复验**

提交前最后一次 `pnpm build` 后重开同一测试服务，新会话再跑一遍：

```text
bash { command: "printf 'FINAL027_OK %s\\n' \"...\"", description: "final smoke" }
→ FINAL027_OK ...
  [compat: bash runs outside the DSH file sandbox (session mode workspace-write)]
meta: { "cwd": "D:\\GitHub\\dsh-gitbash-new" }

bash { command: "echo SHOULD_NOT_RUN", description: "invalid arg", timeoutMs: 0 }
→ Error: invalid arguments: invalid timeoutMs: expected a positive number, got 0
```

证明提交的 `lib/` 与上面的验证一致；测试服务随后关闭。

**9. 全量门禁**

`pnpm test` **136/136**；`pnpm selftest` **13/13**；
`node scripts/compatcheck.mjs --require` 通过（`dsh runtime 0.2.2-rc.3`，
floor `0.2.2-rc.3`，12 组 bundle）。

### 未覆盖

- 设置行已在本轮重拍 light/dark；原生下拉展开图仍是 0.2.1 的（token/控件
  未变，闭控件已包含在新设置行里），没有 0.2.8 的原生弹层截图。
- Git profile 的 rc.3 真机调用、子智能体、read-only/审批 UI 未在本轮重跑；
  由 136 个测试与 rc.1 的 31/31 场景证据覆盖。
- 真机驱动是临时的 CDP/curl 脚本，未入库；SMOKE 的复跑命令是可执行的
  最小步骤，但 31/31、15/15、13/13 的历史计数是人工记录，不能从仓库一键重放。
- 测试服务/Chrome 已在复验后关闭，测试 profile 的 theme 已恢复 `light`，
  桌面 profile 未改动。

---

## 0.3.0-rc.4 同步复验（2026-12-18）

> 目的：DSH 与桌面安装升级到 `0.3.0-rc.4` 后，复验本仓库 `0.3.0` 的
> plugin-scope global bash + tool-owned guidance、per-agent `pwsh` 限制、
> 0.3 参数/预算/job/focus 契约、React 19 client 与设置行。全部隔离在
> `.tmp/dsh-home`，不碰桌面 profile。

### 环境

| 项 | 值 |
|---|---|
| DSH | `0.3.0-rc.4`（Desktop 自带 CLI：`ELECTRON_RUN_AS_NODE=1 "$DSH_NODE_EXECUTABLE" "$DSH_INSTALL_DIR/lib/bin.js"`） |
| 运行时 Node | DSH 自带 `v24.22.3`（类型检查/构建/测试用它）；系统 `v24.21.0` 只用于 pnpm 包装（低于新 `engines.node`, 单独记录） |
| 插件 | 仓库当前构建 `0.3.0`；隔离 `DSH_HOME=.tmp/dsh-home`，profile `gitbash-audit` 由默认 web 模板创建，`dsh plugin --profile gitbash-audit add link:D:/GitHub/dsh-gitbash-new` |
| 服务 | `http://127.0.0.1:56147`（独立端口，`--no-open`）；`--patch .tmp/probe.patch.yml` 仅用于临时 probe 行，不入库 |
| 浏览器 | 系统 Chrome `158.0.8127.108`，`--headless=new --remote-debugging-port=56148`，隔离 user-data-dir |
| 模型 | `deepseek-account`/`deepseek-flash`；仅用于请求组装，服务端返回 402 配额（见下） |

### 结果

**1. 门禁（使用 DSH Node v24.22.3）**

```text
ELECTRON_RUN_AS_NODE=1 "$DSH_NODE_EXECUTABLE" node_modules/typescript/bin/tsc --noEmit   ✅
ELECTRON_RUN_AS_NODE=1 "$DSH_NODE_EXECUTABLE" build.mjs                               ✅
ELECTRON_RUN_AS_NODE=1 "$DSH_NODE_EXECUTABLE" --test tests/*.test.mjs                  150/150 ✅
ELECTRON_RUN_AS_NODE=1 "$DSH_NODE_EXECUTABLE" scripts/selftest.mjs                     selftest ok（14 项）✅
node scripts/compatcheck.mjs --require                                               13 组 ✅（另核对 engines/Node/schemastery）
```

`pnpm install` 由系统 Node v24.21.0 运行时会打印 unsupported engine 警告（新下限是
`^24.22.3 || >=26.13.1`，系统 Node 尚未升级）；所有 Node 语义门禁已用 DSH 自带
v24.22.3 重跑。`pnpm test` 的 pretest 仍由系统 Node 执行构建，语法目标 `node24`，但
发布证据以 v24.22.3 的直接调用为准。

**2. 隔离 profile / 路由 / 发现**

`/api/dsh-gitbash/state` 返回 200，`effective.id = git|c:\program files\git|MINGW64`，
7 个候选（Git + 6 个 MSYS2 环境），`capability = {supported:true, shellSandboxMode:"workspace-write", backgroundJobs:true, bashAvailable:true}`。
DSH CLI 成功用 `link:` 加载工作区；临时 `--patch` probe 处于独立
`@local/dsh-gitbash-smoke-probe` 包，避免 client-modules 同名包冲突。

**3. 工具目录 / system prompt / 请求 header**

- 通过真实 DSH `/api/session/create` 创建 `standard` 会话（隔离 profile 需要先完成
  一次性预览提示，由 CDP 点“继续”）。
- 临时 probe 在真实 `agent/created` 后调用 `ctx.tools.getAll(agent)`：31 个工具，
  `hasBash:true`、`hasPwsh:false`；`ctx.tools.get('bash', agent).parameters.required = ["description","command"]`。
- 同一 probe 再创建一个内置 `chat` preset 会话：`preset: "chat"`、`hasBash: false`、
  `hasPwsh: false`、`guidanceHasExit: false`，证明监听器没有向该 Web-only preset
  强塞 bash/guidance（该 probe 时点 `getAll` 为空，未据此断言 Web 工具列表）。
- systemPrompt `assemble({scope:agent})` 的 `tool:bash` 有 `Check the [exit code: N] marker`
  与 Windows compat 提示；错误消息中保守确认不含 PowerShell 文案。
- 在发送 prompt 后从会话事件读取 `request/header`：工具列表 34 项，含 `bash`、
  **不含 `pwsh`**；`system/message` 含更新后的 guidance / compat 文案、无
  `Non-zero exits are reported`（pwsh 文案）、无 `tool:bash:windows` 手工重复段。
- 模型 provider 返回 402（`QUOTA`/`ACCOUNT_QUOTA`），`assistant/attempt` 只有
  error finish，没有 assistant 文本；因此本轮**未完成**模型往返的助手文本。请求
  组装、工具校验与 header 已真实产生。

**4. 真实 bash 执行（临时 probe 直接走真实 host `ctx.tools.get` + tool.execute）**

```text
bash { command: "echo LIVE030_BASH; echo MSYSTEM=$MSYSTEM; pwd" }（无 description）
→ stdout: LIVE030_BASH\nMSYSTEM=MINGW64\n/d/GitHub/dsh-gitbash-new\n
  exitCode:0, timedOut:false, aborted:false, cwd:D:\GitHub\dsh-gitbash-new
  sandbox:{mode:'danger-full-access', denied:false}; compat:true, sessionMode:'workspace-write'
```

这条同时验证了：`description` 执行时可省略、`ctx.shell.resolve` 的 timeout/output
预算调用不破坏真实启动、Git `usr\bin\bash.exe` 路径与 `MSYSTEM=MINGW64`、compat 标注。

**5. 后台 job 与 promote（同一真实 DSH `ctx.jobs`）**

```text
bash { command: "echo LIVE030_BG; exit 3", run_in_background:true }
→ value.kind = background, jobId = bash-f1646f312a174a0c
  after wait: status=completed, detail="exit code: 3", exitCode=3
  job_output chunk text="LIVE030_BG\n"

bash { command:"echo LIVE030_PROMO_BEFORE; sleep 1; echo LIVE030_PROMO_AFTER", timeoutMs:200 }
→ value.kind = promoted, timeoutMs=200, output="LIVE030_PROMO_BEFORE\n"
  after wait: status=completed, detail="exit code: 0", exitCode=0
```

这证明 `JobOutcome.exitCode` 已落地到真实 0.3.0 `JobView`，可让 UI 区分
completed+exit 3 与 completed+exit 0；promote 文本仍含 compat 行在 marker 前。

**6. 设置行（真实 headless Chrome + CDP，登录 token → cookie）**

DSH 0.3.0 的设置入口在账号菜单（“设置”）→“通用设置”；headless Chrome 经 DOM
点击完成首次预览提示后导航。真实渲染文本含：

- `终端工具（Git Bash / MSYS2）`
- `Git for Windows` 徽章、`Shell` / `自动（推荐）` / `刷新`
- `兼容` / `兼容模式（推荐）` / `严格模式`
- `⚠ 兼容模式：workspace-write 下 bash 不受文件沙箱；read-only 拒绝…`
- `高级与诊断`
- `当前版本：0.3.0-rc.4`

CDP 的 `Runtime.exceptionThrown` / 错误 console / log error 均为 0；截图：
`docs/images/settings-row-0.3.0.png`（设置 modal 深色主题，已滚动到插件行，无账号信息）。
本轮没有重做 light 主题版与原生下拉展开截图；0.2.x 历史图保留。

**7. 未覆盖 / 限制**

- 模型 assistant 文本回合：provider 402 配额；请求组装和真实工具执行已分别验证，
  不等于助手回复成功。
- 0.3.0 上未重跑：MSYS2 UCRT64 真机调用、子智能体真机、read-only 拒绝/审批 UI、
  strict UI 点击、light/dark 切换、原生下拉展开截图、远端 execution host（插件
  设计为本地 Windows，若启用远端 host 期望被 `HOST_UNSUPPORTED` 拒绝，未实测）。
- 测试服务、headless Chrome 与临时隔离 `.tmp` 数据在收尾后清理；临时复制的
  `.tmp/dsh-home/.credentials.yaml` 不在仓库，已删除。
