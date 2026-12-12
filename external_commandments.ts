/**
 * External Commandments — dynamic derivation and downstream-failure revision.
 *
 * Allows onboarding external repositories that do not contain an in-repo
 * `commandments.yaml` without modifying those repositories:
 *   1. Derives compact, bounded commandments from the repo's own rules
 *      (`AGENTS.md`, `CLAUDE.md`, `CONTRIBUTING.md`, `package.json`, `go.mod`,
 *      `Cargo.toml`, `justfile`, `.github/workflows/*`) or falls back to
 *      merge-god's default merge policies.
 *   2. Dynamically revises external commandments from downstream failure
 *      signals (CI failures, lint/test misses, conflicts, review rejections,
 *      security findings, worktree hygiene issues) so subsequent PR runs
 *      produce sharper, more sanctimonious findings.
 */

import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import YAML from "yaml";
import { discoverRepoSkills } from "./guidance_audit";

export const DEFAULT_EXTERNAL_COMMANDMENTS_DIR = ".merge-god/commandments";
export const MAX_EXTRACTED_REPO_RULES = 12;
export const MAX_TOTAL_RULES = 24;
export const MAX_GUIDANCE_CHARS = 12_000;

export type DownstreamFailureKind =
  | "ci_failure"
  | "lint_failure"
  | "test_failure"
  | "conflict_failure"
  | "review_rejection"
  | "security_finding"
  | "worktree_dirty"
  | "other";

export interface DownstreamFailureSignal {
  kind: DownstreamFailureKind;
  summary: string;
  check_name?: string;
  pr_number?: number;
  occurred_at?: string;
}

export interface CommandmentRevisionRecord {
  revision: number;
  timestamp: string;
  trigger: DownstreamFailureKind | "initial_derivation";
  summary: string;
  added_rules: string[];
  pr_number?: number;
}

export interface ExternalCommandmentsDoc {
  version: 1;
  repo: string;
  source: "derived" | "revised";
  revision: number;
  updated_at: string;
  remediation_mode: "observe-only" | "validate-only" | "mechanical-fixes" | "bounded-fixes";
  derived_from: string[];
  ecosystems: string[];
  verification_commands: string[];
  skills: string[];
  rules: string[];
  revisions: CommandmentRevisionRecord[];
}

export const DEFAULT_MERGE_POLICY_RULES: readonly string[] = [
  "Keep changes strictly scoped to the pull request intent; do not bundle unrelated refactors.",
  "Resolve merge conflicts against the target base branch using a clean merge commit unless repo rules mandate rebasing.",
  "Run local build, lint, typecheck, and relevant unit tests before pushing and cite concrete command evidence.",
  "Never introduce hardcoded secrets, credentials, internal hostnames, or local filesystem paths.",
  "Address every actionable code review comment or explain explicitly why a suggestion is deferred.",
  "Leave the isolated worktree clean with all intended commits pushed before completing.",
];

export function sanitizeRepoFileStem(repoName: string): string {
  const cleaned = repoName
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "__")
    .replace(/^_+|_+$/g, "");
  return cleaned || "unknown-repo";
}

export function externalCommandmentsPath(
  repoName: string,
  commandmentsDir = DEFAULT_EXTERNAL_COMMANDMENTS_DIR,
): string {
  return path.resolve(commandmentsDir, `${sanitizeRepoFileStem(repoName)}.yaml`);
}

