import test from "node:test";
import assert from "node:assert/strict";
import { ConversationStore } from "../src/extension/store/conversationStore.ts";

test("streams assistant text and replaces it with the authoritative message", () => {
  const store = new ConversationStore();

  store.applyEvent({ type: "message_start", message: { role: "user", content: "Hi", timestamp: 1 } });
  store.applyEvent({ type: "message_start", message: { role: "assistant", content: [], timestamp: 2 } });

  store.applyEvent({
    type: "message_update",
    assistantMessageEvent: { type: "text_start", contentIndex: 0 },
  });
  store.applyEvent({
    type: "message_update",
    assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "Hel" },
  });
  store.applyEvent({
    type: "message_update",
    assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "lo" },
  });

  assert.equal(store.messages.length, 2);
  const streaming = store.messages[1];
  assert.equal(streaming.streaming, true);
  assert.deepEqual(streaming.content, [{ type: "text", text: "Hello" }]);

  store.applyEvent({
    type: "message_end",
    message: {
      role: "assistant",
      content: [{ type: "text", text: "Hello!" }],
      stopReason: "stop",
      model: "test-model",
      provider: "test",
      usage: { input: 1, output: 2, totalTokens: 3, cost: { total: 0.01 } },
    },
  });

  assert.equal(store.messages.length, 2);
  const final = store.messages[1];
  assert.equal(final.streaming, false);
  assert.equal(final.key, streaming.key);
  assert.deepEqual(final.content, [{ type: "text", text: "Hello!" }]);
  assert.equal(final.stopReason, "stop");
  assert.equal(final.usage?.cost, 0.01);
});

test("accumulates thinking and tool call blocks by contentIndex", () => {
  const store = new ConversationStore();
  store.applyEvent({ type: "message_start", message: { role: "assistant", content: [] } });

  store.applyEvent({
    type: "message_update",
    assistantMessageEvent: { type: "thinking_delta", contentIndex: 0, delta: "thinking..." },
  });
  store.applyEvent({
    type: "message_update",
    assistantMessageEvent: { type: "text_delta", contentIndex: 1, delta: "Answer" },
  });
  store.applyEvent({
    type: "message_update",
    assistantMessageEvent: { type: "toolcall_start", contentIndex: 2, id: "call_1", toolName: "read" },
  });
  store.applyEvent({
    type: "message_update",
    assistantMessageEvent: { type: "toolcall_end", contentIndex: 2, toolCall: { id: "call_1", name: "read", arguments: { path: "a.txt" } } },
  });

  const message = store.messages[0];
  assert.deepEqual(message.content, [
    { type: "thinking", thinking: "thinking..." },
    { type: "text", text: "Answer" },
    { type: "toolCall", id: "call_1", name: "read", arguments: { path: "a.txt" } },
  ]);
});

test("tracks tool execution lifecycle", () => {
  const store = new ConversationStore();
  store.applyEvent({ type: "tool_execution_start", toolCallId: "call_1", toolName: "bash", args: { command: "ls" } });
  assert.equal(store.tools.call_1.status, "running");

  store.applyEvent({
    type: "tool_execution_update",
    toolCallId: "call_1",
    toolName: "bash",
    partialResult: { content: [{ type: "text", text: "partial" }] },
  });
  assert.equal(store.tools.call_1.partialText, "partial");

  store.applyEvent({
    type: "tool_execution_end",
    toolCallId: "call_1",
    toolName: "bash",
    result: { content: [{ type: "text", text: "final" }] },
    isError: false,
    durationMs: 12,
  });
  assert.equal(store.tools.call_1.status, "done");
  assert.equal(store.tools.call_1.resultText, "final");
  assert.equal(store.tools.call_1.durationMs, 12);
});

test("tool_execution_end extracts edit diff details from result.details", () => {
  const store = new ConversationStore();
  store.applyEvent({ type: "tool_execution_start", toolCallId: "call_1", toolName: "edit", args: { path: "a.txt", edits: [{ oldText: "a", newText: "b" }] } });
  store.applyEvent({
    type: "tool_execution_end",
    toolCallId: "call_1",
    toolName: "edit",
    result: {
      content: [{ type: "text", text: "Successfully replaced 1 block(s) in a.txt." }],
      details: { diff: "+1 b\n-1 a", patch: "--- a.txt\n+++ a.txt", firstChangedLine: 1 },
    },
    isError: false,
    durationMs: 5,
  });
  assert.equal(store.tools.call_1.status, "done");
  assert.equal(store.tools.call_1.diff, "+1 b\n-1 a");
  assert.equal(store.tools.call_1.patch, "--- a.txt\n+++ a.txt");
  assert.equal(store.tools.call_1.firstChangedLine, 1);
});

