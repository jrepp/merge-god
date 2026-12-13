#!/usr/bin/env node
/**
 * Continuous Promptfoo multi-model benchmark & comparison runner for merge-god.
 *
 * Reads `worker_profiles` from config.yaml (or explicit --provider/--model flags),
 * evaluates every model side-by-side on `evals/promptfoo/model-comparison.yaml`,
 * and persists per-model pass rate, latency, and token metrics into AppStore
 * (`model_eval_runs`) so they appear alongside live PR metrics in the dashboard.
 */

import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import YAML from "yaml";
import { AppStore, type ModelEvalRunRecord } from "./app_store";
import { parseWorkerProfiles } from "./dashboard_runtime";
import { ExecutionPolicy } from "./execution_policy";

export interface EvalTargetModel {
  name: string;
  provider: string;
  model: string;
}

export interface ParsedModelEvalSummary {
  provider: string;
  model: string;
  eval_suite: string;
  total_tests: number;
  passed_tests: number;
  failed_tests: number;
  pass_rate: number;
  avg_latency_ms: number;
  total_tokens: number;
}

const REPO_ROOT = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_SUITE_PATH = path.join(REPO_ROOT, "evals", "promptfoo", "model-comparison.yaml");
const DEFAULT_PROVIDER_PATH = path.join(REPO_ROOT, "evals", "promptfoo", "providers", "pi-model-provider.ts");

export function parsePromptfooEvalOutput(
  rawJson: unknown,
  evalSuite = "model-comparison",
): ParsedModelEvalSummary[] {
  const root = (rawJson && typeof rawJson === "object" ? rawJson : {}) as Record<string, unknown>;
  const resultsObj = (root["results"] && typeof root["results"] === "object"
    ? root["results"]
    : root) as Record<string, unknown>;
  const rows = Array.isArray(resultsObj["results"])
    ? (resultsObj["results"] as Array<Record<string, unknown>>)
    : [];

  const grouped = new Map<string, {
    provider: string;
    model: string;
    total: number;
    passed: number;
    failed: number;
    latencySum: number;
    tokensSum: number;
  }>();

  for (const row of rows) {
    const provObj = (row["provider"] && typeof row["provider"] === "object"
      ? row["provider"]
      : {}) as Record<string, unknown>;
    const rawId = typeof provObj["label"] === "string" && provObj["label"].trim()
      ? provObj["label"].trim()
      : typeof provObj["id"] === "string"
        ? provObj["id"].trim()
        : "unknown/unknown";
    const slashIdx = rawId.indexOf("/");
    const provider = slashIdx > 0 ? rawId.slice(0, slashIdx) : rawId;
    const model = slashIdx > 0 ? rawId.slice(slashIdx + 1) : rawId;
    const key = `${provider}/${model}`;

    const entry = grouped.get(key) ?? {
      provider,
      model,
      total: 0,
      passed: 0,
      failed: 0,
      latencySum: 0,
      tokensSum: 0,
    };

    entry.total += 1;
    if (row["success"] === true) entry.passed += 1;
    else entry.failed += 1;

    if (typeof row["latencyMs"] === "number" && Number.isFinite(row["latencyMs"])) {
      entry.latencySum += row["latencyMs"];
    }
    const resp = (row["response"] && typeof row["response"] === "object"
      ? row["response"]
      : {}) as Record<string, unknown>;
    const usage = (resp["tokenUsage"] && typeof resp["tokenUsage"] === "object"
      ? resp["tokenUsage"]
      : {}) as Record<string, unknown>;
    if (typeof usage["total"] === "number" && Number.isFinite(usage["total"])) {
      entry.tokensSum += usage["total"];
    }

    grouped.set(key, entry);
  }

  return [...grouped.values()].map((g) => ({
    provider: g.provider,
    model: g.model,
    eval_suite: evalSuite,
    total_tests: g.total,
    passed_tests: g.passed,
    failed_tests: g.failed,
    pass_rate: g.total > 0 ? Math.round((g.passed / g.total) * 1000) / 10 : 0,
    avg_latency_ms: g.total > 0 ? Math.round(g.latencySum / g.total) : 0,
    total_tokens: Math.round(g.tokensSum),
  }));
}

export function buildComparisonPromptfooConfig(
  models: EvalTargetModel[],
  opts?: { dryRun?: boolean; suitePath?: string },
): Record<string, unknown> {
  const suitePath = opts?.suitePath ?? DEFAULT_SUITE_PATH;
  const baseSuite = YAML.parse(readFileSync(suitePath, "utf8")) as Record<string, unknown>;
  const providers = models.map((m) => ({
    id: `file://${DEFAULT_PROVIDER_PATH}`,
    label: `${m.provider}/${m.model}`,
    config: {
      provider: m.provider,
      model: m.model,
      dryRun: opts?.dryRun === true,
    },
  }));
  return {
    ...baseSuite,
    providers,
  };
}

