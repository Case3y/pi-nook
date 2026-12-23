import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { resolveAgentDir } from "./sessionStore.ts";

/**
 * Project trust detection/saving that mirrors Pi's own rules
 * (see pi-coding-agent docs/security.md and dist/core/trust-manager.js).
 *
 * RPC mode cannot show Pi's built-in trust prompt, so with the default
 * `defaultProjectTrust: "ask"` Pi silently skips project resources.
 * The extension detects that case and lets the user trust the workspace.
 *
 * Pure Node module (no vscode imports) so it can be unit tested.
 */

const PROTECTED_PI_ENTRIES = [
  "settings.json",
  "mcp.json",
  "extensions",
  "skills",
  "prompts",
  "themes",
  "SYSTEM.md",
  "APPEND_SYSTEM.md",
];

function canonical(filePath: string): string {
  try {
    return fs.realpathSync(filePath);
  } catch {
    return path.resolve(filePath);
  }
}

function pathKey(value: string): string {
  const resolved = path.resolve(value);
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

function pathsEqual(a: string, b: string): boolean {
  return pathKey(a) === pathKey(b);
}

/** Project-local resources that Pi gates behind project trust (relative to cwd when possible). */
export function findProtectedResources(cwd: string): string[] {
  const resources: string[] = [];
  const configDir = path.join(cwd, ".pi");
  for (const entry of PROTECTED_PI_ENTRIES) {
    if (fs.existsSync(path.join(configDir, entry))) {
      resources.push(`.pi/${entry}`);
    }
  }

  // `.agents/skills` in cwd or an ancestor directory (the user-level ~/.agents/skills is always trusted).
  const home = canonical(os.homedir());
  const userSkills = path.join(home, ".agents", "skills");
  let current = canonical(cwd);
  while (true) {
    const skillsDir = path.join(current, ".agents", "skills");
    if (!pathsEqual(skillsDir, userSkills) && fs.existsSync(skillsDir)) {
      const relative = path.relative(cwd, skillsDir);
      resources.push(relative && !relative.startsWith("..") ? relative.split(path.sep).join("/") : `${skillsDir} (ancestor)`);
      break;
    }
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }

  return resources;
}

function readJsonObject(filePath: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, "utf8"));
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // missing or invalid
  }
  return {};
}

/** Nearest saved decision for cwd or one of its parents (true/false), or undefined. */
export function getSavedTrustDecision(agentDir: string, cwd: string): boolean | undefined {
  const data = readJsonObject(path.join(agentDir, "trust.json"));
  let current = canonical(cwd);
  while (true) {
    for (const [key, value] of Object.entries(data)) {
      if ((value === true || value === false) && pathsEqual(key, current)) {
        return value;
      }
    }
    const parent = path.dirname(current);
    if (parent === current) return undefined;
    current = parent;
  }
}

export function getDefaultProjectTrust(agentDir: string): "ask" | "always" | "never" {
  const settings = readJsonObject(path.join(agentDir, "settings.json"));
  const value = settings.defaultProjectTrust;
  if (value === "always" || value === "never" || value === "ask") return value;
  return "ask";
}

export interface TrustCheckOptions {
  cwd: string;
  args: string[];
  env: NodeJS.ProcessEnv;
}

export interface TrustInfo {
  required: boolean;
  resources: string[];
}

/**
 * True when project resources exist, Pi has no --approve/--no-approve override,
 * no saved decision applies, and defaultProjectTrust is "ask" (Pi would skip them).
 */
export function getProjectTrustInfo(options: TrustCheckOptions): TrustInfo {
  const resources = findProtectedResources(options.cwd);
  if (resources.length === 0) return { required: false, resources };

  const args = options.args;
  if (args.includes("--approve") || args.includes("-a") || args.includes("--no-approve") || args.includes("-na")) {
    return { required: false, resources };
  }

  const agentDir = resolveAgentDir(options.cwd, args, options.env);
  if (getSavedTrustDecision(agentDir, options.cwd) !== undefined) {
    return { required: false, resources };
  }
  if (getDefaultProjectTrust(agentDir) !== "ask") {
    // "always" loads project resources; "never" skips them intentionally.
    return { required: false, resources };
  }
  return { required: true, resources };
}

/** Persist a trust decision in `<agentDir>/trust.json` using Pi's format (canonical path -> boolean). */
export function saveProjectTrustDecision(options: TrustCheckOptions, decision: boolean): void {
  const agentDir = resolveAgentDir(options.cwd, options.args, options.env);
  const trustPath = path.join(agentDir, "trust.json");
  const data = readJsonObject(trustPath);
  const key = canonical(options.cwd);

  for (const existing of Object.keys(data)) {
    if (pathsEqual(existing, key)) delete data[existing];
  }
  data[key] = decision;

  const sorted: Record<string, boolean> = {};
  for (const name of Object.keys(data).sort()) {
    const value = data[name];
    if (value === true || value === false) sorted[name] = value;
  }

  fs.mkdirSync(agentDir, { recursive: true });
  fs.writeFileSync(trustPath, JSON.stringify(sorted, null, 2) + "\n", "utf8");
}

/** Effective project-trust decision for this process (mirrors Pi's runtime resolution). */
export function isProjectTrusted(options: TrustCheckOptions): boolean {
  const args = options.args;
  if (args.includes("--approve") || args.includes("-a")) return true;
  if (args.includes("--no-approve") || args.includes("-na")) return false;

  const agentDir = resolveAgentDir(options.cwd, args, options.env);
  const saved = getSavedTrustDecision(agentDir, options.cwd);
  const resources = findProtectedResources(options.cwd);
  if (resources.length === 0) return saved ?? true;
  if (saved !== undefined) return saved;
  return getDefaultProjectTrust(agentDir) === "always";
}
