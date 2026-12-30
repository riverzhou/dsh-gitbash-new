# AGENTS.md — dsh-gitbash-new 代理工作规范

> **本文件是 AI 代理进入本仓库的唯一指令入口。** 动手前先读完全文。
> 当前仓库处于「已实现、可安装、真机验证通过」阶段：项目目标见 §1，契约与坑见 §6。
> 维护原则：**每条规则都要有可机械检验的判据**；写不出判据的，不要写进来。

---

## 0. 当前状态（2026-12-30 实测）

| 项 | 实测值 |
|---|---|
| 仓库路径 | `D:\GitHub\dsh-gitbash-new` |
| Git | 分支 `master`；`user.name=River Zhou`，`core.autocrlf=true` |
| 文件 | 插件源码 + 构建产物 `lib/` + 文档/测试/脚本（见 §3） |
| 源码 / 技术栈 | TypeScript（host ESM + client bundle）+ esbuild；`lib/` 已构建并入库 |
| 项目定位 | ✅ **已确定并实现**（见 §1；设计见 `docs/DESIGN.md`） |
| 版本 / 许可 | `0.5.1` / `GPL-3.0-only` |
| 验证 | `pnpm test` 205/205（含真实 DSH ToolsService 限制/动态 schema 契约、React 19 渲染、apply 装配、环境凭据 scrub、Host `ctx.fs` 路径适配与 Cordis 代理、job attached/detach 与 PTC parent token 覆盖）；`pnpm selftest` 14/14；用 DSH Node 跑 `compatcheck --require` 通过（运行时 `0.4.0-rc.2`，range `^0.4.0-rc.2`，17 组部署产物含 `dsh-jobs-local`/renderer/locale/React + manifest/Node/schemastery 核对）；系统 Node v24.21.0 被 `engines.node` 正确拒绝。2026-12-30 DSH 0.4.0-rc.2 升级复核与 0.5.1 审计：隔离 profile 的真实设置弹层已重拍 6 张中文/English×light/dark/advanced 截图；0.5.0 tarball 热重载成功且真实 bash 调用成功；历史 0.3.1 隔离真机（standard 31 工具、Chat 无终端、Git Bash/MINGW64/exit 3、后台 job、guidance）与模型 assistant 未测记录见 `docs/SMOKE.md` |
| 平台 | Windows 10（19045）/ Git for Windows 2.56（bash 5.3.15）/ MSYS2 5.3.20（UCRT64） |
| 运行时 | 系统 Node v24.21.0（低于新 DSH 下限，仅 pnpm 包装）；DSH 自带运行时 Node v24.22.3；DSH 桌面运行时 `0.4.0-rc.2`（compatcheck 2026-12-30 实测；范围 `^0.4.0-rc.2`） |
| 已知硬约束 | Git Bash/MSYS2 无法在 DSH Windows ACL 沙箱内启动；兼容模式策略见 §1 与 README |

**构建/测试命令**：`pnpm install` → `pnpm build` → `pnpm check` → `pnpm test` → `pnpm selftest`，随后用满足 `engines.node` 的 Node 跑 `compatcheck`。本机系统 Node v24.21.0 低于下限，因此实际门禁为 `ELECTRON_RUN_AS_NODE=1 "$DSH_NODE_EXECUTABLE" ...`：
`node_modules/typescript/bin/tsc --noEmit`、`build.mjs`、`--test tests/*.test.mjs`、`scripts/selftest.mjs`、`scripts/compatcheck.mjs --require`。`pnpm compatcheck` 在系统 Node 上按设计 exit 1（并明确说明当前 Node 不满足范围）；不要把它误记为通过。
`src/` 改动后必须重新 `pnpm build`；`lib/` 是 `dsh plugin add link:` 实际加载的产物。

**仓库名与项目目标一致。** `dsh-gitbash-new` 是「DSH 的 Git Bash 支持」的新仓库；相邻仓库（如 `D:\GitHub\dsh-tweaks`、`D:\GitHub\dsh-searxng`）只能作为调研参考，**不得整段复制**当作本仓库的设计。

### 0.1 `/init` 不是 DSH 内置命令（实测）

- 早期的实测与当前 `0.4.0-rc.2` 源码核对都表明：`/init` 不是 DSH 内置命令（源码中没有该命令的注册），会被当作**普通消息**送到模型。
- 在本工作区，所有者用 `/init` 表达：**初始化或维护本仓库的 AGENTS.md**。
- 因此接到 `/init` 时：
  1. 先核对仓库现状与本文档；
  2. 只改文档，**不创建业务代码**；
  3. 有歧义先问，不猜。

---

## 1. 项目是什么 —— ✅ 已由所有者确认（2026-10-18）

| 项 | 内容 |
|---|---|
| 一句话目标 | 在 Windows 上给 DSH 一个**完整可用的 bash 终端环境**：用 **Git for Windows 或 MSYS2**（可选）取代默认 pwsh，同时保留 DSH 官方终端工具的全部行为（cwd / 后台任务 / 超时转后台 / 沙箱与提权 / 终端卡片 / PTC）。 |
| 交付物 | 一个可安装的 DSH 双面插件：host 半区（Git/MSYS2 profile 发现与校验、bash 工具、沙箱兼容、设置路由）+ client 半区（设置页、自动发现、MSYS2 环境选择、状态与诊断）；配套测试、中英 README、CHANGELOG、设计/冒烟文档。 |
| 明确不做的事 | 不改 DSH 源码/安装文件；不自动选 WSL 的 bash；不引入自定义 preset；不接管 `ctx.shell`（pwsh 保留）；Linux/macOS 上不注册任何行为。 |
| 技术栈 | TypeScript（host ESM + client bundle）、esbuild、React 19 页面种子、官方 `ctx` 服务契约（host 结构性窄化，不 import 官方包）；client 只用页面种子模块（React）；Node `^24.22.3 || >=26.13.1`。 |
| 最低 DSH | **0.4.0-rc.2**，声明为 `^0.4.0-rc.2`（以 0.4.0-rc.2 的源码与桌面运行时为基线；用特性探测读取服务）。 |
| 「怎么算做完」 | ① 新会话的模型工具目录里**只有 `bash`、没有 `pwsh`**，且 bash 命令能真实执行（真机已验证）；② **安全决策如实落地**：`workspace-write` 下 bash 以完全访问运行并在结果/设置页显式标注，`read-only` 拒绝，文件工具仍受官方沙箱（真机已验证 workspace-write；read-only/strict 由单元测试覆盖）；③ `workdir` / 后台任务 / 超时转后台 / 沙箱提权 / 终端卡片与官方 tool-bash 逐项对齐（单测 + 真机 tool call/meta.cwd）；④ 设置页能自动发现、校验、持久化 **Git 与 MSYS2** profile；⑤ 单元/集成测试与真机冒烟全绿；⑥ 安装/卸载/升级路径有文档。 |