function extractImperativeRulesFromMarkdown(markdown: string, maxRules: number): string[] {
  const rules: string[] = [];
  const seen = new Set<string>();
  const lines = markdown.split(/\r?\n/);
  let inCodeFence = false;

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (line.startsWith("```")) {
      inCodeFence = !inCodeFence;
      continue;
    }
    if (inCodeFence || !line) continue;

    // Match bullet/numbered guidelines that state concrete imperative expectations
    const bulletMatch = line.match(/^(?:[-*]|\d+\.)\s+(.+)$/);
    if (!bulletMatch?.[1]) continue;
    const candidate = bulletMatch[1]
      .replace(/\*\*/g, "")
      .replace(/`/g, "'")
      .replace(/\s+/g, " ")
      .trim();

    if (candidate.length < 24 || candidate.length > 220) continue;
    if (!/\b(must|never|always|do not|don't|require|verify|run|keep|avoid|ensure|check|test|lint|build)\b/i.test(candidate)) {
      continue;
    }
    const key = candidate.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    rules.push(candidate);
    if (rules.length >= maxRules) break;
  }

  return rules;
}

function detectEcosystemsAndCommands(repoPath: string): {
  ecosystems: string[];
  commands: string[];
  sources: string[];
} {
  const ecosystems: string[] = [];
  const commands: string[] = [];
  const sources: string[] = [];

  const pkgPath = path.join(repoPath, "package.json");
  if (existsSync(pkgPath)) {
    ecosystems.push("node");
    sources.push("package.json");
    try {
      const pkg = JSON.parse(readFileSync(pkgPath, "utf8")) as { scripts?: Record<string, unknown> };
      const scripts = pkg.scripts ?? {};
      for (const scriptName of ["ci", "typecheck", "lint", "test", "build"]) {
        if (typeof scripts[scriptName] === "string") {
          commands.push(`npm run ${scriptName}`);
        }
      }
    } catch {
      // ignore malformed package.json
    }
  }

  if (existsSync(path.join(repoPath, "go.mod"))) {
    ecosystems.push("go");
    sources.push("go.mod");
    commands.push("go test ./...");
  }

  if (existsSync(path.join(repoPath, "Cargo.toml"))) {
    ecosystems.push("rust");
    sources.push("Cargo.toml");
    commands.push("cargo test");
  }

  if (existsSync(path.join(repoPath, "pyproject.toml")) || existsSync(path.join(repoPath, "pytest.ini"))) {
    ecosystems.push("python");
    sources.push(existsSync(path.join(repoPath, "pyproject.toml")) ? "pyproject.toml" : "pytest.ini");
    commands.push("pytest");
  }

  if (existsSync(path.join(repoPath, "justfile")) || existsSync(path.join(repoPath, "Justfile"))) {
    const jf = existsSync(path.join(repoPath, "justfile")) ? "justfile" : "Justfile";
    sources.push(jf);
    try {
      const raw = readFileSync(path.join(repoPath, jf), "utf8");
      if (/^ci\s*:/m.test(raw)) commands.unshift("just ci");
      else if (/^test\s*:/m.test(raw)) commands.push("just test");
      if (/^lint\s*:/m.test(raw)) commands.push("just lint");
    } catch {
      // ignore
    }
  }

  const wfDir = path.join(repoPath, ".github", "workflows");
  if (existsSync(wfDir)) {
    try {
      const wfs = readdirSync(wfDir).filter((f) => /\.(ya?ml)$/i.test(f));
      if (wfs.length > 0) sources.push(`.github/workflows (${wfs.length})`);
    } catch {
      // ignore
    }
  }

  return {
    ecosystems: Array.from(new Set(ecosystems)),
    commands: Array.from(new Set(commands)).slice(0, 6),
    sources,
  };
}

/**
 * Derive compact external commandments for a repository from its own docs/config
 * or fall back to merge-god's default merge policies.
 */
export function deriveExternalCommandments(opts: {
  repoName: string;
  repoPath: string;
  remediationMode?: ExternalCommandmentsDoc["remediation_mode"];
}): ExternalCommandmentsDoc {
  const derivedFrom: string[] = [];
  const extractedRules: string[] = [];

  for (const docFile of ["AGENTS.md", "CLAUDE.md", "CONTRIBUTING.md", ".github/CONTRIBUTING.md"]) {
    const full = path.join(opts.repoPath, docFile);
    if (!existsSync(full)) continue;
    derivedFrom.push(docFile);
    try {
      const raw = readFileSync(full, "utf8");
      const found = extractImperativeRulesFromMarkdown(raw, MAX_EXTRACTED_REPO_RULES - extractedRules.length);
      extractedRules.push(...found);
    } catch {
      // ignore unreadable doc
    }
    if (extractedRules.length >= MAX_EXTRACTED_REPO_RULES) break;
  }

  const { ecosystems, commands, sources } = detectEcosystemsAndCommands(opts.repoPath);
  derivedFrom.push(...sources);

  const { skills } = discoverRepoSkills(opts.repoPath);
  const rules: string[] = [];
  const seen = new Set<string>();
  const addRule = (rule: string): void => {
    const norm = rule.trim();
    if (!norm) return;
    const key = norm.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    rules.push(norm);
  };

  for (const r of extractedRules) addRule(r);
  for (const r of DEFAULT_MERGE_POLICY_RULES) addRule(r);
  if (derivedFrom.length === 0) {
    derivedFrom.push("merge-god:default-merge-policy");
  }

  const now = new Date().toISOString();
  return {
    version: 1,
    repo: opts.repoName,
    source: "derived",
    revision: 1,
    updated_at: now,
    remediation_mode: opts.remediationMode ?? "bounded-fixes",
    derived_from: Array.from(new Set(derivedFrom)),
    ecosystems,
    verification_commands: commands,
    skills: skills.slice(0, 20),
    rules: rules.slice(0, MAX_TOTAL_RULES),
    revisions: [
      {
        revision: 1,
        timestamp: now,
        trigger: "initial_derivation",
        summary: `Derived from ${derivedFrom.join(", ")}`,
        added_rules: [],
      },
    ],
  };
}

export function saveExternalCommandments(filePath: string, doc: ExternalCommandmentsDoc): void {
  mkdirSync(path.dirname(filePath), { recursive: true });
  writeFileSync(filePath, YAML.stringify(doc, { lineWidth: 110 }), "utf8");
}

export function loadExternalCommandments(filePath: string): ExternalCommandmentsDoc | null {
  if (!existsSync(filePath)) return null;
  try {
    const raw = readFileSync(filePath, "utf8");
    const parsed = YAML.parse(raw) as Partial<ExternalCommandmentsDoc> | null;
    if (!parsed || typeof parsed !== "object" || !Array.isArray(parsed.rules)) return null;
    return {
      version: 1,
      repo: typeof parsed.repo === "string" ? parsed.repo : "unknown",
      source: parsed.source === "revised" ? "revised" : "derived",
      revision: typeof parsed.revision === "number" ? parsed.revision : 1,
      updated_at: typeof parsed.updated_at === "string" ? parsed.updated_at : new Date().toISOString(),
      remediation_mode: parsed.remediation_mode ?? "bounded-fixes",
      derived_from: Array.isArray(parsed.derived_from) ? parsed.derived_from.map(String) : [],
      ecosystems: Array.isArray(parsed.ecosystems) ? parsed.ecosystems.map(String) : [],
      verification_commands: Array.isArray(parsed.verification_commands) ? parsed.verification_commands.map(String) : [],
      skills: Array.isArray(parsed.skills) ? parsed.skills.map(String) : [],
      rules: parsed.rules.map(String),
      revisions: Array.isArray(parsed.revisions) ? parsed.revisions : [],
    };
  } catch {
    return null;
  }
}

function synthesizeRuleFromFailure(signal: DownstreamFailureSignal): string {
  const check = signal.check_name?.trim();
  const detail = signal.summary.replace(/\s+/g, " ").trim().slice(0, 140);
  switch (signal.kind) {
    case "lint_failure":
      return check
        ? `Run lint/format gate '${check}' locally and resolve all warnings/errors before pushing (${detail}).`
        : `Run repository lint/format checks locally before pushing; prior downstream run failed: ${detail}.`;
    case "test_failure":
      return check
        ? `Reproduce and pass failing test suite '${check}' locally before pushing (${detail}).`
        : `Verify affected test suites locally before pushing; prior downstream test failure: ${detail}.`;
    case "ci_failure":
      return check
        ? `Verify required CI check '${check}' locally before pushing; prior run failed: ${detail}.`
        : `Verify failing CI gate locally before pushing: ${detail}.`;
    case "conflict_failure":
      return `Fetch origin and merge the latest base branch early to resolve recurring conflict hotspots (${detail}).`;
    case "review_rejection":
      return `Pre-check for recurring reviewer objection before requesting review: ${detail}.`;
    case "security_finding":
      return `Enforce security gate before pushing — prior downstream run flagged: ${detail}.`;
    case "worktree_dirty":
      return `Ensure all generated/modified files are either committed cleanly or discarded before finalizing the worktree (${detail}).`;
    default:
      return `Guard against prior downstream failure before pushing: ${detail}.`;
  }
}

/**
 * Classify a downstream PR agent failure into concrete, actionable failure
 * signals suitable for revising external commandments.
 */
export function classifyDownstreamFailureSignals(opts: {
  prNumber?: number;
  failureReason?: string | null;
  stderr?: string | null;
  failedChecks?: Array<{ name?: string; conclusion?: string }>;
}): DownstreamFailureSignal[] {
  const signals: DownstreamFailureSignal[] = [];
  const text = `${opts.failureReason ?? ""}\n${opts.stderr ?? ""}`.trim();
  const lower = text.toLowerCase();

  const NON_FAILURE_CONCLUSIONS = new Set(["cancelled", "canceled", "skipped", "neutral", "stale", "success"]);
  for (const check of (opts.failedChecks ?? []).slice(0, 5)) {
    const name = check.name?.trim();
    if (!name) continue;
    const conclusionLower = (check.conclusion ?? "failure").trim().toLowerCase();
    if (NON_FAILURE_CONCLUSIONS.has(conclusionLower)) continue;
    if (signals.length >= 3) break;
    const checkLower = name.toLowerCase();
    const kind: DownstreamFailureKind =
      /lint|fmt|format|typecheck|tsc|clippy|ruff|eslint/.test(checkLower)
        ? "lint_failure"
        : /sec|sast|codeql|trivy|mend|vuln|secret/.test(checkLower)
          ? "security_finding"
          : /test|spec|jest|vitest|pytest|e2e/.test(checkLower)
            ? "test_failure"
            : "ci_failure";
    signals.push({
      kind,
      check_name: name,
      summary: `${name} (${check.conclusion ?? "failure"})`,
      ...(opts.prNumber ? { pr_number: opts.prNumber } : {}),
    });
  }

  if (signals.length === 0 && text.length > 0) {
    const snippet = text.replace(/\s+/g, " ").slice(0, 140);
    let kind: DownstreamFailureKind = "other";
    if (/conflict|mergeable|diverg/.test(lower)) kind = "conflict_failure";
    else if (/lint|format|typecheck|tsc|golangci-lint|eslint|clippy/.test(lower)) kind = "lint_failure";
    else if (/security|secret|cwe|vuln/.test(lower)) kind = "security_finding";
    else if (/review|changes requested/.test(lower)) kind = "review_rejection";
    else if (/worktree|uncommitted|dirty/.test(lower)) kind = "worktree_dirty";
    else if (/test|assert|fail/.test(lower)) kind = "test_failure";
    signals.push({
      kind,
      summary: snippet,
      ...(opts.prNumber ? { pr_number: opts.prNumber } : {}),
    });
  }

  return signals;
}

/**
 * Dynamically revise an external commandments document using downstream failure
 * signals. Deduplicates existing rules and appends a revision audit entry.
 */
export function reviseExternalCommandments(opts: {
  filePath: string;
  repoName: string;
  repoPath?: string;
  failureSignals: DownstreamFailureSignal[];
}): { doc: ExternalCommandmentsDoc; added_rules: string[]; changed: boolean } {
  let doc = loadExternalCommandments(opts.filePath);
  if (!doc) {
    doc = opts.repoPath && existsSync(opts.repoPath)
      ? deriveExternalCommandments({ repoName: opts.repoName, repoPath: opts.repoPath })
      : {
          version: 1,
          repo: opts.repoName,
          source: "derived",
          revision: 1,
          updated_at: new Date().toISOString(),
          remediation_mode: "bounded-fixes",
          derived_from: ["merge-god:default-merge-policy"],
          ecosystems: [],
          verification_commands: [],
          skills: [],
          rules: [...DEFAULT_MERGE_POLICY_RULES],
          revisions: [],
        };
  }

  const existingKeys = new Set(doc.rules.map((r) => r.trim().toLowerCase()));
  const addedRules: string[] = [];
  for (const signal of opts.failureSignals) {
    const rule = synthesizeRuleFromFailure(signal);
    const key = rule.toLowerCase();
    if (existingKeys.has(key)) continue;
    existingKeys.add(key);
    addedRules.push(rule);
  }

  if (addedRules.length === 0) {
    return { doc, added_rules: [], changed: false };
  }

  const now = new Date().toISOString();
  const nextRevision = doc.revision + 1;
  const firstSignal = opts.failureSignals[0];
  const updated: ExternalCommandmentsDoc = {
    ...doc,
    source: "revised",
    revision: nextRevision,
    updated_at: now,
    rules: [...addedRules, ...doc.rules].slice(0, MAX_TOTAL_RULES),
    revisions: [
      ...doc.revisions.slice(-19),
      {
        revision: nextRevision,
        timestamp: now,
        trigger: firstSignal?.kind ?? "other",
        summary: firstSignal?.summary.slice(0, 180) ?? "Downstream failure revision",
        added_rules: addedRules,
        ...(firstSignal?.pr_number ? { pr_number: firstSignal.pr_number } : {}),
      },
    ],
  };

  saveExternalCommandments(opts.filePath, updated);
  return { doc: updated, added_rules: addedRules, changed: true };
}

/**
 * Load an external commandments file, or derive & persist one if missing.
 */
export function loadOrDeriveExternalCommandments(opts: {
  repoName: string;
  repoPath: string;
  explicitPath?: string | null;
  commandmentsDir?: string;
  persist?: boolean;
}): { filePath: string; doc: ExternalCommandmentsDoc; created: boolean } {
  const filePath = opts.explicitPath?.trim()
    ? path.resolve(opts.explicitPath.trim())
    : externalCommandmentsPath(opts.repoName, opts.commandmentsDir ?? DEFAULT_EXTERNAL_COMMANDMENTS_DIR);
  const existing = loadExternalCommandments(filePath);
  if (existing) {
    return { filePath, doc: existing, created: false };
  }
  const derived = deriveExternalCommandments({ repoName: opts.repoName, repoPath: opts.repoPath });
  if (opts.persist !== false) {
    saveExternalCommandments(filePath, derived);
  }
  return { filePath, doc: derived, created: true };
}

/** Format an ExternalCommandmentsDoc as bounded prompt text for `getMergeRules()`. */
export function formatExternalCommandmentsForPrompt(doc: ExternalCommandmentsDoc, sourceLabel: string): string {
  const lines: string[] = [
    `Source: \`${sourceLabel}\` (external commandments, rev ${doc.revision}, mode: ${doc.remediation_mode})`,
  ];
  if (doc.verification_commands.length > 0) {
    lines.push(`Verification commands: ${doc.verification_commands.map((c) => `\`${c}\``).join(", ")}`);
  }
  lines.push("Rules:");
  for (const rule of doc.rules) {
    lines.push(`- ${rule}`);
  }
  return lines.join("\n").slice(0, MAX_GUIDANCE_CHARS);
}
