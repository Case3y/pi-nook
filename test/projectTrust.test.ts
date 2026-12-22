import test from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import {
  findProtectedResources,
  getDefaultProjectTrust,
  getProjectTrustInfo,
  getSavedTrustDecision,
  saveProjectTrustDecision,
} from "../src/extension/pi/projectTrust.ts";

function tempDir(prefix: string): string {
  return fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
}

function withWorkspace(fn: (cwd: string, agentDir: string) => void): void {
  const cwd = tempDir("pi-trust-cwd-");
  const agentDir = tempDir("pi-trust-agent-");
  try {
    fn(cwd, agentDir);
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
    fs.rmSync(agentDir, { recursive: true, force: true });
  }
}

test("findProtectedResources detects .pi resources and bare .pi dirs are ignored", () => {
  withWorkspace((cwd) => {
    assert.deepEqual(findProtectedResources(cwd), []);

    fs.mkdirSync(path.join(cwd, ".pi"), { recursive: true });
    assert.deepEqual(findProtectedResources(cwd), []);

    fs.writeFileSync(path.join(cwd, ".pi", "settings.json"), "{}");
    fs.mkdirSync(path.join(cwd, ".pi", "extensions"));
    const resources = findProtectedResources(cwd);
    assert.ok(resources.includes(".pi/settings.json"));
    assert.ok(resources.includes(".pi/extensions"));
  });
});

test("findProtectedResources detects .agents/skills in an ancestor", () => {
  withWorkspace((cwd) => {
    const nested = path.join(cwd, "packages", "app");
    fs.mkdirSync(nested, { recursive: true });
    fs.mkdirSync(path.join(cwd, ".agents", "skills"), { recursive: true });
    const resources = findProtectedResources(nested);
    assert.equal(resources.length, 1);
    assert.match(resources[0], /\.agents\/skills|\.agents\\skills/);
  });
});

test("getProjectTrustInfo is required for untrusted projects with protected resources", () => {
  withWorkspace((cwd, agentDir) => {
    const env = { PI_CODING_AGENT_DIR: agentDir };
    fs.mkdirSync(path.join(cwd, ".pi"), { recursive: true });
    fs.writeFileSync(path.join(cwd, ".pi", "settings.json"), "{}");

    const info = getProjectTrustInfo({ cwd, args: [], env });
    assert.equal(info.required, true);
    assert.deepEqual(info.resources, [".pi/settings.json"]);

    // Explicit CLI overrides suppress the banner.
    assert.equal(getProjectTrustInfo({ cwd, args: ["--approve"], env }).required, false);
    assert.equal(getProjectTrustInfo({ cwd, args: ["-na"], env }).required, false);
  });
});

test("saveProjectTrustDecision persists Pi-compatible trust.json and clears the requirement", () => {
  withWorkspace((cwd, agentDir) => {
    const env = { PI_CODING_AGENT_DIR: agentDir };
    fs.mkdirSync(path.join(cwd, ".pi"), { recursive: true });
    fs.writeFileSync(path.join(cwd, ".pi", "settings.json"), "{}");

    saveProjectTrustDecision({ cwd, args: [], env }, true);
    const raw = JSON.parse(fs.readFileSync(path.join(agentDir, "trust.json"), "utf8"));
    assert.deepEqual(raw, { [cwd]: true });
    assert.equal(getSavedTrustDecision(agentDir, cwd), true);
    assert.equal(getProjectTrustInfo({ cwd, args: [], env }).required, false);

    // Decisions in a parent folder apply to nested directories.
    const nested = path.join(cwd, "sub", "dir");
    fs.mkdirSync(nested, { recursive: true });
    assert.equal(getSavedTrustDecision(agentDir, nested), true);

    // Untrusting updates the same key instead of duplicating it.
    saveProjectTrustDecision({ cwd, args: [], env }, false);
    const updated = JSON.parse(fs.readFileSync(path.join(agentDir, "trust.json"), "utf8"));
    assert.deepEqual(updated, { [cwd]: false });
    assert.equal(getProjectTrustInfo({ cwd, args: [], env }).required, false);
  });
});

test("defaultProjectTrust always suppresses the banner; never also suppresses it", () => {
  withWorkspace((cwd, agentDir) => {
    const env = { PI_CODING_AGENT_DIR: agentDir };
    fs.mkdirSync(path.join(cwd, ".pi"), { recursive: true });
    fs.writeFileSync(path.join(cwd, ".pi", "settings.json"), "{}");

    fs.writeFileSync(path.join(agentDir, "settings.json"), JSON.stringify({ defaultProjectTrust: "always" }));
    assert.equal(getDefaultProjectTrust(agentDir), "always");
    assert.equal(getProjectTrustInfo({ cwd, args: [], env }).required, false);

    fs.writeFileSync(path.join(agentDir, "settings.json"), JSON.stringify({ defaultProjectTrust: "never" }));
    assert.equal(getProjectTrustInfo({ cwd, args: [], env }).required, false);

    fs.writeFileSync(path.join(agentDir, "settings.json"), JSON.stringify({}));
    assert.equal(getProjectTrustInfo({ cwd, args: [], env }).required, true);
  });
});
