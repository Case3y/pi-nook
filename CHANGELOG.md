# Changelog

## 0.1.0

Pi Nook 0.1.0.

- Slash commands: /model, /thinking, /compact [instructions], /name, /fork, /clone, /export, /tree, /session, /copy, /login, /logout, /trust, /reload, /settings, /mcp, /help, /hotkeys with source badges and argument hints.
- /settings modal: model, thinking, auto compaction, auto retry, steering mode, follow-up mode, and entry points for Pi user/project settings and VS Code settings.
- /mcp manager: server status, tools, exposure, enable/disable, project overrides, OAuth sign-in/sign-out, reconnect, and config file entry points.
- Branded PNG logos for Marketplace and chat tab; removed redundant Open in Terminal, New Session and Refresh toolbar buttons; improved header menu contrast.

### Core
- Chat panel in an editor tab per session (multi-session, multi-tab) driven by `pi --mode rpc`; sidebar with active sessions and persisted history.
- Works in Remote-SSH / Dev Containers / WSL: the extension runs in the workspace extension host and drives the `pi` installed there, sharing config, credentials, extensions, skills, MCP servers and sessions with the terminal Pi.
- Streaming replies, collapsible thinking, tool call cards (live output, result, error, duration), abort, steer/follow-up queue, compaction and retry banners.
- Session history restored from Pi's session files (`--session`), delete history entries, fork from message, clone, rename, export HTML.
- Model and thinking-level selectors (custom dropdowns below the composer), image paste, slash command completion, `@` file and directory completion.
- Pi extension UI bridge: `select` / `confirm` / `input` / `editor` (multi-line) / `notify` rendered in the chat webview, with native VS Code fallback when no chat tab is open; `setStatus` / `setWidget` / `setTitle` / `set_editor_text`.
- Diff preview for `edit` / `write` tool calls and "Open in diff editor" via virtual documents (`pi-nook-diff:`).
- Project trust detection with a "Trust Workspace" banner (writes Pi's `trust.json` and reloads).
- Login guidance (runs `pi auth login` in the integrated terminal, `--no-browser` on remote windows), Pi version warnings and Show Logs diagnostics.
- Context usage / cost display from `get_session_stats`.
- Incremental state patches between host and webview, progressive rendering of long conversations, collapsible large tool outputs.
- Restores previously open session tabs after a window reload, multi-root folder picker for new sessions, read-only session tree viewer.
- Markdown tables and task lists in replies.
- Keybindings: `Ctrl+Alt+N` / `Cmd+Alt+N` new session (in Pi views), `Ctrl/Cmd+K` focus composer, `Esc` abort / cancel dialog.
- Extension renamed to **Pi Nook**: settings use the `piNook.*` namespace (legacy `piVscode.*` settings are still read as a fallback), commands/views use `piNook.*`, and the diff scheme is `pi-nook-diff:`.
