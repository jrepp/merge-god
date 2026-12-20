import { z } from "zod";
import { createHash } from "node:crypto";
import { redactReviewerText } from "./reviewer_privacy_model";
import { sanitizeMarkdownTableCell } from "./markdown_table_model";

export const SEMANTIC_GATE_IDS = ["owner-intent", "correctness", "security", "compatibility", "validation"] as const;
export const SEMANTIC_GATE_NAMES: Record<typeof SEMANTIC_GATE_IDS[number], string> = {
  "owner-intent": "Owner intent & scope", correctness: "Correctness", security: "Security",
  compatibility: "Compatibility & project fit", validation: "Validation evidence",
};
const text = z.string().trim().min(1).max(2000);
const confidence = z.enum(["high", "medium", "low"]);
const repoPath = z.string().min(1).max(500).refine((value) =>
  !value.startsWith("/") && !value.includes("\\") && !value.split("/").includes("..") && !/^[A-Za-z]:/.test(value), "Use a repository-relative path");
const gate = z.object({
  id: z.enum(SEMANTIC_GATE_IDS), status: z.enum(["pass", "blocked", "unknown", "skipped"]),
  explanation: text, confidence, confidence_reason: text,
  evidence_refs: z.array(text).max(12),
});
const finding = z.object({
  id: z.string().regex(/^[a-z0-9][a-z0-9._/-]{0,99}$/), gate: z.enum(SEMANTIC_GATE_IDS),
  kind: z.enum(["blocking", "suggestion", "question"]), severity: z.enum(["critical", "major", "minor"]),
  confidence, confidence_reason: text, title: z.string().trim().min(1).max(180),
  explanation: text, requested_change: text, evidence_refs: z.array(text).min(1).max(12),
  path: repoPath.nullable().default(null), line: z.number().int().positive().nullable().default(null),
  side: z.enum(["LEFT", "RIGHT"]).default("RIGHT"), suggestion: z.string().max(4000).nullable().default(null)
    .refine((value) => !value?.includes("```"), "Suggestions contain code only; omit Markdown fences"),
});

export const semanticReviewSchema = z.object({
  head_sha: z.string().regex(/^[a-f0-9]{40,64}$/i), verdict: z.enum(["approve", "comment", "changes_requested"]),
  summary: text, coverage: z.enum(["complete", "partial"]),
  reviewed_paths: z.array(repoPath).min(1).max(3000),
  gates: z.array(gate).length(SEMANTIC_GATE_IDS.length), findings: z.array(finding).max(30),
}).superRefine((report, ctx) => {
  if (new Set(report.gates.map((item) => item.id)).size !== SEMANTIC_GATE_IDS.length) ctx.addIssue({ code: "custom", message: "Report each canonical semantic gate exactly once" });
  if (new Set(report.findings.map((item) => item.id)).size !== report.findings.length) ctx.addIssue({ code: "custom", message: "Finding IDs must be unique" });
  const blockers = report.findings.filter((item) => item.kind === "blocking");
  if ((blockers.length > 0) !== (report.verdict === "changes_requested")) ctx.addIssue({ code: "custom", message: "Changes requested requires blocking findings, and blocking findings require changes requested" });
  for (const item of blockers) {
    if (item.confidence !== "high") ctx.addIssue({ code: "custom", message: `Blocking finding ${item.id} needs high confidence and demonstrated evidence; uncertain concerns belong in questions or suggestions` });
    if (!report.gates.some((row) => row.id === item.gate && row.status === "blocked")) ctx.addIssue({ code: "custom", message: `Blocking finding ${item.id} must block its semantic gate` });
  }
  for (const row of report.gates) {
    if (row.status === "blocked" && (!blockers.some((item) => item.gate === row.id) || row.confidence !== "high")) ctx.addIssue({ code: "custom", message: `Blocked gate ${row.id} needs a high-confidence blocking finding` });
    if (row.status === "pass" && row.evidence_refs.length === 0) ctx.addIssue({ code: "custom", message: `Passing gate ${row.id} needs evidence` });
  }
  if (report.verdict === "approve" && (report.coverage !== "complete" || report.gates.some((row) => !["pass", "skipped"].includes(row.status)))) ctx.addIssue({ code: "custom", message: "Approval requires complete declared coverage and no blocked or unknown semantic gates" });
  for (const item of report.findings) {
    if (item.line !== null && item.path === null) ctx.addIssue({ code: "custom", message: `Finding ${item.id} needs a path for its line anchor` });
  }
});

export const SEMANTIC_REVIEW_TOOL_SCHEMA = z.toJSONSchema(semanticReviewSchema, { io: "input", unrepresentable: "any" });
export type SemanticReview = z.infer<typeof semanticReviewSchema>;
export interface SemanticReviewReceipt {
  report: SemanticReview;
  review_url: string;
  comment_url: string;
  formal_state: "APPROVED" | "COMMENTED" | "CHANGES_REQUESTED";
  self_review_fallback: boolean;
  parked: boolean;
  current_head_sha?: string;
}

