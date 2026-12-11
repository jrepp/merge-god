import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, test } from "node:test";

import { GitOps, type GitOpsEvent } from "../git_ops";
import { syncRepo } from "../pr-loop";

function git(args: string[], cwd: string): string {
  const res = spawnSync("git", args, { cwd, encoding: "utf8" });
  assert.equal(res.status, 0, `git ${args.join(" ")} failed: ${res.stderr}`);
  return (res.stdout ?? "").trim();
}

function createRepoWithBareOrigin(): { bareDir: string; repoDir: string; cleanup: () => void } {
  const root = mkdtempSync(path.join(tmpdir(), "mg-wt-hooks-"));
  const bareDir = path.join(root, "origin.git");
  const repoDir = path.join(root, "repo");
  git(["init", "--bare", bareDir], root);
  git(["clone", bareDir, repoDir], root);
  git(["config", "user.email", "test@example.com"], repoDir);
  git(["config", "user.name", "Test Bot"], repoDir);
  writeFileSync(path.join(repoDir, "README.md"), "hello\n");
  git(["add", "README.md"], repoDir);
  git(["commit", "-m", "init"], repoDir);
  git(["branch", "-M", "main"], repoDir);
  git(["push", "-u", "origin", "main"], repoDir);
  git(["checkout", "-b", "feat/pr-branch"], repoDir);
  writeFileSync(path.join(repoDir, "feature.txt"), "v1\n");
  git(["add", "feature.txt"], repoDir);
  git(["commit", "-m", "feat: v1"], repoDir);
  git(["push", "-u", "origin", "feat/pr-branch"], repoDir);
  git(["checkout", "main"], repoDir);
  return {
    bareDir,
    repoDir,
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  };
}

