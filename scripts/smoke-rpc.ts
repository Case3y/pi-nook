/**
 * Dev smoke test for the RPC client against the real Pi binary.
 * Usage: npx esbuild scripts/smoke-rpc.ts --bundle --platform=node --format=cjs --outfile=dist/smoke.cjs && node dist/smoke.cjs
 */
import { locatePi } from "../src/extension/pi/locator";
import { PiRpcClient } from "../src/extension/pi/rpcClient";
import * as os from "node:os";

async function main(): Promise<void> {
  const launch = await locatePi("");
  console.log("launch:", launch.command, launch.args.join(" "), "version:", launch.version);

  const client = new PiRpcClient();
  client.onStderr((chunk) => process.stderr.write(`[pi stderr] ${chunk}`));
  client.onEvent((event) => {
    if (event.type === "message_end") {
      console.log("event message_end:", event.message?.role, JSON.stringify(event.message?.content)?.slice(0, 120));
    } else if (event.type === "agent_settled") {
      console.log("event agent_settled", event);
    } else if (event.type === "extension_error") {
      console.log("event extension_error", event);
    }
  });

  await client.start(launch, ["--mode", "rpc", "--no-session"], os.tmpdir(), process.env);

  const state = await client.request<any>({ type: "get_state" });
  console.log("state:", JSON.stringify({ model: state?.model?.id, thinkingLevel: state?.thinkingLevel, isStreaming: state?.isStreaming, sessionId: state?.sessionId }));

  const models = await client.request<any>({ type: "get_available_models" });
  console.log("models:", Array.isArray(models?.models) ? models.models.length : 0);

  const commands = await client.request<any>({ type: "get_commands" });
  console.log("commands:", Array.isArray(commands?.commands) ? commands.commands.length : 0);

  const levels = await client.request<any>({ type: "get_available_thinking_levels" });
  console.log("thinking levels:", JSON.stringify(levels?.levels));

  if (process.env.PI_SMOKE_PROMPT === "1") {
    const settled = new Promise<void>((resolve) => {
      const off = client.onEvent((event) => {
        if (event.type === "agent_settled") {
          off();
          resolve();
        }
      });
    });
    const res = await client.request<any>({ type: "prompt", message: "Reply with exactly: pong" });
    console.log("prompt response:", JSON.stringify(res));
    await Promise.race([settled, new Promise((resolve) => setTimeout(resolve, 60_000))]);
    const messages = await client.request<any>({ type: "get_messages" });
    const last = messages?.messages?.[messages.messages.length - 1];
    console.log("last assistant:", JSON.stringify(last?.content)?.slice(0, 300));
  }

  await client.stop();
  console.log("stopped ok");
}

main().catch((error) => {
  console.error("smoke failed:", error);
  process.exitCode = 1;
});
