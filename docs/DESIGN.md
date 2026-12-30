# dsh-gitbash 设计文档

> 状态：**已定稿（2026-12-30）**。实现以本文为准；契约改动必须先改本文。
> 基线：DSH `0.4.0-rc.2`（2026-12-30 升级后的桌面运行时与安装包源码双重核对）。声明范围 `^0.4.0-rc.2`。

---

## 1. 目标与边界

### 1.1 目标

在 Windows 上把 DSH 的模型终端工具从官方 `pwsh` 换成 **bash**，并保留官方终端工具的全部行为。bash 来源**同时支持并可选**：

- **Git for Windows**（`C:\Program Files\Git` 等，默认优先）；
- **MSYS2**（`C:\msys64` 等，可选 `UCRT64` / `MINGW64` / `CLANG64` / `CLANGARM64` / `MINGW32` / `MSYS` 环境）。

两套系统的 `MSYSTEM`、`PATH`、环境根不同，插件按“shell profile”区分，而不是只换一个 `bash.exe` 路径。

- 新会话的模型工具目录里只有 `bash`，没有 `pwsh`；`tool:pwsh` 提示词被压掉。
- `command` / `description` / `timeoutMs` / `workdir` / `run_in_background` / 沙箱提权的参数与语义与官方 `tool-bash` 对齐。
- 前台任务可被 `job_kill` 停止；超时转后台（promote）与官方一致。
- cwd 跟随 `workingDirectory`（会话里的 `cd`）；`tool/result.meta.cwd` 写入真实执行目录。
- 结果文本、退出码标记、终端卡片、PTC 目录与官方 `tool-bash` 对齐。
- 设置页默认只显示 Shell 选择、兼容模式与一行安全提示；路径/自动发现/测试/MSYS2 环境/诊断折叠在“高级与诊断”；配置持久化、简单。
- 只支持 Windows；非 win32 不注册任何行为。

### 1.2 非目标

- 不改 DSH 源码/安装文件，不 fork preset，不接管 `ctx.shell`（pwsh 保留给内部调用/其它工具）。
- 不自动选择 WSL 的 `bash.exe`；不把 WSL 当 Git Bash。
- **Cygwin** 只做“可识别、默认不推荐”的 best-effort（不在首批验收范围；发现列表里标记为 experimental）。
- 不在本仓库实现持久 PTY（`minimal` preset 的 persistent shell 不保留；本插件是 one-shot `bash -c`）。

---

## 2. 平台硬约束（必须如实面对）

### 2.1 实测结论

Git Bash（MSYS2 运行时）**无法在 DSH 官方 Windows ACL 沙箱里启动**。本机实测（0.2.1-rc.2，Windows 10 19045）：

| 令牌 | 结果 |
|---|---|
| 官方受限令牌（WRITE_RESTRICTED + restricting SIDs） | `bash.exe`: `*** fatal error - CreateFileMapping S-1-5-21-…-1001.1, Win32 error 5`；`ls.exe`: `NtCreateDirectoryObject(\BaseNamedObjects\msys-2.0S5-…) 0xC0000022`；MSYS2 bash: `couldn't create signal pipe, Win32 error 5`。**且 `bash.exe` 可能以 exit 0 结束、无输出**。 |
| 受限令牌 + 当前用户 SID 加入 restricting 列表 | bash 可运行；但**用户拥有的工作区外文件也可写/可删**（实测 `C:\Users\<user>\...` 写入成功）——沙箱被实质击穿。 |
| 上述令牌再降到 Low 完整性 | bash 又死在 `BaseNamedObjects` 创建（`0xC0000022`）。 |

根因是 MSYS2 启动时必须创建**带当前用户 SID 的命名对象**（共享内存、signals 管道、`BaseNamedObjects` 子目录）；WRITE_RESTRICTED 令牌把这些 SID 标成 deny-only，Low 完整性又禁止向 Medium 的对象命名空间写入。二者不可兼得。

**0.2.2-rc.3 复核（源码级）**：DSH 0.2.2 只从 `CreateRestrictedToken` 去掉了 `LUA_TOKEN`，仍保留 `DISABLE_MAX_PRIVILEGE | WRITE_RESTRICTED` 与 restricting SIDs（提交 `bdd75ca1a0`，`packages/sandbox/sandbox-windows-acl/src/token.ts`；该文件 rc.1→rc.3 未变）。去 `LUA_TOKEN` 解决的是内置 Administrator 无法启动进程的问题，不改变上面的命名对象冲突。本插件**未**在 0.2.2 / 0.3.0 / 0.4.0-rc.2 上重跑“受限令牌启动 MSYS2”实验；安全结论沿用 0.2.1-rc.2 的实测与产品决策，不据此宣称新版本可沙箱化。

### 2.2 决策：体验优先 + 显式标注

所有者 2026-10-18 拍板：**体验优先**。因此：

- `danger-full-access`：bash 正常执行。
- `workspace-write`：**默认**仍启用 bash，但以**完全访问**执行；设置页红字警告；结果文本与 `sandbox.mode` 如实写 `danger-full-access`。
- `read-only`：**拒绝执行**，并给出可操作提示（切到更宽模式 / 用官方 `sandbox_permissions` 提权）。read-only 的“不写入”承诺不能被悄悄破坏。
- `strict` 模式（可选）：`workspace-write` 下也拒绝，仅 `danger-full-access` 可用。给安全敏感用户。
- **绝不静默降级**：每次在 `workspace-write` 兼容模式执行的 bash 结果都带一行说明“本次以完全访问执行”；`danger-full-access` 本来就是完全访问、不加 `[compat]` 尾注，但仍以 `sandbox.mode='danger-full-access'` 如实记录。设置页常驻红字；工具描述与 system prompt 都写清。
- 文件工具（`read`/`write`/`edit`/`glob`/`grep` 等）**仍由官方沙箱保护**，不受本插件影响。

> 这就是本插件唯一的安全代价，也是 Windows 上所有可用 Git Bash 插件的共同代价；本插件的区别是把代价**显式化、可关闭、可审计**，而不是偷偷绕过。

---

## 3. 总体架构

```text
plugin apply
  ├─ registerGlobalBash（一次，插件作用域）
  │    ├─ 注册定义：description/parameters 为即时 getter；presentCall/Result 即时构建
  │    │               execute 每次读最新 volatile 设置/profile 与当前宿主服务
  │    └─ guidance: { section:'tool:bash', order:'TOOL_BASH', text, retirement }
  ├─ registerReplacement（监听 agent/created、agent-preset/selected、
  │    agent/disposed、loader/volatile-update；routes 的 /state、/discover 调用 sync）
  │    └─ 对每个 agent：
  │         读取 agent scope 的 tools.getAll(agent)（替换前）
  │         ├─ 有 pwsh 或 PTC run_code → restrict({deny:['pwsh']}) + 空 tool:pwsh shadow
  │         └─ 没有终端工具（Chat / 自定义 Web-only）→ restrict({deny:['bash']})
  │        失败/无 profile → pending，等 volatile/刷新/新服务再对账
  └─ registerRoutes: /api/dsh-gitbash/{state,discover,validate}

agent/created (serial, awaited) ──► reconcileAgent（成功后才记 active；失败进 pending）
agent-preset/selected(sessionId, agentPreset) ──► 释放旧 restriction/shadow → 按新可见工具重分类
agent/disposed ──► releaseAgent；loader/volatile-update ──► sync()
invalid profile / 缺 sandboxPolicy → 注销全局 bash 并释放 active，恢复 preset 的 pwsh

bash.execute ──► 校验参数 ──► resolve cwd（异步，可 abort）──► resolve sandbox mode
                      └─ ctx.shell.resolve 预算 ──► ctx.subprocess.spawn bash -c
       ├─ ctx.jobs.start / wait / read / kill / remove（后台、前台可见、promote）
       ├─ ctx.subprocess.spawn（collect stdout/stderr、spill、grace、terminate）
       └─ output.render + presentationMeta.cwd（终端卡片 / PTC / meta）
```

### 3.1 为什么是“插件作用域 global bash + per-agent 工具面对账”

- DSH 0.3 的 `tools.restrict` **只过滤 inherited tools**；在 `agent.ctx` 自己层新注册的工具
  会绕过该 agent、preset、父层及子代理的 allow/deny 过滤（真实 `ToolsService` 测试见
  `tests/contract-0.3.0.test.mjs`）。因此插件只在 plugin scope（unscoped）注册**一个**
  `bash`，它的 `guidance: { section:'tool:bash', order:'TOOL_BASH', ... }` 由
  `ctx.tools.register` 管理：只有当查看作用域能解析出该工具时，`tool:bash` prompt 才
  渲染；被 restrict 隐藏时 text 为空，卸载时产生 retirement。
- 对账不是看 preset id，而是看替换前该 agent scope **实际可用的工具**：若包含
  `pwsh`（Windows 标准/minimal 等）或 PTC 根的 `run_code`，就
  `agent.ctx.tools.restrict({ deny:['pwsh'] })` 并注册空 `tool:pwsh` section
  （带官方 retirement 文案）。若两者都没有（内置 `chat`、自定义 Web-only 等），
  则 `restrict({ deny:['bash'] })`，**绝不让全局 bash 扩大该 preset 的工具面**。
  子代理的父层 deny/allow 仍由 DSH 的 inherited filter 生效。
- 监听 `agent/created`（serial + awaited）、`agent-preset/selected(sessionId, agentPreset)`、
  `agent/disposed` 与 `loader/volatile-update`。preset 切换时先释放旧 agent
  的全部 restriction/shadow，再按新 preset 重新分类；Chat→Standard 恢复
  `pwsh` 隐藏，Standard→Chat 增加 `deny:['bash']`。`agent/disposed` 清理 active map。
- 每个 agent 的 release 由 `agent.ctx.effect` 持有；controller 另持有 active map，
  preset 切换/插件卸载时幂等释放。**不再**在每个 `agent/created` 往长期插件
  fiber 上挂两个 host effect（旧实现会随 agent 数量线性泄漏）。
- profile 暂时不可用、`ensureBash` 未安装或 restrict 失败时，agent 进入 pending；
  插件 apply、`/state`、`/discover`、`loader/volatile-update` 及后续
  `agent/created` 都会重试，不再因 `seen.add` 永久跳过。设置变成无效路径时
  `ensure` 注销全局 bash 并释放 active（恢复 preset 的 `pwsh`），不会留下
  “坏掉的 bash + pwsh”并存。
- 注册的全局定义是活分发器：`description` / `parameters` / `presentCall` /
  `presentResult` 读取当前宿主 `jobs`/`shell` 能力即时构建（晚到的服务会出现在
  schema，消失就撤下）；`execute` 每次读取最新 volatile 设置/profile。保留一个
  最近成功的 fallback 仅用于 profile 临时无效时的 schema 读取，不用于执行。
