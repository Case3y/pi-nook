import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { createJsonlSplitter } from "./jsonl.ts";

/**
 * Reads Pi's persisted sessions from disk (the same files `pi -c` / `pi --resume`
 * use) so the extension can list history and resume sessions with `--session`.
 *
 * Pure Node module (no vscode imports) so it can be unit tested.
 */

export interface SessionFileInfo {
  path: string;
  id?: string;
  cwd: string;
  title: string;
  name?: string;
  createdAt?: string;
  updatedAt: number;
  messageCount: number;
  size: number;
}

export interface SessionLocation {
  dir: string;
  /** true when all sessions live directly in `dir` (custom sessionDir), false for the per-cwd subfolder layout. */
  flat: boolean;
}

const IS_WINDOWS = process.platform === "win32";

function expandHome(input: string): string {
  if (input === "~") return os.homedir();
  if (input.startsWith("~/") || input.startsWith("~\\")) {
    return path.join(os.homedir(), input.slice(2));
  }
  return input;
}

export function getFlagValue(args: string[], flag: string): string | undefined {
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === flag) {
      const value = args[i + 1];
      return value && !value.startsWith("--") ? value : undefined;
    }
    if (arg.startsWith(flag + "=")) {
      const value = arg.slice(flag.length + 1);
      return value.length > 0 ? value : undefined;
    }
  }
  return undefined;
}

export function resolveAgentDir(cwd: string, args: string[], env: NodeJS.ProcessEnv): string {
  const fromArgs = getFlagValue(args, "--agent-dir");
  if (fromArgs) return path.resolve(cwd, expandHome(fromArgs));
  const fromEnv = env.PI_CODING_AGENT_DIR;
  if (fromEnv) return path.resolve(cwd, expandHome(fromEnv));
  return path.join(os.homedir(), ".pi", "agent");
}

/** Mirrors Pi's session folder naming: strip leading separator, replace / \ : with '-', wrap in --...--. */
export function encodeCwd(cwd: string): string {
  const resolved = path.resolve(cwd);
  const stripped = resolved.replace(/^[/\\]+/, "");
  const encoded = stripped.replace(/[/\\:]/g, "-");
  return `--${encoded}--`;
}

function readSettingsFile(filePath: string): Record<string, unknown> | undefined {
  try {
    const raw = fs.readFileSync(filePath, "utf8");
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

function readSessionDirSetting(cwd: string, args: string[], env: NodeJS.ProcessEnv): string | undefined {
  const agentDir = resolveAgentDir(cwd, args, env);
  const userSettings = readSettingsFile(path.join(agentDir, "settings.json"));
  const projectSettings = readSettingsFile(path.join(cwd, ".pi", "settings.json"));
  // Project settings override agent-directory settings.
  const candidates = [projectSettings?.sessionDir, userSettings?.sessionDir];
  for (const value of candidates) {
    if (typeof value === "string" && value.trim().length > 0) return value.trim();
  }
  return undefined;
}

export function resolveSessionLocation(cwd: string, args: string[], env: NodeJS.ProcessEnv): SessionLocation {
  const custom = getFlagValue(args, "--session-dir") ?? env.PI_CODING_AGENT_SESSION_DIR ?? readSessionDirSetting(cwd, args, env);
  if (custom) {
    return { dir: path.resolve(cwd, expandHome(custom)), flat: true };
  }
  const agentDir = resolveAgentDir(cwd, args, env);
  return { dir: path.join(agentDir, "sessions", encodeCwd(cwd)), flat: false };
}

function samePath(a: string, b: string): boolean {
  const left = path.resolve(a);
  const right = path.resolve(b);
  return IS_WINDOWS ? left.toLowerCase() === right.toLowerCase() : left === right;
}

function extractText(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((block: any) => {
        if (!block || typeof block !== "object") return "";
        if (block.type === "text") return String(block.text ?? "");
        return "";
      })
      .filter((text: string) => text.length > 0)
      .join("\n");
  }
  return "";
}

function deriveTitle(text: string): string {
  const firstLine = text.trim().split(/\r?\n/)[0]?.trim() ?? "";
  if (!firstLine) return "";
  return firstLine.length > 60 ? firstLine.slice(0, 60) + "…" : firstLine;
}

const summaryCache = new Map<string, { mtimeMs: number; size: number; info: SessionFileInfo }>();

function parseSessionFile(filePath: string, stat: fs.Stats): Promise<SessionFileInfo | undefined> {
  return new Promise((resolve) => {
    let header: any;
    let name: string | undefined;
    let firstUserText = "";
    let messageCount = 0;
    let sawAnyLine = false;
    let resolved = false;

    const finish = (info: SessionFileInfo | undefined) => {
      if (resolved) return;
      resolved = true;
      resolve(info);
    };

    const splitter = createJsonlSplitter((line) => {
      let entry: any;
      try {
        entry = JSON.parse(line);
      } catch {
        return;
      }
      if (!entry || typeof entry !== "object") return;
      sawAnyLine = true;
      switch (entry.type) {
        case "session":
          header = entry;
          break;
        case "session_info":
          if (typeof entry.name === "string" && entry.name.trim().length > 0) {
            name = entry.name.trim();
          }
          break;
        case "message": {
          const role = entry.message?.role;
          if (typeof role === "string" && role !== "system") {
            messageCount++;
            if (!firstUserText && role === "user") {
              firstUserText = extractText(entry.message?.content);
            }
          }
          break;
        }
        case "custom_message": {
          messageCount++;
          if (!firstUserText) firstUserText = extractText(entry.content);
          break;
        }
        default:
          break;
      }
    });

    const stream = fs.createReadStream(filePath);
    stream.on("data", (chunk) => splitter.push(chunk));
    stream.on("error", () => finish(undefined));
    stream.on("end", () => {
      splitter.flush();
      if (!sawAnyLine) {
        finish(undefined);
        return;
      }
      const id = typeof header?.id === "string" ? header.id : undefined;
      const cwd = typeof header?.cwd === "string" ? header.cwd : "";
      const title = name || deriveTitle(firstUserText) || `Session ${(id ?? path.basename(filePath)).slice(0, 8)}`;
      finish({
        path: filePath,
        id,
        cwd,
        title,
        name,
        createdAt: typeof header?.timestamp === "string" ? header.timestamp : undefined,
        updatedAt: stat.mtimeMs,
        messageCount,
        size: stat.size,
      });
    });
  });
}

/** Read the lightweight summary of a session file (header, name, first user message, message count). Cached by mtime/size. */
export async function readSessionSummary(filePath: string): Promise<SessionFileInfo | undefined> {
  let stat: fs.Stats;
  try {
    stat = await fs.promises.stat(filePath);
  } catch {
    return undefined;
  }
  if (!stat.isFile()) return undefined;

  const cached = summaryCache.get(filePath);
  if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
    return cached.info;
  }

  const info = await parseSessionFile(filePath, stat);
  if (info) {
    summaryCache.set(filePath, { mtimeMs: stat.mtimeMs, size: stat.size, info });
  } else {
    summaryCache.delete(filePath);
  }
  return info;
}

