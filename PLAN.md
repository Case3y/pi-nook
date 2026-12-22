# Pi Nook — 实现方案

> 目标：在 VS Code 里获得接近 Claude Code / Codex 插件体验的原生聊天界面，同时**底层就是你在终端里装的那个 Pi**——同一份配置、同一份登录凭据、同一批扩展/skills/MCP、同一套会话文件。并且天然支持 Remote-SSH、Dev Containers、WSL。

---

## 1. 目标与非目标

### 目标
- 侧边栏聊天面板（Activity Bar 图标 + 可选编辑器 Tab），交互参照 Claude Code：流式回复、可折叠工具调用、diff 预览、模型/思考强度切换、斜杠命令、会话历史与分支、中止/追加指令。
- 本机、Remote-SSH、Dev Container、WSL 安装即用。
- 与终端 `pi` 完全同源：`cwd` = 工作区目录，配置目录 = 远端 `~/.pi/agent`（或 `PI_CODING_AGENT_DIR`）。
- 会话互通：VS Code 里开的会话，终端 `pi -c` 能续；反之亦然。
- 提供"在终端打开 Pi"逃生口，覆盖 TUI 独占能力（自定义组件、主题、`/settings` 等）。

### 非目标（v1）
- 不重写 Pi 的 agent loop、不复制工具实现、不接管模型配置。
- 不在 webview 里复刻 TUI（不用 xterm 嵌 `pi` 交互界面作为主形态）。
- 不把 Pi 打包进扩展（理由见 §3、§5.3）。
- 不做 Pi 的"审批/沙箱"策略层（Pi 本身不逐工具审批；可后续通过扩展 `extension_ui_request` 桥接第三方审批扩展）。

---

## 2. 核心结论

**采用「`pi --mode rpc` 子进程 + Webview 原生聊天 UI」架构。**

- 扩展宿主（Extension Host）里 `spawn('pi', ['--mode', 'rpc', ...])`，用 JSONL 协议收发（官方为 IDE 集成设计的模式）。
- Webview 只负责渲染；所有 Pi 交互经扩展宿主转发。
- **远程场景零特殊处理**：Remote-SSH / Dev Container 下，VS Code 的 Extension Host 本身就运行在远端（服务器 / 容器内），spawn 出来的 `pi` 就在远端；Webview 在本地渲染，消息经 VS Code 自带 IPC 过界。

---

## 3. 方案对比

| 方案 | 说明 | 评价 |
|---|---|---|
| **A. RPC 子进程 + Webview 原生 UI（选型）** | 扩展宿主 spawn `pi --mode rpc`，JSONL 双向通信，Webview 渲染 | ✅ 官方支持的 IDE 集成路径；进程隔离，Pi 崩溃不影响 VS Code；不依赖扩展宿主 Node 版本与 ESM 打包；远程天然可用；可做真正的原生交互（diff、折叠、选择器） |
| B. SDK 进程内嵌入 | `createAgentSession()` 直接在扩展宿主里跑 | ❌ Pi 要求 Node ≥ 22.19，扩展宿主 Node 版本不受控；ESM 与扩展宿主 CJS 打包冲突；整包打进 vsix 体积大；升级 Pi 必须重发扩展 |
| C. xterm.js 嵌 TUI | 在 webview 里跑真实终端界面 | ✅ 最省事、100% 一致；❌ 交互差（无原生 diff/折叠/选择器）、键盘/IME/复制粘贴问题、不算"类似 Claude Code 的界面"。可作为逃生口保留（直接用 VS Code 集成终端即可） |
| D. 自己实现远程桥 | 本地扩展 + 远端守护进程 + WebSocket | ❌ 重复造 VS Code Remote 的轮子，且 Remote-SSH / Container 已解决传输问题 |

---

## 4. 总体架构

