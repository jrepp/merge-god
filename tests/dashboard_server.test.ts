import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import {
  computeRepoFailureCooldownMs,
  DashboardController,
  detectSystemicProviderFailure,
  parseWorkerProfiles,
  planWorkerDispatch,
  processFailureReason,
  resolveWorkerProfileWithFailover,
  workerProfileKey,
} from "../dashboard_runtime";
import { startDashboardServer } from "../dashboard_server";
import { parseDashboardCliArgs } from "../dashboard";
import type { DashboardSnapshot } from "../dashboard_projections";
import { piAgentProgressFromRuntimeEvent } from "../coordination";

function makeTempConfig(): { dir: string; configPath: string; repoDir: string; scriptPath: string } {
  const dir = mkdtempSync(path.join(tmpdir(), "mg-web-dash-"));
  const repoDir = path.join(dir, "sample-repo");
  mkdirSync(path.join(repoDir, ".git"), { recursive: true });
  const scriptPath = path.join(dir, "fake-pr-loop.ts");
  writeFileSync(scriptPath, "console.log(JSON.stringify({ event: 'startup', data: {} }));\n");
  const configPath = path.join(dir, "config.yaml");
  writeFileSync(
    configPath,
    `repos:\n  - name: sample-repo\n    path: ${repoDir}\n    enabled: true\n`,
  );
  return { dir, configPath, repoDir, scriptPath };
}

