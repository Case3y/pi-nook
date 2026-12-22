import * as fs from "node:fs";
import * as path from "node:path";
import * as vscode from "vscode";
import type { UiToolExecution } from "../../shared/protocol";
import { computeBeforeAfter } from "../pi/editDiff";

/** Serves virtual documents (`pi-nook-diff:`) for the VS Code diff editor. */
export class DiffContentProvider implements vscode.TextDocumentContentProvider, vscode.Disposable {
  static readonly scheme = "pi-nook-diff";

  private readonly contents = new Map<string, string>();
  private seq = 0;
  private readonly changeEmitter = new vscode.EventEmitter<vscode.Uri>();
  readonly onDidChange = this.changeEmitter.event;

  provideTextDocumentContent(uri: vscode.Uri): string {
    return this.contents.get(uri.query) ?? "";
  }

  createUri(name: string, content: string): vscode.Uri {
    const id = `d${++this.seq}`;
    this.contents.set(id, content);
    if (this.contents.size > 300) {
      const oldest = this.contents.keys().next().value;
      if (oldest !== undefined) this.contents.delete(oldest);
    }
    const safeName = name.replace(/[^A-Za-z0-9._-]+/g, "_") || "file";
    return vscode.Uri.from({ scheme: DiffContentProvider.scheme, path: `/${safeName}`, query: id });
  }

  dispose(): void {
    this.contents.clear();
    this.changeEmitter.dispose();
  }
}

/** Open the VS Code diff editor for an `edit` / `write` tool call. */
export async function openToolDiff(
  provider: DiffContentProvider,
  cwd: string,
  exec: UiToolExecution,
  snapshot: string | undefined,
): Promise<void> {
  const args = (exec.args && typeof exec.args === "object" ? exec.args : {}) as Record<string, unknown>;
  const rawPath =
    typeof args.path === "string" ? args.path : typeof args.file_path === "string" ? args.file_path : "";
  if (!rawPath) {
    throw new Error(`${exec.toolName} call has no file path`);
  }

  const absolute = path.resolve(cwd, rawPath);
  let current: string;
  try {
    current = await fs.promises.readFile(absolute, "utf8");
  } catch (error) {
    throw new Error(`Cannot read ${absolute}: ${error instanceof Error ? error.message : String(error)}`);
  }

  const { before, after } = computeBeforeAfter(exec.toolName, args, current, snapshot);
  const baseName = path.basename(absolute);
  const left = provider.createUri(`${baseName}.before`, before);
  const right = provider.createUri(baseName, after);
  const title = `${baseName} (Pi ${exec.toolName})`;
  await vscode.commands.executeCommand("vscode.diff", left, right, title, { preview: true });
}
