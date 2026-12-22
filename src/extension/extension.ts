import * as fs from "node:fs";
import * as vscode from "vscode";
import * as config from "./config";
import { Logger } from "./logger";
import { SessionManager } from "./sessions/sessionManager";
import { installPi, openPiTerminal } from "./terminal";
import { DiffContentProvider } from "./ui/diff";
import { createUiHost } from "./ui/uiHost";
import { UiRouter } from "./ui/uiRouter";
import { ChatPanelManager } from "./view/chatPanel";
import { SessionsViewProvider } from "./view/sessionsView";

interface SavedSession {
  sessionFile: string;
  cwd: string;
}

const OPEN_SESSIONS_KEY = "piNook.openSessions";
const LEGACY_OPEN_SESSIONS_KEY = "pi.openSessions";

export function activate(context: vscode.ExtensionContext): void {
  const logger = new Logger("Pi Nook");
  const uiRouter = new UiRouter(createUiHost());
  const manager = new SessionManager(logger, uiRouter);
  const diffProvider = new DiffContentProvider();
  const panels = new ChatPanelManager(context, manager, logger, diffProvider, uiRouter);
  const sessionsView = new SessionsViewProvider(context, manager, panels, logger);

  // Persist which sessions have open tabs so they can be restored after a reload.
  let saveTimer: NodeJS.Timeout | undefined;
  let lastSavedSignature = "";
  const persistOpenSessions = (): void => {
    const saved: SavedSession[] = [];
    for (const file of panels.getOpenSessionFiles()) {
      if (!fs.existsSync(file)) continue;
      const session = manager.findBySessionFile(file);
      if (!session) continue;
      saved.push({ sessionFile: file, cwd: session.cwd });
    }
    const signature = JSON.stringify(saved);
    if (signature === lastSavedSignature) return;
    lastSavedSignature = signature;
    void context.workspaceState.update(OPEN_SESSIONS_KEY, saved);
  };
  const schedulePersist = (): void => {
    if (saveTimer) return;
    saveTimer = setTimeout(() => {
      saveTimer = undefined;
      persistOpenSessions();
    }, 500);
  };
  const managerSub = manager.onDidChange(() => schedulePersist());
  const panelSub = panels.onDidChange(() => schedulePersist());

  const restoreOpenSessions = async (): Promise<void> => {
    try {
      await manager.ensureLaunch();
    } catch {
      return; // Pi is not installed: nothing to restore into
    }
    const saved =
      context.workspaceState.get<SavedSession[]>(OPEN_SESSIONS_KEY) ??
      context.workspaceState.get<SavedSession[]>(LEGACY_OPEN_SESSIONS_KEY) ??
      [];
    const existing = new Set(
      manager
        .listSummaries()
        .map((summary) => summary.sessionFile)
        .filter((file): file is string => typeof file === "string"),
    );
    for (const entry of saved.slice(0, 10)) {
      if (!entry?.sessionFile || existing.has(entry.sessionFile)) continue;
      if (!fs.existsSync(entry.sessionFile)) continue;
      try {
        const cwd = entry.cwd && fs.existsSync(entry.cwd) ? entry.cwd : config.defaultCwd();
        const session = await manager.createSession({ cwd, resumeSessionFile: entry.sessionFile });
        panels.open(session, { preserveFocus: true });
        existing.add(entry.sessionFile);
      } catch (error) {
        logger.error(`Failed to restore session ${entry.sessionFile}`, error);
      }
    }
  };

  context.subscriptions.push(
    logger,
    uiRouter,
    diffProvider,
    sessionsView,
    panels,
    manager,
    managerSub,
    panelSub,
    { dispose: () => saveTimer && clearTimeout(saveTimer) },
    vscode.workspace.registerTextDocumentContentProvider(DiffContentProvider.scheme, diffProvider),
    vscode.window.registerWebviewViewProvider("piNook.sessionsView", sessionsView, {
      webviewOptions: { retainContextWhenHidden: true },
    }),
    vscode.commands.registerCommand("piNook.newSession", async () => {
      const cwd = await pickWorkspaceFolder();
      if (cwd === undefined) return;
      const session = await manager.createSession({ cwd });
      panels.open(session);
    }),
    vscode.commands.registerCommand("piNook.openInTerminal", () => {
      openPiTerminal();
    }),
    vscode.commands.registerCommand("piNook.installPi", () => {
      installPi();
    }),
    vscode.commands.registerCommand("piNook.refreshSessions", async () => {
      await manager.probePi(true);
    }),
    vscode.workspace.onDidChangeConfiguration((event) => {
      if (event.affectsConfiguration("piNook.piPath") || event.affectsConfiguration("piVscode.piPath")) {
        void manager.probePi(true);
      }
    }),
  );

  // Restore after activation so the extension host is fully ready.
  setTimeout(() => {
    void restoreOpenSessions();
  }, 300);
}

/** In multi-root workspaces, ask which folder a new session should run in. */
async function pickWorkspaceFolder(): Promise<string | undefined> {
  const folders = vscode.workspace.workspaceFolders ?? [];
  if (folders.length <= 1) {
    return folders[0]?.uri.fsPath ?? config.defaultCwd();
  }
  const picked = await vscode.window.showQuickPick(
    folders.map((folder) => ({ label: folder.name, description: folder.uri.fsPath, folder })),
    { title: "Pi Nook: New session folder", placeHolder: "Choose the workspace folder for this session" },
  );
  return picked?.folder.uri.fsPath;
}

export function deactivate(): void {
  // Disposables registered in activate() handle cleanup.
}
