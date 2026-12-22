import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { createJsonlSplitter } from "./jsonl";
import type { ExtensionUiRequest, ExtensionUiResponse, PiEvent } from "../../shared/pi-types";

export interface RpcLaunch {
  command: string;
  args: string[];
  version?: string;
}

export class RpcError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RpcError";
  }
}

interface PendingRequest {
  command: string;
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
}

const DEFAULT_TIMEOUT_MS = 60_000;

/**
 * Minimal client for `pi --mode rpc`.
 *
 * - JSONL over stdin/stdout; stderr is diagnostics only.
 * - Commands are correlated by unique id.
 * - Responses, session events and extension UI requests are dispatched
 *   separately.
 */
export class PiRpcClient {
  private child: ChildProcessWithoutNullStreams | undefined;
  private readonly splitter = createJsonlSplitter((line) => this.handleLine(line));
  private readonly pending = new Map<string, PendingRequest>();
  private readonly eventListeners = new Set<(event: PiEvent) => void>();
  private readonly exitListeners = new Set<(code: number | null, signal: NodeJS.Signals | null) => void>();
  private readonly stderrListeners = new Set<(chunk: string) => void>();
  private uiHandler: ((request: ExtensionUiRequest) => void) | undefined;
  private seq = 0;
  private exited = true;
  private exitWaiters: Array<() => void> = [];

  onEvent(listener: (event: PiEvent) => void): () => void {
    this.eventListeners.add(listener);
    return () => this.eventListeners.delete(listener);
  }

  onExit(listener: (code: number | null, signal: NodeJS.Signals | null) => void): () => void {
    this.exitListeners.add(listener);
    return () => this.exitListeners.delete(listener);
  }

  onStderr(listener: (chunk: string) => void): () => void {
    this.stderrListeners.add(listener);
    return () => this.stderrListeners.delete(listener);
  }

  onExtensionUi(handler: (request: ExtensionUiRequest) => void): void {
    this.uiHandler = handler;
  }

  get isRunning(): boolean {
    return !this.exited && this.child !== undefined;
  }

  get pid(): number | undefined {
    return this.child?.pid;
  }

  start(launch: RpcLaunch, args: string[], cwd: string, env: NodeJS.ProcessEnv): Promise<void> {
    if (this.child) {
      return Promise.reject(new RpcError("Pi process already started"));
    }

    return new Promise<void>((resolve, reject) => {
      let settled = false;
      const child = spawn(launch.command, [...launch.args, ...args], {
        cwd,
        env,
        stdio: ["pipe", "pipe", "pipe"],
        shell: false,
      });
      this.child = child;
      this.exited = false;

      child.once("spawn", () => {
        settled = true;
        resolve();
      });

      child.once("error", (error) => {
        this.exited = true;
        this.failAllPending(new RpcError(`Failed to start Pi: ${error.message}`));
        if (!settled) {
          settled = true;
          reject(new RpcError(error.message));
        }
        this.notifyExit(null, null);
      });

      child.stdout.setEncoding("utf8");
      child.stdout.on("data", (chunk: string | Buffer) => this.splitter.push(chunk));
      child.stdout.on("end", () => {
        this.splitter.flush();
      });

      child.stderr.setEncoding("utf8");
      child.stderr.on("data", (chunk: string) => {
        for (const listener of this.stderrListeners) listener(chunk);
      });

      child.stdin.on("error", (error) => {
        // EPIPE when Pi exits while we write: surface through pending requests/exit.
        for (const listener of this.stderrListeners) listener(`stdin error: ${error.message}\n`);
      });

      child.once("exit", (code, signal) => {
        this.exited = true;
        this.splitter.flush();
        this.failAllPending(new RpcError(`Pi process exited (code ${code ?? "null"}${signal ? `, signal ${signal}` : ""})`));
        this.notifyExit(code, signal);
      });
    });
  }

