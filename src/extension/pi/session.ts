import { spawn } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { ConversationStore } from "../store/conversationStore";
import type { Logger } from "../logger";
import type { UiHost } from "../ui/uiHost";
import type {
  QueueMode,
  SessionState,
  SessionStatus,
  SessionSummary,
  SessionTreeRow,
  SessionUpdate,
  StoreChange,
  UiCommand,
  UiModel,
  UiRetry,
  UiStats,
  UiWidgets,
} from "../../shared/protocol";
import { computeStatePatch, isEmptyPatch } from "../../shared/patch";
import type { ExtensionUiRequest, ExtensionUiResponse, PiEvent } from "../../shared/pi-types";
import { PiRpcClient, RpcError, type RpcLaunch } from "./rpcClient";
import { getProjectTrustInfo, isProjectTrusted, saveProjectTrustDecision, type TrustInfo } from "./projectTrust";
import { resolveAgentDir } from "./sessionStore";
import { flattenSessionTree } from "./sessionTree";

export interface SessionOptions {
  key: string;
  cwd: string;
  args: string[];
  env: () => NodeJS.ProcessEnv;
  resolveLaunch: () => Promise<RpcLaunch>;
  ui: UiHost;
  streamingBehavior: () => "steer" | "followUp";
  logger: Logger;
}

const DEFAULT_TITLE = "New session";
const LEVELS_DEFAULT = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];
/** Protocol version this extension was built and tested against. */
const TARGET_PI_VERSION = "1.10.0";
const TARGET_PI_VERSION_PARTS = [1, 10, 0] as const;

function versionWarningFor(version: string | undefined): string | undefined {
  if (!version) return undefined;
  const match = version.match(/^(\d+)\.(\d+)\.(\d+)/);
  if (!match) return undefined;
  const parts = [Number(match[1]), Number(match[2]), Number(match[3])] as const;
  const [major, minor, patch] = parts;
  const [targetMajor, targetMinor, targetPatch] = TARGET_PI_VERSION_PARTS;
  if (major === targetMajor && (minor < targetMinor || (minor === targetMinor && patch < targetPatch))) {
    return `Pi ${version} is older than the version this extension targets (${TARGET_PI_VERSION}). Some features may not work; consider running \`pi update\`.`;
  }
  if (major !== targetMajor) {
    return `Pi ${version} differs from the version this extension was built against (${TARGET_PI_VERSION}). Some RPC features may not work as expected.`;
  }
  return undefined;
}

function mapStats(data: any): UiStats | undefined {
  if (!data || typeof data !== "object") return undefined;
  const tokens = data.tokens && typeof data.tokens === "object" ? data.tokens : {};
  const context = data.contextUsage && typeof data.contextUsage === "object" ? data.contextUsage : undefined;
  return {
    tokens: {
      input: Number(tokens.input ?? 0),
      output: Number(tokens.output ?? 0),
      cacheRead: Number(tokens.cacheRead ?? 0),
      cacheWrite: Number(tokens.cacheWrite ?? 0),
      total: Number(tokens.total ?? 0),
    },
    cost: typeof data.cost === "number" ? data.cost : undefined,
    contextTokens: context ? (typeof context.tokens === "number" ? context.tokens : null) : undefined,
    contextWindow: context && typeof context.contextWindow === "number" ? context.contextWindow : undefined,
    contextPercent: context ? (typeof context.percent === "number" ? context.percent : null) : undefined,
  };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function messageText(message: any): string {
  const content = message?.content;
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .filter((block: any) => block && block.type === "text")
      .map((block: any) => String(block.text ?? ""))
      .join(" ");
  }
  return "";
}

function deriveTitle(text: string): string {
  const firstLine = text.trim().split(/\r?\n/)[0]?.trim() ?? "";
  if (!firstLine) return DEFAULT_TITLE;
  return firstLine.length > 60 ? firstLine.slice(0, 60) + "…" : firstLine;
}

export class Session {
  readonly key: string;
  readonly cwd: string;

  private readonly store = new ConversationStore();
  private readonly args: string[];
  private readonly env: () => NodeJS.ProcessEnv;
  private readonly resolveLaunch: () => Promise<RpcLaunch>;
  private readonly ui: UiHost;
  private readonly streamingBehavior: () => "steer" | "followUp";
  private readonly logger: Logger;

  private client: PiRpcClient | undefined;
  private generation = 0;
  private disposed = false;

