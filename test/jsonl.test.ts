import test from "node:test";
import assert from "node:assert/strict";
import { createJsonlSplitter } from "../src/extension/pi/jsonl.ts";

test("splits records on LF only and strips CR", () => {
  const lines: string[] = [];
  const splitter = createJsonlSplitter((line) => lines.push(line));
  splitter.push('{"a":1}\r\n{"b":2}\n{"c":3}');
  assert.deepEqual(lines, ['{"a":1}', '{"b":2}']);
  splitter.push("\n");
  assert.deepEqual(lines, ['{"a":1}', '{"b":2}', '{"c":3}']);
});

test("does not split on U+2028 / U+2029 inside JSON strings", () => {
  const lines: string[] = [];
  const splitter = createJsonlSplitter((line) => lines.push(line));
  const payload = JSON.stringify({ text: "a\u2028b\u2029c" });
  splitter.push(payload + "\n");
  assert.equal(lines.length, 1);
  assert.equal(JSON.parse(lines[0]).text, "a\u2028b\u2029c");
});

test("handles multibyte UTF-8 split across chunks", () => {
  const lines: string[] = [];
  const splitter = createJsonlSplitter((line) => lines.push(line));
  const buffer = Buffer.from('{"text":"你好世界"}\n', "utf8");
  // Split in the middle of a multibyte sequence.
  splitter.push(buffer.subarray(0, 12));
  splitter.push(buffer.subarray(12));
  assert.equal(lines.length, 1);
  assert.equal(JSON.parse(lines[0]).text, "你好世界");
});

test("flush emits a trailing record without newline", () => {
  const lines: string[] = [];
  const splitter = createJsonlSplitter((line) => lines.push(line));
  splitter.push('{"a":1}');
  assert.equal(lines.length, 0);
  splitter.flush();
  assert.deepEqual(lines, ['{"a":1}']);
});

test("ignores empty lines", () => {
  const lines: string[] = [];
  const splitter = createJsonlSplitter((line) => lines.push(line));
  splitter.push("\n\n{\"a\":1}\n\n");
  assert.deepEqual(lines, ['{"a":1}']);
});