> **验收口径**：上面的 ①~⑥ 每条都要有可复现的检验步骤；无法检验的条目不算完成。
> **安全决策（所有者 2026-10-18 拍板：体验优先）**：Git Bash/MSYS2 在 OS 层无法与 DSH 的 Windows ACL 沙箱共存；`compat: auto` 下 `workspace-write` 会话的 bash 以完全访问运行（结果带 `[compat: ...]`），`read-only` 拒绝，`compat: strict` 仅允许 `danger-full-access`。不得静默降级。

**设计约束（所有者原话）**：尽量复用 DSH 官方机制、方便跟进官方升级；参考 `dsh-tweaks` 但**完全重头设计**；用户体验优先：功能强、配置简单、安全可靠。

---

## 2. 铁律（不依赖技术栈，现在即生效）

1. **不猜项目**：§1 为空时，不得新增顶层目录、不得引入依赖、不得写业务代码；需要信息就直接问所有者。
2. **单一事实来源**：参数 / 常量 / 契约只在**一处**定义，其它位置只引用。
   出现第二份拷贝即为缺陷，不是风格问题。
3. **变更留痕**：每个有意义的变更**单独提交**，提交信息写清「改了什么 / 为什么 / 影响面 / 未完成」。
4. **提交前必须看 `git show --stat`**：逐行确认每个改动都在预期之内。
   ⛔ 禁止无脑 `git add -A` —— 它会把**你没有动过的删除**一起提交。
5. **删除必须有白名单**：删除前先取「当前已跟踪文件清单」当白名单；
   删完再跑一次 `git status`，**任何 `D` 条目都必须先解释、再提交**。
6. **如实报告结论**：严格区分「**未检验**」/「**不可判**」/「**不成立**」。
   ⛔ 证据不足时记「未检验」，**不得**记「通过」。
   ⛔ 不得把推测写成事实。
7. **文件编辑只用专用工具**（read / edit / write），shell 只负责跑命令。
   ⛔ 不用 shell 做字符串替换式编辑；提交信息含特殊字符或多行时一律用 `-F <文件>` 传入。
8. **入库边界**：源码与全部文档入库；数据 / 缓存 / 产物 / 密钥**不入库**。
   引入 `.gitignore` 时按本条执行。

---

## 3. 目录约定

当前（2026-12-30，已实现）：

```text
dsh-gitbash-new/
├── AGENTS.md              # 本文件：代理指令入口
├── README.md              # English manual: install / security / usage / troubleshooting
├── README.zh.md           # 中文手册：安装 / 安全 / 用法 / 设置 / 排障
├── CHANGELOG.md           # 版本留痕
├── LICENSE                # GPL-3.0-only
├── .gitignore             # 忽略 .tmp / node_modules 等本地数据
├── pnpm-lock.yaml         # pnpm 11 lockfile
├── package.json           # npm 包名 @riverzh/dsh-gitbash；dsh.bundle / dsh.client / engines.dsh
├── pnpm-workspace.yaml    # pnpm 11 的 allowBuilds（esbuild）与 16 条 minimumReleaseAgeExclude
├── tsconfig.json          # strict + allowImportingTsExtensions + react-jsx
├── build.mjs              # host ESM + client classic CJS wrapper + sourcemap
├── cordis.patch.yml       # bundle patch：仅 win32 挂载
├── src/
│   ├── index.ts           # host 入口：apply / Config / 路由 / 替换 / 纯逻辑导出
│   ├── shared/protocol.ts # host/client 共用 wire 常量与类型
│   ├── shared/linkpath.ts # Windows shell 路径归一（host/client 单一入口）
│   ├── host/
│   │   ├── types.ts       # DSH 0.4.0-rc.2 契约的结构性窄化（不 import 官方包）
│   │   ├── settings.ts    # schemastery Config（volatile）
│   │   ├── discover.ts    # Git/MSYS2/Cygwin profile 发现、WSL 排除、校验
│   │   ├── env.ts         # MSYSTEM/PATH 隔离、POSIX↔Windows、workdir
│   │   ├── escalation.ts  # 官方提权语义的本地窄化实现
│   │   ├── errors.ts      # 官方错误身份（name/code）的本地镜像
│   │   ├── executor.ts    # ctx.subprocess 封装：deadline/collect/启动失败检测
│   │   ├── jobs.ts        # job sources / outcomes / cancel
│   │   ├── render.ts      # 结果文本、标记、截断、compat note
│   │   ├── bash-tool.ts   # 工具定义（JSON Schema 参数/输出、execute、presenter）
│   │   ├── replace.ts     # 插件作用域 global bash + 动态 schema；per-agent/preset 对账、pending 重试与释放
│   │   ├── routes.ts      # /api/dsh-gitbash/{state,discover,validate}
│   │   ├── diag.ts        # %TEMP%\dsh-gitbash.log
│   │   └── fs-paths.ts    # Host ctx.fs 的 Windows 路径兼容（resolve/lstat 包装）
│   └── client/
│       ├── index.ts       # settings.general.item 注册 + configForms.whileServed
│       ├── row.tsx        # 设置行 UI
│       ├── store.ts       # config form + /api 状态
│       ├── api.ts         # 同源 fetch
│       ├── locales.ts     # zh/en
│       └── types.ts       # 客户端契约窄化
├── tests/
│   ├── helpers/           # fake / real subprocess
│   └── *.test.mjs         # 205 个 node:test 用例（含真实 Git/MSYS2、官方 ToolsService 契约、React 19、apply 装配、Host 路径适配）
├── scripts/
│   ├── selftest.mjs       # 纯逻辑自测
│   └── compatcheck.mjs    # 对 app.asar 里的官方产物做契约字符串核对；semver/当前 Node 门禁
├── docs/
│   ├── README.md          # 文档索引
│   ├── DESIGN.md          # 设计定稿
│   ├── SMOKE.md           # 真机冒烟记录
│   └── images/            # 当前 0.5.1 中英文 light/dark/advanced 设置弹层截图（6 张）
└── lib/                   # 构建产物（入库；`dsh plugin add link:` 直接加载）
    ├── index.js
    └── client.js
```