describe("worktree finalization and cleanup hooks", () => {
  test("push_or_drop pushes clean unpushed commits to targetBranch and removes worktree", () => {
    const env = createRepoWithBareOrigin();
    const events: GitOpsEvent[] = [];
    try {
      const ops = new GitOps(env.repoDir, { onEvent: (e) => events.push(e) });
      const wt = ops.createDetachedWorktree("origin/feat/pr-branch");
      assert.equal(existsSync(wt.path), true);

      writeFileSync(path.join(wt.path, "feature.txt"), "v2 from agent\n");
      git(["add", "feature.txt"], wt.path);
      git(["commit", "-m", "fix: agent update"], wt.path);
      const newHead = git(["rev-parse", "HEAD"], wt.path);

      const res = wt.finalize({
        policy: "push_or_drop",
        targetBranch: "feat/pr-branch",
        reason: "agent_completed",
      });

      assert.equal(res.disposition, "pushed");
      assert.equal(res.unpushed_commits, 1);
      assert.deepEqual(res.dirty_files, []);
      assert.equal(res.removed, true);
      assert.equal(existsSync(wt.path), false);
      assert.equal(git(["rev-parse", "refs/heads/feat/pr-branch"], env.bareDir), newHead);
      assert.ok(events.some((e) => e.event === "git.worktree.changes_pushed"));
      assert.ok(events.some((e) => e.event === "git.worktree.removed"));
    } finally {
      env.cleanup();
    }
  });

  test("push_or_drop explicitly drops dirty uncommitted files and cleans up worktree", () => {
    const env = createRepoWithBareOrigin();
    const events: GitOpsEvent[] = [];
    try {
      const ops = new GitOps(env.repoDir, { onEvent: (e) => events.push(e) });
      const wt = ops.createDetachedWorktree("origin/feat/pr-branch");

      writeFileSync(path.join(wt.path, "untracked.tmp"), "scratch\n");
      writeFileSync(path.join(wt.path, "feature.txt"), "dirty uncommitted\n");

      const res = wt.finalize({
        policy: "push_or_drop",
        targetBranch: "feat/pr-branch",
        reason: "agent_completed",
      });

      assert.equal(res.disposition, "dropped");
      assert.equal(res.dirty_files.length, 2);
      assert.equal(res.removed, true);
      assert.equal(existsSync(wt.path), false);
      assert.ok(events.some((e) => e.event === "git.worktree.changes_dropped"));
      assert.ok(events.some((e) => e.event === "git.worktree.removed"));
    } finally {
      env.cleanup();
    }
  });

  test("drop policy discards unpushed commits when agent fails and removes worktree", () => {
    const env = createRepoWithBareOrigin();
    try {
      const ops = new GitOps(env.repoDir);
      const wt = ops.createDetachedWorktree("origin/feat/pr-branch");
      const beforeOriginSha = git(["rev-parse", "refs/heads/feat/pr-branch"], env.bareDir);

      writeFileSync(path.join(wt.path, "feature.txt"), "broken commit\n");
      git(["add", "feature.txt"], wt.path);
      git(["commit", "-m", "wip: broken"], wt.path);

      const res = wt.finalize({
        policy: "drop",
        targetBranch: "feat/pr-branch",
        reason: "agent_failed_or_aborted",
      });

      assert.equal(res.disposition, "dropped");
      assert.equal(res.unpushed_commits, 1);
      assert.equal(res.removed, true);
      assert.equal(existsSync(wt.path), false);
      assert.equal(git(["rev-parse", "refs/heads/feat/pr-branch"], env.bareDir), beforeOriginSha);
      // Idempotent second call
      const second = wt.finalize({ policy: "drop" });
      assert.equal(second.disposition, "dropped");
    } finally {
      env.cleanup();
    }
  });

  test("pruneStaleAgentWorktrees cleans orphaned merge-god-pi-* entries from git metadata", () => {
    const env = createRepoWithBareOrigin();
    try {
      const ops = new GitOps(env.repoDir);
      const orphanDir = mkdtempSync(path.join(tmpdir(), "merge-god-pi-"));
      const orphanWt = path.join(orphanDir, "worktree");
      git(["worktree", "add", "--detach", orphanWt, "HEAD"], env.repoDir);
      // Simulate process crash where temp directory was removed without git worktree remove
      rmSync(orphanDir, { recursive: true, force: true });

      const pruned = ops.pruneStaleAgentWorktrees();
      assert.equal(pruned.length, 1);
      assert.ok(pruned[0]?.includes("merge-god-pi-"));
      const remaining = git(["worktree", "list", "--porcelain"], env.repoDir);
      assert.equal(remaining.includes("merge-god-pi-"), false);
    } finally {
      env.cleanup();
    }
  });

  test("syncRepo falls back to fetch_only when local main has diverged from origin/main", () => {
    const env = createRepoWithBareOrigin();
    const prevCwd = process.cwd();
    try {
      // Advance origin/main via a second clone so local main diverges
      const otherClone = mkdtempSync(path.join(tmpdir(), "mg-diverge-"));
      try {
        git(["clone", env.bareDir, otherClone], tmpdir());
        git(["checkout", "main"], otherClone);
        git(["config", "user.email", "test@example.com"], otherClone);
        git(["config", "user.name", "Test Bot"], otherClone);
        writeFileSync(path.join(otherClone, "remote.txt"), "from remote\n");
        git(["add", "remote.txt"], otherClone);
        git(["commit", "-m", "remote commit"], otherClone);
        git(["push", "origin", "main"], otherClone);
      } finally {
        rmSync(otherClone, { recursive: true, force: true });
      }

      // Add an unpushed local commit on main in env.repoDir -> diverged
      writeFileSync(path.join(env.repoDir, "local.txt"), "from local\n");
      git(["add", "local.txt"], env.repoDir);
      git(["commit", "-m", "local diverged commit"], env.repoDir);
      const localHeadBefore = git(["rev-parse", "HEAD"], env.repoDir);

      process.chdir(env.repoDir);
      const ok = syncRepo("main");
      assert.equal(ok, true);
      // Local diverged commit preserved untouched while origin/main was fetched
      assert.equal(git(["rev-parse", "HEAD"], env.repoDir), localHeadBefore);
      assert.notEqual(git(["rev-parse", "origin/main"], env.repoDir), localHeadBefore);
    } finally {
      process.chdir(prevCwd);
      env.cleanup();
    }
  });
});
