import type {
  StoreChange,
  UiContentBlock,
  UiMessage,
  UiQueue,
  UiRole,
  UiToolCallBlock,
  UiToolExecution,
  UiUsage,
} from "../../shared/protocol";
import type { PiEvent, PiMessage } from "../../shared/pi-types";

let keySeq = 0;
function nextKey(): string {
  return `m${++keySeq}`;
}

const KNOWN_ROLES: UiRole[] = [
  "user",
  "assistant",
  "toolResult",
  "system",
  "bashExecution",
  "custom",
  "compactionSummary",
  "branchSummary",
];

function normalizeRole(role: string): UiRole {
  return (KNOWN_ROLES as string[]).includes(role) ? (role as UiRole) : "unknown";
}

function normalizeBlock(block: any): UiContentBlock {
  if (!block || typeof block !== "object") {
    return { type: "text", text: String(block ?? "") };
  }
  switch (block.type) {
    case "text":
      return { type: "text", text: String(block.text ?? "") };
    case "thinking":
      return { type: "thinking", thinking: String(block.thinking ?? "") };
    case "toolCall":
      return {
        type: "toolCall",
        id: String(block.id ?? ""),
        name: String(block.name ?? "tool"),
        arguments: (block.arguments && typeof block.arguments === "object" ? block.arguments : {}) as Record<string, unknown>,
      };
    case "image":
      return { type: "image", data: String(block.data ?? ""), mimeType: String(block.mimeType ?? "image/png") };
    default:
      return { type: "other", summary: safeSummary(block) };
  }
}

function safeSummary(value: unknown): string {
  try {
    const text = JSON.stringify(value);
    return text.length > 200 ? text.slice(0, 200) + "…" : text;
  } catch {
    return String(value);
  }
}

function normalizeContent(content: unknown): UiContentBlock[] {
  if (typeof content === "string") {
    return content.length > 0 ? [{ type: "text", text: content }] : [];
  }
  if (Array.isArray(content)) {
    return content.map(normalizeBlock);
  }
  return [];
}

function normalizeUsage(usage: any): UiUsage | undefined {
  if (!usage || typeof usage !== "object") return undefined;
  return {
    input: usage.input,
    output: usage.output,
    cacheRead: usage.cacheRead,
    cacheWrite: usage.cacheWrite,
    totalTokens: usage.totalTokens,
    cost: usage.cost && typeof usage.cost === "object" ? usage.cost.total : undefined,
  };
}

export function normalizeMessage(raw: PiMessage, key: string, streaming = false): UiMessage {
  const role = normalizeRole(raw.role);
  const base: UiMessage = {
    key,
    role,
    content: [],
    timestamp: typeof raw.timestamp === "number" ? raw.timestamp : undefined,
  };

  switch (raw.role) {
    case "assistant": {
      return {
        ...base,
        content: Array.isArray(raw.content) ? raw.content.map(normalizeBlock) : [],
        streaming,
        model: typeof raw.model === "string" ? raw.model : undefined,
        provider: typeof raw.provider === "string" ? raw.provider : undefined,
        stopReason: typeof raw.stopReason === "string" ? raw.stopReason : undefined,
        errorMessage: typeof raw.errorMessage === "string" ? raw.errorMessage : undefined,
        usage: normalizeUsage(raw.usage),
      };
    }
    case "user": {
      return { ...base, content: normalizeContent(raw.content) };
    }
    case "toolResult": {
      return {
        ...base,
        content: normalizeContent(raw.content),
        toolCallId: typeof raw.toolCallId === "string" ? raw.toolCallId : undefined,
        toolName: typeof raw.toolName === "string" ? raw.toolName : undefined,
        isError: Boolean(raw.isError),
        details: raw.details,
      };
    }
    case "system": {
      return { ...base, content: normalizeContent(raw.content) };
    }
    case "bashExecution": {
      return {
        ...base,
        command: typeof raw.command === "string" ? raw.command : undefined,
        output: typeof raw.output === "string" ? raw.output : undefined,
        exitCode: typeof raw.exitCode === "number" ? raw.exitCode : undefined,
        content: [],
      };
    }
    case "compactionSummary":
    case "branchSummary": {
      const summary = typeof raw.summary === "string" ? raw.summary : "";
      return { ...base, summary, content: [{ type: "text", text: summary }] };
    }
    case "custom": {
      return { ...base, content: normalizeContent(raw.content) };
    }
    default: {
      return {
        ...base,
        content: normalizeContent(raw.content ?? (typeof raw.text === "string" ? raw.text : "")),
      };
    }
  }
}

