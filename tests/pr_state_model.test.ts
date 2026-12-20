import { describe, test } from "node:test";
import assert from "node:assert/strict";

import {
  activePrStateLabel,
  isPrStateLabel,
  isProviderAuthFailureText,
  isSystemicProviderErrorText,
  prStateFromAgentDecision,
  prStateLabel,
  prStateLabelNames,
  stalePrStateLabelNames,
} from "../pr_state";

describe("PR state model", () => {
  test("defines stable label metadata for processing states", () => {
    assert.deepEqual(prStateLabel("processing"), {
      name: "merge:processing",
      color: "026AA2",
      description: "merge-god is actively processing this PR",
    });
    assert.deepEqual(prStateLabelNames(), [
      "merge:ready",
      "merge:processing",
      "merge:embarked",
      "merge:blocked",
      "merge:changes-requested",
      "merge:failed",
      "failed:compliance",
      "failed:security",
      "merge:complete",
    ]);
  });

  test("recognizes state labels and active skip labels case-insensitively", () => {
    assert.equal(isPrStateLabel(" MERGE:READY "), true);
    assert.equal(isPrStateLabel("failed:compliance"), true);
    assert.equal(isPrStateLabel("failed:security"), true);
    assert.equal(isPrStateLabel("for-landing"), false);
    assert.equal(activePrStateLabel(["for-landing", " MERGE:BLOCKED "]), "merge:blocked");
    assert.equal(activePrStateLabel(["for-landing", "FAILED:COMPLIANCE"]), "failed:compliance");
    assert.equal(activePrStateLabel(["for-landing", "FAILED:SECURITY"]), "failed:security");
    assert.equal(activePrStateLabel(["merge:ready", "for-review"]), null);
  });

  test("plans stale labels for a target state without side effects", () => {
    assert.deepEqual(stalePrStateLabelNames("blocked"), [
      "merge:ready",
      "merge:processing",
      "merge:embarked",
      "merge:changes-requested",
      "merge:failed",
      "failed:compliance",
      "failed:security",
      "merge:complete",
    ]);
  });

  test("maps agent decisions to labels that keep retryable gate failures processable", () => {
    assert.equal(prStateFromAgentDecision({ success: true, failure_state: "failed" }), "complete");
    assert.equal(prStateFromAgentDecision({ success: false, failure_state: "blocked" }), "blocked");
    assert.equal(prStateFromAgentDecision({ success: false, failure_state: "failed:compliance" }), "failed:compliance");
    assert.equal(prStateFromAgentDecision({ success: false, failure_state: "failed:security" }), "failed:security");
    assert.equal(prStateFromAgentDecision({ success: false, failure_state: "failed" }), "ready");
    assert.equal(prStateFromAgentDecision({ success: false, failure_state: null }), "ready");
    assert.equal(
      prStateFromAgentDecision({ success: false, failure_state: "failed", retry_exhausted: true }),
      "failed",
    );
  });

  test("identifies systemic model-provider auth and reachability failures", () => {
    assert.equal(
      isProviderAuthFailureText(
        'pi runtime error: API key auth failed for provider rhaiis: Failed to resolve API key for provider "rhaiis" from shell command: rhaiis-cred-helper token',
      ),
      true,
    );
    assert.equal(isSystemicProviderErrorText("Model provider 503 Service Unavailable"), true);
    assert.equal(isSystemicProviderErrorText("unit tests failed in Go package"), false);
  });
});
