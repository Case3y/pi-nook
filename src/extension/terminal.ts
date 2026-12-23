import * as vscode from "vscode";
import * as config from "./config";
import { PI_PACKAGE } from "./pi/locator";

/** Open the real Pi TUI in an integrated terminal (runs on the remote in remote windows). */
export function openPiTerminal(cwd?: string): void {
  const terminal = vscode.window.createTerminal({
    name: "Pi",
    cwd: cwd ?? config.defaultCwd(),
  });
  terminal.show();
  terminal.sendText("pi", true);
}

/** Install Pi into the current environment (the remote server/container when connected). */
export function installPi(): void {
  const terminal = vscode.window.createTerminal({ name: "Install Pi" });
  terminal.show();
  if (process.platform === "win32") {
    terminal.sendText(`npm install -g ${PI_PACKAGE}`, true);
  } else {
    terminal.sendText(`npm install -g ${PI_PACKAGE} || bun add -g ${PI_PACKAGE}`, true);
  }
  void vscode.window.showInformationMessage(
    "Installing Pi in the integrated terminal. When it finishes, click Retry in the Pi panel.",
  );
}

function quoteShellArg(value: string): string {
  return /^[A-Za-z0-9_./:@-]+$/.test(value) ? value : `'${value.replace(/'/g, `'\\''`)}'`;
}

/**
 * Start `pi auth login` in an integrated terminal (runs on the remote in remote windows).
 * Remote windows use --no-browser (device code) because a remote browser cannot open locally.
 */
export function openLoginTerminal(provider?: string): void {
  const terminal = vscode.window.createTerminal({ name: "Pi Login" });
  terminal.show();
  const noBrowser = vscode.env.remoteName ? " --no-browser" : "";
  if (provider && provider.trim().length > 0) {
    terminal.sendText(`pi auth login ${quoteShellArg(provider.trim())}${noBrowser}`, true);
  } else {
    // No provider known: prefill the command so the user only has to add the provider name.
    terminal.sendText(`pi auth login ${noBrowser}`, false);
  }
  void vscode.window.showInformationMessage(
    "Log in to Pi in the terminal, then click Retry (or reopen the session) in the Pi panel.",
  );
}

/** Start `pi auth logout` in an integrated terminal (runs on the remote in remote windows). */
export function openLogoutTerminal(provider?: string): void {
  const terminal = vscode.window.createTerminal({ name: "Pi Logout" });
  terminal.show();
  if (provider && provider.trim().length > 0) {
    terminal.sendText(`pi auth logout ${quoteShellArg(provider.trim())}`, true);
  } else {
    terminal.sendText("pi auth logout", false);
  }
}