  /** Send a command and resolve with its `data` payload. */
  async request<T = unknown>(command: Record<string, unknown> & { type: string }, timeoutMs = DEFAULT_TIMEOUT_MS): Promise<T> {
    const child = this.child;
    if (!child || this.exited) {
      throw new RpcError("Pi process is not running");
    }
    const id = `c${++this.seq}`;
    const payload = { ...command, id };
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new RpcError(`Timed out after ${timeoutMs}ms waiting for '${command.type}'`));
      }, timeoutMs);
      this.pending.set(id, {
        command: command.type,
        resolve: (value) => resolve(value as T),
        reject,
        timer,
      });
      try {
        this.write(payload);
      } catch (error) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(error instanceof Error ? error : new RpcError(String(error)));
      }
    });
  }

  respondExtensionUi(response: ExtensionUiResponse): void {
    try {
      this.write(response);
    } catch (error) {
      for (const listener of this.stderrListeners) {
        listener(`Failed to send extension_ui_response: ${String(error)}\n`);
      }
    }
  }

  private write(record: unknown): void {
    const child = this.child;
    if (!child || this.exited || !child.stdin.writable) {
      throw new RpcError("Pi process is not running");
    }
    child.stdin.write(JSON.stringify(record) + "\n");
  }

  private handleLine(line: string): void {
    let record: Record<string, any>;
    try {
      record = JSON.parse(line);
    } catch (error) {
      for (const listener of this.stderrListeners) {
        listener(`Failed to parse Pi output: ${String(error)}\n`);
      }
      return;
    }
    if (!record || typeof record !== "object") return;

    if (record.type === "response") {
      const id = typeof record.id === "string" ? record.id : undefined;
      if (!id) {
        // Parse errors and similar unsolicited responses.
        if (record.success === false) {
          for (const listener of this.stderrListeners) {
            listener(`Pi error response (${record.command ?? "unknown"}): ${record.error ?? "unknown error"}\n`);
          }
        }
        return;
      }
      const pending = this.pending.get(id);
      if (!pending) return;
      this.pending.delete(id);
      clearTimeout(pending.timer);
      if (record.success) {
        pending.resolve(record.data);
      } else {
        pending.reject(new RpcError(String(record.error ?? `${pending.command} failed`)));
      }
      return;
    }

    if (record.type === "extension_ui_request") {
      const handler = this.uiHandler;
      if (handler) {
        handler(record as ExtensionUiRequest);
      }
      return;
    }

    for (const listener of this.eventListeners) {
      try {
        listener(record as PiEvent);
      } catch (error) {
        for (const stderr of this.stderrListeners) {
          stderr(`Event listener error (${record.type}): ${String(error)}\n`);
        }
      }
    }
  }

  private failAllPending(error: Error): void {
    for (const [, pending] of this.pending) {
      clearTimeout(pending.timer);
      pending.reject(error);
    }
    this.pending.clear();
  }

  private notifyExit(code: number | null, signal: NodeJS.Signals | null): void {
    for (const listener of this.exitListeners) {
      try {
        listener(code, signal);
      } catch {
        // ignore listener errors
      }
    }
    for (const waiter of this.exitWaiters.splice(0)) waiter();
  }

  /** Close stdin for an orderly shutdown; escalate to signals, then kill. */
  async stop(timeoutMs = 3000): Promise<void> {
    const child = this.child;
    if (!child) return;
    this.child = undefined;

    if (this.exited) {
      await Promise.resolve();
      return;
    }

    const exitPromise = new Promise<void>((resolve) => {
      if (this.exited) {
        resolve();
        return;
      }
      this.exitWaiters.push(resolve);
    });

    try {
      child.stdin.end();
    } catch {
      // ignore
    }

    const timeout = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

    const waitOrTimeout = async (ms: number): Promise<boolean> => {
      const result = await Promise.race([
        exitPromise.then(() => true),
        timeout(ms).then(() => false),
      ]);
      return result;
    };

    if (await waitOrTimeout(timeoutMs)) return;
    try {
      child.kill("SIGTERM");
    } catch {
      // ignore
    }
    if (await waitOrTimeout(1500)) return;
    try {
      child.kill("SIGKILL");
    } catch {
      // ignore
    }
  }
}
