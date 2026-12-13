import { useEffect, useState } from "react";
import { OrnateFrame } from "./SacredSigil";

interface FailurePattern {
  category: string;
  count: number;
  share_pct: number;
  sample_errors: string[];
}

interface RepoProposal {
  repo_name: string;
  total_runs: number;
  failures: number;
  successes: number;
  failure_rate_pct: number;
  avg_duration_sec: number;
  dominant_category: string;
  chronic_prs: Array<{ pr_number: number; failures: number; last_error: string | null }>;
  suggested_validations: string[];
  suggested_commandment_rules: string[];
  suggested_queue_tuning: string[];
  pushback_issue_title: string;
  pushback_issue_body: string;
}

interface OnlineAnalysisResponse {
  generated_at: string;
  window_runs: number;
  total_failures: number;
  total_successes: number;
  overall_success_rate_pct: number;
  recommended_model: { provider: string; model: string; reason: string } | null;
  failure_patterns: FailurePattern[];
  repo_proposals: RepoProposal[];
  queue_self_improvements: string[];
}

interface AnalysisPageProps {
  onSelectRepo: (repoName: string) => void;
}

export function AnalysisPage({ onSelectRepo }: AnalysisPageProps) {
  const [report, setReport] = useState<OnlineAnalysisResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [copiedRepo, setCopiedRepo] = useState<string | null>(null);

  const loadAnalysis = async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch("/api/analysis?limit=200");
      if (!res.ok) throw new Error();
      setReport((await res.json()) as OnlineAnalysisResponse);
    } catch {
      setError("Couldn’t load recent runs. Refresh the analysis to try again.");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadAnalysis();
  }, []);

  const copyProposal = async (proposal: RepoProposal) => {
    const text = `# ${proposal.pushback_issue_title}\n\n${proposal.pushback_issue_body}`;
    try {
      await navigator.clipboard.writeText(text);
      setError(null);
      setCopiedRepo(proposal.repo_name);
      setTimeout(() => setCopiedRepo(null), 2000);
    } catch {
      setError("Couldn’t copy the draft. Check clipboard permissions and try again.");
    }
  };

  return (
    <div className="space-y-6">
      <OrnateFrame
        title="Queue analysis"
        subtitle="Review recurring failures and suggested fixes from the last 200 runs."
        right={
          <button
            type="button"
            onClick={() => void loadAnalysis()}
            disabled={loading}
            className="sanctum-btn px-3 text-xs"
          >
            {loading ? "Analyzing…" : "Refresh analysis"}
          </button>
        }
      >
        {error && <p role="alert" className="mb-4 text-sm text-[var(--color-red)]">{error}</p>}
        {!report ? (
          <p className="py-8 text-center font-mono text-xs text-[var(--color-text-muted)]">
            {loading ? "Loading recent runs…" : null}
          </p>
        ) : (
          <div className="space-y-5">
            {/* Summary strip */}
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 text-sm">
              <div className="rounded-lg border border-[var(--color-border)] bg-[var(--color-bg)]/70 p-3">
                <div className="text-xs text-[var(--color-text-subtle)]">Runs analyzed</div>
                <div className="mt-1 text-lg font-bold text-[var(--color-primary-bright)]">{report.window_runs}</div>
              </div>
              <div className="rounded-lg border border-[var(--color-border)] bg-[var(--color-bg)]/70 p-3">
                <div className="text-xs text-[var(--color-text-subtle)]">Success rate</div>
                <div className="mt-1 text-lg font-bold text-[var(--color-green)]">{report.window_runs ? `${report.overall_success_rate_pct}%` : "—"}</div>
              </div>
              <div className="rounded-lg border border-[var(--color-border)] bg-[var(--color-bg)]/70 p-3">
                <div className="text-xs text-[var(--color-text-subtle)]">Failed runs</div>
                <div className="mt-1 text-lg font-bold text-[var(--color-red)]">{report.total_failures}</div>
              </div>
              <div className="rounded-lg border border-[var(--color-border)] bg-[var(--color-bg)]/70 p-3">
                <div className="text-xs text-[var(--color-text-subtle)]">Suggested model</div>
                <div className="mt-1 truncate text-sm font-bold text-[var(--color-cyan)]">
                  {report.recommended_model ? report.recommended_model.model : "—"}
                </div>
                {report.recommended_model && (
                  <div className="text-xs text-[var(--color-text-muted)]">{report.recommended_model.reason}</div>
                )}
              </div>
            </div>

            {/* Failure patterns */}
            <div>
              <h3 className="mb-2 text-sm font-semibold text-[var(--color-primary-bright)]">
                Failures by cause
              </h3>
              <div className="grid grid-cols-1 gap-2 md:grid-cols-2 lg:grid-cols-3">
                {report.failure_patterns.length === 0 && <p className="text-sm text-[var(--color-text-muted)]">No failures recorded.</p>}
                {report.failure_patterns.map((p) => (
                  <div
                    key={p.category}
                    className="rounded-lg border border-[var(--color-border)] bg-[var(--color-bg)]/70 p-3 font-mono text-xs"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-[var(--color-text)]">{p.category.replaceAll("_", " ")}</span>
                      <span className="text-[var(--color-red)]">
                        {p.count} ({p.share_pct}%)
                      </span>
                    </div>
                    {p.sample_errors[0] && (
                      <p className="mt-2 line-clamp-2 text-xs text-[var(--color-text-muted)]">
                        {p.sample_errors[0]}
                      </p>
                    )}
                  </div>
                ))}
              </div>
            </div>

            <div>
              <h3 className="mb-2 text-sm font-semibold text-[var(--color-primary-bright)]">
                Suggested fixes by repository ({report.repo_proposals.length})
              </h3>
              <div className="space-y-3">
                {report.repo_proposals.length === 0 && <p className="text-sm text-[var(--color-text-muted)]">No repository changes suggested.</p>}
                {report.repo_proposals.map((prop) => (
                  <div
                    key={prop.repo_name}
                    className="rounded-lg border border-[var(--color-border)] bg-[var(--color-bg)]/70 p-4 text-sm"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          onClick={() => onSelectRepo(prop.repo_name)}
                          className="text-sm font-semibold text-[var(--color-primary-bright)] hover:underline"
                        >
                          {prop.repo_name}
                        </button>
                        <span className="border border-[var(--color-red)]/50 bg-[var(--color-red)]/12 px-2 py-0.5 text-xs text-[var(--color-red)]">
                          {prop.failures}/{prop.total_runs} failed ({prop.failure_rate_pct}%)
                        </span>
                        <span className="border border-[var(--color-amber)]/50 bg-[var(--color-amber)]/12 px-2 py-0.5 text-xs text-[var(--color-amber)]">
                          {prop.dominant_category.replaceAll("_", " ")}
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={() => void copyProposal(prop)}
                        className="sanctum-btn px-3 text-xs"
                      >
                        {copiedRepo === prop.repo_name ? "Copied" : "Copy issue draft"}
                      </button>
                    </div>

                    {prop.chronic_prs.length > 0 && (
                      <div className="mt-2 flex flex-wrap items-center gap-2 text-xs">
                        <span className="text-[var(--color-text-subtle)]">Repeated failures</span>
                        {prop.chronic_prs.map((pr) => (
                          <span
                            key={pr.pr_number}
                            className="border border-[var(--color-border)] bg-[var(--color-bg-elevated)] px-2 py-0.5 text-[var(--color-text-muted)]"
                            title={pr.last_error ?? undefined}
                          >
                            #{pr.pr_number} ({pr.failures}x)
                          </span>
                        ))}
                      </div>
                    )}

                    <div className="mt-3 grid grid-cols-1 gap-3 md:grid-cols-2">
                      <div>
                        <div className="text-xs text-[var(--color-cyan)]">
                          Checks to add
                        </div>
                        <ul className="mt-2 list-disc space-y-1 pl-4 text-sm text-[var(--color-text-muted)]">
                          {prop.suggested_validations.map((v, i) => (
                            <li key={i}>{v}</li>
                          ))}
                        </ul>
                      </div>
                      <div>
                        <div className="text-xs text-[var(--color-primary-bright)]">
                          Queue changes
                        </div>
                        <ul className="mt-2 list-disc space-y-1 pl-4 text-sm text-[var(--color-text-muted)]">
                          {[...prop.suggested_commandment_rules, ...prop.suggested_queue_tuning].map((r, i) => (
                            <li key={i}>{r}</li>
                          ))}
                        </ul>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}
      </OrnateFrame>
    </div>
  );
}
