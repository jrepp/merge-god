/**
 * Canonical label color & description synchronization across configured repos.
 *
 * Reads `schemas/labels.json` and runs `gh label create <name> --color <hex>
 * --description <desc> --force` for each repository so all repos share an
 * accessible, WCAG AA-verified functional color palette.
 */

import { existsSync, readFileSync } from "node:fs";
import { basename, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import YAML from "yaml";
import { ExecutionPolicy } from "./execution_policy";
import { parseOperatorConfig } from "./schemas/config";

export interface CanonicalLabelDef {
  name: string;
  color: string;
  description: string;
}

export interface RepoLabelSyncResult {
  repo_name: string;
  repo_path: string;
  synced: number;
  failed: number;
  dry_run: boolean;
  errors: string[];
}

export interface FleetLabelSyncReport {
  generated_at: string;
  dry_run: boolean;
  label_count: number;
  repos_total: number;
  total_synced: number;
  total_failed: number;
  repos: RepoLabelSyncResult[];
}

const REPO_ROOT = dirname(fileURLToPath(import.meta.url));

export function loadCanonicalLabels(
  labelsPath = resolve(REPO_ROOT, "schemas", "labels.json"),
): CanonicalLabelDef[] {
  const raw = readFileSync(labelsPath, "utf8");
  const parsed = JSON.parse(raw) as unknown;
  if (!Array.isArray(parsed)) {
    throw new Error(`Invalid labels file: ${labelsPath}`);
  }
  return parsed
    .filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === "object")
    .map((item) => ({
      name: String(item["name"] ?? "").trim(),
      color: String(item["color"] ?? "").trim().replace(/^#/, "").toLowerCase(),
      description: String(item["description"] ?? "").trim(),
    }))
    .filter((l) => l.name.length > 0 && /^[0-9a-f]{6}$/.test(l.color));
}

export function syncLabelsToRepo(opts: {
  repoName: string;
  repoPath: string;
  labels: CanonicalLabelDef[];
  dryRun?: boolean;
}): RepoLabelSyncResult {
  const dryRun = opts.dryRun === true;
  let synced = 0;
  let failed = 0;
  const errors: string[] = [];

  if (dryRun) {
    return {
      repo_name: opts.repoName,
      repo_path: opts.repoPath,
      synced: opts.labels.length,
      failed: 0,
      dry_run: true,
      errors: [],
    };
  }

  const policy = new ExecutionPolicy();
  for (const label of opts.labels) {
    const res = policy.runCommandSync(
      "gh",
      [
        "label",
        "create",
        label.name,
        "--color",
        label.color,
        "--description",
        label.description.slice(0, 100),
        "--force",
      ],
      { cwd: opts.repoPath, timeoutMs: 30_000 },
    );
    if (res.status === 0) {
      synced += 1;
    } else {
      failed += 1;
      const err = (res.stderr || res.stdout || `exit ${res.status}`).trim().slice(0, 140);
      errors.push(`${label.name}: ${err}`);
    }
  }

  return {
    repo_name: opts.repoName,
    repo_path: opts.repoPath,
    synced,
    failed,
    dry_run: false,
    errors,
  };
}

export function syncLabelsAcrossFleet(options: {
  configPath: string;
  repoFilter?: string;
  dryRun?: boolean;
  labelsPath?: string;
}): FleetLabelSyncReport {
  const cfg = parseOperatorConfig(YAML.parse(readFileSync(options.configPath, "utf8")));
  const labels = loadCanonicalLabels(options.labelsPath);
  const repos: RepoLabelSyncResult[] = [];
  let totalSynced = 0;
  let totalFailed = 0;

  for (const entry of cfg.repos) {
    if (entry.enabled === false || !entry.path || !existsSync(entry.path)) continue;
    const repoName = entry.name ?? basename(entry.path);
    if (options.repoFilter && repoName !== options.repoFilter) continue;
    const result = syncLabelsToRepo({
      repoName,
      repoPath: entry.path,
      labels,
      dryRun: options.dryRun,
    });
    totalSynced += result.synced;
    totalFailed += result.failed;
    repos.push(result);
  }

  return {
    generated_at: new Date().toISOString(),
    dry_run: options.dryRun === true,
    label_count: labels.length,
    repos_total: repos.length,
    total_synced: totalSynced,
    total_failed: totalFailed,
    repos,
  };
}
