import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { test } from "node:test";

type Request = { request_id: string; details: { index: number } };

async function probe(mode: "sequential" | "timeout" | "eof") {
  const moduleUrl = new URL("../pr-loop.ts", import.meta.url).href;
  const script = `
const { requestConfirmationOutcome } = await import(${JSON.stringify(moduleUrl)});
const mode = ${JSON.stringify(mode)};
for (let index = 0; index < (mode === "sequential" ? 2 : 1); index++) {
  const outcome = await requestConfirmationOutcome("test", "Synthetic local confirmation", null, { index }, mode === "timeout" ? 0.1 : 10);
  console.log(JSON.stringify({ event: "probe-outcome", outcome }));
}
console.log("probe-done");
`;
  const child = spawn(process.execPath, ["--import", "tsx", "--input-type=module", "-e", script], {
    cwd: process.cwd(), env: { ...process.env, MERGE_GOD_DRY_RUN: "0" }, stdio: ["pipe", "pipe", "pipe"],
  });
  return await new Promise<{ outcomes: string[]; staleIgnored: boolean }>((resolve, reject) => {
    const outcomes: string[] = [];
    let buffer = "";
    let stderr = "";
    let firstId = "";
    let staleIgnored = false;
    let settled = false;
    let exitDeadline: ReturnType<typeof setTimeout> | null = null;
    const fail = (error: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(startupDeadline);
      if (exitDeadline) clearTimeout(exitDeadline);
      child.kill("SIGKILL"); child.stdin.destroy(); reject(error);
    };
    const startupDeadline = setTimeout(() => fail(new Error("Confirmation lifecycle probe exceeded its setup deadline")), 30_000);
    child.stdout.on("data", (chunk: Buffer) => {
      buffer += chunk.toString();
      for (;;) {
        const newline = buffer.indexOf("\n");
        if (newline < 0) break;
        const line = buffer.slice(0, newline); buffer = buffer.slice(newline + 1);
        if (line === "probe-done") {
          clearTimeout(startupDeadline);
          exitDeadline = setTimeout(() => fail(new Error("Finished confirmation left the bounded child alive on its open stdin pipe")), 5000);
          continue;
        }
        let event: { event?: string; data?: Request; outcome?: string };
        try { event = JSON.parse(line); } catch { continue; }
        if (event.event === "probe-outcome") outcomes.push(event.outcome!);
        if (event.event === "confirmation_stale_ignored") staleIgnored = true;
        if (event.event !== "request_confirmation" || !event.data) continue;
        if (mode === "eof") { child.stdin.end(); continue; }
        if (mode !== "sequential") continue;
        if (event.data.details.index === 0) {
          firstId = event.data.request_id;
          child.stdin.write(JSON.stringify({ request_id: firstId, approved: true }) + "\n");
        } else {
          child.stdin.write(JSON.stringify({ request_id: firstId, approved: true }) + "\n");
          child.stdin.write(JSON.stringify({ request_id: event.data.request_id, approved: false }) + "\n");
        }
      }
    });
    child.stderr.on("data", (chunk: Buffer) => { stderr += chunk.toString(); });
    child.on("error", fail);
    child.on("close", (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(startupDeadline); if (exitDeadline) clearTimeout(exitDeadline);
      child.stdin.destroy();
      if (code !== 0) reject(new Error(`Probe exited ${code}: ${stderr}`)); else resolve({ outcomes, staleIgnored });
    });
  });
}

test("sequential confirmations preserve request IDs and release stdin after the bounded work ends", async () => {
  const result = await probe("sequential");
  assert.deepEqual(result.outcomes, ["approved", "declined"]);
  assert.equal(result.staleIgnored, true);
});

test("confirmation timeout releases the open dashboard input pipe", async () => {
  assert.deepEqual((await probe("timeout")).outcomes, ["timed_out"]);
});

test("confirmation EOF declines immediately instead of waiting for the approval deadline", async () => {
  assert.deepEqual((await probe("eof")).outcomes, ["declined"]);
});
