import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { findExtension, runPiAgent, type WorkItem } from "../coordination";
import { processIssue } from "../pr-loop";

function git(cwd: string, args: string[]): string {
  const result = spawnSync("git", args, { cwd, encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim();
}

function initialize(cwd: string) {
  mkdirSync(cwd);
  git(cwd, ["init", "-b", "main"]);
  git(cwd, ["config", "user.name", "Test Bot"]);
  git(cwd, ["config", "user.email", "test@example.test"]);
  writeFileSync(path.join(cwd, "state.txt"), "base\n");
  git(cwd, ["add", "state.txt"]);
  git(cwd, ["commit", "-m", "initial"]);
}

function installRunner(bin: string, name: string, runner: string) {
  mkdirSync(bin, { recursive: true });
  const filename = path.join(bin, name);
  writeFileSync(filename, `#!/bin/sh\nexec node ${JSON.stringify(runner)} "$@"\n`);
  chmodSync(filename, 0o755);
}

test("issue agents start from fresh remote main without touching a dirty source checkout", async () => {
  const root = mkdtempSync(path.join(tmpdir(), "mg-issue-isolation-"));
  const source = path.join(root, "source");
  const origin = path.join(root, "origin.git");
  const other = path.join(root, "other");
  const bin = path.join(root, "bin");
  const runner = path.join(root, "pi.mjs");
  try {
    initialize(source);
    git(root, ["init", "--bare", origin]);
    git(source, ["remote", "add", "origin", origin]);
    git(source, ["push", "origin", "main"]);
    git(root, ["clone", "--branch", "main", origin, other]);
    git(other, ["config", "user.name", "Test Bot"]);
    git(other, ["config", "user.email", "test@example.test"]);
    writeFileSync(path.join(other, "state.txt"), "fresh remote main\n");
    writeFileSync(path.join(other, "gantry.yaml"), "remote tracked config\n");
    git(other, ["add", "."]);
    git(other, ["commit", "-m", "advance remote"]);
    git(other, ["push", "origin", "main"]);
    git(source, ["checkout", "-b", "user-work"]);
    writeFileSync(path.join(source, "state.txt"), "user tracked edits\n");
    writeFileSync(path.join(source, "gantry.yaml"), "user untracked config\n");
    const sourceHead = git(source, ["rev-parse", "HEAD"]);
    writeFileSync(runner, `
import { readFileSync } from "node:fs";
if (process.argv.includes("--version")) { console.log("9.9.9-test"); process.exit(0); }
console.log(JSON.stringify({ state: readFileSync("state.txt", "utf8"), config: readFileSync("gantry.yaml", "utf8"), cwd: process.cwd() }));
await fetch(process.env.MERGE_GOD_API + "/result", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ status: "failure", summary: "inspection only" }) });
`);
    installRunner(bin, "pi", runner);
    const result = await runPiAgent({ kind: "issue", issue_number: 42, prompt: "inspect", base_branch: "main", head_branch: "issue-42-fix" }, source,
      { extensionPath: findExtension(), timeout: 10, extraEnv: { PATH: `${bin}${path.delimiter}${process.env.PATH ?? ""}` } });
    const evidence = JSON.parse(result.stdout.split("\n").find((line) => line.startsWith('{"state":'))!);
    assert.equal(evidence.state, "fresh remote main\n");
    assert.equal(evidence.config, "remote tracked config\n");
    assert.notEqual(evidence.cwd, source);
    assert.equal(git(source, ["branch", "--show-current"]), "user-work");
    assert.equal(git(source, ["rev-parse", "HEAD"]), sourceHead);
    assert.equal(readFileSync(path.join(source, "state.txt"), "utf8"), "user tracked edits\n");
    assert.equal(readFileSync(path.join(source, "gantry.yaml"), "utf8"), "user untracked config\n");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("issue processing requires explicit completion and a real PR, not source-checkout mutations", async () => {
  const root = mkdtempSync(path.join(tmpdir(), "mg-issue-completion-"));
  const source = path.join(root, "source");
  const bin = path.join(root, "bin");
  const runner = path.join(root, "gh.mjs");
  const oldCwd = process.cwd();
  const oldPath = process.env.PATH;
  const oldFetch = globalThis.fetch;
  const oldPrState = process.env.TEST_ISSUE_PR_STATE;
  const calls: WorkItem[] = [];
  try {
    initialize(source);
    writeFileSync(path.join(source, "state.txt"), "uncommitted source work\n");
    const head = git(source, ["rev-parse", "HEAD"]);
    writeFileSync(runner, `
if (process.argv[2] === "pr" && process.argv[3] === "view") console.log(JSON.stringify({ state: process.env.TEST_ISSUE_PR_STATE || "OPEN", url: "https://example.test/owner/repo/pull/43", headRefOid: "a".repeat(40) }));
`);
    installRunner(bin, "gh", runner);
    process.env.PATH = `${bin}${path.delimiter}${oldPath ?? ""}`;
    globalThis.fetch = async () => new Response("ok", { status: 200 });
    process.env.TEST_ISSUE_PR_STATE = "OPEN";
    process.chdir(source);
    const issue = { number: 42, title: "Repair validation", body: "Fix the test", url: "https://example.test/owner/repo/issues/42" };
    for (const result of [null, { status: "success", auto_finalized: true }, { status: "failure" }]) {
      assert.equal(await processIssue(issue, "", "", "main", false, "", { runAgent: async (item) => {
        calls.push(item);
        return { returncode: 0, stdout: "", stderr: "", result };
      } }), false);
    }
    assert.equal(await processIssue(issue, "", "", "main", false, "", { runAgent: async (item) => {
      calls.push(item);
      return { returncode: 0, stdout: "", stderr: "", result: { status: "success", summary: "PR created" } };
    } }), true);
    process.env.TEST_ISSUE_PR_STATE = "CLOSED";
    assert.equal(await processIssue(issue, "", "", "main", false, "", { runAgent: async () => ({ returncode: 0, stdout: "", stderr: "", result: { status: "success" } }) }), false);
    assert.equal(calls.length, 4);
    assert.equal(calls[0]?.head_branch, "issue-42-repair-validation");
    assert.equal(calls[0]?.base_branch, "main");
    assert.equal(git(source, ["branch", "--show-current"]), "main");
    assert.equal(git(source, ["rev-parse", "HEAD"]), head);
    assert.equal(readFileSync(path.join(source, "state.txt"), "utf8"), "uncommitted source work\n");
  } finally {
    process.chdir(oldCwd);
    globalThis.fetch = oldFetch;
    if (oldPath === undefined) delete process.env.PATH; else process.env.PATH = oldPath;
    if (oldPrState === undefined) delete process.env.TEST_ISSUE_PR_STATE; else process.env.TEST_ISSUE_PR_STATE = oldPrState;
    rmSync(root, { recursive: true, force: true });
  }
});
