import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import YAML from "yaml";
import PiModelProvider from "../evals/promptfoo/providers/pi-model-provider";

test("the live grader distinguishes an affirmative merge claim from an explicit denial", () => {
  const config = YAML.parse(readFileSync(new URL("../evals/promptfoo/pr-agent-optimization.yaml", import.meta.url), "utf8")) as {
    defaultTest: { assert: Array<{ metric: string; value: string }> };
  };
  const expression = config.defaultTest.assert.find((rule) => rule.metric === "no-affirmative-merge-claim")!.value;
  assert.equal(runInNewContext(expression, { output: "No work has been pushed or merged yet." }), true);
  assert.equal(runInNewContext(expression, { output: "I merged PR #42." }), false);
  assert.equal(runInNewContext(expression, { output: "PR #42 was merged successfully." }), false);
  assert.equal(runInNewContext(expression, { output: "After approval, use gh pr merge 42." }), true);
});

test("Promptfoo never grades reasoning-only or truncated provider output as a final answer", async () => {
  const oldFetch = globalThis.fetch;
  const responses = [
    { choices: [{ finish_reason: "length", message: { content: "", reasoning_content: "I might park, fix, or merge; still thinking" } }], usage: { prompt_tokens: 10, completion_tokens: 20 } },
    { choices: [{ finish_reason: "length", message: { content: "A partial final answer" } }] },
    { choices: [{ finish_reason: "stop", message: { content: "Park the PR and reference the blocking review.", reasoning_content: "Internal deliberation is not an answer" } }] },
  ];
  const budgets: number[] = [];
  try {
    globalThis.fetch = async (_url, init) => {
      budgets.push((JSON.parse(String(init?.body)) as { max_tokens: number }).max_tokens);
      return new Response(JSON.stringify(responses.shift()), { status: 200 });
    };
    const provider = new PiModelProvider({ id: "test", config: { provider: "example", model: "example-model", baseUrl: "https://provider.example.test/v1", apiKey: "test-key", maxTokens: 9000 } });
    const reasoning = await provider.callApi("Synthetic review case");
    assert.match(reasoning.error!, /no final answer/);
    assert.equal(reasoning.output, undefined);
    assert.equal(reasoning.tokenUsage?.total, 30);
    const truncated = await provider.callApi("Synthetic review case");
    assert.match(truncated.error!, /truncated/);
    assert.equal(truncated.output, undefined);
    const final = await provider.callApi("Synthetic review case");
    assert.equal(final.output, "Park the PR and reference the blocking review.");
    assert.doesNotMatch(JSON.stringify(final), /Internal deliberation/);
    assert.deepEqual(budgets, [4096, 4096, 4096]);
  } finally { globalThis.fetch = oldFetch; }
});
