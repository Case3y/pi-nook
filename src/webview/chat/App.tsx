import * as React from "react";
import { post } from "../api";
import { applyStatePatch } from "../../shared/patch";
import type {
  ChatToHostMessage,
  ForkMessageOption,
  HostToChatMessage,
  McpExposure,
  McpServerInfo,
  McpStatus,
  QueueMode,
  SessionState,
  SessionTreeRow,
  UiCommand,
  UiContentBlock,
  UiDialogRequest,
  UiMessage,
  UiStats,
  UiToolCallBlock,
  UiToolExecution,
} from "../../shared/protocol";
import { Markdown } from "./Markdown";
import { ToolCallCard } from "./ToolCallCard";
import { Chevron } from "./Chevron";

const BUILTIN_COMMANDS: UiCommand[] = [
  { name: "new", description: "Start a new session", source: "builtin" },
  { name: "model", description: "Select a model or set provider/model", source: "builtin", argumentHint: "[provider/model]" },
  { name: "thinking", description: "Set the thinking level", source: "builtin", argumentHint: "[level]" },
  { name: "compact", description: "Compact the conversation context", source: "builtin", argumentHint: "[instructions]" },
  { name: "name", description: "Set the session display name", source: "builtin", argumentHint: "[name]" },
  { name: "fork", description: "Fork from an earlier user message", source: "builtin" },
  { name: "clone", description: "Clone the current session", source: "builtin" },
  { name: "export", description: "Export the session as HTML", source: "builtin", argumentHint: "[path]" },
  { name: "tree", description: "Show the session tree (read-only)", source: "builtin" },
  { name: "session", description: "Show current session information", source: "builtin" },
  { name: "copy", description: "Copy the last assistant message", source: "builtin" },
  { name: "login", description: "Log in to a provider in the terminal", source: "builtin", argumentHint: "[provider]" },
  { name: "logout", description: "Log out of a provider in the terminal", source: "builtin", argumentHint: "[provider]" },
  { name: "trust", description: "Trust this workspace for Pi project resources", source: "builtin" },
  { name: "reload", description: "Restart Pi and reload commands and models", source: "builtin" },
  { name: "settings", description: "Session settings and Pi config files", source: "builtin" },
  { name: "mcp", description: "Manage MCP servers", source: "builtin", argumentHint: "[login|logout|reconnect] [server]" },
  { name: "help", description: "Show keyboard shortcuts and commands", source: "builtin" },
  { name: "hotkeys", description: "Show keyboard shortcuts", source: "builtin" },
];

const COMMAND_ALIASES: Record<string, string> = { rename: "name" };
const KNOWN_TUI_COMMANDS = ["resume", "import", "scoped-models", "llama", "share", "bug", "changelog", "quit"];

function sourceLabel(source: string | undefined): string {
  switch (source) {
    case "builtin":
    case "client":
      return "builtin";
    case "extension":
      return "extension";
    case "prompt":
      return "prompt";
    case "skill":
      return "skill";
    default:
      return source ?? "";
  }
}

interface Attachment {
  id: string;
  name: string;
  data: string;
  mimeType: string;
}

const MAX_ATTACHMENTS = 10;
const MAX_IMAGE_BYTES = 15 * 1024 * 1024;

function readImageFile(file: File, id: string): Promise<Attachment> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(reader.error ?? new Error("Failed to read image"));
    reader.onload = () => {
      const result = String(reader.result ?? "");
      const comma = result.indexOf(",");
      if (comma < 0) {
        reject(new Error("Unsupported image data"));
        return;
      }
      const header = result.slice(0, comma);
      const mimeFromData = header.match(/^data:([^;]+)/)?.[1];
      resolve({
        id,
        name: file.name || "image",
        data: result.slice(comma + 1),
        mimeType: file.type || mimeFromData || "image/png",
      });
    };
    reader.readAsDataURL(file);
  });
}

function isImageFile(file: File): boolean {
  if (file.type) return file.type.startsWith("image/");
  return /\.(png|jpe?g|gif|webp|bmp)$/i.test(file.name);
}

function userMessageText(message: UiMessage): string {
  if (message.role !== "user") return "";
  return message.content
    .filter((block) => block.type === "text")
    .map((block) => (block.type === "text" ? block.text : ""))
    .join("\n")
    .trim();
}

interface ToastState {
  level: "info" | "warning" | "error";
  message: string;
  id: number;
}

/* --------------------------------- icons --------------------------------- */