/**
 * List persisted sessions for `cwd`, newest first.
 * For custom session directories (flat layout), only sessions recorded with the same cwd are returned.
 */
export async function listSessionFiles(
  cwd: string,
  args: string[],
  env: NodeJS.ProcessEnv,
  limit = 50,
): Promise<SessionFileInfo[]> {
  const location = resolveSessionLocation(cwd, args, env);
  let entries: fs.Dirent[];
  try {
    entries = await fs.promises.readdir(location.dir, { withFileTypes: true });
  } catch {
    return [];
  }

  const files = entries
    .filter((entry) => entry.isFile() && entry.name.endsWith(".jsonl"))
    .map((entry) => path.join(location.dir, entry.name));

  const infos = (await Promise.all(files.map((file) => readSessionSummary(file)))).filter(
    (info): info is SessionFileInfo => info !== undefined,
  );

  const relevant = location.flat ? infos.filter((info) => !info.cwd || samePath(info.cwd, cwd)) : infos;
  relevant.sort((a, b) => b.updatedAt - a.updatedAt);
  return relevant.slice(0, limit);
}

export async function deleteSessionFile(filePath: string): Promise<void> {
  await fs.promises.unlink(filePath);
  summaryCache.delete(filePath);
}

/**
 * List persisted sessions across all workspaces (newest first).
 * Default layout: scans every `<agentDir>/sessions/<encoded-cwd>/` folder.
 * Custom session directory: scans that folder (all cwds).
 */
export async function listAllSessionFiles(
  cwd: string,
  args: string[],
  env: NodeJS.ProcessEnv,
  limit = 100,
): Promise<SessionFileInfo[]> {
  const customDir =
    getFlagValue(args, "--session-dir") ?? env.PI_CODING_AGENT_SESSION_DIR ?? readSessionDirSetting(cwd, args, env);

  const dirs: string[] = [];
  if (customDir) {
    dirs.push(path.resolve(cwd, expandHome(customDir)));
  } else {
    const agentDir = resolveAgentDir(cwd, args, env);
    const root = path.join(agentDir, "sessions");
    let entries: fs.Dirent[];
    try {
      entries = await fs.promises.readdir(root, { withFileTypes: true });
    } catch {
      return [];
    }
    for (const entry of entries) {
      if (entry.isDirectory()) dirs.push(path.join(root, entry.name));
    }
  }

  const files: string[] = [];
  for (const dir of dirs) {
    try {
      const entries = await fs.promises.readdir(dir, { withFileTypes: true });
      for (const entry of entries) {
        if (entry.isFile() && entry.name.endsWith(".jsonl")) files.push(path.join(dir, entry.name));
      }
    } catch {
      // skip unreadable folder
    }
  }

  const infos = (await Promise.all(files.map((file) => readSessionSummary(file)))).filter(
    (info): info is SessionFileInfo => info !== undefined,
  );
  infos.sort((a, b) => b.updatedAt - a.updatedAt);
  return infos.slice(0, limit);
}

export { samePath };
