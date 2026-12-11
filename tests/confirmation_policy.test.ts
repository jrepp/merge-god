import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { shouldRequireConfirmation } from "../pr-loop";
import { isStaleProcessingLabel } from "../pr_state";
import { parseOperatorConfig } from "../schemas/config";

describe("tiered confirmation approval policy", () => {
  test("shouldRequireConfirmation respects interactive flag and policy tiers", () => {
    assert.equal(shouldRequireConfirmation("for-review", false, "all"), false);
    assert.equal(shouldRequireConfirmation("for-landing", false, "all"), false);

    assert.equal(shouldRequireConfirmation("for-review", true, "all"), true);
    assert.equal(shouldRequireConfirmation("for-landing", true, "all"), true);

    assert.equal(shouldRequireConfirmation("for-review", true, "landing_only"), false);
    assert.equal(shouldRequireConfirmation("for-landing", true, "landing_only"), true);

    assert.equal(shouldRequireConfirmation("for-review", true, "none"), false);
    assert.equal(shouldRequireConfirmation("for-landing", true, "none"), false);
  });

  test("operatorConfigSchema validates fleet and per-repo approval_policy", () => {
    const cfg = parseOperatorConfig({
      approval_policy: "landing_only",
      repos: [{ name: "org/app", path: "/tmp/app", approval_policy: "all" }],
    });
    assert.equal(cfg.approval_policy, "landing_only");
    assert.equal(cfg.repos[0]?.approval_policy, "all");

    assert.throws(() => parseOperatorConfig({ approval_policy: "invalid", repos: [] }));
  });

  test("isStaleProcessingLabel flags orphaned merge:processing labels past threshold only", () => {
    const now = Date.parse("2026-12-11T12:00:00.000Z");
    assert.equal(isStaleProcessingLabel("merge:processing", "2026-12-11T11:00:00.000Z", 45, now), true);
    assert.equal(isStaleProcessingLabel("merge:processing", "2026-12-11T11:40:00.000Z", 45, now), false);
    assert.equal(isStaleProcessingLabel("merge:blocked", "2026-12-11T10:00:00.000Z", 45, now), false);
    assert.equal(isStaleProcessingLabel(null, "2026-12-11T10:00:00.000Z", 45, now), false);
  });
});
