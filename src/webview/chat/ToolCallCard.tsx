import * as React from "react";
import { post } from "../api";
import type { ChatToHostMessage, UiToolCallBlock, UiToolExecution } from "../../shared/protocol";
import { Chevron } from "./Chevron";

type DiffLineKind = "add" | "del" | "ctx";

interface DiffLine {
  kind: DiffLineKind;
  num?: string;
  text: string;
}

function summarizeArgs(name: string, args: Record<string, unknown>): string {
  const pick = (...keys: string[]): string | undefined => {
    for (const key of keys) {
      const value = args[key];
      if (typeof value === "string" && value.length > 0) return value;
      if (typeof value === "number" || typeof value === "boolean") return String(value);
    }
    return undefined;
  };

  let value: string | undefined;
  switch (name) {
    case "bash":
    case "powershell":
      value = pick("command", "script");
      break;
    case "read":
    case "edit":
    case "write":
      value = pick("path", "file_path", "filePath");
      break;
    case "grep":
    case "find":
    case "ls":
      value = pick("pattern", "path", "glob");
      break;
    default:
      value = pick("command", "path", "file_path", "query", "url", "prompt");
      break;
  }
  if (!value) {
    try {
      const json = JSON.stringify(args);
      value = json === "{}" ? "" : json;
    } catch {
      value = "";
    }
  }
  if (value.length > 140) value = value.slice(0, 140) + "…";
  return value.replace(/\s+/g, " ").trim();
}

