/**
 * Probe raw RPC events for a bash tool call to inspect toolCallId correlation.
 * Usage: npx esbuild scripts/probe-tool-events.ts --bundle --platform=node --format=cjs --outfile=dist/probe.cjs && node dist/probe.cjs
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { locatePi } from "../src/extension/pi/locator";
import { PiRpcClient } from "../src/extension/pi/rpcClient";

async function main(): Promise<void> {
  const launch = await locatePi("");
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "pi-probe-"));
  const client = new PiRpcClient();
  client.onStderr((chunk) => process.stderr.write(`[stderr] ${chunk}`));
  client.onEvent((event) => {
    const brief: any = { type: event.type };
    if (event.type === "message_start" || event.type === "message_end") {
      const m = event.message;
      brief.role = m?.role;
      if (m?.role === "assistant") {
        brief.content = (m.content ?? []).map((b: any) => ({
          type: b.type,
          ...(b.type === "toolCall" ? { id: b.id, name: b.name } : {}),
          ...(b.type === "text" ? { text: String(b.text ?? "").slice(0, 40) } : {}),
        }));
      }
      if (m?.role === "toolResult") {
        brief.toolCallId = m.toolCallId;
        brief.toolName = m.toolName;
        brief.isError = m.isError;
        brief.text = JSON.stringify(m.content)?.slice(0, 120);
      }
    } else if (event.type === "message_update") {
      const u = event.assistantMessageEvent;
      brief.update = u?.type;
      brief.contentIndex = u?.contentIndex;
      if (u?.type === "toolcall_start") {
        brief.id = u.id;
        brief.toolName = u.toolName;
        brief.keys = Object.keys(u);
      }
      if (u?.type === "toolcall_end") {
        brief.toolCall = u.toolCall && { id: u.toolCall.id, name: u.toolCall.name };
      }
      if (u?.type === "toolcall_delta") brief.delta = String(u.delta ?? "").slice(0, 60);
    } else if (event.type.startsWith("tool_execution")) {
      brief.toolCallId = event.toolCallId;
      brief.toolName = event.toolName;
      brief.keys = Object.keys(event);
      if (event.type === "tool_execution_update") brief.partial = JSON.stringify(event.partialResult)?.slice(0, 120);
      if (event.type === "tool_execution_end") {
        brief.isError = event.isError;
        brief.durationMs = event.durationMs;
        brief.result = JSON.stringify(event.result)?.slice(0, 120);
      }
    } else if (event.type === "turn_end") {
      brief.toolResults = (event.toolResults ?? []).map((r: any) => ({ toolCallId: r.toolCallId, toolName: r.toolName }));
    } else if (event.type === "agent_settled") {
      brief.aborted = event.aborted;
    }
    console.log(JSON.stringify(brief));
  });

  await client.start(launch, ["--mode", "rpc", "--no-session"], cwd, process.env);
  const settled = new Promise<void>((resolve) => {
    const off = client.onEvent((event) => {
      if (event.type === "agent_settled") {
        off();
        resolve();
      }
    });
  });
  await client.request({ type: "prompt", message: "Use the bash tool to run exactly: echo hello-probe. Then reply with the output only." });
  await Promise.race([settled, new Promise((_r, reject) => setTimeout(() => reject(new Error("timeout")), 90_000))]);
  await client.stop();
  fs.rmSync(cwd, { recursive: true, force: true });
}

main().catch((error) => {
  console.error("probe failed:", error);
  process.exitCode = 1;
});
