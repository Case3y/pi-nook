/**
 * Dev probe for M5 against the real Pi binary:
 * incremental patches, session stats, and read-only session tree.
 *
 * Usage: npx esbuild scripts/probe-m5.ts --bundle --platform=node --format=cjs --outfile=dist/probe-m5.cjs && node dist/probe-m5.cjs
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { locatePi } from "../src/extension/pi/locator";
import { Session } from "../src/extension/pi/session";
import { UiRouter } from "../src/extension/ui/uiRouter";
import type { SessionState } from "../src/shared/protocol";

async function main(): Promise<void> {
  const launch = await locatePi("");
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "pi-m5-cwd-"));
  const sessionDir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-m5-sessions-"));
  fs.writeFileSync(path.join(cwd, "hello.txt"), "hello m5\n", "utf8");

  const logger = { info: () => {}, error: (...args: unknown[]) => console.error("[session error]", ...args), show: () => {}, dispose: () => {} };
  const router = new UiRouter({
    select: async () => undefined,
    confirm: async () => false,
    input: async () => undefined,
    editor: async () => undefined,
    notify: () => {},
  });
  const session = new Session({
    key: "m5",
    cwd,
    args: ["--session-dir", sessionDir],
    env: () => ({ ...process.env }),
    resolveLaunch: async () => launch,
    ui: router.createHost("m5"),
    streamingBehavior: () => "steer",
    logger: logger as any,
  });

  let fullStates = 0;
  let patches = 0;
  const changeKinds = new Set<string>();
  const metaKeys = new Set<string>();
  let lastState: SessionState | undefined;

  session.subscribe((update) => {
    if (update.kind === "state") {
      fullStates++;
      lastState = update.state;
    } else {
      patches++;
      for (const key of Object.keys(update.patch.meta ?? {})) metaKeys.add(key);
      for (const change of update.patch.changes ?? []) changeKinds.add(change.kind);
    }
  });

  const waitForState = (predicate: (state: SessionState) => boolean, timeoutMs = 30_000): Promise<SessionState> => {
    return new Promise<SessionState>((resolve, reject) => {
      const current = session.getState();
      if (predicate(current)) {
        resolve(current);
        return;
      }
      const timer = setTimeout(() => reject(new Error("Timed out waiting for state")), timeoutMs);
      const unsubscribe = session.subscribe((update) => {
        const state = update.kind === "state" ? update.state : session.getState();
        if (predicate(state)) {
          clearTimeout(timer);
          unsubscribe();
          resolve(state);
        }
      });
    });
  };

  try {
    await session.start();
    await waitForState((state) => state.status === "idle" || state.status === "error");
    if (session.getState().status !== "idle") throw new Error(`start failed: ${session.getState().error}`);

    // Wait for the first stats refresh from refreshFromPi.
    const started = await waitForState((state) => state.stats !== undefined || state.status === "error", 10_000);
    console.log("initial stats:", JSON.stringify(started.stats));

    const settled = new Promise<void>((resolve) => {
      const unsubscribe = session.subscribe((update) => {
        const state = update.kind === "state" ? update.state : session.getState();
        if (state.status === "idle" && state.messages.length > 0) {
          unsubscribe();
          resolve();
        }
      });
    });
    await session.prompt("Use the bash tool to run exactly: echo hi-m5. Then reply with the output only.");
    await Promise.race([settled, new Promise((_r, reject) => setTimeout(() => reject(new Error("timeout waiting for run")), 90_000))]);

    // Give the post-run stats refresh a moment.
    await new Promise((resolve) => setTimeout(resolve, 400));
    const state = session.getState();
    console.log("patch stats:", JSON.stringify({ fullStates, patches, changeKinds: [...changeKinds], metaKeys: [...metaKeys] }));
    console.log("final stats:", JSON.stringify(state.stats));

    if (fullStates < 1) throw new Error("expected at least one full state update");
    if (patches < 3) throw new Error(`expected incremental patches, got ${patches}`);
    if (!changeKinds.has("messageAdded") || !changeKinds.has("messageUpdated") || !changeKinds.has("toolUpdated")) {
      throw new Error(`missing change kinds: ${[...changeKinds].join(", ")}`);
    }
    if (!metaKeys.has("status") || !metaKeys.has("stats")) throw new Error(`missing meta keys: ${[...metaKeys].join(", ")}`);
    if (!state.stats || state.stats.tokens.total <= 0) throw new Error("expected token stats");
    if (!state.stats.contextWindow) throw new Error("expected context window in stats");

    const tree = await session.getTree();
    console.log("tree rows:", tree.tree.length, "leaf:", tree.leafId, "kinds:", [...new Set(tree.tree.map((row) => row.kind))].join(","));
    if (tree.tree.length === 0) throw new Error("expected session tree rows");
    if (!tree.tree.some((row) => row.kind === "user")) throw new Error("expected user row in tree");
    if (!tree.tree.some((row) => row.kind === "tool")) throw new Error("expected tool row in tree");
    if (!tree.tree.some((row) => row.isLeaf)) throw new Error("expected a leaf row in tree");

    console.log("M5 probe ok");
  } finally {
    await session.dispose();
    router.dispose();
    fs.rmSync(cwd, { recursive: true, force: true });
    fs.rmSync(sessionDir, { recursive: true, force: true });
  }
}

main().catch((error) => {
  console.error("probe failed:", error);
  process.exitCode = 1;
});
