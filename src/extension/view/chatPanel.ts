import * as fs from "node:fs";
import * as path from "node:path";
import * as vscode from "vscode";
import type { Logger } from "../logger";
import { findFileCompletions } from "../pi/fileCompletions";
import { isOAuthLikely, readEffectiveMcpEntry, updateMcpServerConfig } from "../pi/mcpConfig";
import type { Session } from "../pi/session";
import type { SessionManager } from "../sessions/sessionManager";
import { openLoginTerminal, openLogoutTerminal, openPiTerminal } from "../terminal";
import { openToolDiff, type DiffContentProvider } from "../ui/diff";
import type { UiRouter } from "../ui/uiRouter";
import type { ChatToHostMessage, HostToChatMessage, McpExposure, McpServerInfo, McpStatus } from "../../shared/protocol";
import { buildWebviewHtml } from "./webviewHtml";

interface PanelRecord {
  panel: vscode.WebviewPanel;
  lastTitle: string;
  ready: boolean;
  unregisterPresenter?: () => void;
}

/** Manages one editor tab (WebviewPanel) per chat session. */
export class ChatPanelManager implements vscode.Disposable {
  private readonly panels = new Map<string, PanelRecord>();
  private readonly changeEmitter = new vscode.EventEmitter<void>();
  /** Fires when a chat tab is opened or closed (used to persist open sessions). */
  readonly onDidChange = this.changeEmitter.event;

  constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly manager: SessionManager,
    private readonly logger: Logger,
    private readonly diffProvider: DiffContentProvider,
    private readonly uiRouter: UiRouter,
  ) {}

  open(session: Session, options: { column?: vscode.ViewColumn; preserveFocus?: boolean } = {}): void {
    const column = options.column ?? vscode.ViewColumn.Active;
    const preserveFocus = options.preserveFocus ?? false;
    const existing = this.panels.get(session.key);
    if (existing) {
      existing.panel.reveal(column, preserveFocus);
      return;
    }

    const summary = session.getSummary();
    const panel = vscode.window.createWebviewPanel(
      "piNook.chat",
      summary.title || "Pi Nook",
      { viewColumn: column, preserveFocus },
      {
        enableScripts: true,
        retainContextWhenHidden: true,
        localResourceRoots: [vscode.Uri.joinPath(this.context.extensionUri, "dist", "webview")],
      },
    );
    panel.iconPath = vscode.Uri.joinPath(this.context.extensionUri, "media", "logo", "pi-nook-solid-blue-32.png");
    panel.webview.html = buildWebviewHtml(panel.webview, this.context.extensionUri, "chat", "Pi Nook");

    const record: PanelRecord = { panel, lastTitle: summary.title || "Pi Nook", ready: false };
    this.panels.set(session.key, record);
    this.changeEmitter.fire();

    const send = (message: HostToChatMessage): void => {
      if (this.panels.get(session.key) === record) {
        void panel.webview.postMessage(message);
      }
    };

    const unsubscribe = session.subscribe((update) => {
      const title = session.getSummary().title || "Pi Nook";
      if (title !== record.lastTitle) {
        record.lastTitle = title;
        panel.title = title;
      }
      if (update.kind === "state") send({ type: "state", state: update.state });
      else send({ type: "patch", patch: update.patch });
    });

    const unsubscribeEditor = session.onEditorText((text) => {
      send({ type: "editorText", text });
    });

    const messageSub = panel.webview.onDidReceiveMessage((raw: unknown) => {
      void this.handleMessage(session, record, raw as ChatToHostMessage, send);
    });

    panel.onDidDispose(() => {
      unsubscribe();
      unsubscribeEditor();
      messageSub.dispose();
      record.unregisterPresenter?.();
      record.unregisterPresenter = undefined;
      // Dialogs waiting for this webview are answered as cancelled so Pi never hangs.
      this.uiRouter.cancelDialogsForSession(session.key);
      if (this.panels.get(session.key) === record) {
        this.panels.delete(session.key);
      }
      this.changeEmitter.fire();
    });
  }

  close(sessionKey: string): void {
    const record = this.panels.get(sessionKey);
    if (record) {
      this.panels.delete(sessionKey);
      record.panel.dispose();
    }
  }

  disposeAll(): void {
    for (const record of [...this.panels.values()]) {
      record.panel.dispose();
    }
    this.panels.clear();
  }

  /** Session files of currently open chat tabs (for restoring tabs on reload). */
  getOpenSessionFiles(): string[] {
    const files: string[] = [];
    for (const [key] of this.panels) {
      const session = this.manager.getSession(key);
      const file = session?.getSessionFile();
      if (file) files.push(file);
    }
    return files;
  }

  dispose(): void {
    this.disposeAll();
    this.changeEmitter.dispose();
  }

  private async openSettingsFile(session: Session, target: "user" | "project" | "vscode"): Promise<void> {
    if (target === "vscode") {
      await vscode.commands.executeCommand("workbench.action.openSettings", "@ext:XiayongLi.pi-nook");
      return;
    }
    const paths = session.getSettingsPaths();
    const filePath = target === "user" ? paths.user : paths.project;
    await this.openConfigFile(filePath);
  }

  private async openConfigFile(filePath: string): Promise<void> {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    if (!fs.existsSync(filePath)) {
      fs.writeFileSync(filePath, "{}\n", "utf8");
    }
    const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(filePath));
    await vscode.window.showTextDocument(doc, { preview: false });
  }

  private isAllowedMcpPath(session: Session, targetPath: string): boolean {
    const paths = session.getMcpConfigPaths();
    const resolved = path.resolve(targetPath);
    return [paths.user, paths.project].some((candidate) => {
      const left = path.resolve(candidate);
      return process.platform === "win32" ? left.toLowerCase() === resolved.toLowerCase() : left === resolved;
    });
  }

  private async sendMcpStatus(session: Session, send: (message: HostToChatMessage) => void): Promise<void> {
    const paths = session.getMcpConfigPaths();
    try {
      const result = await session.runCli(["mcp", "list", "--json"], 90_000);
      const stdout = result.stdout.trim();
      let parsed: any = undefined;
      if (stdout.length > 0) {
        try {
          parsed = JSON.parse(stdout);
        } catch {
          parsed = undefined;
        }
      }
      if (!parsed || typeof parsed !== "object") {
        const detail = result.stderr.trim() || stdout;
        send({
          type: "mcpStatus",
          status: {
            servers: [],
            errors: [],
            projectTrusted: paths.projectTrusted,
            error: detail || `pi mcp list failed (exit code ${result.code ?? "null"})`,
          },
        });
        return;
      }
      const servers: McpServerInfo[] = (Array.isArray(parsed.servers) ? parsed.servers : [])
        .filter((item: any) => item && typeof item.name === "string")
        .map((item: any) => {
          const exposure: McpExposure =
            item.exposure === "deferred" || item.exposure === "direct" || item.exposure === "hidden" || item.exposure === "codemode"
              ? item.exposure
              : "codemode";
          const entry = readEffectiveMcpEntry(item.source, item.override, item.name);
          return {
            name: item.name,
            scope: typeof item.scope === "string" ? item.scope : "global",
            source: typeof item.source === "string" ? item.source : "",
            override: typeof item.override === "string" ? item.override : undefined,
            enabled: item.enabled !== false,
            exposure,
            transport: typeof item.transport === "string" ? item.transport : "",
            authProvider: typeof item.authProvider === "string" ? item.authProvider : undefined,
            state: typeof item.state === "string" ? item.state : "unknown",
            tools: Array.isArray(item.tools) ? item.tools.map(String) : [],
            toolExposure: item.toolExposure && typeof item.toolExposure === "object" ? item.toolExposure : undefined,
            resources: Boolean(item.resources),
            error: typeof item.error === "string" ? item.error : undefined,
            oauthLikely: isOAuthLikely(entry),
          };
        });
      const status: McpStatus = {
        servers,
        errors: Array.isArray(parsed.errors) ? parsed.errors.map(String) : [],
        note: typeof parsed.note === "string" ? parsed.note : undefined,
        projectTrusted: paths.projectTrusted,
      };
      send({ type: "mcpStatus", status });
    } catch (error) {
      send({
        type: "mcpStatus",
        status: {
          servers: [],
          errors: [],
          projectTrusted: paths.projectTrusted,
          error: error instanceof Error ? error.message : String(error),
        },
      });
    }
  }

  private async applyMcpConfigChange(
    session: Session,
    send: (message: HostToChatMessage) => void,
    targetPath: string,
    server: string,
    patch: { enabled?: boolean; exposure?: McpExposure },
    options: { override?: boolean } = {},
  ): Promise<void> {
    if (!this.isAllowedMcpPath(session, targetPath)) {
      throw new Error("This MCP server is registered by an extension and cannot be edited in mcp.json.");
    }
    updateMcpServerConfig(targetPath, server, patch, options);
    send({ type: "toast", level: "info", message: "Reloading Pi to apply MCP configuration…" });
    await this.manager.restartSession(session.key);
    await this.sendMcpStatus(session, send);
  }

  private async resolveProvider(
    session: Session,
    requested?: string,
    title = "Pi Nook: Log in to a provider",
    placeHolder = "Choose the provider to log in to",
  ): Promise<string | undefined> {
    if (requested && requested.trim().length > 0) return requested.trim();
    const state = session.getState();
    if (state.model?.provider) return state.model.provider;
    const providers = [...new Set(state.models.map((model) => model.provider))];
    if (providers.length === 1) return providers[0];
    if (providers.length > 1) {
      return vscode.window.showQuickPick(providers, { title, placeHolder });
    }
    return undefined;
  }

  private async handleMessage(
    session: Session,
    record: PanelRecord,
    message: ChatToHostMessage,
    send: (message: HostToChatMessage) => void,
  ): Promise<void> {
    try {
      switch (message.type) {
        case "ready":
          // The webview just mounted: give it a full snapshot and reset the patch baseline.
          session.resyncForPanel();
          send({ type: "state", state: session.getState() });
          if (!record.ready) {
            record.ready = true;
            // Route Pi extension dialogs/notifications into this webview from now on.
            record.unregisterPresenter = this.uiRouter.registerPresenter(session.key, { post: send });
          }
          break;
        case "dialogResponse":
          this.uiRouter.handleResponse(session.key, message);
          break;
        case "prompt":
          await session.prompt(message.text, message.images);
          break;
        case "abort":
          await session.abort();
          break;
        case "clearQueue": {
          const texts = await session.clearQueue();
          if (texts.length > 0) send({ type: "editorText", text: texts.join("\n\n") });
          break;
        }
        case "newSession":
          await session.newSession();
          break;
        case "compact":
          await session.compact(message.instructions);
          break;
        case "setModel":
          await session.setModel(message.provider, message.id);
          break;
        case "setThinkingLevel":
          await session.setThinkingLevel(message.level);
          break;
        case "setAutoCompaction":
          await session.setAutoCompaction(message.enabled);
          break;
        case "setAutoRetry":
          await session.setAutoRetry(message.enabled);
          break;
        case "setSteeringMode":
          await session.setSteeringMode(message.mode);
          break;
        case "setFollowUpMode":
          await session.setFollowUpMode(message.mode);
          break;
        case "openSettingsFile":
          await this.openSettingsFile(session, message.target);
          break;
        case "requestMcp":
          await this.sendMcpStatus(session, send);
          break;
        case "mcpAction": {
          const command = `/mcp ${message.action}${message.server ? ` ${message.server}` : ""}`;
          await session.prompt(command);
          await this.sendMcpStatus(session, send);
          break;
        }
        case "mcpSetEnabled": {
          const targetPath = message.inProject ? session.getMcpConfigPaths().project : message.targetPath;
          await this.applyMcpConfigChange(session, send, targetPath, message.server, { enabled: message.enabled }, { override: Boolean(message.inProject) });
          break;
        }
        case "mcpSetExposure": {
          await this.applyMcpConfigChange(session, send, message.targetPath, message.server, { exposure: message.exposure });
          break;
        }
        case "openMcpFile": {
          const paths = session.getMcpConfigPaths();
          await this.openConfigFile(message.target === "user" ? paths.user : paths.project);
          break;
        }
        case "requestForkOptions": {
          const messages = await session.getForkMessages();
          send({ type: "forkOptions", messages });
          break;
        }
        case "fork": {
          const result = await session.fork(message.entryId);
          if (result.cancelled) send({ type: "toast", level: "info", message: "Fork was cancelled" });
          break;
        }
        case "clone": {
          const result = await session.clone();
          if (result.cancelled) send({ type: "toast", level: "info", message: "Clone was cancelled" });
          break;
        }
        case "rename":
          await session.rename(message.name);
          break;
        case "exportHtml": {
          const output = await session.exportHtml(message.path);
          const choice = await vscode.window.showInformationMessage(`Session exported to ${output}`, "Open");
          if (choice === "Open") await vscode.env.openExternal(vscode.Uri.file(output));
          break;
        }
        case "requestTree": {
          const result = await session.getTree();
          send({ type: "sessionTree", tree: result.tree, leafId: result.leafId });
          break;
        }
        case "completeFiles": {
          try {
            const items = await findFileCompletions(session.cwd, message.query);
            send({ type: "fileCompletions", requestId: message.requestId, query: message.query, start: message.start, items });
          } catch (error) {
            this.logger.error("File completion failed", error);
            send({ type: "fileCompletions", requestId: message.requestId, query: message.query, start: message.start, items: [] });
          }
          break;
        }
        case "trustWorkspace":
          await session.trustWorkspace();
          break;
        case "openDiff": {
          const exec = session.getState().tools[message.toolCallId];
          if (!exec) {
            send({ type: "toast", level: "warning", message: "No tool call found for this card." });
            break;
          }
          const snapshot = await session.getFileSnapshot(message.toolCallId);
          await openToolDiff(this.diffProvider, session.cwd, exec, snapshot);
          break;
        }
        case "login": {
          const provider = await this.resolveProvider(session, message.provider);
          if (!provider && message.provider === undefined) {
            const state = session.getState();
            const providers = [...new Set(state.models.map((model) => model.provider))];
            if (!state.model?.provider && providers.length > 1) break;
          }
          openLoginTerminal(provider);
          break;
        }
        case "logout": {
          const provider = await this.resolveProvider(session, message.provider, "Pi Nook: Log out of a provider", "Choose the provider to log out of");
          if (!provider && message.provider === undefined) {
            const state = session.getState();
            const providers = [...new Set(state.models.map((model) => model.provider))];
            if (!state.model?.provider && providers.length > 1) break;
          }
          openLogoutTerminal(provider);
          break;
        }
        case "reload":
          await this.manager.restartSession(session.key);
          break;
        case "showLogs":
          this.logger.show();
          break;
        case "openInTerminal":
          openPiTerminal(session.cwd);
          break;
        case "installPi":
          await vscode.commands.executeCommand("piNook.installPi");
          break;
        case "openLink": {
          if (/^https?:\/\//i.test(message.url)) {
            await vscode.env.openExternal(vscode.Uri.parse(message.url));
          } else {
            send({ type: "toast", level: "warning", message: `Blocked link: ${message.url}` });
          }
          break;
        }
        case "retry":
          await this.manager.restartSession(session.key);
          break;
        default:
          break;
      }
    } catch (error) {
      this.logger.error(`Chat message '${(message as { type?: string }).type}' failed`, error);
      send({
        type: "toast",
        level: "error",
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }
}