```
┌────────────────────────── 用户本地（Electron 渲染进程）──────────────────────────┐
│  Webview (React)                                                                 │
│   MessageList / ToolCallCard / DiffView / Composer / ModelPicker / SessionDrawer │
└───────────────────────────────▲──────────────────────────────────────────────────┘
                                │ postMessage（结构化消息，非 JSONL 透传）
┌───────────────────────────────┴─────── Extension Host（本地 或 远端服务器/容器）──┐
│  ChatViewProvider (WebviewViewProvider)                                          │
│    ├─ ConversationStore：每个会话的 UI 状态（流式拼装、工具调用表、队列）            │
│    ├─ PiProcess（每会话一个）                                                      │
│    │    spawn(pi, ['--mode','rpc', ...], { cwd: workspaceFolder })               │
│    │    stdin  ← JSONL command        stdout → JSONL response/event/extension_ui  │
│    │    stderr → OutputChannel("Pi")                                              │
│    ├─ ExtensionUiBridge：extension_ui_request → QuickPick/InputBox/通知/弹窗      │
│    ├─ TerminalLauncher：登录 / 安装 / 打开 TUI（都在远端终端里跑）                  │
│    └─ Config / Locator：定位 pi、校验版本、读取设置                                 │
└──────────────────────────────────────────────────────────────────────────────────┘
```

Webview 与 Extension Host 之间使用自定义 `HostToWebview` / `WebviewToHost` 联合类型（`src/shared/protocol.ts`），**不透传 Pi 原始协议**，便于 UI 状态管理与后续协议演进。

---

## 5. 关键机制

### 5.1 进程与协议

- 启动参数：`pi --mode rpc`（可追加 `--session-id <id>` / `--session <id>` / `--continue` / `--model` / `--thinking` / `--agent-dir` 等，复用 CLI 语义）。
- **JSONL 分帧**：自己按 `\n` 切分（UTF-8 流解码 + 去尾部 `\r`）。**不要用 Node `readline`**——它会按 `U+2028/U+2029` 切，而这两个字符可合法出现在 JSON 字符串里。持续读取 stdout，处理背压；写 stdin 也处理背压。
- **命令关联**：每条命令带唯一 `id`，用 Map 关联 `response`；超时 + 拒绝清理。
- **事件模型**：`message_update` 是增量（`text_delta` / `thinking_delta` 等），流式期间用 delta 拼装；`message_end` 到达后用权威消息替换。工具调用走 `tool_execution_start/update/end`（用 `toolCallId` 关联）。`agent_end` ≠ 结束，**等 `agent_settled`** 才认为本轮彻底空闲（期间可能有重试、压缩、steer、follow-up）。
- 其它事件：`queue_update`、`compaction_start/end`、`auto_retry_*`、`session_info_changed`、`thinking_level_changed`、`bash_execution_update`（对应 RPC `bash` 命令 id）、`extension_error`。
- 关闭：`stdin.end()` 优雅退出 → 超时再 kill；监听 `exit` 更新 UI 状态（可一键重启）。
- 错误处理：命令失败 `success:false` + `error` 展示为行内错误；进程启动失败（ENOENT、Node 版本过低、未登录）给出可操作提示（定位/安装/登录按钮）。

### 5.2 会话模型

- **一个聊天面板/标签 = 一个 `pi --mode rpc` 进程**，`cwd` = 选中的工作区文件夹（多根工作区时在面板顶部可选）。理由：隔离扩展运行时与工具状态；进程内 `switch_session/new_session` 会替换会话与资源，UI 状态同步复杂，v1 不做；切换会话 = 关闭旧进程、按目标会话参数起新进程。
- 恢复：记住 `sessionFile` / `sessionId`（来自 `get_state`），重开面板时 `--session <id>`；"最近会话"列表读 `~/.pi/agent/sessions`（或直接让用户用 Pi 的 session 列表，通过 `get_entries`/`get_tree` 只在当前会话内做分支/回退）。
- 与终端互通：会话按 `cwd` 分组存于远端，`pi -c` 与扩展共用同一存储，天然互通。
- 会话内操作：`new_session`、`fork`（按 `entryId`）、`clone`、`switch_session`、`set_session_name`、`compact`、`get_entries`/`get_tree` 渲染分支树。
- 面板重开/窗口刷新：`get_state` + `get_messages` 重建 UI（消息是真相源），再订阅后续事件；**先订阅再发命令**，避免丢快事件。

### 5.3 远程 / 容器（重点）

