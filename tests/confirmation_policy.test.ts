import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { shouldRequireConfirmation } from "../pr-loop";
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
});