export function runModelComparisonEval(options: {
  models: EvalTargetModel[];
  dbPath?: string | null;
  dryRun?: boolean;
  suitePath?: string;
}): { ok: boolean; summaries: ParsedModelEvalSummary[]; persisted: ModelEvalRunRecord[]; error?: string } {
  if (options.models.length === 0) {
    return { ok: false, summaries: [], persisted: [], error: "No target models configured" };
  }

  const tmpDir = mkdtempSync(path.join(tmpdir(), "mg-promptfoo-compare-"));
  const cfgPath = path.join(tmpDir, "promptfooconfig.yaml");
  const outPath = path.join(tmpDir, "results.json");
  try {
    const cfgObj = buildComparisonPromptfooConfig(options.models, {
      dryRun: options.dryRun,
      suitePath: options.suitePath,
    });
    writeFileSync(cfgPath, YAML.stringify(cfgObj), "utf8");

    const policy = new ExecutionPolicy();
    const promptfooBin = path.join(REPO_ROOT, "node_modules", ".bin", "promptfoo");
    const cmd = existsSync(promptfooBin) ? promptfooBin : "npx";
    const args = existsSync(promptfooBin)
      ? ["eval", "-c", cfgPath, "-o", outPath, "--no-cache"]
      : ["promptfoo", "eval", "-c", cfgPath, "-o", outPath, "--no-cache"];

    process.env["PROMPTFOO_CONFIG_DIR"] = path.join(REPO_ROOT, ".promptfoo");
    process.env["PROMPTFOO_DISABLE_TELEMETRY"] = "true";
    const res = policy.runCommandSync(cmd, args, {
      cwd: REPO_ROOT,
      timeoutMs: 300_000,
    });

    if (!existsSync(outPath)) {
      return {
        ok: false,
        summaries: [],
        persisted: [],
        error: `promptfoo eval did not produce output (exit=${res.status}): ${(res.stderr || res.stdout).trim().slice(0, 300)}`,
      };
    }

    const rawJson = JSON.parse(readFileSync(outPath, "utf8")) as unknown;
    const summaries = parsePromptfooEvalOutput(rawJson, path.basename(options.suitePath ?? DEFAULT_SUITE_PATH, ".yaml"));
    const persisted: ModelEvalRunRecord[] = [];

    if (options.dbPath) {
      const store = new AppStore(options.dbPath);
      try {
        for (const s of summaries) {
          persisted.push(store.recordModelEvalRun(s));
        }
      } finally {
        store.close();
      }
    }

    return { ok: true, summaries, persisted };
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
}

export function loadEvalModelsFromConfig(configPath: string): EvalTargetModel[] {
  if (!existsSync(configPath)) return [];
  const raw = YAML.parse(readFileSync(configPath, "utf8")) as Record<string, unknown> | null;
  return parseWorkerProfiles(raw?.["worker_profiles"]);
}

function parseCliArgs(argv: string[]): {
  configPath: string;
  dbPath: string;
  dryRun: boolean;
  intervalMinutes: number | null;
  explicitModels: EvalTargetModel[];
} {
  let configPath = "config.yaml";
  let dbPath = "merge-god-state.db";
  let dryRun = false;
  let intervalMinutes: number | null = null;
  const explicitModels: EvalTargetModel[] = [];

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "--config" && argv[i + 1]) configPath = argv[++i]!;
    else if (arg === "--db" && argv[i + 1]) dbPath = argv[++i]!;
    else if (arg === "--dry-run") dryRun = true;
    else if (arg === "--interval-minutes" && argv[i + 1]) {
      const n = Number.parseInt(argv[++i]!, 10);
      if (Number.isFinite(n) && n >= 1) intervalMinutes = n;
    } else if (arg === "--model" && argv[i + 1]) {
      const spec = argv[++i]!;
      const slash = spec.indexOf("/");
      if (slash > 0) {
        const provider = spec.slice(0, slash);
        const model = spec.slice(slash + 1);
        explicitModels.push({ name: model, provider, model });
      }
    } else if (!arg.startsWith("-")) {
      configPath = arg;
    }
  }
  return { configPath, dbPath, dryRun, intervalMinutes, explicitModels };
}

const isEntry =
  process.argv[1] !== undefined && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isEntry) {
  const cli = parseCliArgs(process.argv.slice(2));
  const models = cli.explicitModels.length > 0
    ? cli.explicitModels
    : loadEvalModelsFromConfig(path.resolve(cli.configPath));

  const targetModels = models.length > 0
    ? models
    : [{ name: "baseline", provider: "dry-run", model: "baseline" }];

  const runOnce = (): boolean => {
    const result = runModelComparisonEval({
      models: targetModels,
      dbPath: path.resolve(cli.dbPath),
      dryRun: cli.dryRun || models.length === 0,
    });
    console.log(JSON.stringify(result, null, 2));
    return result.ok;
  };

  if (cli.intervalMinutes !== null) {
    console.error(`[eval-models] Continuous validation loop started (every ${cli.intervalMinutes}m)`);
    runOnce();
    setInterval(() => {
      runOnce();
    }, cli.intervalMinutes * 60_000);
  } else {
    process.exit(runOnce() ? 0 : 1);
  }
}
