# Pi Nook

**English** | [简体中文](README.zh-CN.md)

Pi Nook brings the [Pi](https://pi.dev) coding agent into VS Code with a native chat UI (Claude Code style). Under the hood it drives the very same `pi` you installed for your terminal (`pi --mode rpc`). Works locally, over Remote-SSH, in Dev Containers and WSL: the extension runs in the VS Code extension host (i.e. on the remote machine / container) and shares config, credentials, extensions, skills, MCP servers and session files with the terminal Pi.

See `PLAN.md` in the repository for the full design notes.

## Features

- **Pi** sidebar: active sessions, persisted **History**, new session, and install guidance when Pi is missing.
- **Editor tabs**: one chat tab per session; open as many as you like, split them, close a tab without ending the session and reopen it from the sidebar.
- **Session restore**: History reads Pi's own session directory (same files as `pi --resume`) with a **Workspace / All** scope switch. Click an entry to resume it with `--session <file>` in its original working directory (falls back to `--fork` into the current workspace if that directory is gone). Delete history entries; previously open tabs are restored automatically after a window reload.
- **Streaming replies**, collapsible thinking, tool call cards (live output / result / error / duration) with collapsible large outputs.
- **Context usage / cost**: below the composer, in the same format as Pi's terminal footer (`↑in ↓out Rcache Wcache CHhit% $cost percent%/window (auto)`), with a detailed tooltip on hover.
- **Diff preview**: `edit` cards show Pi's diff inline (line numbers, +/- coloring and counts), `write` shows the new content. **Open in diff editor** opens the native VS Code diff editor using virtual documents (`pi-nook-diff:`), preferring a file snapshot taken before the tool ran and otherwise reconstructing the old content by reverse-applying the edits.
- **Project trust**: detects trust-gated `.pi/*` resources and `~/.pi/agent/trust.json` decisions. When Pi would silently skip project resources in RPC mode, a banner offers **Trust Workspace** (writes the trust decision and restarts the session).
- **Login guidance**: detects authentication errors or missing models and offers **Login**, which runs `pi auth login <provider>` in the integrated terminal (with `--no-browser` in remote windows).
- **Version & diagnostics**: warns when the installed Pi version differs from the targeted protocol version (1.10.0); appends recent stderr to exit errors; **Show Logs** opens the OutputChannel.
- Model and thinking-level pickers (pill dropdowns below the composer), slash commands (`/new`, `/compact` plus Pi's `get_commands`), **`@` file and directory completion**, image paste.
- Queue messages while Pi is running (steer / follow-up queue display and clear), abort, compact, retry banners.
- **⋯ menu** in the chat header: Fork from message, Clone session, Rename session, Compact context, Export HTML, Session tree (read-only branch view), Login in terminal, Show Logs.
- Multi-root workspaces: choose the workspace folder when creating a session.
- Markdown tables and task lists; long conversations render progressively (last 60 messages by default, load earlier on demand).
- **Pi extension UI bridge**: `select` / `confirm` / `input` / `editor` (multi-line, Ctrl/Cmd+Enter to submit) / `notify` are rendered as dialogs and toasts inside the chat webview, falling back to native VS Code dialogs when no chat tab is open; `setStatus` / `setWidget` / `setTitle` / `set_editor_text` update the UI; pending dialogs are cancelled when the panel closes and Pi's `timeout` is honored.
- **Slash commands**: `/model`, `/thinking`, `/compact [instructions]`, `/name`, `/fork`, `/clone`, `/export [path]`, `/tree`, `/session`, `/copy`, `/login`, `/logout`, `/trust`, `/reload`, `/settings`, `/mcp`, `/help`, `/hotkeys` plus Pi extension, prompt and skill commands, with source badges and argument hints.
- **Settings and MCP managers**: `/settings` edits session RPC settings and opens Pi/VS Code config files; `/mcp` manages MCP servers, tools, exposure, sign-in and reconnects.

## Usage

1. Install Pi in the target environment (local machine, remote server, or container):
   ```sh
   npm install -g @earendil-works/pi-coding-agent
   ```
   You can also click **Install Pi** in the Pi sidebar; it runs the install command in a terminal connected to the current window.
2. Open the **Pi** sidebar in VS Code and click **New Session**.
3. Type in the chat tab. Type `@` to complete files and directories in the workspace; the `⋯` menu offers Fork / Clone / Rename / Compact / Export HTML / Session tree. The first time you use a provider you need to log in: click the **Login** button on the authentication banner (or use `Login in terminal…` in the `⋯` menu), then run `pi auth login <provider>` in the integrated terminal (add `--no-browser` on remote environments for the device-code flow), and click **Retry** or reopen the session.

## Settings

| Setting | Default | Description |
|---|---|---|
| `piNook.piPath` | `""` | Path to the `pi` executable (or `cli.js`). Leave empty to auto-detect via the login shell (`command -v pi`), PATH, and common install locations. In remote windows the path refers to the remote machine. |
| `piNook.args` | `[]` | Extra arguments passed to every `pi --mode rpc` process (e.g. `--agent-dir`, `--model`). |
| `piNook.env` | `{}` | Extra environment variables (e.g. `PI_OFFLINE`, `PI_CODING_AGENT_DIR`). |
| `piNook.streamingBehavior` | `"steer"` | How messages sent while Pi is running are queued: `steer` (after the current turn's tool calls) or `followUp` (after the current run). |
| `piNook.autoApproveProject` | `false` | Passes `--approve` to Pi so project-local settings, extensions and skills load without a saved trust decision. |

> Legacy `piVscode.*` settings are still read as a fallback when the corresponding `piNook.*` key is not set.

> Note: RPC mode cannot show Pi's built-in project trust prompt; if a project contains protected resources and has no saved decision, Pi skips them (`defaultProjectTrust` defaults to `"ask"`). The chat then shows a trust banner — click **Trust Workspace** (equivalent to `/trust` in the terminal, writes `trust.json`) or temporarily enable `piNook.autoApproveProject` (passes `--approve`).

## Keyboard shortcuts

| Shortcut | Action |
|---|---|
| `Enter` / `Shift+Enter` | Send / newline |
| `Esc` | Abort the running reply / cancel a dialog |
| `Ctrl/Cmd+K` | Focus the composer |
| `Ctrl+Alt+N` / `Cmd+Alt+N` | New session (when focus is in a Pi view) |
| `Tab` / `Enter` | Accept a `/` command or `@` path completion |

## Development

```sh
npm install
npm run build      # builds the extension (dist/extension.js) and webviews (dist/webview/*)
npm run watch      # watch build
npm run typecheck
npm test           # JSONL framing + ConversationStore + more unit tests (Node >= 22.6 runs TS directly)
```

Press `F5` in VS Code to launch the Extension Development Host (`.vscode/launch.json` builds first).

Smoke tests against a real Pi binary:

```sh
npx esbuild scripts/smoke-rpc.ts --bundle --platform=node --format=cjs --outfile=dist/smoke.cjs
node dist/smoke.cjs
PI_SMOKE_PROMPT=1 node dist/smoke.cjs   # also sends a prompt and waits for agent_settled

# M2: rename / fork / clone / export_html / history list / --session resume
npx esbuild scripts/smoke-m2.ts --bundle --platform=node --format=cjs --outfile=dist/smoke-m2.cjs
node dist/smoke-m2.cjs

# M5: incremental patches / session stats / session tree
npx esbuild scripts/probe-m5.ts --bundle --platform=node --format=cjs --outfile=dist/probe-m5.cjs
node dist/probe-m5.cjs
```

Package the `.vsix`:

```sh
npm run package    # set package.json "publisher" to your Marketplace publisher ID first
```

> The repository URL is configured in `package.json`, so vsce rewrites relative README links (including the language switch) to GitHub URLs when packaging.

## Project layout

```
src/
  shared/protocol.ts        # host <-> webview messages and the SessionState model
  shared/patch.ts           # incremental state patch generation/application (no vscode dependency)
  shared/pi-types.ts        # Pi RPC wire types (permissive, tolerates unknown fields/events)
  extension/
    pi/jsonl.ts             # strict LF framing (no readline)
    pi/rpcClient.ts         # pi --mode rpc subprocess client
    pi/locator.ts           # locate pi, version probe, login shell PATH
    pi/session.ts           # one session: process, event reduction, commands, extension UI
    pi/sessionStore.ts      # session directory rules, history file parsing (no vscode dependency)
    pi/projectTrust.ts      # project trust detection and trust.json read/write (no vscode dependency)
    pi/editDiff.ts          # edit/write before/after reconstruction (no vscode dependency)
    pi/sessionTree.ts       # get_tree flattening for the read-only branch view (no vscode dependency)
    pi/fileCompletions.ts   # @ file/directory completion scan and ranking (no vscode dependency)
    store/conversationStore.ts  # streaming assembly, message normalization, store change events
    sessions/sessionManager.ts  # multi-session management
    view/chatPanel.ts       # editor tabs (WebviewPanel)
    view/sessionsView.ts    # sidebar session list (WebviewView)
    ui/uiHost.ts            # native fallback for extension UI dialogs (when no panel is open)
    ui/uiRouter.ts          # extension UI routing: webview first / native fallback / timeouts (no vscode dependency)
    ui/diff.ts              # pi-nook-diff virtual documents + vscode.diff
    terminal.ts             # install Pi / login and logout terminal helpers
  webview/chat|sessions/    # React UI
```