describe("dashboard runtime + HTTP/SSE server", () => {
  test("parseDashboardCliArgs parses web dashboard flags", () => {
    const args = parseDashboardCliArgs([
      "my-config.yaml",
      "--host",
      "0.0.0.0",
      "--port",
      "8080",
      "--workers",
      "4",
      "--open",
      "--dry-run",
    ]);
    assert.equal(args.config, "my-config.yaml");
    assert.equal(args.host, "0.0.0.0");
    assert.equal(args.port, 8080);
    assert.equal(args.workers, 4);
    assert.equal(args.open, true);
    assert.equal(args.dryRun, true);
  });

  test("parseDashboardCliArgs rejects invalid port or workers", () => {
    assert.throws(() => parseDashboardCliArgs(["--port", "99999"]), /Invalid --port/);
    assert.throws(() => parseDashboardCliArgs(["--workers", "0"]), /Invalid --workers/);
  });

  test("processFailureReason formats exit codes and details", () => {
    assert.equal(processFailureReason({ returncode: 1, stderr: "boom" }), "pi exited 1: boom");
    assert.equal(processFailureReason({ returncode: 2 }), "pi exited 2");
    assert.equal(processFailureReason({ reason: "merge conflict" }), "merge conflict");
  });

  test("RepoMonitor processes lifecycle events and exposes them over HTTP + SSE", async () => {
    const { dir, configPath, scriptPath } = makeTempConfig();
    const uiDir = path.join(dir, "ui-dist");
    mkdirSync(uiDir, { recursive: true });
    writeFileSync(path.join(uiDir, "index.html"), "<!doctype html><html><body>dashboard-ui</body></html>");

    writeFileSync(path.join(uiDir, "sanctum.webp"), "sample");
    const controller = new DashboardController({
      configPath,
      scriptPath,
      dryRun: false,
    });
    const loaded = controller.loadConfig();
    assert.equal(loaded.ok, true);
    assert.equal(controller.monitors.length, 1);

    const dry = controller.performDryRun();
    assert.equal(dry.ok, true);
    assert.equal(dry.results[0]?.valid, true);

    const server = await startDashboardServer({
      controller,
      host: "127.0.0.1",
      port: 0,
      uiDistDir: uiDir,
      keepaliveMs: 60_000,
    });

    try {
      // Health check
      const healthRes = await fetch(`${server.url}/api/healthz`);
      assert.equal(healthRes.status, 200);
      const health = (await healthRes.json()) as { ok: boolean; service: string };
      assert.equal(health.ok, true);
      assert.equal(health.service, "merge-god-dashboard");

      // Static SPA serving
      const indexRes = await fetch(`${server.url}/`);
      assert.equal(indexRes.status, 200);
      assert.match(await indexRes.text(), /dashboard-ui/);
      const artRes = await fetch(`${server.url}/sanctum.webp`);
      assert.equal(artRes.headers.get("content-type"), "image/webp");
      assert.equal(await artRes.text(), "sample");

      // Origin guard on POST
      const forbiddenRes = await fetch(`${server.url}/api/refresh`, {
        method: "POST",
        headers: { Origin: "https://evil.example" },
      });
      assert.equal(forbiddenRes.status, 403);

      // Connect to SSE stream and verify real-time push
      const abort = new AbortController();
      const sseRes = await fetch(`${server.url}/api/events`, { signal: abort.signal });
      assert.equal(sseRes.status, 200);
      assert.match(sseRes.headers.get("content-type") ?? "", /text\/event-stream/);
      const reader = sseRes.body!.getReader();
      const decoder = new TextDecoder();

      const readEvent = async (): Promise<DashboardSnapshot> => {
        let buffer = "";
        while (true) {
          const { value, done } = await reader.read();
          if (done) throw new Error("SSE stream closed unexpectedly");
          buffer += decoder.decode(value, { stream: true });
          const idx = buffer.indexOf("data: ");
          if (idx >= 0) {
            const lineEnd = buffer.indexOf("\n", idx);
            if (lineEnd > idx) {
              return JSON.parse(buffer.slice(idx + 6, lineEnd)) as DashboardSnapshot;
            }
          }
        }
      };

      const initial = await readEvent();
      assert.equal(initial.repos.length, 1);
      assert.equal(initial.repos[0]?.status, "idle");

      // Drive RepoMonitor through real events
      const monitor = controller.getMonitor("sample-repo")!;
      monitor.processEvent({ event: "startup", data: {} });
      monitor.processEvent({
        event: "iteration",
        data: {
          action: "prs_categorized",
          number: 1,
          for_review: 1,
          for_landing: 0,
          untagged: 0,
          pr_details: {
            for_review: [{ number: 12, title: "Port dashboard", head_branch: "feat/web", base_branch: "main" }],
            for_landing: [],
            untagged: [],
          },
        },
      });
      monitor.processEvent({
        event: "process_pr",
        data: { action: "start", pr_number: 12, title: "Port dashboard", mode: "for-review", head_branch: "feat/web", base_branch: "main" },
      });
      monitor.processEvent({
        event: "process_pr",
        data: { action: "agent_processing", phase: "3", phase_name: "Running agent" },
      });
      monitor.processEvent({
        event: "agent_observation",
        data: {
          timestamp: new Date().toISOString(),
          level: "info",
          category: "analysis",
          summary: "Inspecting diffs",
          detail: "Checking changed files",
          needs: [],
          signal_refs: ["s1"],
          grounding_refs: ["g1"],
          confidence: 0.9,
          suggested_next: "run tests",
        },
      });
      monitor.processEvent({
        event: "request_confirmation",
        data: {
          action_type: "merge_pr",
          description: "Merge PR #12",
          pr_number: 12,
          details: { branch: "feat/web" },
        },
      });

      // Immediate SSE push on confirmation
      const pushed = await readEvent();
      assert.equal(pushed.pending_confirmations.length, 1);
      assert.equal(pushed.pending_confirmations[0]?.action_type, "merge_pr");
      assert.equal(pushed.repos[0]?.agent_running, true);
      assert.equal(pushed.repos[0]?.agent_observations.length, 1);

      // Confirm via REST API
      const confirmRes = await fetch(`${server.url}/api/repos/sample-repo/confirm`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ approved: true }),
      });
      assert.equal(confirmRes.status, 200);

      // Invalid confirmation body returns 400
      const badConfirmRes = await fetch(`${server.url}/api/repos/sample-repo/confirm`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ approved: "yes" }),
      });
      assert.equal(badConfirmRes.status, 400);

      // Unknown repo returns 404
      const missingRes = await fetch(`${server.url}/api/repos/does-not-exist`);
      assert.equal(missingRes.status, 404);

      // Complete PR and verify single-repo endpoint
      monitor.processEvent({
        event: "process_pr",
        data: { action: "bob_complete", returncode: 0, stdout: "done", stderr: "" },
      });
      monitor.processEvent({
        event: "process_pr",
        data: { action: "complete", pr_number: 12, success: true, duration: 5.2, tasks_total: 1, tasks_completed: 1, actions_taken: 2 },
      });

      const repoRes = await fetch(`${server.url}/api/repos/sample-repo`);
      assert.equal(repoRes.status, 200);
      const repoJson = (await repoRes.json()) as DashboardSnapshot["repos"][number];
      assert.equal(repoJson.stats.prs_processed, 1);
      assert.equal(repoJson.stats.successes, 1);
      assert.equal(repoJson.agent_history.length, 1);
      assert.equal(repoJson.pending_confirmation, null);

      // Active run check-in endpoint reports in-flight PRs and rich agent telemetry
      monitor.processEvent({
        event: "process_pr",
        data: { action: "start", pr_number: 99, title: "Active PR", mode: "for-review", head_branch: "feat/x", base_branch: "main" },
      });
      monitor.processEvent({
        event: "pi_startup",
        data: { provider: "openai", pi_version: "1.7.0", model_config: { id: "demo-model" } },
      });
      const parsedTool = piAgentProgressFromRuntimeEvent({
        type: "tool_execution_start",
        toolName: "bash",
        args: { command: "secret" },
      });
      assert.deepEqual(parsedTool, { action: "tool_started", tool: "bash" });
      monitor.processEvent({
        event: "agent_progress",
        data: { pr_number: 99, ...parsedTool },
      });
      monitor.processEvent({
        event: "agent_progress",
        data: { pr_number: 99, action: "watchdog_restart", detail: "restarted after 300s stall (1/1)" },
      });
      const activeRes = await fetch(`${server.url}/api/active`);
      assert.equal(activeRes.status, 200);
      const activeJson = (await activeRes.json()) as {
        count: number;
        runs: Array<{
          repo_name: string;
          pr_number: number | string | null;
          model: string | null;
          tool_calls_total: number;
          restarts: number;
          last_tool: string | null;
        }>;
      };
      assert.equal(activeJson.count, 1);
      assert.equal(activeJson.runs[0]?.repo_name, "sample-repo");
      assert.equal(activeJson.runs[0]?.pr_number, 99);
      assert.equal(activeJson.runs[0]?.model, "demo-model");
      assert.equal(activeJson.runs[0]?.tool_calls_total, 1);
      assert.equal(activeJson.runs[0]?.restarts, 1);
      assert.equal(activeJson.runs[0]?.last_tool, "bash");

      const restartMissing = await fetch(`${server.url}/api/repos/does-not-exist/restart`, { method: "POST" });
      assert.equal(restartMissing.status, 404);

      // Dynamic worker scaling API
      const scaleUp = await fetch(`${server.url}/api/workers`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ workers: 3 }),
      });
      assert.equal(scaleUp.status, 200);
      const scaleUpJson = (await scaleUp.json()) as { ok: boolean; target_workers: number };
      assert.equal(scaleUpJson.ok, true);
      assert.equal(scaleUpJson.target_workers, 3);

      const workersGet = await fetch(`${server.url}/api/workers`);
      assert.equal(workersGet.status, 200);
      const workersJson = (await workersGet.json()) as { target_workers: number };
      assert.equal(workersJson.target_workers, 3);

      const badScale = await fetch(`${server.url}/api/workers`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ workers: -1 }),
      });
      assert.equal(badScale.status, 400);

      // In-app notifications mirror (ntfy events)
      monitor.processEvent({
        event: "notification",
        data: {
          action: "sent",
          title: "PR #99 - Failed",
          message: "Context gather failed: git fetch timeout",
          priority: "high",
          tags: ["x", "warning"],
          pr_number: 99,
          delivered: true,
          status: 200,
        },
      });
      const notifRes = await fetch(`${server.url}/api/notifications?priority=high`);
      assert.equal(notifRes.status, 200);
      const notifJson = (await notifRes.json()) as {
        count: number;
        notifications: Array<{ title: string | null; message: string; priority: string; repo_name: string | null; pr_number: number | null; delivered: boolean }>;
      };
      assert.equal(notifJson.count, 1);
      assert.equal(notifJson.notifications[0]?.title, "PR #99 - Failed");
      assert.equal(notifJson.notifications[0]?.priority, "high");
      assert.equal(notifJson.notifications[0]?.repo_name, "sample-repo");
      assert.equal(notifJson.notifications[0]?.pr_number, 99);
      assert.equal(notifJson.notifications[0]?.delivered, true);

      // Model provider metrics endpoint
      const metricsRes = await fetch(`${server.url}/api/model-metrics`);
      assert.equal(metricsRes.status, 200);
      const metricsJson = (await metricsRes.json()) as { count: number; metrics: unknown[] };
      assert.equal(Array.isArray(metricsJson.metrics), true);

      // Online run pattern switching (failover | retry | side_by_side)
      const switchPattern = await fetch(`${server.url}/api/workers`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ run_pattern: "side_by_side", retry_limit: 3 }),
      });
      assert.equal(switchPattern.status, 200);
      const switchJson = (await switchPattern.json()) as { ok: boolean; run_pattern: string; retry_limit: number };
      assert.equal(switchJson.ok, true);
      assert.equal(switchJson.run_pattern, "side_by_side");
      assert.equal(switchJson.retry_limit, 3);

      const badPattern = await fetch(`${server.url}/api/workers`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ run_pattern: "unknown_mode" }),
      });
      assert.equal(badPattern.status, 400);

      // Worker pool parked state + Prometheus /metrics scraping
      const parkRes = await fetch(`${server.url}/api/workers/park`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reason: "HTTP 401 Unauthorized", cause: "provider_auth" }),
      });
      assert.equal(parkRes.status, 200);
      const parkJson = (await parkRes.json()) as { state: string; target_workers: number; parked_cause: string };
      assert.equal(parkJson.state, "parked");
      assert.equal(parkJson.target_workers, 0);
      assert.equal(parkJson.parked_cause, "provider_auth");

      const promRes = await fetch(`${server.url}/metrics`);
      assert.equal(promRes.status, 200);
      const promText = await promRes.text();
      assert.ok(promText.includes("merge_god_worker_pool_parked 1"));
      assert.ok(promText.includes('merge_god_worker_pool_state{state="parked"} 1'));
      assert.ok(promText.includes('merge_god_worker_pool_park_events_total{cause="provider_auth"} 1'));

      const unparkRes = await fetch(`${server.url}/api/workers/unpark`, { method: "POST" });
      assert.equal(unparkRes.status, 200);
      const unparkJson = (await unparkRes.json()) as { state: string; target_workers: number };
      assert.equal(unparkJson.state, "running");
      assert.equal(unparkJson.target_workers, 3);

      const sysAuth = detectSystemicProviderFailure("HTTP 401 Unauthorized", 900);
      assert.equal(sysAuth.isSystemic, true);
      assert.equal(sysAuth.cause, "provider_auth");

      const rhaiisAuth = detectSystemicProviderFailure(
        'pi runtime error: API key auth failed for provider rhaiis: Failed to resolve API key for provider "rhaiis" from shell command: rhaiis-cred-helper token',
        78_000,
      );
      assert.equal(rhaiisAuth.isSystemic, true);
      assert.equal(rhaiisAuth.cause, "provider_auth");

      const rapidZeroToken = detectSystemicProviderFailure(
        "pi agent exited without reporting mg_complete result",
        4_010,
      );
      assert.equal(rapidZeroToken.isSystemic, true);
      assert.equal(rapidZeroToken.cause, "rapid_zero_token_failure");

      assert.equal(computeRepoFailureCooldownMs(0), 0);
      assert.equal(computeRepoFailureCooldownMs(1), 60_000);
      assert.equal(computeRepoFailureCooldownMs(2), 120_000);
      assert.equal(computeRepoFailureCooldownMs(10), 15 * 60_000);

      abort.abort();
    } finally {
      controller.stopAll();
      await server.stop();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("parseWorkerProfiles and resolveWorkerProfileWithFailover rotate away from failed providers", () => {
    const profiles = parseWorkerProfiles([
      { name: "primary", provider: "provider-a", model: "model-1" },
      { name: "backup", provider: "provider-b", model: "model-2" },
    ]);
    assert.equal(profiles.length, 2);
    assert.equal(workerProfileKey(profiles[0]!), "provider-a/model-1");

    const noFailure = resolveWorkerProfileWithFailover(0, profiles, new Set());
    assert.equal(noFailure.profile?.model, "model-1");
    assert.equal(noFailure.failedOver, false);

    const failedPrimary = resolveWorkerProfileWithFailover(0, profiles, new Set(["provider-a/model-1"]));
    assert.equal(failedPrimary.profile?.model, "model-2");
    assert.equal(failedPrimary.failedOver, true);

    const allFailed = resolveWorkerProfileWithFailover(
      0,
      profiles,
      new Set(["provider-a/model-1", "provider-b/model-2"]),
    );
    assert.equal(allFailed.profile?.model, "model-2");
    assert.equal(allFailed.failedOver, true);

    // Retry pattern stays on primary up to retryLimit, then fails over
    const retry1 = planWorkerDispatch({
      pattern: "retry",
      slotIndex: 0,
      profiles,
      failureCounts: new Map([["provider-a/model-1", 1]]),
      retryLimit: 2,
    });
    assert.equal(retry1.primary?.model, "model-1");
    assert.equal(retry1.retryingSame, true);
    assert.equal(retry1.failedOver, false);

    const retryExhausted = planWorkerDispatch({
      pattern: "retry",
      slotIndex: 0,
      profiles,
      failureCounts: new Map([["provider-a/model-1", 2]]),
      retryLimit: 2,
    });
    assert.equal(retryExhausted.primary?.model, "model-2");
    assert.equal(retryExhausted.failedOver, true);

    // Side-by-side pattern runs primary + shadow profiles
    const sideBySide = planWorkerDispatch({
      pattern: "side_by_side",
      slotIndex: 0,
      profiles,
      failureCounts: new Map(),
      retryLimit: 2,
    });
    assert.equal(sideBySide.primary?.model, "model-1");
    assert.equal(sideBySide.shadowProfiles.length, 1);
    assert.equal(sideBySide.shadowProfiles[0]?.model, "model-2");
  });

  test("automatically parks workers on live provider_auth events and automatically unparks when credentials recover", async () => {
    const { dir, repoDir, scriptPath } = makeTempConfig();
    const configPath = path.join(dir, "config.yaml");
    writeFileSync(
      configPath,
      [
        "worker_profiles:",
        "  - name: glm-5-3",
        "    provider: rhaiis",
        "    model: glm-5-3",
        "repos:",
        `  - name: sample-repo`,
        `    path: ${repoDir}`,
        "    enabled: true",
      ].join("\n") + "\n",
    );

    let authHealthy = false;
    const controller = new DashboardController({
      configPath,
      scriptPath,
      dryRun: true,
      workers: 2,
      parkProbeIntervalMs: 10,
      probeProviderAuth: async (provider) => provider === "rhaiis" && authHealthy,
    });
    try {
      assert.equal(controller.loadConfig().ok, true);
      controller.setWorkerCount(2);
      assert.equal(controller.getWorkerPoolStatus().state, "running");

      const monitor = controller.getMonitor("sample-repo")!;
      monitor.processEvent({
        event: "process_pr",
        data: {
          action: "complete",
          pr_number: 32,
          success: false,
          provider_failure: true,
          duration: 1.4,
          reason:
            'pi runtime error: API key auth failed for provider rhaiis: Failed to resolve API key for provider "rhaiis" from shell command: rhaiis-cred-helper token',
        },
      });

      const parked = controller.getWorkerPoolStatus();
      assert.equal(parked.state, "parked");
      assert.equal(parked.parked_cause, "provider_auth");
      assert.equal(parked.target_workers, 0);
      assert.equal(parked.resume_workers, 2);

      // Probe while still unauthenticated keeps pool parked
      assert.equal(await controller.maybeProbeParkedProviderRecovery(1000), false);
      assert.equal(controller.getWorkerPoolStatus().state, "parked");

      // Once re-auth completes, probe automatically unparks and restores worker target
      authHealthy = true;
      assert.equal(await controller.maybeProbeParkedProviderRecovery(2000), true);
      const resumed = controller.getWorkerPoolStatus();
      assert.equal(resumed.state, "running");
      assert.equal(resumed.target_workers, 2);
      assert.equal(resumed.parked_cause, null);

      // Manual park is never auto-unparked by credential probe
      controller.parkWorkers("operator maintenance", "manual");
      assert.equal(await controller.maybeProbeParkedProviderRecovery(3000), false);
      assert.equal(controller.getWorkerPoolStatus().state, "parked");
    } finally {
      controller.stopAll();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
