import { isPublishedChangesRequest, publishedSemanticReview } from "./semantic_review";

export type DeliveryPhase = "changes_requested" | "reviewing" | "fixing" | "validating" | "publishing" | "waiting_ci" | "landing" | "merged" | "blocked" | "preserved";

export interface DeliveryProgress {
  pr_number: number;
  target_kind?: "pr" | "issue";
  title: string;
  phase: DeliveryPhase;
  detail: string;
  updated_at: string;
  published: boolean;
  merge_verified: boolean;
  recovery_path: string | null;
  review_url?: string;
  review_head_sha?: string;
}

export function observedWorkPhase(tool: unknown, args: unknown): { phase: DeliveryPhase; detail: string } | null {
  if (tool === "edit" || tool === "write") return { phase: "fixing", detail: "Editing the working tree; publication not yet verified." };
  if (tool !== "bash" || !args || typeof args !== "object") return null;
  const command = (args as Record<string, unknown>)["command"];
  if (typeof command !== "string") return null;
  if (/\bgh\s+pr\s+merge\b/.test(command)) return { phase: "landing", detail: "Attempting the merge; waiting for GitHub confirmation." };
  if (/\bgit\s+push\b/.test(command)) return { phase: "publishing", detail: "Running a push command; publication not yet verified." };
  if (/\bgh\s+(?:pr\s+checks|run\s+(?:watch|view))\b/.test(command)) return { phase: "waiting_ci", detail: "Inspecting or waiting for GitHub checks; no merge confirmed." };
  if (/\b(?:pre-commit\s+run|go\s+(?:test|vet|build)|cargo\s+(?:test|check|clippy)|npm\s+(?:test|run\s+(?:ci|test|typecheck|build))|just\s+(?:ci|test|lint|check|regression))\b/.test(command)) {
    return { phase: "validating", detail: "Running validation; the result is not yet a passing gate." };
  }
  return null;
}

export function reduceDeliveryProgress(
  previous: DeliveryProgress | null,
  event: string,
  data: Record<string, unknown>,
  timestamp: string,
): DeliveryProgress | null {
  const number = typeof data["pr_number"] === "number" ? data["pr_number"] : typeof data["issue_number"] === "number" ? data["issue_number"] : null;
  if ((event === "process_pr" || event === "process_issue") && data["action"] === "start" && number !== null) {
    const issue = event === "process_issue";
    return { pr_number: number, target_kind: issue ? "issue" : "pr", title: typeof data["title"] === "string" ? data["title"] : issue ? "Issue implementation" : "Pull request",
      phase: issue ? "fixing" : "reviewing", detail: issue ? "Implementing an approved issue in an isolated worktree. No pull request is verified yet." : "Gathering the diff, review feedback, and checks.", updated_at: timestamp,
      published: false, merge_verified: false, recovery_path: null };
  }
  if (!previous || (number !== null && number !== previous.pr_number) || previous.merge_verified) return previous;
  const update = (patch: Partial<DeliveryProgress>): DeliveryProgress => ({ ...previous, ...patch, updated_at: timestamp });
  if (event === "agent_progress" && data["action"] === "tool_started") {
    const phase = data["work_phase"];
    if (["fixing", "validating", "publishing", "waiting_ci", "landing"].includes(String(phase))) {
      return update({ phase: phase as DeliveryPhase, detail: typeof data["detail"] === "string" ? data["detail"] : "Work in progress." });
    }
  }
  if (event === "agent_observation" && data["category"] !== "tool_started" && data["category"] !== "tool_completed") {
    const summary = typeof data["summary"] === "string" ? data["summary"] : "";
    if (summary) return update({ detail: `Agent report: ${summary.slice(0, 500)}` });
  }
  if (event === "git_ops" && data["event"] === "git.worktree.changes_pushed") {
    return update({ phase: "waiting_ci", published: true, detail: "Git push succeeded. CI and merge status still need verification." });
  }
  if (event === "git_ops" && data["event"] === "git.worktree.changes_preserved") {
    return update({ phase: "preserved", recovery_path: typeof data["path"] === "string" ? data["path"] : null,
      detail: "Unfinished local work is preserved for recovery. This is not a landing." });
  }
  if (event === "pr_delivery" && data["action"] === "github_state" && data["state"] !== "MERGED") {
    const head = data["head_sha"];
    const before = data["previous_head_sha"];
    if (typeof head === "string" && typeof before === "string" && /^[a-f0-9]{40,64}$/i.test(head) && /^[a-f0-9]{40,64}$/i.test(before) && head !== before) {
      return update({ published: true, detail: "GitHub confirms the PR head changed. A merge has not been confirmed." });
    }
  }
  if ((event === "verify_pr_merge" && data["success"] === true || event === "pr_delivery" && data["action"] === "github_state") && data["state"] === "MERGED" && typeof data["merged_at"] === "string" && data["merged_at"]) {
    return update({ phase: "merged", merge_verified: true, detail: "GitHub confirms the PR is merged." });
  }
  if (event === "process_pr" && data["action"] === "changes_requested_park") return update({
    phase: data["blocking_comment_published"] === true ? "changes_requested" : "blocked",
    detail: data["blocking_comment_published"] === true
      ? "Changes requested. Blocking review comments are published; this PR is parked until changes, re-review, and explicit unpark."
      : "Blocking-review summary could not be published. No remediation or merge was attempted.",
  });
  if (event === "process_pr" && data["action"] === "complete") {
    const result = data["result"] && typeof data["result"] === "object" ? data["result"] as Record<string, unknown> : {};
    const review = publishedSemanticReview(result["semantic_review"]);
    if (review && isPublishedChangesRequest(review)) return update({ phase: "changes_requested", review_url: review.review_url,
      review_head_sha: review.report.head_sha,
      detail: "Changes requested. Published high-confidence blocking findings must be addressed and re-reviewed; pushing a new commit does not automatically unpark the PR." });
  }
  if (event === "request_confirmation") return update({ phase: "blocked", detail: `Approval needed: ${String(data["description"] ?? "maintainer decision")}` });
  if (event === "process_issue" && data["action"] === "complete" && data["success"] === true && typeof data["pr_url"] === "string") {
    return update({ phase: "waiting_ci", published: true, detail: `Implementation PR verified: ${data["pr_url"]}. Review and merge are not confirmed.` });
  }
  if ((event === "process_pr" || event === "process_issue") && data["action"] === "complete" && !previous.merge_verified && previous.phase !== "preserved") {
    const result = data["result"] && typeof data["result"] === "object" ? data["result"] as Record<string, unknown> : {};
    const reason = data["reason"] ?? result["error"] ?? result["summary"];
    return update({ phase: "blocked", detail: typeof reason === "string" && reason.trim()
      ? reason.slice(0, 700) : "Run ended without a verified merge. Review the run evidence before continuing." });
  }
  return previous;
}