function extractText(result: any): string {
  if (!result) return "";
  if (typeof result === "string") return result;
  const content = result.content;
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((block: any) => {
        if (!block || typeof block !== "object") return "";
        if (block.type === "text") return String(block.text ?? "");
        if (block.type === "image") return "[image]";
        return "";
      })
      .filter((text: string) => text.length > 0)
      .join("\n");
  }
  if (typeof result.text === "string") return result.text;
  try {
    return JSON.stringify(result);
  } catch {
    return String(result);
  }
}

function contentBlocksText(content: UiContentBlock[]): string {
  return content
    .map((block) => {
      if (block.type === "text") return block.text;
      if (block.type === "image") return "[image]";
      return "";
    })
    .filter((text) => text.length > 0)
    .join("\n");
}

/** Edit tool results carry `details: { diff, patch, firstChangedLine }`. */
function extractDiffDetails(details: unknown): { diff?: string; patch?: string; firstChangedLine?: number } {
  if (!details || typeof details !== "object") return {};
  const record = details as Record<string, unknown>;
  return {
    diff: typeof record.diff === "string" ? record.diff : undefined,
    patch: typeof record.patch === "string" ? record.patch : undefined,
    firstChangedLine: typeof record.firstChangedLine === "number" ? record.firstChangedLine : undefined,
  };
}

function queueItemText(item: any): string {
  if (typeof item === "string") return item;
  if (item && typeof item === "object") {
    if (typeof item.text === "string") return item.text;
    if (typeof item.message === "string") return item.message;
    if (item.message && typeof item.message === "object") {
      const nested = item.message;
      if (typeof nested.content === "string") return nested.content;
      if (Array.isArray(nested.content)) {
        return nested.content
          .filter((b: any) => b && b.type === "text")
          .map((b: any) => String(b.text ?? ""))
          .join("");
      }
    }
    if (Array.isArray(item.content)) {
      return item.content
        .filter((b: any) => b && b.type === "text")
        .map((b: any) => String(b.text ?? ""))
        .join("");
    }
  }
  return "";
}

function queueTexts(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.map(queueItemText).filter((text) => text.length > 0);
}

function findLastIndex<T>(items: T[], predicate: (item: T) => boolean): number {
  for (let i = items.length - 1; i >= 0; i--) {
    if (predicate(items[i])) return i;
  }
  return -1;
}

/**
 * Normalizes Pi RPC events and messages into the UI state shape.
 * Streaming deltas are applied incrementally; `message_end` replaces the
 * placeholder with the authoritative message.
 */
export class ConversationStore {
  messages: UiMessage[] = [];
  tools: Record<string, UiToolExecution> = {};
  queue: UiQueue = { steering: [], followUp: [] };
  private partialToolArgs = new Map<number, string>();

  reset(): void {
    this.messages = [];
    this.tools = {};
    this.queue = { steering: [], followUp: [] };
    this.partialToolArgs.clear();
  }

