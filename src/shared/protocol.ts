/**
 * Shared message protocol between the extension host and the webviews,
 * plus the UI-facing session state model.
 *
 * These types are intentionally independent from Pi's raw RPC types
 * (see pi-types.ts): the host normalizes Pi records into Ui* values so
 * the webview never has to know about protocol quirks.
 */

export interface UiTextBlock {
  type: "text";
  text: string;
}

export interface UiThinkingBlock {
  type: "thinking";
  thinking: string;
}

export interface UiToolCallBlock {
  type: "toolCall";
  id: string;
  name: string;
  arguments: Record<string, unknown>;
}

export interface UiImageBlock {
  type: "image";
  data: string;
  mimeType: string;
}

export interface UiOtherBlock {
  type: "other";
  summary: string;
}

export type UiContentBlock =
  | UiTextBlock
  | UiThinkingBlock
  | UiToolCallBlock
  | UiImageBlock
  | UiOtherBlock;

export type UiRole =
  | "user"
  | "assistant"
  | "toolResult"
  | "system"
  | "bashExecution"
  | "custom"
  | "compactionSummary"
  | "branchSummary"
  | "unknown";

export interface UiUsage {
  input?: number;
  output?: number;
  cacheRead?: number;
  cacheWrite?: number;
  totalTokens?: number;
  cost?: number;
}

export interface UiMessage {
  key: string;
  role: UiRole;
  content: UiContentBlock[];
  timestamp?: number;
  streaming?: boolean;
  model?: string;
  provider?: string;
  stopReason?: string;
  errorMessage?: string;
  usage?: UiUsage;
  /** toolResult fields */
  toolCallId?: string;
  toolName?: string;
  isError?: boolean;
  /** bashExecution fields */
  command?: string;
  output?: string;
  exitCode?: number;
  /** summary fields (compactionSummary / branchSummary) */
  summary?: string;
  /** toolResult details (e.g. edit diff from Pi) */
  details?: unknown;
}

export interface UiToolExecution {
  toolCallId: string;
  toolName: string;
  args?: unknown;
  status: "running" | "done" | "error";
  partialText?: string;
  resultText?: string;
  isError?: boolean;
  durationMs?: number;
  /** edit tool details from Pi: display diff string, unified patch, first changed line */
  diff?: string;
  patch?: string;
  firstChangedLine?: number;
}

export interface UiQueue {
  steering: string[];
  followUp: string[];
}

export interface UiModel {
  provider: string;
  id: string;
  name?: string;
  reasoning?: boolean;
}

export interface UiCommand {
  name: string;
  description?: string;
  source?: string;
  argumentHint?: string;
}

export interface UiWidgets {
  aboveEditor: { key: string; lines: string[] }[];
  belowEditor: { key: string; lines: string[] }[];
}

export type SessionStatus =
  | "starting"
  | "idle"
  | "streaming"
  | "error"
  | "exited";

export interface UiRetry {
  attempt: number;
  maxAttempts: number;
  delayMs?: number;
  errorMessage?: string;
}

export interface UiStats {
  tokens: { input: number; output: number; cacheRead: number; cacheWrite: number; total: number };
  cost?: number;
  contextTokens?: number | null;
  contextWindow?: number;
  contextPercent?: number | null;
  /** Cache hit rate of the latest assistant response (0-100), like Pi's terminal footer `CH`. */
  cacheHitRate?: number;
}

/** Incremental changes to the conversation store (messages / tools). */
export type StoreChange =
  | { kind: "reset"; messages: UiMessage[]; tools: Record<string, UiToolExecution> }
  | { kind: "messageAdded"; message: UiMessage }
  | { kind: "messageUpdated"; key: string; message: UiMessage }
  | { kind: "toolUpdated"; tool: UiToolExecution };

/** Patch sent to the webview after the initial full state snapshot. */
export interface StatePatch {
  /** Changed meta fields; `null` clears an optional field. */
  meta?: Record<string, unknown>;
  changes?: StoreChange[];
}

export type SessionUpdate =
  | { kind: "state"; state: SessionState }
  | { kind: "patch"; patch: StatePatch };

export interface SessionTreeRow {
  id: string;
  parentId: string | null;
  depth: number;
  kind:
    | "user"
    | "assistant"
    | "tool"
    | "compaction"
    | "branchSummary"
    | "label"
    | "modelChange"
    | "thinkingChange"
    | "custom"
    | "system"
    | "other";
  text: string;
  label?: string;
  isLeaf?: boolean;
  onActiveBranch?: boolean;
}

export type QueueMode = "all" | "one-at-a-time";

export type McpExposure = "codemode" | "deferred" | "direct" | "hidden";

export interface McpServerInfo {
  name: string;
  scope: string;
  source: string;
  override?: string;
  enabled: boolean;
  exposure: McpExposure;
  transport: string;
  authProvider?: string;
  state: string;
  tools: string[];
  toolExposure?: Record<string, McpExposure>;
  resources?: boolean;
  error?: string;
  oauthLikely?: boolean;
}

export interface McpStatus {
  servers: McpServerInfo[];
  errors: string[];
  note?: string;
  projectTrusted?: boolean;
  error?: string;
}