| 事项 | 做法 |
|---|---|
| 扩展运行位置 | `package.json` 声明 `"extensionKind": ["workspace"]`，确保在远端 Extension Host 运行；本地不做任何 Pi 调用 |
| 查找 `pi` | 设置 `piNook.piPath`（默认空 = 自动）。自动顺序：① 设置值 ② 登录 shell 解析（`bash -lc 'command -v pi'`，兼容 nvm/fnm/volta/bun 的 PATH 注入）③ 常见目录（`~/.local/bin`、`~/.bun/bin`、`~/.npm-global/bin`、`~/.nvm/versions/node/*/bin`、`~/.volta/bin`、`/usr/local/bin`、`/opt/homebrew/bin`）④ Windows：`pi.cmd`/`pi.exe` 或 `node <prefix>/node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js` |
| 版本/依赖校验 | `pi --version`；启动失败时抓 stderr（如 Node 版本不足）在 UI 给出原因与修复按钮 |
| 不打包 Pi | 用用户远端已装的 Pi → 配置/凭据/扩展/skills/MCP/会话与终端 100% 一致；升级 Pi 与扩展解耦。可选后续做"扩展内置一份 Pi 作为回退"，但默认关闭 |
| 未安装引导 | 检测失败时显示引导卡片：「在远端终端安装」→ `createTerminal()` 跑 `npm i -g @earendil-works/pi-coding-agent`（或 `bun add -g`），终端本身就在远端 |
| 登录 / OAuth | 远端 OAuth 回调 localhost 不通：登录动作一律在 VS Code 集成终端（远端）执行 `pi auth login <provider> --no-browser`（设备码流程）；扩展只负责触发与提示"登录完成后点重试"。API key 场景也走终端（不把 key 经 webview 传递） |
| 环境变量 | 继承扩展宿主 env；支持设置 `env` 追加（`PI_OFFLINE`、`PI_CODING_AGENT_DIR` 等）；`--agent-dir` 透传 |
| 路径 | 一切路径由 Extension Host 解析为远端路径；webview 不碰 fs，需要打开文件/差异时发消息给宿主用 `vscode.diff` / `vscode.open` |
| 项目信任 | RPC 模式无法弹内置信任提示，`defaultProjectTrust: "ask"` 时受保护的项目资源会被跳过。启动时检测工作区是否有受保护资源（`.pi/` 配置、扩展、skills 等）且未记录信任决定 → 显示横幅：「信任此工作区」→ 在终端跑 `pi` 执行 `/trust`，或用户确认后本轮加 `--approve` |

### 5.4 UI 与事件映射

| Pi 侧 | UI |
|---|---|
| `message_update` (`text_delta` / `thinking_delta`) | 流式文本 / 可折叠"思考"区块（`thinking_level` 显示） |
| `message_end` | 用权威消息替换流式内容，渲染 markdown、代码块、图片 |
| `tool_execution_start/update/end` | 工具卡片：名称、参数摘要、运行中 spinner、耗时、结果折叠；`bash` 实时输出；`edit`/`write` 显示内联 diff，点击"在差异视图打开"调 `vscode.diff` |
| `turn_start/turn_end`、`agent_start/end/settled` | 轮次分隔、运行态指示、完成后重新启用输入 |
| `queue_update` | 输入框上方显示待发送的 steer / follow-up 队列，可清除（`clear_queue`） |
| `compaction_start/end`、`auto_retry_*` | 系统提示条（"正在压缩上下文…" / "第 2 次重试…"） |
| `session_info_changed`、`thinking_level_changed` | 标题栏 / 状态栏更新 |
| `extension_error` | 警告条（带扩展路径与事件名） |

**命令面板 / 交互**
- Composer：多行输入、`Enter` 发送、`Shift+Enter` 换行；运行中发送自动带 `streamingBehavior: "steer"`（可切换为 follow-up）；`Esc` 或停止按钮 → `abort`。
- 斜杠命令：`get_commands` 结果 + 内置客户端命令（`/new`、`/compact`、`/model`、`/sessions`、`/resume`、`/fork`、`/export` 等）做自动补全。
- `@` 文件补全：宿主用 `vscode.workspace.findFiles` 提供候选，发送时作为普通文本（Pi 会按 `@path` 解析）或作为提示词模板。
- 图片：粘贴/拖拽 → webview 转 base64 → `prompt.images`。
- 模型：`get_available_models` 选择器 → `set_model`；思考强度：`get_available_thinking_levels` → `set_thinking_level`；自动压缩/自动重试开关。
- 会话：历史抽屉（当前会话树 `get_tree`、fork/clone/切换/命名/导出 `export_html` → 用 `vscode.env.openExternal` 或写到临时文件打开）。
- 上下文统计：`get_session_stats`（token 用量、费用等）。