  loadMessages(raw: PiMessage[]): void {
    const messages = raw.filter((message) => message && message.role !== "system");
    this.messages = messages.map((message) => normalizeMessage(message, nextKey(), false));
    this.tools = {};

    // Rebuild tool execution records from persisted messages. `get_messages` only
    // returns messages (assistant toolCall blocks + toolResult messages), not the
    // tool_execution_* events. Without this, every replayed/resumed tool call
    // would keep rendering as "running" (spinner + "Waiting for output…").
    const calls = new Map<string, UiToolCallBlock>();
    for (const message of this.messages) {
      if (message.role !== "assistant") continue;
      for (const block of message.content) {
        if (block.type === "toolCall" && block.id) calls.set(block.id, block);
      }
    }
    for (const message of this.messages) {
      if (message.role !== "toolResult") continue;
      const toolCallId = message.toolCallId;
      if (!toolCallId) continue;
      const call = calls.get(toolCallId);
      this.tools[toolCallId] = {
        toolCallId,
        toolName: message.toolName ?? call?.name ?? "tool",
        args: call?.arguments,
        status: message.isError ? "error" : "done",
        isError: Boolean(message.isError),
        resultText: contentBlocksText(message.content),
        ...extractDiffDetails(message.details),
      };
    }
    for (const [id, call] of calls) {
      if (this.tools[id]) continue;
      // A tool call without a recorded result (e.g. an aborted or crashed run)
      // is not running anymore; mark it finished with no output.
      this.tools[id] = {
        toolCallId: id,
        toolName: call.name,
        args: call.arguments,
        status: "done",
      };
    }
  }

  hasStreamingMessage(): boolean {
    return this.messages.some((message) => message.streaming);
  }

  clearStreamingFlags(): StoreChange[] {
    const changes: StoreChange[] = [];
    for (const message of this.messages) {
      if (message.streaming) {
        message.streaming = false;
        changes.push({ kind: "messageUpdated", key: message.key, message });
      }
    }
    return changes;
  }

  /** Full snapshot change used after loadMessages/reset. */
  snapshotReset(): StoreChange {
    return { kind: "reset", messages: this.messages, tools: this.tools };
  }

  applyEvent(event: PiEvent): StoreChange[] {
    switch (event.type) {
      case "message_start": {
        const raw = event.message as PiMessage | undefined;
        if (!raw || raw.role === "system") return [];
        const streaming = raw.role === "assistant";
        const message = normalizeMessage(raw, nextKey(), streaming);
        this.messages.push(message);
        return [{ kind: "messageAdded", message }];
      }

      case "message_update": {
        return this.applyStreamingUpdate(event);
      }

      case "message_end": {
        const raw = event.message as PiMessage | undefined;
        if (!raw || raw.role === "system") return [];
        if (raw.role === "assistant") {
          const index = findLastIndex(this.messages, (message) => message.streaming === true);
          if (index >= 0) {
            const key = this.messages[index].key;
            const message = normalizeMessage(raw, key, false);
            this.messages[index] = message;
            return [{ kind: "messageUpdated", key, message }];
          }
          const message = normalizeMessage(raw, nextKey(), false);
          this.messages.push(message);
          return [{ kind: "messageAdded", message }];
        }
        const index = findLastIndex(
          this.messages,
          (message) => message.role === normalizeRole(raw.role) && message.timestamp === raw.timestamp && !message.streaming,
        );
        if (index >= 0) {
          const key = this.messages[index].key;
          const message = normalizeMessage(raw, key, false);
          this.messages[index] = message;
          return [{ kind: "messageUpdated", key, message }];
        }
        const message = normalizeMessage(raw, nextKey(), false);
        this.messages.push(message);
        return [{ kind: "messageAdded", message }];
      }

      case "tool_execution_start": {
        const toolCallId = String(event.toolCallId ?? "");
        if (!toolCallId) return [];
        const tool: UiToolExecution = {
          toolCallId,
          toolName: String(event.toolName ?? "tool"),
          args: event.args,
          status: "running",
        };
        this.tools[toolCallId] = tool;
        return [{ kind: "toolUpdated", tool }];
      }

      case "tool_execution_update": {
        const toolCallId = String(event.toolCallId ?? "");
        const existing = this.tools[toolCallId];
        if (!existing) return [];
        const text = extractText(event.partialResult);
        if (text.length > 0) existing.partialText = text;
        return [{ kind: "toolUpdated", tool: existing }];
      }

      case "tool_execution_end": {
        const toolCallId = String(event.toolCallId ?? "");
        if (!toolCallId) return [];
        const existing = this.tools[toolCallId] ?? {
          toolCallId,
          toolName: String(event.toolName ?? "tool"),
          status: "done" as const,
        };
        existing.status = event.isError ? "error" : "done";
        existing.isError = Boolean(event.isError);
        existing.resultText = extractText(event.result);
        if (typeof event.durationMs === "number") existing.durationMs = event.durationMs;
        const diffDetails = extractDiffDetails(event.result?.details);
        if (diffDetails.diff !== undefined) existing.diff = diffDetails.diff;
        if (diffDetails.patch !== undefined) existing.patch = diffDetails.patch;
        if (diffDetails.firstChangedLine !== undefined) existing.firstChangedLine = diffDetails.firstChangedLine;
        this.tools[toolCallId] = existing;
        return [{ kind: "toolUpdated", tool: existing }];
      }

      case "queue_update": {
        this.queue = {
          steering: queueTexts(event.steering),
          followUp: queueTexts(event.followUp),
        };
        return [];
      }

      default:
        return [];
    }
  }

