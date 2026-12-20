import { Archive, Eye, GitMerge, ShieldAlert, ShieldCheck, Timer, Upload, Wrench } from "lucide-react";
import type { DeliveryPhase, DeliveryProgress, RepoSnapshot, WorkerPoolSnapshot } from "../types";
import { formatAge } from "../lib/format";
import { OrnateFrame } from "./SacredSigil";

const phases = {
  changes_requested: { label: "Changes requested · parked", icon: ShieldAlert },
  reviewing: { label: "Reviewing intent & code", icon: Eye },
  fixing: { label: "Remediating locally", icon: Wrench },
  validating: { label: "Validating changes", icon: ShieldCheck },
  publishing: { label: "Publishing changes", icon: Upload },
  waiting_ci: { label: "Checking / waiting for CI", icon: Timer },
  landing: { label: "Attempting landing", icon: GitMerge },
  merged: { label: "Merged on GitHub", icon: GitMerge },
  blocked: { label: "Needs a decision or repair", icon: ShieldAlert },
  preserved: { label: "Work preserved · not landed", icon: Archive },
};

export function deliveryEntries(repos: RepoSnapshot[]) {
  return repos.filter((repo) => repo.enabled).flatMap((repo) => {
    const byPr = new Map<number, DeliveryProgress>();
    for (const entry of [...(repo.delivery_history ?? []), ...(repo.delivery ? [repo.delivery] : [])]) {
      const previous = byPr.get(entry.pr_number);
      if (!previous || previous.updated_at <= entry.updated_at) byPr.set(entry.pr_number, entry);
    }
    const activeWork = repo.processing_pr ?? repo.processing_issue;
    const activeNumber = Number(activeWork?.number);
    if (Number.isInteger(activeNumber) && activeNumber > 0 && !byPr.has(activeNumber)) {
      byPr.set(activeNumber, { pr_number: activeNumber, target_kind: repo.processing_issue ? "issue" : "pr", title: activeWork!.title,
        phase: repo.processing_issue ? "fixing" : "reviewing", detail: "Detailed work evidence is not available for this run yet. Tool activity alone does not confirm a fix, push, or merge.",
        updated_at: activeWork!.started_at, published: false, merge_verified: false, recovery_path: null });
    }
    return [...byPr.values()].map((entry) => ({ repo, entry, active: activeNumber === entry.pr_number }));
  }).sort((a, b) => Number(b.active) - Number(a.active) || b.entry.updated_at.localeCompare(a.entry.updated_at));
}

