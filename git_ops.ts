import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { GitClient, GitClientError } from "@merge-god/github-sync";
import { ExecutionPolicy } from "./execution_policy";

export interface GitOpsCommandResult {
  status: number;
  stdout: string;
  stderr: string;
  duration_ms: number;
}

export interface GitOpsEvent {
  event: string;
  cwd: string;
  command?: string;
  args?: string[];
  status?: number;
  duration_ms?: number;
  path?: string;
  error?: string;
  metadata?: Record<string, unknown>;
}

export interface GitOpsMetric {
  name: string;
  value: number;
  tags?: Record<string, string>;
}

export interface GitOpsObserver {
  onEvent?(event: GitOpsEvent): void;
  onMetric?(metric: GitOpsMetric): void;
}

export type WorktreeFinalizePolicy = "push_or_preserve" | "preserve";

export interface WorktreeFinalizeOptions {
  policy?: WorktreeFinalizePolicy;
  targetBranch?: string;
  remote?: string;
  reason?: string;
}

export interface WorktreeFinalizeResult {
  disposition: "clean" | "pushed" | "preserved";
  recovery_path: string | null;
  dirty_files: string[];
  unpushed_commits: number;
  head_sha: string | null;
  target_branch: string | null;
  push_error: string | null;
  removed: boolean;
}

export interface AgentWorktree {
  path: string;
  baseSha: string;
  recovered: boolean;
  finalize(opts?: WorktreeFinalizeOptions): WorktreeFinalizeResult;
  cleanup(): void;
}

export class GitOpsError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "GitOpsError";
  }
}

export class GitOps {
  readonly repoPath: string;
  readonly client: GitClient;
  private readonly observer: GitOpsObserver | null;
  private readonly executionPolicy: ExecutionPolicy;

  constructor(
    repoPath: string,
    observer: GitOpsObserver | null = null,
    executionPolicy = new ExecutionPolicy(),
  ) {
    this.repoPath = path.resolve(repoPath);
    this.client = new GitClient(this.repoPath);
    this.observer = observer;
    this.executionPolicy = executionPolicy;
  }

  runGit(args: string[], opts: { timeout?: number; check?: boolean } = {}): GitOpsCommandResult {
    return this.run("git", args, opts);
  }

  runGh(args: string[], opts: { timeout?: number; check?: boolean } = {}): GitOpsCommandResult {
    return this.run("gh", args, opts);
  }

  root(): string {
    return this.runGit(["rev-parse", "--show-toplevel"]).stdout.trim();
  }

  ensureInsideWorkTree(): void {
    this.runGit(["rev-parse", "--is-inside-work-tree"]);
  }

  checkoutBranch(branch: string, opts: { reset?: boolean } = {}): void {
    this.runGit(opts.reset ? ["checkout", "-B", branch] : ["checkout", branch]);
  }

  addAll(): void {
    this.runGit(["add", "-A"]);
  }

  stagedFiles(): string[] {
    const stdout = this.runGit(["diff", "--cached", "--name-only"]).stdout.trim();
    return stdout ? stdout.split("\n").filter(Boolean) : [];
  }

  commit(message: string): void {
    this.runGit(["commit", "-m", message]);
  }

  headSha(): string {
    return this.runGit(["rev-parse", "HEAD"]).stdout.trim();
  }

  pushSetUpstream(branch: string, remote = "origin"): void {
    this.runGit(["push", "-u", remote, branch]);
  }

  /**
   * Prune orphaned `merge-god-pi-*` worktrees whose directories are missing
   * from disk, plus run `git worktree prune`. Safe to call before creating a
   * new agent worktree.
   */
  pruneStaleAgentWorktrees(): string[] {
    const root = this.root();
    const rootOps = new GitOps(root, this.observer, this.executionPolicy);
    const pruned: string[] = [];
    const listRes = rootOps.runGit(["worktree", "list", "--porcelain"], { check: false, timeout: 30 });
    if (listRes.status === 0) {
      for (const line of listRes.stdout.split(/\r?\n/)) {
        if (!line.startsWith("worktree ")) continue;
        const wtPath = line.slice("worktree ".length).trim();
        if (!wtPath.includes("merge-god-pi-")) continue;
        if (!existsSync(wtPath)) {
          pruned.push(wtPath);
        }
      }
    }
    rootOps.runGit(["worktree", "prune"], { check: false, timeout: 30 });
    if (pruned.length > 0) {
      this.emitEvent({
        event: "git.worktree.pruned",
        cwd: root,
        metadata: { count: pruned.length, paths: pruned },
      });
    }
    return pruned;
  }

