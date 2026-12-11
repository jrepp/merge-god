#!/usr/bin/env node
/**
 * Async CLI entrypoint for `merge-god assist` (expert PR remediation handoff).
 */

import { existsSync } from "node:fs";
import { parseArgs } from "node:util";
import {
  buildExpertRemediationBrief,
  discoverTrickyPrs,
  formatExpertRemediationPrompt,
} from "./assist";

async function main(): Promise<void> {
  const { values } = parseArgs({
    args: process.argv.slice(2),
    options: {
      config: { type: "string", default: "config.yaml" },
      db: { type: "string", default: "merge-god-state.db" },
      repo: { type: "string" },
      pr: { type: "string" },
      limit: { type: "string", default: "15" },
      json: { type: "boolean", default: false },
      prompt: { type: "boolean", default: false },
      "prepare-worktree": { type: "boolean", default: false },
    },
    strict: false,
  });

  const configPath = typeof values.config === "string" ? values.config : "config.yaml";
  const dbPath = typeof values.db === "string" ? values.db : "merge-god-state.db";
  if (!existsSync(configPath)) {
    console.error(`Config file not found: ${configPath}`);
    process.exit(2);
  }

  const repoName = typeof values.repo === "string" ? values.repo.trim() : undefined;
  const prNum = typeof values.pr === "string" ? Number.parseInt(values.pr, 10) : NaN;

  if (repoName && Number.isFinite(prNum) && prNum > 0) {
    const brief = await buildExpertRemediationBrief({
      configPath,
      dbPath,
      repoName,
      prNumber: prNum,
      prepareWorktree: values["prepare-worktree"] === true,
    });
    if (values.json) {
      process.stdout.write(JSON.stringify(brief, null, 2) + "\n");
    } else if (values.prompt) {
      process.stdout.write(formatExpertRemediationPrompt(brief) + "\n");
    } else {
      process.stdout.write(formatExpertRemediationPrompt(brief) + "\n");
    }
    return;
  }

  const limit = Number.parseInt(typeof values.limit === "string" ? values.limit : "15", 10) || 15;
  const items = await discoverTrickyPrs({ configPath, repoFilter: repoName, limit });
  if (values.json) {
    process.stdout.write(JSON.stringify({ count: items.length, items }, null, 2) + "\n");
    return;
  }

  console.log(`Expert PR Remediation Queue (${items.length} tricky PRs):`);
  for (const item of items) {
    console.log(
      `  [${item.priority_score}] ${item.repo_name} #${item.pr_number} (${item.reasons.join(", ")}) — ${item.title}`,
    );
  }
  if (items.length > 0) {
    const top = items[0]!;
    console.log("");
    console.log(
      `Generate expert handoff brief:\n  npx tsx merge-god.ts assist --repo "${top.repo_name}" --pr ${top.pr_number} --prompt`,
    );
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
