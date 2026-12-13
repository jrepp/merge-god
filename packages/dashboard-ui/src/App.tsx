import {
  Bell, Bot, ChartNoAxesColumn, CircleCheck, FolderGit2, GitPullRequest,
  LayoutDashboard, ListOrdered, Pause, Play, RefreshCw, type LucideIcon,
} from "lucide-react";
import { useEffect, useState } from "react";
import { useDashboardStream } from "./hooks/useDashboardStream";
import { buildPath, useDashboardRoute, type PageId } from "./hooks/useRoute";
import { formatUptime } from "./lib/format";
import { ConfirmationBanner } from "./components/ConfirmationBanner";
import { SanctumOverviewPage } from "./components/SanctumOverviewPage";
import { SectorsPage } from "./components/SectorsPage";
import { LedgerPage } from "./components/LedgerPage";
import { RepoDetailView } from "./components/RepoDetailView";
import { AgentActivityView } from "./components/AgentActivityView";
import { AlertsPage, isProblemPriority } from "./components/AlertsPage";
import { AnalysisPage } from "./components/AnalysisPage";
import { DecreesPage } from "./components/DecreesPage";
import { MergeTridentMark, OrnateFrame } from "./components/SacredSigil";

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
    restartRepo,
    setWorkers,
  } = useDashboardStream();

  const { route, navigate } = useDashboardRoute();
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [refreshing, setRefreshing] = useState(false);

  useEffect(() => {
    const id = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);

  const handleRefreshAll = async () => {
    setRefreshing(true);
    try {
      await refreshAll();
    } finally {
      setRefreshing(false);
    }
  };

  const uptimeMs = snapshot ? Math.max(0, nowMs - Date.parse(snapshot.started_at)) : 0;
  const pendingCount = snapshot?.pending_confirmations.length ?? 0;
  const notifications = snapshot?.notifications ?? [];
  const problemAlertCount = notifications.filter((n) => isProblemPriority(n.priority)).length;

  return (
    <div className="min-h-screen bg-[var(--color-bg)] text-[var(--color-text)]">
      <header className="z-20 border-b border-[var(--color-border)] bg-[var(--color-bg)]/95 backdrop-blur-md md:sticky md:top-0">
        <div className="mx-auto max-w-7xl px-4 sm:px-6">
          <div className="flex flex-wrap items-center justify-between gap-3 py-3">
            <div className="flex items-center gap-3">
              <a href="/" className="flex items-center gap-2" onClick={(e) => {
                e.preventDefault();
                navigate("sanctum");
              }}>
                <MergeTridentMark size={40} />
                <h1 className="font-display text-lg font-bold tracking-wider text-[var(--color-primary-bright)]">Merge-God</h1>
              </a>
              <StreamPill status={status} />
              {snapshot && <span className="hidden font-mono text-xs text-[var(--color-text-subtle)] lg:inline">Up {formatUptime(uptimeMs)}</span>}
            </div>
            <div className="flex w-full items-center justify-between gap-2 sm:w-auto">
              {snapshot?.worker_pool && (
                <div
                  className="flex items-center rounded-lg border border-[var(--color-border)] bg-[var(--color-bg)] px-1 font-mono text-xs sm:gap-1 sm:px-2"
                  title={`Active workers: ${snapshot.worker_pool.active_workers} / Target: ${snapshot.worker_pool.target_workers}`}
                >
                  <span className="text-[var(--color-text-muted)]">Workers</span>
                  <button
                    type="button"
                    disabled={snapshot.worker_pool.target_workers <= 0}
                    onClick={() => void setWorkers(Math.max(0, snapshot.worker_pool!.target_workers - 1))}
                    className="size-8 text-[var(--color-text-muted)] hover:text-[var(--color-primary-bright)] disabled:opacity-35"
                    aria-label="Decrease workers"
                  >
                    −
                  </button>
                  <span className="min-w-4 text-center font-semibold text-[var(--color-primary-bright)]">
                    {snapshot.worker_pool.target_workers}
                  </span>
                  <button
                    type="button"
                    disabled={snapshot.worker_pool.target_workers >= snapshot.worker_pool.max_workers}
                    onClick={() => void setWorkers(snapshot.worker_pool!.target_workers + 1)}
                    className="size-8 text-[var(--color-text-muted)] hover:text-[var(--color-primary-bright)] disabled:opacity-35"
                    aria-label="Increase workers"
                  >
                    +
                  </button>
                </div>
              )}
              <button
                type="button"
                onClick={() => setPaused(!paused)}
                className="sanctum-btn px-2 py-2 text-xs sm:px-3"
                title={paused ? "Show the latest updates" : "Pause dashboard updates while workers continue running"}
              >
                {paused ? <Play size={14} /> : <Pause size={14} />}
                <span>{paused ? "Resume" : "Pause"}<span className="sr-only sm:not-sr-only"> updates</span></span>
              </button>
              <button
                type="button"
                disabled={refreshing}
                onClick={() => void handleRefreshAll()}
                className="sanctum-btn sanctum-btn-gold px-3 py-2 text-xs"
                title="Refresh all repositories"
              >
                <RefreshCw size={14} className={refreshing ? "motion-safe:animate-spin" : ""} />
                <span className="sr-only sm:not-sr-only">{refreshing ? "Refreshing…" : "Refresh all"}</span>
              </button>
            </div>
          </div>
          <nav aria-label="Dashboard" className="grid grid-cols-4 gap-x-1 md:flex md:flex-wrap md:gap-x-4 lg:gap-x-5">
            {pages.map(({ page, label, icon: Icon }) => {
              const count = page === "alerts" ? problemAlertCount : page === "decrees" ? pendingCount : 0;
              return (
                <a
                  key={page}
                  href={buildPath(page)}
                  aria-current={route.page === page ? "page" : undefined}
                  onClick={(e) => {
                    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
                    e.preventDefault();
                    navigate(page);
                  }}
                  className="flex flex-wrap items-center justify-center gap-1 border-b-2 border-transparent py-2 text-xs sm:gap-2 sm:py-3 sm:text-sm font-medium text-[var(--color-text-muted)] hover:text-[var(--color-text)] focus-visible:-outline-offset-2 aria-[current=page]:border-[var(--color-primary)] aria-[current=page]:text-[var(--color-primary-bright)]"
                >
                  <Icon size={16} aria-hidden="true" className="hidden lg:block" />
                  {page === "sectors" ? <><span className="sm:hidden">Repos</span><span className="hidden sm:inline">{label}</span></> : label}
                  {count > 0 && <span className="rounded-full text-xs text-[var(--color-red)] sm:bg-[var(--color-red)]/15 sm:px-2">{count}</span>}
                </a>
              );
            })}
          </nav>
        </div>
      </header>

      <main className="mx-auto max-w-7xl space-y-5 px-4 py-6 sm:px-6">
        {lastError && (
          <OrnateFrame variant="crimson" title="Dashboard update failed">
            <p className="font-mono text-xs text-[var(--color-red)]">{lastError}</p>
          </OrnateFrame>
        )}

        {!snapshot ? (
          <OrnateFrame className="py-20 text-center">
            <div className="mx-auto mb-3 flex justify-center">
              <MergeTridentMark size={56} />
            </div>
            <p className="text-sm font-semibold">
              Connecting to the dashboard…
            </p>
            <p className="mt-1 font-mono text-xs text-[var(--color-text-subtle)]">Waiting for repository data</p>
          </OrnateFrame>
        ) : (
          <>
            {route.page !== "decrees" && (
              <ConfirmationBanner
                confirmations={snapshot.pending_confirmations}
                onConfirm={confirmRepo}
              />
            )}

            {route.page === "sanctum" && (
              <SanctumOverviewPage
                nowMs={nowMs}
                snapshot={snapshot}
                onNavigate={navigate}
                onRestartRepo={restartRepo}
              />
            )}

            {route.page === "sectors" && (
              <SectorsPage
                repos={snapshot.repos}
                nowMs={nowMs}
                onSelectRepo={(name) => navigate("vaults", name)}
              />
            )}

            {route.page === "ledger" && (
              <LedgerPage
                priorityWork={snapshot.priority_work}
                recentSignals={snapshot.recent_signals}
                nowMs={nowMs}
                onSelectRepo={(name) => navigate("vaults", name)}
              />
            )}

            {route.page === "vaults" && (
              <RepoDetailView
                repos={snapshot.repos}
                selectedRepoName={route.repoName}
                nowMs={nowMs}
                onSelectRepo={(name) => navigate("vaults", name)}
                onRefreshRepo={refreshRepo}
                onStartRepo={startRepo}
                onStopRepo={stopRepo}
                onRestartRepo={restartRepo}
              />
            )}

            {route.page === "acolytes" && (
              <AgentActivityView
                repos={snapshot.repos}
                selectedRepoName={route.repoName}
                nowMs={nowMs}
                onSelectRepo={(name) => navigate("acolytes", name)}
                onRestartRepo={restartRepo}
              />
            )}

            {route.page === "alerts" && (
              <AlertsPage
                notifications={notifications}
                nowMs={nowMs}
                onSelectRepo={(name) => navigate("vaults", name)}
              />
            )}

            {route.page === "analysis" && (
              <AnalysisPage onSelectRepo={(name) => navigate("vaults", name)} />
            )}

            {route.page === "decrees" && (
              <DecreesPage
                confirmations={snapshot.pending_confirmations}
                onConfirm={confirmRepo}
              />
            )}
          </>
        )}
      </main>
    </div>
  );
}

