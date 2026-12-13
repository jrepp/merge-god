#!/usr/bin/env node
/**
 * Runs every `truss/typescript/*.json` overtruss policy against the repo.
 *
 * Uses `overtruss-typescript` CLI when available on PATH (or via OVERTRUSS_TS_CLI),
 * falling back to a built-in zero-dependency restricted-named-imports checker so
 * both local pre-commit hooks and CI enforce identical architectural guardrails.
 */

import { spawnSync } from "node:child_process";
import { existsSync, globSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const POLICY_DIR = path.join(REPO_ROOT, "truss", "typescript");

function findOvertrussCli() {
  const envCli = process.env["OVERTRUSS_TS_CLI"]?.trim();
  if (envCli && existsSync(envCli)) {
    return { cmd: process.execPath, prefixArgs: [envCli] };
  }
  const probe = spawnSync("overtruss-typescript", ["list"], { encoding: "utf8" });
  if (probe.status === 0) {
    return { cmd: "overtruss-typescript", prefixArgs: [] };
  }
  return null;
}

function escapeRegex(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function checkPolicyBuiltin(policyPath) {
  const policy = JSON.parse(readFileSync(policyPath, "utf8"));
  const patterns = Array.isArray(policy.files) ? policy.files : [];
  const exceptSet = new Set(Array.isArray(policy.except) ? policy.except : []);
  const mod = String(policy.module ?? "");
  const name = String(policy.name ?? "");
  const reason = String(policy.reason ?? "");

  const matchedFiles = new Set();
  for (const pattern of patterns) {
    for (const rel of globSync(pattern, { cwd: REPO_ROOT })) {
      const normalized = rel.split(path.sep).join("/");
      if (!exceptSet.has(normalized)) matchedFiles.add(normalized);
    }
  }

  const importRe = new RegExp(
    `import\\s+(?!type\\b)\\{[^}]*\\b${escapeRegex(name)}\\b[^}]*\\}\\s+from\\s+["']${escapeRegex(mod)}["']`,
    "g",
  );
  const violations = [];
  for (const rel of [...matchedFiles].sort()) {
    const abs = path.join(REPO_ROOT, rel);
    const content = readFileSync(abs, "utf8");
    const match = importRe.exec(content);
    importRe.lastIndex = 0;
    if (match) {
      const line = content.slice(0, match.index).split("\n").length;
      violations.push(`${rel}:${line} imports restricted '${name}' from '${mod}' (${reason})`);
    }
  }

  if (violations.length > 0) {
    for (const v of violations) console.error(`[overtruss] FAIL: ${v}`);
    return false;
  }
  console.log(
    `[overtruss] PASS ${path.basename(policyPath)}: 0 violations across ${matchedFiles.size} files`,
  );
  return true;
}

function main() {
  if (!existsSync(POLICY_DIR)) {
    console.log("[overtruss] No truss/typescript directory found; skipping.");
    process.exit(0);
  }
  const policies = readdirSync(POLICY_DIR)
    .filter((f) => f.endsWith(".json"))
    .sort()
    .map((f) => path.join(POLICY_DIR, f));

  const cli = findOvertrussCli();
  let allPassed = true;

  for (const policyPath of policies) {
    if (cli) {
      const res = spawnSync(
        cli.cmd,
        [...cli.prefixArgs, "check", "typescript.architecture.restricted-named-imports", REPO_ROOT, policyPath],
        { encoding: "utf8", cwd: REPO_ROOT },
      );
      if (res.stdout?.trim()) console.log(`[overtruss] ${path.basename(policyPath)}: ${res.stdout.trim()}`);
      if (res.status !== 0) {
        if (res.stderr?.trim()) console.error(res.stderr.trim());
        allPassed = false;
      }
    } else {
      if (!checkPolicyBuiltin(policyPath)) allPassed = false;
    }
  }

  process.exit(allPassed ? 0 : 1);
}

main();