export function DeliveryBoard({ repos, nowMs, live = true, workers, onInspect }: {
  repos: RepoSnapshot[];
  nowMs: number;
  live?: boolean;
  workers?: WorkerPoolSnapshot;
  onInspect: (repoName: string) => void;
}) {
  const entries = deliveryEntries(repos);
  const available = repos.some((repo) => "delivery" in repo);
  const working = entries.filter((item) => item.active && !["merged", "blocked", "preserved", "changes_requested"].includes(item.entry.phase)).length;
  const merged = entries.filter((item) => item.entry.merge_verified).length;
  const blocked = entries.filter((item) => ["blocked", "preserved", "changes_requested"].includes(item.entry.phase)).length;
  const visible = entries.slice(0, Math.max(6, entries.filter((item) => item.active).length));
  return (
    <OrnateFrame title="The forge — PR delivery"
      subtitle="Review the intent. Repair what matters. Land the PR. Activity is not a passed gate."
      className="delivery-board"
      right={<span className="delivery-live">{live ? "Live work & recorded outcomes" : "Updates not live · last received evidence"}</span>}>
      {workers && workers.target_workers === 0 && <p role="status" className="delivery-dispatch">
        Dispatch paused · {workers.active_workers} active worker(s){workers.active_workers > 0 ? " finishing current work" : ""}.
        {workers.parked_reason && ` ${workers.parked_reason}`}
      </p>}
      <div className="delivery-counts">
        <div><strong>{working}</strong><span>Working now</span></div>
        <div><strong>{available ? merged : "—"}</strong><span>GitHub-confirmed merges</span></div>
        <div><strong>{available ? blocked : "—"}</strong><span>Blocked / preserved</span></div>
        <p>Recorded evidence in this service session, not historical run passes.</p>
      </div>
      {visible.length === 0 ? (
        <div className="delivery-empty">
          <GitMerge size={24} aria-hidden="true" />
          <div><h3>The forge stands ready.</h3><p>No PR delivery evidence recorded yet. Queue a PR with for-review or for-landing; a running process alone is not a landing.</p></div>
        </div>
      ) : (
        <div className="delivery-grid">
          {visible.map(({ repo, entry, active }) => {
            const phase = entry.phase === "merged" && !entry.merge_verified ? "landing" : entry.phase;
            const { label, icon: Icon } = phases[phase] ?? { label: "Delivery state unavailable · inspect evidence", icon: Eye };
            const age = repo.agent_telemetry?.last_activity_at;
            const quiet = active && age && nowMs - Date.parse(age) >= 300_000;
            return (
              <article key={`${repo.name}-${entry.pr_number}`} className="delivery-card" data-phase={phase}>
                <div className="delivery-card-heading">
                  <span className="delivery-phase"><Icon size={20} aria-hidden="true" />{label}</span>
                  <span className="delivery-time">{formatAge(entry.updated_at, nowMs)}</span>
                </div>
                <h3><button type="button" title={repo.name} onClick={() => onInspect(repo.name)}>{repo.name.split("/").at(-1)} <span>{entry.target_kind === "issue" ? "Issue " : ""}#{entry.pr_number}</span></button></h3>
                <p className="delivery-title">{entry.title}</p>
                <div className="delivery-evidence">
                  <span>{entry.merge_verified ? "GitHub-confirmed merge" : entry.published ? "Published changes verified · not merged" : "No new push verified"}</span>
                  {entry.recovery_path && <span>Recovery copy retained</span>}
                  {entry.review_url && <span>Blocking review published</span>}
                </div>
                <p className="delivery-detail">{entry.detail.length > 230 ? `${entry.detail.slice(0, 230)}…` : entry.detail}</p>
                {(entry.detail.length > 230 || entry.recovery_path) && <details><summary>Full evidence / blocker</summary><p>{entry.detail}</p>{entry.recovery_path && <code>{entry.recovery_path}</code>}</details>}
                {active && <ol className="delivery-steps" aria-label="Current activity, not completed gates">
                  {([['reviewing', 'Review'], ['fixing', 'Fix'], ['validating', 'Validate'], ['publishing', 'Publish'], ['waiting_ci', 'CI'], ['landing', 'Land']] as [DeliveryPhase, string][]).map(([id, text]) =>
                    <li key={id} aria-current={phase === id ? "step" : undefined}>{text}</li>)}
                </ol>}
                <div className="delivery-card-footer">
                  <span>{quiet ? "Quiet for 5+ minutes · check watchdog" : active && age ? `Agent activity ${formatAge(age, nowMs)}` : active ? repo.agent_running ? "Agent running · activity time unavailable" : "Preparing agent" : "Recorded outcome"}</span>
                  {entry.review_url && /^https:\/\//.test(entry.review_url) && <a className="sanctum-btn" href={entry.review_url} target="_blank" rel="noreferrer">Read blocking review ↗</a>}
                  <button type="button" className="sanctum-btn" aria-label={`Inspect evidence for ${repo.name} ${entry.target_kind === "issue" ? "issue" : "PR"} #${entry.pr_number}`} onClick={() => onInspect(repo.name)}>Inspect evidence →</button>
                </div>
              </article>
            );
          })}
        </div>
      )}
      {entries.length > visible.length && <p className="delivery-footnote">Showing {visible.length} of {entries.length} recorded PRs. Open Acolytes for repository run details.</p>}
    </OrnateFrame>
  );
}
