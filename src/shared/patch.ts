import type { SessionState, StatePatch, StoreChange } from "./protocol";

/**
 * Pure helpers for incremental state updates between the extension host and
 * the chat webview (unit testable, no vscode imports).
 */

const META_KEYS = [
  "sessionKey",
  "title",
  "cwd",
  "status",
  "error",
  "piVersion",
  "model",
  "thinkingLevel",
  "models",
  "thinkingLevels",
  "commands",
  "queue",
  "retry",
  "compacting",
  "exitCode",
  "sessionId",
  "sessionFile",
  "sessionName",
  "widgets",
  "statuses",
  "trust",
  "versionWarning",
  "stderrTail",
  "stats",
  "autoCompactionEnabled",
  "autoRetryEnabled",
  "steeringMode",
  "followUpMode",
  "updatedAt",
] as const;

function valueKey(value: unknown): string {
  if (value === undefined) return "u";
  try {
    return JSON.stringify(value) ?? "u";
  } catch {
    return String(value);
  }
}

export interface ComputedPatch {
  full: boolean;
  patch: StatePatch;
}

/** Compare the meta fields of two states and combine with store changes into a patch. */
export function computeStatePatch(
  previous: SessionState | undefined,
  next: SessionState,
  changes: StoreChange[],
): ComputedPatch {
  if (!previous) {
    return { full: true, patch: {} };
  }
  const meta: Record<string, unknown> = {};
  for (const key of META_KEYS) {
    const before = (previous as unknown as Record<string, unknown>)[key];
    const after = (next as unknown as Record<string, unknown>)[key];
    if (valueKey(before) !== valueKey(after)) {
      // `null` is the wire sentinel for "clear this optional field".
      meta[key] = after === undefined ? null : after;
    }
  }
  const patch: StatePatch = {};
  if (Object.keys(meta).length > 0) patch.meta = meta;
  if (changes.length > 0) patch.changes = changes;
  return { full: false, patch };
}

export function isEmptyPatch(patch: StatePatch): boolean {
  return (!patch.meta || Object.keys(patch.meta).length === 0) && (!patch.changes || patch.changes.length === 0);
}

/** Apply a patch to the webview's current state, returning a new state object. */
export function applyStatePatch(state: SessionState, patch: StatePatch): SessionState {
  const next: SessionState = { ...state };
  if (patch.meta) {
    const target = next as unknown as Record<string, unknown>;
    for (const [key, value] of Object.entries(patch.meta)) {
      if (value === null) delete target[key];
      else target[key] = value;
    }
  }
  if (patch.changes && patch.changes.length > 0) {
    let messages = next.messages;
    let tools = next.tools;
    let messagesCopied = false;
    let toolsCopied = false;

    for (const change of patch.changes) {
      switch (change.kind) {
        case "reset":
          messages = change.messages;
          tools = change.tools;
          messagesCopied = true;
          toolsCopied = true;
          break;
        case "messageAdded":
          if (!messagesCopied) {
            messages = [...messages];
            messagesCopied = true;
          }
          messages.push(change.message);
          break;
        case "messageUpdated": {
          if (!messagesCopied) {
            messages = [...messages];
            messagesCopied = true;
          }
          const index = messages.findIndex((message) => message.key === change.key);
          if (index >= 0) messages[index] = change.message;
          else messages.push(change.message);
          break;
        }
        case "toolUpdated":
          if (!toolsCopied) {
            tools = { ...tools };
            toolsCopied = true;
          }
          tools[change.tool.toolCallId] = change.tool;
          break;
        default:
          break;
      }
    }

    next.messages = messages;
    next.tools = tools;
  }
  return next;
}
