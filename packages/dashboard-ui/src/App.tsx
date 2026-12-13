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
      <header className="sticky top-0 z-20 border-b border-[var(--color-border)] bg-[var(--color-bg)]/92 backdrop-blur-md">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-3 px-5 py-3">
          {/* Brand Altar */}
          <a
            href="/"
            onClick={(e) => {
              e.preventDefault();
              navigate("sanctum");
            }}
            className="flex items-center gap-3.5"
          >
            <MergeTridentMark size={40} />
            <div>
              <h1 className="font-display text-lg font-extrabold tracking-[0.14em] uppercase">
                <span className="mg-chiseled-gold">MERGE-GOD</span>
              </h1>
              <p className="font-mono text-xs text-[var(--color-text-subtle)]">
                UPTIME {formatUptime(uptimeMs)} ◆{" "}
                {snapshot ? `${snapshot.fleet.total_repos} VAULTS` : "SUMMONING STREAM..."}
              </p>
            </div>
          </a>

          {/* Page-based Journey Navigation */}
          <nav
            aria-label="Sanctum Pages"
            className="flex flex-wrap items-center border border-[var(--color-border)] bg-[var(--color-bg-elevated)] p-0.5"
          >
            <NavLink page="sanctum" active={route.page === "sanctum"} onNavigate={navigate} glyph="☉" label="Sanctum" />
            <NavLink page="sectors" active={route.page === "sectors"} onNavigate={navigate} glyph="◈" label="Sectors" />
            <NavLink page="ledger" active={route.page === "ledger"} onNavigate={navigate} glyph="≡" label="Ledger" />
            <NavLink page="vaults" active={route.page === "vaults"} onNavigate={navigate} glyph="⚔" label="Vaults" />
            <NavLink page="acolytes" active={route.page === "acolytes"} onNavigate={navigate} glyph="✦" label="Acolytes" />
            <NavLink
              page="alerts"
              active={route.page === "alerts"}
              onNavigate={navigate}
              glyph="⚡"
              label={problemAlertCount > 0 ? `Alerts (${problemAlertCount})` : "Alerts"}
              alert={problemAlertCount > 0}
            />
            <NavLink page="analysis" active={route.page === "analysis"} onNavigate={navigate} glyph="❖" label="Analysis" />
            <NavLink
              page="decrees"
              active={route.page === "decrees"}
              onNavigate={navigate}
              glyph="⚑"
              label={pendingCount > 0 ? `Decrees (${pendingCount})` : "Decrees"}
              alert={pendingCount > 0}
            />
          </nav>

          {/* Controls */}
          <div className="flex items-center gap-2">
            {snapshot?.worker_pool && (
              <div
                className="flex items-center gap-1 border border-[var(--color-border)] bg-[var(--color-bg)] px-2 py-1 font-mono text-xs"
                title={`Active workers: ${snapshot.worker_pool.active_workers} / Target: ${snapshot.worker_pool.target_workers}`}
              >
                <span className="text-[10px] tracking-wider text-[var(--color-text-subtle)] uppercase">Workers</span>
                <button
                  type="button"
                  disabled={snapshot.worker_pool.target_workers <= 0}
                  onClick={() => void setWorkers(Math.max(0, snapshot.worker_pool!.target_workers - 1))}
                  className="px-1.5 text-[var(--color-text-muted)] hover:text-[var(--color-primary-bright)] disabled:opacity-35"
                  aria-label="Decrease workers"
                >
                  −
                </button>
                <span className="min-w-[1.5rem] text-center font-semibold text-[var(--color-primary-bright)]">
                  {snapshot.worker_pool.target_workers}
                </span>
                <button
                  type="button"
                  disabled={snapshot.worker_pool.target_workers >= snapshot.worker_pool.max_workers}
                  onClick={() => void setWorkers(snapshot.worker_pool!.target_workers + 1)}
                  className="px-1.5 text-[var(--color-text-muted)] hover:text-[var(--color-primary-bright)] disabled:opacity-35"
                  aria-label="Increase workers"
                >
                  +
                </button>
              </div>
            )}
            <StreamPill status={status} />
            <button
              type="button"
              onClick={() => setPaused(!paused)}
              className="sanctum-btn px-3 py-1.5 text-xs"
            >
              {paused ? "▶ Resume" : "❚❚ Freeze"}
            </button>
            <button
              type="button"
              disabled={refreshing}
              onClick={() => void handleRefreshAll()}
              className="sanctum-btn sanctum-btn-gold px-3.5 py-1.5 text-xs"
            >
              {refreshing ? "Invoking..." : "↻ Refresh"}
            </button>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-7xl space-y-6 px-5 py-6">
        {lastError && (
          <OrnateFrame variant="crimson" title="Stream Disturbance">
            <p className="font-mono text-xs text-[var(--color-red)]">{lastError}</p>
          </OrnateFrame>
        )}

        {!snapshot ? (
          <OrnateFrame className="py-20 text-center">
            <div className="mx-auto mb-3 flex justify-center">
              <MergeTridentMark size={56} />
            </div>
            <p className="font-display text-sm font-bold tracking-[0.18em] text-[var(--color-primary-bright)] uppercase">
              Opening Conduit to the Sanctum...
            </p>
            <p className="mt-1 font-mono text-xs text-[var(--color-text-subtle)]">GET /api/events</p>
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

function NavLink({
  page,
  active,
  onNavigate,
  glyph,
  label,
  alert = false,
}: {
  page: PageId;
  active: boolean;
  onNavigate: (page: PageId) => void;
  glyph: string;
  label: string;
  alert?: boolean;
}) {
  return (
    <a
      href={buildPath(page)}
      onClick={(e) => {
        e.preventDefault();
        onNavigate(page);
      }}
      className={`inline-flex items-center gap-1.5 px-3 py-1.5 font-display text-xs font-semibold tracking-[0.1em] uppercase transition ${
        active
          ? "bg-gradient-to-b from-[#2f2517] to-[#1c160e] text-[var(--color-primary-bright)] shadow-[inset_0_1px_0_rgba(243,206,104,0.3)]"
          : alert
            ? "text-[var(--color-red)] hover:text-[var(--color-text)]"
            : "text-[var(--color-text-muted)] hover:text-[var(--color-text)]"
      }`}
    >
      <span aria-hidden="true">{glyph}</span>
      {label}
    </a>
  );
}

function StreamPill({ status }: { status: "connecting" | "connected" | "reconnecting" | "paused" }) {
  const styles = {
    connected: "border-[var(--color-primary)]/50 bg-[var(--color-primary)]/12 text-[var(--color-primary-bright)]",
    connecting: "border-[var(--color-cyan)]/40 bg-[var(--color-cyan)]/10 text-[var(--color-cyan)]",
    reconnecting: "border-[var(--color-amber)]/50 bg-[var(--color-amber)]/12 text-[var(--color-amber)]",
    paused: "border-[var(--color-border)] bg-[var(--color-surface)] text-[var(--color-text-muted)]",
  }[status];

  return (
    <span className={`inline-flex items-center gap-1.5 border px-2.5 py-1 font-display text-xs font-semibold tracking-[0.1em] uppercase ${styles}`}>
      <span className={`h-1.5 w-1.5 rotate-45 bg-current ${status === "connected" ? "animate-pulse" : ""}`} />
      {status}
    </span>
  );
}