const pages: { page: PageId; label: string; icon: LucideIcon }[] = [
  { page: "sanctum", label: "Overview", icon: LayoutDashboard },
  { page: "sectors", label: "Repositories", icon: FolderGit2 },
  { page: "ledger", label: "Queue", icon: ListOrdered },
  { page: "vaults", label: "PR details", icon: GitPullRequest },
  { page: "acolytes", label: "Agents", icon: Bot },
  { page: "alerts", label: "Alerts", icon: Bell },
  { page: "analysis", label: "Analysis", icon: ChartNoAxesColumn },
  { page: "decrees", label: "Approvals", icon: CircleCheck },
];

function StreamPill({ status }: { status: "connecting" | "connected" | "reconnecting" | "paused" }) {
  const [label, color] = {
    connected: ["Live", "text-[var(--color-green)]"],
    connecting: ["Connecting…", "text-[var(--color-cyan)]"],
    reconnecting: ["Reconnecting…", "text-[var(--color-amber)]"],
    paused: ["Paused", "text-[var(--color-text-muted)]"],
  }[status];

  return (
    <span role="status" className={`inline-flex items-center gap-2 text-xs font-medium ${color}`}>
      <span className="h-2 w-2 rounded-full bg-current" />
      {label}
    </span>
  );
}