- 新增顶层目录或文件时，**必须同时更新本节**。
- `src/` 与 `lib/` 必须同步：改了 `src/` 就要 `pnpm build`，否则实际加载的仍是旧产物。
- `lib/` 入库是有意的：`link:` 安装与 git 安装都直接读取它；`prepack` 也会重建。

---

## 4. 文档纪律

- 根目录：`README.md`（英文手册）/ `README.zh.md`（中文手册）面向人类，`AGENTS.md` 面向代理（规则/契约/坑），`CHANGELOG.md` 记版本；分工不重复。
- 两份 README 必须**结构同步、事实同步**（命令/参数/限制/截图/链接）；只改一份视为未完成。
- `docs/README.md` 是 **docs 目录的唯一索引**；`docs/DESIGN.md` 是契约与设计的单一事实来源，`docs/SMOKE.md` 是真机证据。
- 文档与代码**同一次提交**，不分开。
- 契约变更必须同时改 `docs/DESIGN.md` 与 `AGENTS.md` §6（如涉及）。
- ⛔ **禁止「影子文档」**：`docs/` 下任何存在但未在 `docs/README.md` 登记的文档，视为不存在。

---

## 5. 交接清单

每个新会话开始：

- [ ] 读 §0、§1、§6；`docs/DESIGN.md` 的 §2/§4 是安全与契约的最终依据。
- [ ] `git log --oneline -5` 与 `git status` 核对仓库真实状态（不要相信文档里的旧状态）。
- [ ] `pnpm test` 是否仍全绿；若失败，先修回归，再动新功能。
- [ ] 若 §0 的环境事实与会话实际不符，先更正 §0，再动手。

每次提交前：

- [ ] `pnpm check`、`pnpm test`、`pnpm selftest` 全过；再以满足 `engines.node` 的 Node 跑 `compatcheck --require`（本机用 `ELECTRON_RUN_AS_NODE=1 "$DSH_NODE_EXECUTABLE" scripts/compatcheck.mjs --require`；无 DSH 安装时 compatcheck 会失败，说明后改用 skip 并记录）。系统 Node v24.21.0 的 `pnpm compatcheck` 按设计失败，不得记为通过。
- [ ] `git status` / `git show --stat` 逐行核对；`lib/` 与 `src/` 同步。
- [ ] 文档（README.md / README.zh.md / CHANGELOG/DESIGN/AGENTS 按影响面）与代码同提交；两份 README 同步。
- [ ] 提交信息用 `-F`，写清「改了什么 / 为什么 / 影响面 / 未完成」。

发布（tag / GitHub / npm）：

- [ ] 工作区干净；`package.json` 版本、`tests/manifest.test.mjs` 版本、README/CHANGELOG 版本一致。
- [ ] `pnpm build` 后 `lib/` 与 `src/` 同提交；`npm pack --dry-run` 检查文件清单。
- [ ] 用一个临时 profile 安装 **pack 后的 tarball**（不是 link）跑一次 `/state` + 真实 bash。
- [ ] 提交 → `git tag -a vX.Y.Z -F <说明文件>` → push `master` + tag。
- [ ] `npm publish`（scoped public）；随后 `npm view @riverzh/dsh-gitbash@X.Y.Z version` 与从 npm 安装复验。
- [ ] 本地 npm 发布没有 provenance/attestation；要 attestation 必须在 CI（OIDC）里发布，发布后不能补。

---

## 6. 实现契约与坑（真机验证）

1. **替换挂载点与工具面对账（0.3.0 sync；0.3.1 审计重构）**：`bash` 只在插件作用域
   注册一次，带 `guidance: { section:'tool:bash', order:'TOOL_BASH', text:..., retirement:... }`。
   替换前用 `agent.ctx.get('tools').getAll(agent)` 检查原可见工具：有 `pwsh` 或 PTC
   `run_code` 才 `tools.restrict({ deny:['pwsh'] })` 并注册作用域内空 `tool:pwsh`
   section（带退休文案）；**没有终端的 preset（内置 Chat、自定义 Web-only）必须
   `restrict({ deny:['bash'] })`**，不能让全局 bash 扩大它的工具面。不要按 preset id
   硬编码 chat；所有决策都来自实际工具可见性。**绝不能在 `agent.ctx` 再注册 `bash`**：
   0.3 的 `tools.restrict` 只过滤 inherited tools，agent 自己层的注册会绕过
   preset/父层/子代理 allow/deny。监听 `agent/created`、`agent-preset/selected(sessionId, agentPreset)`、
   `agent/disposed({agent})`、`loader/volatile-update`；preset 切换先 release 旧限制
   再重分类，agent/disposed 与插件卸载释放 active map。首次 profile 暂不可用/工具未
   就绪的 agent 进入 pending（不能 `seen.add` 后永久跳过），后续 `/state`、`/discover`、
   volatile 或新事件都会重试；profile 变无效时注销全局工具并恢复 preset 的 pwsh。
   release 只挂 `agent.ctx.effect` + controller active map，**不要每个 agent 往长期
   插件 fiber 挂 host effect**（会泄漏）。
2. **工具 schema**：`parameters` 与 `output.schema` 都是**标准 JSON Schema**
   （`required` 是对象节点上的数组）。不能用 `defineTool` 的叶子 `required: true` DSL——
   真机曾报 `Invalid schema for function 'bash'`。
3. **终端卡片**：Web UI 不消费 `presentCall/presentResult`；它从工具名 `bash`、参数、
   结果文本标记、`tool/result.meta.cwd` 反推。`presentationMeta` 必须返回 `{ cwd }`。
4. **结果标记**：`[exit code: N]` / `[killed by signal: X]` 必须是最后一行；
   `[stderr]` 段头；截断提示带 spill 路径；compat 提示在标记之前，用
   `[compat: bash runs outside the DSH file sandbox (session mode …)]`。
5. **沙箱硬约束**：MSYS2 在 WRITE_RESTRICTED / Low 令牌下起不来；不要试图用
   `ctx.sandbox.confine` 包 bash，也不要偷偷放宽令牌。当前策略见 §1。
