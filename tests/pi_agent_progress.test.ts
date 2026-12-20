import { describe, test } from "node:test";
import assert from "node:assert/strict";

import { piAgentProgressFromRuntimeEvent } from "../coordination";

describe("pi agent progress", () => {
  test("keeps lifecycle and tool names without leaking arguments or output", () => {
    assert.deepEqual(piAgentProgressFromRuntimeEvent({ type: "agent_start" }), {
      action: "agent_started",
    });
    assert.deepEqual(
      piAgentProgressFromRuntimeEvent({ type: "tool_execution_start", toolName: "bash", args: { command: "secret" } }),
      { action: "tool_started", tool: "bash" },
    );
    assert.deepEqual(
      piAgentProgressFromRuntimeEvent({ type: "tool_execution_end", toolName: "bash", result: { isError: true, content: "secret" } }),
      { action: "tool_completed", tool: "bash", success: false },
    );
    assert.deepEqual(
      piAgentProgressFromRuntimeEvent({ type: "tool_execution_update", toolName: "bash", args: { command: "private command" }, partialResult: { content: "secret output" } }),
      { action: "tool_progress", tool: "bash", detail: "Tool output received; the command is still running." },
    );
    assert.equal(piAgentProgressFromRuntimeEvent({ type: "message_update", encrypted: "secret" }), null);
    assert.deepEqual(
      piAgentProgressFromRuntimeEvent({
        type: "message_end",
        message: {
          role: "assistant",
          provider: "rhaiis",
          model: "glm-5-3",
          stopReason: "error",
          errorMessage: "API key auth failed for provider rhaiis",
          usage: { input: 0, output: 0, totalTokens: 0, cost: { total: 0 } },
        },
      }),
      {
        action: "assistant_turn",
        provider: "rhaiis",
        model: "glm-5-3",
        input_tokens: 0,
        output_tokens: 0,
        total_tokens: 0,
        cost_usd: 0,
        error: "API key auth failed for provider rhaiis",
      },
    );
  });
});
