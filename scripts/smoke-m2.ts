/**
 * Dev smoke test for M2 features against the real Pi binary:
 * history file parsing, fork, clone, rename, export_html, and --session resume.
 *
 * Usage:
 *   npx esbuild scripts/smoke-m2.ts --bundle --platform=node --format=cjs --outfile=dist/smoke-m2.cjs
 *   node dist/smoke-m2.cjs
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { locatePi } from "../src/extension/pi/locator";
import { PiRpcClient, type RpcLaunch } from "../src/extension/pi/rpcClient";
import { listSessionFiles, readSessionSummary } from "../src/extension/pi/sessionStore";

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(`Assertion failed: ${message}`);
}

async function startClient(launch: RpcLaunch, args: string[], cwd: string): Promise<PiRpcClient> {
  const client = new PiRpcClient();
  client.onStderr((chunk) => process.stderr.write(`[pi stderr] ${chunk}`));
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
  const response = await client.request<any>({ type: "prompt", message: text });
  console.log("  prompt:", JSON.stringify(response));
  await Promise.race([settled, new Promise((_, reject) => setTimeout(() => reject(new Error("timeout waiting for agent_settled")), 90_000))]);
}

async function main(): Promise<void> {
  const launch = await locatePi("");
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "pi-m2-cwd-"));
  const sessionDir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-m2-sessions-"));
  const args = ["--session-dir", sessionDir];
  console.log("launch:", launch.command, launch.version, "| cwd:", cwd, "| sessionDir:", sessionDir);

  let resumedFile = "";
  let client = await startClient(launch, args, cwd);
  try {
    const state = await client.request<any>({ type: "get_state" });
    const originalFile = state.sessionFile as string;
    assert(originalFile, "session file path returned");
    console.log("  original session:", path.basename(originalFile));

    await promptAndWait(client, "Reply with exactly: pong");
    assert(fs.existsSync(originalFile), "session file exists after the first prompt");

    // Rename
    await client.request({ type: "set_session_name", name: "Smoke Session" });
    const named = await client.request<any>({ type: "get_state" });
    assert(named.sessionName === "Smoke Session", `session name applied (got ${named.sessionName})`);
    console.log("  renamed ok");

    // Fork from the first user message
    const forkMessages = await client.request<any>({ type: "get_fork_messages" });
    const options = forkMessages?.messages ?? [];
    console.log("  fork options:", options.length, JSON.stringify(options[0]?.text));
    assert(options.length >= 1, "get_fork_messages returns a user message");
    const forkResponse = await client.request<any>({ type: "fork", entryId: options[0].entryId });
    assert(forkResponse.cancelled !== true, "fork not cancelled");
    const afterFork = await client.request<any>({ type: "get_state" });
    const forkFile = afterFork.sessionFile as string;
    assert(forkFile !== originalFile, "fork created a new session file");
    const forkMsgs = await client.request<any>({ type: "get_messages" });
    console.log("  fork ok ->", path.basename(forkFile), "messages:", forkMsgs.messages?.length, "name:", afterFork.sessionName);

    // A freshly forked session is not saved until a message is sent; Pi requires that before cloning.
    await promptAndWait(client, "Reply with exactly: pong");

    // Clone
    const cloneResponse = await client.request<any>({ type: "clone" });
    assert(cloneResponse.cancelled !== true, "clone not cancelled");
    const afterClone = await client.request<any>({ type: "get_state" });
    const cloneFile = afterClone.sessionFile as string;
    assert(cloneFile !== forkFile, "clone created a new session file");
    const cloneMsgs = await client.request<any>({ type: "get_messages" });
    console.log("  clone ok ->", path.basename(cloneFile), "messages:", cloneMsgs.messages?.length, "name:", afterClone.sessionName);
    assert((cloneMsgs.messages?.length ?? 0) >= 1, "clone has messages");

    // Export HTML
    const exported = await client.request<any>({ type: "export_html" });
    const exportedPath = path.isAbsolute(exported?.path ?? "") ? exported.path : path.resolve(cwd, exported?.path ?? "");
    assert(typeof exported?.path === "string" && fs.existsSync(exportedPath), `export_html wrote a file (${exportedPath})`);
    console.log("  export_html ok ->", path.basename(exportedPath));

    resumedFile = cloneFile;
  } finally {
    await client.stop();
  }

  // History listing from disk
  const listed = await listSessionFiles(cwd, args, {});
  console.log(
    "  history:",
    listed.map((info) => `${path.basename(info.path)} [${info.messageCount} msgs] "${info.title}"`),
  );
  assert(listed.length >= 3, "history lists original + fork + clone");
  const summary = await readSessionSummary(resumedFile);
  assert(summary && summary.messageCount >= 1, "summary parses cloned session");

  // Resume via --session
  client = await startClient(launch, [...args, "--session", resumedFile], cwd);
  try {
    const state = await client.request<any>({ type: "get_state" });
    const messages = await client.request<any>({ type: "get_messages" });
    console.log("  resumed:", path.basename(state.sessionFile), "messages:", messages.messages?.length, "name:", state.sessionName);
    assert((messages.messages?.length ?? 0) >= 1, "resumed session has messages");
    assert(path.resolve(state.sessionFile).toLowerCase() === path.resolve(resumedFile).toLowerCase() || process.platform !== "win32", "resumed same file");
  } finally {
    await client.stop();
  }

  fs.rmSync(cwd, { recursive: true, force: true });
  fs.rmSync(sessionDir, { recursive: true, force: true });
  console.log("M2 smoke ok");
}

main().catch((error) => {
  console.error("M2 smoke failed:", error);
  process.exitCode = 1;
});