6. **PATH 隔离**：Git 与 MSYS2 的 `usr\bin` 不能互混；`composePath` 会按
   foreignRoots + 同根 sibling env 过滤。`MSYSTEM` 必须与 profile 匹配。
7. **启动失败检测**：`bash.exe` 可能以 exit 0 结束且无输出（MSYS2 fatal）；
   检测 `*** fatal error -` / `couldn't create signal pipe` 并改判失败。
8. **升级**：DSH 升级后跑 `compatcheck`（用满足 `engines.node` 的 Node）；裸字符串
   （事件名、标记、meta.cwd、`tool:bash`）在测试里断言，避免“裸字符串等于没测”。
   compatcheck 读取官方包 **全部 `lib/*.js` chunk**（共享 chunk 不再漏报），用
   `semver.satisfies` 核对 `engines.dsh` 范围与**当前 Node**，并核对部署 DSH manifest
   的 Node 引擎/`@deepseek-ai/schemastery` 是否与本包一致。缺 DSH `version` 必须
   `failed=true`；`--require` 在 Electron-as-Node 下先设 `process.noAsar=true`
   才能读归档字节。系统 Node 24.21.0 的 `pnpm compatcheck` 按设计失败。
9. **设置**：entry Config + `.volatile()`；namespace = entry id `dsh-gitbash`；
   `configForms.get(entryId)`；不要读 0.2.1 起已删除的 `snapshot.mode`。
10. **JS/TS**：host 是 Node ESM（target node24）、client 是经典 CJS 工厂；client 只允许
    require react / react/jsx-runtime 等页面种子模块；client 入口必须声明
    `inject: ['slots','locale','configForms']`。React 19 是当前页面种子：dev 依赖
    `react`/`react-dom` `^19.3.1`、`@types/react` `~19.3.2`、`@types/react-dom`
    `~19.3.0`；启动测试必须用真实 React 19/JSX runtime（`tests/client-react19.test.mjs`）。
11. **Git 的 `bin\bash.exe` 是 launcher**：会按安装自带的 UCRT64 重置 `MSYSTEM`/PATH，
    覆盖我们传入的 `MINGW64`。`profileFromPath` 必须归一化到 `usr\bin\bash.exe`；
    真机曾因此让 Git 会话显示 `MSYSTEM=UCRT64`。
12. **Windows 信号编码**：Git Bash/MSYS2 自杀信号在 Windows 退出码里是
    `signalNumber << 8`（`SIGTERM` → 3840），Node 的 `signal` 恒为 null。
    `normalizeWindowsExit` 必须把这种码归一化为信号名；正常 `exit N` 被截断到
    0..255，`0xC0000005` 等崩溃码低位非 0，不能误判。
13. **`PWD` 继承**：宿主可能导出 Windows `PWD`，bash 会信任它并让 `$PWD`/`pwd`
    变成 `D:/...`。`composeEnv` 必须用 `PWD: undefined` / `OLDPWD: undefined`
    tombstone 删除继承值；真机 MSYS2 会话曾出现 `PWD=D:/GitHub/...`。
14. **原生 select 主题**：Windows 原生弹层不继承透明背景；`select` 与每个
    `<option>` 必须同时用 `--dsw-alias-bg-layer-2` / `--dsw-alias-label-primary`
    上色（fallback `Canvas`/`CanvasText`），否则深色主题会白底白字。当前可公开列出的
    token 由 `cordis_inspect Theme.listTokens` 验证；旧 `--dsw-alias-brand-text`
    已不在当前列表，不能只依赖 CSS 里仍存在的内部别名。2026-12-30 真机截图见
    `docs/SMOKE.md`。
15. **promote 文本**：官方 `renderPromoted` 去掉了 “The command keeps
    running…” 交接句，只留 `[still running after <t>ms; moved to background job <id>]`；
    交接说明归 `tool:jobs` prompt section。本插件逐字对齐；compat 提示仍在标记之前。
16. **bundle 平台声明**：DSH 在 profile 装载前校验
    `package.json.dsh.bundle.platforms`（省略 = 全平台）。本插件声明 `["win32"]`，
    `cordis.patch.yml` 的 `process.platform !== 'win32'` 是第二道闸；非 Windows
    上 bundle 根本不会进入 patch 读取阶段。
17. **提权文案的 8 语言**：当前 `escalationDisplayReason` 提供
    en/zh/ja/es/fr/de/ru/pt。本插件的 `escalationDisplayReason` 必须与官方逐字一致
    （`tests/escalation.test.mjs` 断言），否则非中英界面会掉回英文。
18. **compatcheck 的版本范围**：脚本只从本包 `engines.dsh` 读取声明的 semver range
    （当前 `^0.4.0-rc.2`），读取部署的 `dsh/node_modules/@deepseek-ai/dsh/package.json`，
    用标准 `semver` 判断：`engines.dsh` 与 DSH loader 一样传
    `{includePrerelease:true}`（`0.4.1-rc.1` 等后续预发布仍可接受），Node 范围用默认
    `||` 规则；不满足或
    `version` 缺失/非字符串都失败；不要在脚本里另写一份版本号。还要核对部署 manifest
    的 Node 引擎与 schemastery 版本、并检查 `process.versions.node` 是否满足
    `engines.node`；核对 `dsh-tool-pwsh` 的 `name: "pwsh"`、`tool:pwsh`——替换目标
    漂移时不能只因为 bash 契约还在就放行。当前是 17 组部署契约（含
    `dsh-jobs-local`、slots renderer、locale、React page seed）+ manifest 检查。
19. **替换前置能力**：`ctx.subprocess.spawn` 或 `ctx.sandboxPolicy.resolve`
    缺失时不替换，保留 preset 的 `pwsh`；设置行显示缺失能力。bash 在沙箱外启动，
    policy 服务是会话模式的唯一来源，不能为了“有 bash”而放宽 fail-closed。
20. **`bashPath` 必须绝对**：相对路径会随宿主 cwd 漂移，`profileFromPath`
    直接报错；`/validate` 与设置页都以绝对 Windows 路径为准。
21. **环境 tombstone 不止 PWD**：继承的 `MSYSTEM` / `MSYS2_PATH_TYPE` 也要
    用 `undefined` 删除；Cygwin 不能继承 Git/MSYS2 会话留下的 `MSYSTEM`。