  createDetachedWorktree(ref = "HEAD", recoveryBranch?: string): AgentWorktree {
    const root = this.root();
    const rootOps = new GitOps(root, this.observer, this.executionPolicy);
    this.pruneStaleAgentWorktrees();
    const baseSha = rootOps.runGit(["rev-parse", ref], { timeout: 15 }).stdout.trim();
    let recoveredPath: string | null = null;
    const recoveryRoot = path.join(root, ".merge-god", "recovery");
    if (recoveryBranch && existsSync(recoveryRoot)) {
      for (const entry of readdirSync(recoveryRoot, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const candidate = path.join(recoveryRoot, entry.name, "worktree");
        try {
          const metadata = JSON.parse(readFileSync(path.join(recoveryRoot, entry.name, "recovery.json"), "utf8"));
          if (metadata.base_sha === baseSha && metadata.target_branch === recoveryBranch && existsSync(candidate)) {
            recoveredPath = candidate;
            break;
          }
        } catch {
          continue;
        }
      }
    }
    const tempDir = recoveredPath ? path.dirname(recoveredPath) : mkdtempSync(path.join(tmpdir(), "merge-god-pi-"));
    const worktreePath = recoveredPath ?? path.join(tempDir, "worktree");
    if (!recoveredPath) rootOps.runGit(["worktree", "add", "--detach", worktreePath, ref]);
    const wtOps = new GitOps(worktreePath, this.observer, this.executionPolicy);
    this.emitEvent({ event: "git.worktree.created", cwd: root, path: worktreePath,
      metadata: { base_sha: baseSha, resumed: recoveredPath !== null } });
    this.emitMetric({ name: "git.worktree.created", value: 1 });

    let finalized = false;
    let lastResult: WorktreeFinalizeResult | null = null;

    const onProcessExit = (): void => {
      if (!finalized) {
        finalize({ policy: "preserve", reason: "process_exit_hook" });
      }
    };
    const onSignal = (): void => {
      if (!finalized) {
        finalize({ policy: "preserve", reason: "signal_hook" });
      }
    };

    const unregisterHooks = (): void => {
      process.off("exit", onProcessExit);
      process.off("SIGINT", onSignal);
      process.off("SIGTERM", onSignal);
    };

    process.once("exit", onProcessExit);
    process.once("SIGINT", onSignal);
    process.once("SIGTERM", onSignal);

    const finalize = (opts: WorktreeFinalizeOptions = {}): WorktreeFinalizeResult => {
      if (finalized && lastResult) return lastResult;
      finalized = true;
      unregisterHooks();

      const policy: WorktreeFinalizePolicy = opts.policy ?? "preserve";
      const targetBranch = opts.targetBranch?.trim() || recoveryBranch?.trim() || null;
      const remote = opts.remote?.trim() || "origin";
      const reason = opts.reason ?? "worktree_finalize";

      let dirtyFiles: string[] = [];
      let unpushedCommits = 0;
      let headSha: string | null = null;
      let disposition: WorktreeFinalizeResult["disposition"] = "clean";
      let pushError: string | null = null;
      let removed = false;
      let inspectionFailed = false;
      let recoveryPath: string | null = null;

      if (existsSync(worktreePath)) {
        // Inspect dirty files (ignoring any symlinked node_modules created by the harness)
        const statusRes = wtOps.runGit(["status", "--porcelain"], { check: false, timeout: 30 });
        inspectionFailed = statusRes.status !== 0;
        if (statusRes.status === 0) {
          dirtyFiles = statusRes.stdout
            .split(/\r?\n/)
            .map((l) => l.trimEnd())
            .filter(Boolean)
            .filter((l) => !/^\?\?\s+node_modules\/?$/.test(l));
        }
        const headRes = wtOps.runGit(["rev-parse", "HEAD"], { check: false, timeout: 15 });
        inspectionFailed ||= headRes.status !== 0;
        if (headRes.status === 0) {
          headSha = headRes.stdout.trim() || null;
        }
        if (baseSha && headSha && headSha !== baseSha) {
          const countRes = wtOps.runGit(["rev-list", "--count", `${baseSha}..HEAD`], { check: false, timeout: 15 });
          inspectionFailed ||= countRes.status !== 0;
          if (countRes.status === 0) {
            unpushedCommits = Number.parseInt(countRes.stdout.trim(), 10) || 0;
          }
        }

        if (!inspectionFailed && policy === "push_or_preserve" && targetBranch && unpushedCommits > 0 && dirtyFiles.length === 0) {
          const pushRes = wtOps.runGit(["push", remote, `HEAD:refs/heads/${targetBranch}`], {
            check: false,
            timeout: 120,
          });
          if (pushRes.status === 0) {
            disposition = "pushed";
            this.emitEvent({
              event: "git.worktree.changes_pushed",
              cwd: root,
              path: worktreePath,
              metadata: {
                target_branch: targetBranch,
                remote,
                commits: unpushedCommits,
                head_sha: headSha,
                reason,
              },
            });
            this.emitMetric({ name: "git.worktree.changes_pushed", value: unpushedCommits });
          } else {
            pushError = (pushRes.stderr || pushRes.stdout || `git push exited ${pushRes.status}`).trim();
            this.emitEvent({
              event: "git.worktree.push_failed",
              cwd: root,
              path: worktreePath,
              error: pushError,
              metadata: { target_branch: targetBranch, remote, commits: unpushedCommits, reason },
            });
          }
        }

        if (disposition !== "pushed" && (inspectionFailed || dirtyFiles.length > 0 || unpushedCommits > 0)) {
          disposition = "preserved";
          recoveryPath = worktreePath;
          try {
            const recoveryDir = path.join(root, ".merge-god", "recovery", path.basename(tempDir));
            mkdirSync(recoveryDir, { recursive: true, mode: 0o700 });
            const destination = path.join(recoveryDir, "worktree");
            if (worktreePath !== destination) {
              const moved = rootOps.runGit(["worktree", "move", worktreePath, destination], { check: false, timeout: 60 });
              if (moved.status === 0) recoveryPath = destination;
            }
            if (headSha) {
              rootOps.runGit(["update-ref", `refs/merge-god/recovery/${path.basename(tempDir)}`, headSha], { check: false, timeout: 15 });
            }
            writeFileSync(path.join(recoveryDir, "recovery.json"), JSON.stringify({
              recovery_path: recoveryPath, base_sha: baseSha, head_sha: headSha,
              dirty_files: dirtyFiles, unpushed_commits: unpushedCommits,
              target_branch: targetBranch, push_error: pushError, inspection_failed: inspectionFailed, reason,
            }, null, 2), { mode: 0o600 });
          } catch (error) {
            this.emitEvent({ event: "git.worktree.recovery_warning", cwd: root, path: recoveryPath,
              error: error instanceof Error ? error.message : String(error) });
          }
          this.emitEvent({
            event: "git.worktree.changes_preserved", cwd: root, path: recoveryPath,
            metadata: { dirty_files: dirtyFiles, unpushed_commits: unpushedCommits,
              head_sha: headSha, target_branch: targetBranch, push_error: pushError,
              inspection_failed: inspectionFailed, reason },
          });
          this.emitMetric({ name: "git.worktree.changes_preserved", value: 1 });
          lastResult = { disposition, recovery_path: recoveryPath, dirty_files: dirtyFiles,
            unpushed_commits: unpushedCommits, head_sha: headSha, target_branch: targetBranch,
            push_error: pushError, removed: false };
          return lastResult;
        }
      }

      try {
        rootOps.runGit(["worktree", "remove", "--force", worktreePath], { timeout: 60 });
        removed = true;
        this.emitEvent({
          event: "git.worktree.removed",
          cwd: root,
          path: worktreePath,
          metadata: { disposition },
        });
        this.emitMetric({ name: "git.worktree.removed", value: 1 });
      } catch (e) {
        this.emitEvent({
          event: "git.worktree.remove_failed",
          cwd: root,
          path: worktreePath,
          error: e instanceof Error ? e.message : String(e),
        });
        this.emitMetric({ name: "git.worktree.remove_failed", value: 1 });
      } finally {
        rmSync(tempDir, { recursive: true, force: true });
        rootOps.runGit(["worktree", "prune"], { check: false, timeout: 30 });
      }

      lastResult = {
        disposition,
        recovery_path: recoveryPath,
        dirty_files: dirtyFiles,
        unpushed_commits: unpushedCommits,
        head_sha: headSha,
        target_branch: targetBranch,
        push_error: pushError,
        removed,
      };
      return lastResult;
    };

    return {
      path: worktreePath,
      baseSha,
      recovered: recoveredPath !== null,
      finalize,
      cleanup: () => {
        finalize({ policy: "preserve", reason: "cleanup" });
      },
    };
  }

  private run(
    command: string,
    args: string[],
    opts: { timeout?: number; check?: boolean } = {},
  ): GitOpsCommandResult {
    const { timeout = 300, check = true } = opts;
    const start = Date.now();
    this.emitEvent({ event: "git.command.start", cwd: this.repoPath, command, args });
    this.emitMetric({ name: "git.command.started", value: 1, tags: { command } });
    const result = this.executionPolicy.runCommandSync(command, args, {
      cwd: this.repoPath,
      timeoutMs: timeout * 1000,
      maxBuffer: 10 * 1024 * 1024,
    });
    const duration = Date.now() - start;

    const status = result.status;
    const output = {
      status,
      stdout: result.stdout,
      stderr: result.stderr,
      duration_ms: duration,
    };

    this.emitEvent({
      event: status === 0 ? "git.command.success" : "git.command.failure",
      cwd: this.repoPath,
      command,
      args,
      status,
      duration_ms: duration,
    });
    this.emitMetric({ name: "git.command.duration_ms", value: duration, tags: { command } });
    this.emitMetric({ name: "git.command.completed", value: 1, tags: { command, status: String(status) } });

    if (check && status !== 0) {
      this.emitMetric({ name: "git.command.failures", value: 1, tags: { command } });
      throw new GitOpsError(
        `Command failed: ${command} ${args.join(" ")}\n` +
          `Exit code: ${status}\n` +
          `Stderr: ${output.stderr}`,
      );
    }

    return output;
  }

  private emitEvent(event: GitOpsEvent): void {
    this.observer?.onEvent?.(event);
  }

  private emitMetric(metric: GitOpsMetric): void {
    this.observer?.onMetric?.(metric);
  }
}

export { GitClient, GitClientError };
