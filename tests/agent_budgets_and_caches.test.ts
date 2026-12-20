import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, test } from "node:test";

import {
  buildSharedCacheEnv,
  DEFAULT_MAX_AGENT_MINUTES,
  DEFAULT_PI_MAX_RESTARTS,
  DEFAULT_PI_STALL_SECONDS,
  resolveAgentBudget,
  resolveDefaultSharedCacheRoot,
} from "../coordination";
import { parseOperatorConfig } from "../schemas/config";

describe("per-PR agent budgets, stall watchdog, and shared build caches", () => {
  test("buildSharedCacheEnv populates Go/Rust/linter cache directories and respects existing overrides", () => {
    const cacheRoot = mkdtempSync(path.join(tmpdir(), "mg-cache-test-"));
    try {
      const env = buildSharedCacheEnv({ GOCACHE: "/custom/go-cache" }, cacheRoot);
      assert.equal(env["GOCACHE"], "/custom/go-cache");
      assert.equal(env["GOMODCACHE"], path.join(cacheRoot, "go-mod"));
      assert.equal(env["GOLANGCI_LINT_CACHE"], path.join(cacheRoot, "golangci-lint"));
      assert.equal(env["CARGO_TARGET_DIR"], path.join(cacheRoot, "cargo-target"));
      assert.equal(existsSync(env["GOMODCACHE"]!), true);
      assert.equal(existsSync(env["CARGO_TARGET_DIR"]!), true);
    } finally {
      rmSync(cacheRoot, { recursive: true, force: true });
    }
  });

  test("resolveDefaultSharedCacheRoot avoids ephemeral tmpdir and reuses writable host GOMODCACHE", () => {
    assert.equal(
      resolveDefaultSharedCacheRoot({}, "darwin", "/Users/alice"),
      "/Users/alice/Library/Caches/merge-god/build-cache",
    );
    assert.equal(
      resolveDefaultSharedCacheRoot({}, "linux", "/home/alice"),
      "/home/alice/.cache/merge-god/build-cache",
    );
    assert.equal(
      resolveDefaultSharedCacheRoot({ XDG_CACHE_HOME: "/xdg/cache" }, "linux", "/home/alice"),
      "/xdg/cache/merge-god/build-cache",
    );

    const fakeHome = mkdtempSync(path.join(tmpdir(), "mg-home-cache-"));
    try {
      const hostGoMod = path.join(fakeHome, "go", "pkg", "mod");
      mkdirSync(hostGoMod, { recursive: true });
      const env = buildSharedCacheEnv({}, undefined, fakeHome);
      assert.equal(env["GOMODCACHE"], hostGoMod);
      assert.ok(!env["GOCACHE"]!.startsWith(path.join(tmpdir(), "merge-god-build-cache")));
      assert.equal(existsSync(env["GOCACHE"]!), true);
      assert.equal(existsSync(env["CARGO_TARGET_DIR"]!), true);
    } finally {
      rmSync(fakeHome, { recursive: true, force: true });
    }
  });

  test("resolveAgentBudget applies defaults, env overrides, watchdog settings, and explicit precedence", () => {
    assert.deepEqual(resolveAgentBudget({}, {}), {
      timeoutSeconds: DEFAULT_MAX_AGENT_MINUTES * 60,
      maxToolCalls: null,
      stallTimeoutSeconds: DEFAULT_PI_STALL_SECONDS,
      maxRestarts: DEFAULT_PI_MAX_RESTARTS,
    });

    assert.deepEqual(
      resolveAgentBudget(
        {},
        {
          MERGE_GOD_MAX_AGENT_MINUTES: "12",
          MERGE_GOD_MAX_TOOL_CALLS: "40",
          MERGE_GOD_PI_STALL_SECONDS: "90",
          MERGE_GOD_PI_MAX_RESTARTS: "2",
        },
      ),
      { timeoutSeconds: 720, maxToolCalls: 40, stallTimeoutSeconds: 90, maxRestarts: 2 },
    );

    assert.deepEqual(
      resolveAgentBudget(
        { timeout: 180, maxAgentMinutes: 15, maxToolCalls: 25, stallTimeoutSeconds: 45, maxRestarts: 0 },
        { MERGE_GOD_MAX_AGENT_MINUTES: "12", MERGE_GOD_MAX_TOOL_CALLS: "40", MERGE_GOD_PI_STALL_SECONDS: "90" },
      ),
      { timeoutSeconds: 180, maxToolCalls: 25, stallTimeoutSeconds: 45, maxRestarts: 0 },
    );
  });

  test("operatorConfigSchema parses fleet-level and repo-level budget and watchdog fields", () => {
    const cfg = parseOperatorConfig({
      max_agent_minutes: 15,
      max_tool_calls: 60,
      pi_stall_seconds: 180,
      pi_max_restarts: 2,
      repos: [{ name: "org/app", path: "/tmp/app", max_agent_minutes: 10, max_tool_calls: 30, pi_stall_seconds: 120 }],
    });
    assert.equal(cfg.max_agent_minutes, 15);
    assert.equal(cfg.max_tool_calls, 60);
    assert.equal(cfg.pi_stall_seconds, 180);
    assert.equal(cfg.pi_max_restarts, 2);
    assert.equal(cfg.repos[0]?.max_agent_minutes, 10);
    assert.equal(cfg.repos[0]?.max_tool_calls, 30);
    assert.equal(cfg.repos[0]?.pi_stall_seconds, 120);
  });
});
