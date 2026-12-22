import * as vscode from "vscode";

const SECTION = "piNook";
const LEGACY_SECTION = "piVscode";

/**
 * Read a Pi Nook setting, falling back to the legacy `piVscode.*` key when the
 * new key has no explicit value (keeps existing user/workspace settings working).
 */
function getSetting<T>(key: string, fallback: T): T {
  const config = vscode.workspace.getConfiguration(SECTION);
  const inspected = config.inspect<T>(key);
  const explicitlySet =
    inspected !== undefined &&
    (inspected.globalValue !== undefined ||
      inspected.workspaceValue !== undefined ||
      inspected.workspaceFolderValue !== undefined);
  if (explicitlySet) return config.get<T>(key, fallback);
  return vscode.workspace.getConfiguration(LEGACY_SECTION).get<T>(key, fallback);
}

export function piPathSetting(): string {
  return getSetting<string>("piPath", "");
}

export function extraArgs(): string[] {
  return getSetting<string[]>("args", []);
}

export function extraEnv(): Record<string, string> {
  return getSetting<Record<string, string>>("env", {});
}

export function streamingBehavior(): "steer" | "followUp" {
  return getSetting<"steer" | "followUp">("streamingBehavior", "steer");
}

export function autoApproveProject(): boolean {
  return getSetting<boolean>("autoApproveProject", false);
}

export function defaultCwd(): string {
  const folders = vscode.workspace.workspaceFolders;
  if (folders && folders.length > 0) {
    return folders[0].uri.fsPath;
  }
  return process.env.HOME || process.env.USERPROFILE || process.cwd();
}