- 终端能力探测是三态：`getAll`/`get` 能给出结果则按 terminal/none 处理；两者都
  不可用或抛错时是 unknown，立即 `restrict({deny:['bash']})` 并保持 pending，
  等 root 可读后释放暂挂 deny 再重分类。`ensure` 在已有 release 时也重新检查
  tools/subprocess/sandboxPolicy；任何失败或异常都撤回旧注册，让 reconcile 释放
  agent restrictions。`/state` 的 `onSync` 只在 `cache.peek() !== undefined` 时
  执行，避免请求触发冷全量发现。
- 监听器失败不能阻断 agent 创建；`ensure()` 捕获发现缓存/注册异常并以
  `{installed:false, reason}` 返回；restrict 抛错则回滚、记录并留在 pending。

### 3.2 模块划分

```text
src/
├── index.ts                 # host 半区入口：apply、Config、设置读取、路由/替换装配
├── shared/
│   ├── protocol.ts          # host/client 共享的 wire 常量与类型（单一事实来源）
│   └── linkpath.ts          # Windows shell 路径归一（Host 单一语法入口）
├── host/
│   ├── types.ts             # DSH 0.4.0-rc.2 契约的结构性窄化（不 import 官方包）
│   ├── settings.ts          # Config（schemastery、volatile）+ 解析/校验
│   ├── discover.ts          # Git/MSYS2/Cygwin profile 发现、WSL 排除、环境枚举、校验、版本探测
│   ├── env.ts               # profile 专属 MSYSTEM/PATH/ENV 覆盖、POSIX↔Windows 路径
│   ├── escalation.ts        # 官方 escalation 语义的本地窄化实现（逐字）
│   ├── errors.ts            # 官方错误身份（name/code）的本地镜像
│   ├── executor.ts          # ctx.subprocess.spawn 封装：deadline、collect、kill、result
│   ├── jobs.ts              # processSources / processJob / ringDelta / promote
│   ├── render.ts            # 结果文本、退出码标记、截断、兼容模式提示
│   ├── bash-tool.ts         # defineTool 等价定义：params/output/execute/present*
│   ├── replace.ts           # 插件作用域 global bash + 动态 schema；per-agent/preset 对账、pending 重试与释放
│   ├── routes.ts            # /api/dsh-gitbash/{state,discover,validate}
│   ├── diag.ts              # %TEMP%\dsh-gitbash.log（单行、去换行）
│   └── fs-paths.ts          # ctx.fs 的 Windows 路径兼容（resolve/lstat 包装）
└── client/
    ├── index.ts             # 注册 settings.general.item（configForms.whileServed）
    ├── row.tsx              # 设置行 UI（可访问性/主题/窄宽度）
    ├── store.ts             # configForms + /api 状态（请求时序/错误归属）
    ├── api.ts               # 同源 fetch（ok/形状/空 body/超时）
    ├── locales.ts           # zh/en
    └── types.ts             # 客户端契约窄化
```

---

## 4. 契约（0.4.0-rc.2）

### 4.1 替换

- 事件：`agent/created`（payload `{ agent, source, signal? }`，serial + awaited）、
  `agent-preset/selected(sessionId, agentPreset)`、`agent/disposed({agent})` 与
  `loader/volatile-update(paths)`。`/state`、`/discover` 路由也会调用同步钩子。
- 能力探测（缺一即跳过，不抛）：
  - `process.platform === 'win32'`
  - `agent.ctx` 存在
  - `agent.ctx.get('tools')` 的 `register` / `restrict` 是函数（host `ctx.tools.register`
    用于全局 bash；agent `tools.restrict` 用于隐藏 pwsh 或无终端 preset 时隐藏 bash）
  - 有终端工具时 `agent.ctx.get('systemPrompt')` 的 `section` 是函数
  - host `ctx.get('subprocess')?.spawn` 是函数
  - host `ctx.get('sandboxPolicy')?.resolve` 是函数（缺它则 bash 无法判定会话模式，宁可保留 pwsh 也不注册一个必然失败的 bash）
- 插件 apply（或第一个可用 profile 的 `ensureBash`）在插件作用域 `tools.register` 一个
  `bash` 工具定义；定义带 `guidance`（`section:'tool:bash'`、`order:'TOOL_BASH'`、
  official exit hint + Windows compat 提示、official retirement 文案）。定义的
  `description`、`parameters`、`presentCall`、`presentResult` 是即时 getter/构建，
  当前 jobs/shell 服务变化会立即反映；`execute` 每次重新解析当前 volatile 设置与
  profile。`ensure` 捕获异常返回 `{installed:false, reason}`；profile 无效时注销
  全局工具。
- 每个 agent 在替换前用 `agent.ctx.get('tools').getAll(agent)` 检查原可见工具名：
  - **有终端**（`pwsh` 或 PTC `run_code`）：`restrict({ deny: ['pwsh'] })`，并注册
    `systemPrompt.section({ name:'tool:pwsh', order:getSectionOrder('TOOL_PWSH'),
    text:'', retirement:'The pwsh tool is no longer available. Its guidance no longer applies.' })`。
  - **无终端**（Chat 或自定义 Web-only）：`restrict({ deny: ['bash'] })`，不注册
    pwsh shadow；不能因全局 bash 而扩大该 preset 的工具面或强行添加 guidance。
  - 失败回滚；不需要 `tool:bash` / `tool:bash:windows` 手工 section。
- 每个 agent 的 restrict/prompt disposer 挂在 `agent.ctx.effect`（单 agent 清理）；
  controller 的 active map 在 preset 切换、agent/disposed 与插件卸载时幂等释放。
  **不在长期插件 fiber 上为每个 agent 注册 host effect**。失败/无 profile 的 agent
  进入 pending，后续 `agent/created`、`/state`、`/discover`、volatile 更新会重试；
  preset 切换时先释放旧限制再按新可见工具重分类。
- 全局 `tools.register` disposer 通过 host `ctx.effect` 释放；profiles 全部失效
  或发现异常时，`ensure` 失败并释放 active restrictions，不保留必然失败的 bash。
- **远端限制**：定义故意不声明 `host:'bound'`，只支持本地 Windows；`exec.host` 非空时
  DSH pipeline 用 `HOST_UNSUPPORTED` 拒绝，不能在本机偷偷运行远端命令。

### 4.2 工具参数

| 参数 | 类型 | 说明 |
|---|---|---|
| `description` | string；模型 schema required | 5–10 词主动语态描述（UI 展示）；execute/replay 与官方 0.3 一样接受省略 |
| `command` | string, required | bash 命令（`bash -c`） |
| `timeoutMs` | number | 从已挂载 `ctx.shell.resolve()` 取 timeout（默认 120000、上限 600000）；job 注册表可用时超时转后台 |
| `workdir` | string | 绝对或相对会话 cwd；相对路径按会话 cwd 解析 |
| `run_in_background` | boolean | 仅在 jobs 可用时出现；无超时 |
| `sandbox_permissions` | enum `workspace-write`/`danger-full-access` | 仅在 `ctx.shell.sandboxMode` 与 `ctx.sandboxPolicy` 都存在时出现 |
| `justification` | string | 与 `sandbox_permissions` 成对，非空一句 |

参数根是开放的（未知键被忽略）；执行只读命名字段。模型 `parameters.required` 顺序与官方
schema 一致：`["description", "command"]`（UI 描述在前）。但 DSH 0.3 的 `defineTool`
执行/回放校验只要求 `command`（`description` 可选，空白报错），原 schema 的 required
在返回给模型前才覆盖；本插件 `parseArgs` 在 execute 层复刻这一差异。参数 `description`
示例也与官方逐字一致（含 `"npm install" → "Install package dependencies"`）。

> **参数校验与错误身份（0.3.0）**：本插件返回原始 JSON Schema，DSH 不会替它跑
> `defineTool` 的 DSL 校验，所以 `parseArgs` / `validateBashArgs` 自己复刻当前契约：
> 缺必填 `command` 是 `missing required property "command"`，
> 类型错是 `"<key>" must be a string|number|boolean`，全部 violation 用 `; ` 连接，
> 消息前缀 `invalid arguments: `，`error.name = "ToolArgsError"`、
> `error.code = "INVALID_ARGS"`；非对象实参（null/数组/原始值）同样是该错误：
> `invalid arguments: "arguments" must be an object`。缺失 job runtime 使用 `ToolContextUnavailableError`。
> 无 sandboxing executor 时未 advertise 的 `sandbox_permissions`/`justification` 是
> `ToolArgsError`（`invalid arguments: sandbox_permissions and justification are not available in this composition (no sandboxing executor to escalate)`）；
> 有该能力时 enum 自己校验，配对/审批失败使用 `SandboxEscalationError` 的官方消息与 code。
> 第三方插件无法 import `@deepseek-ai/dsh-error`，`error instanceof HarnessError`
> 不成立，所以 `tool/result.error.info` 不会被 DSH 记录；可见文本与身份字段仍一致。

> **Schema 形态（真机踩过）**：`parameters` 与 `output.schema` 都是**标准 JSON Schema**
> —— `required` 是**数组**，写在对象节点上；叶子节点不写 `required: true`。
> 官方工具用 `defineTool` 的 DSL（叶子 `required: true`）并在注册时编译；本插件无法 import
> `defineTool`，返回普通对象，**不能依赖那次编译**。真机曾因此报
> `Invalid schema for function 'bash'`；测试需断言 `parameters.type === 'object'`、
> `parameters.required` 是数组、`output.schema.oneOf` 的每个分支 `required` 是数组。

### 4.3 结果值（closed oneOf）

输出 schema 与参数一样是**标准 JSON Schema**；三个分支都 `additionalProperties: false`，
`required` 是数组。`compat` / `sessionMode` 是本插件附加的可选字段（Web UI 忽略未知字段，
PTC SDK 可见），用于在结果里携带兼容模式事实。

```ts
type BashValue =
  | { kind: 'background'; jobId: string; cwd: string }
  | { kind: 'promoted'; cwd: string; jobId: string; timeoutMs: number; output: string }
  | { kind: 'foreground'; cwd: string; exitCode: number | null; signal: string | null;
      timedOut: boolean; aborted: boolean; stopped?: string; timeoutMs: number;
      stdout: { text: string; truncated: boolean; spillPath?: string };
      stderr: { text: string; truncated: boolean; spillPath?: string };
      sandbox?: { mode: string; denied: boolean; enforcement?: string; runnerFailed?: boolean } }
```

- `output.presentationMeta(args, value) => ({ cwd: value.cwd })`，DSH 写入 `tool/result.meta`；Web 终端卡片优先读它。
- `output.render` 产出**恰好一个 text block**：
  - background：`started background job <id>`
  - promoted：`<output>\n[still running after <t>ms; moved to background job <id>]`（官方自 0.2.2 起没有 “The command keeps running…” 交接句；如何跟进由 `tool:jobs` prompt section 负责。本插件逐字对齐，compat 提示仍在该标记之前）
  - foreground：stdout + `[stderr]` 段 + 标记行
