import type { PullRequestReviewApi, PublishedReview, ReviewComment } from "@merge-god/github-sync";
import { SEMANTIC_GATE_IDS, type SemanticReview, type SemanticReviewReceipt } from "../../semantic_review";

export const REVIEW_HEAD = "a".repeat(40);
export function semanticReport(blocking = false): SemanticReview {
  return {
    head_sha: REVIEW_HEAD, verdict: blocking ? "changes_requested" : "approve", summary: "Review the queue retry contract against owner intent.",
    coverage: "complete", reviewed_paths: ["src/queue.ts"],
    gates: SEMANTIC_GATE_IDS.map((id) => ({ id, status: blocking && id === "correctness" ? "blocked" : "pass",
      explanation: id === "correctness" && blocking ? "The retry discards the original task." : "The reviewed change satisfies the recorded contract.",
      confidence: "high", confidence_reason: "Checked the changed code path and its contract test.", evidence_refs: ["code:src/queue.ts:2", "test:queue retry contract"] })),
    findings: blocking ? [{ id: "retry-loses-task", gate: "correctness", kind: "blocking", severity: "major", confidence: "high",
      confidence_reason: "The failing contract test reproduces the lost task.", title: "Retain the original task during retry", explanation: "The new branch drops the task before retrying it.",
      requested_change: "Retain the task until retry completion and add a regression test.", evidence_refs: ["code:src/queue.ts:2", "test:retry retains the task"],
      path: "src/queue.ts", line: 2, side: "RIGHT", suggestion: "return retry(task);" }] : [],
  };
}

export function semanticReceipt(blocking = true): SemanticReviewReceipt {
  return { report: semanticReport(blocking), review_url: "https://example.test/owner/repo/pull/42#pullrequestreview-1",
    comment_url: "https://example.test/owner/repo/pull/42#issuecomment-2", formal_state: blocking ? "CHANGES_REQUESTED" : "APPROVED",
    self_review_fallback: false, parked: blocking };
}

export function recordingReviewApi() {
  const calls: string[] = [];
  const reviews: PublishedReview[] = [];
  const comments: ReviewComment[] = [];
  const submissions: Parameters<PullRequestReviewApi["createReview"]>[1][] = [];
  let head = REVIEW_HEAD;
  let author = "developer";
  let parkFailures = 0;
  let commentFailures = 0;
  let parked = false;
  const api: PullRequestReviewApi = {
    async getPullRequest() { calls.push("read-pr"); return { head_sha: head, author_login: author, state: "open", url: "https://example.test/owner/repo/pull/42", labels: parked ? ["merge:changes-requested"] : [] };  },
    async getViewer() { return "reviewer"; },
    async getFiles() { return [{ path: "src/queue.ts", patch: "@@ -1,3 +1,3 @@\n export function run(task) {\n-return task;\n+return retry();\n }" }]; },
    async getReviews() { return reviews; },
    async getComments() { return comments; },
    async createReview(_number, input) {
      calls.push("publish-review"); submissions.push(input);
      const review = { id: reviews.length + 1, url: "https://example.test/owner/repo/pull/42#pullrequestreview-1", author_login: "reviewer", body: input.body, submitted_at: "2026-12-01T00:00:00Z",
        state: input.event === "APPROVE" ? "APPROVED" : input.event === "REQUEST_CHANGES" ? "CHANGES_REQUESTED" : "COMMENTED" };
      reviews.push(review); return review;
    },
    async writeComment(_number, body, existingId) {
      calls.push("publish-summary");
      if (commentFailures-- > 0) throw new Error("comment publication failed");
      const comment = { id: existingId ?? comments.length + 1, url: "https://example.test/owner/repo/pull/42#issuecomment-2", body, author_login: "reviewer" };
      const index = comments.findIndex((value) => value.id === existingId);
      if (index >= 0) comments[index] = comment; else comments.push(comment);
      return comment;
    },
    async parkChangesRequested() {
      calls.push("park");
      if (parkFailures-- > 0) throw new Error("label publication failed");
      parked = true;
    },
  };
  return { api, calls, reviews, comments, submissions,
    setHead(value: string) { head = value; }, setParked(value: boolean) { parked = value; }, selfReview() { author = "reviewer"; },
    failNextPark() { parkFailures = 1; }, failNextComment() { commentFailures = 1; } };
}