test("loadMessages restores edit diff details from persisted toolResult messages", () => {
  const store = new ConversationStore();
  store.loadMessages([
    {
      role: "assistant",
      content: [{ type: "toolCall", id: "call_edit", name: "edit", arguments: { path: "a.txt", edits: [{ oldText: "a", newText: "b" }] } }],
      timestamp: 1,
    },
    {
      role: "toolResult",
      toolCallId: "call_edit",
      toolName: "edit",
      content: [{ type: "text", text: "Successfully replaced 1 block(s) in a.txt." }],
      details: { diff: "+1 b\n-1 a", patch: "patch", firstChangedLine: 1 },
      isError: false,
      timestamp: 2,
    },
  ]);
  assert.equal(store.tools.call_edit.status, "done");
  assert.equal(store.tools.call_edit.diff, "+1 b\n-1 a");
  assert.equal(store.tools.call_edit.patch, "patch");
  assert.deepEqual(store.tools.call_edit.args, { path: "a.txt", edits: [{ oldText: "a", newText: "b" }] });
});

test("applyEvent returns incremental store changes", () => {
  const store = new ConversationStore();

  const started = store.applyEvent({ type: "message_start", message: { role: "assistant", content: [] } });
  assert.equal(started.length, 1);
  assert.equal(started[0].kind, "messageAdded");

  const updated = store.applyEvent({
    type: "message_update",
    assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "hi" },
  });
  assert.equal(updated.length, 1);
  assert.equal(updated[0].kind, "messageUpdated");
  if (updated[0].kind === "messageUpdated") assert.equal(updated[0].message.key, store.messages[0].key);

  const tool = store.applyEvent({ type: "tool_execution_start", toolCallId: "c1", toolName: "bash", args: {} });
  assert.equal(tool.length, 1);
  assert.equal(tool[0].kind, "toolUpdated");

  const cleared = store.clearStreamingFlags();
  assert.equal(cleared.length, 1);
  assert.equal(cleared[0].kind, "messageUpdated");

  const reset = store.snapshotReset();
  assert.equal(reset.kind, "reset");
});

test("normalizes queue updates from strings and message objects", () => {
  const store = new ConversationStore();
  store.applyEvent({
    type: "queue_update",
    steering: ["first", { message: { content: [{ type: "text", text: "second" }] } }],
    followUp: [{ text: "later" }],
  });
  assert.deepEqual(store.queue, { steering: ["first", "second"], followUp: ["later"] });
});

test("loadMessages rebuilds tool executions from toolResult messages", () => {
  const store = new ConversationStore();
  store.loadMessages([
    {
      role: "assistant",
      content: [
        { type: "toolCall", id: "call_1", name: "bash", arguments: { command: "ls" } },
        { type: "toolCall", id: "call_2", name: "read", arguments: { path: "a.txt" } },
      ],
      timestamp: 1,
    },
    { role: "toolResult", toolCallId: "call_1", toolName: "bash", content: [{ type: "text", text: "file.txt\n" }], isError: false, timestamp: 2 },
    { role: "toolResult", toolCallId: "call_2", toolName: "read", content: [{ type: "text", text: "boom" }], isError: true, timestamp: 3 },
  ]);

  assert.equal(store.tools.call_1.status, "done");
  assert.equal(store.tools.call_1.resultText, "file.txt\n");
  assert.deepEqual(store.tools.call_1.args, { command: "ls" });
  assert.equal(store.tools.call_2.status, "error");
  assert.equal(store.tools.call_2.isError, true);
  assert.equal(store.tools.call_2.resultText, "boom");
});

test("loadMessages marks tool calls without results as finished instead of running", () => {
  const store = new ConversationStore();
  store.loadMessages([
    {
      role: "assistant",
      content: [{ type: "toolCall", id: "call_aborted", name: "bash", arguments: { command: "sleep 100" } }],
      timestamp: 1,
    },
  ]);
  assert.equal(store.tools.call_aborted.status, "done");
  assert.equal(store.tools.call_aborted.resultText, undefined);
});

test("loadMessages filters system messages and normalizes roles", () => {
  const store = new ConversationStore();
  store.loadMessages([
    { role: "system", content: "prompt" },
    { role: "user", content: "hi", timestamp: 1 },
    { role: "compactionSummary", summary: "summary" },
    { role: "weird", content: "?" },
  ]);
  assert.equal(store.messages.length, 3);
  assert.equal(store.messages[0].role, "user");
  assert.equal(store.messages[1].role, "compactionSummary");
  assert.equal(store.messages[1].summary, "summary");
  assert.equal(store.messages[2].role, "unknown");
});