22. **单一事实来源（0.2.4/0.2.6 审计）**：`MSYSTEMS` / `MSYSTEM_SETTINGS` /
    `COMPAT_MODES` / `FLAVOR_LABELS` / `stripMatchingQuotes` 只在
    `src/shared/protocol.ts` 定义；host 与 client 只引用，不再各留一份列表、
    兼容模式枚举或引号剥离函数。
23. **client `/api` 错误**：carrier 的 401/权限错误是纯文本，不能直接
    `response.json()`；先读文本、再尝试 JSON，错误信息带状态码与截断正文。
24. **发现阶段的探测不继承宿主环境**：`probeBashVersion` 用 `env: {}` 执行
    `bash --version`。PATH/注册表发现出来的可执行文件可能是任意程序，不能把
    DSH 进程里的凭据/令牌交给它；真机 Git 5.3.15 与 MSYS2 5.3.20 空环境均可。
25. **`workdir` 拒绝盘符相对/UNC/设备路径，且目录检查异步（0.3.1）**：`C:foo` /
    `C:` 不是会话 cwd 相对路径，也不是绝对路径；`\\server\share`、`\\?\...`、
    `//server/share` 等模型显式 UNC/设备路径也直接报错，避免同步网络 stat 阻塞 host
    事件循环。`resolveWorkdir` 现在是 async（用 `fs.promises.stat`，Promise.race 支持
    `exec.signal` abort）；调用方必须 await，错误仍为 `BashPathError`。会话自身 cwd
    由宿主选定，不因显式 workdir 规则被改写。
26. **Presenter 兜底**：0.3.0 的 `ToolResult` 只有 `content/isError/meta`（本地投影
    为兼容保留可选 `value`），外部 bridge 可能拿不到 `value`。`presentResult` 必须同时从 `value.kind`
    和 promote 标记文本识别 promoted，并从 `value.kind`/参数识别 background，
    否则会把运行中的 job 画成 exit 0 的终端卡片。
27. **手动路径写入要原子复位 `msystem`**：路径可能切换 Git/MSYS2 家族；
    设置行在路径变化时同一次 `configForms.mutate` 写 `bashPath` + `msystem:'auto'`，
    并在生效 profile 为 Git 时禁用 MSYS2 环境下拉。
28. **测试入口先构建**：`pretest`/`preselftest` 先跑 `build`，避免测试/自测
    实际加载陈旧 `lib/` 而“假绿”。`tsconfig` 开启 `noUnusedLocals`/
    `noUnusedParameters`，死代码在 `pnpm check` 阶段即失败。

29. **清除继承的 shell 启动/函数状态（0.2.6）**：`composeEnv` 必须 tombstone
    `BASH_ENV` / `ENV` / `SHELLOPTS` / `BASHOPTS` / `CDPATH` / `GLOBIGNORE` /
    `POSIXLY_CORRECT` / `BASH_COMPAT` / `BASH_XTRACEFD` / `PS4` /
    `PROMPT_COMMAND` / `IFS`，并逐个 tombstone 继承的 `BASH_FUNC_*`。真机
    以恶意 `BASH_ENV` + 导出函数启动 DSH，命令仍得到 `BASH_ENV=UNSET`、
    `CLEAN`、`FUNC_GONE`，marker 未生成。
30. **MSYS2 环境 bin 路径推断（0.2.6）**：手填 `<root>\<env>\bin\bash.exe` 时，
    `msystem=auto` 必须采用路径所属环境；显式 `msystem` 不匹配必须拒绝。否则
    UCRT64 二进制会带着 MINGW64 的 `MSYSTEM`/PATH 运行。
31. **客户端 `whileServed` 契约（0.2.6；0.3 简化）**：回调必须返回
    `slots.inject/register` 的 disposer；namespace 消失时注销、再出现时重新挂载。
    `seatRow` 返回 release，`seat`/`whileServed` 用 `ctx.effect` 持有。
    客户端把 `configForms` 列为硬 `inject`（与官方 client 插件一致）：provider
    被替换时 Cordis 重启本插件，旧的 watch/row effect 随之释放，新的 `apply`
    绑定新 provider；不要额外无条件 `ctx.inject(['configForms'])` 再装一遍 watch
    （旧 0.2.8 路径会立刻拆除再重建已挂载行）。
32. **刷新必须清空候选（0.2.6）**：`/state` 返回空 `candidates` 时，客户端要清空
    旧列表；保留旧值会让已卸载的 Git/MSYS2 继续出现在 Shell 下拉里。
33. **Provider 失败不是裸 killed（0.2.6）**：`BashExecution.failure` 暴露 spawn
    之后的 provider 错误，`processOutcome` 必须映射为 `failed`；presenter 还要
    从 `value.kind`、promote 标记文本（允许 DSH spill footer 跟随）与 background
    确认文本兜底。
34. **错误身份（0.2.7/0.2.8 同步；0.3.0 文案更新）**：DSH 把 shell 失败改成
    HarnessError 子类并在 `tool/result` 记录 `error.name/code`：参数违规是
    `ToolArgsError`（`INVALID_ARGS`，消息前缀 `invalid arguments: `；校验消息为
    `missing required property "<key>"` / `"<key>" must be a string|number|boolean`），
    缺 job runtime 是 `ToolContextUnavailableError`（`TOOL_CONTEXT_UNAVAILABLE`），
    升权失败是 `SandboxEscalationError`（`SANDBOX_ESCALATION_*`），spawn 失败是
    官方 `SubprocessError`（`SUBPROCESS_SPAWN_*`；本插件保留更可操作的
    `BashSpawnError` 文案并带 `cause`）。第三方插件无法 import
    `@deepseek-ai/dsh-error`，`error instanceof HarnessError` 不成立，因此
    DSH **只记录 message，不记录 `error.info`**；`src/host/errors.ts` 镜像的
    `name`/`code` 只用于诊断、单测和未来兼容，不是 `tool/result` 的可见字段。
    `JOB_BACKGROUND_DISABLED` 是已移除的 0.2.x code：DSH 0.3 的 `JOB_ERROR_CODES`
    没有它，compatcheck 把它列为 obsolete forbidden；本插件也没有
    `enableRunInBackground` 配置，不会产生该码。这些字符串属于 model experience，不得随意改写。
    DSH 0.3 的规则：`description` 在模型 schema 仍 required（参数 `required` 顺序
    `["description","command"]`），但 execute/replay 的 defineTool 校验允许省略；仅
    `command` 是执行必填。非对象实参（null/undefined/数组/原始值）必须复刻官方
    `ToolArgsError INVALID_ARGS`：`invalid arguments: "arguments" must be an object`，
    不能抛裸 TypeError 或当空对象。没有 sandboxing executor 时，未 advertise 的
    `sandbox_permissions`/`justification` 在任何 pairing 检查之前返回
    `ToolArgsError`（`invalid arguments: sandbox_permissions and justification are not available in this composition (no sandboxing executor to escalate)`）。
    已 advertise 时 enum 自己校验；当前模式或更弱模式是 no-op（不请求审批），只有
    严格更宽才审批；未知/非法目标消息为
    `unsupported sandbox escalation from "<effective>" to "<requested>"`。