- 标记（逐字）：`[exit code: N]`、`[exit code: null]`、`[killed by signal: X]`、`[timed out after Nms]`、`[stopped: reason]`、`[still running after Nms; moved to background job <id>]`、`[output truncated; full output: <path>]`、`[compat: bash runs outside the DSH file sandbox (session mode <mode>)]`。截断流为空时直接以 truncation notice 开头（DSH 0.3 `streamText` 行为）。
- 本插件 bash 以 `danger-full-access` 运行且 `sandbox.denied=false`，因此**不发射**官方 sandbox 的 `[sandbox: file access denied under <mode> mode]` / escalation hint 标记；`escalation.ts` 中的同名 helper 只是供语义对齐/测试的本地镜像。
- **Web UI 不消费 `presentCall`/`presentResult`**；卡片由工具名 `bash`、参数、结果文本标记、`meta.cwd` 反推。presenter 仍实现，供外部 UI bridge；按官方
  `defineTool` 的 replay 规则做软参数校验，非法/旧日志 args 返回 `undefined`（回退 generic）；
  缺 `value` 时仍以 marker 文本兜底 promoted/background。

### 4.4 执行器语义

- 执行前调用 `ctx.shell.resolve({ command, workdir, timeoutMs?, onExpiry })`，把返回的
  `timeoutMs` / `stdoutMaxBytes` 用于本插件的 deadline/job wait 与 subprocess collect；
  没有 `resolve` 时退回 `clampTimeout` 默认（120000/600000）。背景/前台 job 用
  `onExpiry:'none'`，普通前台用 `'kill'`。
- `ctx.subprocess.spawn({ argv: [bashPath, '-c', command], cwd, stdio: { stdin:'ignore', stdout: { maxBytes: stdoutMaxBytes, spill:{maxBytes:64MiB} }, stderr: 同 }, graceMs: 3000, signal, env: 只含 profile/DSH/清洁覆盖与 tombstone，由 subprocess 叠加在 scrubbed parent 上 })`。
- 超时：`onExpiry:'kill'`（无 jobs / 前台）用定时器 + `terminate()`；`onExpiry:'none'`（jobs promote）交给 `jobs.wait`。
- 首因分类：`timedOut` 与 `aborted` 互斥；abort 先到就是 aborted。
- 进程结束分类：`signal !== null` → killed；否则 completed。
- **Windows 信号归一化**：Git Bash/MSYS2 被信号杀死时，Windows 退出码是
  `signalNumber << 8`（`SIGTERM` → 3840，`SIGKILL` → 2304），而 Node 在 Windows
  上始终报 `signal: null`。执行器把 `>255` 且低 8 位为 0 的退出码按
  `os.constants.signals` 反查为信号名，`exitCode` 置 null；正常 bash `exit N`
  被截断到 0..255，`0xC0000005` 等崩溃码低位非 0，仍按退出码报告。
- 输出：`readFrom(0)`；`truncated = lossy`；`spillPath` 透传；stdout/stderr 分段合并。
- **启动失败检测**：exit 0 但 stderr 命中 `*** fatal error - ` / `couldn't create signal pipe` → 视为启动失败（`exitCode` 改 1 + 说明），防止 MSYS2 的 exit-0 假成功。
- 生成失败（ENOENT/EACCES）→ `BashSpawnError`，明确错误："bash could not start (…)：<path>；请在设置里重新发现/校验路径"；provider 原始 error 作为 `cause` 保留。spawn 之后的 provider 失败同样以 `BashSpawnError` 抛出，`processOutcome` 把它映射为 job `failed`。
- 官方 `launchFailure` 会把平台 spawn error 包成 `SubprocessError`
  （`SUBPROCESS_SPAWN_NOT_FOUND` / `_SPAWN_FAILED`）。本插件保留自己的
  `BashSpawnError` 文案（带 profile 路径与修复建议），因为它是 Windows 用户
  真正需要的诊断；行为上等价：调用失败、job 失败、不会变成 exit 0。
- `workingDirectory.ensure` 抛 `WORKING_DIRECTORY_*`、`shellEnv.collect` 抛
  `SHELL_ENV_CONTRIBUTION_INVALID` 时，调用直接失败；不退回旧 cwd/空 env。

### 4.5 Jobs

- `kind: 'bash'`（官方 `JobKindMap` 已有）；`label` = 原始 command；`description` = 已校验的 bash description；`owner` = `agent.id`；`toolCall: { callId, rootCallId }`；`output` = 懒读取的 stdout/stderr 两个 source。
- 前台在有 jobs 时也注册为 job（`attached: true`，隐藏于 `job_list`/UI，可在运行中被 kill）；在 wait 内 settle → `remove`，模型看不到 id。DSH 0.4 有 `detach()` 时前台用 attached；旧 registry 无该能力时退化为普通注册。
- wait 超时且进程已启动 → `promoted`：先 `jobs.detach()` 把前台 job 提升到可见 roster，再做**一次** consuming `read` 作为已产生输出，job 继续跑；limit 用 `ctx.shell.resolve` 给出的 `timeoutMs`。
- wait 超时但进程还没启动 → 合成 `foreground`：`timedOut:true, exitCode:null`，文本 `(no output)\n[timed out after <t>ms]\n[exit code: null]`（DSH 0.3 Web 卡片解析的官方 null 标记；旧 `[exit status unavailable]` 仅作为 replay 兼容被 `parseExitStatus` 消费）。
- 前台走 job/promote 需要 registry 的 `start/wait/read/kill/remove` 齐全且 admission 成功；admission 失败 → warn + 退回 deadline kill。
- 取消/停止：先 `kill`，再按本次解析的 `timeoutMs` 等待；settle → `remove`，仍在运行 → `detach()` 留在后台。`AbortController` → `terminate()`；`done` 不 reject，异常映射为 `failed`。
- **prepare 失败保真（rc.3）**：`processJob` 保存 `start`/`done` 阶段抛出的原始 error 并暴露 `failure()`；前台 job 在进程尚未发布时 rethrow 原 error（例如 `BashSpawnError`），不再包成 `new Error(view.detail)`。取消发生在 spawn 之前时仍记为 `killed`，不产生 failure。
- **job exitCode（0.3.0）**：`processOutcome` 对 completed 返回
  `detail:'exit code: N'` 与 `exitCode: proc.exitCode ?? 0`（与官方和 `JobView.exitCode`
  对齐，用于 UI 区分 completed 但非零退出）；killed/failed 不补 exitCode。

### 4.6 沙箱模式解析

- `effective = ctx.sandboxPolicy.resolve({ session, parent? }).mode`；`parent` 为 PTC 嵌套执行的 `ToolExecution.parent.token`，使父级提权可继承。服务缺失或结果不是已知三模式 → **拒绝执行**（fail-closed），不会默认 `danger-full-access`。替换阶段也要求该服务存在，否则保留 pwsh。
- `sandbox_permissions` + `justification`：在到达 pairing/approval 之前先
  `rejectUnadvertisedArgs`（无 sandboxing executor 时返回 `ToolArgsError`）；已 advertise
  时走官方提权语义：请求当前或更弱的模式直接保持 effective mode、不审批；只有严格更宽才
  `ctx.approval.request`，批准后的 mode 只作用于本次调用。未知目标的错误消息是
  `unsupported sandbox escalation from "<effective>" to "<requested>"`。失败仍按
  `SandboxEscalationError` 分类（INVALID_ARGUMENT / UNAVAILABLE / REJECTED / CANCELLED）；
  若调用 signal 已 abort，先 `throwIfAborted()`，让 registry 记为 abort。
- 本插件**不调用** `ctx.sandbox.confine`：MSYS2 在官方 ACL 令牌下无法启动。bash 以当前用户 Medium 令牌直接 spawn。
- 结果 `sandbox`：
  - 实际完全访问 → `{ mode: 'danger-full-access', denied: false }`
  - 文本追加 `[compat: bash runs outside the DSH file sandbox (session mode <mode>)]`（compat 时）
- read-only：抛错，提示升级到 `workspace-write`（compat 下仍以完全访问执行）或 `danger-full-access`；不得静默。

---

## 5. 发现与校验

### 5.1 Shell profile 模型（两套系统一等公民）

用户选的不是一个裸 `bash.exe`，而是一个 **shell profile**：

```ts
interface BashProfile {
  id: string                 // flavor|root|msystem 的稳定键
  flavor: 'git' | 'msys2' | 'cygwin'
  path: string               // bash.exe 绝对路径
  root: string               // 安装根：...\Git / ...\msys64 / ...\cygwin64
  msystem?: 'MINGW64' | 'UCRT64' | 'CLANG64' | 'CLANGARM64' | 'MINGW32' | 'MSYS'
  environmentRoot?: string   // MSYS2 的 ...\ucrt64 / ...\mingw64 / ...\usr
  label: string              // UI 文案：Git for Windows 2.56 / MSYS2 UCRT64
  version?: string
}
```

- **Git for Windows**：一个安装 = 一个 profile，`msystem='MINGW64'`，`path` 固定用 `<root>\usr\bin\bash.exe`。用户填 `<root>\bin\bash.exe` 时自动归一化到 `usr\bin`（Git 2.56 的 `bin` launcher 会把 `MSYSTEM` 重置为 UCRT64，必须绕开）。
- **MSYS2**：一个安装可枚举多个 profile（每个环境一个）：`UCRT64`、`MINGW64`、`CLANG64`、`CLANGARM64`、`MINGW32`、`MSYS`；自动发现时 `path` 都是 `<root>\usr\bin\bash.exe`，但 `msystem` 与 `environmentRoot` 不同。**两个 MSYS2 环境共用同一个 bash.exe，所以 `bashPath` 单独不足以区分，必须同时持久化 `msystem`。** 手填的 `<root>\<env>\bin\bash.exe` 会推断所属环境（`auto`）或拒绝不匹配的显式 `msystem`。
- **Cygwin**：best-effort，`flavor='cygwin'`，无 `MSYSTEM`；默认排在 Git/MSYS2 之后，UI 标注 experimental。

### 5.2 候选来源（扫描收集顺序）与最终排序

扫描先按以下顺序收集安装根；最终候选列表是**另一套**按可信优先级排序的结果：

1. 用户配置的 `bashPath` 所在根（最高的**选择**优先级；无效时 `resolveEffectiveProfile`
   直接报错，**不**回退到别的候选）。
2. 注册表 `HKLM\SOFTWARE\GitForWindows` / `HKCU\SOFTWARE\GitForWindows` 的 `InstallPath` → Git root。
3. `where.exe $PATH:git` → 只查 PATH（不查可写 cwd），从 `git.exe` 反推 root（`usr\bin` 与 `ucrt64`/`mingw64`/`clang64`/... 环境 bin 都按三层推导）。
4. `where.exe $PATH:bash` → 只查 PATH，每一行（排除 WSL 后）反推 root。
5. 已知根：
   - Git：`%ProgramFiles%\Git`、`%ProgramFiles(x86)%\Git`、`%LocalAppData%\Programs\Git`、`C:\Git`、`D:\Git`；
   - MSYS2：`C:\msys64`、`D:\msys64`、`%LocalAppData%\msys64`、`C:\msys32`；
   - Cygwin：`C:\cygwin64`、`C:\cygwin`。
