import { spawn } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { RpcLaunch } from "./rpcClient";

export const PI_PACKAGE = "@earendil-works/pi-coding-agent";
export const PI_INSTALL_COMMAND = `npm install -g ${PI_PACKAGE}`;

export class PiNotFoundError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PiNotFoundError";
  }
}

const IS_WINDOWS = process.platform === "win32";

interface ProbeResult {
  ok: boolean;
  version?: string;
  error?: string;
}

let shellPathPromise: Promise<string | undefined> | undefined;

function execCapture(
  command: string,
  args: string[],
  timeoutMs: number,
): Promise<{ code: number | null; stdout: string; stderr: string; error?: string }> {
  return new Promise((resolve) => {
    let stdout = "";
    let stderr = "";
    let done = false;
    const child = spawn(command, args, { stdio: ["ignore", "pipe", "pipe"], shell: false });
    const timer = setTimeout(() => {
      if (!done) {
        done = true;
        try {
          child.kill("SIGKILL");
        } catch {
          // ignore
        }
        resolve({ code: null, stdout, stderr, error: `Timed out after ${timeoutMs}ms` });
      }
    }, timeoutMs);
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (d: string) => (stdout += d));
    child.stderr.on("data", (d: string) => (stderr += d));
    child.on("error", (err) => {
      if (!done) {
        done = true;
        clearTimeout(timer);
        resolve({ code: null, stdout, stderr, error: err.message });
      }
    });
    child.on("close", (code) => {
      if (!done) {
        done = true;
        clearTimeout(timer);
        resolve({ code, stdout, stderr });
      }
    });
  });
}

/** PATH from the user's login shell (nvm/fnm/volta/bun etc. often live only there). */
export function getShellPath(): Promise<string | undefined> {
  if (IS_WINDOWS) return Promise.resolve(undefined);
  if (!shellPathPromise) {
    shellPathPromise = (async () => {
      for (const shell of ["bash", "zsh", "sh"]) {
        const result = await execCapture(shell, ["-lc", 'printf "PIPATH=%s\\n" "$PATH"'], 4000);
        if (result.error || result.code !== 0) continue;
        const line = result.stdout
          .split("\n")
          .reverse()
          .find((l) => l.startsWith("PIPATH="));
        if (line) {
          const value = line.slice("PIPATH=".length).trim();
          if (value) return value;
        }
      }
      return undefined;
    })();
  }
  return shellPathPromise;
}

function expandHome(input: string): string {
  if (input === "~") return os.homedir();
  if (input.startsWith("~/") || input.startsWith("~\\")) {
    return path.join(os.homedir(), input.slice(2));
  }
  return input;
}

function isFile(candidate: string): boolean {
  try {
    return fs.statSync(candidate).isFile();
  } catch {
    return false;
  }
}

function findOnPath(name: string, pathValue: string | undefined): string[] {
  if (!pathValue) return [];
  const dirs = pathValue.split(path.delimiter).filter(Boolean);
  const exts = IS_WINDOWS
    ? (process.env.PATHEXT ?? ".COM;.EXE;.BAT;.CMD").split(";").filter(Boolean)
    : [""];
  const found: string[] = [];
  for (const dir of dirs) {
    const base = path.join(dir, name);
    if (IS_WINDOWS) {
      for (const ext of exts) {
        const candidate = base.toLowerCase().endsWith(ext.toLowerCase()) ? base : base + ext;
        if (isFile(candidate)) found.push(candidate);
      }
      if (isFile(base)) found.push(base);
    } else if (isFile(base)) {
      found.push(base);
    }
  }
  return found;
}

function commonPiCandidates(): string[] {
  const home = os.homedir();
  const dirs = [
    path.join(home, ".pi", "agent", "bin"),
    path.join(home, ".local", "bin"),
    path.join(home, ".bun", "bin"),
    path.join(home, ".npm-global", "bin"),
    path.join(home, ".volta", "bin"),
    path.join(home, ".yarn", "bin"),
    path.join(home, ".local", "share", "fnm", "aliases", "default", "bin"),
    path.join(home, ".fnm", "aliases", "default", "bin"),
    "/usr/local/bin",
    "/opt/homebrew/bin",
    "/usr/bin",
  ];
  if (IS_WINDOWS) {
    const appData = process.env.APPDATA;
    const localAppData = process.env.LOCALAPPDATA;
    if (appData) dirs.push(path.join(appData, "npm"));
    if (localAppData) dirs.push(path.join(localAppData, "Programs", "pi"));
  }
  // nvm-managed node versions
  const nvmVersions = path.join(home, ".nvm", "versions", "node");
  try {
    for (const version of fs.readdirSync(nvmVersions)) {
      dirs.push(path.join(nvmVersions, version, "bin"));
    }
  } catch {
    // no nvm
  }
  return dirs;
}

