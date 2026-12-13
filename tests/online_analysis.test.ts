import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, test } from "node:test";

import { AppStore } from "../app_store";
import { buildOnlineAnalysisReport, classifyFailureCategory } from "../online_analysis";
import { shouldCircuitBreakChronicPr } from "../pr-loop";

describe("online failure analysis and repo pushback", () => {
  test("classifyFailureCategory buckets recurring merge-god failure errors", () => {
    assert.equal(classifyFailureCategory("pi exited 143"), "process_terminated_sigterm");
    assert.equal(
      classifyFailureCategory("Repository allow_merge_commit=false. GraphQL: Merge commits are not allowed"),
      "merge_strategy_mismatch",
    );
    assert.equal(
      classifyFailureCategory("Required independent code-owner approval is missing (REVIEW_REQUIRED)"),
      "missing_human_approval",
    );
    assert.equal(
      classifyFailureCategory("pi reported success, but GitHub reports the PR is OPEN and unmerged"),
      "unmerged_after_success",
    );
    assert.equal(
      classifyFailureCategory("pi agent exited without reporting mg_complete result"),
      "missing_mg_complete",
    );
    assert.equal(classifyFailureCategory("CI unit tests failed on auth package"), "ci_or_test_failure");
    assert.equal(classifyFailureCategory("merge conflict in router.ts during rebase"), "merge_conflict");
    assert.equal(classifyFailureCategory("agent timed out after 15m budget"), "timeout_or_stall");
    assert.equal(classifyFailureCategory("database is locked"), "database_or_infra");
  });

  test("chronic PR circuit breaker counts consecutive failures and triggers cooldown", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "mg-cb-"));
    const dbPath = path.join(dir, "state.db");
    const store = new AppStore(dbPath);
    try {
      for (let i = 0; i < 3; i++) {
        const id = store.recordProcessingStart("org/repo-a", 77, "for-review");
        store.recordProcessingComplete(id, false, "pi exited 143");
      }
      const streak = store.getConsecutivePrFailures("org/repo-a", 77);
      assert.equal(streak.consecutive_failures, 3);
      assert.equal(shouldCircuitBreakChronicPr(streak, 3), true);

      // A successful run resets consecutive failures to 0
      const okId = store.recordProcessingStart("org/repo-a", 77, "for-review");
      store.recordProcessingComplete(okId, true, null);
      const resetStreak = store.getConsecutivePrFailures("org/repo-a", 77);
      assert.equal(resetStreak.consecutive_failures, 0);
      assert.equal(shouldCircuitBreakChronicPr(resetStreak, 3), false);
    } finally {
      store.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("buildOnlineAnalysisReport ranks chronic repos, suggests validations, and picks top model", () => {
    const report = buildOnlineAnalysisReport({
      history: [
        {
          id: 1,
          repo_name: "org/repo-a",
          pr_number: 101,
          action_type: "for-review",
          success: false,
          error_message: "pi agent exited without reporting mg_complete result",
          duration_seconds: 540,
          started_at: "2026-01-01T00:00:00Z",
          completed_at: "2026-01-01T00:09:00Z",
        },
        {
          id: 2,
          repo_name: "org/repo-a",
          pr_number: 101,
          action_type: "for-review",
          success: false,
          error_message: "pi agent exited without reporting mg_complete result",
          duration_seconds: 620,
          started_at: "2026-01-01T01:00:00Z",
          completed_at: "2026-01-01T01:10:00Z",
        },
        {
          id: 3,
          repo_name: "org/repo-a",
          pr_number: 102,
          action_type: "for-review",
          success: true,
          error_message: null,
          duration_seconds: 180,
          started_at: "2026-01-01T02:00:00Z",
          completed_at: "2026-01-01T02:03:00Z",
        },
      ],
      modelMetrics: [
        {
          provider: "prov-a",
          model: "fast-model",
          runs: 4,
          successes: 3,
          failures: 1,
          success_rate: 75,
          avg_duration_ms: 120000,
          last_success_at: "2026-01-01T02:00:00Z",
          last_failure_at: "2026-01-01T01:00:00Z",
          last_error: "timeout",
        },
      ],
      evalRuns: [
        {
          id: 1,
          provider: "prov-a",
          model: "fast-model",
          eval_suite: "model-comparison",
          total_tests: 4,
          passed_tests: 4,
          failed_tests: 0,
          pass_rate: 100,
          avg_latency_ms: 4000,
          total_tokens: 3000,
          created_at: "2026-01-01T02:00:00Z",
        },
      ],
    });

    assert.equal(report.window_runs, 3);
    assert.equal(report.total_failures, 2);
    assert.equal(report.failure_patterns[0]?.category, "missing_mg_complete");
    assert.equal(report.repo_proposals.length, 1);
    assert.equal(report.repo_proposals[0]?.repo_name, "org/repo-a");
    assert.equal(report.repo_proposals[0]?.chronic_prs[0]?.pr_number, 101);
    assert.equal(report.repo_proposals[0]?.chronic_prs[0]?.failures, 2);
    assert.ok(report.repo_proposals[0]!.suggested_validations.length > 0);
    assert.ok(report.repo_proposals[0]!.suggested_commandment_rules.length > 0);
    assert.equal(report.recommended_model?.model, "fast-model");
  });
});
