import test from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import {
  encodeCwd,
  getFlagValue,
  listAllSessionFiles,
  listSessionFiles,
  readSessionSummary,
  resolveAgentDir,
  resolveSessionLocation,
} from "../src/extension/pi/sessionStore.ts";

function tempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test("getFlagValue supports separate and = forms", () => {
  assert.equal(getFlagValue(["--session-dir", "/tmp/x"], "--session-dir"), "/tmp/x");
  assert.equal(getFlagValue(["--session-dir=/tmp/x"], "--session-dir"), "/tmp/x");
  assert.equal(getFlagValue(["--session-dir"], "--session-dir"), undefined);
  assert.equal(getFlagValue(["--other", "--session-dir", "/tmp/x"], "--session-dir"), "/tmp/x");
});

test("encodeCwd matches Pi's session folder naming", () => {
  const cwd = process.platform === "win32" ? "C:\\Users\\developer\\proj" : "/home/developer/proj";
  const encoded = encodeCwd(cwd);
  if (process.platform === "win32") {
    assert.equal(encoded, "--C--Users-developer-proj--");
  } else {
    assert.equal(encoded, "--home-developer-proj--");
  }
});

test("resolveAgentDir respects --agent-dir then PI_CODING_AGENT_DIR then default", () => {
  const cwd = tempDir("pi-agent-");
  try {
    const fromArg = resolveAgentDir(cwd, ["--agent-dir", "custom-agent"], {});
    assert.equal(fromArg, path.join(cwd, "custom-agent"));

    const fromEnv = resolveAgentDir(cwd, [], { PI_CODING_AGENT_DIR: "env-agent" });
    assert.equal(fromEnv, path.join(cwd, "env-agent"));

    const fallback = resolveAgentDir(cwd, [], {});
    assert.equal(fallback, path.join(os.homedir(), ".pi", "agent"));
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});

test("resolveSessionLocation: default grouped layout, custom dirs flat", () => {
  const cwd = tempDir("pi-loc-");
  try {
    const defaults = resolveSessionLocation(cwd, [], {});
    assert.equal(defaults.flat, false);
    assert.equal(defaults.dir, path.join(os.homedir(), ".pi", "agent", "sessions", encodeCwd(cwd)));

    const viaArg = resolveSessionLocation(cwd, ["--session-dir", "sessions-here"], {});
    assert.equal(viaArg.flat, true);
    assert.equal(viaArg.dir, path.join(cwd, "sessions-here"));

    const viaEnv = resolveSessionLocation(cwd, [], { PI_CODING_AGENT_SESSION_DIR: path.join(cwd, "env-sessions") });
    assert.equal(viaEnv.flat, true);
    assert.equal(viaEnv.dir, path.join(cwd, "env-sessions"));

    // sessionDir from project .pi/settings.json
    fs.mkdirSync(path.join(cwd, ".pi"), { recursive: true });
    fs.writeFileSync(path.join(cwd, ".pi", "settings.json"), JSON.stringify({ sessionDir: "proj-sessions" }));
    const viaSettings = resolveSessionLocation(cwd, [], {});
    assert.equal(viaSettings.flat, true);
    assert.equal(viaSettings.dir, path.join(cwd, "proj-sessions"));
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});

test("readSessionSummary parses header, name, first user message and counts messages", async () => {
  const dir = tempDir("pi-sess-");
  try {
    const file = path.join(dir, "2024-01-01T00-00-00-000Z_abc.jsonl");
    const lines = [
      { type: "session", version: 3, id: "abc", timestamp: "2024-01-01T00:00:00.000Z", cwd: "/project" },
      { type: "model_change", id: "m1", parentId: null, provider: "p", modelId: "m" },
      {
        type: "message",
        id: "m2",
        parentId: "m1",
        timestamp: "2024-01-01T00:00:01.000Z",
        message: { role: "system", content: "", sections: {} },
      },
      {
        type: "message",
        id: "m3",
        parentId: "m2",
        timestamp: "2024-01-01T00:00:02.000Z",
        message: { role: "user", content: "Fix the login bug please", timestamp: 1 },
      },
      {
        type: "message",
        id: "m4",
        parentId: "m3",
        timestamp: "2024-01-01T00:00:03.000Z",
        message: { role: "assistant", content: [{ type: "text", text: "Sure" }], timestamp: 2 },
      },
    ];
    fs.writeFileSync(file, lines.map((line) => JSON.stringify(line)).join("\n") + "\n");

    const summary = await readSessionSummary(file);
    assert.ok(summary);
    assert.equal(summary.id, "abc");
    assert.equal(summary.cwd, "/project");
    assert.equal(summary.title, "Fix the login bug please");
    assert.equal(summary.messageCount, 2);
    assert.equal(summary.createdAt, "2024-01-01T00:00:00.000Z");

    // session_info overrides the derived title.
    fs.appendFileSync(
      file,
      JSON.stringify({ type: "session_info", id: "m5", parentId: "m4", timestamp: "2024-01-01T00:00:04.000Z", name: "Login refactor" }) + "\n",
    );
    fs.utimesSync(file, new Date(2030, 0, 1), new Date(2030, 0, 1));
    const renamed = await readSessionSummary(file);
    assert.ok(renamed);
    assert.equal(renamed.name, "Login refactor");
    assert.equal(renamed.title, "Login refactor");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("listSessionFiles returns only matching cwd in flat dirs, newest first", async () => {
  const cwd = tempDir("pi-cwd-");
  const sessionsDir = tempDir("pi-flat-");
  try {
    const write = (name: string, cwdValue: string, text: string, mtime: Date) => {
      const file = path.join(sessionsDir, name);
      const lines = [
        { type: "session", version: 3, id: name, timestamp: mtime.toISOString(), cwd: cwdValue },
        { type: "message", id: "a", parentId: null, timestamp: mtime.toISOString(), message: { role: "user", content: text, timestamp: 1 } },
      ];
      fs.writeFileSync(file, lines.map((line) => JSON.stringify(line)).join("\n") + "\n");
      fs.utimesSync(file, mtime, mtime);
      return file;
    };

    const older = write("old.jsonl", cwd, "older session", new Date(2024, 0, 1));
    const newer = write("new.jsonl", cwd, "newer session", new Date(2024, 6, 1));
    write("other.jsonl", path.join(os.tmpdir(), "some-other-project"), "other cwd", new Date(2024, 8, 1));

    const listed = await listSessionFiles(cwd, ["--session-dir", sessionsDir], {});
    assert.deepEqual(
      listed.map((info) => info.path),
      [newer, older],
    );
    assert.equal(listed[0].title, "newer session");
    assert.equal(listed[1].title, "older session");
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
    fs.rmSync(sessionsDir, { recursive: true, force: true });
  }
});

test("listSessionFiles returns [] for a missing directory", async () => {
  const cwd = tempDir("pi-missing-");
  try {
    const listed = await listSessionFiles(cwd, ["--session-dir", path.join(cwd, "nope")], {});
    assert.deepEqual(listed, []);
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});

test("listAllSessionFiles scans every workspace folder under the sessions root", async () => {
  const agentDir = tempDir("pi-agent-all-");
  try {
    const write = (cwdValue: string, id: string, text: string, mtime: Date) => {
      const dir = path.join(agentDir, "sessions", encodeCwd(cwdValue));
      fs.mkdirSync(dir, { recursive: true });
      const file = path.join(dir, `${id}.jsonl`);
      const lines = [
        { type: "session", version: 3, id, timestamp: mtime.toISOString(), cwd: cwdValue },
        { type: "message", id: "a", parentId: null, timestamp: mtime.toISOString(), message: { role: "user", content: text, timestamp: 1 } },
      ];
      fs.writeFileSync(file, lines.map((line) => JSON.stringify(line)).join("\n") + "\n");
      fs.utimesSync(file, mtime, mtime);
      return file;
    };

    const cwdA = process.platform === "win32" ? "C:\\work\\a" : "/work/a";
    const cwdB = process.platform === "win32" ? "C:\\work\\b" : "/work/b";
    const older = write(cwdA, "old", "from project a", new Date(2024, 0, 1));
    const newer = write(cwdB, "new", "from project b", new Date(2024, 6, 1));

    const listed = await listAllSessionFiles(cwdA, [], { PI_CODING_AGENT_DIR: agentDir });
    assert.deepEqual(
      listed.map((info) => info.path),
      [newer, older],
    );
    assert.equal(listed[0].cwd, cwdB);

    // Custom session dir: returns sessions for every cwd.
    const flatDir = path.join(agentDir, "flat");
    fs.mkdirSync(flatDir, { recursive: true });
    const flatFile = path.join(flatDir, "s.jsonl");
    fs.writeFileSync(
      flatFile,
      JSON.stringify({ type: "session", version: 3, id: "s", timestamp: "2024-01-01T00:00:00.000Z", cwd: cwdB }) + "\n",
    );
    const flat = await listAllSessionFiles(cwdA, ["--session-dir", flatDir], {});
    assert.deepEqual(
      flat.map((info) => info.path),
      [flatFile],
    );
  } finally {
    fs.rmSync(agentDir, { recursive: true, force: true });
  }
});
