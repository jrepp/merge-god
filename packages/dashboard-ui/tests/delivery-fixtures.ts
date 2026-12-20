import { RepoMonitor } from "../../../dashboard_runtime";
import { buildDashboardSnapshot } from "../../../dashboard_projections";
import type { DeliveryPhase } from "../src/types";

export const fixtureTime = new Date("2026-12-01T00:00:00Z");

export function deliveryRepo(phase: DeliveryPhase, number = 42) {
  const monitor = new RepoMonitor({ repoConfig: { name: `example/validation-service-${number}`, path: `/tmp/repo-${number}` }, scriptPath: "pr-loop.ts" });
  const repo = monitor.toSnapshot();
  repo.delivery = {
    pr_number: number, title: "Preserve repository validation during template sync",
    phase, detail: phase === "blocked" ? "Independent reviewer approval is required. The branch is published and CI is green; no merge has been performed."
      : phase === "preserved" ? "Unfinished local fixes are retained. Resume the recovered worktree before attempting a landing."
      : phase === "merged" ? "GitHub confirms the PR is merged."
      : "Restoring the repository-owned validation hooks. Current activity is not a passed gate.",
    published: ["waiting_ci", "landing", "merged", "blocked"].includes(phase),
    merge_verified: phase === "merged", recovery_path: phase === "preserved" ? "/recovery/example/worktree" : null,
    updated_at: fixtureTime.toISOString(),
  };
  if (!["blocked", "merged", "preserved", "changes_requested"].includes(phase)) {
    repo.processing_pr = { number, title: repo.delivery.title, mode: "for-review", head_branch: "feature", base_branch: "main", started_at: fixtureTime.toISOString() };
    repo.agent_running = true;
  }
  if (phase === "changes_requested") {
    repo.is_problem = true;
    repo.delivery.review_url = "https://example.test/owner/repo/pull/42#pullrequestreview-1";
    repo.delivery.detail = "Blocking review comments are published with high-confidence evidence. Address the findings and obtain explicit re-review/unpark; this is not a worker crash or a landing.";
  }
  return repo;
}

export function deliveryFixture(mode: "active" | "blocked" | "merged" | "idle" | "quiet" | "review_park" = "active") {
  const repos = mode === "idle" ? [] : mode === "active"
    ? [deliveryRepo("fixing"), deliveryRepo("waiting_ci", 43)]
    : mode === "quiet" ? [deliveryRepo("validating")]
    : mode === "blocked" ? [deliveryRepo("blocked"), deliveryRepo("preserved", 43)]
    : mode === "review_park" ? [deliveryRepo("changes_requested")]
    : [deliveryRepo("merged")];
  return buildDashboardSnapshot(fixtureTime, repos);
}