**Extension UI 桥（`extension_ui_request`）**

| method | 处理 |
|---|---|
| `select` | 优先 webview 内弹窗（保证体验一致），或 `vscode.window.showQuickPick`；回 `{id, value}` 或 `{id, cancelled:true}` |
| `confirm` | webview 弹窗 / `showInformationMessage(modal)`；回 `{id, confirmed}` |
| `input` | webview 弹窗 / `showInputBox`；回 `{id, value}` |
| `editor` | webview 多行编辑器（`prefill` 预填）；回 `{id, value}` |
| `notify` | webview toast / `showWarningMessage`/`showErrorMessage`；不回 |
| `setStatus` | 状态栏项（按 `statusKey` 维护）；`statusText` 缺省 = 清除 |
| `setWidget` | 输入框上方/下方渲染文本块（按 `widgetKey`）；缺省 = 清除 |
| `setTitle` | 更新面板标题 |
| `set_editor_text` | 填入 Composer |

> RPC 模式不支持 `custom()`、`onTerminalInput()`、主题切换等 TUI 独占能力；需要这些能力的扩展提示用户"在终端打开 Pi"。

### 5.5 状态同步与恢复

- 每个会话维护 `ConversationStore`：消息列表（按 `message` 顺序 + 流式占位）、工具调用表（`toolCallId → {args, status, partial, result}`）、队列、压缩/重试状态、运行态。
- 宿主是唯一真相源；webview 通过 `postMessage` 接收增量补丁（`stateSnapshot` 全量 + `statePatch` 增量），Webview 重载时先发快照。
- 进程异常退出：保留最后快照，显示"进程已退出（code）— 重启/查看日志"，重启后 `get_messages` 对齐。

### 5.6 安全

- Webview CSP：`default-src 'none'`，脚本用 nonce，仅允许扩展内资源；markdown 渲染对 HTML 做白名单/转义，链接点击交给宿主 `openExternal` 前校验 scheme。
- 不把凭据/环境变量/原始 stderr 中的敏感内容送进 webview；日志进 OutputChannel。
- `spawn` 一律 `shell: false`，参数数组传递；`piPath` 来自用户设置时给出明确说明。
- Pi 本身不逐工具审批——在 README/首次使用提示中说明工具以当前用户权限执行。

### 5.7 生命周期

- 面板可见时懒启动；面板 dispose → 优雅关进程；扩展 deactivate → 全部关闭。
- 空闲超时可配置（默认不自动杀，保留会话状态）。
- 重连/重启为显式动作，不自动重放 prompt（避免重复执行工具）。

---

## 6. 技术栈与目录结构

- 语言：TypeScript；扩展宿主用 esbuild 打成 CJS（`external: ['vscode']`）；Webview 用 React + Vite（或 esbuild）打成 ESM 单文件 + CSS。
- 无运行时依赖 Pi 包（只按协议通信；可从 `docs/rpc-types.ts` 抄一份类型定义放 `src/shared/pi-types.ts` 以锁定协议版本）。
- 打包：`@vscode/vsce package` → `.vsix`（后续可发 Open VSX / Marketplace）。
- 测试：协议解析单测（分帧、`U+2028`）、`ConversationStore` 单测、基于 mock Pi RPC 脚本的集成测试；`@vscode/test-electron` 可选。

