import * as fs from "node:fs";
import * as vscode from "vscode";
import * as config from "../config";
import type { Logger } from "../logger";
import { deleteSessionFile, listAllSessionFiles, listSessionFiles, readSessionSummary } from "../pi/sessionStore";
import type { SessionManager } from "../sessions/sessionManager";
import { openPiTerminal } from "../terminal";
import type { HistoryScope, HistorySession, HostToSessionsMessage, SessionsToHostMessage } from "../../shared/protocol";
import type { ChatPanelManager } from "./chatPanel";
import { buildWebviewHtml } from "./webviewHtml";

/** Sidebar view: active sessions, persisted session history, new session, terminal, install guidance. */
export class SessionsViewProvider implements vscode.WebviewViewProvider, vscode.Disposable {
  private view: vscode.WebviewView | undefined;
  private postTimer: NodeJS.Timeout | undefined;
  private historyTimer: NodeJS.Timeout | undefined;
  private readonly subscription: vscode.Disposable;

  private history: HistorySession[] = [];
  private historyScope: HistoryScope = "workspace";
  private historyLoading = false;
  private historyDirty = false;
  private activeSignature = "";

  constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly manager: SessionManager,
    private readonly panels: ChatPanelManager,
    private readonly logger: Logger,
  ) {
    this.subscription = manager.onDidChange(() => this.schedulePost());
  }

  resolveWebviewView(view: vscode.WebviewView): void {
    this.view = view;
    view.webview.options = {
      enableScripts: true,
      localResourceRoots: [vscode.Uri.joinPath(this.context.extensionUri, "dist", "webview")],
    };
    view.webview.html = buildWebviewHtml(view.webview, this.context.extensionUri, "sessions", "Pi Nook");

    const messageSub = view.webview.onDidReceiveMessage((raw: unknown) => {
      void this.handleMessage(raw as SessionsToHostMessage);
    });
    view.onDidDispose(() => {
      messageSub.dispose();
      this.view = undefined;
    });

    void this.manager.probePi();
    void this.refreshHistory();
  }

  private schedulePost(): void {
    if (!this.view) return;
    if (this.postTimer) return;
    this.postTimer = setTimeout(() => {
      this.postTimer = undefined;
      this.post();
      const signature = this.computeActiveSignature();
      if (signature !== this.activeSignature) {
        this.activeSignature = signature;
        this.scheduleHistory();
      }
    }, 80);
  }

  private scheduleHistory(): void {
    if (this.historyTimer) return;
    this.historyTimer = setTimeout(() => {
      this.historyTimer = undefined;
      void this.refreshHistory();
    }, 200);
  }

  private computeActiveSignature(): string {
    return this.manager
      .listSummaries()
      .map((session) => `${session.key}:${session.sessionFile ?? ""}:${session.messageCount}:${session.status}`)
      .sort()
      .join("|");
  }

  private post(): void {
    const view = this.view;
    if (!view) return;
    const message: HostToSessionsMessage = {
      type: "sessions",
      sessions: this.manager.listSummaries(),
      pi: this.manager.getLaunchInfo(),
      workspaceName: vscode.workspace.name,
    };
    void view.webview.postMessage(message);
  }

  private postHistory(): void {
    const view = this.view;
    if (!view) return;
    const message: HostToSessionsMessage = { type: "history", sessions: this.history, scope: this.historyScope };
    void view.webview.postMessage(message);
  }

  private async refreshHistory(): Promise<void> {
    if (this.historyLoading) {
      this.historyDirty = true;
      return;
    }
    this.historyLoading = true;
    try {
      const args = config.extraArgs();
      const env: NodeJS.ProcessEnv = { ...process.env, ...config.extraEnv() };
      const infos =
        this.historyScope === "all"
          ? await listAllSessionFiles(config.defaultCwd(), args, env)
          : await listSessionFiles(config.defaultCwd(), args, env);
      this.history = infos.map((info) => ({
        path: info.path,
        id: info.id,
        title: info.title,
        name: info.name,
        cwd: info.cwd,
        createdAt: info.createdAt,
        updatedAt: info.updatedAt,
        messageCount: info.messageCount,
        active: this.manager.findBySessionFile(info.path) !== undefined,
      }));
      this.postHistory();
    } catch (error) {
      this.logger.error("Failed to list session history", error);
    } finally {
      this.historyLoading = false;
      if (this.historyDirty) {
        this.historyDirty = false;
        void this.refreshHistory();
      }
    }
  }

  private async resumeSession(filePath: string): Promise<void> {
    const existing = this.manager.findBySessionFile(filePath);
    if (existing) {
      this.panels.open(existing);
      return;
    }

    const info = await readSessionSummary(filePath);
    if (!info) {
      void vscode.window.showErrorMessage(`Session file not found: ${filePath}`);
      void this.refreshHistory();
      return;
    }

    if (info.cwd && fs.existsSync(info.cwd)) {
      const session = await this.manager.createSession({ cwd: info.cwd, resumeSessionFile: filePath });
      this.panels.open(session);
      return;
    }

    // The session's working directory no longer exists: fork it into the current workspace like Pi does.
    const session = await this.manager.createSession({ cwd: config.defaultCwd(), forkSessionFile: filePath });
    this.panels.open(session);
    void vscode.window.showInformationMessage(
      `The session's working directory no longer exists (${info.cwd || "unknown"}). Forked the session into the current workspace.`,
    );
  }

  private async deleteSession(filePath: string): Promise<void> {
    if (this.manager.findBySessionFile(filePath)) {
      void vscode.window.showWarningMessage("Close this session before deleting it.");
      return;
    }
    const info = await readSessionSummary(filePath);
    const title = info?.title ?? filePath;
    const answer = await vscode.window.showWarningMessage(
      `Delete session "${title}"?`,
      { modal: true, detail: filePath },
      "Delete",
    );
    if (answer !== "Delete") return;
    try {
      await deleteSessionFile(filePath);
    } catch (error) {
      this.logger.error("Failed to delete session", error);
      void vscode.window.showErrorMessage(`Failed to delete session: ${error instanceof Error ? error.message : String(error)}`);
    }
    await this.refreshHistory();
  }

  private async handleMessage(message: SessionsToHostMessage): Promise<void> {
    try {
      switch (message.type) {
        case "ready":
          this.post();
          this.postHistory();
          void this.refreshHistory();
          break;
        case "openSession": {
          const session = this.manager.getSession(message.key);
          if (session) this.panels.open(session);
          break;
        }
        case "newSession":
          await vscode.commands.executeCommand("piNook.newSession");
          break;
        case "closeSession":
          this.panels.close(message.key);
          await this.manager.closeSession(message.key);
          break;
        case "resumeSession":
          await this.resumeSession(message.path);
          break;
        case "deleteSession":
          await this.deleteSession(message.path);
          break;
        case "refreshHistory":
          this.historyScope = message.scope;
          await this.refreshHistory();
          break;
        case "openInTerminal":
          openPiTerminal();
          break;
        case "installPi":
          await vscode.commands.executeCommand("piNook.installPi");
          break;
        case "refresh":
          await this.manager.probePi(true);
          this.post();
          await this.refreshHistory();
          break;
        default:
          break;
      }
    } catch (error) {
      this.logger.error("Sessions view message failed", error);
      void vscode.window.showErrorMessage(`Pi Nook: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  dispose(): void {
    if (this.postTimer) {
      clearTimeout(this.postTimer);
      this.postTimer = undefined;
    }
    if (this.historyTimer) {
      clearTimeout(this.historyTimer);
      this.historyTimer = undefined;
    }
    this.subscription.dispose();
  }
}