35. **0.2.2-rc.3 的失败保真（0.2.7）**：`processJob` 必须保存 prepare 阶段的
    原始 error 并暴露 `failure()`；前台 job 在进程未发布时 rethrow 原 error，
    不能再包成 `new Error(view.detail)`。`workingDirectory.ensure` 与
    `shellEnv.collect` 的错误必须让调用失败（`WORKING_DIRECTORY_*` /
    `SHELL_ENV_CONTRIBUTION_INVALID`），不得吞掉后退回旧 cwd/空 env。
    `cancelled` 审批在 signal 已 abort 时先 `throwIfAborted()`，让 registry 记为
    abort 而不是 sandbox error。
36. **系统工具不能按裸名执行（0.2.8）**：`where.exe` / `reg.exe` 必须用
    `<SystemRoot>\System32\...` 绝对路径，并只带最小环境（SystemRoot/
    SystemDrive/WINDIR/PATH/PATHEXT/TEMP/TMP），不能继承 DSH 的
    `DEEPSEEK_API_KEY` 等凭据。Windows 搜索顺序可能优先 cwd（工作区可写），
    裸名会让模型写出的同名 exe 在刷新/装载时执行。PATH 扫描只 stat
    drive-absolute 条目，避免断开的 UNC/SMB 路径卡住 host 事件循环。
    `/state` 用 `DiscoveryCache.peek()`，绝不在请求里冷扫描；`/discover` 仍是
    用户触发的同步全量扫描（已知性能代价）。
37. **null exit 标记（0.2.8）**：前台结果没有 exit code 时必须输出
    `[exit code: null]`（最后一行）。DSH rc.3 的 Web 终端卡片只解析
    `[killed by signal: X]` 与 `[exit code: N|null]`；旧 `[exit status unavailable]`
    会让卡片显示假的 exit 0。`parseExitStatus` 保留旧标记作为 replay 兼容，
    但 presenter 对 null 不传 `exitCode`。
38. **插件卸载要撤掉替换（0.2.8；0.3.0/0.3.1 适配 global）**：`registerGlobalBash`
    的插件 scope `tools.register` disposer 必须随插件卸载释放；controller 维护
    `active = Map<agent, release>`（release 用 `once()` 包幂等），agent scope effect
    负责单 agent 清理，`agent/disposed` 删除 active 条目，插件 dispose 释放所有
    仍 active 的 restrict/prompt-section 并移除所有事件 listener。**不要**给每个
    agent 在长期插件 fiber 上调用 `host.effect`（旧实现随 agent 数量线性泄漏）。
    live profile 禁用/升级插件后，已存在 agent 不能仍保留无沙箱 bash 或仍被隐藏 pwsh。
39. **客户端生命周期与请求竞态（0.2.8；0.3.1 审计补强）**：设置行主路径必须走
    `configForms.whileServed([namespace], register)`：namespace 消失时释放
    slot、回来时重新 seat，不能只 `get()` 后立刻注册。`configForms` 的 provider
    替换由 Cordis 的硬依赖 `inject` 重启插件处理（旧 watch/row 必须随
    `ctx.effect` 释放）；`store` 用单调
    request token 丢弃过期 `/state`、`/validate`、`/discover` 响应；保存要使
    在途 Test 失效；`errorOwner` 防止被动 `/state` 刷新（成功或失败）清掉
    保存/测试错误；`problem` 出现时清掉旧成功 notice（**但 `NOTICE_VERSION_OK_UNSAVED`
    例外：有效草稿的测试成功不能被旧 saved problem 隐藏**，`shouldShowNotice(state)`
    负责该判定）；`scopeStatus !== 'ready'`、saving、discovering、validating 时
    禁用所有控件，路径输入框的 Enter/Apply 必须检查同一 disabled 条件（0.3.1 修复
    Enter 绕过 discovering 禁用）。Draft Test 必须用 `msystem: 'auto'`（与 Apply 一致），saved
    comparison 要大小写/分隔符归一化。`/api` 的 `ok !== true`、空 body、
    数组/对象形状和可选字符串字段都要报错，不能让 row 崩；`/discover` 用
    更长的 60s 超时。客户端 `fetch` 使用去掉前导 `/` 的 document-relative 路径
    （`api/dsh-gitbash/...`），Host 路由仍注册绝对 `/api/...`；这样挂在子路径/
    自定义 carrier 下不会打到 origin 根。`configForms.whileServed` 回调签名当前
    接收 `served` Set，`getSnapshot`/`mutate` 返回契约保持。`/validate` 的 200 必须
    恰好包含有效 `profile` 或字符串 `problem`（都没有/都有/形状坏 = error，不能当
    “bash --version OK”）；`/state` 必须校验 platform/settingsAvailable/bashPath/
    msystem/compat/namespace 等必填原始形状。并发 `save` 用单调 `saveSequence` 和
    独立 token，旧 save 的失败或成功不能覆盖新 save 的 config/error/notice。