```
pi-nook/
├─ package.json                     # contributes: viewsContainers, views, commands, config, keybindings
├─ src/
│  ├─ shared/
│  │  ├─ protocol.ts                # Host ↔ Webview 消息类型
│  │  └─ pi-types.ts                # RPC 命令/事件/消息类型（按 Pi 1.x 锁定）
│  ├─ extension/
│  │  ├─ extension.ts               # activate / 注册
│  │  ├─ config.ts                  # piNook.* 设置
│  │  ├─ pi/locator.ts              # 查找 pi、版本校验、登录 shell PATH 探测
│  │  ├─ pi/jsonl.ts                # LF 分帧（不用 readline）
│  │  ├─ pi/rpcClient.ts            # 请求关联、事件分发、背压、超时
│  │  ├─ pi/sessionProcess.ts       # 单会话进程生命周期
│  │  ├─ store/conversationStore.ts # 流式拼装、工具表、快照/补丁
│  │  ├─ view/chatViewProvider.ts   # WebviewViewProvider、消息路由
│  │  ├─ ui/extensionUiBridge.ts    # extension_ui_request 处理
│  │  ├─ ui/diff.ts                 # edit/write diff 与 vscode.diff
│  │  ├─ terminal.ts                # 安装 / 登录 / 打开 TUI
│  │  └─ trust.ts                   # 项目信任检测与引导
│  └─ webview/
│     ├─ main.tsx / App.tsx
│     ├─ components/{MessageList,ToolCallCard,DiffView,Composer,SlashMenu,ModelPicker,SessionDrawer,Dialog,StatusBar}
│     └─ styles.css                 # 使用 VS Code CSS 变量，跟随主题
└─ test/
```

`package.json` 关键贡献点：
- `viewsContainers.activitybar` + `views`：侧边栏 "Pi"。
- `commands`：`piNook.newSession`、`piNook.openInTerminal`、`piNook.installPi`、`piNook.refreshSessions` 等。
- `configuration`：`piNook.piPath`、`piNook.args`、`piNook.env`、`piNook.defaultModel`、`piNook.defaultThinkingLevel`、`piNook.streamingBehavior`（steer/followUp）、`piNook.autoApproveProject`（谨慎，默认 false）。
- `extensionKind: ["workspace"]`；`engines.vscode` 视目标版本定。

---

## 7. 里程碑

| 阶段 | 内容 | 验收 |
|---|---|---|
| **M0 骨架** | 扩展脚手架 + 侧边栏 WebviewView + `locator` + spawn `pi --mode rpc` + JSONL 客户端（分帧/关联/事件） | 输入一句话能看到流式文本；`get_state` 成功；stderr 进 OutputChannel |
| **M1 聊天闭环** | 消息流式渲染、工具调用卡片、`abort`、运行态、错误提示、基础 markdown | 能完成一次读文件/改文件/跑命令的任务；中止可用；`agent_settled` 后恢复输入 |
| **M2 会话与配置** | 会话恢复/新建、`get_messages` 重建、模型与思考强度、斜杠命令、`@` 文件、图片、队列（steer/follow_up）、`compact` | 关掉面板重开能恢复对话；切换模型生效；`pi -c` 在终端能续上同一会话 |
| **M3 扩展 UI 桥** | `select/confirm/input/editor/notify/setStatus/setWidget/set_editor_text/setTitle` 全量桥接 | 装一个用 `ctx.ui.*` 的 Pi 扩展，在 VSCode 里能正常弹窗与显示状态 |
| **M4 远程/容器打磨** | PATH 探测与安装引导、登录引导（`--no-browser`）、项目信任横幅、终端逃生口、diff 视图、版本诊断 | Remote-SSH 与 Dev Container 中从零到可用（安装→登录→对话） |
| **M5 体验完善** | 会话树/分支/fork/clone、导出 HTML、上下文统计、快捷键、主题适配、i18n、打包发布 | `.vsix` 可安装；多根工作区切换；长时间会话性能可接受 |

---

## 8. 风险与对策