6. `PATH` 中每个目录下的 `bash.exe` / `git.exe`。

每个根先识别 flavor（MSYS2 marker 优先：`etc\msys2-release`、`msys2.exe`、`usr\bin\pacman.exe`；Cygwin marker：`bin\cygwin1.dll`、`etc\setup`；Git marker：`cmd\git.exe` 或 `ucrt64`/`mingw64`/`mingw32` 下的 `bin\git.exe`），再枚举 profile。自动发现要求存在真实 marker；只有目录名 fallback 的任意可写目录（例如 cwd/PATH 中伪造的 `bin\bash.exe`）不会成为自动候选；手填路径仍可由 `profileFromPath` 识别。按 `flavor + normalizePathKey(root) + msystem` 去重（不是 realpath 解析）。
最终用 `compareProfiles` 排序：Git 优先（含无效）→ MSYS2 按 UCRT64/MINGW64/CLANG64/CLANGARM64/MINGW32/MSYS 顺序 → Cygwin；
同 flavor/environment 内有效先于无效，再按 path 字典序。`recommended` 是排序后的第一个
有效候选，所以“有 Git 但无效、MSYS2 有效”时仍选中 MSYS2。

### 5.3 硬排除

- `%WINDIR%\System32\bash.exe`、`Sysnative`、`WindowsApps\`、`\wsl$\`、任何 `wsl.exe`。
- 文件名必须是 `bash` / `bash.exe`（大小写不敏感）。
- 必须是真实存在的**文件**（不是目录/悬空链接）。
- MSYS2 profile 的 `environmentRoot\bin` 必须存在；否则该 profile 无效。

### 5.4 版本探测（只在“自动发现”/“测试”时）

- `spawnSync(path, ['--version'], { timeout: 2000, windowsHide: true, env: {} })`。
- 空环境：发现可能执行 PATH 上的任意 `bash.exe`，不能把宿主凭据/令牌交给它；
  Git 5.3.15 与 MSYS2 5.3.20 实测空环境即可输出。
- 成功输出匹配 `GNU bash, version X.Y.Z...`；记录版本。
- Git/MSYS2 的 `bash --version` 都写 `x86_64-pc-cygwin`，**不能靠版本字符串区分 flavor**；flavor 由安装 marker 判定。
- 失败 → 候选标记 `valid:false` + 原因；不阻断其它候选。
- **`/state` 路由不扫描、不 spawn**：只用 `DiscoveryCache.peek()`（启动预热或
  上次 refresh 的结果），设置行打开必须瞬时。`capability.bashAvailable` 也来自
  同一次 peek 快照（`resolved.profile !== undefined`），不会出现“候选为空但
  bashAvailable=true”的自相矛盾响应。`/discover` 是用户主动触发的
  同步全量扫描（最多 7 个候选 × 2s 探测），会占用 host 事件循环；这是已知的
  用户触发代价，不放在 `/state` 里。
- **系统工具隔离**：`where.exe` / `reg.exe` 用 `<SystemRoot>\System32\...`
  绝对路径，只带 SystemRoot/SystemDrive/WINDIR/PATH/PATHEXT/TEMP/TMP；
  PATH 扫描只 stat drive-absolute 条目。这样模型在工作区写同名 exe 时不会
  在装载/刷新时执行并拿到 DSH 环境。

### 5.5 路径与 cwd

- 绝对 POSIX 盘符路径 `/c/...`、`/d/...`、`/cygdrive/c/...` → 转 Windows `C:\...`（作为 spawn cwd / meta.cwd）。
- 相对路径 → `path.resolve(sessionCwd, workdir)`。
- `/tmp` → `os.tmpdir()`；其它非盘符绝对 POSIX 路径（`/home/...`）→ 明确报错，要求 Windows 路径（避免猜错 MSYS 映射）。
- 盘符相对路径 `C:foo` / `C:` 拒绝：Node 会按宿主当前盘 cwd 解析，可能跑到工作区外。
- 模型显式 `workdir` 的 UNC/设备路径（`\\server\share`、`\\?\...`、`//server/share`）拒绝并经异步 `fs.promises.stat` 校验本地目录；校验尊重 `exec.signal`，不会用同步网络/磁盘 I/O 阻塞 DSH 事件循环。会话 cwd 自身由宿主选定，不因该规则被改写。
- `pwd` 在 bash 里仍是 `/d/...`；模型看到 POSIX，`meta.cwd` 是 Windows 绝对路径（Web UI 要求）。

### 5.6 环境（按 profile 区分）

- 公共：`NO_COLOR=1`、`TERM=dumb`、`PAGER=cat`、`GIT_PAGER=cat`、`CHERE_INVOKING=1`。
- **Git for Windows**：`MSYSTEM=MINGW64`；`PATH = <root>\bin;<root>\usr\bin`，再追加存在的 `<root>\ucrt64\bin` / `<root>\mingw64\bin` / `<root>\mingw32\bin`，最后 `<inherited>`。
- **MSYS2**：`MSYSTEM=<profile.msystem>`；`MSYS2_PATH_TYPE=inherit`；`PATH = <environmentRoot>\bin;<root>\usr\bin;<root>\usr\local\bin;<inherited>`；`MSYS` 环境则 `<root>\usr\bin;<root>\usr\local\bin;<inherited>`。
- **Cygwin**：不写 `MSYSTEM`；`PATH = <root>\bin;<inherited>`。
- `dshEnv = ctx.shellEnv.collect(exec)` 最后合并，保证 `DSH_*` 不被覆盖。
- **清除继承的 `PWD`/`OLDPWD`**：宿主进程可能导出 Windows 形式（如 `D:\work`）；
  bash 在 cwd 匹配时会信任它，导致 `$PWD`/`pwd` 变成 `D:/...`。`composeEnv`
  用显式 `undefined` tombstone 让 subprocess 服务删除这两个环境项，由 bash 从真实
  cwd 推导 POSIX 路径。
- **清除继承的 shell 启动/函数/选项状态**：`BASH_ENV`（每次 `bash -c` 前 source）、
  `ENV`、`BASH_FUNC_*`（导入函数可覆盖命令）、`SHELLOPTS`、`BASHOPTS`、
  `CDPATH`、`GLOBIGNORE`、`POSIXLY_CORRECT`、`BASH_COMPAT`、`BASH_XTRACEFD`、
  `PS4`、`PROMPT_COMMAND`、`IFS` 全部 tombstone。真机以恶意 `BASH_ENV` +
  导出函数启动 DSH，子命令仍为 `BASH_ENV=UNSET` / `CLEAN` / `FUNC_GONE`。
- 不覆盖 `HOME`、`TMP`、`TEMP`、`LANG`（尊重用户 dotfiles 与区域设置）。
- 若 `msystem` 与 path 的 flavor 不匹配（例如 Git 配 `UCRT64`），**拒绝执行**并提示重新选择，而不是猜。
- 手填 MSYS2 的 `<root>\<env>\bin\bash.exe` 时：`msystem=auto` 采用路径所属
  环境；显式 `msystem` 不匹配则拒绝，避免二进制与环境变量/PATH 错配。

### 5.7 选择与持久化

- Config：`bashPath`（空 = auto）+ `msystem`（`auto` 或具体值）。
- `auto` 的推导：Git → `MINGW64`；MSYS2 → 按存在的环境根优先 `UCRT64 > MINGW64 > CLANG64 > CLANGARM64 > MINGW32 > MSYS`；Cygwin → 空。
- “自动发现”的默认选中：Git for Windows 优先；没有 Git 再选 MSYS2 的最佳环境。用户可显式选 MSYS2。
- UI 选择某个 profile 时，同时写入 `bashPath` 与 `msystem`；手填路径时自动识别 flavor，MSYS2 多环境则由 `msystem` 下拉决定。
- 配置了 MSYS2 的 `msystem` 但该环境根不存在 → 无效，设置页红字，替换跳过。

---

## 6. 设置与 UX

### 6.1 配置（entry Config，namespace = entry id `dsh-gitbash`）

| 字段 | 类型 | 默认 | 说明 |
|---|---|---|---|
| `bashPath` | string, volatile | `''` | 空 = 自动发现；非空必须是绝对 Windows 路径并通过校验 |
| `msystem` | `'auto' \| 'MINGW64' \| 'UCRT64' \| 'CLANG64' \| 'CLANGARM64' \| 'MINGW32' \| 'MSYS'`, volatile | `'auto'` | MSYS2 需要；Git 只接受 `auto`/`MINGW64`，其它值拒绝而不是忽略 |
| `compat` | `'auto' \| 'strict'`, volatile | `'auto'` | auto：workspace-write 以完全访问跑；strict：只允许 danger-full-access |

- 只有 `.volatile()` 字段进设置表单；值由 profile `cordis.patch.yml` 持久化。
- 每次 bash execute 都读取最新 volatile 设置并重新解析 effective profile；保存后对已有和
  新会话的下一次调用生效（插件 apply 同时补装现有 live agents）。手工改 patch 需重启。
- 跨字段校验（路径存在/非 WSL）放在**使用点**（`agent/created` 与路由），schema 不表达。

### 6.2 设置行（`settings.general.item`，id `git-bash`，order 60）

默认只显示三层，保持和官方 General 行相近的密度：

1. **标题 + 生效 profile 徽章**（如 `Git for Windows` / `MSYS2 UCRT64`）。
2. **Shell 选择**：`自动（推荐）` + 已缓存 profile（Git / 各 MSYS2 环境），
   直接选中即写 `bashPath + msystem`；旁边一个 `刷新` 执行带版本探测的发现。
   候选来自 `/state` 的缓存，打开设置不需要等待扫描。
3. **兼容选择**（auto/strict）+ **一行**红字安全提示；完整解释放在 `title` 与 README。

折叠的 **高级与诊断** 里才是：手动路径 + 使用/恢复自动/测试、MSYS2 环境下拉、
平台 / `ctx.shell.sandboxMode` / 后台任务 / 最近替换。这样默认界面不展示诊断表格，
但排障信息仍在一处。

- Shell 选择按 `path + msystem` 匹配当前配置；Git 的 `bin\bash.exe` 已归一化到
  `usr\bin\bash.exe`，避免 launcher 重置 `MSYSTEM`。
- 所有控件在 `configForms` 不可写时禁用并显示原因；不阻塞设置页打开。
- 三个原生 `<select>` 的闭控件与每个 `<option>` 都显式使用
  `--dsw-alias-bg-layer-2` / `--dsw-alias-label-primary` / `--dsw-alias-border-l2`
  （fallback `Canvas` / `CanvasText`）。Windows 原生弹层不继承透明背景，否则
  深色主题会出现白底白字；浅色/深色真机截图见 `docs/SMOKE.md`。