  private status: SessionStatus = "starting";
  private error: string | undefined;
  private exitCode: number | null | undefined;
  private piVersion: string | undefined;
  private model: UiModel | undefined;
  private thinkingLevel: string | undefined;
  private models: UiModel[] = [];
  private thinkingLevels: string[] = LEVELS_DEFAULT;
  private commands: UiCommand[] = [];
  private retry: UiRetry | undefined;
  private compacting = false;
  private sessionId: string | undefined;
  private sessionFile: string | undefined;
  private sessionName: string | undefined;
  private title = DEFAULT_TITLE;
  private titleLocked = false;
  private statuses = new Map<string, string>();
  private widgets: UiWidgets = { aboveEditor: [], belowEditor: [] };
  private updatedAt = Date.now();
  private trust: TrustInfo | undefined;
  private versionWarning: string | undefined;
  private stderrTail: string[] = [];
  private stats: UiStats | undefined;
  private autoCompactionEnabled: boolean | undefined;
  private autoRetryEnabled: boolean | undefined;
  private launch: RpcLaunch | undefined;
  private restartResumeFile: string | undefined;
  private steeringMode: QueueMode | undefined;
  private followUpMode: QueueMode | undefined;
  private statsInFlight = false;
  private pendingChanges: StoreChange[] = [];
  private lastEmittedState: SessionState | undefined;
  private readonly fileSnapshots = new Map<string, Promise<string | undefined>>();

  private readonly listeners = new Set<(update: SessionUpdate) => void>();
  private readonly editorTextListeners = new Set<(text: string) => void>();
  private flushTimer: NodeJS.Timeout | undefined;

  constructor(options: SessionOptions) {
    this.key = options.key;
    this.cwd = options.cwd;
    this.args = options.args;
    this.env = options.env;
    this.resolveLaunch = options.resolveLaunch;
    this.ui = options.ui;
    this.streamingBehavior = options.streamingBehavior;
    this.logger = options.logger;
  }

  /* ------------------------------ lifecycle ------------------------------ */

  async start(): Promise<void> {
    const generation = ++this.generation;
    this.status = "starting";
    this.error = undefined;
    this.exitCode = undefined;
    this.emitNow();

    let client: PiRpcClient | undefined;
    try {
      const launch = await this.resolveLaunch();
      if (generation !== this.generation || this.disposed) return;
      this.launch = launch;
      this.piVersion = launch.version;
      this.versionWarning = versionWarningFor(launch.version);
      this.stderrTail = [];

      client = new PiRpcClient();
      this.client = client;
      this.wireClient(client, generation);

      await client.start(launch, ["--mode", "rpc", ...this.buildStartArgs()], this.cwd, this.env());
      if (generation !== this.generation || this.disposed) {
        await client.stop();
        return;
      }

      this.logger.info(`Session ${this.key} started: ${launch.command} ${launch.args.join(" ")} (cwd: ${this.cwd}, pid: ${client.pid ?? "?"})`);
      await this.refreshFromPi(generation);
      if (generation !== this.generation || this.disposed) return;
      this.status = "idle";
      this.emitNow();
    } catch (error) {
      if (generation !== this.generation || this.disposed) return;
      this.status = "error";
      this.error = errorMessage(error);
      this.logger.error(`Session ${this.key} failed to start`, error);
      this.emitNow();
    }
  }

  async restart(): Promise<void> {
    const previous = this.client;
    const previousSessionFile = this.sessionFile;
    this.restartResumeFile = previousSessionFile && fs.existsSync(previousSessionFile) ? previousSessionFile : undefined;
    this.client = undefined;
    this.generation++;
    if (previous) {
      await previous.stop();
    }
    this.store.reset();
    this.partialReset();
    try {
      await this.start();
    } finally {
      this.restartResumeFile = undefined;
    }
  }

  private buildStartArgs(): string[] {
    if (!this.restartResumeFile) return [...this.args];
    return [...withoutSessionSelectionFlags(this.args), "--session", this.restartResumeFile];
  }

  private partialReset(): void {
    this.retry = undefined;
    this.compacting = false;
    this.sessionId = undefined;
    this.sessionFile = undefined;
    this.sessionName = undefined;
    this.title = DEFAULT_TITLE;
    this.titleLocked = false;
    this.statuses.clear();
    this.widgets = { aboveEditor: [], belowEditor: [] };
    this.model = undefined;
    this.thinkingLevel = undefined;
    this.exitCode = undefined;
    this.trust = undefined;
    this.versionWarning = undefined;
    this.stderrTail = [];
    this.stats = undefined;
    this.autoCompactionEnabled = undefined;
    this.autoRetryEnabled = undefined;
    this.steeringMode = undefined;
    this.followUpMode = undefined;
    this.statsInFlight = false;
    this.pendingChanges = [];
    this.lastEmittedState = undefined;
    this.fileSnapshots.clear();
  }

  async dispose(): Promise<void> {
    if (this.disposed) return;
    this.disposed = true;
    this.generation++;
    if (this.flushTimer) {
      clearTimeout(this.flushTimer);
      this.flushTimer = undefined;
    }
    const client = this.client;
    this.client = undefined;
    this.listeners.clear();
    this.editorTextListeners.clear();
    this.fileSnapshots.clear();
    if (client) await client.stop();
  }

