import type { DashboardSnapshot } from "../types";
import type { PageId } from "../hooks/useRoute";
import { OrnateFrame, SanctumAstrolabe } from "./SacredSigil";

interface SanctumOverviewPageProps {
  snapshot: DashboardSnapshot;
  onNavigate: (page: PageId, repoName?: string | null) => void;
}

export function SanctumOverviewPage({ snapshot, onNavigate }: SanctumOverviewPageProps) {
  const { fleet, priority_work, pending_confirmations } = snapshot;
  const ritualActive = fleet.active_repos > 0 || fleet.active_agents > 0 || fleet.active_workflows > 0;
  const hasRisk = fleet.problems > 0 || fleet.failing_ci > 0 || fleet.workflow_failed > 0;
  const queuedTotal = fleet.review_queue + fleet.landing_queue;

  return (
    <div className="space-y-6">
      {/* At-a-Glance Sanctum Altar */}
      <OrnateFrame
        title="Sanctum of the Merge"
        subtitle="At-a-glance state of the fleet — choose a stage below to drill in"
        variant={hasRisk && fleet.readiness === 0 ? "crimson" : "default"}
      >
        <div className="grid grid-cols-1 items-center gap-6 lg:grid-cols-12">
          <div className="space-y-3 lg:col-span-4">
            <PillarSection title="Covenant Fleet">
              <AltarRow label="Enabled Vaults" value={String(fleet.total_repos)} />
              <AltarRow label="Active Rites" value={String(fleet.active_repos)} accent="gold" />
              <AltarRow label="States Sealed" value={`${fleet.loaded_states} / ${fleet.total_repos}`} />
              <AltarRow label="Bound Agents" value={String(fleet.active_agents)} accent={fleet.active_agents > 0 ? "gold" : "muted"} />
            </PillarSection>

            <PillarSection title="Tribute Queues">
              <AltarRow label="for-review" value={String(fleet.review_queue)} accent={fleet.review_queue > 0 ? "gold" : "muted"} />
              <AltarRow label="for-landing" value={String(fleet.landing_queue)} accent={fleet.landing_queue > 0 ? "cyan" : "muted"} />
              <AltarRow label="untagged / skipped" value={String(fleet.skipped_queue)} accent="muted" />
            </PillarSection>
          </div>

          <div className="flex flex-col items-center justify-center lg:col-span-4">
            <SanctumAstrolabe readiness={fleet.readiness} active={ritualActive} hasRisk={hasRisk} />
            <div className="mt-3 flex items-center gap-4 font-mono text-xs text-[var(--color-text-muted)]">
              <span>
                ACTIVE{" "}
                <strong className="text-[var(--color-primary-bright)]">
                  {fleet.active_repos}/{fleet.total_repos}
                </strong>
              </span>
              <span className="text-[var(--color-border)]">◆</span>
              <span>
                QUEUED <strong className="text-[var(--color-primary-bright)]">{queuedTotal}</strong>
              </span>
            </div>
          </div>

          <div className="space-y-3 lg:col-span-4">
            <PillarSection title="Omens & Afflictions">
              <AltarRow label="Faulted Vaults" value={String(fleet.problems)} accent={fleet.problems > 0 ? "red" : "muted"} />
              <AltarRow label="Decrees Pending" value={String(fleet.confirmations)} accent={fleet.confirmations > 0 ? "amber" : "muted"} />
              <AltarRow label="Failing CI" value={String(fleet.failing_ci)} accent={fleet.failing_ci > 0 ? "red" : "muted"} />
              <AltarRow label="Sync Debt" value={String(fleet.sync_debt)} accent={fleet.sync_debt > 0 ? "amber" : "muted"} />
            </PillarSection>

            <PillarSection title="Completed Rites">
              <AltarRow label="PRs Processed" value={String(fleet.prs_processed)} />
              <AltarRow label="Succeeded / Failed" value={`${fleet.successes} / ${fleet.failures}`} />
              <AltarRow
                label="Success Rate"
                value={fleet.success_rate !== null ? `${fleet.success_rate}%` : "—"}
                accent={fleet.success_rate !== null && fleet.success_rate >= 80 ? "gold" : "muted"}
              />
            </PillarSection>
          </div>
        </div>
      </OrnateFrame>

      {/* User Journey Stage Cards — jump straight to where things are at */}
      <OrnateFrame
        title="Operational User Journeys"
        subtitle="Each stage of the PR landing lifecycle has its own dedicated page"
      >
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <JourneyCard
            step="I"
            title="Fleet & Sectors"
            metric={`${fleet.total_repos} vaults`}
            statusText={fleet.problems > 0 ? `${fleet.problems} faulted` : `${fleet.active_repos} active`}
            alert={fleet.problems > 0}
            description="Scan every repository's live health, filter faults, and pick a vault."
            onClick={() => onNavigate("sectors")}
          />
          <JourneyCard
            step="II"
            title="Priority Ledger"
            metric={`${priority_work.length} items`}
            statusText={`${queuedTotal} PRs queued`}
            alert={false}
            description="See what demands attention first alongside the real-time chronicle."
            onClick={() => onNavigate("ledger")}
          />
          <JourneyCard
            step="III"
            title="Agent Execution"
            metric={`${fleet.active_agents} live`}
            statusText={`${fleet.prs_processed} completed`}
            alert={false}
            description="Inspect summoned pi agents, live observations, and invocation grimoire."
            onClick={() => onNavigate("acolytes")}
          />
          <JourneyCard
            step="IV"
            title="Pending Decrees"
            metric={`${pending_confirmations.length} waiting`}
            statusText={pending_confirmations.length > 0 ? "Action required" : "All clear"}
            alert={pending_confirmations.length > 0}
            description="Sanction or banish gated high-risk actions without blocking the fleet."
            onClick={() => onNavigate("decrees")}
          />
        </div>
      </OrnateFrame>
    </div>
  );
}