- `/state` 在配置路径无效时返回 `problem`，row 在壳选择下方直接显示，不再只显示“noPath”。
- 路径 + `msystem` 通过一次 `configForms.mutate` 原子写入，避免中间态。
- 手动路径变化时，同一次写入把 `msystem` 复位为 `auto`：路径可能切换 Git/MSYS2
  家族，否则旧的 UCRT64 会把新 Git 路径判为无效（反之亦然）。生效 profile 为 Git
  时 MSYS2 环境下拉禁用。
- 当前客户端把 `configForms` 作为 Cordis 硬 `inject` 与 `slots`/`locale` 同类；provider
  替换会重启插件并释放旧的 `whileServed` watch/row，只保留一条 watch 路径。
- 浏览器 API 请求发送去掉前导 `/` 的 document-relative 路径（`api/dsh-gitbash/...`），
  Host 路由仍为绝对 `/api/...`；carrier 的 401/403 纯文本错误先读文本再尝试 JSON。
- 真机 UI（2026-12-30，DSH 0.4.0-rc.2，插件 0.5.1）已在真实 Chromium 中运行：中文/English
  两套设置行、浅色/深色、Shell/兼容控件、红字警告与展开 `高级与诊断` 全部渲染；
  UI DOM 文本含 `当前版本：0.4.0-rc.2`（6 张裁剪图停在 General 中段，**未包含页脚**）；
  6 张只裁剪设置弹层的干净截图位于
  `docs/images/settings-row-0.5.1-{zh,en}-{light,dark,advanced}.png`。截图包含设置弹层
  自身的左侧导航（设置/通用设置等），不含会话侧边栏、账号名、手机号或工作区列表。
  手动路径流程等更早证据保留在 0.2.x 的 SMOKE 文字中；含账号信息或过期 UI 的
  当前树/包的旧图已移除（旧提交、旧 tag 与已发布的历史包仍含；未重写历史）。
- 结果文本使用短标记 `[compat: bash runs outside the DSH file sandbox (session mode …)]`；
  工具描述明确它是**部署提示，不是命令 stderr**。

### 6.2.1 Windows shell 路径归一（Host 单层）

DSH Web 的 Assistant Markdown 在解析本地图片/文件链接时，会把 authored destination
交给 `fileMediaUrl` / `resolveWorkspacePath`（官方 `dsh-util-workspace-path`）。旧
版本对 Windows 的 `/d/...`、无冒号 `D/...` 等 shell 写法不能得到正确 Host 路径：
`D/...` 会被当相对路径拼出双根，`/d/...` 在 Windows Host 上被当当前盘根。

0.4.0 起插件**不改 UI、不 shadow slot**，整个修复只有一份共享语法和一个 Host
文件系统适配器：

- `src/shared/linkpath.ts` 的 `normalizeLinkPath(path, { cwd, windows })` 是唯一
  拼写语法：归一 `/d/...`、`/cygdrive/d/...`、无冒号且同盘符或大写盘符的 `D/...`、
  `D:\...` 与尖括号包裹；`cwd` 为 POSIX 时原样返回。插件只在 win32 加载。
- `src/host/fs-paths.ts` 的 `installFsPathCompat(ctx)` 在 apply 时对 raw
  `ctx.fs.resolve` / `lstat` 加包装（并监听 `internal/service`，覆盖稍后出现的
  `fs` 服务）。Cordis service 访问返回 traceable proxy，必须用
  `Symbol.for('cordis.original')` 找到 raw 实例再改方法；dispose 仅当当前方法仍是
  本插件 wrapper 时恢复原方法。
- `normalizeFsPath` 复用 `normalizeLinkPath`，并额外把 `~/...` / `/tmp/...` 映射为
  宿主 home/temp。`resolve` / `lstat` 对已知 Workspace root 下**任意边界**开始的
  别名后缀生成候选（`workspaceAliasCandidates`，如 `<root>\\D/GitHub/...` 与
  `<root>\\docs/D/GitHub/...`）。**已有字面路径永远优先**；仅当字面路径不存在且
  候选存在时采用。对裸盘符相对写法 `A/sub`，Host 先尝试字面 workspace 相对路径
  （`resolveWorkdir` 也如此），避免真实单字母目录被误重定向；非 abort 的 stat
  错误不当作“不存在”。Root 尾分隔符与 drive-root `D:\\` 归一；Root 来源为
  `opts.cwd`、`workingDirectory.get(agent.session)`
  与 session header cwd，因此 `/api/file` 没有 cwd 也能修调用。
- Assistant Markdown / 用户消息 / 文档预览不再有专门 wrapper：DSH 旧
  `resolveWorkspacePath` 生成的 `/D/...` 或双根路径会进入 `/api/file` 或 session
  file address 的 Host 文件 API，由同一个 `ctx.fs` 适配器修正成同一真实文件；
  DSH 文件工具、workspace-file RPC 和文件卡也走这条链。
- `resolveWorkdir` 与 legacy MSYS session cwd 同样走 `normalizeLinkPath`，故
  `D/...`、`/d/...`、`/cygdrive/d/...`、`D:\...`、尖括号、`~/...` 与 `/tmp`
  都能成为 Windows spawn cwd；原有 `C:foo`/UNC/device 拒绝规则保持不变。
- 回归：`tests/linkpath.test.mjs` 覆盖各写法 × 有无空格 × workspace 内/外；
  `tests/fs-paths.test.mjs` 用真实 Cordis service proxy、late
  `internal/service`、字面优先、双根/嵌套文档候选修复；`tests/env.test.mjs`
  覆盖 workdir 的 Windows/无冒号/POSIX/`~`/`/tmp`/MSYS session cwd 写法。
  0.3.2/0.3.3 曾以 `assistant-step` client wrapper 临时修复，0.4.0 已彻底移除
  该 wrapper、`dsh.client.inject`/`external` 与对应测试。2026-12-26 的 DSH
  0.3.0-rc.4 源码侧另有等价核心 resolver 修复 `c074fbdb4f`（插件不依赖它；它是
  未来版本的长期正确性兜底）。

### 6.3 诊断

- host 文件日志：`os.tmpdir()/dsh-gitbash.log`，一行一条（启动、发现、替换、路由、执行失败）。
- 设置页状态显示最近一次替换原因；执行失败的错误文本包含路径与修复建议。
- `/api` 路由始终返回 200 + `{ ok, ... }`，错误在 body 里，避免设置行因网络错误白屏。

---

## 7. 兼容与升级

- 运行时**不做版本号分支**；全部用服务/方法/字段特性探测（面向 0.4.x）。
  版本把关放在工具链：`engines.dsh`（安装/装载时由 DSH 校验）与 `compatcheck`
  （开发/升级时对部署产物核对）。
- 必需：host `tools.register`、agent `tools.restrict`、`systemPrompt.section`、
  `subprocess.spawn`、`agent.ctx`。
- **必需**：`sandboxPolicy.resolve`（会话模式唯一来源；缺失时替换阶段保留 pwsh，执行点 fail-closed）。
- 可选（缺失降级）：`jobs`（无则前台超时即杀）、`workingDirectory`（无则 `session.header.cwd`；**存在时其错误必须上抛**，不吞掉）、`shellEnv`（无则无 DSH_*；存在时 `ShellEnvError` 必须上抛）、`approval`（无则不 advertise 提权，执行点 fail-closed）、`connection`（无则路由无法挂载）、`shell.resolve`（无则回退默认 budget；有 `spec.workdir` 时无 session cwd 的 agentless 调用采用 shell 默认 cwd）。Client 的 `configForms` 是硬依赖（`export const inject = ['slots','locale','configForms']`）。
- 不再读取 `agentPresets` 来硬编码 `chat`；改用 `agent.ctx.get('tools').getAll(agent)`
  的实际可见工具（`pwsh` / `run_code`）决定替换或 deny bash。可选 `agents` 服务用于
  live 扫描/按 id 重同步；缺失时已 `agent/created` 的 pending 集合仍可重试。
- 关键裸字符串（事件名 `agent/created`、`tool/result.meta`、`[exit code:`、`[stderr]`、`jobId` 等）在测试里断言，避免“裸字符串等于没测”。
- `compatcheck` 脚本（0.4.0-rc.2 基线，使用 `semver`）：
  - 从本包 `engines.dsh` 读取声明的 semver range，用标准 `semver.satisfies(..., {includePrerelease:true})`
    校验部署的 `dsh/node_modules/@deepseek-ai/dsh/package.json`（与 DSH loader 一致，
    后续 `0.4.1-rc.1` 等预发布也可接受；`0.5.0-rc.1` 越界仍失败）；缺失
    或非 semver 的 runtime `version` 直接失败。同时核对部署 manifest 的 `engines.node`、
    当前 `process.versions.node`、`@deepseek-ai/schemastery` 与本插件一致；Electron-as-Node
    先 `process.noAsar = true` 再按 ASAR 裸字节读取；系统 Node 24.21.0 会被 `engines.node`
    正确拒绝（发布门禁使用 DSH 自带 Node 24.22.3）；
  - 对 `dsh-tool-bash`、`dsh-agent`、`dsh-tool-pwsh`、`dsh-system-prompt`、`dsh-tools`、
    `dsh-jobs`、`dsh-jobs-local`、`dsh-subprocess`、`dsh-working-directory`、`dsh-shell-env`、
    `dsh-sandbox`、`dsh-client-ui-settings`、`dsh-client-ui-settings-general`、
    `dsh-client-ui-theme`、`dsh-client-ui-renderer`、`dsh-client-locale`、
    `dsh-client-ui-react`
    的部署**全部 `lib/*.js` chunk** 做字符串/禁用旧码核对（含 promote 模板、8 语言提权文案、0.3
    以来的 `ToolArgsError`/`ToolContextUnavailableError`/`SandboxEscalationError`/
    `WorkingDirectoryError`/`ShellEnvError` 消息与身份、官方 `JobError`/
    `SubprocessError` code 列表、jobs-local 的 `attached`/`detach` 生命周期、`parent: exec.parent.token`、
    Client 的 `configForms` / slots renderer / locale / React page seed / `settings.general.item`、
    `guidance` retirement 文案、`host:'bound'` 的官方对照、当前 5 个公开主题 token；
    共 17 组；
  - DSH 升级后跑一次，漂移即报警。
- `package.json` 的 `dsh.bundle.platforms: ["win32"]` 让 DSH 在 profile
  装载前就拒绝/跳过非 Windows Host；`cordis.patch.yml` 的平台闸保留为第二道。

---

## 8. 测试

