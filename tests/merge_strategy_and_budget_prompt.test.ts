import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { buildPrPrompt, resolveMergeStrategy } from "../pr_prompt";

describe("merge strategy auto-detection and scoped verification prompt discipline", () => {
  test("resolveMergeStrategy selects allowed strategy when merge commits are disallowed", () => {
    assert.equal(
      resolveMergeStrategy({ mergeCommitAllowed: true, squashMergeAllowed: true, rebaseMergeAllowed: true }),
      "merge",
    );
    assert.equal(
      resolveMergeStrategy({ mergeCommitAllowed: false, squashMergeAllowed: true, rebaseMergeAllowed: false }),
      "squash",
    );
    assert.equal(
      resolveMergeStrategy({ mergeCommitAllowed: false, squashMergeAllowed: false, rebaseMergeAllowed: true }),
      "rebase",
    );
    assert.equal(resolveMergeStrategy(null), "merge");
  });

  test("buildPrPrompt emits gh pr merge --squash for squash-only repos and includes budget/mg_complete discipline", () => {
    const prompt = buildPrPrompt(
      {
        number: 1310,
        title: "fix(ui): stabilize table layout",
        body: "Fixes layout overflow",
        headRefName: "fix/layout",
        baseRefName: "main",
        author: { login: "dev" },
      },
      {
        url: "https://github.example.test/org/ux/pull/1310",
        merge_strategy: "squash",
        conflicts: { has_conflicts: false, conflicting_files: [] },
        ci_status: { total_checks: 1, passed: 1, failed: 0, pending: 0, skipped: 0 },
        review_comments: [],
        comments: [],
        files: [],
        commits: [],
      },
      "",
      "",
      "",
    );

    assert.match(prompt, /gh pr merge --squash/);
    assert.doesNotMatch(prompt, /gh pr merge --merge/);
    assert.match(prompt, /Execution & Budget Discipline/);
    assert.match(prompt, /Always call `mg_complete`/);
  });
});
