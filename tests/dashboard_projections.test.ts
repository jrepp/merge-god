import { describe, test } from "node:test";
import assert from "node:assert/strict";

import {
  buildDashboardSnapshot,
  buildFleetOverview,
  buildPriorityWork,
  buildRecentSignals,
  buildWorkflowSnapshotDto,
  isProblemRepoSnapshot,
  isWorkflowProblem,
  statusKeyOf,
  type RepoSnapshot,
} from "../dashboard_projections";
import type { TrajectoryState } from "../trajectory";

function makeRepo(overrides: Partial<RepoSnapshot> = {}): RepoSnapshot {
  return {
    name: "repo-a",
    path: "/tmp/repo-a",
    repo: "owner/repo-a",
    enabled: true,
    watch_issues: false,
    interactive: true,
    status: "idle",
    status_key: "idle",
    is_problem: false,
    current_pr: null,
    current_action: null,
    last_update: "2026-12-11T00:00:00.000Z",
    stats: { prs_processed: 0, successes: 0, failures: 0, iteration: 0 },
    pr_queue: { for_review: [], for_landing: [], untagged: [] },
    processing_pr: null,
    agent_running: false,
    current_agent_invocation: null,
    agent_history: [],
    agent_observations: [],
    workflow_snapshot: null,
    workflow_state_error: null,
    repo_state_summary: null,
    state_loading: false,
    state_loaded: true,
    state_load_error: null,
    pending_confirmation: null,
    logs: [],
    ...overrides,
  };
}

