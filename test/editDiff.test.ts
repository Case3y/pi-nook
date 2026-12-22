import test from "node:test";
import assert from "node:assert/strict";
import { computeBeforeAfter, getEditOperations } from "../src/extension/pi/editDiff.ts";

test("getEditOperations handles current, single-object, JSON-string and legacy shapes", () => {
  assert.deepEqual(getEditOperations({ edits: [{ oldText: "a", newText: "b" }] }), [{ oldText: "a", newText: "b" }]);
  assert.deepEqual(getEditOperations({ edits: { oldText: "a", newText: "b" } }), [{ oldText: "a", newText: "b" }]);
  assert.deepEqual(getEditOperations({ edits: JSON.stringify([{ oldText: "a", newText: "b" }]) }), [{ oldText: "a", newText: "b" }]);
  assert.deepEqual(getEditOperations({ oldText: "a", newText: "b" }), [{ oldText: "a", newText: "b" }]);
  assert.deepEqual(getEditOperations({ edits: [] }), []);
});

test("computeBeforeAfter prefers the snapshot", () => {
  const result = computeBeforeAfter("edit", { path: "a.txt", edits: [{ oldText: "old", newText: "new" }] }, "new content", "old content");
  assert.deepEqual(result, { before: "old content", after: "new content" });
});

test("computeBeforeAfter reconstructs edit before-content by reverse-applying replacements", () => {
  const after = "line1\nchanged A\nline3\nchanged B\nline5";
  const args = {
    path: "a.txt",
    edits: [
      { oldText: "original A", newText: "changed A" },
      { oldText: "original B", newText: "changed B" },
    ],
  };
  const result = computeBeforeAfter("edit", args, after, undefined);
  assert.equal(result.before, "line1\noriginal A\nline3\noriginal B\nline5");
  assert.equal(result.after, after);
});

test("computeBeforeAfter handles CRLF files by normalizing when raw reverse fails", () => {
  const after = "head\r\nchanged1\r\nchanged2\r\ntail\r\n";
  const args = { path: "a.txt", edits: [{ oldText: "original1\noriginal2", newText: "changed1\nchanged2" }] };
  const result = computeBeforeAfter("edit", args, after, undefined);
  assert.equal(result.before, "head\noriginal1\noriginal2\ntail\n");
  assert.equal(result.after, "head\nchanged1\nchanged2\ntail\n");
});

test("computeBeforeAfter treats write without snapshot as a new file", () => {
  const result = computeBeforeAfter("write", { path: "new.txt", content: "hello" }, "hello", undefined);
  assert.deepEqual(result, { before: "", after: "hello" });
});

test("computeBeforeAfter falls back to identical sides when edits cannot be reversed", () => {
  const result = computeBeforeAfter("edit", { path: "a.txt", edits: [{ oldText: "x", newText: "not-there" }] }, "current", undefined);
  assert.deepEqual(result, { before: "current", after: "current" });
});