  private wireClient(client: PiRpcClient, generation: number): void {
    client.onEvent((event) => {
      if (generation !== this.generation) return;
      this.handleEvent(event);
    });
    client.onStderr((chunk) => {
      if (generation !== this.generation) return;
      for (const line of chunk.split(/\r?\n/)) {
        if (line.trim().length > 0) {
          this.logger.info(`[pi ${this.key}] ${line}`);
          this.stderrTail.push(line);
          if (this.stderrTail.length > 30) this.stderrTail.splice(0, this.stderrTail.length - 30);
        }
      }
    });
    client.onExit((code, signal) => {
      if (generation !== this.generation || this.disposed) return;
      this.status = "exited";
      this.exitCode = code;
      const tail = this.stderrTail.slice(-6).join("\n").trim();
      this.error = `Pi process exited (code ${code ?? "null"}${signal ? `, signal ${signal}` : ""})${tail ? `\n${tail}` : ""}`;
      this.logger.info(`Session ${this.key} exited (code ${code}, signal ${signal})`);
      this.emitNow();
    });
    client.onExtensionUi((request) => {
      if (generation !== this.generation) return;
      void this.handleExtensionUi(client, request);
    });
  }

  private async refreshFromPi(generation: number): Promise<void> {
    const client = this.client;
    if (!client) return;

    const state = await client.request<any>({ type: "get_state" });
    if (generation !== this.generation) return;
    this.applyState(state);
    if (typeof this.autoRetryEnabled !== "boolean") {
      this.autoRetryEnabled = this.readAutoRetryEnabled();
    }
    this.updateTrust();

    const [messages, models, commands, levels, stats] = await Promise.allSettled([
      client.request<any>({ type: "get_messages" }),
      client.request<any>({ type: "get_available_models" }),
      client.request<any>({ type: "get_commands" }),
      client.request<any>({ type: "get_available_thinking_levels" }),
      client.request<any>({ type: "get_session_stats" }, 15_000),
    ]);
    if (generation !== this.generation) return;

    if (messages.status === "fulfilled") {
      this.store.loadMessages(Array.isArray(messages.value?.messages) ? messages.value.messages : []);
      this.updateDerivedTitle();
      this.pendingChanges.push(this.store.snapshotReset());
    }
    if (stats.status === "fulfilled") {
      const mapped = mapStats(stats.value);
      if (mapped) {
        mapped.cacheHitRate = this.computeLatestCacheHitRate();
        this.stats = mapped;
      }
    }
    if (models.status === "fulfilled") {
      this.models = this.mapModels(models.value?.models);
    }
    if (commands.status === "fulfilled") {
      const list = Array.isArray(commands.value?.commands) ? commands.value.commands : [];
      this.commands = list.map((command: any) => ({
        name: String(command.name ?? ""),
        description: typeof command.description === "string" ? command.description : undefined,
        source: typeof command.source === "string" ? command.source : undefined,
        argumentHint: typeof command.argumentHint === "string" ? command.argumentHint : undefined,
      })).filter((command: UiCommand) => command.name.length > 0);
    }
    if (levels.status === "fulfilled" && Array.isArray(levels.value?.levels)) {
      this.thinkingLevels = levels.value.levels.map((level: unknown) => String(level));
    }
  }

  private mapModels(raw: unknown): UiModel[] {
    if (!Array.isArray(raw)) return [];
    return raw
      .filter((model: any) => model && typeof model.id === "string" && typeof model.provider === "string")
      .map((model: any) => ({
        provider: model.provider as string,
        id: model.id as string,
        name: typeof model.name === "string" ? model.name : undefined,
        reasoning: Boolean(model.reasoning),
      }));
  }

  private applyState(state: any): void {
    if (!state || typeof state !== "object") return;
    if (state.model && typeof state.model === "object") {
      this.model = {
        provider: String(state.model.provider ?? ""),
        id: String(state.model.id ?? ""),
        name: typeof state.model.name === "string" ? state.model.name : undefined,
        reasoning: Boolean(state.model.reasoning),
      };
    } else {
      this.model = undefined;
    }
    if (typeof state.thinkingLevel === "string") this.thinkingLevel = state.thinkingLevel;
    if (typeof state.autoCompactionEnabled === "boolean") this.autoCompactionEnabled = state.autoCompactionEnabled;
    if (typeof state.autoRetryEnabled === "boolean") this.autoRetryEnabled = state.autoRetryEnabled;
    if (state.steeringMode === "all" || state.steeringMode === "one-at-a-time") this.steeringMode = state.steeringMode;
    if (state.followUpMode === "all" || state.followUpMode === "one-at-a-time") this.followUpMode = state.followUpMode;
    if (typeof state.sessionId === "string") this.sessionId = state.sessionId;
    if (typeof state.sessionFile === "string") this.sessionFile = state.sessionFile;
    if (typeof state.sessionName === "string" && state.sessionName.length > 0) {
      this.sessionName = state.sessionName;
      this.title = state.sessionName;
      this.titleLocked = true;
    }
  }

  /* ------------------------------- events -------------------------------- */

