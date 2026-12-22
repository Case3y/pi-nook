import test from "node:test";
import assert from "node:assert/strict";
import { UiRouter, type ChatUiPresenter } from "../src/extension/ui/uiRouter.ts";
import type { UiHost } from "../src/extension/ui/uiHost.ts";
import type { HostToChatMessage, UiDialogRequest } from "../src/shared/protocol.ts";

function fakeNative(overrides: Partial<UiHost> = {}): UiHost & { notifications: string[] } {
  const notifications: string[] = [];
  return {
    notifications,
    select: async (_title, options) => options[1],
    confirm: async () => true,
    input: async () => "native-input",
    editor: async (_title, prefill) => `${prefill ?? ""}+native`,
    notify: (level, message) => notifications.push(`${level}:${message}`),
    ...overrides,
  };
}

function fakePresenter(): ChatUiPresenter & { messages: HostToChatMessage[]; lastDialog(): Extract<HostToChatMessage, { type: "dialog" }>["request"] | undefined } {
  const messages: HostToChatMessage[] = [];
  return {
    messages,
    post: (message) => messages.push(message),
    lastDialog() {
      for (let i = messages.length - 1; i >= 0; i--) {
        const message = messages[i];
        if (message.type === "dialog") return message.request;
      }
      return undefined;
    },
  };
}

test("falls back to native dialogs when no presenter is registered", async () => {
  const native = fakeNative();
  const router = new UiRouter(native);
  const host = router.createHost("s1");

  assert.equal(await host.select("Pick", ["A", "B"]), "B");
  assert.equal(await host.confirm("Sure?", "detail"), true);
  assert.equal(await host.input("Name"), "native-input");
  assert.equal(await host.editor("Edit", "pre"), "pre+native");

  host.notify("warning", "heads up");
  assert.deepEqual(native.notifications, ["warning:heads up"]);
});

test("routes select/confirm/input/editor dialogs to the webview presenter and resolves responses", async () => {
  const native = fakeNative();
  const router = new UiRouter(native);
  const presenter = fakePresenter();
  router.registerPresenter("s1", presenter);
  const host = router.createHost("s1");

  const selectPromise = host.select("Pick", ["A", "B"]);
  const selectDialog = presenter.lastDialog();
  assert.ok(selectDialog);
  assert.equal(selectDialog.kind, "select");
  assert.equal(selectDialog.title, "Pick");
  if (selectDialog.kind === "select") assert.deepEqual(selectDialog.options, ["A", "B"]);
  router.handleResponse("s1", { id: selectDialog.id, value: "A" });
  assert.equal(await selectPromise, "A");

  const confirmPromise = host.confirm("Delete?", "really");
  const confirmDialog = presenter.lastDialog();
  assert.ok(confirmDialog);
  assert.equal(confirmDialog.kind, "confirm");
  if (confirmDialog.kind === "confirm") assert.equal(confirmDialog.message, "really");
  router.handleResponse("s1", { id: confirmDialog.id, confirmed: true });
  assert.equal(await confirmPromise, true);

  const inputPromise = host.input("Name", "type here");
  const inputDialog = presenter.lastDialog();
  assert.ok(inputDialog);
  if (inputDialog.kind === "input") assert.equal(inputDialog.placeholder, "type here");
  router.handleResponse("s1", { id: inputDialog.id, value: "pi" });
  assert.equal(await inputPromise, "pi");

  const editorPromise = host.editor("Edit text", "line 1\nline 2");
  const editorDialog = presenter.lastDialog();
  assert.ok(editorDialog);
  assert.equal(editorDialog.kind, "editor");
  if (editorDialog.kind === "editor") assert.equal(editorDialog.prefill, "line 1\nline 2");
  router.handleResponse("s1", { id: editorDialog.id, value: "line 1\nline 2\nline 3" });
  assert.equal(await editorPromise, "line 1\nline 2\nline 3");
});

test("cancelled responses map to undefined for select/input/editor and false for confirm", async () => {
  const router = new UiRouter(fakeNative());
  const presenter = fakePresenter();
  router.registerPresenter("s1", presenter);
  const host = router.createHost("s1");

  const selectPromise = host.select("Pick", ["A"]);
  const selectDialog = presenter.lastDialog()!;
  router.handleResponse("s1", { id: selectDialog.id, cancelled: true });
  assert.equal(await selectPromise, undefined);

  const confirmPromise = host.confirm("Sure?");
  const confirmDialog = presenter.lastDialog()!;
  router.handleResponse("s1", { id: confirmDialog.id, cancelled: true });
  assert.equal(await confirmPromise, false);
});

test("closing a panel cancels its pending dialogs and unregisters the presenter", async () => {
  const router = new UiRouter(fakeNative());
  const presenter = fakePresenter();
  const unregister = router.registerPresenter("s1", presenter);
  const host = router.createHost("s1");

  const editorPromise = host.editor("Edit", "x");
  const dialog = presenter.lastDialog()!;
  router.cancelDialogsForSession("s1");
  assert.equal(await editorPromise, undefined);

  // Late response for the cancelled dialog is ignored.
  router.handleResponse("s1", { id: dialog.id, value: "too late" });

  unregister();
  // Presenter removed: next dialog goes to native UI.
  assert.equal(await host.input("Name"), "native-input");
});

test("notify goes to the webview toast when a presenter is registered", () => {
  const native = fakeNative();
  const router = new UiRouter(native);
  const presenter = fakePresenter();
  router.registerPresenter("s1", presenter);
  const host = router.createHost("s1");

  host.notify("error", "boom");
  assert.deepEqual(native.notifications, []);
  assert.deepEqual(presenter.messages, [{ type: "toast", level: "error", message: "boom" }]);
});

test("dialogs honor Pi's timeout by closing the webview dialog and resolving cancelled", async () => {
  const router = new UiRouter(fakeNative());
  const presenter = fakePresenter();
  router.registerPresenter("s1", presenter);
  const host = router.createHost("s1");

  const started = Date.now();
  const result = await host.input("Name", undefined, 20);
  assert.equal(result, undefined);
  assert.ok(Date.now() - started >= 200, "waited for timeout + grace period");

  const dialog = presenter.lastDialog() as UiDialogRequest;
  const closed = presenter.messages.find((message) => message.type === "dialogClose");
  assert.ok(closed && closed.type === "dialogClose" && closed.id === dialog.id);
});