40. **0.3.0 工具 scope、preset 对账与动态 schema（0.3.1 审计重构）**：`bash` 必须
    注册在插件/全局 scope。agent 自身新注册的工具不受该 scope/祖先 `tools.restrict`
    过滤；`tests/contract-0.3.0.test.mjs` 用真实 `ToolsService` 验证“先 restrict deny
    bash，再注册插件工具”仍隐藏 bash 且 guidance 为空；父/preset 限制经过
    `replaceTerminalTool` 后仍然生效。每个 agent 必须在替换前检查
    `tools.getAll(agent)` 的实际可见工具：只有原本有 `pwsh` 或 PTC `run_code`
    才进入替换分支（restrict deny pwsh + 空 tool:pwsh retirement shadow）；没有
    终端的 preset（内置 `chat`、自定义 Web-only）必须 `restrict({ deny:['bash'] })`，
    绝不能因为全局 bash 而获得终端。不要再按 `agentPresets.composedPreset(...)==='chat'`
    特判。监听 `agent/created`、`agent-preset/selected(sessionId, agentPreset)`、
    `agent/disposed({agent})` 和 `loader/volatile-update`；preset 切换先 release
    旧限制再按新可见工具重分类。首次 profile 无效/ensure 失败/restrict 失败的 agent
    进入 pending（不能先 `seen.add`），在 `/state`、`/discover`、volatile、后续
    `agent/created` 或手动 `sync()` 时重试；profile 变无效时 `ensure` 注销全局工具
    并释放 active，恢复 preset 的 pwsh。全局定义的 `description`/`parameters`/
    `presentCall`/`presentResult` 必须用即时 getter 或每次重建，使 jobs/shell 等
    宿主能力热变化会反映到模型 schema；`execute` 每次重读 volatile 设置/profile。
    真实 `ToolsService` 测试必须验证 getter 投影随服务热变化；无终端 preset 在
    真实服务上 `getAll(agent)=[]` 且 guidance 为空。
41. **0.3.0 预算与 job 字段**：执行前调用已挂载 `ctx.shell.resolve(...)` 获取
    `timeoutMs`/`stdoutMaxBytes`（作为显式 budget 传给 `ctx.subprocess.spawn`），
    不因 pwsh-sandbox 是执行器就调用它的 `execute`；无 `resolve` 时退回插件默认
    `clampTimeout`。`processOutcome` 的 completed 分支必须带 `exitCode`
    （`proc.exitCode ?? 0`）和 `detail: exit code: N`，与 `JobView.exitCode` 对齐；
    killed/failed 不伪造 exitCode。
42. **0.3.0 remote execution host 限制**：本插件工具定义故意不声明
    `host: 'bound'`，只支持本地 Windows；`exec.host` 非空时由 DSH pipeline 以
    `HOST_UNSUPPORTED` 安全拒绝，不能在本机偷偷执行远端命令。若未来要支持远端
    必须另设路由/安全设计，不能只加一个 host 字段。
43. **0.3.0 client 打包与 API**：`dsh.client.platform` 仍为 `web`；classic CJS factory
    仍是合法格式，React 19/JSX runtime 必须 external（不能打包副本）；`dsh.client`
    只保留 `platform: 'web'`（0.4.0 已移除 `inject`/`external`）；
    Cordis 的 entry `inject` 仍包含 `configForms`。`dsh.client.inject` 与代码
    `export const inject` 是两回事。`compatcheck` 的主题 token 检查使用
    当前可公开列出的 `--dsw-alias-label-primary` 等 5 个 token。

44. **0.3.1 审计补充（发布门禁）**：
    - `src/host/settings.ts` 的 volatile `compat.get()` 抛错时回退 **`strict`**（不是
      `auto`），不能把严格部署 fail-open 成无沙箱执行；`bashPath/msystem` 仍回退空/auto。
    - `ensure()` 必须捕获 discovery cache / 注册异常并以 `{installed:false, reason}` 返回，
      不能令 `apply` 抛错；`ensureBash` 在 `ReplaceListenerOptions` 中是必填。
    - 终端能力判断必须是三态（terminal/none/unknown）：`getAll` 和 `get` 都不可用/抛错时
      不能默认 terminal；unknown 必须临时 `restrict({deny:['bash']})`、保留 pwsh、
      `applied:false` 并留在 pending，等 root 恢复后先释放暂挂 deny 再重分类。
    - `ensure()` 在已有 release 时仍必须验证 tools.register/subprocess.spawn/
      sandboxPolicy.resolve（`buildToolRuntime` 返回 reason 则撤回）；任何 ensure 异常都要
      withdraw 旧注册并清 release，`reconcileAgent/sync` 随后释放 active、恢复 pwsh；
      服务/缓存恢复后重新注册并 reapply pending。`/state` 的 onSync 只在
      `cache.peek() !== undefined` 时运行，绝不能在请求里冷启动 full discovery。
    - `agent.ctx.effect` 的返回 disposer 必须保存并调用（不要只调用内部 release 闭包），
      preset switch/重试用后 agent fiber 上的 effect 数保持 O(1)，不能累积 no-op effect。
    - `streamText()` 在 `output.text === '' && truncated` 时直接以
      `[output truncated; full output: ...]` 开头（不产生多余前导换行）。
    - 测试 helper `tests/helpers/real-subprocess.mjs` 必须照 DSH
      `SENSITIVE_ENV_PATTERN` + `DSH_*` 跳过，不能让明文 canary 借 helper 的
      `...process.env` 假绿；`composeEnv` 只显式返回 override/tombstone，不能复制情境凭据。
    - 版本清单：`package.json`/manifest test/README/CHANGELOG 为 0.5.1；`devDependencies`
      已含 `semver@^7.8.6`（仅 dev，compatcheck 使用）；`pnpm-workspace.yaml` 只保留当前
      lockfile 仍在用的 16 条 `minimumReleaseAgeExclude`。别加回已移除的 testkit 残留豁免。
    - `lib/` 必须与最终 `src/` 同提交；发布前跑 `npm pack --dry-run`、检查 tarball
      不含 tests/credentials、并安装 pack 的 tarball 到临时 profile 复验。
    - 截图只保留 `docs/images/settings-row-0.5.1-{zh,en}-{light,dark,advanced}.png`
      六张无账号信息的 824×800 弹层图；旧图（含 PII/过时 UI）不得重新加入当前树/包。
      注意旧提交、旧 tags 与已发布的历史 npm 包（含 0.3.1）仍含历史图；本次未重写
      Git 历史、未 force-push、未 unpublish。文档只能声称“从当前树与当前包移除”。

45. **路径归一收敛到 Host 单层（0.4.0）**：0.3.2 的 `assistant-step` slot shadow、
    Markdown delegate wrapper 与 `dsh.client.inject`/`external` 已全部删除；client
    bundle 回到只 require React 页面种子。Assistant Markdown 经 DSH 旧的
    `resolveWorkspacePath` 生成的 `/D/...` 或双根路径，由同一个 Host `ctx.fs` 适配器
    修正；不得重新引入 UI slot wrapper。`src/shared/linkpath.ts` 仍是插件内唯一
    拼写语法入口。测试：`tests/linkpath.test.mjs`、`tests/fs-paths.test.mjs`、
    `tests/env.test.mjs`（不含任何 slot/React wrapper 测试）。