export const semanticReviewReceiptSchema = z.object({
  report: semanticReviewSchema, review_url: z.url().startsWith("https://"), comment_url: z.url().startsWith("https://"),
  formal_state: z.enum(["APPROVED", "COMMENTED", "CHANGES_REQUESTED"]), self_review_fallback: z.boolean(), parked: z.boolean(),
  current_head_sha: z.string().regex(/^[a-f0-9]{40,64}$/i).optional(),
});

export function semanticReviewFingerprint(report: SemanticReview): string {
  return createHash("sha256").update(JSON.stringify({ ...report,
    gates: SEMANTIC_GATE_IDS.map((id) => report.gates.find((row) => row.id === id)),
    reviewed_paths: [...new Set(report.reviewed_paths)].sort(),
  })).digest("hex").slice(0, 24);
}

export function renderReviewFinding(item: SemanticReview["findings"][number]): string {
  return redactReviewerText([
    `**${item.kind === "blocking" ? "Blocking" : item.kind === "question" ? "Question — non-blocking" : "Suggestion — non-blocking"} · ${item.severity} · ${item.confidence} confidence**`,
    `**${item.title}**`, item.explanation,
    `**Why this confidence:** ${item.confidence_reason}`,
    `**Requested change:** ${item.requested_change}`,
    `**Evidence:** ${item.evidence_refs.join("; ")}`,
    ...(item.suggestion ? ["**Proposed patch — review before applying:**", `\`\`\`suggestion\n${item.suggestion}\n\`\`\``] : []),
  ].join("\n\n"));
}

export function renderSemanticReviewSection(report: SemanticReview | null, receipt?: Partial<SemanticReviewReceipt>): string[] {
  const cell = (value: string) => sanitizeMarkdownTableCell(redactReviewerText(value), 500);
  const stale = Boolean(report && receipt?.current_head_sha && receipt.current_head_sha !== report.head_sha);
  return [
    "## Semantic gates", "",
    ...(report ? [
      `**Verdict:** ${stale ? "out of date — re-review required" : report.verdict.replaceAll("_", " ")} · **Reviewed head:** \`${report.head_sha}\` · **Coverage:** ${report.coverage}`,
      "", ...(stale ? [`**Stale review:** findings below apply to the reviewed head, not current head \`${receipt?.current_head_sha}\`. Previous gate results are not current passes.`, ""] : []),
      redactReviewerText(report.summary), "",
      ...(receipt?.formal_state ? [`**GitHub review state:** \`${receipt.formal_state}\`${receipt.review_url ? ` · [Published review](${receipt.review_url})` : ""}. This is separate from the semantic verdict and park state.`, ""] : []),
      ...(receipt?.self_review_fallback ? ["**Formal review:** comment-only because the authenticated reviewer authored this PR. No GitHub approval or formal change request is claimed; published blocking findings still park the PR.", ""] : []),
      ...(receipt?.parked ? ["**Parked:** `merge:changes-requested`. Address the blocking findings and obtain re-review; a new commit does not clear this park automatically.", ""] : []),
    ] : ["No current structured semantic review is recorded. Unknown is not a pass.", ""]),
    "| Semantic gate | Result | Confidence / basis | Evidence / explanation |",
    "| --- | --- | --- | --- |",
    ...SEMANTIC_GATE_IDS.map((id) => {
      const row = report?.gates.find((candidate) => candidate.id === id);
      return `| ${SEMANTIC_GATE_NAMES[id]} (\`${id}\`) | ${stale ? "unknown" : row?.status ?? "unknown"} | ${row ? `${row.confidence}: ${cell(row.confidence_reason)}` : "Not recorded"} | ${row ? cell(`${row.explanation} ${row.evidence_refs.join("; ")}`) : "No current structured assessment recorded."} |`;
    }),
    ...(report?.findings.length ? ["", "### Findings", "", ...report.findings.flatMap((item) => [
      `#### ${item.id} — ${item.path ? `\`${item.path}\`${item.line ? `:${item.line} (${item.side})` : ""}` : "PR scope"}`,
      "", renderReviewFinding(item), "",
    ])] : []),
  ];
}

export function publishedSemanticReview(value: unknown): SemanticReviewReceipt | null {
  const result = semanticReviewReceiptSchema.safeParse(value);
  return result.success ? result.data : null;
}

export function isPublishedChangesRequest(value: unknown): boolean {
  const receipt = publishedSemanticReview(value);
  return receipt?.parked === true && receipt.report.verdict === "changes_requested";
}