| 风险 | 影响 | 对策 |
|---|---|---|
| Pi 要求 Node ≥ 22.19，远端 `node` 过旧 | 启动失败 | 启动时校验并展示 stderr；引导安装新 Node 或使用独立二进制 `pi`；`locator` 支持显式 `piPath` |
| Extension Host 的 PATH 不含 nvm/fnm/bun 路径 | 找不到 `pi` | 登录 shell 解析 + 常见路径探测 + 设置项 + 安装引导 |
| Pi RPC 协议随版本变化 | 解析错位 | 启动时记录 `pi --version`；协议类型锁定；对未知事件容错忽略；启动时版本范围告警 |
| 项目信任在 RPC 下无提示 | 项目扩展/skills 静默不加载 | 检测并显示信任横幅；提供终端 `/trust` 与 `--approve` 选项 |
| 远端 OAuth 登录 | 浏览器回调不通 | 终端内 `pi auth login <provider> --no-browser`；扩展只触发+提示重试 |
| 长会话/大量工具输出导致 webview 卡顿 | 体验差 | 大输出折叠与截断（保留"在终端/文件查看"）、虚拟列表、补丁式更新 |
| 扩展 `custom()` 等 TUI 能力不可用 | 个别扩展交互缺失 | 文档说明 + "在终端打开 Pi"按钮 |
| 进程崩溃/异常退出 | 会话中断 | 保留快照、退出码提示、一键重启并用 `get_messages` 对齐 |
| Windows 上 `pi` 是 `.cmd` | spawn 失败 | 解析为 `node cli.js` 方式调用；CI 覆盖 Windows |

---

## 9. 已确认的决定

1. **Webview 技术栈**：React 18 + esbuild（默认方案），无额外 UI 框架依赖。
2. **面板形态**：侧边栏（`WebviewView`，会话列表 + 新建 + 终端入口 + 安装引导）+ 编辑器 Tab（`WebviewPanel`，一个 Tab 一个会话）。
3. **多并发会话/多标签**：支持；每会话独立 `pi --mode rpc` 进程，关闭 Tab 不杀进程，侧边栏可重新打开。
4. **内置安装功能**：侧边栏/聊天面板提供「Install Pi」按钮，在集成终端（即远端环境）执行 `npm install -g @earendil-works/pi-coding-agent`（POSIX 失败回退 `bun add -g`）。
5. **发布范围**：仅 VS Code Marketplace；`engines.vscode` 取 `^1.85.0` 作为兼容底线（VS Code 必需字段），`publisher` 发布前改为自己的 Marketplace 发布者 ID。

---

## 10. 当前实现状态（M0 + M1 + M2）

已完成：
- 扩展骨架：侧边栏 `piNook.sessionsView` + 每会话编辑器 Tab（`WebviewPanel`）+ 命令/配置贡献点 + `extensionKind: ["workspace"]`。
- `locator`：设置值 → 登录 shell `command -v pi` → 进程 PATH → 登录 shell PATH → 常见目录；`--version` 探测；Windows `.cmd` 包装、`.js` 走 `node`；登录 shell PATH 注入子进程环境。
- `PiRpcClient`：LF 分帧（不用 `readline`）、`id` 关联、超时、事件/扩展 UI/退出/stderr 分发、优雅关闭（stdin EOF → SIGTERM → SIGKILL）。
- `Session`：启动/重启/释放；`get_state`/`get_messages`/`get_available_models`/`get_commands`/`get_available_thinking_levels`；流式事件、工具执行、队列、压缩、重试、标题派生；`prompt`（含图片、streamingBehavior）、`abort`、`clear_queue`、`new_session`、`compact`、`set_model`、`set_thinking_level`、`fork`、`clone`、`get_fork_messages`、`set_session_name`、`export_html`。
- 扩展 UI 桥：`select`/`confirm`/`input`/`editor`/`notify` → VS Code 原生 UI；`setStatus`/`setWidget`/`setTitle`/`set_editor_text` 已接入状态与界面。
- Webview 聊天界面：流式文本、thinking 折叠、工具调用卡片（运行中/结果/错误/耗时/实时输出）、markdown（代码块+复制、列表、链接）、用户/图片消息、模型与思考强度选择、斜杠命令补全（`/new`、`/compact` + `get_commands`）、队列展示与清除、重试/压缩横幅、错误横幅（Retry/Install Pi/Open Terminal）、状态栏 widget/status、图片粘贴、`@` 文件补全、头部 ⋯ 菜单（Fork from message / Clone session / Rename session / Compact context / Export HTML）。
- 会话历史与恢复：`sessionStore` 按 Pi 的目录规则（`--session-dir` → `PI_CODING_AGENT_SESSION_DIR` → `sessionDir` 设置（项目覆盖用户）→ `<agentDir>/sessions/<encoded-cwd>`）读取已落盘会话；侧边栏 History 列表（标题=会话名/首条用户消息、消息数、相对时间、已打开标记、删除）；点击以 `--session <file>` 在原 cwd 恢复；原 cwd 不存在时回退为 `--fork` 到当前工作区；已打开的会话文件点击只聚焦已有 Tab。
- 侧边栏：活跃会话列表（状态点、消息数、cwd）、History 列表、新建/打开/关闭/恢复/删除、Pi 检测失败时的安装引导、Pi 版本显示。
- 测试：JSONL 分帧（含 U+2028/2029、多字节分片）、`ConversationStore`、`sessionStore`（目录规则、会话文件解析、历史排序/过滤）、`fileCompletions`（忽略目录、排序）、`projectTrust`（资源检测、信任决定、defaultProjectTrust）、`editDiff`（edits 解析、反向重建、CRLF）单测；`scripts/smoke-rpc.ts`、`scripts/smoke-m2.ts`、`scripts/probe-resume-tools.ts`、`scripts/probe-edit-diff.ts` 对真实 Pi 1.10.0 的 RPC 冒烟。
- **M4**：diff 预览 + `vscode.diff`（虚拟文档 `pi-nook-diff:`，工具启动前文件快照 + edits 反向重建）；项目信任横幅（按 Pi 的 trust-manager 规则检测 `.pi/*`、祖先 `.agents/skills`、`trust.json`、`defaultProjectTrust`，Trust Workspace 写入信任决定并重启）；登录引导（认证错误/无模型横幅 + 终端 `pi auth login`，远端自动 `--no-browser`）；版本提醒（目标 1.10.0）+ stderr 尾部 + Show Logs。

