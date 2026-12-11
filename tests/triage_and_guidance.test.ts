import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import path from "node:path";

import { auditFleetGuidance, auditSingleRepoGuidance, discoverRepoSkills } from "../guidance_audit";
import { evaluatePrForTriage } from "../triage";
import { buildPiExtensionInjection, discoverAdditionalSkillDirs } from "../coordination";
import { getMergeRules } from "../pr-loop";
import { parseOperatorConfig } from "../schemas/config";
import { RepoMonitor } from "../dashboard_runtime";
import { CIStatus, PRState, createCICheck, createPullRequest } from "../models";

const REPO_ROOT = path.resolve(import.meta.dirname, "..");

describe("PR triage, merge guidance audit, and repo skill discovery", () => {
  test("evaluatePrForTriage classifies clean, conflicted, ci_failing, changes_requested, blocked, and skipped PRs", () => {
    const clean = evaluatePrForTriage(
      "org/repo",
      createPullRequest({ number: 1, title: "Clean", state: PRState.OPEN, head_branch: "a", base_branch: "main", author: "u", url: "https://example.test/1", created_at: new Date(), updated_at: new Date(), mergeable: true }),
    );
    assert.equal(clean.eligible, true);
    assert.equal(clean.queue_bucket, "eligible_clean");

    const conflicted = evaluatePrForTriage(
      "org/repo",
      createPullRequest({ number: 2, title: "Conflicted", state: PRState.OPEN, head_branch: "b", base_branch: "main", author: "u", url: "https://example.test/2", created_at: new Date(), updated_at: new Date(), mergeable: false, has_conflicts: true }),
    );
    assert.equal(conflicted.eligible, true);
    assert.equal(conflicted.has_conflicts, true);
    assert.equal(conflicted.queue_bucket, "eligible_conflicted");

    const ciFail = evaluatePrForTriage(
      "org/repo",
      createPullRequest({
        number: 3,
        title: "CI failing",
        state: PRState.OPEN,
        head_branch: "c",
        base_branch: "main",
        author: "u",
        url: "https://example.test/3",
        created_at: new Date(),
        updated_at: new Date(),
        mergeable: true,
        ci_checks: [createCICheck({ name: "test", status: CIStatus.FAILURE, conclusion: "failure" })],
      }),
    );
    assert.equal(ciFail.eligible, true);
    assert.equal(ciFail.ci_failing, true);
    assert.equal(ciFail.queue_bucket, "eligible_ci_failing");

    const changesReq = evaluatePrForTriage(
      "org/repo",
      createPullRequest({ number: 4, title: "Review", state: PRState.OPEN, head_branch: "d", base_branch: "main", author: "u", url: "https://example.test/4", created_at: new Date(), updated_at: new Date(), mergeable: true, review_decision: "CHANGES_REQUESTED" }),
    );
    assert.equal(changesReq.eligible, true);
    assert.equal(changesReq.queue_bucket, "eligible_changes_requested");

    const blocked = evaluatePrForTriage(
      "org/repo",
      createPullRequest({ number: 5, title: "Blocked", state: PRState.OPEN, head_branch: "e", base_branch: "main", author: "u", url: "https://example.test/5", created_at: new Date(), updated_at: new Date(), labels: ["for-landing", "merge:blocked"] }),
    );
    assert.equal(blocked.eligible, false);
    assert.equal(blocked.queue_bucket, "blocked_state");

    const draft = evaluatePrForTriage(
      "org/repo",
      createPullRequest({ number: 6, title: "Draft", state: PRState.OPEN, head_branch: "f", base_branch: "main", author: "u", url: "https://example.test/6", created_at: new Date(), updated_at: new Date(), draft: true }),
    );
    assert.equal(draft.eligible, false);
    assert.equal(draft.queue_bucket, "draft");
  });

  test("auditSingleRepoGuidance & auditFleetGuidance detect drift and discover skills", () => {
    const root = mkdtempSync(path.join(tmpdir(), "mg-guidance-"));
    try {
      const goodRepo = path.join(root, "good");
      const legacyRepo = path.join(root, "legacy");
      mkdirSync(path.join(goodRepo, "skills-src", "ux-review"), { recursive: true });
      writeFileSync(path.join(goodRepo, "commandments.yaml"), "version: 1\nrules:\n  - Keep CI green\n");
      writeFileSync(path.join(goodRepo, "AGENTS.md"), "# AGENTS\n");
      writeFileSync(path.join(goodRepo, "CONTRIBUTING.md"), "# Contributing\n");
      writeFileSync(path.join(goodRepo, "skills-src", "ux-review", "SKILL.md"), "# UX Review\n");

      mkdirSync(legacyRepo, { recursive: true });
      writeFileSync(path.join(legacyRepo, ".merge-rules.yaml"), "rules: []\n");

      const goodAudit = auditSingleRepoGuidance({ name: "org/good", repoPath: goodRepo, enabled: true });
      assert.equal(goodAudit.compliant, true);
      assert.equal(goodAudit.rules_canonical, true);
      assert.deepEqual(goodAudit.discovered_skills, ["skills-src/ux-review"]);

      const legacyAudit = auditSingleRepoGuidance({ name: "org/legacy", repoPath: legacyRepo, enabled: true });
      assert.equal(legacyAudit.compliant, false);
      assert.ok(legacyAudit.drift.includes("legacy_rules_alias"));
      assert.ok(legacyAudit.drift.includes("missing_agents_md"));

      const configPath = path.join(root, "config.yaml");
      writeFileSync(
        configPath,
        `repos:\n  - name: org/good\n    path: ${goodRepo}\n  - name: org/legacy\n    path: ${legacyRepo}\n`,
      );
      const report = auditFleetGuidance({ configPath, bundle: true });
      assert.equal(report.summary.compliant, 1);
      assert.equal(report.summary.drifted, 1);
      assert.equal(report.summary.with_skills, 1);
      assert.equal(report.repos[0]?.path, "<repo:org/good>");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("discoverAdditionalSkillDirs & buildPiExtensionInjection wire skills-src into --skill flags", () => {
    const root = mkdtempSync(path.join(tmpdir(), "mg-skills-"));
    try {
      const skillDir = path.join(root, "skills-src");
      mkdirSync(path.join(skillDir, "pr-review"), { recursive: true });
      const discovered = discoverAdditionalSkillDirs(root);
      assert.deepEqual(discovered, [skillDir]);
      assert.deepEqual(discoverRepoSkills(root).skillDirs, ["skills-src"]);

      const injection = buildPiExtensionInjection({
        extension_path: "/tmp/ext.ts",
        api_url: "http://127.0.0.1:4321",
        trace_context: { trace_id: "1".repeat(32), parent_span_id: "2".repeat(16), traceparent: "00-1-2-01" },
        instruction: "review pr",
        skill_dirs: discovered,
      });
      const idx = injection.cli_args.indexOf("--skill");
      assert.ok(idx > 0);
      assert.equal(injection.cli_args[idx + 1], skillDir);
      assert.equal(injection.cli_args[injection.cli_args.length - 1], "review pr");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("config.yaml skills and guidance point merge-god at repo-specific markdown rules and skill files", () => {
    const root = mkdtempSync(path.join(tmpdir(), "mg-cfg-guidance-"));
    try {
      mkdirSync(path.join(root, "docs"), { recursive: true });
      mkdirSync(path.join(root, ".agents", "skills", "custom-review"), { recursive: true });
      writeFileSync(path.join(root, "docs", "merge-guidance.md"), "# Merge Guidance\nAlways run unit tests.\n");
      writeFileSync(path.join(root, ".agents", "skills", "custom-review", "SKILL.md"), "# Custom Review\n");
      writeFileSync(path.join(root, "AGENTS.md"), "# AGENTS\n");
      writeFileSync(path.join(root, "CONTRIBUTING.md"), "# Contributing\n");

      const cfg = parseOperatorConfig({
        guidance: "docs/merge-guidance.md",
        skills: [".agents/skills/custom-review/SKILL.md"],
        repos: [{ name: "org/custom", path: root, skills: [".agents/skills/custom-review"] }],
      });
      assert.equal(cfg.guidance, "docs/merge-guidance.md");
      assert.deepEqual(cfg.skills, [".agents/skills/custom-review/SKILL.md"]);

      const rules = getMergeRules(root, "docs/merge-guidance.md");
      assert.match(rules, /Source: `docs\/merge-guidance\.md`/);
      assert.match(rules, /Always run unit tests\./);

      const resolvedSkills = discoverAdditionalSkillDirs(root, [".agents/skills/custom-review/SKILL.md"]);
      assert.deepEqual(resolvedSkills, [path.join(root, ".agents", "skills", "custom-review", "SKILL.md")]);

      const audit = auditSingleRepoGuidance({
        name: "org/custom",
        repoPath: root,
        enabled: true,
        configuredGuidance: "docs/merge-guidance.md",
        configuredSkills: [".agents/skills/custom-review/SKILL.md"],
      });
      assert.equal(audit.compliant, true);
      assert.equal(audit.rules_file, "docs/merge-guidance.md");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("CLI guidance and triage return exit code 2 on missing config or invalid label", () => {
    const gRes = spawnSync(
      process.execPath,
      ["--import", "tsx", path.join(REPO_ROOT, "merge-god.ts"), "--config", "/tmp/no-such-config.yaml", "guidance", "--json"],
      { encoding: "utf8" },
    );
    assert.equal(gRes.status, 2);

    const tRes = spawnSync(
      process.execPath,
      ["--import", "tsx", path.join(REPO_ROOT, "merge-god.ts"), "--config", "/tmp/no-such-config.yaml", "triage", "--label", "invalid", "--json"],
      { encoding: "utf8" },
    );
    assert.equal(tRes.status, 2);
  });

  test("RepoMonitor clears pending_confirmation on timeout/received and avoids 0/0 progress strings", () => {
    const monitor = new RepoMonitor({
      repoConfig: { name: "org/sample", path: "/tmp/nonexistent-sample", enabled: true },
      scriptPath: "/tmp/pr-loop.ts",
    });

    monitor.processEvent({
      event: "request_confirmation",
      data: {
        request_id: "req-1",
        action_type: "process_pr",
        description: "Process PR #42",
        pr_number: "42",
      },
    });
    assert.equal(monitor.pending_confirmation?.request_id, "req-1");

    // Stale timeout for a different request_id must not clear the active prompt
    monitor.processEvent({
      event: "confirmation_timeout",
      data: { request_id: "req-other", timeout_seconds: 300 },
    });
    assert.equal(monitor.pending_confirmation?.request_id, "req-1");

    // Matching timeout clears the decree and prevents stale clicks from writing to stdin
    monitor.processEvent({
      event: "confirmation_timeout",
      data: { request_id: "req-1", timeout_seconds: 300 },
    });
    assert.equal(monitor.pending_confirmation, null);
    assert.equal(monitor.sendConfirmationResponse(true), false);

    // 0/0 progress displays a clean status message instead of "Progress: 0/0 (0%)"
    monitor.processEvent({
      event: "agent_progress",
      data: { current: 0, total: 0, percentage: 0 },
    });
    assert.equal(monitor.current_action, "Agent working...");

    // Tool-level pi progress updates current_action and agentObservations
    monitor.processEvent({
      event: "agent_progress",
      data: { pr_number: 954, action: "tool_started", tool: "bash" },
    });
    assert.equal(monitor.current_action, "PR #954: running bash...");
    assert.equal(monitor.agentObservations.toArray().length, 1);
  });
});
