import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { describe, test } from "node:test";

import { classifyTrickyPr, formatExpertRemediationPrompt, type ExpertRemediationBrief } from "../assist";
import { CIStatus, PRState, createCICheck, createPullRequest } from "../models";

const REPO_ROOT = path.resolve(import.meta.dirname, "..");

describe("expert PR remediation handoff (merge-god assist)", () => {
  test("classifyTrickyPr ranks merge:failed > merge:blocked > conflicted/CI-failing PRs", () => {
    const now = new Date("2026-12-11T00:00:00.000Z");
    const failed = createPullRequest({
      number: 1,
      title: "Failed PR",
      head_branch: "feat/a",
      base_branch: "main",
      state: PRState.OPEN,
      author: "dev",
      url: "https://github.example.test/org/repo/pull/1",
      created_at: now,
      updated_at: now,
      labels: ["for-review", "merge:failed"],
      ci_checks: [createCICheck({ name: "unit", status: CIStatus.FAILURE })],
    });
    const blocked = createPullRequest({
      number: 2,
      title: "Blocked PR",
      head_branch: "feat/b",
      base_branch: "main",
      state: PRState.OPEN,
      author: "dev",
      url: "https://github.example.test/org/repo/pull/2",
      created_at: now,
      updated_at: now,
      labels: ["for-review", "merge:blocked"],
    });
    const clean = createPullRequest({
      number: 3,
      title: "Clean PR",
      head_branch: "feat/c",
      base_branch: "main",
      state: PRState.OPEN,
      author: "dev",
      url: "https://github.example.test/org/repo/pull/3",
      created_at: now,
      updated_at: now,
      labels: ["for-review"],
    });

    const f = classifyTrickyPr(failed);
    const b = classifyTrickyPr(blocked);
    const c = classifyTrickyPr(clean);

    assert.ok(f.reasons.includes("merge_failed"));
    assert.ok(f.reasons.includes("ci_failing"));
    assert.ok(f.priorityScore > b.priorityScore);
    assert.ok(b.reasons.includes("merge_blocked"));
    assert.equal(c.reasons.length, 0);
  });

  test("formatExpertRemediationPrompt renders actionable markdown brief with handback commands", () => {
    const brief: ExpertRemediationBrief = {
      generated_at: "2026-12-11T00:00:00.000Z",
      repo_name: "org/service",
      repo_path: "/tmp/service",
      pr: {
        number: 42,
        title: "fix: tricky race condition",
        url: "https://github.example.test/org/service/pull/42",
        head_branch: "fix/race",
        base_branch: "main",
        author: "dev",
        state_label: "merge:failed",
        labels: ["for-review", "merge:failed"],
        has_conflicts: true,
        review_decision: "CHANGES_REQUESTED",
        failed_checks: [{ name: "go test -race", conclusion: "failure", details_url: null }],
      },
      reasons: ["merge_failed", "conflicted", "ci_failing"],
      prior_attempts: [
        {
          id: 7,
          action_type: "for-review",
          success: false,
          error_message: "data race in worker pool",
          started_at: "2026-12-11T00:00:00.000Z",
          completed_at: "2026-12-11T00:05:00.000Z",
          duration_seconds: 300,
        },
      ],
      commandments: {
        source: ".merge-god/commandments/org__service.yaml",
        revision: 2,
        verification_commands: ["go test ./..."],
        rules: ["Run go test ./... before pushing."],
      },
      discovered_skills: [],
      worktree_path: "/tmp/merge-god-pi-abc/worktree",
      handback_commands: [
        "git push origin HEAD:refs/heads/fix/race",
        'gh pr edit 42 --remove-label "merge:failed"',
      ],
    };

    const md = formatExpertRemediationPrompt(brief);
    assert.match(md, /# Expert PR Remediation Handoff — org\/service #42/);
    assert.match(md, /go test -race/);
    assert.match(md, /data race in worker pool/);
    assert.match(md, /git push origin HEAD:refs\/heads\/fix\/race/);
  });

  test("CLI merge-god assist exits 2 on missing config", () => {
    const res = spawnSync(
      process.execPath,
      ["--import", "tsx", path.join(REPO_ROOT, "merge-god.ts"), "--config", "/tmp/no-such-assist.yaml", "assist"],
      { encoding: "utf8" },
    );
    assert.equal(res.status, 2);
  });
});
