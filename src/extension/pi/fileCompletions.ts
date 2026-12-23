import * as fs from "node:fs";
import * as path from "node:path";

/**
 * Lightweight file discovery + ranking for the composer's `@path` completion.
 * Directories are returned with a trailing "/" so selecting one keeps the
 * completion open inside that directory.
 * Pure Node module (no vscode imports) so it can be unit tested.
 */

const IGNORED_DIRS = new Set([
  "node_modules",
  ".git",
  "dist",
  "out",
  "build",
  ".next",
  ".nuxt",
  ".cache",
  ".turbo",
  ".parcel-cache",
  "coverage",
  "vendor",
  "__pycache__",
  ".venv",
  "venv",
  ".tox",
  ".mypy_cache",
  ".pytest_cache",
  "target",
  ".gradle",
  ".idea",
  ".vscode-test",
]);

const MAX_ENTRIES = 5000;
const MAX_DEPTH = 8;
const CACHE_TTL_MS = 3000;

const pathCache = new Map<string, { at: number; entries: string[] }>();

async function walk(root: string): Promise<string[]> {
  const entries: string[] = [];
  const stack: { dir: string; rel: string; depth: number }[] = [{ dir: root, rel: "", depth: 0 }];

  while (stack.length > 0 && entries.length < MAX_ENTRIES) {
    const current = stack.pop()!;
    let dirents: fs.Dirent[];
    try {
      dirents = await fs.promises.readdir(current.dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of dirents) {
      if (entries.length >= MAX_ENTRIES) break;
      if (entry.isSymbolicLink()) continue;
      const rel = current.rel ? `${current.rel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        if (IGNORED_DIRS.has(entry.name)) continue;
        if (current.depth + 1 > MAX_DEPTH) continue;
        entries.push(rel + "/");
        stack.push({ dir: path.join(current.dir, entry.name), rel, depth: current.depth + 1 });
      } else if (entry.isFile()) {
        entries.push(rel);
      }
    }
  }
  return entries;
}

/** All files and directories (directories end with "/") under cwd, cached briefly. */
export async function collectPaths(cwd: string, force = false): Promise<string[]> {
  const cached = pathCache.get(cwd);
  const now = Date.now();
  if (!force && cached && now - cached.at < CACHE_TTL_MS) {
    return cached.entries;
  }
  const entries = await walk(cwd);
  pathCache.set(cwd, { at: now, entries });
  return entries;
}

/** Files only (compatibility helper). */
export async function collectFiles(cwd: string, force = false): Promise<string[]> {
  return (await collectPaths(cwd, force)).filter((entry) => !entry.endsWith("/"));
}

export function clearFileCache(): void {
  pathCache.clear();
}

export async function findFileCompletions(cwd: string, query: string, limit = 30): Promise<string[]> {
  const q = query.toLowerCase().replace(/\\/g, "/");

  // With a path prefix (e.g. "test/" or "src/extension/"), list the target
  // directory directly. This keeps completing inside that folder even when the
  // global file cache is truncated, and avoids returning only the folder itself.
  const lastSlash = q.lastIndexOf("/");
  if (lastSlash >= 0) {
    const dirPrefix = q.slice(0, lastSlash + 1);
    const nameQuery = q.slice(lastSlash + 1);
    const dirPath = path.resolve(cwd, dirPrefix);
    const relative = path.relative(path.resolve(cwd), dirPath);
    if (relative.startsWith("..") || path.isAbsolute(relative)) return [];

    let dirents: fs.Dirent[];
    try {
      dirents = await fs.promises.readdir(dirPath, { withFileTypes: true });
    } catch {
      // Directory does not exist (yet) or is unreadable: fall back to the global list.
      return fallbackFromCache(cwd, q, limit);
    }

    const scored: { path: string; score: number; isDir: boolean }[] = [];
    for (const entry of dirents) {
      if (entry.isSymbolicLink()) continue;
      const isDir = entry.isDirectory();
      if (isDir && IGNORED_DIRS.has(entry.name)) continue;
      if (!isDir && !entry.isFile()) continue;

      const lowerName = entry.name.toLowerCase();
      let score = -1;
      if (!nameQuery) score = 0;
      else if (lowerName === nameQuery) score = 0;
      else if (lowerName.startsWith(nameQuery)) score = 1;
      else if (lowerName.includes(nameQuery)) score = 2;
      if (score < 0) continue;

      scored.push({
        path: `${dirPrefix}${entry.name}${isDir ? "/" : ""}`,
        score,
        isDir,
      });
    }

    scored.sort((a, b) => {
      if (a.score !== b.score) return a.score - b.score;
      if (a.isDir !== b.isDir) return a.isDir ? -1 : 1;
      return a.path.localeCompare(b.path);
    });
    return scored.slice(0, limit).map((item) => item.path);
  }

  return fallbackFromCache(cwd, q, limit);
}

async function fallbackFromCache(cwd: string, q: string, limit: number): Promise<string[]> {
  const entries = await collectPaths(cwd);

  if (!q) {
    return [...entries]
      .sort((a, b) => {
        const depthDiff = a.split("/").length - b.split("/").length;
        if (depthDiff !== 0) return depthDiff;
        const dirDiff = Number(!a.endsWith("/")) - Number(!b.endsWith("/"));
        if (dirDiff !== 0) return dirDiff;
        return a.localeCompare(b);
      })
      .slice(0, limit);
  }

  const scored: { path: string; score: number }[] = [];
  for (const entry of entries) {
    const lower = entry.toLowerCase();
    const isDir = lower.endsWith("/");
    const trimmed = isDir ? lower.slice(0, -1) : lower;
    const base = trimmed.slice(trimmed.lastIndexOf("/") + 1);
    let score = -1;
    if (trimmed === q || lower === q) score = 0;
    else if (base.startsWith(q)) score = 2;
    else if (lower.startsWith(q)) score = 4;
    else if (base.includes(q)) score = 6;
    else if (lower.includes(q)) score = 8;
    if (score >= 0) {
      if (isDir) score -= 1; // slightly prefer directories on ties
      scored.push({ path: entry, score });
    }
  }

  scored.sort((a, b) => a.score - b.score || a.path.length - b.path.length || a.path.localeCompare(b.path));
  return scored.slice(0, limit).map((item) => item.path);
}