/** Build the spawn command for a Pi entry point (executable, shell wrapper, .cmd, or cli.js). */
export function buildLaunch(file: string, version?: string): RpcLaunch {
  const ext = path.extname(file).toLowerCase();
  if (ext === ".js" || ext === ".mjs" || ext === ".cjs") {
    const siblingNode = path.join(path.dirname(file), IS_WINDOWS ? "node.exe" : "node");
    const node = isFile(siblingNode) ? siblingNode : "node";
    return { command: node, args: [file], version };
  }
  if (IS_WINDOWS && (ext === ".cmd" || ext === ".bat")) {
    return {
      command: process.env.ComSpec || "cmd.exe",
      args: ["/d", "/s", "/c", file],
      version,
    };
  }
  return { command: file, args: [], version };
}

function parseVersion(output: string): string | undefined {
  const match = output.match(/\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?/);
  return match?.[0];
}

async function probeLaunch(launch: RpcLaunch): Promise<ProbeResult> {
  const result = await execCapture(launch.command, [...launch.args, "--version"], 10_000);
  const output = `${result.stdout}\n${result.stderr}`.trim();
  if (result.error) {
    return { ok: false, error: result.error };
  }
  if (result.code === 0) {
    return { ok: true, version: parseVersion(output) };
  }
  return { ok: false, error: output || `exited with code ${result.code}` };
}

async function tryCandidate(file: string): Promise<RpcLaunch | undefined> {
  if (!isFile(file)) return undefined;
  const launch = buildLaunch(file);
  const probe = await probeLaunch(launch);
  if (!probe.ok) return undefined;
  return { ...launch, version: probe.version };
}

/**
 * Locate a runnable Pi in this environment (which is the remote environment
 * when the extension runs in a Remote-SSH / Dev Container window).
 */
export async function locatePi(piPathSetting: string): Promise<RpcLaunch> {
  const setting = piPathSetting.trim();

  if (setting) {
    const expanded = expandHome(setting);
    if (isFile(expanded)) {
      const launch = buildLaunch(path.resolve(expanded));
      const probe = await probeLaunch(launch);
      if (!probe.ok) {
        throw new PiNotFoundError(`Pi at "${expanded}" could not run: ${probe.error ?? "unknown error"}`);
      }
      return { ...launch, version: probe.version };
    }
    // Allow a bare command name in the setting (resolved through PATH / login shell).
    const fromPath = await findPiPaths(expanded);
    for (const candidate of fromPath) {
      const launch = await tryCandidate(candidate);
      if (launch) return launch;
    }
    throw new PiNotFoundError(`Pi was not found at "${expanded}". Check the piNook.piPath setting.`);
  }

  const candidates = await findPiPaths("pi");
  for (const candidate of candidates) {
    const launch = await tryCandidate(candidate);
    if (launch) return launch;
  }

  const shellPath = await getShellPath();
  throw new PiNotFoundError(
    shellPath
      ? "Pi was not found in this environment. Install it with `npm install -g @earendil-works/pi-coding-agent`, or set piNook.piPath."
      : "Pi was not found in this environment. Install it with `npm install -g @earendil-works/pi-coding-agent`, or set piNook.piPath.",
  );
}

async function findPiPaths(name: string): Promise<string[]> {
  const result: string[] = [];
  const push = (candidate: string | undefined) => {
    if (candidate && !result.includes(candidate)) result.push(candidate);
  };

  // 1. Login shell (best chance to see nvm/fnm/volta/bun installs).
  if (!IS_WINDOWS) {
    for (const shell of ["bash", "zsh", "sh"]) {
      const probe = await execCapture(shell, ["-lc", `command -v ${shellQuote(name)}`], 4000);
      const line = probe.stdout
        .split("\n")
        .map((l) => l.trim())
        .find((l) => l.startsWith("/"));
      if (line) {
        push(line);
        break;
      }
    }
  }

  // 2. Current process PATH and login-shell PATH.
  for (const p of findOnPath(name, process.env.PATH)) push(p);
  const shellPath = await getShellPath();
  if (shellPath) {
    for (const p of findOnPath(name, shellPath)) push(p);
  }

  // 3. Common install locations.
  for (const dir of commonPiCandidates()) {
    if (IS_WINDOWS) {
      for (const ext of [".cmd", ".exe", ".bat", ""]) {
        push(path.join(dir, name + ext));
      }
    } else {
      push(path.join(dir, name));
    }
  }

  return result;
}

function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}
