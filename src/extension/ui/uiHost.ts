import * as vscode from "vscode";

/** UI callbacks a Session needs for Pi extension dialogs. */
export interface UiHost {
  select(title: string, options: string[], timeoutMs?: number): Promise<string | undefined>;
  confirm(title: string, message?: string, timeoutMs?: number): Promise<boolean>;
  input(title: string, placeholder?: string, timeoutMs?: number): Promise<string | undefined>;
  editor(title: string, prefill?: string, timeoutMs?: number): Promise<string | undefined>;
  notify(level: "info" | "warning" | "error", message: string): void;
}

/**
 * Native VS Code fallback for Pi extension UI dialogs, used when no chat
 * panel is open for the session (the in-webview dialogs are the primary UI).
 */
export function createUiHost(): UiHost {
  return {
    select: async (title, options) => {
      const picked = await vscode.window.showQuickPick(options, {
        title,
        placeHolder: title,
        ignoreFocusOut: true,
      });
      return picked;
    },
    confirm: async (title, message) => {
      const answer = await vscode.window.showWarningMessage(
        title,
        { modal: true, detail: message },
        "Yes",
        "No",
      );
      return answer === "Yes";
    },
    input: async (title, placeholder) => {
      const value = await vscode.window.showInputBox({
        title,
        placeHolder: placeholder,
        ignoreFocusOut: true,
      });
      return value;
    },
    editor: async (title, prefill) => {
      // Fallback only; the webview dialog provides a multi-line editor.
      const value = await vscode.window.showInputBox({
        title,
        value: prefill ?? "",
        prompt: "Enter text (single line)",
        ignoreFocusOut: true,
      });
      return value;
    },
    notify: (level, message) => {
      if (level === "error") {
        void vscode.window.showErrorMessage(message);
      } else if (level === "warning") {
        void vscode.window.showWarningMessage(message);
      } else {
        void vscode.window.showInformationMessage(message);
      }
    },
  };
}