export interface SessionState {
  sessionKey: string;
  title: string;
  cwd: string;
  status: SessionStatus;
  error?: string;
  piVersion?: string;
  model?: UiModel;
  thinkingLevel?: string;
  models: UiModel[];
  thinkingLevels: string[];
  commands: UiCommand[];
  messages: UiMessage[];
  tools: Record<string, UiToolExecution>;
  queue: UiQueue;
  retry?: UiRetry;
  compacting?: boolean;
  exitCode?: number | null;
  sessionId?: string;
  sessionFile?: string;
  sessionName?: string;
  widgets: UiWidgets;
  statuses: Record<string, string>;
  /** Mirrors Pi's get_state.autoCompactionEnabled (shown as "(auto)" in the footer). */
  autoCompactionEnabled?: boolean;
  autoRetryEnabled?: boolean;
  steeringMode?: QueueMode;
  followUpMode?: QueueMode;
  /** Project-local Pi resources that are not loaded because the folder is not trusted. */
  trust?: { required: boolean; resources: string[] };
  /** Warning when the installed Pi version differs from the protocol version this extension targets. */
  versionWarning?: string;
  /** Recent stderr lines from the Pi process (for diagnostics). */
  stderrTail?: string[];
  /** Token usage, cost and context window usage (from get_session_stats). */
  stats?: UiStats;
  updatedAt: number;
}

/* ----------------------------- Chat webview ----------------------------- */

export interface ForkMessageOption {
  entryId: string;
  text: string;
}

/** Dialog requested by a Pi extension (ctx.ui.select/confirm/input/editor). */
export type UiDialogRequest =
  | { id: string; kind: "select"; title: string; options: string[] }
  | { id: string; kind: "confirm"; title: string; message?: string }
  | { id: string; kind: "input"; title: string; placeholder?: string }
  | { id: string; kind: "editor"; title: string; prefill?: string };

export type HostToChatMessage =
  | { type: "state"; state: SessionState }
  | { type: "patch"; patch: StatePatch }
  | { type: "toast"; level: "info" | "warning" | "error"; message: string }
  | { type: "editorText"; text: string }
  | { type: "forkOptions"; messages: ForkMessageOption[] }
  | { type: "fileCompletions"; requestId: number; query: string; start: number; items: string[] }
  | { type: "dialog"; request: UiDialogRequest }
  | { type: "dialogClose"; id: string }
  | { type: "sessionTree"; tree: SessionTreeRow[]; leafId?: string }
  | { type: "mcpStatus"; status: McpStatus };

export type ChatToHostMessage =
  | { type: "ready" }
  | { type: "prompt"; text: string; images?: { data: string; mimeType: string }[] }
  | { type: "abort" }
  | { type: "clearQueue" }
  | { type: "newSession" }
  | { type: "compact"; instructions?: string }
  | { type: "setModel"; provider: string; id: string }
  | { type: "setThinkingLevel"; level: string }
  | { type: "requestForkOptions" }
  | { type: "fork"; entryId: string }
  | { type: "clone" }
  | { type: "rename"; name: string }
  | { type: "exportHtml"; path?: string }
  | { type: "requestTree" }
  | { type: "trustWorkspace" }
  | { type: "openDiff"; toolCallId: string }
  | { type: "login"; provider?: string }
  | { type: "logout"; provider?: string }
  | { type: "reload" }
  | { type: "setAutoCompaction"; enabled: boolean }
  | { type: "setAutoRetry"; enabled: boolean }
  | { type: "setSteeringMode"; mode: QueueMode }
  | { type: "setFollowUpMode"; mode: QueueMode }
  | { type: "openSettingsFile"; target: "user" | "project" | "vscode" }
  | { type: "requestMcp" }
  | { type: "mcpAction"; server?: string; action: "login" | "logout" | "reconnect" }
  | {
      type: "mcpSetEnabled";
      server: string;
      targetPath: string;
      enabled: boolean;
      inProject?: boolean;
    }
  | { type: "mcpSetExposure"; server: string; targetPath: string; exposure: McpExposure }
  | { type: "openMcpFile"; target: "user" | "project" }
  | { type: "showLogs" }
  | { type: "dialogResponse"; id: string; value?: string; confirmed?: boolean; cancelled?: boolean }
  | { type: "completeFiles"; requestId: number; query: string; start: number }
  | { type: "openInTerminal" }
  | { type: "installPi" }
  | { type: "openLink"; url: string }
  | { type: "retry" };

/* --------------------------- Sessions webview --------------------------- */

export interface SessionSummary {
  key: string;
  title: string;
  cwd: string;
  status: SessionStatus;
  messageCount: number;
  updatedAt: number;
  sessionFile?: string;
}

/** A session persisted on disk (read from the Pi session directory). */
export interface HistorySession {
  path: string;
  id?: string;
  title: string;
  name?: string;
  cwd: string;
  createdAt?: string;
  updatedAt: number;
  messageCount: number;
  active?: boolean;
}

export interface PiLaunchInfo {
  found: boolean;
  version?: string;
  command?: string;
  error?: string;
}

export type HistoryScope = "workspace" | "all";

export type HostToSessionsMessage =
  | { type: "sessions"; sessions: SessionSummary[]; pi: PiLaunchInfo; workspaceName?: string }
  | { type: "history"; sessions: HistorySession[]; scope: HistoryScope }
  | { type: "toast"; level: "info" | "warning" | "error"; message: string };

export type SessionsToHostMessage =
  | { type: "ready" }
  | { type: "openSession"; key: string }
  | { type: "newSession" }
  | { type: "closeSession"; key: string }
  | { type: "resumeSession"; path: string }
  | { type: "deleteSession"; path: string }
  | { type: "refreshHistory"; scope: HistoryScope }
  | { type: "openInTerminal" }
  | { type: "installPi" }
  | { type: "refresh" };
