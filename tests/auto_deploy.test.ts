import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { parseAutoDeployArgs, shouldRebuildDashboardUi } from "../auto_deploy";

describe("auto-deploy worker supervisor", () => {
  test("parseAutoDeployArgs parses config, workers, interval, branch, and flags", () => {
    const opts = parseAutoDeployArgs([
      "my-config.yaml",
      "--workers",
      "2",
      "--interval",
      "30",
      "--branch",
      "main",
      "--port",
      "4200",
      "--once",
      "--dry-run",
    ]);
    assert.equal(opts.configPath, "my-config.yaml");
    assert.equal(opts.workers, 2);
    assert.equal(opts.intervalSeconds, 30);
    assert.equal(opts.branch, "main");
    assert.equal(opts.port, 4200);
    assert.equal(opts.once, true);
    assert.equal(opts.dryRun, true);
  });

  test("shouldRebuildDashboardUi triggers on dashboard-ui or lockfile changes", () => {
    assert.equal(shouldRebuildDashboardUi(["packages/dashboard-ui/src/App.tsx"]), true);
    assert.equal(shouldRebuildDashboardUi(["package-lock.json"]), true);
    assert.equal(shouldRebuildDashboardUi(["pr-loop.ts", "coordination.ts"]), false);
  });
});
