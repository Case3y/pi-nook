import type { HostToChatMessage, UiDialogRequest } from "../../shared/protocol";
import type { UiHost } from "./uiHost";

/**
 * Routes Pi extension UI dialogs/notifications to the chat webview of the
 * session when one is open and ready, falling back to native VS Code UI
 * otherwise (e.g. a session whose tab was closed but whose process is running).
 *
 * No vscode imports here (the native fallback is injected), so it is unit testable.
 */

export interface ChatUiPresenter {
  post(message: HostToChatMessage): void;
}

export interface DialogResult {
  value?: string;
  confirmed?: boolean;
  cancelled?: boolean;
}

export interface DialogResponse {
  id: string;
  value?: string;
  confirmed?: boolean;
  cancelled?: boolean;
}

interface PendingDialog {
  sessionKey: string;
  resolve: (result: DialogResult) => void;
  timer?: ReturnType<typeof setTimeout>;
}

export class UiRouter {
  private readonly presenters = new Map<string, ChatUiPresenter>();
  private readonly pending = new Map<string, PendingDialog>();
  private seq = 0;

  private readonly native: UiHost;

  constructor(native: UiHost) {
    this.native = native;
  }

  /** Register the webview presenter for a session; returns an unregister function. */
  registerPresenter(sessionKey: string, presenter: ChatUiPresenter): () => void {
    this.presenters.set(sessionKey, presenter);
    return () => {
      if (this.presenters.get(sessionKey) === presenter) this.presenters.delete(sessionKey);
    };
  }

  createHost(sessionKey: string): UiHost {
    return {
      select: (title, options, timeoutMs) =>
        this.requestDialog(sessionKey, { id: this.nextId(), kind: "select", title, options }, timeoutMs).then((result) =>
          result.cancelled ? undefined : result.value,
        ),
      confirm: (title, message, timeoutMs) =>
        this.requestDialog(sessionKey, { id: this.nextId(), kind: "confirm", title, message }, timeoutMs).then((result) =>
          result.cancelled ? false : Boolean(result.confirmed),
        ),
      input: (title, placeholder, timeoutMs) =>
        this.requestDialog(sessionKey, { id: this.nextId(), kind: "input", title, placeholder }, timeoutMs).then((result) =>
          result.cancelled ? undefined : result.value ?? "",
        ),
      editor: (title, prefill, timeoutMs) =>
        this.requestDialog(sessionKey, { id: this.nextId(), kind: "editor", title, prefill }, timeoutMs).then((result) =>
          result.cancelled ? undefined : result.value ?? "",
        ),
      notify: (level, message) => this.notify(sessionKey, level, message),
    };
  }

  /** Called by the chat panel when the webview sends a dialogResponse. */
  handleResponse(sessionKey: string, response: DialogResponse): void {
    const entry = this.pending.get(response.id);
    if (!entry) return;
    this.pending.delete(response.id);
    if (entry.timer) clearTimeout(entry.timer);
    if (entry.sessionKey !== sessionKey) {
      // A response from a different session's panel: treat as cancelled for the owner.
      entry.resolve({ cancelled: true });
      return;
    }
    entry.resolve({
      value: response.value,
      confirmed: response.confirmed,
      cancelled: Boolean(response.cancelled),
    });
  }

  /** Resolve all pending dialogs of a session as cancelled (e.g. its panel was closed). */
  cancelDialogsForSession(sessionKey: string): void {
    for (const [id, entry] of [...this.pending]) {
      if (entry.sessionKey !== sessionKey) continue;
      this.pending.delete(id);
      if (entry.timer) clearTimeout(entry.timer);
      entry.resolve({ cancelled: true });
    }
  }

  dispose(): void {
    for (const [id, entry] of [...this.pending]) {
      this.pending.delete(id);
      if (entry.timer) clearTimeout(entry.timer);
      entry.resolve({ cancelled: true });
    }
    this.presenters.clear();
  }

  private nextId(): string {
    return `ui${++this.seq}`;
  }

  private requestDialog(sessionKey: string, request: UiDialogRequest, timeoutMs?: number): Promise<DialogResult> {
    const presenter = this.presenters.get(sessionKey);
    if (!presenter) return this.nativeDialog(request);

    return new Promise<DialogResult>((resolve) => {
      const entry: PendingDialog = { sessionKey, resolve };
      if (typeof timeoutMs === "number" && timeoutMs > 0) {
        entry.timer = setTimeout(() => {
          if (!this.pending.has(request.id)) return;
          this.pending.delete(request.id);
          presenter.post({ type: "dialogClose", id: request.id });
          resolve({ cancelled: true });
        }, timeoutMs + 250);
      }
      this.pending.set(request.id, entry);
      presenter.post({ type: "dialog", request });
    });
  }

  private notify(sessionKey: string, level: "info" | "warning" | "error", message: string): void {
    const presenter = this.presenters.get(sessionKey);
    if (presenter) {
      presenter.post({ type: "toast", level, message });
    } else {
      this.native.notify(level, message);
    }
  }

  private nativeDialog(request: UiDialogRequest): Promise<DialogResult> {
    switch (request.kind) {
      case "select":
        return this.native
          .select(request.title, request.options)
          .then((value) => (value === undefined ? { cancelled: true } : { value }));
      case "confirm":
        return this.native.confirm(request.title, request.message).then((confirmed) => ({ confirmed }));
      case "input":
        return this.native
          .input(request.title, request.placeholder)
          .then((value) => (value === undefined ? { cancelled: true } : { value }));
      case "editor":
        return this.native
          .editor(request.title, request.prefill)
          .then((value) => (value === undefined ? { cancelled: true } : { value }));
    }
  }
}
