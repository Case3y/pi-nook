import * as React from "react";
import { post } from "../api";
import type {
  HistoryScope,
  HistorySession,
  HostToSessionsMessage,
  PiLaunchInfo,
  SessionSummary,
  SessionsToHostMessage,
} from "../../shared/protocol";

const Icon = ({ path, size = 16 }: { path: string; size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
    <path d={path} />
  </svg>
);

const ICONS = {
  plus: "M12 5v14M5 12h14",
  terminal: "M4 17l6-5-6-5M12 19h8",
  refresh: "M20 11a8 8 0 10-2.3 5.7M20 5v6h-6",
  close: "M6 6l12 12M18 6L6 18",
  trash: "M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v6M14 11v6",
  clock: "M12 7v5l3 2M21 12a9 9 0 11-18 0 9 9 0 0118 0z",
};

function basename(path: string): string {
  const parts = path.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] ?? path;
}

function formatRelative(timestamp: number): string {
  const diff = Date.now() - timestamp;
  if (!Number.isFinite(diff)) return "";
  const seconds = Math.max(0, Math.floor(diff / 1000));
  if (seconds < 60) return "just now";
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days}d ago`;
  const date = new Date(timestamp);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

export function App() {
  const [sessions, setSessions] = React.useState<SessionSummary[]>([]);
  const [history, setHistory] = React.useState<HistorySession[]>([]);
  const [scope, setScope] = React.useState<HistoryScope>("workspace");
  const [pi, setPi] = React.useState<PiLaunchInfo>({ found: false });
  const [workspaceName, setWorkspaceName] = React.useState<string | undefined>(undefined);
  const [loaded, setLoaded] = React.useState(false);

  React.useEffect(() => {
    const onMessage = (event: MessageEvent<HostToSessionsMessage>) => {
      const message = event.data;
      if (!message || typeof message !== "object") return;
      if (message.type === "sessions") {
        setSessions(message.sessions);
        setPi(message.pi);
        setWorkspaceName(message.workspaceName);
        setLoaded(true);
      } else if (message.type === "history") {
        setHistory(message.sessions);
        setScope(message.scope);
      }
    };
    window.addEventListener("message", onMessage);
    post({ type: "ready" } satisfies SessionsToHostMessage);
    return () => window.removeEventListener("message", onMessage);
  }, []);

  const hasAnything = sessions.length > 0 || history.length > 0;

  return (
    <div className="sessions-app">
      <div className="sessions-toolbar">
        <button className="new-button" onClick={() => post({ type: "newSession" } satisfies SessionsToHostMessage)}>
          <Icon path={ICONS.plus} size={14} />
          <span>New Session</span>
        </button>
        <div className="toolbar-icons">
          <button className="icon-button" title="Refresh" onClick={() => post({ type: "refresh" } satisfies SessionsToHostMessage)}>
            <Icon path={ICONS.refresh} size={15} />
          </button>
          <button className="icon-button" title="Open Pi in terminal" onClick={() => post({ type: "openInTerminal" } satisfies SessionsToHostMessage)}>
            <Icon path={ICONS.terminal} size={15} />
          </button>
        </div>
      </div>

      {loaded && !pi.found ? (
        <div className="install-card">
          <div className="install-title">Pi is not available in this environment</div>
          <div className="install-text">{pi.error ?? "Pi was not found on PATH."}</div>
          <div className="install-hint">
            Pi runs where this VS Code window is connected (local machine, remote server, or container).
          </div>
          <div className="install-actions">
            <button className="button" onClick={() => post({ type: "installPi" } satisfies SessionsToHostMessage)}>
              Install Pi
            </button>
            <button className="button button-secondary" onClick={() => post({ type: "refresh" } satisfies SessionsToHostMessage)}>
              Retry
            </button>
          </div>
          <div className="install-hint">
            Or set <code>piNook.piPath</code> in Settings to the path of your <code>pi</code> executable.
          </div>
        </div>
      ) : null}

      <div className="sessions-list">
        {!hasAnything ? (
          <div className="sessions-empty">
            <div className="sessions-empty-title">No sessions yet</div>
            <div className="sessions-empty-text">Start a session to chat with Pi in {workspaceName ?? "this workspace"}.</div>
          </div>
        ) : null}

        {sessions.map((session) => (
          <div
            key={session.key}
            className="session-item"
            role="button"
            tabIndex={0}
            onClick={() => post({ type: "openSession", key: session.key } satisfies SessionsToHostMessage)}
            onKeyDown={(event) => {
              if (event.key === "Enter" || event.key === " ") {
                event.preventDefault();
                post({ type: "openSession", key: session.key } satisfies SessionsToHostMessage);
              }
            }}
          >
            <span className={`session-dot session-dot-${session.status}`} />
            <div className="session-main">
              <div className="session-title">{session.title}</div>
              <div className="session-meta">
                <span className="session-cwd" title={session.cwd}>
                  {basename(session.cwd)}
                </span>
                <span className="session-sep">·</span>
                <span>{session.status}</span>
                {session.messageCount > 0 ? (
                  <>
                    <span className="session-sep">·</span>
                    <span>{session.messageCount} msgs</span>
                  </>
                ) : null}
              </div>
            </div>
            <button
              className="session-close"
              title="Close session"
              onClick={(event) => {
                event.stopPropagation();
                post({ type: "closeSession", key: session.key } satisfies SessionsToHostMessage);
              }}
            >
              <Icon path={ICONS.close} size={13} />
            </button>
          </div>
        ))}

        {history.length > 0 || scope === "all" ? (
          <>
            <div className="section-header">
              <div className="section-title">History</div>
              <div className="scope-toggle">
                <button
                  className={`scope-button ${scope === "workspace" ? "scope-button-active" : ""}`}
                  onClick={() => post({ type: "refreshHistory", scope: "workspace" } satisfies SessionsToHostMessage)}
                >
                  Workspace
                </button>
                <button
                  className={`scope-button ${scope === "all" ? "scope-button-active" : ""}`}
                  onClick={() => post({ type: "refreshHistory", scope: "all" } satisfies SessionsToHostMessage)}
                >
                  All
                </button>
              </div>
            </div>
            {history.map((item) => (
              <div
                key={item.path}
                className={`session-item history-item ${item.active ? "history-item-active" : ""}`}
                role="button"
                tabIndex={0}
                title={item.path}
                onClick={() => post({ type: "resumeSession", path: item.path } satisfies SessionsToHostMessage)}
                onKeyDown={(event) => {
                  if (event.key === "Enter" || event.key === " ") {
                    event.preventDefault();
                    post({ type: "resumeSession", path: item.path } satisfies SessionsToHostMessage);
                  }
                }}
              >
                <span className="history-icon">
                  <Icon path={ICONS.clock} size={13} />
                </span>
                <div className="session-main">
                  <div className="session-title">{item.title}</div>
                  <div className="session-meta">
                    {scope === "all" && item.cwd ? (
                      <>
                        <span className="session-cwd" title={item.cwd}>
                          {basename(item.cwd)}
                        </span>
                        <span className="session-sep">·</span>
                      </>
                    ) : null}
                    <span>{formatRelative(item.updatedAt)}</span>
                    {item.messageCount > 0 ? (
                      <>
                        <span className="session-sep">·</span>
                        <span>{item.messageCount} msgs</span>
                      </>
                    ) : null}
                    {item.active ? (
                      <>
                        <span className="session-sep">·</span>
                        <span className="history-active-badge">open</span>
                      </>
                    ) : null}
                  </div>
                </div>
                <button
                  className="session-close"
                  title="Delete session"
                  onClick={(event) => {
                    event.stopPropagation();
                    post({ type: "deleteSession", path: item.path } satisfies SessionsToHostMessage);
                  }}
                >
                  <Icon path={ICONS.trash} size={13} />
                </button>
              </div>
            ))}
          </>
        ) : null}
      </div>

      {loaded && pi.found ? (
        <div className="sessions-footer" title={pi.command}>
          Pi {pi.version ?? ""}
        </div>
      ) : null}
    </div>
  );
}
