import test from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import {
  isMcpOverrideEntry,
  isOAuthLikely,
  readEffectiveMcpEntry,
  readMcpServerEntry,
  updateMcpServerConfig,
} from "../src/extension/pi/mcpConfig.ts";

function tempFile(name: string, content?: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-mcp-"));
  const file = path.join(dir, name);
  if (content !== undefined) fs.writeFileSync(file, content, "utf8");
  return file;
}

test("isMcpOverrideEntry detects project override entries", () => {
  assert.equal(isMcpOverrideEntry({ enabled: false }), true);
  assert.equal(isMcpOverrideEntry({ exposure: "direct" }), true);
  assert.equal(isMcpOverrideEntry({ command: "npx", args: ["x"] }), false);
  assert.equal(isMcpOverrideEntry({ url: "https://example.com/mcp" }), false);
  assert.equal(isMcpOverrideEntry(undefined), false);
});

test("updateMcpServerConfig toggles enabled and exposure following Pi defaults", () => {
  const file = tempFile(
    "mcp.json",
    JSON.stringify({ mcpServers: { docs: { url: "https://example.com/mcp" } }, other: 1 }, null, 2) + "\n",
  );
  try {
    updateMcpServerConfig(file, "docs", { enabled: false });
    let entry = readMcpServerEntry(file, "docs");
    assert.equal(entry?.enabled, false);
    const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
    assert.equal(parsed.other, 1);

    updateMcpServerConfig(file, "docs", { enabled: true });
    entry = readMcpServerEntry(file, "docs");
    assert.equal(entry?.enabled, undefined);

    updateMcpServerConfig(file, "docs", { exposure: "direct" });
    entry = readMcpServerEntry(file, "docs");
    assert.equal(entry?.exposure, "direct");

    updateMcpServerConfig(file, "docs", { exposure: "codemode" });
    entry = readMcpServerEntry(file, "docs");
    assert.equal(entry?.exposure, undefined);
  } finally {
    fs.rmSync(path.dirname(file), { recursive: true, force: true });
  }
});

test("updateMcpServerConfig creates project override entries when requested", () => {
  const file = tempFile("mcp.json");
  try {
    updateMcpServerConfig(file, "github", { enabled: false }, { override: true });
    const entry = readMcpServerEntry(file, "github");
    assert.deepEqual(entry, { enabled: false });
    assert.equal(isMcpOverrideEntry(entry), true);
  } finally {
    fs.rmSync(path.dirname(file), { recursive: true, force: true });
  }
});

test("readEffectiveMcpEntry merges a project override into the global entry", () => {
  const globalFile = tempFile(
    "mcp.json",
    JSON.stringify({ mcpServers: { docs: { url: "https://example.com/mcp", headers: { Authorization: "Bearer x" } } } }),
  );
  const projectFile = tempFile("mcp.json", JSON.stringify({ mcpServers: { docs: { enabled: false } } }));
  try {
    const entry = readEffectiveMcpEntry(globalFile, projectFile, "docs");
    assert.equal(entry?.enabled, false);
    assert.equal(entry?.url, "https://example.com/mcp");
    assert.deepEqual(entry?.headers, { Authorization: "Bearer x" });
  } finally {
    fs.rmSync(path.dirname(globalFile), { recursive: true, force: true });
    fs.rmSync(path.dirname(projectFile), { recursive: true, force: true });
  }
});

test("isOAuthLikely is true for HTTP URL without auth or Authorization header", () => {
  assert.equal(isOAuthLikely({ url: "https://example.com/mcp" }), true);
  assert.equal(isOAuthLikely({ url: "https://example.com/mcp", headers: { authorization: "Bearer x" } }), false);
  assert.equal(isOAuthLikely({ url: "https://example.com/mcp", auth: { provider: "github" } }), false);
  assert.equal(isOAuthLikely({ command: "npx", args: ["server"] }), false);
  assert.equal(isOAuthLikely(undefined), false);
});