- **单元**（`node:test`，无 DSH）：
  - 发现：Git/MSYS2 flavor 识别、MSYS2 环境枚举（UCRT64/MINGW64/…）、WSL 排除、去重、版本解析、MSYS2 环境 bin 路径推断/显式不匹配拒绝。
  - 路径：POSIX↔Windows、`/tmp`、相对路径、非法绝对 POSIX、盘符相对 `workdir`（`C:foo`/`C:`）拒绝。
  - 环境：Git 的 `MSYSTEM=MINGW64`、MSYS2 的 `MSYSTEM=<env>` 与三段 PATH、`msystem`/flavor 不匹配拒绝、Cygwin 的 `MSYSTEM`/`MSYS2_PATH_TYPE` 及 `MSYSTEM_PREFIX`/`MINGW_*` 家族 tombstone、`BASH_ENV`/`BASH_FUNC_*`/`IFS` 等继承 shell 状态清除、未映射 POSIX session cwd 拒绝。
  - 渲染：stdout/stderr 合并、截断（含空流直接以 notice 开头）、退出码/信号/超时/停止/兼容标记、parseExitStatus。
   - 提权：参数配对、严格更宽、当前/更弱模式 no-op、未 advertise 字段 `ToolArgsError`、approval outcome 映射、8 语言 `displayReason`（en/zh/ja/es/fr/de/ru/pt）、read-only 下批准 `danger-full-access`。
  - 设置：默认值、volatile 读取、无效路径、相对 `bashPath` 拒绝、抛异常的 volatile getter 回退默认值。
  - 执行器：provider 失败映射为 job `failed`，而不是裸 `killed`。
  - 失败面：`workingDirectory` / `shellEnv` 错误必须上抛；取消的审批在 signal abort 后按 abort 处理；`where.exe`/`reg.exe` 绝对路径与最小环境。
   - 客户端：`whileServed` 生命周期（seat/release/re-seat）、硬注入 `configForms` 后旧 watch/row 随插件释放、doc-relative fetch URL、请求时序（stale `/state`/`/validate`/`/discover` 丢弃、保存或改草稿使在途 Test 失效）、加载中禁用控件、错误归属（失败刷新不覆盖用户错误）、未保存草稿的验证 notice 跨刷新保留、空候选清空、draft validate 的 `msystem:auto`、跨窗口配置变化触发刷新、坏响应形状、`decodeConfig` 引号；真实 React 19 服务端渲染设置行，真实 Chromium 真机复核。
   - 工具定义：参数/输出 schema 形状与 required 顺序、0.3 缺 `description` 执行/`presentCall` 兼容但模型 schema 仍 required、非对象实参的官方 `"arguments" must be an object` 错误、参数违规消息/身份、`sandbox_permissions` enum、strict 预审批拒绝、presenter 返回值与非法 args 软校验、null exit 标记、promote 文本（无交接句）、前台 job settle 后移除、prepare 失败原 error 透传、consume read 失败上抛、无 `value` 时的 promoted/background presenter 兜底（含 DSH spill footer）、job `exitCode`、`ctx.shell.resolve` budget。
   - 替换：`registerGlobalBash` 幂等注册/释放、动态 schema（host services 热变化）、invalid profile 注销/重新注册；工具唯一 `guidance`；缺 `subprocess`/`sandboxPolicy` 时拒绝注册并让 agent 保留 pwsh；无终端 preset `deny bash`；有 `pwsh`/`run_code` 才隐藏 pwsh；preset Standard↔Chat 往返；pending agent 在 volatile/discovery 后重试；agent/disposed 与插件卸载释放且不产生 per-agent host effect 泄漏。
   - 真实 DSH 契约（devDependencies 中的官方 `@deepseek-ai/dsh-tools`/`dsh-system-prompt`/`dsh-tool-registry-native`/`dsh-scope`）：在真实 Cordis `ToolsService` + `SystemPrompt` + `NativeToolRegistry` 上验证 agent/parent `restrict({deny:['bash']})` 能隐藏 inherited global bash 且 `tool:bash` guidance 变空，以及 `replaceTerminalTool` 后父层限制仍生效；验证真实 ToolsService 读取 getter 时 schema 随 jobs/shell 热变化、无终端 preset 被 deny bash、释放后 pwsh 恢复。
  - 路由：`ctx.get` 抛异常时不阻塞插件加载。
  - 打包：`dsh.bundle.platforms`、`engines.dsh`/`engines.node` 声明范围（`semver.satisfies` 边界测试：DSH 传 `includePrerelease:true` 接受下一预发布，Node 默认规则）、compatcheck 对**当前进程 Node** 的检查、patch 平台闸。
- **集成**（无 DSH 进程）：用真实 bash 跑 `executor`，**Git 与 MSYS2 各跑一遍**：
  - `echo`、`pwd`、`exit 3`、stderr、超时、真实 `SIGTERM` / `SIGKILL` 编码、工作区外写入（compat 预期）。
  - **MSYS2 profile**：`echo $MSYSTEM` 必须等于所选环境；`command -v gcc` 命中该环境（若装了 gcc）。
  - **Git profile**：`echo $MSYSTEM` 必须为 `MINGW64`。
  - 启动失败检测（模拟 stderr `*** fatal error - `）。
  - 后台 job 的 `output/read/kill/promote` 由 fake registry 单测覆盖（`tests/tool.test.mjs`）。
- **真机冒烟**（新 DSH 会话）：按 AGENTS §1 的 ①~⑥ 逐条；记录命令与结果。
  2026-10-18 在 DSH 0.2.1-rc.2、2026-11-06 在 DSH 0.2.2-rc.1、2026-11-14 在
  DSH 0.2.2-rc.3 上跑通（历史）：插件加载、
  `/api` state、`agent/created` 替换、模型工具目录只有 `bash`、真实 bash 调用、
  promote / 后台 / 子智能体与设置行；0.2.4 审计轮 31/31 场景 + 15/15 UI 检查，
  0.2.5 审计轮 13/13 手动路径 UI 流程，0.2.6 审计轮 read-only/审批/大输出/
  job kill/恶意环境清除与干净最终设置行；0.2.7 在 rc.3 上复验 settings route、
  工具目录、bash/compat、后台与 promote，并同步 rc.3 错误语义；0.2.8 完成
  全库审计、136 个测试、client 生命周期测试与 light/dark 设置行截图。2026-12-18 在
  DSH 0.3.0-rc.4 隔离 profile 上同步复验（见 §12.7）：150 个测试、selftest 14 项、
  真实 ToolsService/React 19 契约测试、真实 bash/后台/exitCode/promote、模型请求
  header/guidance、真实 Chromium 设置行。0.3.1 全量审计轮（见 §12.8）新增到
  178 个测试、apply 装配、环境凭据 scrub、compatcheck 的 semver/Node 门禁与
  6 张双语 light/dark/高级设置行截图。0.5.0 同步 DSH 0.4.0-rc.2 契约；
  0.5.1 审计轮（见 §12.9）新增到 **205 个测试**、17 组 compatcheck 与
  DSH 0.4.0-rc.2 的 6 张当前设置截图。详见 [SMOKE.md](SMOKE.md)。
- 测试导入 `lib/`，所以 `pretest`/`preselftest` 必须先构建；不要直接对 stale checkout 跑 `node --test`。

---

## 9. 打包与安装

- npm 包名：`@riverzh/dsh-gitbash`（DSH entry id 仍是 `dsh-gitbash`）；`0.1.0` 是内部实现基线，`0.2.0` 是首个公开发布版本，`0.2.1` 为审计修复版，`0.2.2` 修复 Windows 信号/`PWD` 与设置页浅深色，`0.2.3` 同步 DSH 0.2.2 契约，`0.2.4`/`0.2.5`/`0.2.6` 为三轮审计修复版，`0.2.7` 同步 DSH 0.2.2-rc.3 的错误语义与失败保真，`0.2.8` 为全库审计/回归/截图发布，`0.3.0` 同步 DSH 0.3.0-rc.4（global tools/guidance/React 19/Node 24.22.3/新错误语义/主题与 job exitCode），`0.3.1` 为全量代码/文档/截图审计发布（preset 工具面对账、热 schema、pending 重试、异步 workdir、fail-closed compat、semver/Node 兼容门禁与隐私截图清理），`0.3.2` 曾为 Assistant Markdown Windows shell 链接路径的 client-only 归一修复（`assistant-step` wrapper + `normalizeLinkPath`），`0.3.3` 把同一路径语法扩到 Host `ctx.fs`、`/api/file`、文件工具与 bash `workdir`（含 `~`/`/tmp` 与双根修复），`0.4.0` 删除 client slot/React wrapper 并把全部路径修复收敛到单一 Host 适配器（含文档预览嵌套候选），`0.4.1` 修复单字母相对目录被误当盘符别名、盘符根目录候选归一与 stat 错误吞掉，`0.4.2` 补全“尚待创建的新文件”也按已存在的字面父目录留在 workspace，`0.5.0` 同步 DSH 0.4.0-rc.2（engines/schemastery/Cordis 版本、attached/detach job 生命周期、PTC parent token 继承），`0.5.1` 为全量审计修复版（绝对路径字面父目录、盘符根、自动发现 marker/PATH-only、MSYS 环境家族清理、未映射 POSIX session cwd、ToolsService 热替换、agentless shell 默认 cwd、分数 timeout presenter、客户端加载/草稿/刷新竞态、17 组 compatcheck）；License 为 `GPL-3.0-only`。
- `package.json`：
  - `"type":"module"`，`main: "lib/index.js"`，`exports: { ".": ..., "./client": ... }`。
  - `"dsh": { "bundle": { "platforms": ["win32"], "patch": "./cordis.patch.yml" }, "client": { "platform": "web" } }`。
  - `"engines": { "node": "^24.22.3 || >=26.13.1", "dsh": "^0.4.0-rc.2" }`（下界与当前 DSH 精确一致；0.4.x 上界由 caret 约束）。
  - 依赖：`@deepseek-ai/schemastery`（`~3.21.0`，与 DSH 0.4.0-rc.2 的 runtime 一致）；dev：esbuild/typescript/@types/react 19、react 19、react-dom 19、`semver ^7.8.6`（compatcheck 解析标准范围），以及用于真实契约测试的官方 `dsh-tools`/`dsh-system-prompt`/`dsh-tool-registry-native`/`dsh-scope`（`0.4.0-rc.2`）/`cordis`（`~4.3.0`）（仅测试，不进入运行时依赖）。
  - DSH 0.4 job 契约：前台 job 以 `attached: true` 注册（隐藏于 `job_list`），超时提升前调用 `jobs.detach()` 再读取，仍运行的取消/停止路径也 `detach()`，已结算前台 job 仍 `remove()`；`JobSpec.description` 携带 bash description。
  - DSH 0.4 sandbox policy：`resolve({ session, parent? })` 的 `parent` 传嵌套执行的 `ToolExecution.parent.token`，父级提权可继承；本插件仍不声明 `host: 'bound'`，仅本地 Windows。
  - DSH 0.4 的 `sandboxPermissionsDescription` / `ESCALATION_SCHEMA_FIELDS` 位于 `@deepseek-ai/dsh-sandbox` 的部署 bundle，compatcheck 已改查该处。
- `cordis.patch.yml`：
  ```yaml
  - insert:
      - id: dsh-gitbash
        name: '@riverzh/dsh-gitbash'
        disabled: !!js process.platform !== 'win32'
  ```