  private handleEvent(event: PiEvent): void {
    let immediate = false;
    let statusChanged = false;

    switch (event.type) {
      case "agent_start": {
        this.status = "streaming";
        statusChanged = true;
        immediate = true;
        break;
      }
      case "agent_end": {
        break;
      }
      case "agent_settled": {
        this.status = this.status === "exited" ? "exited" : "idle";
        this.retry = undefined;
        this.compacting = false;
        this.pendingChanges.push(...this.store.clearStreamingFlags());
        statusChanged = true;
        immediate = true;
        void this.refreshStats();
        break;
      }
      case "compaction_start": {
        this.compacting = true;
        immediate = true;
        break;
      }
      case "compaction_end": {
        this.compacting = false;
        immediate = true;
        void this.refreshStats();
        break;
      }
      case "auto_retry_start": {
        this.retry = {
          attempt: Number(event.attempt ?? 0),
          maxAttempts: Number(event.maxAttempts ?? 0),
          delayMs: typeof event.delayMs === "number" ? event.delayMs : undefined,
          errorMessage: typeof event.errorMessage === "string" ? event.errorMessage : undefined,
        };
        immediate = true;
        break;
      }
      case "auto_retry_end": {
        this.retry = undefined;
        immediate = true;
        break;
      }
      case "session_info_changed": {
        if (typeof event.name === "string" && event.name.length > 0) {
          this.sessionName = event.name;
          this.title = event.name;
          this.titleLocked = true;
        }
        immediate = true;
        break;
      }
      case "thinking_level_changed": {
        if (typeof event.level === "string") this.thinkingLevel = event.level;
        immediate = true;
        break;
      }
      case "extension_error": {
        const message = `Extension error (${String(event.extensionPath ?? "unknown")} / ${String(event.event ?? "?")}): ${String(event.error ?? "")}`;
        this.logger.error(message);
        this.ui.notify("warning", message);
        break;
      }
      case "message_start": {
        const raw = event.message;
        if (raw && raw.role === "user" && !this.titleLocked && this.title === DEFAULT_TITLE) {
          const text = messageText(raw);
          if (text.trim().length > 0) this.title = deriveTitle(text);
        }
        break;
      }
      case "message_end": {
        immediate = true;
        void this.refreshStats();
        break;
      }
      case "tool_execution_start": {
        this.captureFileSnapshot(String(event.toolCallId ?? ""), String(event.toolName ?? ""), event.args);
        break;
      }
      case "tool_execution_end": {
        immediate = true;
        break;
      }
      default:
        break;
    }

    const changes = this.store.applyEvent(event);
    if (changes.length > 0) this.pendingChanges.push(...changes);
    if (changes.length > 0 || statusChanged) {
      this.scheduleEmit(immediate);
    } else if (immediate) {
      this.scheduleEmit(true);
    }
  }

  /** Cache hit rate of the latest assistant response, matching Pi's terminal footer `CH`. */
  private computeLatestCacheHitRate(): number | undefined {
    for (let index = this.store.messages.length - 1; index >= 0; index--) {
      const message = this.store.messages[index];
      if (message.role !== "assistant" || !message.usage) continue;
      const promptTokens = (message.usage.input ?? 0) + (message.usage.cacheRead ?? 0) + (message.usage.cacheWrite ?? 0);
      if (promptTokens > 0) return ((message.usage.cacheRead ?? 0) / promptTokens) * 100;
    }
    return undefined;
  }

  /** Refresh token/cost/context usage from Pi (debounced by in-flight flag). */
  private async refreshStats(): Promise<void> {
    const client = this.client;
    if (!client || !client.isRunning || this.statsInFlight) return;
    this.statsInFlight = true;
    try {
      const data = await client.request<any>({ type: "get_session_stats" }, 15_000);
      const next = mapStats(data);
      if (next) {
        next.cacheHitRate = this.computeLatestCacheHitRate();
        this.stats = next;
        this.scheduleEmit();
      }
    } catch {
      // stats are best-effort
    } finally {
      this.statsInFlight = false;
    }
  }

  /* --------------------------- extension UI ------------------------------ */

