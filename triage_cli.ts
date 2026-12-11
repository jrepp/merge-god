#!/usr/bin/env node
/**
 * Async CLI runner for `merge-god triage`.
 *
 * Scans configured repositories using merge-god metadata, reports PR queue
 * health (eligible, conflicted, ci_failing, changes_requested, blocked_state),
 * and optionally transitions eligible untagged PRs to `for-review` or
 * `for-landing` when `--apply` is specified.
 */

import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { pathToFileURL } from "node:url";

import { runFleetTriage, type TriageTargetLabel } from "./triage";

export async function main(argv = process.argv.slice(2)): Promise<number> {
  const parsed = parseArgs({
    args: argv,
    options: {
      config: { type: "string", default: "config.yaml" },
      repo: { type: "string" },
      label: { type: "string", default: "for-review" },
      limit: { type: "string", default: "5" },
      apply: { type: "boolean", default: false },
      "dry-run": { type: "boolean", default: false },
      json: { type: "boolean", default: false },
    },
    allowPositionals: true,
  });

  const configPath = resolve(parsed.values.config ?? "config.yaml");
  const jsonMode = Boolean(parsed.values.json);
  const labelRaw = parsed.values.label ?? "for-review";
  if (labelRaw !== "for-review" && labelRaw !== "for-landing") {
    const err = `Invalid --label value: ${labelRaw} (expected for-review or for-landing)`;
    if (jsonMode) console.log(JSON.stringify({ ok: false, error: err }, null, 2));
    else console.error(err);
    return 2;
  }
  const limit = Number(parsed.values.limit ?? "5");
  if (!Number.isInteger(limit) || limit <= 0) {
    const err = `Invalid --limit value: ${parsed.values.limit}`;
    if (jsonMode) console.log(JSON.stringify({ ok: false, error: err }, null, 2));
    else console.error(err);
    return 2;
  }

  if (!existsSync(configPath)) {
    const err = `Config not found: ${configPath}`;
    if (jsonMode) console.log(JSON.stringify({ ok: false, error: err }, null, 2));
    else console.error(err);
    return 2;
  }

  const repoFilter = parsed.values.repo ?? parsed.positionals[0];
  const report = await runFleetTriage({
    configPath,
    repoFilter,
    targetLabel: labelRaw as TriageTargetLabel,
    apply: Boolean(parsed.values.apply),
    dryRun: Boolean(parsed.values["dry-run"]),
    limitPerRepo: limit,
  });

  if (jsonMode) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    const s = report.summary;
    console.log(
      `Fleet Triage (${report.target_label}, ${report.apply ? "APPLY" : "PLAN"}): ` +
        `${s.total_open_prs} open PRs across ${s.repos_scanned} repos — ` +
        `${s.total_eligible} eligible, ${s.conflicted} conflicted, ${s.ci_failing} CI failing, ` +
        `${s.changes_requested} changes requested, ${s.blocked_state} blocked`,
    );
    for (const r of report.repos) {
      if (r.error) {
        console.log(`  [ERROR] ${r.repo_name}: ${r.error}`);
        continue;
      }
      console.log(
        `  ${r.repo_name}: open=${r.total_open_prs} eligible=${r.eligible_count} ` +
          `conflicted=${r.conflicted_count} ci_fail=${r.ci_failing_count} blocked=${r.blocked_state_count}` +
          (report.apply ? ` applied=${r.applied_count}` : ""),
      );
      for (const c of r.candidates.filter((x) => x.eligible || x.has_conflicts || x.ci_failing).slice(0, limit)) {
        const flags = [
          c.queue_bucket,
          c.has_conflicts ? "conflict" : null,
          c.ci_failing ? "ci-fail" : null,
          c.applied ? `applied:${c.target_label}` : null,
        ].filter(Boolean);
        console.log(`    #${c.number} [${flags.join(", ")}] ${c.title}`);
      }
    }
  }

  return report.summary.errors > 0 ? 1 : 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  void main().then((code) => process.exit(code));
}
