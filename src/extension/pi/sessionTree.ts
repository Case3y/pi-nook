import type { SessionTreeRow } from "../../shared/protocol";

/**
 * Flattens Pi's `get_tree` response (nested nodes of session entries) into
 * display rows for the read-only session tree view.
 * Pure module (no vscode imports) so it can be unit tested.
 */

interface RawTreeNode {
  entry?: any;
  children?: RawTreeNode[];
  label?: string;
}

function previewText(value: string, max = 140): string {
  const single = value.replace(/\s+/g, " ").trim();
  return single.length > max ? single.slice(0, max) + "…" : single;
}

function contentText(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((block: any) => {
        if (!block || typeof block !== "object") return "";
        if (block.type === "text") return String(block.text ?? "");
        if (block.type === "thinking") return "[thinking]";
        if (block.type === "toolCall") return `[tool ${String(block.name ?? "")}]`;
        if (block.type === "image") return "[image]";
        return "";
      })
      .filter((text: string) => text.length > 0)
      .join(" ");
  }
  return "";
}

function describeEntry(entry: any): { kind: SessionTreeRow["kind"]; text: string } {
  switch (entry?.type) {
    case "message": {
      const role = entry.message?.role;
      const content = contentText(entry.message?.content);
      switch (role) {
        case "user":
          return { kind: "user", text: previewText(content || "(empty message)") };
        case "assistant":
          return { kind: "assistant", text: previewText(content || "(no text)") };
        case "toolResult":
          return {
            kind: "tool",
            text: previewText(`${String(entry.message?.toolName ?? "tool")}: ${content}`),
          };
        case "system":
          return { kind: "system", text: "system prompt" };
        default:
          return { kind: "other", text: previewText(content || String(role ?? "message")) };
      }
    }
    case "compaction":
      return {
        kind: "compaction",
        text: previewText(`Compaction (${Number(entry.tokensBefore ?? 0)} tokens): ${String(entry.summary ?? "")}`),
      };
    case "branch_summary":
      return { kind: "branchSummary", text: previewText(`Branch summary: ${String(entry.summary ?? "")}`) };
    case "label":
      return { kind: "label", text: previewText(`Label: ${String(entry.label ?? "(cleared)")}`) };
    case "model_change":
      return { kind: "modelChange", text: previewText(`${String(entry.provider ?? "")}/${String(entry.modelId ?? "")}`) };
    case "thinking_level_change":
      return { kind: "thinkingChange", text: previewText(`thinking: ${String(entry.thinkingLevel ?? "")}`) };
    case "custom":
      return { kind: "custom", text: previewText(`custom: ${String(entry.customType ?? "")}`) };
    case "custom_message":
      return { kind: "custom", text: previewText(`custom: ${contentText(entry.content)}`) };
    case "session_info":
      return { kind: "other", text: previewText(`name: ${String(entry.name ?? "")}`) };
    default:
      return { kind: "other", text: previewText(String(entry?.type ?? "entry")) };
  }
}

export function flattenSessionTree(tree: unknown, leafId?: string | null): SessionTreeRow[] {
  const roots = Array.isArray(tree) ? (tree as RawTreeNode[]) : [];

  // Map id -> parentId so we can mark the active branch (ancestors of leafId).
  const parentById = new Map<string, string | null>();
  const collect = (nodes: RawTreeNode[]): void => {
    for (const node of nodes) {
      const entry = node?.entry ?? {};
      if (typeof entry.id === "string") {
        parentById.set(entry.id, typeof entry.parentId === "string" ? entry.parentId : null);
      }
      if (Array.isArray(node?.children)) collect(node.children);
    }
  };
  collect(roots);

  const activeBranch = new Set<string>();
  let cursor: string | null | undefined = leafId ?? undefined;
  const visited = new Set<string>();
  while (cursor && !visited.has(cursor)) {
    visited.add(cursor);
    activeBranch.add(cursor);
    cursor = parentById.get(cursor) ?? null;
  }

  const rows: SessionTreeRow[] = [];
  const walk = (nodes: RawTreeNode[], depth: number): void => {
    for (const node of nodes) {
      const entry = node?.entry ?? {};
      const id = typeof entry.id === "string" ? entry.id : "";
      if (id) {
        const { kind, text } = describeEntry(entry);
        rows.push({
          id,
          parentId: typeof entry.parentId === "string" ? entry.parentId : null,
          depth,
          kind,
          text,
          label: typeof node.label === "string" && node.label.length > 0 ? node.label : undefined,
          isLeaf: leafId ? id === leafId : false,
          onActiveBranch: activeBranch.has(id),
        });
      }
      if (Array.isArray(node?.children) && node.children.length > 0) {
        walk(node.children, depth + 1);
      }
    }
  };
  walk(roots, 0);
  return rows;
}