function JourneyCard({
  step,
  title,
  metric,
  statusText,
  alert,
  description,
  onClick,
}: {
  step: string;
  title: string;
  metric: string;
  statusText: string;
  alert: boolean;
  description: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`sanctum-relic flex flex-col justify-between gap-3 p-4 text-left ${
        alert ? "border-[var(--color-red)]/60" : ""
      }`}
    >
      <div>
        <div className="flex items-center justify-between gap-2">
          <span className="font-display text-xs font-bold tracking-[0.16em] text-[var(--color-primary)] uppercase">
            Stage {step}
          </span>
          <span
            className={`font-mono text-xs ${
              alert ? "text-[var(--color-red)]" : "text-[var(--color-text-muted)]"
            }`}
          >
            {statusText}
          </span>
        </div>
        <h3 className="font-display mt-1.5 text-sm font-bold tracking-wide text-[var(--color-text)] uppercase">
          {title}
        </h3>
        <div className="font-display mt-1 text-2xl font-extrabold text-[var(--color-primary-bright)]">
          {metric}
        </div>
        <p className="mt-2 text-xs leading-relaxed text-[var(--color-text-muted)]">{description}</p>
      </div>
      <div className="border-t border-[var(--color-border-subtle)] pt-2 font-display text-xs font-semibold tracking-[0.12em] text-[var(--color-primary)] uppercase">
        Open Page →
      </div>
    </button>
  );
}

function PillarSection({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="border border-[var(--color-border-subtle)] bg-[var(--color-bg)]/70 p-3.5">
      <h3 className="mb-2 border-b border-[var(--color-border-subtle)] pb-1.5 font-display text-xs font-bold tracking-[0.16em] text-[var(--color-primary)] uppercase">
        {title}
      </h3>
      <div className="space-y-1.5">{children}</div>
    </div>
  );
}

function AltarRow({
  label,
  value,
  accent = "default",
}: {
  label: string;
  value: string;
  accent?: "default" | "gold" | "red" | "amber" | "cyan" | "muted";
}) {
  const valCls = {
    default: "text-[var(--color-text)]",
    gold: "text-[var(--color-primary-bright)]",
    red: "text-[var(--color-red)]",
    amber: "text-[var(--color-amber)]",
    cyan: "text-[var(--color-cyan)]",
    muted: "text-[var(--color-text-muted)]",
  }[accent];

  return (
    <div className="flex items-center justify-between gap-2 text-xs">
      <span className="text-[var(--color-text-muted)]">{label}</span>
      <span className={`font-mono font-semibold ${valCls}`}>{value}</span>
    </div>
  );
}