describe("dashboard_projections", () => {
  test("statusKeyOf and problem detection", () => {
    assert.equal(statusKeyOf("error: failed to start"), "error");
    assert.equal(statusKeyOf("processing"), "processing");
    assert.equal(
      isProblemRepoSnapshot({ status_key: "crashed", pending_confirmation: null, state_load_error: null }),
      true,
    );
    assert.equal(
      isProblemRepoSnapshot({ status_key: "running", pending_confirmation: null, state_load_error: "boom" }),
      true,
    );
    assert.equal(
      isProblemRepoSnapshot({ status_key: "running", pending_confirmation: null, state_load_error: null }),
      false,
    );
  });

  test("buildFleetOverview aggregates queues, risk, and readiness", () => {
    const repos = [
      makeRepo({
        name: "alpha",
        status: "processing",
        status_key: "processing",
        agent_running: true,
        stats: { prs_processed: 4, successes: 3, failures: 1, iteration: 2 },
        pr_queue: {
          for_review: [{ number: 1, title: "Fix A", head_branch: "a", base_branch: "main", ci_status: "failure", ci_failing: true }],
          for_landing: [{ number: 2, title: "Fix B", head_branch: "b", base_branch: "main", ci_status: "success", ci_failing: false }],
          untagged: [],
        },
      }),
      makeRepo({
        name: "beta",
        status: "idle",
        status_key: "idle",
        repo_state_summary: {
          total_branches: 3,
          branches_with_prs: 2,
          branches_needing_sync: 1,
          failing_ci: 0,
          failing_ci_branches: [],
          out_of_sync_branches: [{ branch_name: "feat/x", needs_push: true, needs_pull: false }],
        },
      }),
      makeRepo({ name: "disabled-repo", enabled: false }),
    ];

    const fleet = buildFleetOverview(repos);
    assert.equal(fleet.total_repos, 2);
    assert.equal(fleet.active_repos, 1);
    assert.equal(fleet.active_agents, 1);
    assert.equal(fleet.review_queue, 1);
    assert.equal(fleet.landing_queue, 1);
    assert.equal(fleet.failing_ci, 1);
    assert.equal(fleet.sync_debt, 1);
    assert.equal(fleet.prs_processed, 4);
    assert.equal(fleet.success_rate, 75);
    assert.equal(fleet.loaded_states, 1);
    assert.ok(fleet.readiness >= 0 && fleet.readiness <= 100);
  });

  test("buildPriorityWork ranks confirmation > problem > processing > queued", () => {
    const repos = [
      makeRepo({
        name: "queued-repo",
        pr_queue: {
          for_review: [{ number: 10, title: "Queued", head_branch: "q", base_branch: "main", ci_status: "success", ci_failing: false }],
          for_landing: [],
          untagged: [],
        },
      }),
      makeRepo({
        name: "crashed-repo",
        status: "crashed",
        status_key: "crashed",
        is_problem: true,
        logs: ["Process exited unexpectedly"],
      }),
      makeRepo({
        name: "confirm-repo",
        status: "processing",
        status_key: "processing",
        pending_confirmation: {
          repo_name: "confirm-repo",
          action_type: "merge_pr",
          description: "Merge PR #7",
          pr_number: 7,
          details: {},
          requested_at: "2026-12-11T00:00:00.000Z",
        },
      }),
    ];

    const priority = buildPriorityWork(repos);
    assert.deepEqual(
      priority.map((p) => p.repo_name),
      ["confirm-repo", "crashed-repo", "queued-repo"],
    );
    assert.equal(priority[0]?.work, "confirm");
    assert.equal(priority[1]?.work, "problem");
  });

  test("buildRecentSignals prioritizes problems then recency", () => {
    const repos = [
      makeRepo({ name: "newer", last_update: "2026-12-11T01:00:00.000Z", logs: ["latest log"] }),
      makeRepo({ name: "older-problem", is_problem: true, last_update: "2026-12-11T00:00:00.000Z", logs: ["err"] }),
      makeRepo({ name: "no-logs", logs: [] }),
    ];

    const signals = buildRecentSignals(repos);
    assert.deepEqual(
      signals.map((s) => s.repo_name),
      ["older-problem", "newer"],
    );
  });

  test("buildWorkflowSnapshotDto projects TrajectoryState cleanly", () => {
    const state = {
      run: {
        run_id: "run-12345678",
        repo_name: "repo-a",
        repo_path: "/tmp/repo-a",
        strategy_version: "pr_queue",
        status: "executing",
        current_phase: "remediation",
        started_at: "2026-12-11T00:00:00.000Z",
        heartbeat_at: "2026-12-11T00:01:00.000Z",
        completed_at: null,
        metadata: { runtime_path: "pr_queue" },
      },
      worksets: [],
      work_items: [
        {
          work_item_id: "w1",
          source_kind: "pull_request",
          number: 42,
          title: "Add feature",
          status: "running",
          blockers: ["ci_failing"],
          next_action: "fix_ci",
        },
      ],
      activities: [
        { activity_id: "a1", type: "run_agent", status: "running" },
        { activity_id: "a2", type: "validate", status: "failed" },
      ],
      events: [
        { event_type: "activity_started", actor: "pr-loop", created_at: "2026-12-11T00:01:00.000Z" },
      ],
    } as unknown as TrajectoryState;

    const dto = buildWorkflowSnapshotDto(state);
    assert.equal(dto.run_id, "run-12345678");
    assert.equal(dto.work_item_count, 1);
    assert.equal(dto.active_activity_count, 1);
    assert.equal(dto.failed_activity_count, 1);
    assert.equal(dto.blocker_count, 1);
    assert.deepEqual(dto.active_pr_numbers, [42]);
    assert.equal(isWorkflowProblem({ workflow_state_error: null, workflow_snapshot: dto }), true);
  });

  test("buildDashboardSnapshot collects pending confirmations and uptime", () => {
    const started = new Date("2026-12-11T00:00:00.000Z");
    const now = new Date("2026-12-11T00:05:00.000Z");
    const snapshot = buildDashboardSnapshot(
      started,
      [
        makeRepo({
          name: "alpha",
          pending_confirmation: {
            repo_name: "alpha",
            action_type: "merge_pr",
            description: "Merge #9",
            pr_number: 9,
            details: {},
            requested_at: "2026-12-11T00:04:00.000Z",
          },
        }),
      ],
      now,
    );
    assert.equal(snapshot.uptime_ms, 300_000);
    assert.equal(snapshot.pending_confirmations.length, 1);
    assert.equal(snapshot.pending_confirmations[0]?.repo_name, "alpha");
  });
});
