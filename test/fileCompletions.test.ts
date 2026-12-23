import test from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { clearFileCache, collectFiles, findFileCompletions } from "../src/extension/pi/fileCompletions.ts";

function makeTree(root: string, files: string[]): void {
  for (const rel of files) {
    const full = path.join(root, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, "x");
  }
}

test("collectFiles walks files and skips ignored directories", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pi-files-"));
  try {
    makeTree(root, ["README.md", "src/index.ts", "src/extension/pi/session.ts", "node_modules/pkg/index.js", "dist/out.js", ".git/config"]);
    clearFileCache();
    const files = await collectFiles(root);
    assert.ok(files.includes("README.md"));
    assert.ok(files.includes("src/index.ts"));
    assert.ok(files.includes("src/extension/pi/session.ts"));
    assert.ok(!files.some((file) => file.startsWith("node_modules/")));
    assert.ok(!files.some((file) => file.startsWith("dist/")));
    assert.ok(!files.some((file) => file.startsWith(".git/")));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("findFileCompletions ranks exact, basename prefix, path prefix, then substring matches", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pi-files-"));
  try {
    makeTree(root, ["session.ts", "src/session-extra.ts", "src/extension/pi/session.ts", "docs/about-session.md", "README.md"]);
    clearFileCache();

    const results = await findFileCompletions(root, "session", 10);
    assert.equal(results[0], "session.ts");
    assert.equal(results[1], "src/session-extra.ts");
    assert.ok(results.includes("src/extension/pi/session.ts"));
    assert.ok(results.includes("docs/about-session.md"));
    assert.ok(!results.includes("README.md"));

    const byPath = await findFileCompletions(root, "src/exte", 10);
    assert.deepEqual(byPath, ["src/extension/"]);

    const empty = await findFileCompletions(root, "", 3);
    assert.equal(empty.length, 3);
    assert.equal(empty[0], "README.md"); // shallow files first
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("findFileCompletions includes directories (with trailing slash) and prefers them on ties", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pi-files-"));
  try {
    makeTree(root, ["src/index.ts", "src/extension/pi/session.ts", "docs/guide.md", "README.md"]);
    clearFileCache();

    const inSrc = await findFileCompletions(root, "src/", 10);
    assert.ok(inSrc.includes("src/extension/"));
    assert.ok(inSrc.includes("src/index.ts"));
    assert.equal(inSrc.includes("src/"), false);
    assert.ok(inSrc.indexOf("src/extension/") < inSrc.indexOf("src/index.ts"));

    const byName = await findFileCompletions(root, "src/ext", 10);
    assert.deepEqual(byName, ["src/extension/"]);

    const empty = await findFileCompletions(root, "", 10);
    assert.ok(empty.includes("src/"));
    assert.ok(empty.includes("docs/"));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("findFileCompletions lists children after a trailing slash (e.g. @test/)", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pi-files-"));
  try {
    makeTree(root, ["test/alpha.test.ts", "test/beta.test.ts", "test/fixtures/data.json", "test/other.md", "other/test/not-included.ts"]);
    clearFileCache();

    const children = await findFileCompletions(root, "test/", 10);
    assert.deepEqual(children, ["test/fixtures/", "test/alpha.test.ts", "test/beta.test.ts", "test/other.md"]);

    const prefixed = await findFileCompletions(root, "test/al", 10);
    assert.deepEqual(prefixed, ["test/alpha.test.ts"]);

    const nested = await findFileCompletions(root, "test/fixtures/", 10);
    assert.deepEqual(nested, ["test/fixtures/data.json"]);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