  private async handleExtensionUi(client: PiRpcClient, request: ExtensionUiRequest): Promise<void> {
    const respond = (response: Omit<ExtensionUiResponse, "type" | "id">) => {
      client.respondExtensionUi({ type: "extension_ui_response", id: request.id, ...response });
    };
    try {
      switch (request.method) {
        case "select": {
          const value = await this.ui.select(request.title, request.options ?? [], request.timeout);
          if (value === undefined) respond({ cancelled: true });
          else respond({ value });
          break;
        }
        case "confirm": {
          const confirmed = await this.ui.confirm(request.title, request.message, request.timeout);
          respond({ confirmed });
          break;
        }
        case "input": {
          const value = await this.ui.input(request.title, request.placeholder, request.timeout);
          if (value === undefined) respond({ cancelled: true });
          else respond({ value });
          break;
        }
        case "editor": {
          const value = await this.ui.editor(request.title, request.prefill, request.timeout);
          if (value === undefined) respond({ cancelled: true });
          else respond({ value });
          break;
        }
        case "notify": {
          this.ui.notify(request.notifyType ?? "info", request.message);
          break;
        }
        case "setStatus": {
          if (typeof request.statusText === "string" && request.statusText.length > 0) {
            this.statuses.set(request.statusKey, request.statusText);
          } else {
            this.statuses.delete(request.statusKey);
          }
          this.scheduleEmit();
          break;
        }
        case "setWidget": {
          this.applyWidget(request);
          this.scheduleEmit();
          break;
        }
        case "setTitle": {
          this.title = request.title;
          this.titleLocked = true;
          this.scheduleEmit(true);
          break;
        }
        case "set_editor_text": {
          for (const listener of this.editorTextListeners) listener(request.text);
          break;
        }
        default:
          break;
      }
    } catch (error) {
      this.logger.error(`Failed to handle extension UI request (${request.method})`, error);
      if (request.method === "select" || request.method === "input" || request.method === "editor") {
        respond({ cancelled: true });
      } else if (request.method === "confirm") {
        respond({ confirmed: false });
      }
    }
  }

  private applyWidget(request: Extract<ExtensionUiRequest, { method: "setWidget" }>): void {
    const placement = request.widgetPlacement === "belowEditor" ? "belowEditor" : "aboveEditor";
    const lines = Array.isArray(request.widgetLines) ? request.widgetLines.map((line) => String(line)) : undefined;
    const remove = (list: { key: string; lines: string[] }[]) => list.filter((item) => item.key !== request.widgetKey);
    if (!lines || lines.length === 0) {
      this.widgets = {
        aboveEditor: remove(this.widgets.aboveEditor),
        belowEditor: remove(this.widgets.belowEditor),
      };
      return;
    }
    this.widgets = {
      aboveEditor: placement === "aboveEditor" ? [...remove(this.widgets.aboveEditor), { key: request.widgetKey, lines }] : remove(this.widgets.aboveEditor),
      belowEditor: placement === "belowEditor" ? [...remove(this.widgets.belowEditor), { key: request.widgetKey, lines }] : remove(this.widgets.belowEditor),
    };
  }

  /* ------------------------------ commands ------------------------------- */

  get isBusy(): boolean {
    return (
      this.status === "streaming" ||
      this.store.hasStreamingMessage() ||
      this.retry !== undefined ||
      this.compacting ||
      this.store.queue.steering.length > 0 ||
      this.store.queue.followUp.length > 0
    );
  }

  private requireClient(): PiRpcClient {
    const client = this.client;
    if (!client || !client.isRunning) {
      throw new RpcError(this.status === "exited" ? "Pi process has exited" : this.error ?? "Pi process is not running");
    }
    return client;
  }

  async prompt(text: string, images?: { data: string; mimeType: string }[]): Promise<void> {
    const client = this.requireClient();
    const command: Record<string, unknown> & { type: string } = { type: "prompt", message: text };
    if (images && images.length > 0) {
      command.images = images.map((image) => ({ type: "image", data: image.data, mimeType: image.mimeType }));
    }
    if (this.isBusy) {
      command.streamingBehavior = this.streamingBehavior();
    }
    await client.request(command);
  }

  async abort(): Promise<void> {
    const client = this.requireClient();
    await client.request({ type: "abort" }, 180_000);
    if (this.status === "streaming") {
      this.status = "idle";
      this.store.clearStreamingFlags();
      this.scheduleEmit(true);
    }
  }

  async clearQueue(): Promise<string[]> {
    const client = this.requireClient();
    const data = await client.request<any>({ type: "clear_queue" });
    this.store.queue = { steering: [], followUp: [] };
    this.scheduleEmit(true);
    const texts: string[] = [];
    if (Array.isArray(data?.steering)) texts.push(...data.steering.map(String));
    if (Array.isArray(data?.followUp)) texts.push(...data.followUp.map(String));
    return texts;
  }

  async newSession(): Promise<void> {
    const client = this.requireClient();
    const data = await client.request<any>({ type: "new_session" });
    if (data?.cancelled) return;
    this.store.reset();
    this.pendingChanges.push(this.store.snapshotReset());
    this.title = DEFAULT_TITLE;
    this.titleLocked = false;
    this.sessionName = undefined;
    this.retry = undefined;
    this.compacting = false;
    await this.refreshFromPi(this.generation);
    this.scheduleEmit(true);
  }

  async compact(customInstructions?: string): Promise<void> {
    const client = this.requireClient();
    this.compacting = true;
    this.scheduleEmit(true);
    try {
      const command: Record<string, unknown> & { type: string } = { type: "compact" };
      if (customInstructions && customInstructions.trim().length > 0) {
        command.customInstructions = customInstructions.trim();
      }
      await client.request(command, 600_000);
    } finally {
      this.compacting = false;
      this.scheduleEmit(true);
    }
  }