- **M3**：扩展 UI 弹窗改到 webview 内：`select/confirm/input/editor`（多行编辑器）以 webview 弹窗呈现，`notify` → webview toast；无面板时回退原生对话框；支持 Pi 的 `timeout`（到点自动关闭 webview 弹窗并取消）；面板关闭时取消挂起对话框；`UiRouter` 路由层无 vscode 依赖可单测。

- **M5**：
  - 上下文用量/费用（`get_session_stats` → 输入框下方 `Context xx%` + 费用，悬停明细）；
  - 增量/补丁式状态更新（`shared/patch.ts` + `StoreChange`，首次全量后只发变化的消息/工具/meta 字段）；长会话渐进渲染（默认最后 60 条，可展开更早）+ 大输出折叠；
  - 重载后自动恢复上次打开的会话 Tab（`workspaceState` 记录打开的 Tab，启动时 `--session` 恢复）；
  - 快捷键（`Ctrl/Cmd+K` 聚焦输入框，`Ctrl+Alt+N`/`Cmd+Alt+N` 新建会话）；
  - 多根工作区新建会话目录选择；跨工作区历史（History 的 Workspace/All 切换）；
  - `@` 目录补全（目录以 `/` 结尾，选中后继续补全该目录下内容）；
  - 会话树只读视图（`get_tree` 展平展示分支/label/当前 leaf）；
  - Markdown 表格与任务列表；登录 provider 选择（多个 provider 时 QuickPick）；
  - 测试：`patch`（补丁生成/应用/清空字段）、`sessionTree`（展平/活动分支/leaf）、`listAllSessionFiles`、`@` 目录补全、store 变更事件；`scripts/probe-m5.ts` 对真实 Pi 验证增量补丁、stats、get_tree。

尚未做（后续）：
- M4 剩余：Remote-SSH / Dev Container 实机验证（代码层面已按 remote 设计）。
- 发布准备：设置 `publisher`/`repository`/`icon`、`vsce publish`；已补 `CHANGELOG.md`。
- 其它可选：代码语法高亮、会话内分支切换（RPC 无移动 leaf 命令）、`write` 历史 diff 旧内容还原。

---

## 11. 待定问题（后续确认）

1. 是否需要「所有工作区历史」视图（当前 History 仅列出当前工作区 cwd 的会话）？
2. 是否需要多根工作区下每个会话选择工作区目录（当前默认第一个文件夹）？
