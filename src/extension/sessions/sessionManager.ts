import * as vscode from "vscode";
import * as path from "node:path";
import * as config from "../config";
import type { Logger } from "../logger";
import { getShellPath, locatePi } from "../pi/locator";
import type { RpcLaunch } from "../pi/rpcClient";
import { Session } from "../pi/session";
import type { UiRouter } from "../ui/uiRouter";
import type { PiLaunchInfo, SessionSummary } from "../../shared/protocol";

export interface CreateSessionOptions {
  cwd?: string;
  args?: string[];
  /** Resume a persisted session file (`pi --session <path>`). */
  resumeSessionFile?: string;
  /** Fork a persisted session into cwd (`pi --fork <path>`). */
  forkSessionFile?: string;
}

export class SessionManager implements vscode.Disposable {
  private readonly sessions = new Map<string, Session>();
  private readonly changeEmitter = new vscode.EventEmitter<void>();
  readonly onDidChange = this.changeEmitter.event;

  private seq = 0;
  private launch: RpcLaunch | undefined;
  private launchInfo: PiLaunchInfo = { found: false };
  private launchPromise: Promise<RpcLaunch> | undefined;

  constructor(
    private readonly logger: Logger,
    private readonly uiRouter: UiRouter,
  ) {}

  getLaunchInfo(): PiLaunchInfo {
    return this.launchInfo;
  }

  async ensureLaunch(force = false): Promise<RpcLaunch> {
    if (this.launch && !force) return this.launch;
    if (this.launchPromise && !force) return this.launchPromise;

    const promise = this.locateAndRecord();
    this.launchPromise = promise;
    try {
      return await promise;
    } finally {
      if (this.launchPromise === promise) this.launchPromise = undefined;
      this.fire();
    }
  }

  private async locateAndRecord(): Promise<RpcLaunch> {
    try {
      const launch = await locatePi(config.piPathSetting());
      this.launch = launch;
      this.launchInfo = {
        found: true,
        version: launch.version,
        command: [launch.command, ...launch.args].join(" "),
      };
      this.logger.info(`Located Pi ${launch.version ?? "(unknown version)"}: ${this.launchInfo.command}`);
      return launch;
    } catch (error) {
      this.launch = undefined;
      this.launchInfo = {
        found: false,
        error: error instanceof Error ? error.message : String(error),
      };
      throw error;
    }
  }

  async probePi(force = false): Promise<void> {
    try {
      await this.ensureLaunch(force);
    } catch {
      // launchInfo already records the error
    }
    this.fire();
  }

  getSession(key: string): Session | undefined {
    return this.sessions.get(key);
  }

  findBySessionFile(filePath: string): Session | undefined {
    for (const session of this.sessions.values()) {
      const activeFile = session.getSessionFile();
      if (activeFile && sameFile(activeFile, filePath)) return session;
    }
    return undefined;
  }

  listSummaries(): SessionSummary[] {
    return [...this.sessions.values()]
      .map((session) => session.getSummary())
      .sort((a, b) => b.updatedAt - a.updatedAt);
  }

  async createSession(options: CreateSessionOptions = {}): Promise<Session> {
    const key = `s${++this.seq}`;
    const cwd = options.cwd ?? config.defaultCwd();
    const shellPath = await getShellPath();
    const args = [...config.extraArgs(), ...(options.args ?? [])];
    if (options.resumeSessionFile) {
      args.push("--session", options.resumeSessionFile);
    }
    if (options.forkSessionFile) {
      args.push("--fork", options.forkSessionFile);
    }
    if (config.autoApproveProject() && !args.includes("--approve")) {
      args.push("--approve");
    }

    const session = new Session({
      key,
      cwd,
      args,
      env: () => {
        const merged: NodeJS.ProcessEnv = { ...process.env };
        if (shellPath) merged.PATH = shellPath;
        else if (process.env.PATH) merged.PATH = process.env.PATH;
        return { ...merged, ...config.extraEnv() };
      },
      resolveLaunch: () => this.ensureLaunch(),
      ui: this.uiRouter.createHost(key),
      streamingBehavior: () => config.streamingBehavior(),
      logger: this.logger,
    });

    this.sessions.set(key, session);
    session.subscribe(() => this.fire());
    this.fire();

    await session.start();
    this.fire();
    return session;
  }

  async restartSession(key: string): Promise<void> {
    const session = this.sessions.get(key);
    if (!session) return;
    try {
      await this.ensureLaunch(true);
    } catch {
      // start() will surface the launch error in the session state
    }
    await session.restart();
    this.fire();
  }

  async closeSession(key: string): Promise<void> {
    const session = this.sessions.get(key);
    if (!session) return;
    this.sessions.delete(key);
    this.fire();
    await session.dispose();
  }

  async disposeAll(): Promise<void> {
    const sessions = [...this.sessions.values()];
    this.sessions.clear();
    await Promise.allSettled(sessions.map((session) => session.dispose()));
    this.fire();
  }

  private fire(): void {
    this.changeEmitter.fire();
  }

  dispose(): void {
    void this.disposeAll();
    this.changeEmitter.dispose();
  }
}

function sameFile(a: string, b: string): boolean {
  const left = path.resolve(a);
  const right = path.resolve(b);
  return process.platform === "win32" ? left.toLowerCase() === right.toLowerCase() : left === right;
}
