/**
 * Regression probe: after resuming a session with --session, get_messages returns
 * messages only (no tool_execution_* events). ConversationStore.loadMessages must
 * rebuild tool executions from toolResult messages so cards don't stay "running".
 *
 * Usage: npx esbuild scripts/probe-resume-tools.ts --bundle --platform=node --format=cjs --outfile=dist/probe-resume.cjs && node dist/probe-resume.cjs
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { locatePi } from "../src/extension/pi/locator";
import { PiRpcClient, type RpcLaunch } from "../src/extension/pi/rpcClient";
import { ConversationStore } from "../src/extension/store/conversationStore";

async function startClient(launch: RpcLaunch, args: string[], cwd: string): Promise<PiRpcClient> {
  const client = new PiRpcClient();
  client.onStderr((chunk) => process.stderr.write(`[stderr] ${chunk}`));
  await client.start(launch, ["--mode", "rpc", ...args], cwd, process.env);
  return client;
}

async function promptAndWait(client: PiRpcClient, text: string): Promise<void> {
  const settled = new Promise<void>((resolve) => {
    const off = client.onEvent((event) => {
      if (event.type === "agent_settled") {
        off();
        resolve();
      }
    });
  });
  await client.request({ type: "prompt", message: text });
  await Promise.race([settled, new Promise((_r, reject) => setTimeout(() => reject(new Error("timeout")), 90_000))]);
}

async function main(): Promise<void> {
  const launch = await locatePi("");
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "pi-resume-cwd-"));
  const sessionDir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-resume-sessions-"));
  const baseArgs = ["--session-dir", sessionDir];

  let sessionFile = "";
  let client = await startClient(launch, baseArgs, cwd);
  try {
    await promptAndWait(client, "Use the bash tool to run exactly: echo hello-probe. Then reply with the output only.");
    const state = await client.request<any>({ type: "get_state" });
    sessionFile = state.sessionFile;
    console.log("live session file:", path.basename(sessionFile));
  } finally {
    await client.stop();
  }

  // Simulate reopening the session from History: --session <file>, then get_messages.
  client = await startClient(launch, [...baseArgs, "--session", sessionFile], cwd);
  try {
    const messages = await client.request<any>({ type: "get_messages" });
    const store = new ConversationStore();
    store.loadMessages(messages.messages ?? []);
    const execs = Object.values(store.tools);
    console.log("rebuilt tool executions:", JSON.stringify(execs.map((e) => ({ id: e.toolCallId, name: e.toolName, status: e.status, result: e.resultText }))));
    const bash = execs.find((e) => e.toolName === "bash");
    if (!bash) throw new Error("expected a reconstructed bash execution");
    if (bash.status !== "done") throw new Error(`expected bash status done, got ${bash.status}`);
    if (!bash.resultText?.includes("hello-probe")) throw new Error(`expected result text, got ${JSON.stringify(bash.resultText)}`);
    console.log("resume tool-state ok");
  } finally {
    await client.stop();
  }

  fs.rmSync(cwd, { recursive: true, force: true });
  fs.rmSync(sessionDir, { recursive: true, force: true });
}

main().catch((error) => {
  console.error("probe failed:", error);
  process.exitCode = 1;
});