- 构建：host ESM（`packages: 'external'`）+ client classic CJS wrapper（`window.__ModuleLoader__.load`）+ sourcemap。
- 安装：`%DSH_CLI% plugin --profile desktop add link:D:/GitHub/dsh-gitbash-new`；`DSH_CLI` 指桌面自带 CLI（`%LOCALAPPDATA%\Programs\DeepSeek Harness\resources\runtime\cli\bin\dsh.cmd`），不是 npm 全局 0.1.7；重启 DSH；硬刷新浏览器。
- 卸载：`%DSH_CLI% plugin --profile desktop remove @riverzh/dsh-gitbash`；重启。
- 升级：改版本 + CHANGELOG；`compatcheck` 对当前 DSH 跑一遍；重装并重启。

---

## 10. 风险与未决

| 风险 | 处置 |
|---|---|
| Git for Windows / MSYS2 的环境差异（`MSYSTEM`、PATH、多环境共用 bash.exe） | 用 shell profile 区分；`bashPath + msystem` 双字段持久化；不匹配拒绝执行。 |
| Cygwin 行为差异 | 只做 best-effort，默认不选；UI 标注 experimental。 |
| 中文 Windows 的 stderr 编码/本地化 | 启动失败检测只认 MSYS 英文签名；其余输出原样展示。 |
| 设置表单的 `mode` 字段缺失（0.2.1 起） | 只用 `status/value/revision/writable`，不读 `mode`。 |
| 后台 job 在无 controller 的组合里不可用 | feature-detect；admission 失败退回前台 deadline kill。 |
| `minimal` preset 的 persistent shell 被隐藏后模型失去“持久状态” | 明示 one-shot 语义；不承诺持久 shell（README 写清）。 |
| 安全：compat 下 bash 完全访问 | 红字 + 结果标记 + read-only 拒绝 + strict 可选；不静默。 |
| DSH 升级导致 `agent/created`/`tools.restrict`/`tools.register` guidance 变化 | 裸字符串测试 + 真实 ToolsService 契约 + compatcheck；失败只跳过替换，会话仍可用 pwsh。 |
| 0.3 remote execution host | 工具不声明 `host:'bound'`；远端调用 `HOST_UNSUPPORTED` 安全拒绝，README 明示非目标。 |

---

## 11. 验收（对应 AGENTS §1）

1. 新会话工具目录只有 `bash`、无 `pwsh`；`bash -c 'echo ok'` 真实执行。
2. workspace-write + compat auto：`echo > 工作区内` 成功；结果明确标注“完全访问”；文件工具仍受沙箱。
3. `workdir` / 后台 / promote / kill / 提权 / 终端卡片逐项对齐官方 tool-bash。
4. 设置页自动发现 Git + MSYS2 两套 profile、下拉、MSYS2 环境下拉、校验、持久化；打开瞬时。
5. 单元 + 集成 + 真机冒烟全绿。
6. README / CHANGELOG / AGENTS / 本文同步。


---

## 12. 真机验证

### 12.1 2026-10-18，DSH `0.2.1-rc.2`（历史基线）

| 项 | 结果 |
|---|---|
| 插件加载 / 发现 / 路由 | ✅ `apply` + 7 个 profile + 3 条 `/api` 路由 |
| per-agent 替换 | ✅ `replace: applied`，`tool:pwsh` 被清空 |
| 模型工具目录 | ✅ 只有 `bash`；`pwsh` 命中 0 |
| params/output schema | ✅ 标准 JSON Schema；曾因 DSL 形态真机报错，已修 |
| 真实命令 | ✅ `echo LIVE_BASH_OK` → stdout `LIVE_BASH_OK` |
| `meta.cwd` | ✅ `D:\GitHub\dsh-gitbash-new` |
| 权限 | 测试会话 `workspace-write` + `compat: auto`，结果带 `[compat: ...]` |
| MSYS2 | ✅ 模型回合、后台任务、子智能体全链路真机跑通（UCRT64） |
| Git 子智能体 / 后台 | ✅ child bash、`job/registered`/`job/settled`、`meta.cwd` 全部核对 |
| 设置 UI | ✅ 实际截图；Shell 下拉切 Git/MSYS2 写入并读回成功 |
| 后台/子智能体 UI | ✅ 标题栏 `1 个后台任务` / `1 个子智能体`，命令卡/子智能体卡正常（MSYS2 截图） |
| Git UI 卡片 | ✅ 与 MSYS2 同一 `bash` 契约；事件/`meta.cwd` 逐条核对，未单独截图 |

复跑步骤与原始事件见 [SMOKE.md](SMOKE.md)。测试 profile/端口均为独立实例，不影响桌面会话。

### 12.2 2026-11-06，DSH `0.2.2-rc.1`（历史基线）

测试 profile `gitbash-022`（web 模板 + `link:D:/GitHub/dsh-gitbash-new`，插件 `0.2.3`），
端口 `56123`；每个场景独立会话；真机为 DSH Desktop 自带 CLI `0.2.2-rc.1`。

| 项 | 结果 |
|---|---|
| 装载 / 发现 / 路由 | ✅ `apply` + 7 个 profile + 3 条 `/api` 路由；`/state` 返回 effective `git|...|MINGW64` |
| 模型工具目录 | ✅ 32 个工具中含 `bash`；`pwsh` 命中 0；`tool:bash` 提示词存在、无 PowerShell |
| 真实命令 | ✅ `echo LIVE022_OK; echo MSYSTEM=$MSYSTEM; pwd` → `LIVE022_OK` / `MINGW64` / `/d/...` |
| `meta.cwd` | ✅ `D:\GitHub\dsh-gitbash-new` |
| promote（0.2.2 新文本） | ✅ `timeoutMs:1500` + `sleep 5` → `PROMOTE_BEFORE` + compat 行 + `[still running after 1500ms; moved to background job …]`，**无**交接句 |
| 后台 + `job_output` | ✅ job `bash-…` → `BG022_OK`，`[status: completed, exit code: 0]` |
| 子智能体 | ✅ child `5d5dc315-…` 内 `bash` 可用；`SUB022_OK`；`send_message` 回父会话 |
| 设置行（真实 Chromium） | ✅ 标题、Git/MSYS2 选择、兼容、红字、高级诊断、`当前版本：0.2.2-rc.1` 全部渲染 |
| 设置写入 | ✅ UI 切到 MSYS2 UCRT64 → `/state` 读回 `bashPath=C:\msys64\usr\bin\bash.exe`、`msystem=UCRT64`；新会话 `MSYSTEM=UCRT64` |
| 兼容告警 | ✅ workspace-write 会话每结果带 `[compat: ...]`；strict 拒绝已在 0.2.4 审计轮实测（见 §12.3） |
| compatcheck | ✅ 运行时 `0.2.2-rc.1`（floor `0.2.2-0`），8 组 Host/Client 契约 token 全过 |

未覆盖：0.2.2 上重跑“受限令牌启动 MSYS2”（见 §2.1 源码级复核）、read-only 的实机点击、
浅色主题截图（0.2.1 已有，0.2.2 设置行渲染路径未变）。

### 12.3 2026-11-06，0.2.4 审计回归（DSH `0.2.2-rc.1`）

独立 profile `gitbash-audit`（web 模板 + `link:` 当前仓库，端口 `56124`）：

| 项 | 结果 |
|---|---|
| API/场景检查 | ✅ 31/31：state/discover（7/7 探测到版本）/validate；Git 直连、promote 新文本、后台 + `job_output`、`SIGTERM` 归一化、相对 `workdir`、子智能体（child 只有 bash、无 pwsh、执行成功） |
| 设置行 UI（真实 Chromium，干净加载） | ✅ 15/15：三组下拉、MSYS2 UCRT64 切换并读回、strict 写入/回退、高级诊断、无 console 错误、无失败请求 |
| strict 拒绝 | ✅ 新会话在 strict + workspace-write 下返回 `bash cannot run under the Windows file sandbox…`，未执行 `SHOULD_NOT_RUN` |
| 设置持久化 | ✅ profile `cordis.patch.yml` 读回 `bashPath: C:\msys64\usr\bin\bash.exe` / `msystem: UCRT64` / `compat: auto` |
| 绝对路径校验 | ✅ `/validate` 对相对路径返回 `bashPath must be an absolute path` |
| 单测 / compatcheck | ✅ 90/90、selftest 10/10、compatcheck 8 组全过 |

未覆盖：read-only 的实机点击与提权审批弹窗（单测覆盖）、受限令牌启动 MSYS2 的
0.2.2 重跑。

### 12.4 2026-11-06，0.2.5 第二轮审计（DSH `0.2.2-rc.1`）

独立 profile `gitbash-r2`（web 模板 + `link:`，端口 `56126`）：

| 项 | 结果 |
|---|---|
| 单测 / 自测 / 契约 | ✅ 95/95、selftest 10/10、compatcheck 8 组 |
| 手动路径 UI（真实 Chromium） | ✅ 13/13：Git 时 MSYS2 下拉禁用；输入 MSYS2 路径 → `msystem` 自动复位 `auto`、生效 MSYS2、下拉启用；再输入 Git 路径 → 复位 auto、生效 Git、下拉禁用；无 console/网络错误 |
| API 场景 | ✅ Git 直连（`R2_OK`/`MINGW64`）、promote 新文本、SIGTERM、后台 + `job_output` |
| 盘符相对 workdir | ✅ 模型传 `workdir:"C:foo"` → `workdir "C:foo" is drive-relative…`，未执行 |
| 发现探测 | ✅ 空环境探测 7/7 版本（Git 5.3.15；MSYS2 5.3.20） |
| 单测新增 | ✅ presenter 无 `value` 兜底（promoted/background）、盘符相对、Cygwin msystem 拒绝、抛异常 getter、抛异常 `ctx.get` |

未覆盖：read-only 实机点击、提权审批弹窗、0.2.2 受限令牌启动 MSYS2 重跑。

### 12.5 2026-11-06，0.2.6 第三轮审计（DSH `0.2.2-rc.1`）

同一台机器、独立 profile `gitbash-r3`（`link:` 当前仓库，端口 `56128`）：

