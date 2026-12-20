import { Activity, Pause, Play, RefreshCw } from "lucide-react";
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
import { OrnateFrame } from "./components/SacredSigil";

const seal = new URL("../../../site/public/favicon.svg", import.meta.url).href;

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
      <link rel="icon" type="image/svg+xml" href={seal} />
      <header className="z-20 border-b border-[var(--color-border)] bg-[var(--color-bg)]/95 backdrop-blur-md md:sticky md:top-0">
        <div className="mx-auto max-w-7xl px-4 sm:px-6">
          <div className="flex flex-wrap items-center justify-between gap-3 py-3">
            <div className="flex items-center gap-3">
              <a href="/" className="flex items-center gap-2" onClick={(e) => {
                e.preventDefault();
                navigate("sanctum");
              }}>
                <img src={seal} width={40} height={40} alt="" />
                <h1 className="font-display text-xl font-bold tracking-wider uppercase mg-chiseled-gold">Merge-God</h1>
              </a>
              <StreamPill status={status} />
              {snapshot && <span className="hidden font-mono text-xs text-[var(--color-text-subtle)] lg:inline">Up {formatUptime(uptimeMs)}</span>}
            </div>
            <div className="flex w-full items-center justify-between gap-2 sm:w-auto">
              {snapshot?.worker_pool && (
                <div
                  className="flex items-center gap-1 font-mono text-xs sm:gap-2"
                  title={`Active workers: ${snapshot.worker_pool.active_workers} / Target: ${snapshot.worker_pool.target_workers}`}
                >
                  <span className="text-[var(--color-text-muted)]">Workers</span>
                  <button
                    type="button"
                    disabled={snapshot.worker_pool.target_workers <= 0}
                    onClick={() => void setWorkers(Math.max(0, snapshot.worker_pool!.target_workers - 1))}
                    className="sanctum-btn size-8 text-sm"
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
                    className="sanctum-btn size-8 text-sm"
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
          <nav aria-label="Dashboard" className="grid grid-cols-4 gap-1 pb-2 md:grid-cols-8">
            {pages.map(({ page, label, name }) => {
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
                  className="sanctum-tab"
                  aria-label={`${name} · ${label}${count ? ` (${count})` : ""}`}
                >
                  <span className="relic-icon" data-page={page} aria-hidden="true" />
                  <span>
                    <span className="block font-display font-bold">{name}</span>
                    <span className="block text-xs text-[var(--color-text-muted)]">
                      {page === "sectors" ? <><span className="lg:hidden">Repos</span><span className="hidden lg:inline">{label}</span></> : label}
                    </span>
                  </span>
                  {count > 0 && <span className="tab-count">{count}</span>}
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
              <img src={seal} width={56} height={56} alt="" />
            </div>
            <p className="text-sm font-semibold">
              Opening conduit to the Sanctum…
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
                live={status === "connected"}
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
                live={status === "connected"}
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

const pages: { page: PageId; name: string; label: string }[] = [
  { page: "sanctum", name: "Sanctum", label: "Overview" },
  { page: "sectors", name: "Sectors", label: "Repositories" },
  { page: "ledger", name: "Ledger", label: "Queue" },
  { page: "vaults", name: "Vaults", label: "PR details" },
  { page: "acolytes", name: "Acolytes", label: "Agents" },
  { page: "alerts", name: "Alerts", label: "Notices" },
  { page: "analysis", name: "Analysis", label: "Failures" },
  { page: "decrees", name: "Decrees", label: "Approvals" },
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
      {status === "paused" ? <Pause size={16} aria-hidden="true" /> : <Activity size={16} aria-hidden="true" />}
      {label}
    </span>
  );
}
