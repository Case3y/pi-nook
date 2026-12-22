/**
 * Dev probe for M4: real Pi edit tool -> tool_execution_end result.details.diff,
 * ConversationStore diff extraction, and before-content reconstruction.
 *
 * Usage: npx esbuild scripts/probe-edit-diff.ts --bundle --platform=node --format=cjs --outfile=dist/probe-edit.cjs && node dist/probe-edit.cjs
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { locatePi } from "../src/extension/pi/locator";
import { PiRpcClient } from "../src/extension/pi/rpcClient";
import { computeBeforeAfter } from "../src/extension/pi/editDiff";
import { ConversationStore } from "../src/extension/store/conversationStore";

async function main(): Promise<void> {
  const launch = await locatePi("");
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "pi-edit-cwd-"));
  const sessionDir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-edit-sessions-"));
  const file = path.join(cwd, "sample.txt");
  const original = "line one\nline two\nline three\n";
  fs.writeFileSync(file, original, "utf8");

  const client = new PiRpcClient();
  client.onStderr((chunk) => process.stderr.write(`[stderr] ${chunk}`));
  const store = new ConversationStore();
  let editDetails: any;
  let editArgs: any;
  client.onEvent((event) => {
    store.applyEvent(event);
    if (event.type === "tool_execution_start" && event.toolName === "edit") editArgs = event.args;
    if (event.type === "tool_execution_end" && event.toolName === "edit") editDetails = event.result?.details;
  });

  await client.start(launch, ["--mode", "rpc", "--session-dir", sessionDir], cwd, process.env);
  const settled = new Promise<void>((resolve) => {
    const off = client.onEvent((event) => {
      if (event.type === "agent_settled") {
        off();
        resolve();
      }
    });
  });
  await client.request({
    type: "prompt",
    message: "Use the edit tool to replace 'line two' with 'line 2 changed' in sample.txt. Do not use bash. Then reply with one word: done.",
  });
  await Promise.race([settled, new Promise((_r, reject) => setTimeout(() => reject(new Error("timeout")), 90_000))]);

  const after = fs.readFileSync(file, "utf8");
  console.log("file after edit:", JSON.stringify(after));
  console.log("edit args:", JSON.stringify(editArgs));
  console.log("result.details:", JSON.stringify(editDetails));
  const exec = Object.values(store.tools).find((tool) => tool.toolName === "edit");
  console.log("store edit exec:", JSON.stringify({ status: exec?.status, hasDiff: Boolean(exec?.diff), firstChangedLine: exec?.firstChangedLine }));

  if (!editDetails?.diff) throw new Error("expected result.details.diff");
  if (!exec?.diff) throw new Error("expected ConversationStore to capture diff");
  const { before, after: reconstructedAfter } = computeBeforeAfter("edit", editArgs, after, undefined);
  console.log("reconstructed before:", JSON.stringify(before));
  if (before !== original) throw new Error(`before mismatch: ${JSON.stringify(before)}`);
  if (reconstructedAfter !== after) throw new Error("after mismatch");
  console.log("edit diff probe ok");

  await client.stop();
  fs.rmSync(cwd, { recursive: true, force: true });
  fs.rmSync(sessionDir, { recursive: true, force: true });
}

main().catch((error) => {
  console.error("probe failed:", error);
  process.exitCode = 1;
});