  async setModel(provider: string, id: string): Promise<void> {
    const client = this.requireClient();
    const model = await client.request<any>({ type: "set_model", provider, modelId: id });
    if (model && typeof model === "object") {
      this.model = {
        provider: String(model.provider ?? provider),
        id: String(model.id ?? id),
        name: typeof model.name === "string" ? model.name : undefined,
        reasoning: Boolean(model.reasoning),
      };
    }
    const levels = await client.request<any>({ type: "get_available_thinking_levels" }).catch(() => undefined);
    if (levels && Array.isArray(levels.levels)) {
      this.thinkingLevels = levels.levels.map(String);
    }
    this.scheduleEmit(true);
  }

  async setThinkingLevel(level: string): Promise<void> {
    const client = this.requireClient();
    await client.request({ type: "set_thinking_level", level });
    this.thinkingLevel = level;
    this.scheduleEmit(true);
  }

  async setAutoCompaction(enabled: boolean): Promise<void> {
    const client = this.requireClient();
    await client.request({ type: "set_auto_compaction", enabled });
    this.autoCompactionEnabled = enabled;
    this.scheduleEmit(true);
  }

  async setAutoRetry(enabled: boolean): Promise<void> {
    const client = this.requireClient();
    await client.request({ type: "set_auto_retry", enabled });
    this.autoRetryEnabled = enabled;
    this.scheduleEmit(true);
  }

  async setSteeringMode(mode: QueueMode): Promise<void> {
    const client = this.requireClient();
    await client.request({ type: "set_steering_mode", mode });
    this.steeringMode = mode;
    this.scheduleEmit(true);
  }

  async setFollowUpMode(mode: QueueMode): Promise<void> {
    const client = this.requireClient();
    await client.request({ type: "set_follow_up_mode", mode });
    this.followUpMode = mode;
    this.scheduleEmit(true);
  }

  getSettingsPaths(): { user: string; project: string } {
    return {
      user: path.join(resolveAgentDir(this.cwd, this.args, this.env()), "settings.json"),
      project: path.join(this.cwd, ".pi", "settings.json"),
    };
  }

  getMcpConfigPaths(): { user: string; project: string; projectTrusted: boolean } {
    return {
      user: path.join(resolveAgentDir(this.cwd, this.args, this.env()), "mcp.json"),
      project: path.join(this.cwd, ".pi", "mcp.json"),
      projectTrusted: isProjectTrusted({ cwd: this.cwd, args: this.args, env: this.env() }),
    };
  }

  /** Only pass global options the MCP CLI accepts (not --session / --mode / session-specific flags). */
  private cliGlobalArgs(): string[] {
    const result: string[] = [];
    for (let i = 0; i < this.args.length; i++) {
      const arg = this.args[i];
      if (arg === "--agent-dir") {
        const value = this.args[i + 1];
        if (value) {
          result.push(arg, value);
          i++;
        }
      } else if (arg.startsWith("--agent-dir=")) {
        result.push(arg);
      }
    }
    return result;
  }

