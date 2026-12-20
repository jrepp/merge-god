import assert from "node:assert/strict";
import { test } from "node:test";
import { observedWorkPhase, reduceDeliveryProgress } from "../delivery_progress";
import { piAgentProgressFromRuntimeEvent } from "../coordination";
import { RepoMonitor } from "../dashboard_runtime";
import { semanticReceipt } from "./helpers/semantic_review_fixture";

const timestamp = "2026-12-01T00:00:00Z";
const start = () => reduceDeliveryProgress(null, "process_pr", { action: "start", pr_number: 42, title: "Repair validation" }, timestamp)!;

test("work classification exposes only safe stage labels, not commands, secrets, or paths", () => {
  for (const [command, phase] of [
    ["npm run ci --token=secret", "validating"], ["git push origin HEAD:feature", "publishing"],
    ["sleep 30; gh pr checks 42", "waiting_ci"], ["gh pr merge 42 --squash", "landing"],
  ]) {
    const progress = piAgentProgressFromRuntimeEvent({ type: "tool_execution_start", toolName: "bash", args: { command } });
    assert.equal(progress?.work_phase, phase);
    assert.doesNotMatch(JSON.stringify(progress), /secret|origin|HEAD:feature|--squash/);
  }
  assert.equal(observedWorkPhase("edit", { path: "/private/source" })?.phase, "fixing");
  assert.equal(observedWorkPhase("bash", { command: "echo private-data" }), null);
});

test("activity never proves publication, validation success, or a merge", () => {
  let state = start();
  state = reduceDeliveryProgress(state, "agent_progress", { action: "tool_started", work_phase: "publishing", detail: "Running push" }, timestamp)!;
  assert.equal(state.published, false);
  state = reduceDeliveryProgress(state, "agent_progress", { action: "tool_completed", tool: "bash", success: true }, timestamp)!;
  assert.equal(state.published, false);
  state = reduceDeliveryProgress(state, "verify_pr_merge", { success: true, pr_number: 42 }, timestamp)!;
  assert.equal(state.merge_verified, false);
  const completed = reduceDeliveryProgress(state, "process_pr", { action: "complete", pr_number: 42, success: true }, timestamp)!;
  assert.equal(completed.phase, "blocked");
});

test("Git publication and live GitHub merge confirmation are separate milestones", () => {
  let state = reduceDeliveryProgress(start(), "git_ops", { event: "git.worktree.changes_pushed" }, timestamp)!;
  assert.equal(state.published, true);
  assert.equal(state.merge_verified, false);
  state = reduceDeliveryProgress(state, "verify_pr_merge", { pr_number: 42, success: true, state: "MERGED", merged_at: timestamp }, timestamp)!;
  assert.equal(state.phase, "merged");
  assert.equal(state.merge_verified, true);
  assert.equal(reduceDeliveryProgress(state, "process_pr", { action: "complete", success: true }, timestamp)?.phase, "merged");
});

test("fresh GitHub head evidence distinguishes a published fix from an unverified claim", () => {
  const state = reduceDeliveryProgress(start(), "pr_delivery", { action: "github_state", pr_number: 42,
    state: "OPEN", head_sha: "a".repeat(40), previous_head_sha: "b".repeat(40) }, timestamp)!;
  assert.equal(state.published, true);
  assert.equal(state.merge_verified, false);
  assert.equal(reduceDeliveryProgress(start(), "pr_delivery", { action: "github_state", pr_number: 42,
    state: "OPEN", head_sha: "unknown", previous_head_sha: "b".repeat(40) }, timestamp)?.published, false);
});

test("blockers and preserved work remain explicit after a run ends", () => {
  const blocked = reduceDeliveryProgress(start(), "process_pr", {
    action: "complete", success: false, reason: "Requires an independent reviewer approval",
  }, timestamp)!;
  assert.equal(blocked.phase, "blocked");
  assert.match(blocked.detail, /independent reviewer/);
  const saved = reduceDeliveryProgress(start(), "git_ops", { event: "git.worktree.changes_preserved", path: "/recovery/worktree" }, timestamp)!;
  assert.equal(saved.phase, "preserved");
  assert.equal(saved.recovery_path, "/recovery/worktree");
  assert.equal(reduceDeliveryProgress(saved, "process_pr", { action: "complete", success: false }, timestamp)?.phase, "preserved");
  assert.deepEqual(reduceDeliveryProgress(saved, "verify_pr_merge", { pr_number: 999, state: "MERGED", success: true, merged_at: timestamp }, timestamp), saved);
});

