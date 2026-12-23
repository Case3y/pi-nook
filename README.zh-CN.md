# Pi Nook

[English](README.md) | **简体中文**

Pi Nook 让你在 VS Code 里使用 [Pi](https://pi.dev) 编程代理：原生聊天界面（类 Claude Code），底层直接驱动你在终端里安装的同一个 `pi`（`pi --mode rpc`）。支持本机、Remote-SSH、Dev Containers、WSL——扩展运行在 VS Code 扩展宿主所在的环境（即远端），与终端 Pi 共享配置、登录凭据、扩展、skills、MCP 和会话文件。

完整方案见仓库中的 `PLAN.md`。

## 功能

- 侧边栏 **Pi**：活跃会话列表、**History（已落盘会话历史）**、新建会话、Pi 未安装时的安装引导。
- 编辑器 Tab：每个会话一个聊天标签页，可多开、分屏；关闭 Tab 不结束会话，可从侧边栏重新打开。
- **会话恢复**：History 直接读取 Pi 的会话目录（与 `pi --resume` 同源），支持 **Workspace / All** 切换（跨工作区历史）；点击以 `--session <file>` 在原工作目录恢复；原目录不存在时自动 `--fork` 到当前工作区；支持删除历史会话；窗口重载后自动恢复上次打开的 Tab。
- 流式回复、可折叠 thinking、工具调用卡片（实时输出 / 结果 / 错误 / 耗时），大输出可折叠展开。
- **上下文用量 / 费用**：输入框下方按原生 Pi 终端 footer 的格式显示 `↑in ↓out Rcache Wcache CHhit% $cost percent%/window (auto)`，悬停看 token 明细。
- **diff 预览**：`edit` 卡片内联展示 Pi 的 diff（带行号、增删着色与 +/- 统计），`write` 展示新增内容；点 **Open in diff editor** 在 VS Code 原生差异编辑器打开（虚拟文档 `pi-nook-diff:`，优先使用工具启动前的文件快照，缺失时反向应用 edits 重建旧内容）。
- **项目信任**：检测工作区受信任保护的 `.pi/*` 资源与 `~/.pi/agent/trust.json` 决定；RPC 模式下 Pi 会静默跳过未信任项目资源时，聊天里显示横幅，点 **Trust Workspace** 写入信任决定并重启会话。
- **登录引导**：检测到认证类错误或无可用模型时显示横幅，点 **Login** 在集成终端执行 `pi auth login <provider>`（远端自动加 `--no-browser`）。
- **版本与诊断**：Pi 版本与目标版本（1.10.0）不一致时显示提醒；进程异常退出时错误信息附带最近的 stderr；错误横幅 / ⋯ 菜单可 **Show Logs** 打开 OutputChannel。
- 模型与思考强度切换（输入框下方的胶囊下拉）、斜杠命令（`/new`、`/compact` + Pi 的 `get_commands`）、**`@` 文件/目录补全**、图片粘贴。
- 运行中追加消息（steer / follow-up 队列展示与清除）、中止、压缩、重试提示。
- 聊天头部 **⋯ 菜单**：Fork from message、Clone session、Rename session、Compact context、Export HTML、Session tree（只读分支视图）、Login in terminal、Show Logs。
- 多根工作区：新建会话时可选择工作区目录。
- Markdown 表格与任务列表；长对话渐进渲染（默认显示最后 60 条）。
- Pi 扩展 UI 桥：`select` / `confirm` / `input` / `editor`（多行编辑器，Ctrl/Cmd+Enter 提交）/ `notify` → 在聊天 webview 内弹窗与 toast；面板未打开时回退到 VS Code 原生对话框；`setStatus` / `setWidget` / `setTitle` / `set_editor_text` → 界面状态；面板关闭时挂起的对话框自动取消，支持 Pi 的 `timeout`。
- **斜杠命令**：`/model`、`/thinking`、`/compact [instructions]`、`/name`、`/fork`、`/clone`、`/export [path]`、`/tree`、`/session`、`/copy`、`/login`、`/logout`、`/trust`、`/reload`、`/settings`、`/mcp`、`/help`、`/hotkeys`，以及 Pi 扩展、prompt、skill 命令，显示来源标签与参数提示。
- **设置与 MCP 管理**：`/settings` 修改会话 RPC 设置并打开 Pi / VS Code 配置文件；`/mcp` 管理 MCP 服务器、工具、exposure、登录与重连。

## 使用

1. 在目标环境（本地 / 远端服务器 / 容器）安装 Pi：
   ```sh
   npm install -g @earendil-works/pi-coding-agent
   ```
   也可以在扩展侧边栏点击 **Install Pi**，它会在当前窗口连接的终端里执行安装。
2. 打开 VS Code 的 **Pi** 侧边栏，点击 **New Session**。
3. 在聊天 Tab 输入消息即可。输入 `@` 可按文件名/路径补全当前工作区文件与目录；右上角 `⋯` 可 Fork / Clone / Rename / Compact / Export HTML / Session tree。首次使用某个 provider 需要先登录：点击认证横幅里的 **Login**（或 `⋯` 菜单里的 `Login in terminal…`），再在集成终端执行 `pi auth login <provider>`（远端环境加 `--no-browser` 使用设备码），完成后在聊天错误横幅点 **Retry** 或重开会话。

## 设置

| 设置 | 默认 | 说明 |
|---|---|---|
| `piNook.piPath` | `""` | `pi` 可执行文件（或 `cli.js`）路径；留空自动探测：登录 shell `command -v pi` → PATH → 常见安装目录。远端窗口中路径指远端机器。 |
| `piNook.args` | `[]` | 传给每个 `pi --mode rpc` 的额外参数（如 `--agent-dir`、`--model`）。 |
| `piNook.env` | `{}` | 额外环境变量（如 `PI_OFFLINE`、`PI_CODING_AGENT_DIR`）。 |
| `piNook.streamingBehavior` | `"steer"` | Pi 运行时发送的消息如何排队：`steer`（当前轮工具调用后插入）或 `followUp`（本轮结束后发送）。 |
| `piNook.autoApproveProject` | `false` | 给 Pi 传 `--approve`，直接信任项目本地配置/扩展/skills。 |

> 旧版 `piVscode.*` 设置在未设置对应 `piNook.*` 时仍会作为回退生效。

> 说明：RPC 模式下 Pi 无法弹出内置的项目信任提示；若项目包含受信任保护的资源且未记录信任决定，Pi 会跳过它们（`defaultProjectTrust` 默认 `"ask"`）。此时聊天里会显示信任横幅，点 **Trust Workspace** 即可（等同于在终端执行 `/trust`，写入 `trust.json`）；也可临时开启 `piNook.autoApproveProject`（传 `--approve`）。

## 快捷键

| 快捷键 | 作用 |
|---|---|
| `Enter` / `Shift+Enter` | 发送 / 换行 |
| `Esc` | 中止正在运行的回复 / 取消弹窗 |
| `Ctrl/Cmd+K` | 聚焦输入框 |
| `Ctrl+Alt+N` / `Cmd+Alt+N` | 新建会话（焦点在 Pi 视图时） |
| `Tab` / `Enter` | 接受 `/` 命令或 `@` 路径补全 |

## 开发

```sh
npm install
npm run build      # 构建扩展（dist/extension.js）与 webview（dist/webview/*）
npm run watch      # 监听构建
npm run typecheck
npm test           # JSONL 分帧 + ConversationStore 等单测（Node >= 22.6 直接跑 TS）
```

在 VS Code 中按 `F5` 启动 Extension Development Host（`.vscode/launch.json` 会先执行构建）。

真实 Pi 冒烟测试：

```sh
npx esbuild scripts/smoke-rpc.ts --bundle --platform=node --format=cjs --outfile=dist/smoke.cjs
node dist/smoke.cjs
PI_SMOKE_PROMPT=1 node dist/smoke.cjs   # 额外发一条 prompt 并等待 agent_settled

# M2：rename / fork / clone / export_html / 历史列表 / --session 恢复
npx esbuild scripts/smoke-m2.ts --bundle --platform=node --format=cjs --outfile=dist/smoke-m2.cjs
node dist/smoke-m2.cjs

# M5：增量补丁 / 上下文统计 / 会话树
npx esbuild scripts/probe-m5.ts --bundle --platform=node --format=cjs --outfile=dist/probe-m5.cjs
node dist/probe-m5.cjs
```

打包 `.vsix`：

```sh
npm run package    # 需要先设置 package.json 的 publisher 为你的 Marketplace 发布者 ID
```

> `package.json` 已配置 GitHub 仓库地址，vsce 打包时会把 README 相对链接（包括语言切换链接）重写为 GitHub URL。

## 结构

```
src/
  shared/protocol.ts        # 宿主 ↔ webview 消息与 SessionState 模型
  shared/patch.ts           # 增量状态补丁的生成与应用（无 vscode 依赖）
  shared/pi-types.ts        # Pi RPC 线协议类型（宽松，容忍未知字段/事件）
  extension/
    pi/jsonl.ts             # 严格 LF 分帧（不使用 readline）
    pi/rpcClient.ts         # pi --mode rpc 子进程客户端
    pi/locator.ts           # 定位 pi、版本探测、登录 shell PATH
    pi/session.ts           # 单会话：进程、事件归约、命令、扩展 UI 处理
    pi/sessionStore.ts      # 会话目录规则、历史会话文件解析（无 vscode 依赖）
    pi/projectTrust.ts      # 项目信任检测与 trust.json 读写（无 vscode 依赖）
    pi/editDiff.ts          # edit/write 的 before/after 重建（无 vscode 依赖）
    pi/sessionTree.ts       # get_tree 展平为只读分支行（无 vscode 依赖）
    pi/fileCompletions.ts   # @ 文件/目录补全的扫描与排序（无 vscode 依赖）
    store/conversationStore.ts  # 流式增量拼装、消息归一化、store 变更事件
    sessions/sessionManager.ts  # 多会话管理
    view/chatPanel.ts       # 编辑器 Tab（WebviewPanel）
    view/sessionsView.ts    # 侧边栏会话列表（WebviewView）
    ui/uiHost.ts            # 扩展 UI 弹窗原生回退（无面板时）
    ui/uiRouter.ts          # 扩展 UI 路由：webview 优先 / 原生回退 / 超时与取消（无 vscode 依赖）
    ui/diff.ts              # pi-nook-diff 虚拟文档 + vscode.diff
    terminal.ts             # 安装 Pi / 登录和登出终端辅助
  webview/chat|sessions/    # React 界面
```