  /** Run a global Pi CLI command (for example `mcp list --json`) against this session's environment. */
  async runCli(commandArgs: string[], timeoutMs = 60_000): Promise<{ code: number | null; stdout: string; stderr: string }> {
    const launch = this.launch;
    if (!launch) throw new RpcError("Pi launch information is not available yet");
    return new Promise((resolve) => {
      let stdout = "";
      let stderr = "";
      let done = false;
      const child = spawn(launch.command, [...launch.args, ...this.cliGlobalArgs(), ...commandArgs], {
        cwd: this.cwd,
        env: this.env(),
        stdio: ["ignore", "pipe", "pipe"],
        shell: false,
      });
      const finish = (code: number | null) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        resolve({ code, stdout, stderr });
      };
      const timer = setTimeout(() => {
        try {
          child.kill("SIGKILL");
        } catch {
          // ignore
        }
        finish(null);
      }, timeoutMs);
      child.stdout?.setEncoding("utf8");
      child.stderr?.setEncoding("utf8");
      child.stdout?.on("data", (chunk: string) => (stdout += chunk));
      child.stderr?.on("data", (chunk: string) => (stderr += chunk));
      child.on("error", (error) => {
        stderr += (stderr ? "\n" : "") + error.message;
        finish(null);
      });
      child.on("close", (code) => finish(code));
    });
  }

  /** `get_state` does not expose autoRetryEnabled; read the same setting Pi loads at startup. */
  private readAutoRetryEnabled(): boolean {
    const readRetryEnabled = (file: string): boolean | undefined => {
      try {
        const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
        const value = parsed?.retry?.enabled;
        return typeof value === "boolean" ? value : undefined;
      } catch {
        return undefined;
      }
    };
    const paths = this.getSettingsPaths();
    let value = readRetryEnabled(paths.user);
    const trust = getProjectTrustInfo({ cwd: this.cwd, args: this.args, env: this.env() });
    if (!trust.required) {
      const projectValue = readRetryEnabled(paths.project);
      if (projectValue !== undefined) value = projectValue;
    }
    return value ?? true;
  }

  async getForkMessages(): Promise<{ entryId: string; text: string }[]> {
    const client = this.requireClient();
    const data = await client.request<any>({ type: "get_fork_messages" });
    const messages = Array.isArray(data?.messages) ? data.messages : [];
    return messages
      .filter((item: any) => item && typeof item.entryId === "string" && item.entryId.length > 0)
      .map((item: any) => ({ entryId: String(item.entryId), text: String(item.text ?? "") }));
  }

  async fork(entryId: string): Promise<{ cancelled: boolean; text?: string }> {
    const client = this.requireClient();
    const data = await client.request<any>({ type: "fork", entryId }, 120_000);
    if (data?.cancelled) return { cancelled: true };
    await this.afterSessionReplaced();
    return { cancelled: false, text: typeof data?.text === "string" ? data.text : undefined };
  }

  async clone(): Promise<{ cancelled: boolean }> {
    const client = this.requireClient();
    const data = await client.request<any>({ type: "clone" }, 120_000);
    if (data?.cancelled) return { cancelled: true };
    await this.afterSessionReplaced();
    return { cancelled: false };
  }

  async rename(name: string): Promise<void> {
    const client = this.requireClient();
    const trimmed = name.trim();
    await client.request({ type: "set_session_name", name: trimmed });
    if (trimmed) {
      this.sessionName = trimmed;
      this.title = trimmed;
      this.titleLocked = true;
    } else {
      this.sessionName = undefined;
      this.titleLocked = false;
      this.updateDerivedTitle();
    }
    this.scheduleEmit(true);
  }

  async exportHtml(outputPath?: string): Promise<string> {
    const client = this.requireClient();
    const command: Record<string, unknown> & { type: string } = { type: "export_html" };
    if (outputPath && outputPath.trim().length > 0) {
      command.outputPath = outputPath.trim();
    }
    const data = await client.request<any>(command, 120_000);
    const output = typeof data?.path === "string" ? data.path : "";
    if (!output) throw new Error("Pi did not return an export path");
    return path.isAbsolute(output) ? output : path.resolve(this.cwd, output);
  }

  getSessionFile(): string | undefined {
    return this.sessionFile;
  }

  /** Read-only session tree for the tree viewer. */
  async getTree(): Promise<{ tree: SessionTreeRow[]; leafId?: string }> {
    const client = this.requireClient();
    const data = await client.request<any>({ type: "get_tree" }, 30_000);
    return {
      tree: flattenSessionTree(data?.tree, typeof data?.leafId === "string" ? data.leafId : undefined),
      leafId: typeof data?.leafId === "string" ? data.leafId : undefined,
    };
  }

  /** Snapshot of a file captured when an edit/write tool started (used for the diff editor). */
  async getFileSnapshot(toolCallId: string): Promise<string | undefined> {
    const snapshot = this.fileSnapshots.get(toolCallId);
    if (!snapshot) return undefined;
    try {
      return await snapshot;
    } catch {
      return undefined;
    }
  }

  private captureFileSnapshot(toolCallId: string, toolName: string, args: unknown): void {
    if (!toolCallId || (toolName !== "edit" && toolName !== "write")) return;
    if (!args || typeof args !== "object") return;
    const rawPath = (args as Record<string, unknown>).path;
    if (typeof rawPath !== "string" || rawPath.length === 0) return;
    const absolute = path.resolve(this.cwd, rawPath);
    const snapshot = fs.promises
      .readFile(absolute, "utf8")
      .then((text) => text as string | undefined)
      .catch(() => undefined);
    this.fileSnapshots.set(toolCallId, snapshot);
    if (this.fileSnapshots.size > 200) {
      const oldest = this.fileSnapshots.keys().next().value;
      if (oldest !== undefined) this.fileSnapshots.delete(oldest);
    }
  }

  private updateTrust(): void {
    try {
      const info = getProjectTrustInfo({ cwd: this.cwd, args: this.args, env: this.env() });
      this.trust = info.required ? info : undefined;
    } catch (error) {
      this.logger.error("Failed to check project trust", error);
      this.trust = undefined;
    }
  }

  /** Save a persistent trust decision for this workspace and restart Pi so project resources load. */
  async trustWorkspace(): Promise<void> {
    saveProjectTrustDecision({ cwd: this.cwd, args: this.args, env: this.env() }, true);
    await this.restart();
  }

  /** Pi switched to a new session in-process (fork / clone): reset UI state and reload from Pi. */
  private async afterSessionReplaced(): Promise<void> {
    this.store.reset();
    this.pendingChanges.push(this.store.snapshotReset());
    this.sessionName = undefined;
    this.titleLocked = false;
    this.retry = undefined;
    this.compacting = false;
    this.sessionId = undefined;
    this.sessionFile = undefined;
    await this.refreshFromPi(this.generation);
    this.scheduleEmit(true);
  }

  private updateDerivedTitle(): void {
    if (this.titleLocked) return;
    const firstUser = this.store.messages.find((message) => message.role === "user");
    if (!firstUser) {
      this.title = DEFAULT_TITLE;
      return;
    }
    const text = firstUser.content
      .map((block) => (block.type === "text" ? block.text : ""))
      .filter((part) => part.length > 0)
      .join("\n");
    this.title = text.trim().length > 0 ? deriveTitle(text) : DEFAULT_TITLE;
  }

  /* ------------------------------ state out ------------------------------ */

  getState(): SessionState {
    return {
      sessionKey: this.key,
      title: this.title,
      cwd: this.cwd,
      status: this.status,
      error: this.error,
      piVersion: this.piVersion,
      model: this.model,
      thinkingLevel: this.thinkingLevel,
      models: this.models,
      thinkingLevels: this.thinkingLevels,
      commands: this.commands,
      messages: this.store.messages,
      tools: this.store.tools,
      queue: this.store.queue,
      retry: this.retry,
      compacting: this.compacting,
      exitCode: this.exitCode,
      sessionId: this.sessionId,
      sessionFile: this.sessionFile,
      sessionName: this.sessionName,
      widgets: this.widgets,
      statuses: Object.fromEntries(this.statuses),
      trust: this.trust,
      versionWarning: this.versionWarning,
      stderrTail: this.stderrTail.slice(-10),
      stats: this.stats,
      autoCompactionEnabled: this.autoCompactionEnabled,
      autoRetryEnabled: this.autoRetryEnabled,
      steeringMode: this.steeringMode,
      followUpMode: this.followUpMode,
      updatedAt: this.updatedAt,
    };
  }

  getSummary(): SessionSummary {
    return {
      key: this.key,
      title: this.title,
      cwd: this.cwd,
      status: this.status,
      messageCount: this.store.messages.length,
      updatedAt: this.updatedAt,
      sessionFile: this.sessionFile,
    };
  }

  subscribe(listener: (update: SessionUpdate) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /**
   * Called when a chat panel (re)loads: it received a full state snapshot, so the
   * next update must be a patch relative to the current state (drop pending deltas).
   */
  resyncForPanel(): void {
    this.pendingChanges = [];
    this.lastEmittedState = this.getState();
  }

  onEditorText(listener: (text: string) => void): () => void {
    this.editorTextListeners.add(listener);
    return () => this.editorTextListeners.delete(listener);
  }

  private scheduleEmit(immediate = false): void {
    this.updatedAt = Date.now();
    if (this.disposed) return;
    if (immediate) {
      if (this.flushTimer) {
        clearTimeout(this.flushTimer);
        this.flushTimer = undefined;
      }
      this.emitNow();
      return;
    }
    if (this.flushTimer) return;
    this.flushTimer = setTimeout(() => {
      this.flushTimer = undefined;
      this.emitNow();
    }, 50);
  }

  private emitNow(): void {
    if (this.disposed) return;
    const state = this.getState();
    const changes = this.takePendingChanges();
    const { full, patch } = computeStatePatch(this.lastEmittedState, state, changes);
    this.lastEmittedState = state;
    if (!full && isEmptyPatch(patch)) return;
    const update: SessionUpdate = full ? { kind: "state", state } : { kind: "patch", patch };
    for (const listener of [...this.listeners]) {
      try {
        listener(update);
      } catch (error) {
        this.logger.error("Session listener failed", error);
      }
    }
  }

  /** Deduplicate pending store changes (keep the latest per message/tool, reset wins). */
  private takePendingChanges(): StoreChange[] {
    if (this.pendingChanges.length === 0) return [];
    const result: StoreChange[] = [];
    const indexByKey = new Map<string, number>();
    for (const change of this.pendingChanges) {
      if (change.kind === "reset") {
        result.length = 0;
        indexByKey.clear();
        result.push(change);
        continue;
      }
      const key =
        change.kind === "toolUpdated"
          ? `t:${change.tool.toolCallId}`
          : `m:${change.kind === "messageAdded" ? change.message.key : change.key}`;
      const existingIndex = indexByKey.get(key);
      if (existingIndex !== undefined) {
        const previous = result[existingIndex];
        if (previous.kind === "messageAdded" && change.kind === "messageUpdated") {
          result[existingIndex] = { kind: "messageAdded", message: change.message };
        } else {
          result[existingIndex] = change;
        }
      } else {
        indexByKey.set(key, result.length);
        result.push(change);
      }
    }
    this.pendingChanges = [];
    return result;
  }
}

function withoutSessionSelectionFlags(args: string[]): string[] {
  const result: string[] = [];
  const skipWithValue = new Set(["--session", "--session-id", "--fork"]);
  const skipFlags = new Set(["--continue", "-c", "--resume", "-r"]);
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (skipWithValue.has(arg)) {
      i++;
      continue;
    }
    if (arg.startsWith("--session=") || arg.startsWith("--session-id=") || arg.startsWith("--fork=")) continue;
    if (skipFlags.has(arg)) continue;
    result.push(arg);
  }
  return result;
}