const Icon = ({ path, size = 16 }: { path: string; size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
    <path d={path} />
  </svg>
);

const ICONS = {
  plus: "M12 5v14M5 12h14",
  terminal: "M4 17l6-5-6-5M12 19h8",
  stop: "M7 7h10v10H7z",
  send: "M12 19V5M6 11l6-6 6 6",
  close: "M6 6l12 12M18 6L6 18",
  refresh: "M20 11a8 8 0 10-2.3 5.7M20 5v6h-6",
  chevron: "M9 6l6 6-6 6",
  more: "M5 12h.01M12 12h.01M19 12h.01",
  chevronUp: "M6 15l6-6 6 6",
  image:
    "M4 4h16a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1z M8.5 9a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3z M21 15l-4.5-4.5a1.5 1.5 0 0 0-2.12 0L6 19",
};

/* ------------------------------ thinking block --------------------------- */

function ThinkingBlock({ thinking }: { thinking: string }) {
  const [open, setOpen] = React.useState(false);
  if (!thinking.trim()) return null;
  return (
    <div className="thinking-block">
      <button className="thinking-toggle" onClick={() => setOpen(!open)}>
        <Chevron open={open} size={13} />
        <span>Thinking</span>
        <span className="thinking-meta">{thinking.length.toLocaleString()} chars</span>
      </button>
      {open ? <div className="thinking-content">{thinking}</div> : null}
    </div>
  );
}

/* ------------------------------ tool block ------------------------------- */

function ToolBlock({ block, tools, streaming }: { block: UiToolCallBlock; tools: Record<string, UiToolExecution>; streaming?: boolean }) {
  const exec = tools[block.id];
  return <ToolCallCard block={block} exec={exec} streaming={streaming} />;
}

/* ------------------------------ message item ----------------------------- */

function MessageItem({ message, tools }: { message: UiMessage; tools: Record<string, UiToolExecution> }) {
  if (message.role === "compactionSummary" || message.role === "branchSummary") {
    const label = message.role === "compactionSummary" ? "Context compacted" : "Branch summary";
    return (
      <div className="system-card">
        <div className="system-card-title">{label}</div>
        <Markdown text={message.summary ?? ""} />
      </div>
    );
  }

  if (message.role === "bashExecution") {
    return (
      <div className="system-card">
        <div className="system-card-title">$ {message.command ?? ""}</div>
        {message.output ? <pre className="tool-pre">{message.output}</pre> : null}
      </div>
    );
  }

  if (message.role === "user") {
    return (
      <div className="msg msg-user">
        <div className="msg-role">You</div>
        <div className="msg-user-body">
          {message.content.map((block, index) => {
            if (block.type === "text") return <Markdown key={index} text={block.text} />;
            if (block.type === "image") {
              return <img key={index} className="msg-image" src={`data:${block.mimeType};base64,${block.data}`} alt="attachment" />;
            }
            return null;
          })}
        </div>
      </div>
    );
  }

  if (message.role === "toolResult") {
    // Orphan tool result (its tool call is not in the transcript): show as plain card.
    const text = message.content
      .map((block) => (block.type === "text" ? block.text : block.type === "other" ? block.summary : ""))
      .filter(Boolean)
      .join("\n");
    return (
      <div className={`system-card ${message.isError ? "system-card-error" : ""}`}>
        <div className="system-card-title">{message.toolName ?? "tool result"}</div>
        {text ? <pre className="tool-pre">{text}</pre> : null}
      </div>
    );
  }

  const isAssistant = message.role === "assistant";
  return (
    <div className={`msg ${isAssistant ? "msg-assistant" : "msg-other"}`}>
      {!isAssistant ? <div className="msg-role">{message.role}</div> : null}
      <div className={`msg-body ${message.streaming ? "msg-streaming" : ""}`}>
        {message.content.map((block, index) => {
          switch (block.type) {
            case "text":
              return block.text ? <Markdown key={index} text={block.text} /> : null;
            case "thinking":
              return <ThinkingBlock key={index} thinking={block.thinking} />;
            case "toolCall":
              return <ToolBlock key={block.id || index} block={block} tools={tools} streaming={message.streaming} />;
            case "image":
              return <img key={index} className="msg-image" src={`data:${block.mimeType};base64,${block.data}`} alt="image" />;
            case "other":
              return (
                <pre key={index} className="tool-pre">
                  {block.summary}
                </pre>
              );
            default:
              return null;
          }
        })}
        {message.streaming && message.content.length === 0 ? (
          <div className="typing-indicator">
            <span />
            <span />
            <span />
          </div>
        ) : null}
        {message.stopReason === "error" ? (
          <div className="msg-error">{message.errorMessage || "Model error"}</div>
        ) : message.stopReason === "aborted" ? (
          <div className="msg-note">Aborted</div>
        ) : message.stopReason === "length" ? (
          <div className="msg-note">Stopped at the output token limit</div>
        ) : null}
      </div>
    </div>
  );
}

/* ------------------------------- stats pill ------------------------------ */

/** Same compact token formatting as Pi's terminal footer. */
function formatTokens(count: number): string {
  if (count < 1000) return count.toString();
  if (count < 10000) return `${(count / 1000).toFixed(1)}k`;
  if (count < 1000000) return `${Math.round(count / 1000)}k`;
  if (count < 10000000) return `${(count / 1000000).toFixed(1)}M`;
  return `${Math.round(count / 1000000)}M`;
}

function StatsPill({ stats, autoCompactionEnabled }: { stats: UiStats; autoCompactionEnabled?: boolean }) {
  const parts: string[] = [];
  const { input, output, cacheRead, cacheWrite } = stats.tokens;

  // Mirrors Pi's interactive footer: ↑in ↓out RcacheRead WcacheWrite CHhit% $cost percent%/window (auto)
  if (input) parts.push(`↑${formatTokens(input)}`);
  if (output) parts.push(`↓${formatTokens(output)}`);
  if (cacheRead) parts.push(`R${formatTokens(cacheRead)}`);
  if (cacheWrite) parts.push(`W${formatTokens(cacheWrite)}`);
  if ((cacheRead > 0 || cacheWrite > 0) && stats.cacheHitRate !== undefined) {
    parts.push(`CH${stats.cacheHitRate.toFixed(1)}%`);
  }
  if (stats.cost) parts.push(`$${stats.cost.toFixed(3)}`);

  const contextWindow = stats.contextWindow ?? 0;
  const percent = stats.contextPercent;
  const autoIndicator = autoCompactionEnabled ? " (auto)" : "";
  const contextDisplay =
    percent === null || percent === undefined
      ? `?/${formatTokens(contextWindow)}${autoIndicator}`
      : `${percent.toFixed(1)}%/${formatTokens(contextWindow)}${autoIndicator}`;
  const contextClass =
    percent != null && percent > 90 ? "stats-context-error" : percent != null && percent > 70 ? "stats-context-warn" : "";

  if (parts.length === 0 && contextWindow === 0) return null;

  const title = [
    `Tokens: ↑${input.toLocaleString()} ↓${output.toLocaleString()} (cache read ${cacheRead.toLocaleString()}, cache write ${cacheWrite.toLocaleString()})`,
    stats.cacheHitRate !== undefined ? `Cache hit rate: ${stats.cacheHitRate.toFixed(1)}%` : undefined,
    stats.cost !== undefined ? `Cost: $${stats.cost.toFixed(3)}` : undefined,
    stats.contextTokens != null && contextWindow
      ? `Context: ${stats.contextTokens.toLocaleString()} / ${contextWindow.toLocaleString()} tokens`
      : undefined,
  ]
    .filter(Boolean)
    .join("\n");

  return (
    <span className="stats-line" title={title}>
      {parts.length > 0 ? <span className="stats-parts">{parts.join(" ")}</span> : null}
      <span className={`stats-context ${contextClass}`}>{contextDisplay}</span>
    </span>
  );
}

/* ------------------------------ session tree ----------------------------- */

const TREE_KIND_LABELS: Record<SessionTreeRow["kind"], string> = {
  user: "user",
  assistant: "assistant",
  tool: "tool",
  compaction: "compaction",
  branchSummary: "branch",
  label: "label",
  modelChange: "model",
  thinkingChange: "thinking",
  custom: "custom",
  system: "system",
  other: "entry",
};

function SessionTreeModal({ tree, leafId, onClose }: { tree: SessionTreeRow[]; leafId?: string; onClose: () => void }) {
  return (
    <ModalShell title="Session tree (read-only)" onClose={onClose}>
      <div className="modal-hint">
        Branches recorded in this session. Switching branches is only available in the terminal Pi UI (/tree).
      </div>
      <div className="tree-list">
        {tree.length === 0 ? (
          <div className="modal-hint">No entries yet.</div>
        ) : (
          tree.map((row) => (
            <div
              key={row.id}
              className={`tree-row tree-row-${row.kind} ${row.onActiveBranch ? "tree-row-active" : ""} ${
                row.isLeaf ? "tree-row-leaf" : ""
              }`}
              style={{ paddingLeft: 12 + row.depth * 14 }}
            >
              <span className="tree-marker">{row.isLeaf ? "●" : row.onActiveBranch ? "│" : "○"}</span>
              <span className={`tree-kind tree-kind-${row.kind}`}>{TREE_KIND_LABELS[row.kind] ?? row.kind}</span>
              {row.label ? <span className="tree-label">{row.label}</span> : null}
              <span className="tree-text">{row.text}</span>
            </div>
          ))
        )}
      </div>
      {leafId ? <div className="dialog-hint tree-leaf-note">Current leaf: {leafId}</div> : null}
    </ModalShell>
  );
}

/* --------------------------------- modals -------------------------------- */

type ModalState =
  | { kind: "fork"; messages: ForkMessageOption[] }
  | { kind: "rename"; initial: string }
  | { kind: "model" }
  | { kind: "thinking" }
  | { kind: "sessionInfo" }
  | { kind: "settings" }
  | { kind: "mcp" }
  | { kind: "help" }
  | undefined;

function ModalShell({
  title,
  children,
  onClose,
  wide,
}: {
  title: string;
  children: React.ReactNode;
  onClose: () => void;
  wide?: boolean;
}) {
  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className={`modal ${wide ? "modal-wide" : ""}`} onClick={(event) => event.stopPropagation()}>
        <div className="modal-header">
          <div className="modal-title">{title}</div>
          <button className="icon-button" title="Close" onClick={onClose}>
            <Icon path={ICONS.close} size={14} />
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}

function ForkModal({ messages, onClose }: { messages: ForkMessageOption[]; onClose: () => void }) {
  return (
    <ModalShell title="Fork from a message" onClose={onClose}>
      <div className="modal-hint">Pick the user message to branch from. Pi creates a new session starting at that point.</div>
      <div className="fork-list">
        {messages.length === 0 ? (
          <div className="modal-hint">No user messages available to fork from.</div>
        ) : (
          messages.map((item, index) => (
            <button
              key={item.entryId}
              className="fork-item"
              onClick={() => {
                post({ type: "fork", entryId: item.entryId } satisfies ChatToHostMessage);
                onClose();
              }}
            >
              <span className="fork-index">{index + 1}</span>
              <span className="fork-text">{item.text || "(empty message)"}</span>
            </button>
          ))
        )}
      </div>
    </ModalShell>
  );
}

function RenameModal({ initial, onClose }: { initial: string; onClose: () => void }) {
  const [value, setValue] = React.useState(initial);
  const submit = () => {
    post({ type: "rename", name: value } satisfies ChatToHostMessage);
    onClose();
  };
  return (
    <ModalShell title="Rename session" onClose={onClose}>
      <div className="modal-body">
        <input
          className="modal-input"
          autoFocus
          value={value}
          placeholder="Session name (leave empty to clear)"
          onChange={(event) => setValue(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              submit();
            } else if (event.key === "Escape") {
              onClose();
            }
          }}
        />
        <div className="modal-actions">
          <button className="button button-secondary" onClick={onClose}>
            Cancel
          </button>
          <button className="button" onClick={submit}>
            Save
          </button>
        </div>
      </div>
    </ModalShell>
  );
}

/* ------------------------------- command modals -------------------------- */

interface ChoiceOption {
  key: string;
  label: string;
  hint?: string;
  active?: boolean;
}

function ChoiceModal({
  title,
  hint,
  options,
  onSelect,
  onClose,
}: {
  title: string;
  hint?: string;
  options: ChoiceOption[];
  onSelect: (key: string) => void;
  onClose: () => void;
}) {
  return (
    <ModalShell title={title} onClose={onClose}>
      {hint ? <div className="modal-hint">{hint}</div> : null}
      <div className="dialog-options">
        {options.length === 0 ? <div className="modal-hint">No options</div> : null}
        {options.map((option) => (
          <button
            key={option.key}
            className={`dialog-option ${option.active ? "choice-active" : ""}`}
            onClick={() => onSelect(option.key)}
          >
            <span className="choice-main">
              <span className="choice-label">{option.label}</span>
              {option.hint ? <span className="choice-hint">{option.hint}</span> : null}
            </span>
            {option.active ? <span className="dropdown-item-check">✓</span> : null}
          </button>
        ))}
      </div>
      <div className="modal-actions dialog-actions">
        <button className="button button-secondary" onClick={onClose}>
          Close
        </button>
      </div>
    </ModalShell>
  );
}

function SessionInfoModal({ state, onClose }: { state: SessionState | undefined; onClose: () => void }) {
  if (!state) {
    return (
      <ModalShell title="Session information" onClose={onClose}>
        <div className="modal-body">
          <div className="modal-hint">No active session.</div>
        </div>
      </ModalShell>
    );
  }
  const stats = state.stats;
  const rows: { label: string; value: string }[] = [
    { label: "Title", value: state.sessionName || state.title || "(unnamed)" },
    { label: "Session ID", value: state.sessionId || "(not saved)" },
    { label: "Session file", value: state.sessionFile || "(not saved)" },
    { label: "Working directory", value: state.cwd },
    { label: "Model", value: state.model ? `${state.model.provider}/${state.model.id}` : "(none)" },
    { label: "Thinking", value: state.thinkingLevel || "(default)" },
    { label: "Messages", value: String(state.messages.length) },
  ];
  if (stats) {
    rows.push({
      label: "Tokens",
      value: `↑${stats.tokens.input} ↓${stats.tokens.output} cache read ${stats.tokens.cacheRead} cache write ${stats.tokens.cacheWrite} (total ${stats.tokens.total})`,
    });
    rows.push({
      label: "Context",
      value:
        stats.contextTokens != null && stats.contextWindow
          ? `${stats.contextTokens} / ${stats.contextWindow}${
              stats.contextPercent != null ? ` (${stats.contextPercent.toFixed(1)}%)` : ""
            }`
          : "unknown",
    });
    if (stats.cost !== undefined) rows.push({ label: "Cost", value: `$${stats.cost.toFixed(4)}` });
  }
  return (
    <ModalShell title="Session information" onClose={onClose}>
      <div className="info-grid">
        {rows.map((row) => (
          <div key={row.label} className="info-row">
            <span className="info-label">{row.label}</span>
            <span className="info-value">{row.value}</span>
          </div>
        ))}
      </div>
    </ModalShell>
  );
}