  private applyStreamingUpdate(event: PiEvent): StoreChange[] {
    const update = event.assistantMessageEvent;
    if (!update || typeof update !== "object") return [];
    const message = this.findStreamingAssistant();
    if (!message) return [];

    const index = typeof update.contentIndex === "number" ? update.contentIndex : 0;

    switch (update.type) {
      case "text_start": {
        this.setBlock(message, index, { type: "text", text: "" });
        break;
      }
      case "text_delta": {
        const block = this.ensureTextBlock(message, index);
        block.text += String(update.delta ?? "");
        break;
      }
      case "text_end": {
        const block = this.ensureTextBlock(message, index);
        if (typeof update.content === "string") block.text = update.content;
        break;
      }
      case "thinking_start": {
        this.setBlock(message, index, { type: "thinking", thinking: "" });
        break;
      }
      case "thinking_delta": {
        const block = this.ensureThinkingBlock(message, index);
        block.thinking += String(update.delta ?? "");
        break;
      }
      case "thinking_end": {
        const block = this.ensureThinkingBlock(message, index);
        if (typeof update.content === "string") block.thinking = update.content;
        break;
      }
      case "toolcall_start": {
        this.partialToolArgs.set(index, "");
        this.setBlock(message, index, {
          type: "toolCall",
          id: String(update.id ?? ""),
          name: String(update.toolName ?? "tool"),
          arguments: {},
        });
        break;
      }
      case "toolcall_delta": {
        const previous = this.partialToolArgs.get(index) ?? "";
        this.partialToolArgs.set(index, previous + String(update.delta ?? ""));
        break;
      }
      case "toolcall_end": {
        const toolCall = update.toolCall ?? {};
        this.setBlock(message, index, {
          type: "toolCall",
          id: String(toolCall.id ?? ""),
          name: String(toolCall.name ?? "tool"),
          arguments: (toolCall.arguments && typeof toolCall.arguments === "object" ? toolCall.arguments : {}) as Record<string, unknown>,
        });
        break;
      }
      default:
        return [];
    }
    return [{ kind: "messageUpdated", key: message.key, message }];
  }

  private findStreamingAssistant(): UiMessage | undefined {
    const index = findLastIndex(this.messages, (message) => message.role === "assistant" && message.streaming === true);
    return index >= 0 ? this.messages[index] : undefined;
  }

  private setBlock(message: UiMessage, index: number, block: UiContentBlock): void {
    while (message.content.length < index) {
      message.content.push({ type: "text", text: "" });
    }
    message.content[index] = block;
  }

  private ensureTextBlock(message: UiMessage, index: number): { type: "text"; text: string } {
    while (message.content.length <= index) {
      message.content.push({ type: "text", text: "" });
    }
    let block = message.content[index];
    if (!block || block.type !== "text") {
      block = { type: "text", text: "" };
      message.content[index] = block;
    }
    return block as { type: "text"; text: string };
  }

  private ensureThinkingBlock(message: UiMessage, index: number): { type: "thinking"; thinking: string } {
    while (message.content.length <= index) {
      message.content.push({ type: "text", text: "" });
    }
    let block = message.content[index];
    if (!block || block.type !== "thinking") {
      block = { type: "thinking", thinking: "" };
      message.content[index] = block;
    }
    return block as { type: "thinking"; thinking: string };
  }
}
