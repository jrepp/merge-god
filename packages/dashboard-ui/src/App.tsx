import { useEffect, useState } from "react";
import {
  Activity,
  Bot,
  GitPullRequest,
  Pause,
  Play,
  Radio,
  RefreshCw,
} from "lucide-react";
import { useDashboardStream } from "./hooks/useDashboardStream";
import { formatUptime } from "./lib/format";
import { ConfirmationBanner } from "./components/ConfirmationBanner";
import { FleetOverview } from "./components/FleetOverview";
import { RepoDetailView } from "./components/RepoDetailView";
import { AgentActivityView } from "./components/AgentActivityView";
import { Logo } from "./components/Logo";

type TabId = "fleet" | "repos" | "agents";

export function App() {
  const {
    snapshot,
    status,
    paused,
    lastError,
    setPaused,
    refreshAll,
    refreshRepo,
    confirmRepo,
    startRepo,
    stopRepo,
  } = useDashboardStream();

  const [tab, setTab] = useState<TabId>("fleet");
  const [selectedRepo, setSelectedRepo] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [refreshing, setRefreshing] = useState(false);

  useEffect(() => {
    const id = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);

  const handleSelectRepo = (name: string) => {
    setSelectedRepo(name);
    setTab("repos");
  };

  const handleRefreshAll = async () => {
    setRefreshing(true);
    try {
      await refreshAll();
    } finally {
      setRefreshing(false);
    }
  };

  const uptimeMs = snapshot ? Math.max(0, nowMs - Date.parse(snapshot.started_at)) : 0;

  return (
    <div className="min-h-screen bg-[var(--color-bg)] text-[var(--color-text)]">
      <header className="sticky top-0 z-20 border-b border-[var(--color-border-subtle)] bg-[var(--color-bg)]/85 backdrop-blur-md">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-3 px-4 py-3">
          <div className="flex items-center gap-3">
            <Logo size={32} />
            <div>
              <h1 className="text-sm font-bold tracking-tight text-[var(--color-text)]">
                merge<span className="mg-gradient-text">-god</span>{" "}
                <span className="font-normal text-[var(--color-text-muted)]">Live Control Plane</span>
              </h1>
              <p className="font-mono text-xs text-[var(--color-text-subtle)]">
                Uptime {formatUptime(uptimeMs)} · {snapshot ? `${snapshot.fleet.total_repos} repos` : "connecting..."}
              </p>
            </div>
          </div>

          <nav className="flex items-center gap-1 rounded-full border border-[var(--color-border-subtle)] bg-[var(--color-surface)] p-1">
            <TabButton
              active={tab === "fleet"}
              onClick={() => setTab("fleet")}
              icon={<Activity className="h-3.5 w-3.5" />}
              label="Fleet"
            />
            <TabButton
              active={tab === "repos"}
              onClick={() => setTab("repos")}
              icon={<GitPullRequest className="h-3.5 w-3.5" />}
              label="Repositories"
            />
            <TabButton
              active={tab === "agents"}
              onClick={() => setTab("agents")}
              icon={<Bot className="h-3.5 w-3.5" />}
              label="Agents"
            />
          </nav>

          <div className="flex items-center gap-2">
            <StreamPill status={status} />
            <button
              type="button"
              onClick={() => setPaused(!paused)}
              className="inline-flex items-center gap-1.5 rounded-full border border-[var(--color-border)] bg-[var(--color-surface)] px-3 py-1.5 text-xs font-medium text-[var(--color-text)] transition hover:border-[var(--color-primary)] hover:bg-[var(--color-surface-2)]"
            >
              {paused ? (
                <Play className="h-3.5 w-3.5 text-[var(--color-primary-bright)]" />
              ) : (
                <Pause className="h-3.5 w-3.5 text-[var(--color-amber)]" />
              )}
              {paused ? "Resume" : "Pause"}
            </button>
            <button
              type="button"
              disabled={refreshing}
              onClick={() => void handleRefreshAll()}
              className="inline-flex items-center gap-1.5 rounded-full border border-[var(--color-border)] bg-[var(--color-surface)] px-3 py-1.5 text-xs font-medium text-[var(--color-text)] transition hover:border-[var(--color-primary)] hover:bg-[var(--color-surface-2)] disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? "animate-spin" : ""}`} />
              Refresh
            </button>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-7xl space-y-6 px-4 py-6">
        {lastError && (
          <div className="rounded-xl border border-[var(--color-red)]/40 bg-[var(--color-red)]/10 px-4 py-2.5 text-xs text-[var(--color-red)]">
            Stream error: {lastError}
          </div>
        )}

        {!snapshot ? (
          <div className="mg-card flex flex-col items-center justify-center py-24 text-center">
            <Radio className="h-8 w-8 animate-pulse text-[var(--color-primary-bright)]" />
            <p className="mt-3 text-sm font-medium text-[var(--color-text)]">Connecting to live SSE stream...</p>
            <p className="mt-1 font-mono text-xs text-[var(--color-text-subtle)]">GET /api/events</p>
          </div>
        ) : (
          <>
            <ConfirmationBanner
              confirmations={snapshot.pending_confirmations}
              onConfirm={confirmRepo}
            />

            {tab === "fleet" && (
              <FleetOverview
                snapshot={snapshot}
                nowMs={nowMs}
                onSelectRepo={handleSelectRepo}
              />
            )}

            {tab === "repos" && (
              <RepoDetailView
                repos={snapshot.repos}
                selectedRepoName={selectedRepo}
                nowMs={nowMs}
                onSelectRepo={setSelectedRepo}
                onRefreshRepo={refreshRepo}
                onStartRepo={startRepo}
                onStopRepo={stopRepo}
              />
            )}

            {tab === "agents" && (
              <AgentActivityView
                repos={snapshot.repos}
                selectedRepoName={selectedRepo}
                nowMs={nowMs}
                onSelectRepo={setSelectedRepo}
              />
            )}
          </>
        )}
      </main>
    </div>
  );
}

function TabButton({
  active,
  onClick,
  icon,
  label,
}: {
  active: boolean;
  onClick: () => void;
  icon: React.ReactNode;
  label: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-medium transition ${
        active
          ? "bg-[var(--color-surface-2)] text-[var(--color-primary-bright)] ring-1 ring-[var(--color-border)]"
          : "text-[var(--color-text-muted)] hover:text-[var(--color-text)]"
      }`}
    >
      {icon}
      {label}
    </button>
  );
}

function StreamPill({ status }: { status: "connecting" | "connected" | "reconnecting" | "paused" }) {
  const styles = {
    connected: "border-[var(--color-primary)]/40 bg-[var(--color-primary)]/15 text-[var(--color-primary-bright)]",
    connecting: "border-[var(--color-cyan)]/30 bg-[var(--color-cyan)]/10 text-[var(--color-cyan)]",
    reconnecting: "border-[var(--color-amber)]/40 bg-[var(--color-amber)]/15 text-[var(--color-amber)]",
    paused: "border-[var(--color-border)] bg-[var(--color-surface)] text-[var(--color-text-muted)]",
  }[status];

  return (
    <span className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium capitalize ${styles}`}>
      <span className={`h-1.5 w-1.5 rounded-full bg-current ${status === "connected" ? "animate-pulse" : ""}`} />
      {status}
    </span>
  );
}