function HelpModal({ onClose }: { onClose: () => void }) {
  const shortcuts: { key: string; action: string }[] = [
    { key: "Enter / Shift+Enter", action: "Send / newline" },
    { key: "Esc", action: "Abort the running reply or cancel a dialog" },
    { key: "Ctrl/Cmd+K", action: "Focus the composer" },
    { key: "Ctrl+Alt+N / Cmd+Alt+N", action: "New session (when focus is in a Pi view)" },
    { key: "↑ / ↓", action: "Browse previously sent messages" },
    { key: "Tab / Enter", action: "Accept slash or @ path completion" },
  ];
  return (
    <ModalShell title="Pi Nook help" onClose={onClose}>
      <div className="help-body">
        <div className="modal-hint">Keyboard shortcuts</div>
        <div className="help-list">
          {shortcuts.map((item) => (
            <div key={item.key} className="help-row">
              <span className="help-key">{item.key}</span>
              <span className="help-desc">{item.action}</span>
            </div>
          ))}
        </div>
        <div className="modal-hint">Slash commands</div>
        <div className="help-list">
          {BUILTIN_COMMANDS.map((command) => (
            <div key={command.name} className="help-row">
              <span className="help-key">
                /{command.name}
                {command.argumentHint ? <span className="help-args"> {command.argumentHint}</span> : null}
              </span>
              <span className="help-desc">{command.description}</span>
            </div>
          ))}
        </div>
      </div>
    </ModalShell>
  );
}

const MCP_EXPOSURE_OPTIONS: { value: McpExposure; description: string }[] = [
  { value: "codemode", description: "Callable from codemode scripts only (default)" },
  { value: "deferred", description: "Not declared; loaded on demand by tool_search" },
  { value: "direct", description: "Declared to the model immediately" },
  { value: "hidden", description: "Unreachable by the model" },
];

function mcpStateRank(state: string): number {
  switch (state) {
    case "needs-auth":
      return 0;
    case "failed":
      return 1;
    case "disconnected":
      return 2;
    case "connecting":
      return 3;
    case "connected":
      return 4;
    case "disabled":
      return 5;
    default:
      return 6;
  }
}

function mcpScopeLabel(server: McpServerInfo): string {
  if (server.override) return "global, project override";
  if (server.scope === "global") return "global";
  if (server.scope === "project") return "project";
  return server.scope || "config";
}