| 项 | 结果 |
|---|---|
| 单测 / 自测 / 契约 | ✅ 97/97、selftest 10/10、compatcheck 8 组、`pnpm audit --prod` 干净 |
| read-only 拒绝 | ✅ 真实 Chromium 会话；bash 返回 `bash cannot run in a read-only session…`，`READONLY_SHOULD_NOT_RUN` 未执行 |
| 提权允许 | ✅ read-only → `danger-full-access` 审批；`echo ESCALATION_APPROVED` 成功，结果无 compat（真实 danger） |
| 提权拒绝 | ✅ 拒绝后命令未执行，模型收到“user rejected…” |
| workspace-write 提权 | ✅ read-only → `workspace-write` 审批通过后命令成功，结果带 `[compat: … (session mode workspace-write)]` |
| 大输出 | ✅ `seq 1 20000`：108,894 字节 spill 文件完整；模型结果保留尾部 `20000` + `[output truncated; full output: …]` |
| `job_kill` | ✅ 后台 `sleep 30` 被 kill，`job_output` 返回 `[status: killed, killed before exit; audit kill]` |
| `/tmp` workdir | ✅ `pwd=/tmp`、`TEMP=/tmp` |
| 恶意宿主 shell 环境 | ✅ 以 `BASH_ENV` + `BASH_FUNC_evil` 启动 DSH；子命令 `BASH_ENV=UNSET` / `CLEAN` / `FUNC_GONE`，marker 未生成 |
| 最终设置行 | ✅ 全新 Chromium profile：行存在、3 个下拉、无 console 错误（旧复用页面的 DSH session/HMR 噪声不计入插件） |
| 新增单测 | ✅ 环境清除、MSYS2 环境 bin 推断/拒绝、provider failure→failed、presenter 文本兜底、COMPAT 单一来源 |

未覆盖：0.2.2 受限令牌启动 MSYS2 重跑；Cygwin 无本机安装，仅单测/路径逻辑覆盖。

### 12.6 2026-11-14，0.2.7 同步复验 / 0.2.8 审计（DSH `0.2.2-rc.3`）

已有 `gitbash-uitest` profile（`link:D:/GitHub/dsh-gitbash-new`，配置 MSYS2
UCRT64），独立端口 `56127`；桌面 profile 未改动。

| 项 | 结果 |
|---|---|
| 单测 / 自测 / 契约 | ✅ 136/136、selftest 13/13、compatcheck 12 组（运行时 `0.2.2-rc.3`，floor `0.2.2-rc.3`） |
| 装载 / 发现 | ✅ `/api/dsh-gitbash/state` 200；`effective = msys2|c:\msys64|UCRT64`；7 个候选 |
| 工具目录 | ✅ 40 个工具，含 `bash`、无 `pwsh`；`required = ["description","command"]`（新构建证据） |
| system prompt | ✅ 含 `tool:bash` 的 marker 句，无 PowerShell 文案 |
| MSYS2 直连 | ✅ `LIVE027_OK` / `MSYSTEM=UCRT64` / POSIX `PWD`，compat 尾注 + `meta.cwd` |
| 后台 + `job_output` | ✅ `BG027_OK` / `[status: completed, exit code: 0]` |
| promote | ✅ `[still running after 1000ms; moved to background job …]`（rc.3 文本，无交接句） |
| rc.3 参数错误 | ✅ `Error: invalid arguments: invalid timeoutMs: expected a positive number, got 0` |
| 设置行（真实 Chromium/CDP） | ✅ 0.2.8 重新打开 设置 → 通用设置：默认紧凑行、Git/MSYS2 下拉、红色兼容提示、`高级与诊断`、`当前版本：0.2.2-rc.3`；当时 light/dark 各截图一张（历史图已在 0.3.1 清理） |
| 0.2.8 审计 | ✅ host/client/release 三份独立审计；修复 where/reg 裸名执行、null exit 标记、enum、strict 预审批、插件卸载残留、client whileServed/竞态/错误归属/可访问性等；136 测试 + 13 selftest |
| 未覆盖 | rc.3 上未重跑 Git profile、子智能体、read-only/审批 UI（rc.1 证据 + 单测覆盖）；原生下拉展开图仍沿用 0.2.1（token 未变，闭控件已重拍）；HMR/高对比度未真机复验 |

### 12.7 2026-12-18，0.3.0 同步（DSH `0.3.0-rc.4`；历史提交证据）

隔离 `DSH_HOME=.tmp/dsh-home`、`gitbash-audit` profile（web 模板 + `link:D:/GitHub/dsh-gitbash-new`），
端口 `56147`；桌面 profile 与桌面会话未改动。使用 DSH 自带 Node `v24.22.3`。模型
request 组装使用了临时复制到隔离 home 的凭据，服务端返回 402 配额错误，未完成助手文本回合。

| 项 | 结果 |
|---|---|
| 单测 / 自测 / 契约 | ✅ 150/150、selftest 14/14、compatcheck 13 组 + manifest/Node/schemastery 核对（运行时 `0.3.0-rc.4`，range `^0.3.0-rc.4`） |
| 隔离真机载入 / 发现 | ✅ DSH CLI `plugin add link:`；`/api/dsh-gitbash/state` 200，`effective = git|c:\program files\git|MINGW64`，7 个候选，`capability.backgroundJobs = true` |
| 真实工具执行 | ✅ 临时 DSH 插件 probe 经真实 `ctx.tools.get('bash', agent).execute`：`LIVE030_BASH` / `MSYSTEM=MINGW64` / `/d/GitHub/...`；`compat=true`，`sessionMode=workspace-write`，sandbox=`danger-full-access denied:false` |
| 工具目录与 prompt | ✅ 模型请求 header 有 `bash`、无 `pwsh`；`parameters.required=["description","command"]`；system prompt 含 `Check the [exit code: N] marker` + compat 安全提示，无 PowerShell 文案（指导来自工具 `guidance`）；真实 `chat` preset probe：preset=chat、hasBash=false、guidanceHasExit=false |
| 后台 job | ✅ `run_in_background` 返回 job id；完成 view `status: completed`、`detail: exit code: 3`、`exitCode: 3`，retained output 为 `LIVE030_BG\n` |
| promote | ✅ `timeoutMs: 200` 的前台调用返回 `kind: promoted`、`LIVE030_PROMO_BEFORE` 与 job id；等待后 view completed `exitCode: 0` |
| 设置行（真实 Chromium/CDP） | ✅ 0.3.0 新设置 modal：经账号菜单 → 设置 → 通用设置，行标题、Shell、兼容、红字警告、`高级与诊断`、`当前版本：0.3.0-rc.4` 全部出现；零 console error；当时截图已由 §12.8 的 0.3.1 双语/双主题/高级截图替换 |
| 未覆盖 | 模型 assistant 文本回合（402 配额）、远端 exec-host、0.3.0 上 light/dark 双主题/原生下拉展开新截图、MSYS2 在 0.3.0 上重跑；均以单测/旧证据或明确非目标记录 |

### 12.8 2026-12-18，0.3.1 发布前全量审计（历史，DSH `0.3.0-rc.4`，插件 `0.3.1`）

0.3.0 提交后进行的第二轮全量审计（4 路只读：host、client/发布、docs/截图、
对抗性测试）并修复全部发布阻断与重要发现。完整命令/证据见
[SMOKE.md § 0.3.1](SMOKE.md#031-发布前全量审计复验2026-12-18)。

| 项 | 结果 |
|---|---|
| 单测 / 自测 / 契约 | ✅ 178/178、selftest 14 项、compatcheck 13 组 + manifest/Node/schemastery（DSH Node v24.22.3）；系统 Node v24.21.0 被 `engines.node` 正确拒绝 |
| 工具面审计 | ✅ 无终端 preset 显式 `deny bash`；标准 `pwsh`/PTC `run_code` 才隐藏 pwsh；preset 切换释放旧限制后重分类；pending agent 在 volatile/discovery/新事件后重试；invalid profile 注销全局 bash 并恢复 pwsh |
| 动态服务/schema | ✅ 全局工具 getter 随 jobs/shell 热变化；真实 `ToolsService` 测试验证投影；真实标准会话 31 工具、`bash` 在而 `pwsh` 不在，Chat 0 工具 |
| 真实执行 | ✅ 无 description 的 `echo ...; exit 3` → `MSYSTEM=MINGW64`、`exitCode=3`、compat/workspace-write；后台 `echo LIVE031_BG; exit 3` → completed/exitCode 3/detail；临时 probe 经真实 `ctx.tools.get('bash', agent).execute` |
| 安全/生命周期 | ✅ agent/preset release 幂等、无 per-agent host effect；异步 workdir 拒 UNC/设备路径且可 abort；compat 读取失败回退 strict；`ensure` 捕获异常；环境凭据 scrub canary 回归 |
| 真实 UI | ✅ 隔离 profile 的 DSH 0.3.0-rc.4 General 设置弹层：中文/English、浅色/深色、高级与诊断 6 张 824×800 纯弹层截图；不含侧边栏/账号名；旧 12 张含隐私/过期截图从当前树与 0.3.1 包移除（旧提交/旧 0.2.x npm 包仍含） |
| 未覆盖 | 0.3.1 真机未重跑 MSYS2、子代理、审批弹窗、read-only/strict UI、原生 select 展开与远端 host；preset 切换/pending 重试以单元与真实 ToolsService 契约覆盖，未做 UI/API 逐步真机操作；模型 assistant 文本仍受 provider 配额限制 |

### 12.9 2026-12-30，0.5.1 全量审计（DSH `0.4.0-rc.2`，当前基线）

0.4.0-rc.2 升级后对 host/client/scripts/tests/docs 做多路只读审计并完成两轮修复
复审；完整证据与未覆盖项见 [SMOKE.md § 0.5.x](SMOKE.md)。

| 项 | 结果 |
|---|---|
| 单测 / 自测 / 契约 | ✅ 205/205、selftest 14/14、compatcheck --require 通过（17 组 + manifest/Node/schemastery，DSH Node v24.22.3）；系统 Node v24.21.0 按设计被拒绝 |
| Host 修复 | ✅ 绝对路径工作区别名候选遵守字面父目录优先；盘符根 root 保留 `D:\`；ToolsService 实例替换后重新注册；自动发现要求 marker 且 `where` 仅查 PATH；MSYS2 环境家族 tombstone；未映射 POSIX session cwd 拒绝；agentless 使用 shell 默认 workdir；分数 timeout promote presenter；stopJob 使用本次 timeoutMs |
| Client 修复 | ✅ 初始 `/state` 未返回时禁用控件；修改草稿使在途/已显示的 Test 失效；未保存草稿验证 notice 不被旧 saved problem 隐藏；跨窗口配置变化触发刷新；自动模式草稿不再误判为 saved |
| 测试补强 | ✅ 真实 Cordis ToolsService 二次 ensure 复用；jobs start→wait→detach→read 与 abort detach 顺序；新增 compatcheck jobs-local/renderer/locale/React 组；stale validate/discover、MSYS gcc 真 skip、PWD 精确两行、stopped/启动失败签名等 |
| 真实 UI | ✅ 隔离 DSH 0.4.0-rc.2 profile 的真实设置弹层：中文/English × light/dark/advanced 6 张 824×800 截图（`settings-row-0.5.1-*`）；语言、主题、展开高级诊断与 Shell/兼容/诊断文本均实测；无账号名/手机号/工作区列表，弹层自身左侧导航保留 |
| 未覆盖 | 0.5.1 未重跑 MSYS2/子代理/审批弹窗/read-only strict UI/远端 host 与模型 assistant 文本；这些以历史 0.2.x/0.3.x 证据与当前单测/契约覆盖记录，不写成当前通过 |