46. **Host 级路径兼容与 workdir 别名（0.3.3 起）**：`src/host/fs-paths.ts` 的
    `installFsPathCompat(ctx)` 在 apply 时以及 `internal/service` 的 `fs` 替换时，
    对 raw `ctx.fs`（通过 `Symbol.for('cordis.original')` 剥掉 Cordis service proxy）
    包装 `resolve`/`lstat`，并保存原方法；插件 dispose 必须在当前方法仍为 wrapper 时
    恢复。`normalizeFsPath` 复用 `normalizeLinkPath`，并映射 `~/...` / `/tmp/...`；
    `resolve` 对已知 Workspace root 下任意边界开始的别名后缀（含
    `<root>\D/GitHub/...` 与 `<root>\docs/D/GitHub/...`）生成候选，仅当字面路径
    不存在且候选存在时采用；已有字面路径永远优先（包括裸盘符相对写法
    `A/sub` 对应的字面 workspace 目录与尚待创建文件所用的已存在字面父目录）。
    root 尾分隔符与 drive-root `D:\` 归一；
    stat 的非 abort 错误不得当作“路径不存在”。已知 root 来自
    `opts.cwd`、`workingDirectory.get(agent.session)` 与 session header cwd。
    `resolveWorkdir` 也使用同一 `normalizeLinkPath`（支持无冒号盘符、`/cygdrive`、
    引号、`~`、`/tmp`），并归一 legacy MSYS 形态的 session cwd。测试：
    `tests/fs-paths.test.mjs`（含真实 Cordis proxy 与 late `internal/service`）、
    `tests/env.test.mjs` 的 workdir 别名矩阵；这些 Node 测试不依赖已安装的 DSH runtime。

47. **DSH 0.4.0-rc.2 契约升级（0.5.0，2026-12-30）**：当前基线是
    `engines.dsh: ^0.4.0-rc.2`；`schemastery ~3.21.0`，dev 契约包
    `dsh-scope` / `dsh-system-prompt` / `dsh-tool-registry-native` / `dsh-tools`
    为 `0.4.0-rc.2`，`cordis ~4.3.0`；`pnpm-workspace.yaml` 只保留当前 lockfile
    仍在用的 16 条 `0.4.0-rc.2` `minimumReleaseAgeExclude`。compatcheck 的
    `sandboxPermissionsDescription` / `ESCALATION_SCHEMA_FIELDS` token 现在由
    `dsh-sandbox` 提供（不是 `dsh-tool-bash`），不要在下次升级中把检查放回旧包。
    DSH 0.4 的 JobRegistry 增加 `attached` / `detach()`：前台 bash 在
    `jobs.detach` 存在时用 `attached: true` 注册，超时提升前先 `detach()` 再
    `read()`；中止/停止流程在仍未结算时也要 detach；已结算的前台 job 用
    `remove()`；后台调用不 attached。`JobSpec` 带上已校验的 `description`。
    `ToolExecution.parent.token`（PTC 嵌套执行）必须传给
    `sandboxPolicy.resolve({ parent })`，让父级提权继承生效；`ToolExecution.host`
    仍不声明 `host: 'bound'`，保持本地 Windows only。升级指南
    `v0.4.0-alpha.1`（job detach、Cordis event options、workspace 3/identity）、
    `v0.4.0-alpha.2`（agent loop create、workspaceFiles location、session-stop ids、
    scroll/transcript slots）、`v0.4.0-alpha.3`（LLM type maps）、`v0.4.0-rc.2`
    （POSIX new-file mode）已核对；本插件不调用 workspaceFiles RPC，新增的 `ctx.fs`
    路径适配仍按旧表面通过。测试 190/190（含 job attached/detach 与 parent token
    断言）；升级后 0.5.0 tarball 已热重载到 DSH 0.4.0-rc.2，同一进程真实 bash 调用成功。

48. **0.5.1 全量审计修复（2026-12-30）**：`src/host/fs-paths.ts` 对绝对路径的
    工作区别名候选也执行“字面父目录优先”，修复 `<root>\A\new.txt` 在已有 `A`
    目录、且 `A:\new.txt` 存在时被错误重定向；`resolve`/`lstat` 行为一致。
    `src/host/discover.ts` 保留盘符根尾分隔符，且自动发现要求真实 install marker、
    `where.exe` 仅查 PATH；手填路径仍可识别。`composeEnv` 追加清理
    `MSYSTEM_PREFIX`/`MSYSTEM_CARCH`/`MSYSTEM_CHOST`/`MSYSTEM_MINGW_TYPE`/
    `MINGW_PREFIX`/`MINGW_CHOST`/`MINGW_PACKAGE_PREFIX`；未映射 POSIX session cwd
    直接报错，不再落到当前盘根。`registerGlobalBash` 比较 `cordis.original` 原始
    ToolsService 身份，服务实例替换后释放旧注册并重新注册；`bash-tool` 的 agentless
    调用采用 `ctx.shell.resolve` 默认 `workdir`，promoted presenter 接受分数毫秒，
    `stopJob` 使用本次 `timeoutMs`。客户端在 `/state` 初始加载时禁用控件，草稿改动
    使在途 Test 失效，未保存草稿的 notice 跨 `/state` 保留，跨窗口配置变化触发
    refresh，自动模式草稿不再被判为 saved。测试补强到 **205/205**：真实 Cordis
    ToolsService ensure 复验、jobs 顺序/取消 detach、过期 validate/discover、
    MSYS gcc 真 skip、PWD 两行、stopped/启动失败签名等；compatcheck 增为 **17 组**
    （jobs-local attached/detach、slots renderer、locale、React page seed、parent token）。
    DSH 0.4.0-rc.2 隔离 profile 实测设置弹层中文/English × light/dark/advanced
    6 张 824×800 截图替换旧 0.3.1 图；旧 0.3.x 真机证据与当前未覆盖项
    （MSYS2/子代理/审批真机、模型 assistant 文本）保留在 `docs/SMOKE.md`，不得把
    未重跑项写成当前通过。
