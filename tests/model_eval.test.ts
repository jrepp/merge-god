import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, test } from "node:test";

import { AppStore } from "../app_store";
import { buildComparisonPromptfooConfig, parsePromptfooEvalOutput } from "../model_eval";

describe("Promptfoo continuous model comparison", () => {
  test("parsePromptfooEvalOutput aggregates pass rate, latency, and tokens per provider/model", () => {
    const sample = {
      results: {
        results: [
          {
            provider: { label: "provider-a/model-1" },
            success: true,
            latencyMs: 1200,
            response: { tokenUsage: { total: 400 } },
          },
          {
            provider: { label: "provider-a/model-1" },
            success: false,
            latencyMs: 1800,
            response: { tokenUsage: { total: 600 } },
          },
          {
            provider: { label: "provider-b/model-2" },
            success: true,
            latencyMs: 800,
            response: { tokenUsage: { total: 350 } },
          },
        ],
      },
    };

    const summaries = parsePromptfooEvalOutput(sample, "model-comparison");
    assert.equal(summaries.length, 2);

    const a = summaries.find((s) => s.provider === "provider-a" && s.model === "model-1");
    assert.ok(a);
    assert.equal(a!.total_tests, 2);
    assert.equal(a!.passed_tests, 1);
    assert.equal(a!.failed_tests, 1);
    assert.equal(a!.pass_rate, 50);
    assert.equal(a!.avg_latency_ms, 1500);
    assert.equal(a!.total_tokens, 1000);

    const b = summaries.find((s) => s.provider === "provider-b" && s.model === "model-2");
    assert.ok(b);
    assert.equal(b!.pass_rate, 100);
    assert.equal(b!.avg_latency_ms, 800);
    assert.equal(b!.total_tokens, 350);
  });

  test("buildComparisonPromptfooConfig injects worker profiles as Promptfoo providers", () => {
    const cfg = buildComparisonPromptfooConfig(
      [
        { name: "m1", provider: "prov-a", model: "model-x" },
        { name: "m2", provider: "prov-b", model: "model-y" },
      ],
      { dryRun: true },
    );
    const providers = cfg["providers"] as Array<{ label: string; config: { dryRun: boolean } }>;
    assert.equal(providers.length, 2);
    assert.equal(providers[0]?.label, "prov-a/model-x");
    assert.equal(providers[1]?.label, "prov-b/model-y");
    assert.equal(providers[0]?.config.dryRun, true);
  });

  test("AppStore persists and queries latest model_eval_runs per provider/model", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "mg-eval-store-"));
    const dbPath = path.join(dir, "state.db");
    const store = new AppStore(dbPath);
    try {
      store.recordModelEvalRun({
        provider: "prov-a",
        model: "model-x",
        eval_suite: "model-comparison",
        total_tests: 4,
        passed_tests: 3,
        failed_tests: 1,
        pass_rate: 75,
        avg_latency_ms: 1400,
        total_tokens: 1800,
      });
      store.recordModelEvalRun({
        provider: "prov-a",
        model: "model-x",
        eval_suite: "model-comparison",
        total_tests: 4,
        passed_tests: 4,
        failed_tests: 0,
        pass_rate: 100,
        avg_latency_ms: 1100,
        total_tokens: 1500,
      });
      store.recordModelEvalRun({
        provider: "prov-b",
        model: "model-y",
        eval_suite: "model-comparison",
        total_tests: 4,
        passed_tests: 2,
        failed_tests: 2,
        pass_rate: 50,
        avg_latency_ms: 900,
        total_tokens: 1200,
      });

      const latest = store.listLatestModelEvalRuns();
      assert.equal(latest.length, 2);
      const ax = latest.find((r) => r.model === "model-x");
      assert.equal(ax?.pass_rate, 100);
      assert.equal(store.listModelEvalHistory(10).length, 3);
    } finally {
      store.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
