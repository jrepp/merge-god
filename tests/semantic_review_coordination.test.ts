import assert from "node:assert/strict";
import { test } from "node:test";
import { CoordinationServer } from "../coordination";
import { semanticReport, recordingReviewApi } from "./helpers/semantic_review_fixture";

async function serverFixture() {
  const server = new CoordinationServer("127.0.0.1", 0, null, "/tmp/review-fixture");
  const fake = recordingReviewApi(); server.setReviewApi(fake.api);
  server.setWork({ kind: "pr", pr_number: 42, prompt: "Review the current head" });
  await server.start();
  const post = (path: string, body: unknown) => fetch(server.baseUrl + path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const readiness = async () => (await (await fetch(server.baseUrl + "/review-readiness")).json()) as { allowed: boolean; reason: string };
  return { server, fake, post, readiness };
}

test("a published blocking review ends and parks the run; subsequent success cannot overwrite it", async () => {
  const h = await serverFixture();
  try {
    assert.equal((await h.readiness()).allowed, false);
    const response = await h.post("/review", { review: semanticReport(true) });
    assert.equal(response.status, 200, await response.clone().text());
    assert.equal(h.server.getResult()?.["status"], "failure");
    assert.equal((await h.readiness()).allowed, false);
    await h.post("/result", { status: "success", semantic_review: { parked: false } });
    assert.equal(h.server.getResult()?.["status"], "failure");
    assert.equal((h.server.getResult()?.["semantic_review"] as { parked: boolean }).parked, true);
  } finally { await h.server.stop(); }
});

test("current non-blocking reviews permit the semantic gate, but become stale after a push", async () => {
  const h = await serverFixture();
  try {
    assert.equal((await h.post("/review", { review: semanticReport() })).status, 200);
    assert.equal(h.server.getResult(), null);
    assert.equal((await h.readiness()).allowed, true);
    h.fake.setHead("b".repeat(40));
    assert.equal((await h.readiness()).allowed, false);
    h.fake.setHead("a".repeat(40));
    await h.post("/result", { status: "failure", error: "CI requires follow-up" });
    const completed = await h.readiness();
    assert.equal(completed.allowed, false);
    assert.match(completed.reason, /already completed/);
  } finally { await h.server.stop(); }
});

test("new semantic approval cannot bypass an outstanding review request or an explicit park", async () => {
  const h = await serverFixture();
  try {
    await h.post("/review", { review: semanticReport() });
    h.fake.reviews.push({ id: 2, author_login: "another-reviewer", state: "CHANGES_REQUESTED", body: "Blocking contract defect", submitted_at: "2026-12-01T00:01:00Z", url: "https://example.test/review/2" });
    assert.equal((await h.readiness()).allowed, false);
    h.fake.reviews.push({ id: 3, author_login: "another-reviewer", state: "APPROVED", body: "Fix verified", submitted_at: "2026-12-01T00:02:00Z", url: "https://example.test/review/3" });
    assert.equal((await h.readiness()).allowed, true);
    h.fake.reviews.unshift({ id: 0, author_login: "another-reviewer", state: "CHANGES_REQUESTED", body: "Older draft submitted later", submitted_at: "2026-12-01T00:03:00Z", url: "https://example.test/review/0" });
    assert.equal((await h.readiness()).allowed, false);
    h.fake.reviews.shift();
    h.fake.setParked(true);
    const parked = await h.readiness();
    assert.equal(parked.allowed, false);
    assert.match(parked.reason, /explicitly unpark/);
    h.fake.setParked(false);
    assert.equal((await h.readiness()).allowed, true);
  } finally { await h.server.stop(); }
});

test("publication in progress invalidates old approval and cannot race merge or completion", async () => {
  const h = await serverFixture();
  let release = () => {};
  let pending: Promise<Response> | null = null;
  try {
    await h.post("/review", { review: semanticReport() });
    assert.equal((await h.readiness()).allowed, true);
    let started = () => {};
    const startedPromise = new Promise<void>((resolve) => { started = resolve; });
    const hold = new Promise<void>((resolve) => { release = resolve; });
    const create = h.fake.api.createReview;
    h.fake.api.createReview = async (number, input) => { started(); await hold; return create(number, input); };
    pending = h.post("/review", { review: semanticReport(true) });
    await startedPromise;
    const readiness = await h.readiness();
    assert.equal(readiness.allowed, false);
    assert.match(readiness.reason, /publication is in progress/);
    assert.equal((await h.post("/result", { status: "success" })).status, 409);
    assert.equal(h.server.getResult(), null);
    release();
    assert.equal((await pending).status, 200);
    assert.equal(h.server.getResult()?.["status"], "failure");
  } finally { release(); await pending?.catch(() => {}); await h.server.stop(); }
});

test("a failed replacement review cannot reuse the previous review's merge permission", async () => {
  const h = await serverFixture();
  try {
    await h.post("/review", { review: semanticReport() });
    assert.equal((await h.readiness()).allowed, true);
    h.fake.failNextComment();
    assert.equal((await h.post("/review", { review: semanticReport(true) })).status, 400);
    assert.equal((await h.readiness()).allowed, false);
  } finally { await h.server.stop(); }
});

test("a fabricated review receipt in mg_complete cannot manufacture a park or review readiness", async () => {
  const h = await serverFixture();
  try {
    await h.post("/result", { status: "failure", semantic_review: { parked: true, report: semanticReport(true) } });
    assert.equal(h.server.getResult()?.["semantic_review"], undefined);
    assert.equal((await h.readiness()).allowed, false);
  } finally { await h.server.stop(); }
});

test("invalid reviews and failed publication cannot park or terminate the agent", async () => {
  const h = await serverFixture();
  try {
    assert.equal((await h.post("/review", { review: { verdict: "changes_requested" } })).status, 400);
    h.fake.failNextComment();
    assert.equal((await h.post("/review", { review: semanticReport(true) })).status, 400);
    assert.equal(h.server.getResult(), null);
    assert.ok(!h.fake.calls.includes("park"));
  } finally { await h.server.stop(); }
});

test("standard gh merge commands fail closed when current semantic review readiness is unavailable", async () => {
  const extensionPath = new URL("../pi/extensions/merge-god/index.ts", import.meta.url).href;
  const { createMergeGodPiExtension } = await import(extensionPath);
  const handlers = new Map<string, (event: unknown) => Promise<unknown>>();
  let allowed = false;
  let offline = false;
  createMergeGodPiExtension({
    client: { async request() { if (offline) throw new Error("offline"); return { ok: true, status: 200, data: { allowed, reason: "Publish a current review" } }; } },
    randomId: () => "test", now: () => new Date(), traceContext: () => ({}), traceparent: () => null,
  })({ registerTool() {}, on(event: string, handler: (event: unknown) => Promise<unknown>) { handlers.set(event, handler); } });
  const guard = handlers.get("tool_call")!;
  const merge = { toolName: "bash", input: { command: "GH_HOST=example.test gh pr merge 42 --squash" } };
  assert.equal((await guard(merge) as { block: boolean }).block, true);
  allowed = true;
  assert.equal(await guard(merge), undefined);
  const track = handlers.get("message_end")!;
  await track({ message: { role: "assistant", content: [
    { type: "toolCall", name: "bash", arguments: merge.input },
    { type: "toolCall", name: "mg_activity", arguments: { action: "review" } },
  ] } });
  assert.equal((await guard(merge) as { block: boolean }).block, true);
  await track({ message: { role: "assistant", content: [{ type: "toolCall", name: "bash", arguments: merge.input }] } });
  assert.equal(await guard(merge), undefined);
  offline = true;
  assert.equal((await guard(merge) as { block: boolean }).block, true);
  assert.equal(await guard({ toolName: "bash", input: { command: "go test ./..." } }), undefined);
});
