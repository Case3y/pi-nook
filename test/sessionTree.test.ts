import test from "node:test";
import assert from "node:assert/strict";
import { flattenSessionTree } from "../src/extension/pi/sessionTree.ts";

test("flattenSessionTree flattens depth-first and marks the active branch and leaf", () => {
  const tree = [
    {
      entry: { type: "message", id: "u1", parentId: null, message: { role: "user", content: "first question" } },
      children: [
        {
          entry: { type: "message", id: "a1", parentId: "u1", message: { role: "assistant", content: [{ type: "text", text: "first answer" }] } },
          children: [
            {
              entry: { type: "message", id: "u2", parentId: "a1", message: { role: "user", content: "follow up" } },
              children: [
                {
                  entry: { type: "message", id: "a2", parentId: "u2", message: { role: "assistant", content: [{ type: "text", text: "active leaf answer" }] } },
                  children: [],
                },
              ],
            },
            {
              entry: { type: "message", id: "u3", parentId: "a1", message: { role: "user", content: "abandoned branch" } },
              children: [],
            },
          ],
        },
      ],
    },
  ];

  const rows = flattenSessionTree(tree, "a2");
  assert.deepEqual(
    rows.map((row) => row.id),
    ["u1", "a1", "u2", "a2", "u3"],
  );
  const byId = Object.fromEntries(rows.map((row) => [row.id, row]));
  assert.equal(byId.u1.depth, 0);
  assert.equal(byId.a1.depth, 1);
  assert.equal(byId.u2.depth, 2);
  assert.equal(byId.a2.depth, 3);
  assert.equal(byId.u3.depth, 2);

  assert.equal(byId.a2.isLeaf, true);
  assert.equal(byId.u3.isLeaf, false);
  assert.equal(byId.u2.onActiveBranch, true);
  assert.equal(byId.u3.onActiveBranch, false);

  assert.equal(byId.u1.kind, "user");
  assert.equal(byId.a1.kind, "assistant");
  assert.equal(byId.u2.text, "follow up");
  assert.equal(byId.a2.text, "active leaf answer");
});

test("flattenSessionTree describes non-message entries and preserves labels", () => {
  const tree = [
    {
      entry: { type: "model_change", id: "m1", parentId: null, provider: "anthropic", modelId: "claude" },
      children: [
        {
          entry: { type: "compaction", id: "c1", parentId: "m1", tokensBefore: 50000, summary: "we discussed things" },
          label: "checkpoint",
          children: [
            {
              entry: { type: "message", id: "t1", parentId: "c1", message: { role: "toolResult", toolName: "bash", content: [{ type: "text", text: "output" }] } },
              children: [],
            },
          ],
        },
      ],
    },
  ];

  const rows = flattenSessionTree(tree, "t1");
  const byId = Object.fromEntries(rows.map((row) => [row.id, row]));
  assert.equal(byId.m1.kind, "modelChange");
  assert.match(byId.m1.text, /anthropic\/claude/);
  assert.equal(byId.c1.kind, "compaction");
  assert.match(byId.c1.text, /50000 tokens/);
  assert.equal(byId.c1.label, "checkpoint");
  assert.equal(byId.t1.kind, "tool");
  assert.match(byId.t1.text, /bash: output/);
});

test("flattenSessionTree handles empty/invalid input", () => {
  assert.deepEqual(flattenSessionTree(undefined, null), []);
  assert.deepEqual(flattenSessionTree([], "x"), []);
});
