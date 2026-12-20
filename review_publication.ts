import { createForgeFromRepo, GitHubForge, type InlineReviewComment, type PullRequestReviewApi, type ReviewFile } from "@merge-god/github-sync";
import { renderPublishedReviewGateStatusComment } from "./evidence_comment";
import { REVIEW_GATE_CACHE_MARKER } from "./review_gate_cache";
import { redactReviewerText } from "./reviewer_privacy_model";
import { renderReviewFinding, renderSemanticReviewSection, semanticReviewFingerprint, semanticReviewSchema,
  type SemanticReview, type SemanticReviewReceipt } from "./semantic_review";

export function supportsReviewAnchor(file: ReviewFile, line: number, side: "LEFT" | "RIGHT"): boolean {
  if (!file.patch) return false;
  let left = 0;
  let right = 0;
  let inHunk = false;
  for (const text of file.patch.split("\n")) {
    const hunk = text.match(/^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/);
    if (hunk) { left = Number(hunk[1]); right = Number(hunk[2]); inHunk = true; continue; }
    if (!inHunk || text.startsWith("\\")) continue;
    if (text.startsWith("+")) { if (side === "RIGHT" && line === right) return true; right++; }
    else if (text.startsWith("-")) { if (side === "LEFT" && line === left) return true; left++; }
    else if (text.startsWith(" ")) { if (line === (side === "RIGHT" ? right : left)) return true; left++; right++; }
  }
  return false;
}

export async function publishSemanticReview(api: PullRequestReviewApi, number: number, input: unknown): Promise<SemanticReviewReceipt> {
  const report: SemanticReview = semanticReviewSchema.parse(input);
  const [pr, viewer, files] = await Promise.all([api.getPullRequest(number), api.getViewer(), api.getFiles(number)]);
  if (pr.state.toLowerCase() !== "open" || pr.head_sha !== report.head_sha) throw new Error("Review is stale or the PR is not open; review the current GitHub head before publishing");
  if (!viewer || !pr.author_login) throw new Error("Cannot establish reviewer and PR author identity");
  const changedPaths = new Set(files.map((file) => file.path));
  const reviewedPaths = new Set(report.reviewed_paths);
  if ([...reviewedPaths].some((file) => !changedPaths.has(file))) throw new Error("Reviewed paths must belong to the current PR diff");
  if (report.coverage === "complete" && files.some((file) => !reviewedPaths.has(file.path))) throw new Error("Complete coverage must account for every changed file; otherwise report partial coverage");
  const inline: InlineReviewComment[] = [];
  const unanchored: string[] = [];
  for (const finding of report.findings) {
    if (finding.path && (!changedPaths.has(finding.path) || !reviewedPaths.has(finding.path))) throw new Error(`Finding ${finding.id} must refer to a reviewed file in the PR diff`);
    const file = files.find((candidate) => candidate.path === finding.path);
    if (file && finding.line !== null && supportsReviewAnchor(file, finding.line, finding.side)) {
      inline.push({ path: file.path, line: finding.line, side: finding.side, body: renderReviewFinding(finding) });
    } else {
      unanchored.push(finding.id);
      finding.line = null;
    }
  }
  const selfReview = viewer.toLowerCase() === pr.author_login.toLowerCase();
  const formalState = selfReview || report.verdict === "comment" ? "COMMENTED" : report.verdict === "approve" ? "APPROVED" : "CHANGES_REQUESTED";
  const event = formalState === "APPROVED" ? "APPROVE" : formalState === "CHANGES_REQUESTED" ? "REQUEST_CHANGES" : "COMMENT";
  const marker = `<!-- merge-god-semantic-review:v1:${semanticReviewFingerprint(report)} -->`;
  const body = [marker, ...renderSemanticReviewSection(report, { self_review_fallback: selfReview }),
    ...(unanchored.length ? ["", `Findings without a supported diff anchor (kept in this summary, not posted at a guessed line): ${unanchored.join(", ")}.`] : []),
  ].join("\n");
  const existing = (await api.getReviews(number)).find((review) => review.author_login.toLowerCase() === viewer.toLowerCase() && review.state === formalState && review.body.includes(marker));
  const published = existing ?? await api.createReview(number, { commit_id: report.head_sha, event, body, comments: inline });
  if (!/^https:\/\//.test(published.url) || published.state !== formalState) throw new Error("GitHub did not confirm the requested review publication");
  const receipt: SemanticReviewReceipt = { report, review_url: published.url, comment_url: "", formal_state: formalState,
    self_review_fallback: selfReview, parked: false };
  const comments = await api.getComments(number);
  const owned = comments.find((comment) => comment.author_login.toLowerCase() === viewer.toLowerCase() && comment.body.includes(REVIEW_GATE_CACHE_MARKER));
  const summary = renderPublishedReviewGateStatusComment([
    { rule: "review-publication", status: report.verdict === "changes_requested" ? "blocked" : "pass",
      explanation: report.verdict === "changes_requested" ? "Blocking findings published; changes and re-review are required." : "Review published against the recorded GitHub head; this is not merge confirmation." },
  ], new Date().toISOString(), null, receipt);
  const comment = await api.writeComment(number, summary, owned?.id ?? null);
  if (!/^https:\/\//.test(comment.url)) throw new Error("GitHub did not confirm the review summary comment");
  receipt.comment_url = comment.url;
  for (const duplicate of comments) {
    if (duplicate.id === comment.id || duplicate.author_login.toLowerCase() !== viewer.toLowerCase() || !duplicate.body.includes(REVIEW_GATE_CACHE_MARKER)) continue;
    await api.writeComment(number, [
      "## Superseded Merge God status", "", `This snapshot is not current. See the [current semantic gates and status](${comment.url}).`, "",
      "<details>", "<summary>Archived snapshot — not a current verdict</summary>", "",
      redactReviewerText(duplicate.body.replaceAll(REVIEW_GATE_CACHE_MARKER, "")), "", "</details>",
    ].join("\n"), duplicate.id);
  }
  const current = await api.getPullRequest(number);
  if (current.head_sha !== report.head_sha || current.state.toLowerCase() !== "open") throw new Error("PR changed during review publication; do not merge or claim a current review");
  if (report.verdict === "changes_requested") {
    await api.parkChangesRequested(number);
    receipt.parked = true;
  }
  return receipt;
}

export async function reviewApiFromRepository(repoPath: string): Promise<PullRequestReviewApi> {
  const { forge } = await createForgeFromRepo(repoPath);
  if (!(forge instanceof GitHubForge)) throw new Error("Semantic review publication currently requires GitHub");
  return forge.getReviewApi();
}