function formatDuration(ms: number | undefined): string {
  if (typeof ms !== "number") return "";
  if (ms < 1000) return `${Math.round(ms)}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

function truncate(text: string, max = 20_000): string {
  if (text.length <= max) return text;
  return text.slice(0, max) + `\n… (${text.length - max} more characters)`;
}

/** Parse Pi's display diff (`+ 12 line`, `- 12 line`, `  12 line`, `     ...`). */
function parsePiDiff(diff: string): DiffLine[] {
  const lines: DiffLine[] = [];
  for (const raw of diff.split("\n")) {
    if (raw.length === 0) continue;
    const sign = raw[0];
    const rest = raw.slice(1);
    const match = rest.match(/^\s*(\d+)\s?(.*)$/);
    if (sign === "+") {
      lines.push({ kind: "add", num: match?.[1], text: match ? match[2] : rest });
    } else if (sign === "-") {
      lines.push({ kind: "del", num: match?.[1], text: match ? match[2] : rest });
    } else if (sign === " ") {
      if (match) lines.push({ kind: "ctx", num: match[1], text: match[2] });
      else lines.push({ kind: "ctx", text: rest.trim() || "…" });
    } else {
      lines.push({ kind: "ctx", text: raw });
    }
  }
  return lines;
}

function getEditOperations(args: Record<string, unknown>): { oldText: string; newText: string }[] {
  let raw: unknown = args.edits;
  if (typeof raw === "string") {
    try {
      raw = JSON.parse(raw);
    } catch {
      raw = undefined;
    }
  }
  if (
    raw &&
    typeof raw === "object" &&
    !Array.isArray(raw) &&
    typeof (raw as Record<string, unknown>).oldText === "string" &&
    typeof (raw as Record<string, unknown>).newText === "string"
  ) {
    raw = [raw];
  }
  const edits: { oldText: string; newText: string }[] = [];
  if (Array.isArray(raw)) {
    for (const item of raw) {
      if (item && typeof item === "object") {
        const oldText = (item as Record<string, unknown>).oldText;
        const newText = (item as Record<string, unknown>).newText;
        if (typeof oldText === "string" && typeof newText === "string") edits.push({ oldText, newText });
      }
    }
  }
  if (typeof args.oldText === "string" && typeof args.newText === "string") {
    edits.push({ oldText: args.oldText, newText: args.newText });
  }
  return edits;
}

function buildDiffLines(toolName: string, args: Record<string, unknown>, exec: UiToolExecution | undefined): DiffLine[] {
  if (toolName === "edit") {
    // Prefer Pi's own display diff from the tool result details (includes context lines).
    if (exec?.diff) return parsePiDiff(exec.diff);
    const lines: DiffLine[] = [];
    const edits = getEditOperations(args);
    edits.forEach((edit, index) => {
      if (index > 0) lines.push({ kind: "ctx", text: "…" });
      for (const line of edit.oldText.split("\n")) lines.push({ kind: "del", text: line });
      for (const line of edit.newText.split("\n")) lines.push({ kind: "add", text: line });
    });
    return lines;
  }
  if (toolName === "write") {
    const content = typeof args.content === "string" ? args.content : "";
    if (!content) return [];
    const all = content.split("\n");
    const shown: DiffLine[] = all.slice(0, 400).map((text, index) => ({ kind: "add", num: String(index + 1), text }));
    if (all.length > 400) shown.push({ kind: "add", num: "", text: `… (${all.length - 400} more lines)` });
    return shown;
  }
  return [];
}

export function ToolCallCard({ block, exec, streaming }: { block: UiToolCallBlock; exec?: UiToolExecution; streaming?: boolean }) {
  // A missing execution record only means "running" while the owning assistant
  // message is still streaming; otherwise it is a replayed/aborted call.
  const status = exec?.status ?? (streaming ? "running" : "done");
  const isError = status === "error" || Boolean(exec?.isError);

  const args = (block.arguments ?? {}) as Record<string, unknown>;
  const isFileTool = block.name === "edit" || block.name === "write";
  const diffLines = React.useMemo(
    () => (isFileTool ? buildDiffLines(block.name, args, exec) : []),
    [block.name, block.arguments, exec?.diff, isFileTool],
  );
  const additions = diffLines.filter((line) => line.kind === "add").length;
  const deletions = diffLines.filter((line) => line.kind === "del").length;

  const [manualOpen, setManualOpen] = React.useState<boolean | undefined>(undefined);
  const open = manualOpen ?? (status === "running" || isError || diffLines.length > 0);

  const summary = summarizeArgs(block.name, args);
  const output = exec?.partialText ?? exec?.resultText ?? "";
  const shellCommand =
    block.name === "bash" || block.name === "powershell"
      ? typeof args.command === "string"
        ? args.command
        : typeof args.script === "string"
          ? args.script
          : ""
      : "";
  const showArgs = Object.keys(args).length > 0 && !shellCommand && !isFileTool;
  const showOutput = output.length > 0 && (!isFileTool || isError || diffLines.length === 0);
  const [showFullOutput, setShowFullOutput] = React.useState(false);
  const OUTPUT_PREVIEW_CHARS = 3000;
  const outputCollapsed = showOutput && !showFullOutput && output.length > OUTPUT_PREVIEW_CHARS;
  const displayedOutput = outputCollapsed ? output.slice(0, OUTPUT_PREVIEW_CHARS) + "\n…" : truncate(output, 100_000);

  return (
    <div className={`tool-card tool-${status}`}>
      <button className="tool-header" onClick={() => setManualOpen(!open)} title={open ? "Collapse" : "Expand"}>
        <Chevron open={open} size={14} className="tool-chevron" />
        <span className={`tool-status tool-status-${status}`}>
          {status === "running" ? <span className="spinner" /> : isError ? "✗" : "✓"}
        </span>
        <span className="tool-name">{block.name}</span>
        {summary ? (
          <span className="tool-summary" title={shellCommand || summary}>
            {summary}
          </span>
        ) : null}
        {isFileTool && diffLines.length > 0 ? (
          <span className="tool-diff-stats">
            {additions > 0 ? <span className="diff-stat-add">+{additions}</span> : null}
            {deletions > 0 ? <span className="diff-stat-del">-{deletions}</span> : null}
          </span>
        ) : null}
        {exec?.durationMs !== undefined ? <span className="tool-duration">{formatDuration(exec.durationMs)}</span> : null}
      </button>
      {open ? (
        <div className="tool-body">
          {shellCommand ? (
            <div className="tool-section">
              <div className="tool-section-label">Command</div>
              <pre className="tool-pre tool-command">{truncate(shellCommand, 20_000)}</pre>
            </div>
          ) : null}

          {isFileTool && diffLines.length > 0 ? (
            <>
              <div className="diff-toolbar">
                <span className="diff-toolbar-label">Changes</span>
                <button
                  className="diff-open-button"
                  disabled={status === "running" || !block.id}
                  title={status === "running" ? "Available once the tool finishes" : "Open the change in the VS Code diff editor"}
                  onClick={() => post({ type: "openDiff", toolCallId: block.id } satisfies ChatToHostMessage)}
                >
                  Open in diff editor
                </button>
              </div>
              <div className="diff-view">
                {diffLines.map((line, index) => (
                  <div key={index} className={`diff-line diff-${line.kind}`}>
                    <span className="diff-num">{line.num ?? ""}</span>
                    <span className="diff-sign">{line.kind === "add" ? "+" : line.kind === "del" ? "-" : " "}</span>
                    <span className="diff-text">{line.text.length > 0 ? line.text : " "}</span>
                  </div>
                ))}
              </div>
            </>
          ) : null}

          {showArgs ? (
            <div className="tool-section">
              <div className="tool-section-label">Arguments</div>
              <pre className="tool-pre">{truncate(JSON.stringify(args, null, 2), 4000)}</pre>
            </div>
          ) : null}

          {showOutput ? (
            <div className="tool-section">
              <div className="tool-section-label">{status === "running" ? "Output" : isError ? "Error" : "Result"}</div>
              <pre className="tool-pre">{displayedOutput}</pre>
              {output.length > OUTPUT_PREVIEW_CHARS ? (
                <button className="output-toggle" onClick={() => setShowFullOutput((value) => !value)}>
                  {showFullOutput ? "Show less" : `Show all (${output.length.toLocaleString()} chars)`}
                </button>
              ) : null}
            </div>
          ) : !isFileTool && output.length === 0 ? (
            status === "running" ? (
              <div className="tool-section tool-waiting">Waiting for output…</div>
            ) : (
              <div className="tool-section tool-waiting">No output</div>
            )
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
