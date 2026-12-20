import assert from "node:assert/strict";
import { test } from "node:test";
import { semanticReviewSchema, renderSemanticReviewSection, renderReviewFinding, isPublishedChangesRequest, SEMANTIC_REVIEW_TOOL_SCHEMA } from "../semantic_review";
import { publishSemanticReview, supportsReviewAnchor } from "../review_publication";
import { classifyPrAgentResult, buildPrAgentCompletionPlan } from "../pr_processor_model";
import { activePrStateLabel, isStaleProcessingLabel, prStateFromAgentDecision } from "../pr_state";
import { renderPublishedReviewGateStatusComment } from "../evidence_comment";
import { finalReviewGateStatuses } from "../review_gate_status";
import { SEMANTIC_REVIEW_TOOL_SCHEMA as PACKAGED_REVIEW_SCHEMA } from "../pi/review_contract";
import { semanticReport, semanticReceipt, recordingReviewApi, REVIEW_HEAD } from "./helpers/semantic_review_fixture";

test("the standalone Pi package's review schema matches the canonical runtime contract", () => {
  assert.deepEqual(PACKAGED_REVIEW_SCHEMA, SEMANTIC_REVIEW_TOOL_SCHEMA);
});

test("uncertain findings are explicit non-blocking questions, never fabricated change requests", () => {
  const report = semanticReport(true);
  report.findings[0]!.confidence = "medium";
  assert.equal(semanticReviewSchema.safeParse(report).success, false);
  report.findings[0]!.kind = "question";
  report.verdict = "comment";
  report.gates.find((gate) => gate.id === "correctness")!.status = "unknown";
  assert.equal(semanticReviewSchema.safeParse(report).success, true);
  assert.match(renderReviewFinding(report.findings[0]!), /Question — non-blocking/);
  assert.match(renderReviewFinding(report.findings[0]!), /medium confidence/);
});

test("canonical gates, confidence rationale, evidence, coverage and verdict must be coherent", () => {
  const report = semanticReport();
  report.gates[1]!.id = report.gates[0]!.id;
  assert.equal(semanticReviewSchema.safeParse(report).success, false);
  const unknown = semanticReport(); unknown.gates[0]!.status = "unknown";
  assert.equal(semanticReviewSchema.safeParse(unknown).success, false);
  const partial = semanticReport(); partial.coverage = "partial";
  assert.equal(semanticReviewSchema.safeParse(partial).success, false);
  const noEvidence = semanticReport(); noEvidence.gates[0]!.evidence_refs = [];
  assert.equal(semanticReviewSchema.safeParse(noEvidence).success, false);
  const invalidPath = semanticReport(true); invalidPath.findings[0]!.path = "../secret.txt";
  assert.equal(semanticReviewSchema.safeParse(invalidPath).success, false);
});

test("inline anchors are checked against actual old/new diff lines", () => {
  const file = { path: "src/queue.ts", patch: "@@ -10,2 +20,2 @@\n keep();\n-old();\n+new();" };
  assert.equal(supportsReviewAnchor(file, 21, "RIGHT"), true);
  assert.equal(supportsReviewAnchor(file, 11, "LEFT"), true);
  assert.equal(supportsReviewAnchor(file, 11, "RIGHT"), false);
  assert.equal(supportsReviewAnchor({ ...file, patch: null }, 21, "RIGHT"), false);
});

test("blocking comments and canonical summary are published before applying the park", async () => {
  const fake = recordingReviewApi();
  const receipt = await publishSemanticReview(fake.api, 42, semanticReport(true));
  assert.deepEqual(fake.calls.filter((call) => call !== "read-pr"), ["publish-review", "publish-summary", "park"]);
  assert.equal(fake.submissions[0]?.event, "REQUEST_CHANGES");
  assert.equal(fake.submissions[0]?.commit_id, REVIEW_HEAD);
  assert.equal(fake.submissions[0]?.comments[0]?.line, 2);
  assert.match(fake.submissions[0]!.comments[0]!.body, /high confidence/);
  assert.match(fake.submissions[0]!.comments[0]!.body, /Why this confidence/);
  assert.match(fake.comments[0]!.body, /Owner intent &amp; scope|Owner intent & scope/);
  assert.equal(isPublishedChangesRequest(receipt), true);
});

test("comment-only self-review fallback is honest and still parks published blockers", async () => {
  const fake = recordingReviewApi(); fake.selfReview();
  const receipt = await publishSemanticReview(fake.api, 42, semanticReport(true));
  assert.equal(fake.submissions[0]?.event, "COMMENT");
  assert.equal(receipt.formal_state, "COMMENTED");
  assert.equal(receipt.self_review_fallback, true);
  assert.equal(receipt.parked, true);
  assert.match(fake.submissions[0]!.body, /No GitHub approval or formal change request is claimed/);
});

test("failed comment publication never applies a changes-requested park", async () => {
  const fake = recordingReviewApi(); fake.failNextComment();
  await assert.rejects(publishSemanticReview(fake.api, 42, semanticReport(true)), /comment publication failed/);
  assert.ok(!fake.calls.includes("park"));
});

test("retry after a label failure does not duplicate inline review comments", async () => {
  const fake = recordingReviewApi(); fake.failNextPark();
  await assert.rejects(publishSemanticReview(fake.api, 42, semanticReport(true)), /label publication failed/);
  const receipt = await publishSemanticReview(fake.api, 42, semanticReport(true));
  assert.equal(fake.submissions.length, 1);
  assert.equal(fake.comments.length, 1);
  assert.equal(receipt.parked, true);
});