function McpModal({
  status,
  loading,
  onClose,
  onRefresh,
  onAction,
}: {
  status: McpStatus | undefined;
  loading: boolean;
  onClose: () => void;
  onRefresh: () => void;
  onAction: (message: ChatToHostMessage) => void;
}) {
  const [selectedName, setSelectedName] = React.useState<string | undefined>(undefined);
  const servers = status?.servers ?? [];
  const sorted = React.useMemo(
    () => [...servers].sort((a, b) => mcpStateRank(a.state) - mcpStateRank(b.state) || a.name.localeCompare(b.name)),
    [servers],
  );
  const selected = selectedName ? servers.find((server) => server.name === selectedName) : undefined;
  const isExtension = selected?.scope === "extension";
  const targetPath = selected ? selected.override ?? selected.source : "";
  const canProjectOverride =
    selected !== undefined && selected.scope === "global" && !selected.override && Boolean(status?.projectTrusted);

  const setEnabled = (enabled: boolean, inProject = false) => {
    if (!selected) return;
    onAction({ type: "mcpSetEnabled", server: selected.name, targetPath, enabled, inProject });
  };

  return (
    <ModalShell title="MCP servers" wide onClose={onClose}>
      <div className="settings-body mcp-body">
        {status?.error ? <div className="mcp-error">{status.error}</div> : null}
        {status?.note ? <div className="settings-hint">{status.note}</div> : null}
        {status?.errors && status.errors.length > 0 ? (
          <div className="mcp-error">
            {status.errors.map((error, index) => (
              <div key={index}>{error}</div>
            ))}
          </div>
        ) : null}

        {!selected ? (
          <>
            {loading ? <div className="settings-hint">Loading MCP servers…</div> : null}
            {servers.length === 0 && !loading && !status?.error ? (
              <div className="modal-hint">
                No MCP servers configured. Add them to ~/.pi/agent/mcp.json or .pi/mcp.json, then refresh.
              </div>
            ) : null}
            <div className="mcp-list">
              {sorted.map((server) => (
                <button key={server.name} className="mcp-server-row" onClick={() => setSelectedName(server.name)}>
                  <span className="mcp-server-main">
                    <span className="mcp-server-name">{server.name}</span>
                    <span className="mcp-server-summary">{server.transport}</span>
                  </span>
                  <span className="mcp-badges">
                    <span className={`mcp-badge mcp-state-${server.state}`}>{server.state}</span>
                    <span className="mcp-badge">{server.exposure}</span>
                    <span className="mcp-badge">{mcpScopeLabel(server)}</span>
                    <span className="mcp-tool-count">{server.tools.length} tools</span>
                  </span>
                </button>
              ))}
            </div>
          </>
        ) : (
          <>
            <div className="mcp-detail-header">
              <button className="button button-secondary" onClick={() => setSelectedName(undefined)}>
                ← Back
              </button>
              <span className="mcp-server-name">{selected.name}</span>
              <span className={`mcp-badge mcp-state-${selected.state}`}>{selected.state}</span>
              {loading ? <span className="settings-hint">Working…</span> : null}
            </div>

            <div className="mcp-meta">
              <div className="mcp-meta-row">
                <span className="mcp-meta-label">Transport</span>
                <span className="mcp-meta-value">{selected.transport}</span>
              </div>
              <div className="mcp-meta-row">
                <span className="mcp-meta-label">Source</span>
                <span className="mcp-meta-value">{mcpScopeLabel(selected)}</span>
              </div>
              <div className="mcp-meta-row">
                <span className="mcp-meta-label">Exposure</span>
                <span className="mcp-meta-value">{selected.exposure}</span>
              </div>
              {selected.authProvider ? (
                <div className="mcp-meta-row">
                  <span className="mcp-meta-label">Auth provider</span>
                  <span className="mcp-meta-value">{selected.authProvider}</span>
                </div>
              ) : null}
              {selected.override ? (
                <div className="mcp-meta-row">
                  <span className="mcp-meta-label">Project override</span>
                  <span className="mcp-meta-value">{selected.override}</span>
                </div>
              ) : null}
            </div>

            {selected.error ? <pre className="mcp-error">{selected.error}</pre> : null}

            {isExtension ? (
              <div className="settings-hint">
                This server is registered by an extension. Remove the extension or override it in mcp.json to change it.
              </div>
            ) : (
              <div className="settings-buttons">
                {!selected.enabled ? (
                  <>
                    <button className="button" onClick={() => setEnabled(true)}>
                      Enable
                    </button>
                    {canProjectOverride ? (
                      <button className="button button-secondary" onClick={() => setEnabled(true, true)}>
                        Enable in this project
                      </button>
                    ) : null}
                  </>
                ) : (
                  <>
                    {selected.state === "needs-auth" ? (
                      <button
                        className="button"
                        onClick={() => onAction({ type: "mcpAction", server: selected.name, action: "login" })}
                      >
                        Sign in
                      </button>
                    ) : null}
                    {["failed", "disconnected", "connected", "needs-auth"].includes(selected.state) ? (
                      <button
                        className="button button-secondary"
                        onClick={() => onAction({ type: "mcpAction", server: selected.name, action: "reconnect" })}
                      >
                        Reconnect
                      </button>
                    ) : null}
                    {selected.state === "connected" && selected.oauthLikely ? (
                      <button
                        className="button button-secondary"
                        onClick={() => onAction({ type: "mcpAction", server: selected.name, action: "logout" })}
                      >
                        Sign out
                      </button>
                    ) : null}
                    <button className="button button-secondary" onClick={() => setEnabled(false)}>
                      Disable
                    </button>
                    {canProjectOverride ? (
                      <button className="button button-secondary" onClick={() => setEnabled(false, true)}>
                        Disable in this project
                      </button>
                    ) : null}
                  </>
                )}
              </div>
            )}

            {!isExtension ? (
              <>
                <div className="settings-row">
                  <div className="settings-label-col">
                    <div className="settings-label">Exposure</div>
                    <div className="settings-desc">How this server's tools reach the model</div>
                  </div>
                  <select
                    className="modal-input settings-select"
                    value={selected.exposure}
                    onChange={(event) =>
                      onAction({
                        type: "mcpSetExposure",
                        server: selected.name,
                        targetPath,
                        exposure: event.target.value as McpExposure,
                      })
                    }
                  >
                    {MCP_EXPOSURE_OPTIONS.map((option) => (
                      <option key={option.value} value={option.value}>
                        {option.value}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="settings-hint">
                  {MCP_EXPOSURE_OPTIONS.find((option) => option.value === selected.exposure)?.description ?? ""}
                </div>
              </>
            ) : null}

            <div className="settings-section-title">Tools ({selected.tools.length})</div>
            {selected.tools.length === 0 ? (
              <div className="settings-hint">No tools reported for this server.</div>
            ) : (
              <div className="mcp-tool-list">
                {selected.tools.map((tool) => {
                  const override = selected.toolExposure?.[tool];
                  const differs = override && override !== selected.exposure;
                  return (
                    <div key={tool} className="mcp-tool-row">
                      <code>{tool}</code>
                      {differs ? <span className="mcp-tool-override">{override}</span> : null}
                    </div>
                  );
                })}
              </div>
            )}
            {selected.resources ? <div className="settings-hint">This server also offers MCP resources.</div> : null}
          </>
        )}

        <div className="settings-buttons mcp-footer">
          <button className="button button-secondary" onClick={() => post({ type: "openMcpFile", target: "user" } satisfies ChatToHostMessage)}>
            Open user mcp.json
          </button>
          <button className="button button-secondary" onClick={() => post({ type: "openMcpFile", target: "project" } satisfies ChatToHostMessage)}>
            Open project mcp.json
          </button>
          <button className="button button-secondary" onClick={onRefresh} disabled={loading}>
            Refresh
          </button>
        </div>
      </div>
      <div className="modal-actions dialog-actions">
        <button className="button" onClick={onClose}>
          Close
        </button>
      </div>
    </ModalShell>
  );
}

function SettingsModal({ state, onClose }: { state: SessionState | undefined; onClose: () => void }) {
  if (!state) {
    return (
      <ModalShell title="Pi settings" onClose={onClose}>
        <div className="modal-body">
          <div className="modal-hint">No active session.</div>
        </div>
      </ModalShell>
    );
  }
  const modelValue = state.model ? `${state.model.provider}/${state.model.id}` : "";
  const queueModes: QueueMode[] = ["one-at-a-time", "all"];
  return (
    <ModalShell title="Pi settings" onClose={onClose}>
      <div className="settings-body">
        <div className="settings-section-title">Session settings</div>
        <div className="settings-hint">
          Changes are sent to Pi and saved to the Pi agent settings file, so they also apply to new sessions.
        </div>

        <div className="settings-row">
          <div className="settings-label-col">
            <div className="settings-label">Model</div>
            <div className="settings-desc">Current model for this session</div>
          </div>
          <select
            className="modal-input settings-select"
            value={modelValue}
            onChange={(event) => {
              const value = event.target.value;
              const slash = value.indexOf("/");
              if (slash <= 0) return;
              post({ type: "setModel", provider: value.slice(0, slash), id: value.slice(slash + 1) } satisfies ChatToHostMessage);
            }}
          >
            {!state.model ? <option value="">(no model)</option> : null}
            {state.models.map((model) => {
              const value = `${model.provider}/${model.id}`;
              return (
                <option key={value} value={value}>
                  {model.name ?? model.id}
                </option>
              );
            })}
          </select>
        </div>

        <div className="settings-row">
          <div className="settings-label-col">
            <div className="settings-label">Thinking level</div>
            <div className="settings-desc">Reasoning effort for models that support it</div>
          </div>
          <select
            className="modal-input settings-select"
            value={state.thinkingLevel ?? ""}
            onChange={(event) => post({ type: "setThinkingLevel", level: event.target.value } satisfies ChatToHostMessage)}
          >
            {state.thinkingLevel ? null : <option value="">(default)</option>}
            {state.thinkingLevels.map((level) => (
              <option key={level} value={level}>
                {level}
              </option>
            ))}
          </select>
        </div>

        <label className="settings-row settings-check-row">
          <div className="settings-label-col">
            <div className="settings-label">Auto compaction</div>
            <div className="settings-desc">Automatically summarize older context when the context window is nearly full</div>
          </div>
          <input
            type="checkbox"
            className="settings-checkbox"
            checked={state.autoCompactionEnabled ?? true}
            onChange={(event) => post({ type: "setAutoCompaction", enabled: event.target.checked } satisfies ChatToHostMessage)}
          />
        </label>

        <label className="settings-row settings-check-row">
          <div className="settings-label-col">
            <div className="settings-label">Auto retry</div>
            <div className="settings-desc">Automatically retry transient provider errors (overloaded, rate limit, 5xx)</div>
          </div>
          <input
            type="checkbox"
            className="settings-checkbox"
            checked={state.autoRetryEnabled ?? true}
            onChange={(event) => post({ type: "setAutoRetry", enabled: event.target.checked } satisfies ChatToHostMessage)}
          />
        </label>

        <div className="settings-row">
          <div className="settings-label-col">
            <div className="settings-label">Steering mode</div>
            <div className="settings-desc">How queued steering messages are delivered while Pi is running</div>
          </div>
          <select
            className="modal-input settings-select"
            value={state.steeringMode ?? "one-at-a-time"}
            onChange={(event) => post({ type: "setSteeringMode", mode: event.target.value as QueueMode } satisfies ChatToHostMessage)}
          >
            {queueModes.map((mode) => (
              <option key={mode} value={mode}>
                {mode}
              </option>
            ))}
          </select>
        </div>

        <div className="settings-row">
          <div className="settings-label-col">
            <div className="settings-label">Follow-up mode</div>
            <div className="settings-desc">How queued follow-up messages are delivered after Pi finishes</div>
          </div>
          <select
            className="modal-input settings-select"
            value={state.followUpMode ?? "one-at-a-time"}
            onChange={(event) => post({ type: "setFollowUpMode", mode: event.target.value as QueueMode } satisfies ChatToHostMessage)}
          >
            {queueModes.map((mode) => (
              <option key={mode} value={mode}>
                {mode}
              </option>
            ))}
          </select>
        </div>

        <div className="settings-section-title">Pi settings files</div>
        <div className="settings-buttons">
          <button className="button button-secondary" onClick={() => post({ type: "openSettingsFile", target: "user" } satisfies ChatToHostMessage)}>
            Open Pi user settings
          </button>
          <button className="button button-secondary" onClick={() => post({ type: "openSettingsFile", target: "project" } satisfies ChatToHostMessage)}>
            Open project settings
          </button>
          <button className="button button-secondary" onClick={() => post({ type: "openSettingsFile", target: "vscode" } satisfies ChatToHostMessage)}>
            Open VS Code settings
          </button>
        </div>
        <div className="settings-hint">Editing these JSON files takes effect after /reload or restarting the session.</div>
      </div>
      <div className="modal-actions dialog-actions">
        <button className="button" onClick={onClose}>
          Close
        </button>
      </div>
    </ModalShell>
  );
}

/* --------------------------- extension UI dialog -------------------------- */

function ExtensionDialog({
  request,
  onRespond,
}: {
  request: UiDialogRequest;
  onRespond: (payload: { value?: string; confirmed?: boolean; cancelled?: boolean }) => void;
}) {
  const [value, setValue] = React.useState(request.kind === "editor" ? request.prefill ?? "" : "");

  if (request.kind === "select") {
    return (
      <ModalShell title={request.title} onClose={() => onRespond({ cancelled: true })}>
        <div className="dialog-options">
          {request.options.length === 0 ? <div className="modal-hint">No options</div> : null}
          {request.options.map((option, index) => (
            <button key={`${option}-${index}`} className="dialog-option" onClick={() => onRespond({ value: option })}>
              {option}
            </button>
          ))}
        </div>
        <div className="modal-actions dialog-actions">
          <button className="button button-secondary" onClick={() => onRespond({ cancelled: true })}>
            Cancel
          </button>
        </div>
      </ModalShell>
    );
  }

  if (request.kind === "confirm") {
    return (
      <ModalShell title={request.title} onClose={() => onRespond({ cancelled: true })}>
        {request.message ? <div className="dialog-message">{request.message}</div> : null}
        <div className="modal-actions dialog-actions">
          <button className="button button-secondary" onClick={() => onRespond({ confirmed: false })}>
            No
          </button>
          <button className="button" autoFocus onClick={() => onRespond({ confirmed: true })}>
            Yes
          </button>
        </div>
      </ModalShell>
    );
  }

  if (request.kind === "input") {
    return (
      <ModalShell title={request.title} onClose={() => onRespond({ cancelled: true })}>
        <div className="modal-body">
          <input
            className="modal-input"
            autoFocus
            value={value}
            placeholder={request.placeholder}
            onChange={(event) => setValue(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                onRespond({ value });
              }
            }}
          />
          <div className="modal-actions">
            <button className="button button-secondary" onClick={() => onRespond({ cancelled: true })}>
              Cancel
            </button>
            <button className="button" onClick={() => onRespond({ value })}>
              OK
            </button>
          </div>
        </div>
      </ModalShell>
    );
  }

  // editor (multi-line)
  return (
    <ModalShell title={request.title} onClose={() => onRespond({ cancelled: true })}>
      <div className="modal-body">
        <textarea
          className="modal-input dialog-textarea"
          autoFocus
          rows={12}
          value={value}
          onChange={(event) => setValue(event.target.value)}
          onKeyDown={(event) => {
            if ((event.ctrlKey || event.metaKey) && event.key === "Enter") {
              event.preventDefault();
              onRespond({ value });
            }
          }}
        />
        <div className="dialog-hint">Ctrl/Cmd+Enter to submit, Esc to cancel</div>
        <div className="modal-actions">
          <button className="button button-secondary" onClick={() => onRespond({ cancelled: true })}>
            Cancel
          </button>
          <button className="button" onClick={() => onRespond({ value })}>
            Submit
          </button>
        </div>
      </div>
    </ModalShell>
  );
}

/* -------------------------------- dropdown ------------------------------- */

interface DropdownOption {
  key: string;
  label: string;
  hint?: string;
  active?: boolean;
}

function Dropdown({
  buttonLabel,
  buttonTitle,
  options,
  onSelect,
  disabled,
}: {
  buttonLabel: React.ReactNode;
  buttonTitle?: string;
  options: DropdownOption[];
  onSelect: (key: string) => void;
  disabled?: boolean;
}) {
  const [open, setOpen] = React.useState(false);

  React.useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        setOpen(false);
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [open]);

  return (
    <div className="dropdown">
      <button
        type="button"
        className="dropdown-button"
        title={buttonTitle}
        disabled={disabled}
        onClick={() => setOpen((value) => !value)}
      >
        {buttonLabel}
        <span className={`dropdown-chevron ${open ? "dropdown-chevron-open" : ""}`}>
          <Icon path={ICONS.chevronUp} size={12} />
        </span>
      </button>
      {open ? (
        <>
          <div className="dropdown-backdrop" onClick={() => setOpen(false)} />
          <div className="dropdown-menu" role="listbox">
            {options.length === 0 ? (
              <div className="dropdown-empty">No options</div>
            ) : (
              options.map((option) => (
                <button
                  type="button"
                  key={option.key}
                  role="option"
                  aria-selected={Boolean(option.active)}
                  className={`dropdown-item ${option.active ? "dropdown-item-active" : ""}`}
                  onClick={() => {
                    setOpen(false);
                    onSelect(option.key);
                  }}
                >
                  <span className="dropdown-item-main">
                    <span className="dropdown-item-label">{option.label}</span>
                    {option.hint ? <span className="dropdown-item-hint">{option.hint}</span> : null}
                  </span>
                  {option.active ? <span className="dropdown-item-check">✓</span> : null}
                </button>
              ))
            )}
          </div>
        </>
      ) : null}
    </div>
  );
}

/* ---------------------------------- app ---------------------------------- */

export function App() {
  const [state, setState] = React.useState<SessionState | undefined>(undefined);
  const [input, setInput] = React.useState("");
  const [attachments, setAttachments] = React.useState<Attachment[]>([]);
  const [toast, setToast] = React.useState<ToastState | undefined>(undefined);
  const [mcpStatus, setMcpStatus] = React.useState<McpStatus | undefined>(undefined);
  const [mcpLoading, setMcpLoading] = React.useState(false);
  const [slashIndex, setSlashIndex] = React.useState(0);
  const [slashDismissed, setSlashDismissed] = React.useState(false);
  const [menuOpen, setMenuOpen] = React.useState(false);
  const [modal, setModal] = React.useState<ModalState>(undefined);
  const [caret, setCaret] = React.useState(0);
  const [completions, setCompletions] = React.useState<{ requestId: number; query: string; start: number; items: string[] } | undefined>(undefined);
  const [fileIndex, setFileIndex] = React.useState(0);
  const [fileDismissedAt, setFileDismissedAt] = React.useState<number | null>(null);
  const [fileCompletionNonce, setFileCompletionNonce] = React.useState(0);
  const [dragOver, setDragOver] = React.useState(false);
  const [inputHistory, setInputHistory] = React.useState<string[]>([]);
  const [historyPos, setHistoryPos] = React.useState<number | null>(null);
  const [dialogs, setDialogs] = React.useState<UiDialogRequest[]>([]);
  const activeDialog = dialogs[0];
  const [treeModal, setTreeModal] = React.useState<{ tree: SessionTreeRow[]; leafId?: string } | undefined>(undefined);
  const [visibleCount, setVisibleCount] = React.useState(60);

  const textareaRef = React.useRef<HTMLTextAreaElement | null>(null);
  const fileInputRef = React.useRef<HTMLInputElement | null>(null);
  const scrollRef = React.useRef<HTMLDivElement | null>(null);
  const stickRef = React.useRef(true);
  const toastTimer = React.useRef<number | undefined>(undefined);
  const requestSeq = React.useRef(0);
  const attachmentSeq = React.useRef(0);

  React.useEffect(() => {
    const onMessage = (event: MessageEvent<HostToChatMessage>) => {
      const message = event.data;
      if (!message || typeof message !== "object") return;
      switch (message.type) {
        case "state":
          setState(message.state);
          break;
        case "patch":
          setState((previous) => (previous ? applyStatePatch(previous, message.patch) : previous));
          break;
        case "toast":
          showToast(message.level, message.message);
          break;
        case "editorText":
          setInput((previous) => {
            const next = previous.trim().length > 0 ? `${previous}\n${message.text}` : message.text;
            window.requestAnimationFrame(() => {
              const element = textareaRef.current;
              if (element) {
                element.focus();
                const position = element.value.length;
                element.setSelectionRange(position, position);
                setCaret(position);
              }
            });
            return next;
          });
          break;
        case "forkOptions":
          setModal({ kind: "fork", messages: message.messages });
          break;
        case "fileCompletions":
          if (message.requestId === requestSeq.current) {
            setCompletions({ requestId: message.requestId, query: message.query, start: message.start, items: message.items });
          }
          break;
        case "dialog":
          setDialogs((previous) =>
            previous.some((dialog) => dialog.id === message.request.id) ? previous : [...previous, message.request],
          );
          break;
        case "dialogClose":
          setDialogs((previous) => previous.filter((dialog) => dialog.id !== message.id));
          break;
        case "sessionTree":
          setTreeModal({ tree: message.tree, leafId: message.leafId });
          break;
        case "mcpStatus":
          setMcpStatus(message.status);
          setMcpLoading(false);
          break;
        default:
          break;
      }
    };
    window.addEventListener("message", onMessage);
    post({ type: "ready" } satisfies ChatToHostMessage);
    return () => window.removeEventListener("message", onMessage);
  }, []);

  // Load sent user messages from the session for ↑/↓ history navigation.
  React.useEffect(() => {
    const texts = (state?.messages ?? [])
      .filter((message) => message.role === "user")
      .map(userMessageText)
      .filter((text) => text.length > 0);
    setInputHistory(texts);
    setHistoryPos(null);
  }, [state?.sessionKey, state?.sessionId]);

  // Ctrl/Cmd+K focuses the composer.
  React.useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && !event.shiftKey && !event.altKey && event.key.toLowerCase() === "k") {
        event.preventDefault();
        textareaRef.current?.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // Esc cancels the active extension dialog (capture so the composer does not abort a run).
  React.useEffect(() => {
    const dialog = activeDialog;
    if (!dialog) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      post({ type: "dialogResponse", id: dialog.id, cancelled: true } satisfies ChatToHostMessage);
      setDialogs((previous) => previous.filter((item) => item.id !== dialog.id));
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [activeDialog?.id]);

  const showToast = (level: ToastState["level"], message: string) => {
    const id = Date.now();
    setToast({ level, message, id });
    if (toastTimer.current) window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => {
      setToast((current) => (current && current.id === id ? undefined : current));
    }, /https?:\/\//i.test(message) ? 30000 : 4500);
  };

  const addImageFiles = (files: File[]) => {
    const imageFiles = files.filter(isImageFile);
    if (imageFiles.length === 0) {
      if (files.length > 0) showToast("warning", "Only image attachments are supported.");
      return;
    }
    if (imageFiles.length < files.length) {
      showToast("warning", "Only image files were attached; other files are not supported.");
    }

    let accepted = 0;
    for (const file of imageFiles) {
      if (attachments.length + accepted >= MAX_ATTACHMENTS) {
        showToast("warning", `You can attach at most ${MAX_ATTACHMENTS} images.`);
        break;
      }
      if (file.size > MAX_IMAGE_BYTES) {
        showToast("warning", `Image "${file.name}" is too large (max ${Math.round(MAX_IMAGE_BYTES / (1024 * 1024))} MB).`);
        continue;
      }
      accepted++;
      const id = `img-${++attachmentSeq.current}`;
      readImageFile(file, id)
        .then((attachment) => {
          setAttachments((previous) => (previous.length >= MAX_ATTACHMENTS ? previous : [...previous, attachment]));
        })
        .catch(() => showToast("error", `Failed to read image "${file.name}".`));
    }
  };

  // Auto-resize textarea.
  React.useEffect(() => {
    const element = textareaRef.current;
    if (!element) return;
    element.style.height = "auto";
    element.style.height = `${Math.min(element.scrollHeight, 260)}px`;
  }, [input]);

  // Keep pinned to bottom while streaming.
  const updatedAt = state?.updatedAt;
  React.useEffect(() => {
    const element = scrollRef.current;
    if (!element || !stickRef.current) return;
    element.scrollTop = element.scrollHeight;
  }, [updatedAt]);

  const status = state?.status ?? "starting";
  const isStreaming = status === "streaming";
  const isBroken = status === "error" || status === "exited";

  const authIssue = React.useMemo(() => {
    if (!state) return undefined;
    const lastError = [...state.messages].reverse().find((message) => message.role === "assistant" && message.stopReason === "error");
    const text = lastError?.errorMessage ?? (state.status === "error" ? state.error ?? "" : "");
    if (/auth|api[\s_-]?key|credential|unauthori[sz]ed|forbidden|401|403|login|oauth|bearer/i.test(text)) return text;
    if (state.status === "idle" && state.models.length === 0 && !state.model) return "No models are configured.";
    return undefined;
  }, [state]);

  const slashQuery = input.startsWith("/") && !/\s/.test(input) ? input.slice(1).toLowerCase() : null;

  const slashMatches = React.useMemo(() => {
    if (!state || slashQuery === null) return [];
    const all: UiCommand[] = [...BUILTIN_COMMANDS, ...state.commands.filter((c) => !BUILTIN_COMMANDS.some((b) => b.name === c.name))];
    return all
      .filter((command) => command.name.toLowerCase().includes(slashQuery) || (command.description ?? "").toLowerCase().includes(slashQuery))
      .slice(0, 12);
  }, [state, slashQuery]);

  React.useEffect(() => {
    setSlashIndex(0);
    setSlashDismissed(false);
  }, [slashQuery]);

  // `@path` file completion token at the caret: (start of '@', query, end of token).
  const fileToken = React.useMemo(() => {
    const before = input.slice(0, caret);
    const match = before.match(/(?:^|\s)@([^\s@]*)$/);
    if (!match) return null;
    const query = match[1];
    return { query, start: before.length - query.length - 1, end: caret };
  }, [input, caret]);

  React.useEffect(() => {
    setFileIndex(0);
    setFileDismissedAt(null);
  }, [fileToken?.start, fileToken?.query]);

  // Clear old results only when a different `@token` starts, so typing within
  // the same token keeps the previous menu visible until fresh results arrive.
  React.useEffect(() => {
    setCompletions(undefined);
  }, [fileToken?.start]);

  React.useEffect(() => {
    if (!fileToken || fileDismissedAt === fileToken.start) return;
    const query = fileToken.query;
    const start = fileToken.start;
    const timer = window.setTimeout(() => {
      const requestId = ++requestSeq.current;
      post({ type: "completeFiles", requestId, query, start } satisfies ChatToHostMessage);
    }, 60);
    return () => window.clearTimeout(timer);
  }, [fileToken?.query, fileToken?.start, fileDismissedAt, fileCompletionNonce]);

  const fileMenuItems =
    fileToken && fileDismissedAt !== fileToken.start && completions && completions.start === fileToken.start
      ? completions.items
      : [];

  const selectFile = (filePath: string) => {
    if (!fileToken) return;
    const isDir = filePath.endsWith("/");
    const insertion = "@" + filePath + (isDir ? "" : " ");
    const next = input.slice(0, fileToken.start) + insertion + input.slice(fileToken.end);
    const nextCaret = fileToken.start + insertion.length;
    setInput(next);
    setCompletions(undefined);
    if (isDir) {
      // Keep completing inside the directory (the query becomes e.g. "src/").
      setFileDismissedAt(null);
      setFileCompletionNonce((value) => value + 1);
    } else {
      setFileDismissedAt(fileToken.start);
    }
    window.requestAnimationFrame(() => {
      const element = textareaRef.current;
      if (element) {
        element.focus();
        element.setSelectionRange(nextCaret, nextCaret);
        setCaret(nextCaret);
      }
    });
  };

  const copyLastAssistant = () => {
    const last = [...(state?.messages ?? [])]
      .reverse()
      .find((message) => message.role === "assistant" && message.content.some((block) => block.type === "text" && block.text.trim().length > 0));
    const text = last
      ? last.content
          .filter((block) => block.type === "text")
          .map((block) => (block.type === "text" ? block.text : ""))
          .join("\n")
          .trim()
      : "";
    if (!text) {
      showToast("warning", "No assistant text to copy.");
      return;
    }
    if (!navigator.clipboard) {
      showToast("error", "Clipboard is not available.");
      return;
    }
    void navigator.clipboard
      .writeText(text)
      .then(() => showToast("info", "Copied the last assistant message."))
      .catch(() => showToast("error", "Failed to copy."));
  };

  const executeClientCommand = (rawName: string, args: string): boolean => {
    const lowerName = rawName.toLowerCase();
    const name = COMMAND_ALIASES[lowerName] ?? lowerName;
    switch (name) {
      case "new":
        post({ type: "newSession" } satisfies ChatToHostMessage);
        return true;
      case "model": {
        if (!args) {
          setModal({ kind: "model" });
          return true;
        }
        const models = state?.models ?? [];
        const target = models.find(
          (model) =>
            `${model.provider}/${model.id}` === args ||
            model.id === args ||
            (model.name ?? "").toLowerCase() === args.toLowerCase(),
        );
        if (!target) {
          showToast("error", `Unknown model: ${args}`);
          return true;
        }
        post({ type: "setModel", provider: target.provider, id: target.id } satisfies ChatToHostMessage);
        return true;
      }
      case "thinking": {
        if (!args) {
          setModal({ kind: "thinking" });
          return true;
        }
        const level = args.toLowerCase();
        if (!(state?.thinkingLevels ?? []).includes(level)) {
          showToast("error", `Unknown thinking level: ${args}`);
          return true;
        }
        post({ type: "setThinkingLevel", level } satisfies ChatToHostMessage);
        return true;
      }
      case "compact":
        post({ type: "compact", instructions: args || undefined } satisfies ChatToHostMessage);
        return true;
      case "name":
        if (args) post({ type: "rename", name: args } satisfies ChatToHostMessage);
        else setModal({ kind: "rename", initial: state?.sessionName ?? "" });
        return true;
      case "fork":
        post({ type: "requestForkOptions" } satisfies ChatToHostMessage);
        return true;
      case "clone":
        post({ type: "clone" } satisfies ChatToHostMessage);
        return true;
      case "export":
        post({ type: "exportHtml", path: args || undefined } satisfies ChatToHostMessage);
        return true;
      case "tree":
        post({ type: "requestTree" } satisfies ChatToHostMessage);
        return true;
      case "session":
        setModal({ kind: "sessionInfo" });
        return true;
      case "copy":
        copyLastAssistant();
        return true;
      case "login":
        post({ type: "login", provider: args || undefined } satisfies ChatToHostMessage);
        return true;
      case "logout":
        post({ type: "logout", provider: args || undefined } satisfies ChatToHostMessage);
        return true;
      case "trust":
        post({ type: "trustWorkspace" } satisfies ChatToHostMessage);
        return true;
      case "reload":
        post({ type: "reload" } satisfies ChatToHostMessage);
        showToast("info", "Reloading Pi…");
        return true;
      case "help":
      case "hotkeys":
        setModal({ kind: "help" });
        return true;
      case "settings":
        setModal({ kind: "settings" });
        return true;
      case "mcp": {
        const tokens = args.trim().split(/\s+/).filter(Boolean);
        const action = tokens[0];
        if (!action) {
          setMcpStatus(undefined);
          setMcpLoading(true);
          setModal({ kind: "mcp" });
          post({ type: "requestMcp" } satisfies ChatToHostMessage);
          return true;
        }
        if (action === "login" || action === "logout" || action === "reconnect") {
          if (tokens.length > 2) {
            showToast("warning", "Usage: /mcp [login|logout|reconnect] [server]");
            return true;
          }
          setMcpStatus(undefined);
          setMcpLoading(true);
          setModal({ kind: "mcp" });
          post({ type: "mcpAction", action, server: tokens[1] } satisfies ChatToHostMessage);
          return true;
        }
        showToast("warning", "Usage: /mcp [login|logout|reconnect] [server]");
        return true;
      }
      default:
        return false;
    }
  };

  const submit = () => {
    const text = input.trim();
    if (!text && attachments.length === 0) return;

    if (text.startsWith("/")) {
      const match = text.match(/^\/([^\s]+)(?:\s+([\s\S]*))?$/);
      if (match) {
        const rawName = match[1];
        const args = (match[2] ?? "").trim();
        const lowerName = rawName.toLowerCase();
        const clientName = COMMAND_ALIASES[lowerName] ?? lowerName;
        if (BUILTIN_COMMANDS.some((command) => command.name === clientName)) {
          if (executeClientCommand(rawName, args)) {
            setInput("");
            setHistoryPos(null);
            return;
          }
        }
        const piCommand = (state?.commands ?? []).some((command) => command.name === rawName);
        if (!piCommand && KNOWN_TUI_COMMANDS.includes(lowerName)) {
          showToast("warning", `/${rawName} is only available in the Pi terminal UI. Use Open in Terminal.`);
          return;
        }
      }
    }

    const outgoingText = text || "Please look at the attached image(s).";
    setInputHistory((previous) => (previous.length > 0 && previous[previous.length - 1] === outgoingText ? previous : [...previous, outgoingText]));
    setHistoryPos(null);
    post({
      type: "prompt",
      text: outgoingText,
      images: attachments.length > 0 ? attachments.map(({ data, mimeType }) => ({ data, mimeType })) : undefined,
    } satisfies ChatToHostMessage);
    setInput("");
    setAttachments([]);
    stickRef.current = true;
  };

  const selectCommand = (command: UiCommand) => {
    setInput(`/${command.name} `);
    setSlashDismissed(true);
    textareaRef.current?.focus();
  };

  const applyHistoryValue = (value: string) => {
    setInput(value);
    setCompletions(undefined);
    setFileDismissedAt(null);
    setSlashDismissed(false);
    window.requestAnimationFrame(() => {
      const element = textareaRef.current;
      if (element) {
        element.focus();
        const position = value.length;
        element.setSelectionRange(position, position);
        setCaret(position);
      }
    });
  };

  const onKeyDown = (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (activeDialog) return;
    if (fileMenuItems.length > 0 && fileToken) {
      if (event.key === "ArrowDown") {
        event.preventDefault();
        setFileIndex((index) => (index + 1) % fileMenuItems.length);
        return;
      }
      if (event.key === "ArrowUp") {
        event.preventDefault();
        setFileIndex((index) => (index - 1 + fileMenuItems.length) % fileMenuItems.length);
        return;
      }
      if (event.key === "Tab" || (event.key === "Enter" && !event.shiftKey)) {
        event.preventDefault();
        selectFile(fileMenuItems[Math.min(fileIndex, fileMenuItems.length - 1)]);
        return;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        setFileDismissedAt(fileToken.start);
        return;
      }
    }
    if (slashMatches.length > 0 && slashQuery !== null && !slashDismissed) {
      if (event.key === "ArrowDown") {
        event.preventDefault();
        setSlashIndex((index) => (index + 1) % slashMatches.length);
        return;
      }
      if (event.key === "ArrowUp") {
        event.preventDefault();
        setSlashIndex((index) => (index - 1 + slashMatches.length) % slashMatches.length);
        return;
      }
      if (event.key === "Tab" || (event.key === "Enter" && !event.shiftKey)) {
        event.preventDefault();
        selectCommand(slashMatches[Math.min(slashIndex, slashMatches.length - 1)]);
        return;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        setSlashDismissed(true);
        return;
      }
    }
    if (
      (event.key === "ArrowUp" || event.key === "ArrowDown") &&
      !event.shiftKey &&
      !event.altKey &&
      !event.ctrlKey &&
      !event.metaKey &&
      !event.nativeEvent.isComposing
    ) {
      const target = event.currentTarget;
      const start = target.selectionStart ?? 0;
      const end = target.selectionEnd ?? 0;
      const browsing = historyPos !== null;

      if (event.key === "ArrowUp") {
        const onFirstLine = !input.slice(0, start).includes("\n");
        if ((browsing || onFirstLine) && inputHistory.length > 0) {
          event.preventDefault();
          if (browsing && historyPos <= 0) return;
          const nextPos = browsing ? Math.max(0, historyPos - 1) : inputHistory.length - 1;
          setHistoryPos(nextPos);
          applyHistoryValue(inputHistory[nextPos] ?? "");
          return;
        }
      } else if (browsing) {
        event.preventDefault();
        if (historyPos < inputHistory.length - 1) {
          const nextPos = historyPos + 1;
          setHistoryPos(nextPos);
          applyHistoryValue(inputHistory[nextPos] ?? "");
        } else {
          setHistoryPos(null);
          applyHistoryValue("");
        }
        return;
      }
    }
    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      submit();
      return;
    }
    if (event.key === "Escape" && isStreaming) {
      event.preventDefault();
      post({ type: "abort" } satisfies ChatToHostMessage);
    }
  };

  const onPaste = (event: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const items = event.clipboardData?.items;
    if (!items) return;
    const imageFiles: File[] = [];
    for (const item of Array.from(items)) {
      if (item.kind === "file" && item.type.startsWith("image/")) {
        const file = item.getAsFile();
        if (file) imageFiles.push(file);
      }
    }
    if (imageFiles.length === 0) return;
    event.preventDefault();
    addImageFiles(imageFiles);
  };

  const messages = state?.messages ?? [];
  const toolCallIds = new Set<string>();
  for (const message of messages) {
    for (const block of message.content) {
      if (block.type === "toolCall" && block.id) toolCallIds.add(block.id);
    }
  }
  const visibleMessages = messages.filter((message) => {
    if (message.role === "system") return false;
    if (message.role === "toolResult" && message.toolCallId && (toolCallIds.has(message.toolCallId) || state?.tools[message.toolCallId])) {
      return false;
    }
    return true;
  });

  const queueCount = (state?.queue.steering.length ?? 0) + (state?.queue.followUp.length ?? 0);
  const hiddenMessageCount = Math.max(0, visibleMessages.length - visibleCount);
  const shownMessages = hiddenMessageCount > 0 ? visibleMessages.slice(hiddenMessageCount) : visibleMessages;

  return (
    <div className="app">
      <header className="header">
        <div className="header-title" title={state?.cwd ?? ""}>
          <span className={`status-dot status-dot-${status}`} />
          <span className="header-title-text">{state?.title ?? "Pi Nook"}</span>
        </div>
        <div className="header-controls">
          <button className="icon-button" title="New session" onClick={() => post({ type: "newSession" } satisfies ChatToHostMessage)}>
            <Icon path={ICONS.plus} />
          </button>
          <button className="icon-button" title="Open Pi in terminal" onClick={() => post({ type: "openInTerminal" } satisfies ChatToHostMessage)}>
            <Icon path={ICONS.terminal} />
          </button>
          <div className="menu-wrap">
            <button className="icon-button" title="More actions" onClick={() => setMenuOpen((open) => !open)}>
              <Icon path={ICONS.more} />
            </button>
            {menuOpen ? (
              <>
                <div className="menu-backdrop" onClick={() => setMenuOpen(false)} />
                <div className="menu" role="menu">
                  <button
                    className="menu-item"
                    disabled={isBroken}
                    onClick={() => {
                      setMenuOpen(false);
                      post({ type: "requestForkOptions" } satisfies ChatToHostMessage);
                    }}
                  >
                    Fork from message…
                  </button>
                  <button
                    className="menu-item"
                    disabled={isBroken}
                    onClick={() => {
                      setMenuOpen(false);
                      post({ type: "clone" } satisfies ChatToHostMessage);
                    }}
                  >
                    Clone session
                  </button>
                  <button
                    className="menu-item"
                    disabled={isBroken}
                    onClick={() => {
                      setMenuOpen(false);
                      setModal({ kind: "rename", initial: state?.sessionName ?? "" });
                    }}
                  >
                    Rename session…
                  </button>
                  <button
                    className="menu-item"
                    disabled={isBroken}
                    onClick={() => {
                      setMenuOpen(false);
                      post({ type: "compact" } satisfies ChatToHostMessage);
                    }}
                  >
                    Compact context
                  </button>
                  <button
                    className="menu-item"
                    disabled={isBroken}
                    onClick={() => {
                      setMenuOpen(false);
                      post({ type: "exportHtml" } satisfies ChatToHostMessage);
                    }}
                  >
                    Export HTML…
                  </button>
                  <button
                    className="menu-item"
                    disabled={isBroken}
                    onClick={() => {
                      setMenuOpen(false);
                      post({ type: "requestTree" } satisfies ChatToHostMessage);
                    }}
                  >
                    Session tree…
                  </button>
                  <div className="menu-separator" />
                  <button
                    className="menu-item"
                    onClick={() => {
                      setMenuOpen(false);
                      post({ type: "login", provider: state?.model?.provider } satisfies ChatToHostMessage);
                    }}
                  >
                    Login in terminal…
                  </button>
                  <button
                    className="menu-item"
                    onClick={() => {
                      setMenuOpen(false);
                      post({ type: "showLogs" } satisfies ChatToHostMessage);
                    }}
                  >
                    Show Logs
                  </button>
                </div>
              </>
            ) : null}
          </div>
        </div>
      </header>

      <div
        className="messages"
        ref={scrollRef}
        onScroll={(event) => {
          const element = event.currentTarget;
          stickRef.current = element.scrollHeight - element.scrollTop - element.clientHeight < 48;
        }}
      >
        {visibleMessages.length === 0 ? (
          <div className="empty-state">
            <div className="empty-title">Pi Nook</div>
            <div className="empty-subtitle">
              Ask Pi to inspect, edit, or run something in <code>{state?.cwd ?? "your workspace"}</code>.
            </div>
          </div>
        ) : (
          <>
            {hiddenMessageCount > 0 ? (
              <button className="load-earlier" onClick={() => setVisibleCount((count) => count + 60)}>
                Show earlier messages ({hiddenMessageCount} hidden)
              </button>
            ) : null}
            {shownMessages.map((message) => (
              <MessageItem key={message.key} message={message} tools={state?.tools ?? {}} />
            ))}
          </>
        )}
      </div>

      <div className="banners">
        {state?.compacting ? <div className="banner banner-info">Compacting conversation context…</div> : null}
        {state?.retry ? (
          <div className="banner banner-warning">
            Retrying ({state.retry.attempt}/{state.retry.maxAttempts})… {state.retry.errorMessage ?? ""}
          </div>
        ) : null}
        {isBroken ? (
          <div className="banner banner-error">
            <div className="banner-error-text">{state?.error ?? (status === "exited" ? "Pi process exited" : "Pi is not running")}</div>
            <div className="banner-actions">
              <button className="button" onClick={() => post({ type: "retry" } satisfies ChatToHostMessage)}>
                Retry
              </button>
              {authIssue ? (
                <button
                  className="button"
                  onClick={() => post({ type: "login", provider: state?.model?.provider } satisfies ChatToHostMessage)}
                >
                  Login
                </button>
              ) : null}
              <button className="button" onClick={() => post({ type: "installPi" } satisfies ChatToHostMessage)}>
                Install Pi
              </button>
              <button className="button button-secondary" onClick={() => post({ type: "openInTerminal" } satisfies ChatToHostMessage)}>
                Open Terminal
              </button>
              <button className="button button-secondary" onClick={() => post({ type: "showLogs" } satisfies ChatToHostMessage)}>
                Show Logs
              </button>
            </div>
          </div>
        ) : null}
        {state?.versionWarning ? (
          <div className="banner banner-warning">
            <div className="banner-error-text">{state.versionWarning}</div>
            <div className="banner-actions">
              <button className="button button-secondary" onClick={() => post({ type: "showLogs" } satisfies ChatToHostMessage)}>
                Show Logs
              </button>
            </div>
          </div>
        ) : null}
        {state?.trust?.required ? (
          <div className="banner banner-warning">
            <div className="banner-error-text">
              This workspace has project-local Pi configuration ({state.trust.resources.join(", ")}) that Pi is not loading
              because the folder is not trusted yet.
            </div>
            <div className="banner-actions">
              <button className="button" onClick={() => post({ type: "trustWorkspace" } satisfies ChatToHostMessage)}>
                Trust Workspace
              </button>
              <button className="button button-secondary" onClick={() => post({ type: "openInTerminal" } satisfies ChatToHostMessage)}>
                Open Terminal
              </button>
            </div>
          </div>
        ) : null}
        {authIssue && !isBroken ? (
          <div className="banner banner-warning">
            <div className="banner-error-text">
              Authentication may be required{state?.model?.provider ? ` for ${state.model.provider}` : ""}: {authIssue}
            </div>
            <div className="banner-actions">
              <button
                className="button"
                onClick={() => post({ type: "login", provider: state?.model?.provider } satisfies ChatToHostMessage)}
              >
                Login
              </button>
              <button className="button button-secondary" onClick={() => post({ type: "openInTerminal" } satisfies ChatToHostMessage)}>
                Open Terminal
              </button>
            </div>
          </div>
        ) : null}
        {queueCount > 0 && state ? (
          <div className="banner banner-queue">
            <div className="queue-items">
              {state.queue.steering.map((item, index) => (
                <div key={`s${index}`} className="queue-item">
                  <span className="queue-tag">steer</span> {item}
                </div>
              ))}
              {state.queue.followUp.map((item, index) => (
                <div key={`f${index}`} className="queue-item">
                  <span className="queue-tag">follow-up</span> {item}
                </div>
              ))}
            </div>
            <button className="button button-secondary" onClick={() => post({ type: "clearQueue" } satisfies ChatToHostMessage)}>
              Clear
            </button>
          </div>
        ) : null}
      </div>

      <div
        className={`composer-area ${dragOver ? "drag-over" : ""}`}
        onDragOver={(event) => {
          if (event.dataTransfer.types.includes("Files")) {
            event.preventDefault();
            setDragOver(true);
          }
        }}
        onDragLeave={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragOver(false);
        }}
        onDrop={(event) => {
          event.preventDefault();
          setDragOver(false);
          addImageFiles(Array.from(event.dataTransfer.files));
        }}
      >
        {dragOver ? <div className="drop-hint">Drop images to attach</div> : null}
        {(state?.widgets.aboveEditor ?? []).map((widget) => (
          <div key={widget.key} className="widget">
            {widget.lines.map((line, index) => (
              <div key={index}>{line}</div>
            ))}
          </div>
        ))}

        {fileMenuItems.length > 0 && fileToken ? (
          <div className="slash-menu file-menu">
            <div className="completion-header">
              Files matching <span className="completion-query">@{fileToken.query}</span>
            </div>
            {fileMenuItems.map((item, index) => (
              <button
                key={item}
                className={`slash-item ${index === fileIndex ? "slash-item-active" : ""}`}
                onMouseEnter={() => setFileIndex(index)}
                onClick={() => selectFile(item)}
              >
                <span className="slash-name">{item}</span>
              </button>
            ))}
          </div>
        ) : null}

        {slashMatches.length > 0 && slashQuery !== null && !slashDismissed ? (
          <div className="slash-menu">
            {slashMatches.map((command, index) => (
              <button
                key={command.name}
                className={`slash-item ${index === slashIndex ? "slash-item-active" : ""}`}
                onMouseEnter={() => setSlashIndex(index)}
                onClick={() => selectCommand(command)}
              >
                <span className="slash-name">/{command.name}</span>
                {command.argumentHint ? <span className="slash-args">{command.argumentHint}</span> : null}
                {command.description ? <span className="slash-desc">{command.description}</span> : null}
                {command.source ? (
                  <span className={`slash-source slash-source-${command.source}`}>{sourceLabel(command.source)}</span>
                ) : null}
              </button>
            ))}
          </div>
        ) : null}

        {attachments.length > 0 ? (
          <div className="attachments">
            {attachments.map((attachment) => (
              <div key={attachment.id} className="attachment" title={attachment.name}>
                <img src={`data:${attachment.mimeType};base64,${attachment.data}`} alt={attachment.name} />
                <button
                  className="attachment-remove"
                  title="Remove"
                  onClick={() => setAttachments((previous) => previous.filter((item) => item.id !== attachment.id))}
                >
                  <Icon path={ICONS.close} size={12} />
                </button>
              </div>
            ))}
          </div>
        ) : null}

        <input
          ref={fileInputRef}
          type="file"
          accept="image/*"
          multiple
          style={{ display: "none" }}
          onChange={(event) => {
            const files = Array.from(event.currentTarget.files ?? []);
            event.currentTarget.value = "";
            if (files.length > 0) addImageFiles(files);
          }}
        />

        <div className="composer">
          <button
            type="button"
            className="icon-button attach-button"
            title="Attach images"
            disabled={isBroken}
            onClick={() => fileInputRef.current?.click()}
          >
            <Icon path={ICONS.image} />
          </button>
          <textarea
            ref={textareaRef}
            className="composer-input"
            rows={1}
            placeholder={isBroken ? "Pi is not running" : isStreaming ? "Pi is running — type to queue a message…" : "Message Pi…  (/ for commands, @ for files)"}
            value={input}
            disabled={isBroken}
            onChange={(event) => {
              setInput(event.target.value);
              setCaret(event.target.selectionStart ?? event.target.value.length);
              setHistoryPos(null);
            }}
            onSelect={(event) => setCaret(event.currentTarget.selectionStart ?? 0)}
            onKeyUp={(event) => setCaret(event.currentTarget.selectionStart ?? 0)}
            onClick={(event) => setCaret(event.currentTarget.selectionStart ?? 0)}
            onKeyDown={onKeyDown}
            onPaste={onPaste}
          />
          {isStreaming ? (
            <button className="send-button send-button-stop" title="Stop (Esc)" onClick={() => post({ type: "abort" } satisfies ChatToHostMessage)}>
              <Icon path={ICONS.stop} />
            </button>
          ) : (
            <button className="send-button" title="Send (Enter)" disabled={isBroken || (!input.trim() && attachments.length === 0)} onClick={submit}>
              <Icon path={ICONS.send} />
            </button>
          )}
        </div>

        {(state?.widgets.belowEditor ?? []).map((widget) => (
          <div key={widget.key} className="widget">
            {widget.lines.map((line, index) => (
              <div key={index}>{line}</div>
            ))}
          </div>
        ))}

        {state && (state.models.length > 0 || state.thinkingLevels.length > 1 || Object.keys(state.statuses).length > 0) ? (
        <div className="composer-footer">
          <div className="composer-selectors">
            {state && state.models.length > 0 ? (
              <Dropdown
                buttonTitle={state.model ? `${state.model.provider}/${state.model.id}` : "Model"}
                disabled={isBroken}
                buttonLabel={
                  <span className="dropdown-label">{state.model ? state.model.name ?? state.model.id : "Select model"}</span>
                }
                options={state.models.map((model) => ({
                  key: `${model.provider}/${model.id}`,
                  label: model.name ?? model.id,
                  hint: `${model.provider}/${model.id}`,
                  active: state.model?.provider === model.provider && state.model?.id === model.id,
                }))}
                onSelect={(value) => {
                  const slash = value.indexOf("/");
                  if (slash <= 0) return;
                  post({
                    type: "setModel",
                    provider: value.slice(0, slash),
                    id: value.slice(slash + 1),
                  } satisfies ChatToHostMessage);
                }}
              />
            ) : null}
            {state && state.thinkingLevels.length > 1 ? (
              <Dropdown
                buttonTitle="Thinking level"
                disabled={isBroken}
                buttonLabel={<span className="dropdown-label">Thinking: {state.thinkingLevel ?? "—"}</span>}
                options={state.thinkingLevels.map((level) => ({
                  key: level,
                  label: level,
                  active: state.thinkingLevel === level,
                }))}
                onSelect={(level) => post({ type: "setThinkingLevel", level } satisfies ChatToHostMessage)}
              />
            ) : null}
          </div>
          <div className="composer-statuses">
            {state?.stats ? <StatsPill stats={state.stats} autoCompactionEnabled={state.autoCompactionEnabled} /> : null}
            {Object.entries(state?.statuses ?? {}).map(([key, text]) => (
              <span key={key} className="footer-status">
                {text}
              </span>
            ))}
          </div>
        </div>
        ) : null}
      </div>

      {toast ? <div className={`toast toast-${toast.level}`}>{toast.message}</div> : null}

      {modal?.kind === "fork" ? <ForkModal messages={modal.messages} onClose={() => setModal(undefined)} /> : null}
      {modal?.kind === "rename" ? <RenameModal initial={modal.initial} onClose={() => setModal(undefined)} /> : null}
      {modal?.kind === "model" ? (
        <ChoiceModal
          title="Select model"
          hint="Choose the model for this session"
          options={(state?.models ?? []).map((model) => ({
            key: `${model.provider}/${model.id}`,
            label: model.name ?? model.id,
            hint: `${model.provider}/${model.id}`,
            active: state?.model?.provider === model.provider && state?.model?.id === model.id,
          }))}
          onSelect={(value) => {
            const slash = value.indexOf("/");
            if (slash > 0) {
              post({ type: "setModel", provider: value.slice(0, slash), id: value.slice(slash + 1) } satisfies ChatToHostMessage);
            }
            setModal(undefined);
          }}
          onClose={() => setModal(undefined)}
        />
      ) : null}
      {modal?.kind === "thinking" ? (
        <ChoiceModal
          title="Select thinking level"
          hint="Choose the thinking level for this session"
          options={(state?.thinkingLevels ?? []).map((level) => ({
            key: level,
            label: level,
            active: state?.thinkingLevel === level,
          }))}
          onSelect={(level) => {
            post({ type: "setThinkingLevel", level } satisfies ChatToHostMessage);
            setModal(undefined);
          }}
          onClose={() => setModal(undefined)}
        />
      ) : null}
      {modal?.kind === "sessionInfo" ? <SessionInfoModal state={state} onClose={() => setModal(undefined)} /> : null}
      {modal?.kind === "settings" ? <SettingsModal state={state} onClose={() => setModal(undefined)} /> : null}
      {modal?.kind === "mcp" ? (
        <McpModal
          status={mcpStatus}
          loading={mcpLoading}
          onClose={() => setModal(undefined)}
          onRefresh={() => {
            setMcpLoading(true);
            post({ type: "requestMcp" } satisfies ChatToHostMessage);
          }}
          onAction={(message) => {
            setMcpLoading(true);
            post(message);
          }}
        />
      ) : null}
      {modal?.kind === "help" ? <HelpModal onClose={() => setModal(undefined)} /> : null}
      {treeModal ? <SessionTreeModal tree={treeModal.tree} leafId={treeModal.leafId} onClose={() => setTreeModal(undefined)} /> : null}
      {activeDialog ? (
        <ExtensionDialog
          key={activeDialog.id}
          request={activeDialog}
          onRespond={(payload) => {
            post({ type: "dialogResponse", id: activeDialog.id, ...payload } satisfies ChatToHostMessage);
            setDialogs((previous) => previous.filter((dialog) => dialog.id !== activeDialog.id));
          }}
        />
      ) : null}
    </div>
  );
}
