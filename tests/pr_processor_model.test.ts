import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { AppStore } from "../app_store";
import { formatResumeCheckpointSection } from "../pr_prompt";

import {
  applyPrRetryBudget,
  buildPrAgentCompletionPlan,
  buildPrAgentExceptionPlan,
  buildPrAgentWorkItemPlan,
  buildPrContextGatherFailurePlan,
  buildPrProcessingStartNotification,
  classifyPrAgentResult,
  classifyPrFailureState,
  extractFailedCheckNames,
  extractPiRuntimeErrorFromJsonStream,
  normalizePrProcessingInput,
  prAgentResultFailureDetail,
  prAgentResultStatus,
  piAgentFailureReason,
  verifyPrMergeCompletion,
} from "../pr_processor_model";
import { resolveRemediationPolicy } from "../remediation_policy_model";

describe("PR processor model", () => {
  test("normalizes valid PR inputs and defaults the base branch", () => {
    const result = normalizePrProcessingInput(
      {
        number: 183,
        title: "Merge queue for account settings",
        headRefName: "queue/account-settings",
        url: "https://github.example.test/org/repo/pull/183",
      },
      "main",
      "for-review",
    );

    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.deepEqual(result.value, {
      pr_number: 183,
      title: "Merge queue for account settings",
      head_branch: "queue/account-settings",
      base_branch: "main",
      url: "https://github.example.test/org/repo/pull/183",
      mode: "for-review",
    });
  });

  test("normalizes cached PR detail aliases before processing", () => {
    const result = normalizePrProcessingInput(
      {
        prNumber: "204",
        name: "Alias queue",
        sourceBranch: "queue/alias",
        target_branch: "develop",
        htmlUrl: "https://example.test/pr/204",
      },
      "main",
      "for-landing",
    );

    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.deepEqual(result.value, {
      pr_number: 204,
      title: "Alias queue",
      head_branch: "queue/alias",
      base_branch: "develop",
      url: "https://example.test/pr/204",
      mode: "for-landing",
    });
  });

  test("returns structured validation errors before side effects", () => {
    assert.deepEqual(normalizePrProcessingInput({}, "main"), {
      ok: false,
      error: {
        pr_number: null,
        field: "number",
        reason: "Missing PR number",
        state: null,
      },
    });

    assert.deepEqual(normalizePrProcessingInput({ number: 184, url: "https://example.test/pr/184" }, "main"), {
      ok: false,
      error: {
        pr_number: 184,
        field: "head_branch",
        reason: "Missing head branch",
        state: "blocked",
      },
    });

    assert.deepEqual(
      normalizePrProcessingInput(
        {
          number: 185,
          headRefName: "bad branch",
          baseRefName: "main",
          url: "https://example.test/pr/185",
        },
        "main",
      ),
      {
        ok: false,
        error: {
          pr_number: 185,
          field: "head_branch",
          reason: "Invalid head branch name: bad branch",
          state: "failed",
        },
      },
    );
  });

  test("builds the agent work item plan from normalized input", () => {
    const result = normalizePrProcessingInput(
      {
        number: 186,
        title: "Queue validation pass",
        headRefName: "queue/validation-pass",
        baseRefName: "develop",
        url: "https://example.test/pr/186",
      },
      "main",
      "for-landing",
    );
    assert.equal(result.ok, true);
    if (!result.ok) return;

    assert.deepEqual(buildPrAgentWorkItemPlan(result.value, "prompt text", "/repo", "repo"), {
      kind: "pr",
      repo: "repo",
      repo_path: "/repo",
      pr_number: 186,
      mode: "for-landing",
      title: "Queue validation pass",
      url: "https://example.test/pr/186",
      head_branch: "queue/validation-pass",
      base_branch: "develop",
      prompt: "prompt text",
    });
  });

  test("includes the resolved remediation control in the agent work item", () => {
    const result = normalizePrProcessingInput(
      {
        number: 186,
        title: "Mechanical repair",
        headRefName: "repair/mechanical",
        baseRefName: "main",
        url: "https://example.test/pr/186",
      },
    );
    assert.equal(result.ok, true);
    if (!result.ok) return;
    const remediationPolicy = resolveRemediationPolicy({
      labels: ["remediation:mechanical-fixes"],
      repository_mode: "bounded-fixes",
    });

    const workItem = buildPrAgentWorkItemPlan(
      result.value,
      "prompt text",
      "/repo",
      "repo",
      remediationPolicy,
    );

    assert.equal(workItem["disposition_setting"], "mechanical-fixes");
    assert.deepEqual(workItem["remediation_policy"], remediationPolicy);
  });

  test("builds pure notification and gate plans for PR processing lifecycle events", () => {
    const input = {
      pr_number: 187,
      title: "Queue lifecycle",
      head_branch: "queue/lifecycle",
      base_branch: "main",
      url: "https://example.test/pr/187",
      mode: "for-landing",
    };

    assert.deepEqual(buildPrProcessingStartNotification(input), {
      message: "Processing PR #187: Queue lifecycle\nMode: for-landing",
      title: "PR #187 - Processing Started",
      priority: "default",
      tags: ["robot", "arrows_clockwise"],
    });

    assert.deepEqual(buildPrContextGatherFailurePlan(input, "needs credential"), {
      state: "blocked",
      gate: {
        rule: "context-gathered",
        status: "blocked",
        explanation: "needs credential",
      },
      notification: {
        message: "PR #187 failed: Queue lifecycle\nError gathering context: needs credential",
        title: "PR #187 - Error",
        priority: "high",
        tags: ["x", "warning"],
      },
    });
  });

  test("builds pure completion plans for pi agent outcomes", () => {
    const input = {
      pr_number: 188,
      title: "Agent outcome",
      head_branch: "queue/outcome",
      base_branch: "main",
      url: "https://example.test/pr/188",
      mode: "for-review",
    };

    assert.deepEqual(
      buildPrAgentCompletionPlan(
        input,
        {
          success: true,
          failure_reason: null,
          failure_state: null,
          gate_status: "pass",
          gate_explanation: "Pi agent completed successfully.",
        },
        0,
        12.34,
      ),
      {
        success: true,
        state: "complete",
        gate: {
          rule: "pi-agent",
          status: "pass",
          explanation: "Pi agent completed successfully.",
        },
        notification: {
          message: "PR #188 completed: Agent outcome\nMode: for-review\nDuration: 12.3s",
          title: "PR #188 - Complete",
          priority: "default",
          tags: ["white_check_mark", "rocket"],
        },
      },
    );

    assert.deepEqual(
      buildPrAgentCompletionPlan(
        input,
        {
          success: false,
          failure_reason: "unit tests failed",
          failure_state: "failed",
          gate_status: "failed",
          gate_explanation: "unit tests failed",
        },
        2,
        1.25,
      ),
      {
        success: false,
        state: "ready",
        gate: {
          rule: "pi-agent",
          status: "failed",
          explanation: "unit tests failed",
        },
        notification: {
          message: "PR #188 failed: Agent outcome\nReturn code: 2\nDuration: 1.3s",
          title: "PR #188 - Failed",
          priority: "high",
          tags: ["x", "warning"],
        },
      },
    );
  });

  test("builds pure exception plans for pi agent throws", () => {
    const input = {
      pr_number: 189,
      title: "Agent exception",
      head_branch: "queue/exception",
      base_branch: "main",
      url: "https://example.test/pr/189",
      mode: "for-landing",
    };

    assert.deepEqual(buildPrAgentExceptionPlan(input, "manual approval required"), {
      state: "blocked",
      gate: {
        rule: "pi-agent",
        status: "blocked",
        explanation: "manual approval required",
      },
      notification: {
        message: "PR #189 exception: manual approval required",
        title: "PR #189 - Error",
        priority: "urgent",
        tags: ["x", "warning"],
      },
    });
  });

  test("formats pi agent failure reasons from result, stderr, stdout, and exit code", () => {
    assert.equal(
      piAgentFailureReason(
        1,
        { error: "manual approval required\ncannot continue" },
        "stderr fallback",
        "stdout fallback",
      ),
      "pi exited 1: manual approval required cannot continue",
    );
    assert.equal(
      piAgentFailureReason(1, null, "fatal: missing credential\nretry failed", ""),
      "pi exited 1: fatal: missing credential retry failed",
    );
    assert.equal(piAgentFailureReason(1, null, "", ""), "pi exited 1");
    assert.equal(
      piAgentFailureReason(143, null, "some earlier warning\npi tool-call budget exceeded (61/60)\n", "stdout chatter"),
      "pi tool-call budget exceeded (61/60)",
    );
    assert.equal(
      piAgentFailureReason(143, null, "earlier line\npi process timed out after 900s budget\n", ""),
      "pi process timed out after 900s budget",
    );
    assert.equal(
      piAgentFailureReason(
        143,
        null,
        "earlier line\npi watchdog: process appeared hung (no activity for 300s); max restarts reached\n",
        "",
      ),
      "pi watchdog: process appeared hung (no activity for 300s); max restarts reached",
    );
    assert.equal(
      piAgentFailureReason(0, null, "", ""),
      "pi agent exited without reporting mg_complete result",
    );
    assert.equal(
      piAgentFailureReason(0, { summary: "done" }, "", ""),
      "pi agent reported completion without successful status: done",
    );
    assert.equal(piAgentFailureReason(0, { status: "failure" }, "", ""), "pi agent reported failure");
    assert.equal(
      piAgentFailureReason(0, { status: "failure", errorMessage: "merge conflict remained" }, "", ""),
      "merge conflict remained",
    );
    assert.equal(
      piAgentFailureReason(0, { status: "failure", failureReason: "CI is still red" }, "", ""),
      "CI is still red",
    );
  });

  test("normalizes pi agent result status and failure-detail aliases", () => {
    assert.equal(prAgentResultStatus({ status: "success" }), "success");
    assert.equal(prAgentResultStatus({ state: "completed" }), "success");
    assert.equal(prAgentResultStatus({ outcome: "landed" }), "success");
    assert.equal(prAgentResultStatus({ conclusion: "blocked" }), "failure");
    assert.equal(prAgentResultStatus({ resultStatus: "TIMED OUT" }), "failure");
    assert.equal(prAgentResultStatus({ status: "surprise" }), "unknown");

    assert.equal(prAgentResultFailureDetail({ errorMessage: "error alias" }), "error alias");
    assert.equal(prAgentResultFailureDetail({ failure_reason: "failure alias" }), "failure alias");
    assert.equal(prAgentResultFailureDetail({ message: "message alias" }), "message alias");
  });

  test("classifies PR failures as blocked only when human or external action is needed", () => {
    assert.equal(classifyPrFailureState("needs credentials before continuing"), "blocked");
    assert.equal(classifyPrFailureState("test suite failed"), "failed");
    assert.equal(classifyPrFailureState("SOX compliance check failed: missing Jira tracking link"), "failed:compliance");
    assert.equal(classifyPrFailureState("Mend security scan found CVE-2026-1234 vulnerability"), "failed:security");
    assert.equal(
      classifyPrFailureState("CI checks failed", null, ["SOX Compliance Gate"]),
      "failed:compliance",
    );
    assert.equal(
      classifyPrFailureState("CI checks failed", null, ["Mend Security Check"]),
      "failed:security",
    );
    assert.deepEqual(
      extractFailedCheckNames({ ci_status: { failed_checks: [{ name: "SOX Compliance Gate" }, { name: "unit-tests" }] } }),
      ["SOX Compliance Gate", "unit-tests"],
    );
    assert.equal(classifyPrFailureState("", { error: "manual approval required" }), "blocked");
    assert.equal(classifyPrFailureState("", { needs: ["rate limit reset"] }), "blocked");
    assert.equal(classifyPrFailureState("", { status: "blocked" }), "blocked");
    assert.equal(classifyPrFailureState("", { requirements: ["human review"] }), "blocked");
    assert.equal(classifyPrFailureState("", { requiredAction: "approval from release owner" }), "blocked");
  });

  test("projects pi agent results into a single PR state and review-gate decision", () => {
    assert.deepEqual(
      classifyPrAgentResult({ returncode: 0, result: { status: "success" }, stderr: "", stdout: "" }),
      {
        success: true,
        failure_reason: null,
        failure_state: null,
        gate_status: "pass",
        gate_explanation: "Pi agent completed successfully.",
      },
    );

    assert.deepEqual(
      classifyPrAgentResult({ returncode: 0, result: null, stderr: "", stdout: "" }),
      {
        success: false,
        failure_reason: "pi agent exited without reporting mg_complete result",
        failure_state: "failed",
        gate_status: "failed",
        gate_explanation: "pi agent exited without reporting mg_complete result",
      },
    );

    assert.deepEqual(
      classifyPrAgentResult({
        returncode: 0,
        result: { summary: "done" },
        stderr: "",
        stdout: "",
      }),
      {
        success: false,
        failure_reason: "pi agent reported completion without successful status: done",
        failure_state: "failed",
        gate_status: "failed",
        gate_explanation: "pi agent reported completion without successful status: done",
      },
    );

    assert.deepEqual(
      classifyPrAgentResult({
        returncode: 0,
        result: { resultStatus: "blocked", failureReason: "needs human approval" },
        stderr: "",
        stdout: "",
      }),
      {
        success: false,
        failure_reason: "needs human approval",
        failure_state: "blocked",
        gate_status: "blocked",
        gate_explanation: "needs human approval",
      },
    );

    assert.deepEqual(
      classifyPrAgentResult({
        returncode: 0,
        result: { conclusion: "blocked" },
        stderr: "",
        stdout: "",
      }),
      {
        success: false,
        failure_reason: "pi agent reported failure",
        failure_state: "blocked",
        gate_status: "blocked",
        gate_explanation: "pi agent reported failure",
      },
    );

    assert.deepEqual(
      classifyPrAgentResult({
        returncode: 2,
        result: { summary: "unit tests failed" },
        stderr: "stderr fallback",
        stdout: "",
      }),
      {
        success: false,
        failure_reason: "pi exited 2: unit tests failed",
        failure_state: "failed",
        gate_status: "failed",
        gate_explanation: "pi exited 2: unit tests failed",
      },
    );
  });

  test("rejects inferred success and does not treat an unmerged review PR as complete", () => {
    const result = { returncode: 0, result: { status: "success", auto_finalized: true }, stderr: "", stdout: "" };
    for (const mode of ["for-review", "for-landing"] as const) {
      const inferred = classifyPrAgentResult(result, { state: "OPEN", mergedAt: null }, [], mode);
      assert.equal(inferred.success, false);
      assert.match(inferred.failure_reason!, /without explicit mg_complete/);
      const explicit = classifyPrAgentResult({ ...result, result: { status: "success" } },
        { state: "OPEN", mergedAt: null }, [], mode);
      assert.equal(explicit.success, false);
      assert.match(explicit.failure_reason!, /OPEN and unmerged/);
    }
  });

  test("requires live GitHub merge evidence before accepting agent success", () => {
    const agentResult = {
      returncode: 0,
      result: { status: "success", merged: false, summary: "validation passed" },
      stderr: "",
      stdout: "",
    };

    assert.deepEqual(verifyPrMergeCompletion({ state: "MERGED", mergedAt: "2026-07-12T10:00:00Z" }), {
      available: true,
      merged: true,
      state: "MERGED",
      failure_reason: null,
    });
    assert.deepEqual(classifyPrAgentResult(agentResult, { state: "OPEN", mergedAt: null }), {
      success: false,
      failure_reason: "pi reported success, but GitHub reports the PR is OPEN and unmerged",
      failure_state: "failed",
      gate_status: "failed",
      gate_explanation: "pi reported success, but GitHub reports the PR is OPEN and unmerged",
    });
    assert.equal(classifyPrAgentResult(agentResult, { state: "MERGED", mergedAt: "2026-07-12T10:00:00Z" }).success, true);
    assert.match(
      classifyPrAgentResult(agentResult, {}).failure_reason ?? "",
      /could not verify the PR merge state/,
    );

    const reconciledAfterSigterm = classifyPrAgentResult(
      { returncode: 143, result: null, stderr: "pi tool-call budget exceeded (61/60)\n", stdout: "" },
      { state: "MERGED", mergedAt: "2026-07-12T10:00:00Z" },
      [],
      "for-landing",
    );
    assert.equal(reconciledAfterSigterm.success, true);
    assert.equal(reconciledAfterSigterm.failure_reason, null);
    assert.match(reconciledAfterSigterm.gate_explanation, /MERGED on GitHub/i);
  });

  test("surfaces pi --mode json assistant stopReason=error instead of generic missing mg_complete", () => {
    const rhaiisJsonStream = [
      JSON.stringify({ type: "session", version: 3, id: "s1" }),
      JSON.stringify({ type: "agent_start" }),
      JSON.stringify({
        type: "message_end",
        message: {
          role: "assistant",
          provider: "rhaiis",
          model: "glm-5-3",
          stopReason: "error",
          errorMessage:
            'API key auth failed for provider rhaiis: Failed to resolve API key for provider "rhaiis" from shell command: rhaiis-cred-helper token',
        },
      }),
      JSON.stringify({ type: "agent_settled", aborted: false }),
    ].join("\n");

    assert.equal(
      extractPiRuntimeErrorFromJsonStream(rhaiisJsonStream),
      'API key auth failed for provider rhaiis: Failed to resolve API key for provider "rhaiis" from shell command: rhaiis-cred-helper token',
    );
    assert.equal(
      piAgentFailureReason(0, null, "", rhaiisJsonStream),
      'pi runtime error: API key auth failed for provider rhaiis: Failed to resolve API key for provider "rhaiis" from shell command: rhaiis-cred-helper token',
    );

    const decision = classifyPrAgentResult(
      { returncode: 0, result: null, stderr: "", stdout: rhaiisJsonStream },
      { state: "OPEN", mergedAt: null },
      [],
      "for-review",
    );
    assert.equal(decision.success, false);
    assert.equal(decision.provider_failure, true);
    // Provider auth failure must NOT mark the innocent PR as merge:blocked
    assert.equal(decision.failure_state, "failed");

    // Recovered transient turn error must be cleared if a subsequent assistant turn succeeds
    const recoveredStream = [
      JSON.stringify({
        type: "message_end",
        message: { role: "assistant", stopReason: "error", errorMessage: "transient 429" },
      }),
      JSON.stringify({
        type: "message_end",
        message: { role: "assistant", stopReason: "stop", content: [{ type: "text", text: "ok" }] },
      }),
    ].join("\n");
    assert.equal(extractPiRuntimeErrorFromJsonStream(recoveredStream), null);

    // Zero-token empty response stream surfaces explicit provider error and marks provider_failure=true
    const zeroTokenStream = [
      JSON.stringify({ type: "agent_start" }),
      JSON.stringify({
        type: "message_end",
        message: {
          role: "assistant",
          model: "deepseek-4-1-flash",
          stopReason: "stop",
          content: [],
          usage: { input: 0, output: 0, totalTokens: 0 },
        },
      }),
      JSON.stringify({ type: "agent_settled", aborted: false }),
    ].join("\n");
    const zeroDecision = classifyPrAgentResult(
      { returncode: 0, result: null, stderr: "", stdout: zeroTokenStream },
      { state: "OPEN", mergedAt: null },
      [],
      "for-review",
    );
    assert.equal(zeroDecision.provider_failure, true);
    assert.match(zeroDecision.failure_reason ?? "", /zero-token empty response/);

    // auto_retry_end failure surfaces finalError
    const retryFailedStream = [
      JSON.stringify({
        type: "auto_retry_end",
        success: false,
        attempt: 3,
        finalError: "503 Service Unavailable",
      }),
    ].join("\n");
    const retryDecision = classifyPrAgentResult(
      { returncode: 0, result: null, stderr: "", stdout: retryFailedStream },
      { state: "OPEN", mergedAt: null },
      [],
      "for-review",
    );
    assert.equal(retryDecision.provider_failure, true);
    assert.match(retryDecision.failure_reason ?? "", /503 Service Unavailable/);

    // stopReason=length surfaces token limit truncation instead of generic missing mg_complete
    const truncatedStream = JSON.stringify({
      type: "turn_end",
      message: {
        role: "assistant",
        stopReason: "length",
        content: [{ type: "text", text: "partial output..." }],
        usage: { input: 130000, output: 4096, totalTokens: 134096 },
      },
    });
    assert.match(
      piAgentFailureReason(0, null, "", truncatedStream),
      /stopReason=length/,
    );
  });

  test("classifies repository merge-strategy and ruleset holds as blocked and escalates exhausted same-SHA retries to merge:failed", () => {
    assert.equal(
      classifyPrFailureState(
        "GraphQL: Merge commits are not allowed on this repository. Maintainer must enable merge commits or operator must explicitly authorize squash/rebase.",
      ),
      "blocked",
    );

    const input = {
      pr_number: 32,
      title: "chore: upgrade OverTruss",
      head_branch: "chore/overtruss-upgrade",
      base_branch: "main",
      url: "https://github.ibm.com/HashiCorp/meridian-latchkey/pull/32",
      mode: "for-review",
    };
    const rawDecision = classifyPrAgentResult(
      { returncode: 0, result: null, stderr: "", stdout: "" },
      { state: "OPEN", mergedAt: null },
      [],
      "for-review",
    );

    // Attempt 1/3 stays retryable ("ready")
    const attempt1 = applyPrRetryBudget(rawDecision, {
      attemptNumber: 1,
      maxAttempts: 3,
      headAdvanced: false,
      headSha: "3a49d333277dc868b786f04aaf338ccfda697f09",
    });
    assert.equal(attempt1.retry_exhausted, undefined);
    assert.equal(buildPrAgentCompletionPlan(input, attempt1, 0, 4.0).state, "ready");

    // Attempt 3/3 on the same SHA escalates to "failed" (merge:failed) so it stops looping
    const attempt3 = applyPrRetryBudget(rawDecision, {
      attemptNumber: 3,
      maxAttempts: 3,
      headAdvanced: false,
      headSha: "3a49d333277dc868b786f04aaf338ccfda697f09",
    });
    assert.equal(attempt3.retry_exhausted, true);
    assert.match(attempt3.gate_explanation, /Retry budget exhausted \(3\/3 attempts on 3a49d33\)/);
    assert.equal(buildPrAgentCompletionPlan(input, attempt3, 0, 4.0).state, "failed");

    // Advancing head_sha keeps the PR retryable so new commits get a fresh chance
    const advanced = applyPrRetryBudget(rawDecision, {
      attemptNumber: 3,
      maxAttempts: 3,
      headAdvanced: true,
      headSha: "9999999999999999999999999999999999999999",
    });
    assert.equal(advanced.retry_exhausted, undefined);
    assert.equal(buildPrAgentCompletionPlan(input, advanced, 0, 4.0).state, "ready");
  });

  test("AppStore tracks per-SHA checkpoint attempts and matches slug/short repo names in consecutive failure streaks", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "mg-checkpoint-test-"));
    const store = new AppStore(path.join(dir, "state.db"));
    try {
      const c1 = store.saveWorkCheckpoint({
        repo_name: "hashicorp/meridian-latchkey",
        pr_number: 32,
        mode: "for-review",
        head_sha: "aaaa111",
        failure_reason: "first failure",
      });
      assert.equal(c1.attempt_number, 1);
      assert.match(formatResumeCheckpointSection(c1), /Prior Attempt #1/);

      const c2 = store.saveWorkCheckpoint({
        repo_name: "hashicorp/meridian-latchkey",
        pr_number: 32,
        mode: "for-review",
        head_sha: "aaaa111",
        failure_reason: "second failure on same SHA",
      });
      assert.equal(c2.attempt_number, 2);

      // New commit SHA resets attempt_number back to 1
      const cNewSha = store.saveWorkCheckpoint({
        repo_name: "hashicorp/meridian-latchkey",
        pr_number: 32,
        mode: "for-review",
        head_sha: "bbbb222",
        failure_reason: "failure on new SHA",
      });
      assert.equal(cNewSha.attempt_number, 1);

      // Consecutive failures match both owner/repo and short repo name, and ignore systemic provider auth errors
      const id1 = store.recordProcessingStart("hashicorp/meridian-latchkey", 32, "for-review");
      store.recordProcessingComplete(id1, false, "unit tests failed");
      const id2 = store.recordProcessingStart("hashicorp/meridian-latchkey", 32, "for-review");
      store.recordProcessingComplete(
        id2,
        false,
        'pi runtime error: API key auth failed for provider rhaiis: Failed to resolve API key for provider "rhaiis"',
      );
      const id3 = store.recordProcessingStart("hashicorp/meridian-latchkey", 32, "for-review");
      store.recordProcessingComplete(id3, false, "ci checks still failing");

      const streakByShort = store.getConsecutivePrFailures("meridian-latchkey", 32);
      assert.equal(streakByShort.consecutive_failures, 2);
      const streakBySlug = store.getConsecutivePrFailures("hashicorp/meridian-latchkey", 32);
      assert.equal(streakBySlug.consecutive_failures, 2);
    } finally {
      store.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