test("stale heads and false complete-coverage claims cannot be published", async () => {
  const fake = recordingReviewApi(); fake.setHead("b".repeat(40));
  await assert.rejects(publishSemanticReview(fake.api, 42, semanticReport()), /stale/);
  assert.equal(fake.submissions.length, 0);
  fake.setHead(REVIEW_HEAD);
  const report = semanticReport(); report.reviewed_paths = ["not-in-diff.ts"];
  await assert.rejects(publishSemanticReview(fake.api, 42, report), /current PR diff/);
});

test("a head change during publication prevents the park transition", async () => {
  const fake = recordingReviewApi();
  const read = fake.api.getPullRequest;
  let reads = 0;
  fake.api.getPullRequest = async (number) => { if (++reads === 2) fake.setHead("b".repeat(40)); return read(number); };
  await assert.rejects(publishSemanticReview(fake.api, 42, semanticReport(true)), /changed during review publication/);
  assert.ok(fake.calls.includes("publish-summary"));
  assert.ok(!fake.calls.includes("park"));
});

test("duplicate owned status snapshots are retired without changing another reviewer's comments", async () => {
  const fake = recordingReviewApi();
  const marker = "<!-- merge-god-review-gate-cache:v1 -->";
  fake.comments.push(
    { id: 1, body: marker + "old status", author_login: "reviewer", url: "https://example.test/comment/1" },
    { id: 2, body: marker + "another stale status", author_login: "reviewer", url: "https://example.test/comment/2" },
    { id: 3, body: marker + "human notes", author_login: "another-reviewer", url: "https://example.test/comment/3" },
  );
  await publishSemanticReview(fake.api, 42, semanticReport(true));
  assert.match(fake.comments[0]!.body, /Semantic gates/);
  assert.match(fake.comments[1]!.body, /Superseded/);
  assert.doesNotMatch(fake.comments[1]!.body, /merge-god-review-gate-cache/);
  assert.equal(fake.comments[2]!.body, marker + "human notes");
});

test("unsupported diff anchors fall back to a visible finding, not a guessed line", async () => {
  const fake = recordingReviewApi(); const report = semanticReport(true); report.findings[0]!.line = 999;
  const receipt = await publishSemanticReview(fake.api, 42, report);
  assert.equal(receipt.report.findings[0]?.line, null);
  assert.equal(fake.submissions[0]?.comments.length, 0);
  assert.match(fake.submissions[0]!.body, /without a supported diff anchor/);
  assert.match(fake.submissions[0]!.body, /retry-loses-task/);
});

test("changes requested is a durable per-PR lock, not a generic failed/retry state", () => {
  const decision = classifyPrAgentResult({ returncode: 0, stdout: "", stderr: "", result: { status: "failure", semantic_review: semanticReceipt() } }, { state: "OPEN" });
  assert.equal(decision.failure_state, "changes_requested");
  assert.equal(prStateFromAgentDecision(decision), "changes_requested");
  const plan = buildPrAgentCompletionPlan({ pr_number: 42, title: "Repair queue", head_branch: "feature", base_branch: "main", url: "https://example.test/pr/42", mode: "for-review" }, decision, 0, 1);
  assert.match(plan.notification.title, /Changes Requested/);
  assert.doesNotMatch(plan.notification.title, /Failed/);
  assert.equal(activePrStateLabel(["for-review", "merge:changes-requested"]), "merge:changes-requested");
  const mixedState = activePrStateLabel(["merge:processing", "merge:changes-requested", "for-review"]);
  assert.equal(mixedState, "merge:changes-requested");
  assert.equal(isStaleProcessingLabel(mixedState, "2020-01-01T00:00:00Z"), false);
  assert.equal(isStaleProcessingLabel("merge:changes-requested", "2020-01-01T00:00:00Z"), false);
});

test("merge comments show one canonical semantic vocabulary and clearly flag stale reviews", () => {
  const receipt = semanticReceipt();
  const body = renderPublishedReviewGateStatusComment([], "2026-12-01T00:00:00Z", null, receipt);
  assert.match(body, /Changes requested: address the published blocking findings/);
  for (const id of ["owner-intent", "correctness", "security", "compatibility", "validation"]) assert.ok(body.includes(`\`${id}\``));
  assert.match(body, /high: Checked the changed code path/);
  const stale = renderSemanticReviewSection(receipt.report, { ...receipt, current_head_sha: "b".repeat(40) }).join("\n");
  assert.match(stale, /Stale review/);
  assert.doesNotMatch(stale, /\| pass \|/);
  assert.match(renderReviewFinding(receipt.report.findings[0]!), /```suggestion\nreturn retry\(task\);\n```/);
});

test("final merged comments refresh checks and never instruct users to fix historical merge conflicts", () => {
  const gates = finalReviewGateStatuses({ state: "MERGED", mergeStateStatus: "UNKNOWN", statusCheckRollup: [{ name: "post-merge-test", conclusion: "FAILURE", status: "COMPLETED" }] },
    { conflicts: { has_conflicts: true }, merge_blockers: [{ kind: "merge_state_blocked" }] }, "owner rules");
  const body = renderPublishedReviewGateStatusComment(gates);
  assert.match(body, /PR is merged/);
  assert.match(body, /post-merge checks need follow-up/);
  assert.doesNotMatch(body, /Resolve the listed merge conflict/);
  assert.equal(gates.find((gate) => gate.rule === "merge-conflicts")?.status, "skipped");
  assert.equal(gates.find((gate) => gate.rule === "ci-status")?.status, "fail");
});
