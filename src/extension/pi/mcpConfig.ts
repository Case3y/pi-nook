import * as fs from "node:fs";
import * as path from "node:path";

/**
 * Helpers for editing Pi's mcp.json files following Pi's own config rules.
 * No vscode imports (unit testable).
 */

export type McpConfigPatch = {
  enabled?: boolean;
  exposure?: "codemode" | "deferred" | "direct" | "hidden";
};

function isRecord(value: unknown): value is Record<string, any> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** True when a project entry only overrides fields of a global server (no command/url/type). */
export function isMcpOverrideEntry(server: unknown): boolean {
  if (!isRecord(server)) return false;
  return !("command" in server) && !("url" in server) && !("type" in server);
}

function detectIndent(raw: string): string | number {
  const match = raw.match(/\n([ \t]+)"/);
  if (!match) return 2;
  return match[1].includes("\t") ? "\t" : match[1].length;
}

export function readMcpServerEntry(filePath: string, name: string): Record<string, any> | undefined {
  try {
    const raw = fs.readFileSync(filePath, "utf8");
    const parsed = JSON.parse(raw);
    const entry = parsed?.mcpServers?.[name];
    return isRecord(entry) ? entry : undefined;
  } catch {
    return undefined;
  }
}

/** Merge a global entry with a project override entry (only enabled/exposure/toolExposure matter here). */
export function readEffectiveMcpEntry(
  sourcePath: string | undefined,
  overridePath: string | undefined,
  name: string,
): Record<string, any> | undefined {
  const source = sourcePath ? readMcpServerEntry(sourcePath, name) : undefined;
  const override = overridePath ? readMcpServerEntry(overridePath, name) : undefined;
  if (override && isMcpOverrideEntry(override)) {
    // Project overrides replace enabled/exposure/toolExposure and inherit everything else.
    return { ...(source ?? {}), ...override };
  }
  return override ?? source;
}

/** Whether a server is likely using MCP OAuth (HTTP URL without auth/Authorization header). */
export function isOAuthLikely(entry: Record<string, any> | undefined): boolean {
  if (!entry || typeof entry.url !== "string" || entry.url.length === 0) return false;
  if (isRecord(entry.auth) && typeof entry.auth.provider === "string") return false;
  const headers = isRecord(entry.headers) ? entry.headers : {};
  if (Object.keys(headers).some((key) => key.toLowerCase() === "authorization")) return false;
  return true;
}

export function updateMcpServerConfig(
  filePath: string,
  name: string,
  patch: McpConfigPatch,
  options: { override?: boolean } = {},
): void {
  let raw = "";
  try {
    raw = fs.readFileSync(filePath, "utf8");
  } catch {
    raw = "";
  }
  let parsed: any = {};
  if (raw.trim().length > 0) {
    const withoutBom = raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw;
    parsed = JSON.parse(withoutBom);
  }
  if (!isRecord(parsed)) {
    throw new Error(`${filePath}: expected a JSON object`);
  }
  if (parsed.mcpServers !== undefined && !isRecord(parsed.mcpServers)) {
    throw new Error(`${filePath}: "mcpServers" must be an object`);
  }
  const servers: Record<string, any> = isRecord(parsed.mcpServers) ? parsed.mcpServers : {};
  parsed.mcpServers = servers;

  let server = servers[name];
  if (server === undefined && options.override) {
    server = {};
    servers[name] = server;
  }
  if (!isRecord(server)) {
    throw new Error(`${filePath} does not define MCP server "${name}"`);
  }

  const keepDefaults = isMcpOverrideEntry(server);
  if (patch.enabled !== undefined) {
    if (patch.enabled && !keepDefaults) delete server.enabled;
    else server.enabled = patch.enabled;
  }
  if (patch.exposure !== undefined) {
    if (patch.exposure === "codemode" && !keepDefaults) delete server.exposure;
    else server.exposure = patch.exposure;
  }

  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(parsed, null, detectIndent(raw)) + "\n", "utf8");
}
