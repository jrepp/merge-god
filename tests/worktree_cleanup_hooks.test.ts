import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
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
  test("push_or_preserve pushes clean unpushed commits to targetBranch and removes worktree", () => {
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
        policy: "push_or_preserve",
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

  test("push_or_preserve retains dirty tracked and untracked files in a durable worktree", () => {
    const env = createRepoWithBareOrigin();
    const events: GitOpsEvent[] = [];
    try {
      const ops = new GitOps(env.repoDir, { onEvent: (e) => events.push(e) });
      const wt = ops.createDetachedWorktree("origin/feat/pr-branch");

      writeFileSync(path.join(wt.path, "untracked.tmp"), "scratch\n");
      writeFileSync(path.join(wt.path, "feature.txt"), "dirty uncommitted\n");

      const res = wt.finalize({
        policy: "push_or_preserve",
        targetBranch: "feat/pr-branch",
        reason: "agent_completed",
      });

      assert.equal(res.disposition, "preserved");
      assert.equal(res.dirty_files.length, 2);
      assert.equal(res.removed, false);
      assert.ok(res.recovery_path?.startsWith(path.join(realpathSync(env.repoDir), ".merge-god", "recovery")));
      assert.equal(readFileSync(path.join(res.recovery_path!, "feature.txt"), "utf8"), "dirty uncommitted\n");
      assert.equal(readFileSync(path.join(res.recovery_path!, "untracked.tmp"), "utf8"), "scratch\n");
      assert.equal(git(["rev-parse", "--is-inside-work-tree"], res.recovery_path!), "true");
      assert.ok(events.some((e) => e.event === "git.worktree.changes_preserved"));
      assert.ok(!events.some((e) => e.event === "git.worktree.removed"));
    } finally {
      env.cleanup();
    }
  });

  test("preserve policy retains unpushed commits when an agent fails without mutating origin", () => {
    const env = createRepoWithBareOrigin();
    try {
      const ops = new GitOps(env.repoDir);
      const wt = ops.createDetachedWorktree("origin/feat/pr-branch");
      const beforeOriginSha = git(["rev-parse", "refs/heads/feat/pr-branch"], env.bareDir);

      writeFileSync(path.join(wt.path, "feature.txt"), "broken commit\n");
      git(["add", "feature.txt"], wt.path);
      git(["commit", "-m", "wip: broken"], wt.path);

      const res = wt.finalize({
        policy: "preserve",
        targetBranch: "feat/pr-branch",
        reason: "agent_failed_or_aborted",
      });

      assert.equal(res.disposition, "preserved");
      assert.equal(res.unpushed_commits, 1);
      assert.equal(res.removed, false);
      assert.equal(readFileSync(path.join(res.recovery_path!, "feature.txt"), "utf8"), "broken commit\n");
      assert.equal(git(["rev-parse", "refs/heads/feat/pr-branch"], env.bareDir), beforeOriginSha);
      const second = wt.finalize({ policy: "preserve" });
      assert.deepEqual(second, res);
    } finally {
      env.cleanup();
    }
  });

  test("resumes preserved work only for the same PR branch and fetched head", () => {
    const env = createRepoWithBareOrigin();
    try {
      const ops = new GitOps(env.repoDir);
      const wt = ops.createDetachedWorktree("origin/feat/pr-branch", "feat/pr-branch");
      writeFileSync(path.join(wt.path, "feature.txt"), "unfinished review fix\n");
      const saved = wt.finalize({ policy: "preserve" });
      const resumed = ops.createDetachedWorktree("origin/feat/pr-branch", "feat/pr-branch");
      assert.equal(resumed.path, saved.recovery_path);
      assert.equal(resumed.recovered, true);
      assert.equal(readFileSync(path.join(resumed.path, "feature.txt"), "utf8"), "unfinished review fix\n");
      const savedAgain = resumed.finalize({ policy: "preserve" });
      assert.equal(savedAgain.recovery_path, saved.recovery_path);
      const other = ops.createDetachedWorktree("origin/feat/pr-branch", "other-branch");
      assert.equal(other.recovered, false);
      other.cleanup();
      const advanced = ops.createDetachedWorktree("main", "feat/pr-branch");
      assert.equal(advanced.recovered, false);
      advanced.cleanup();
    } finally {
      env.cleanup();
    }
  });

  test("a rejected push preserves both the commit and worktree for recovery", () => {
    const env = createRepoWithBareOrigin();
    try {
      const wt = new GitOps(env.repoDir).createDetachedWorktree("origin/feat/pr-branch");
      writeFileSync(path.join(wt.path, "feature.txt"), "agent change\n");
      git(["commit", "-am", "fix: agent change"], wt.path);
      const agentHead = git(["rev-parse", "HEAD"], wt.path);
      git(["checkout", "feat/pr-branch"], env.repoDir);
      writeFileSync(path.join(env.repoDir, "feature.txt"), "concurrent remote change\n");
      git(["commit", "-am", "fix: remote change"], env.repoDir);
      git(["push", "origin", "feat/pr-branch"], env.repoDir);
      const remoteHead = git(["rev-parse", "HEAD"], env.repoDir);
      const result = wt.finalize({ policy: "push_or_preserve", targetBranch: "feat/pr-branch" });
      assert.equal(result.disposition, "preserved");
      assert.ok(result.push_error);
      assert.equal(git(["rev-parse", "HEAD"], result.recovery_path!), agentHead);
      assert.equal(git(["rev-parse", "refs/heads/feat/pr-branch"], env.bareDir), remoteHead);
      assert.equal(readFileSync(path.join(result.recovery_path!, "feature.txt"), "utf8"), "agent change\n");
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
