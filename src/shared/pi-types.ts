/**
 * Loose typings for Pi's RPC wire protocol.
 * Reference: docs/rpc.md, docs/rpc-commands.md, docs/json.md,
 * docs/message-types.md, docs/rpc-extension-ui.md (pi-coding-agent 1.x).
 *
 * We keep these deliberately permissive: unknown event types and unknown
 * fields must never crash the host. Version compatibility is checked at
 * runtime through `pi --version`.
 */

export type PiRecord = Record<string, any> & { type: string };

export interface PiEvent extends PiRecord {}

export interface PiContentBlock {
  type: string;
  [key: string]: any;
}

export interface PiMessage {
  role: string;
  content?: string | PiContentBlock[];
  timestamp?: number;
  [key: string]: any;
}

export interface PiUsage {
  input?: number;
  output?: number;
  cacheRead?: number;
  cacheWrite?: number;
  totalTokens?: number;
  cost?: { total?: number; input?: number; output?: number; cacheRead?: number; cacheWrite?: number };
}

export interface PiModel {
  id: string;
  name?: string;
  provider: string;
  reasoning?: boolean;
  [key: string]: any;
}

export type ExtensionUiRequest =
  | { type: "extension_ui_request"; id: string; method: "select"; title: string; options: string[]; timeout?: number }
  | { type: "extension_ui_request"; id: string; method: "confirm"; title: string; message?: string; timeout?: number }
  | { type: "extension_ui_request"; id: string; method: "input"; title: string; placeholder?: string; timeout?: number }
  | { type: "extension_ui_request"; id: string; method: "editor"; title: string; prefill?: string; timeout?: number }
  | { type: "extension_ui_request"; id: string; method: "notify"; message: string; notifyType?: "info" | "warning" | "error" }
  | { type: "extension_ui_request"; id: string; method: "setStatus"; statusKey: string; statusText?: string }
  | {
      type: "extension_ui_request";
      id: string;
      method: "setWidget";
      widgetKey: string;
      widgetLines?: string[];
      widgetPlacement?: "aboveEditor" | "belowEditor";
    }
  | { type: "extension_ui_request"; id: string; method: "setTitle"; title: string }
  | { type: "extension_ui_request"; id: string; method: "set_editor_text"; text: string };

export interface ExtensionUiResponse {
  type: "extension_ui_response";
  id: string;
  value?: string;
  confirmed?: boolean;
  cancelled?: boolean;
}
