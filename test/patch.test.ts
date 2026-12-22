import test from "node:test";
import assert from "node:assert/strict";
import { applyStatePatch, computeStatePatch, isEmptyPatch } from "../src/shared/patch.ts";
import type { SessionState, UiMessage, UiToolExecution } from "../src/shared/protocol.ts";

function baseState(overrides: Partial<SessionState> = {}): SessionState {
  return {
    sessionKey: "s1",
    title: "Session",
    cwd: "/work",
    status: "idle",
    models: [],
    thinkingLevels: ["off", "high"],
    commands: [],
    messages: [],
    tools: {},
    queue: { steering: [], followUp: [] },
    widgets: { aboveEditor: [], belowEditor: [] },
    statuses: {},
    updatedAt: 1,
    ...overrides,
  };
}

function userMessage(key: string, text: string): UiMessage {
  return { key, role: "user", content: [{ type: "text", text }] };
}

test("computeStatePatch returns a full snapshot when there is no previous state", () => {
  const next = baseState();
  const result = computeStatePatch(undefined, next, []);
  assert.equal(result.full, true);
  assert.deepEqual(result.patch, {});
});

test("computeStatePatch emits only changed meta fields and null for cleared optionals", () => {
  const previous = baseState({ status: "streaming", error: "old error", title: "Before" });
  const next = baseState({ status: "idle", title: "After", updatedAt: 2 });
  const result = computeStatePatch(previous, next, []);
  assert.equal(result.full, false);
  assert.deepEqual(result.patch.meta, { status: "idle", error: null, title: "After", updatedAt: 2 });
});

test("computeStatePatch is empty when nothing changed and no store changes exist", () => {
  const state = baseState();
  const result = computeStatePatch(state, baseState(), []);
  assert.equal(result.full, false);
  assert.equal(isEmptyPatch(result.patch), true);
});

test("computeStatePatch includes store changes", () => {
  const changes = [{ kind: "messageAdded" as const, message: userMessage("m1", "hi") }];
  const result = computeStatePatch(baseState(), baseState(), changes);
  assert.deepEqual(result.patch.changes, changes);
  assert.equal(result.patch.meta, undefined);
});

test("applyStatePatch merges meta, clears null fields and applies message/tool changes", () => {
  const state = baseState({ error: "boom", messages: [userMessage("m1", "one")] });
  const tool: UiToolExecution = { toolCallId: "t1", toolName: "bash", status: "running" };
  const next = applyStatePatch(state, {
    meta: { status: "streaming", error: null, title: "New title" },
    changes: [
      { kind: "messageAdded", message: userMessage("m2", "two") },
      { kind: "toolUpdated", tool },
    ],
  });

  assert.equal(next.status, "streaming");
  assert.equal("error" in next, false);
  assert.equal(next.title, "New title");
  assert.equal(next.messages.length, 2);
  assert.equal(next.tools.t1.status, "running");
  // original state is not mutated
  assert.equal(state.messages.length, 1);
  assert.equal(state.status, "idle");
  assert.equal(state.tools.t1, undefined);
});

test("applyStatePatch updates messages by key and handles reset", () => {
  const state = baseState({ messages: [userMessage("m1", "old")], tools: { t1: { toolCallId: "t1", toolName: "bash", status: "running" } } });
  const updated = applyStatePatch(state, {
    changes: [{ kind: "messageUpdated", key: "m1", message: userMessage("m1", "new") }],
  });
  assert.equal(updated.messages.length, 1);
  assert.deepEqual(updated.messages[0].content, [{ type: "text", text: "new" }]);

  const reset = applyStatePatch(updated, {
    changes: [
      { kind: "reset", messages: [userMessage("m9", "fresh")], tools: {} },
      { kind: "messageAdded", message: userMessage("m10", "after reset") },
    ],
  });
  assert.deepEqual(
    reset.messages.map((message) => message.key),
    ["m9", "m10"],
  );
  assert.deepEqual(reset.tools, {});
});
