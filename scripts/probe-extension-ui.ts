/**
 * Dev probe for M3: real Pi extension UI requests routed through Session + UiRouter
 * to a fake webview presenter (mimicking the chat webview dialog protocol).
 *
 * Usage: npx esbuild scripts/probe-extension-ui.ts --bundle --platform=node --format=cjs --outfile=dist/probe-ui.cjs && node dist/probe-ui.cjs
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { locatePi } from "../src/extension/pi/locator";
import { Session } from "../src/extension/pi/session";
import { UiRouter, type ChatUiPresenter } from "../src/extension/ui/uiRouter";
import type { HostToChatMessage, SessionState } from "../src/shared/protocol";

const EXTENSION_SOURCE = `
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

export default function (pi: ExtensionAPI) {
  pi.on("session_start", async (_event, ctx) => {
    ctx.ui.setTitle("UI Probe");
    ctx.ui.setWidget("probe-widget", ["widget line 1", "widget line 2"]);
    ctx.ui.setStatus("probe", "ready");
  });
  pi.registerCommand("probe-input", {
    description: "input dialog",
    handler: async (_args, ctx) => {
      const value = await ctx.ui.input("Enter a value", "type...");
      ctx.ui.notify(value ? \`input:\${value}\` : "input-cancelled", "info");
    },
  });
  pi.registerCommand("probe-editor", {
    description: "editor dialog",
    handler: async (_args, ctx) => {
      const value = await ctx.ui.editor("Edit text", "Line 1\\nLine 2");
      ctx.ui.notify(value ? \`editor:\${value.replace(/\\n/g, "|")}\` : "editor-cancelled", "info");
    },
  });
  pi.registerCommand("probe-select", {
    description: "select dialog",
    handler: async (_args, ctx) => {
      const value = await ctx.ui.select("Pick one", ["Alpha", "Beta"]);
      ctx.ui.notify(value ? \`select:\${value}\` : "select-cancelled", "info");
    },
  });
  pi.registerCommand("probe-confirm", {
    description: "confirm dialog",
    handler: async (_args, ctx) => {
      const value = await ctx.ui.confirm("Proceed?", "details");
      ctx.ui.notify(value ? "confirm:yes" : "confirm:no", "info");
    },
  });
  pi.registerCommand("probe-prefill", {
    description: "set editor text",
    handler: async (_args, ctx) => {
      ctx.ui.setEditorText("prefilled by extension");
    },
  });
}
`;

async function main(): Promise<void> {
  const launch = await locatePi("");
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "pi-ui-cwd-"));
  const sessionDir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-ui-sessions-"));
  const extensionFile = path.join(cwd, "ui-probe-extension.ts");
  fs.writeFileSync(extensionFile, EXTENSION_SOURCE, "utf8");

  const toasts: { level: string; message: string }[] = [];
  const dialogs: any[] = [];
  const editorTexts: string[] = [];
  const toastWaiters: { predicate: (toast: { level: string; message: string }) => boolean; resolve: () => void }[] = [];
  let respondToDialogs = true;
  let cancelNext = false;

  const logger = { info: () => {}, error: (...args: unknown[]) => console.error("[session error]", ...args), show: () => {}, dispose: () => {} };
  const router = new UiRouter({
    select: async () => undefined,
    confirm: async () => false,
    input: async () => undefined,
    editor: async () => undefined,
    notify: (level, message) => toasts.push({ level, message }),
  });

  const session = new Session({
    key: "probe",
    cwd,
    args: ["--session-dir", sessionDir, "-e", extensionFile],
    env: () => ({ ...process.env }),
    resolveLaunch: async () => launch,
    ui: router.createHost("probe"),
    streamingBehavior: () => "steer",
    logger: logger as any,
  });

  const presenter: ChatUiPresenter = {
    post(message: HostToChatMessage) {
      if (message.type === "toast") {
        toasts.push({ level: message.level, message: message.message });
        for (const waiter of [...toastWaiters]) {
          if (waiter.predicate(message)) {
            toastWaiters.splice(toastWaiters.indexOf(waiter), 1);
            waiter.resolve();
          }
        }
      } else if (message.type === "dialog") {
        dialogs.push(message.request);
        if (!respondToDialogs) return;
        const request = message.request;
        const cancelled = cancelNext;
        cancelNext = false;
        setTimeout(() => {
          if (cancelled) {
            router.handleResponse("probe", { id: request.id, cancelled: true });
          } else if (request.kind === "input") {
            router.handleResponse("probe", { id: request.id, value: "hello from webview" });
          } else if (request.kind === "editor") {
            router.handleResponse("probe", { id: request.id, value: "line A\nline B" });
          } else if (request.kind === "select") {
            router.handleResponse("probe", { id: request.id, value: request.options[1] });
          } else if (request.kind === "confirm") {
            router.handleResponse("probe", { id: request.id, confirmed: true });
          }
        }, 10);
      }
    },
  };
  router.registerPresenter("probe", presenter);
  session.onEditorText((text) => editorTexts.push(text));

  const waitForToast = (expected: string, timeoutMs = 15_000): Promise<void> => {
    if (toasts.some((toast) => toast.message === expected)) return Promise.resolve();
    return new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`Timed out waiting for toast "${expected}". Got: ${JSON.stringify(toasts)}`)), timeoutMs);
      toastWaiters.push({
        predicate: (toast) => toast.message === expected,
        resolve: () => {
          clearTimeout(timer);
          resolve();
        },
      });
    });
  };

  const waitForState = (predicate: (state: SessionState) => boolean, timeoutMs = 15_000): Promise<SessionState> => {
    return new Promise<SessionState>((resolve, reject) => {
      const current = session.getState();
      if (predicate(current)) {
        resolve(current);
        return;
      }
      const timer = setTimeout(() => reject(new Error("Timed out waiting for session state")), timeoutMs);
      const unsubscribe = session.subscribe((state) => {
        if (predicate(state)) {
          clearTimeout(timer);
          unsubscribe();
          resolve(state);
        }
      });
    });
  };

  try {
    await session.start();
    const started = await waitForState((state) => state.status === "idle" || state.status === "error");
    if (started.status !== "idle") throw new Error(`Session failed: ${started.error}`);
    console.log("session started; title:", started.title, "| widgets:", JSON.stringify(started.widgets), "| statuses:", JSON.stringify(started.statuses));
    if (started.widgets.aboveEditor.length === 0) throw new Error("expected widget from extension");
    if (started.statuses.probe !== "ready") throw new Error("expected status from extension");

    await session.prompt("/probe-input");
    await waitForToast("input:hello from webview");
    console.log("input dialog ok");

    await session.prompt("/probe-editor");
    await waitForToast("editor:line A|line B");
    console.log("multi-line editor dialog ok");

    await session.prompt("/probe-select");
    await waitForToast("select:Beta");
    console.log("select dialog ok");

    await session.prompt("/probe-confirm");
    await waitForToast("confirm:yes");
    console.log("confirm dialog ok");

    cancelNext = true;
    await session.prompt("/probe-input");
    await waitForToast("input-cancelled");
    console.log("cancelled dialog ok");

    await session.prompt("/probe-prefill");
    await new Promise((resolve) => setTimeout(resolve, 300));
    if (!editorTexts.includes("prefilled by extension")) throw new Error(`expected editor text, got ${JSON.stringify(editorTexts)}`);
    console.log("set_editor_text ok");

    console.log("dialogs received:", dialogs.map((d) => `${d.kind}:${d.title}`).join(", "));
    console.log("M3 extension UI probe ok");
  } finally {
    await session.dispose();
    router.dispose();
    fs.rmSync(cwd, { recursive: true, force: true });
    fs.rmSync(sessionDir, { recursive: true, force: true });
  }
}

main().catch((error) => {
  console.error("probe failed:", error);
  process.exitCode = 1;
});
