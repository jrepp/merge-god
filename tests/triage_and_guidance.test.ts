import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import path from "node:path";

import { auditFleetGuidance, auditSingleRepoGuidance, discoverRepoSkills } from "../guidance_audit";
import { evaluatePrForTriage } from "../triage";
import { buildPiExtensionInjection, discoverAdditionalSkillDirs } from "../coordination";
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
});
