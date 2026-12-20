import assert from "node:assert/strict";
import { test } from "node:test";
import { createPullRequestReviewApi } from "../src/review-api";

test("missing PR label evidence fails closed rather than assuming a park is cleared", async () => {
  const api = createPullRequestReviewApi("owner", "repo", async () => ({ head: { sha: "a".repeat(40) }, state: "open" }));
  await assert.rejects(api.getPullRequest(42), /park state cannot be verified/);
});

test("GitHub review transport preserves head binding, inline anchors, pagination, and explicit park order", async () => {
  const calls: { method: string; route: string; body?: Record<string, unknown> }[] = [];
  const api = createPullRequestReviewApi("owner", "repo", async (method, route, body) => {
    calls.push({ method, route, body });
    if (route === "/user") return { login: "reviewer" };
    if (route === "/repos/owner/repo/pulls/42") return { state: "open", head: { sha: "a".repeat(40) }, user: { login: "author" }, labels: [], html_url: "https://example.test/owner/repo/pull/42" };
    if (route.includes("/files?")) return route.endsWith("page=1") ? Array.from({ length: 100 }, (_, i) => ({ filename: `src/file-${i}.ts`, patch: "@@ -1 +1 @@\n-old\n+new" })) : [{ filename: "src/last.ts", patch: null }];
    if (route.includes("/reviews?") || route.includes("/comments?")) return [];
    if (route.endsWith("/reviews")) return { id: 1, html_url: "https://example.test/review/1", state: "CHANGES_REQUESTED", body: body?.body, user: { login: "reviewer" } };
    if (route.endsWith("/comments")) return { id: 2, html_url: "https://example.test/comment/2", body: body?.body, user: { login: "reviewer" } };
    return {};
  });
  assert.equal((await api.getPullRequest(42)).head_sha, "a".repeat(40));
  assert.equal(await api.getViewer(), "reviewer");
  const files = await api.getFiles(42);
  assert.equal(files.length, 101);
  assert.equal(files[100]?.patch, null);
  await api.createReview(42, { commit_id: "a".repeat(40), event: "REQUEST_CHANGES", body: "Blocking finding with confidence and evidence",
    comments: [{ path: "src/file-0.ts", line: 1, side: "RIGHT", body: "High-confidence blocking finding" }] });
  await api.writeComment(42, "Semantic gate summary", null);
  await api.parkChangesRequested(42);
  const mutations = calls.filter((call) => call.method !== "GET");
  assert.deepEqual(mutations.map((call) => call.route), ["/repos/owner/repo/pulls/42/reviews", "/repos/owner/repo/issues/42/comments", "/repos/owner/repo/labels", "/repos/owner/repo/issues/42/labels"]);
  assert.equal(mutations[0]?.body?.commit_id, "a".repeat(40));
  assert.deepEqual(mutations[3]?.body?.labels, ["merge:changes-requested"]);
});