test("published changes-requested reviews stay parked even when local work is preserved", () => {
  const saved = reduceDeliveryProgress(start(), "git_ops", { event: "git.worktree.changes_preserved", path: "/recovery/worktree" }, timestamp)!;
  const parked = reduceDeliveryProgress(saved, "process_pr", { action: "complete", pr_number: 42, success: false,
    result: { status: "failure", semantic_review: semanticReceipt() } }, timestamp)!;
  assert.equal(parked.phase, "changes_requested");
  assert.equal(parked.recovery_path, "/recovery/worktree");
  assert.match(parked.review_url!, /pullrequestreview/);
  assert.equal(parked.merge_verified, false);
});

test("a review park needs attention without appearing as an active or crashed agent", () => {
  const monitor = new RepoMonitor({ repoConfig: { name: "example/repo", path: "/tmp/repo" }, scriptPath: "pr-loop.ts" });
  monitor.processEvent({ event: "process_pr", data: { action: "start", pr_number: 42, title: "Review" } });
  monitor.processEvent({ event: "process_pr", data: { action: "changes_requested_park", pr_number: 42, blocking_comment_published: true } });
  const snapshot = monitor.toSnapshot();
  assert.equal(snapshot.processing_pr, null);
  assert.equal(snapshot.agent_running, false);
  assert.equal(snapshot.is_problem, true);
  assert.equal(snapshot.status, "idle");
  assert.equal(snapshot.delivery?.phase, "changes_requested");
  assert.equal(snapshot.stats.failures, 0);
});

test("issue implementation is visible without inventing a PR or merge", () => {
  const monitor = new RepoMonitor({ repoConfig: { name: "example/repo", path: "/tmp/repo" }, scriptPath: "pr-loop.ts" });
  monitor.processEvent({ event: "process_issue", data: { action: "start", issue_number: 44, title: "Repair main CI" } });
  monitor.processEvent({ event: "process_issue", data: { action: "running_pi", issue_number: 44 } });
  let snapshot = monitor.toSnapshot();
  assert.equal(snapshot.processing_issue?.number, 44);
  assert.equal(snapshot.agent_running, true);
  assert.equal(snapshot.delivery?.target_kind, "issue");
  assert.equal(snapshot.delivery?.merge_verified, false);
  monitor.processEvent({ event: "process_issue", data: { action: "complete", issue_number: 44, success: true, pr_url: "https://example.test/owner/repo/pull/45" } });
  snapshot = monitor.toSnapshot();
  assert.equal(snapshot.processing_issue, null);
  assert.equal(snapshot.agent_running, false);
  assert.equal(snapshot.delivery?.published, true);
  assert.equal(snapshot.delivery?.merge_verified, false);
  assert.match(snapshot.delivery?.detail ?? "", /PR verified/);
});

test("long-tool output refreshes activity without counting another tool or claiming validation passed", () => {
  const monitor = new RepoMonitor({ repoConfig: { name: "example/repo", path: "/tmp/repo" }, scriptPath: "pr-loop.ts" });
  monitor.processEvent({ event: "process_pr", data: { action: "start", pr_number: 42, title: "Validate" } });
  monitor.processEvent({ event: "agent_progress", data: { action: "tool_started", tool: "bash", work_phase: "validating", detail: "Running validation" } });
  monitor.agentTelemetry!.last_activity_at = "2020-01-01T00:00:00Z";
  monitor.processEvent({ event: "agent_progress", data: { action: "tool_progress", tool: "bash" } });
  const snapshot = monitor.toSnapshot();
  assert.notEqual(snapshot.agent_telemetry?.last_activity_at, "2020-01-01T00:00:00Z");
  assert.equal(snapshot.agent_telemetry?.tool_calls_total, 1);
  assert.equal(snapshot.delivery?.phase, "validating");
  assert.equal(snapshot.delivery?.merge_verified, false);
  assert.match(snapshot.current_action ?? "", /still running/);
});

test("RepoMonitor projects current work and retains the previous PR outcome", () => {
  const monitor = new RepoMonitor({ repoConfig: { name: "example/repo", path: "/tmp/repo" }, scriptPath: "pr-loop.ts" });
  monitor.processEvent({ event: "process_pr", data: { action: "start", pr_number: 42, title: "Repair" } });
  monitor.processEvent({ event: "agent_progress", data: { action: "tool_started", tool: "edit", work_phase: "fixing", detail: "Editing files" } });
  assert.equal(monitor.toSnapshot().delivery?.phase, "fixing");
  monitor.processEvent({ event: "process_pr", data: { action: "complete", pr_number: 42, success: false, reason: "CI requires repair" } });
  monitor.processEvent({ event: "process_pr", data: { action: "start", pr_number: 43, title: "Next PR" } });
  const snapshot = monitor.toSnapshot();
  assert.equal(snapshot.delivery?.pr_number, 43);
  assert.equal(snapshot.delivery_history?.[0]?.pr_number, 42);
  assert.match(snapshot.delivery_history?.[0]?.detail ?? "", /CI requires repair/);
});
