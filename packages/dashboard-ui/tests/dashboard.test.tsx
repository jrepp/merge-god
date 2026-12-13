import assert from "node:assert/strict";
import { test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { buildDashboardSnapshot } from "../../../dashboard_projections";
import { DecreesPage } from "../src/components/DecreesPage";
import { SanctumOverviewPage } from "../src/components/SanctumOverviewPage";
import { StatusBadge } from "../src/components/StatusBadge";
import { buildPath, parseRoute } from "../src/hooks/useRoute";

const now = new Date("2026-12-01T00:00:00Z");

test("an empty dashboard gives setup instructions and does not claim complete readiness", () => {
  const snapshot = buildDashboardSnapshot(now, []);
  const html = renderToStaticMarkup(
    <SanctumOverviewPage snapshot={snapshot} nowMs={now.getTime()} onNavigate={() => {}} />,
  );
  assert.match(html, /Enable a repository in config.yaml/);
  assert.match(html, /No completed runs yet/);
  assert.doesNotMatch(html, /100%/);
  assert.match(html, /Readiness unavailable/);
  assert.match(html, /Sanctum still/);
});

test("the astrolabe reflects real readiness and only animates live work", () => {
  const snapshot = buildDashboardSnapshot(now, []);
  Object.assign(snapshot.fleet, { total_repos: 4, active_agents: 1, readiness: 75, successes: 3 });
  const render = (live: boolean) => renderToStaticMarkup(
    <SanctumOverviewPage live={live} snapshot={snapshot} nowMs={now.getTime()} onNavigate={() => {}} />,
  );
  const active = render(true);
  assert.match(active, /Inspect repositories · Readiness 75%/);
  assert.match(active, /stroke-dasharray="75 100"/);
  assert.match(active, /data-active="true"/);
  assert.match(active, /Ritual active/);
  assert.doesNotMatch(active, /success-flare/);
  const paused = render(false);
  assert.match(paused, /data-active="false"/);
  assert.match(paused, /Awaiting updates/);
  snapshot.fleet.readiness = 0;
  assert.match(render(true), /Readiness 0%/);
});

test("the overview previews the first five repositories and keeps the full queue accessible", () => {
  const snapshot = buildDashboardSnapshot(now, []);
  snapshot.fleet.total_repos = 6;
  snapshot.priority_work = Array.from({ length: 6 }, (_, index) => ({
    repo_name: `repo-${index}`, status_key: "idle", work: "r2/l1", pr: "3 queued",
    last_update: now.toISOString(), signal: "Waiting", score: 30, is_problem: false, queued: 3,
  }));
  const html = renderToStaticMarkup(
    <SanctumOverviewPage snapshot={snapshot} nowMs={now.getTime()} onNavigate={() => {}} />,
  );
  assert.match(html, /repo-4/);
  assert.doesNotMatch(html, /repo-5/);
  assert.match(html, /2 review · 1 landing/);
  assert.match(html, /View full queue/);
});

test("repository states have distinct silhouettes and keep their readable labels", () => {
  const paths = new Set<string>();
  for (const key of ["running", "processing", "scanning", "starting", "crashed", "error", "stopped", "disabled", "idle"]) {
    const html = renderToStaticMarkup(<StatusBadge statusKey={key} />);
    const path = html.match(/<path d="([^"]+)"/)?.[1];
    assert.ok(path && !paths.has(path), key);
    paths.add(path);
    assert.match(html, /aria-hidden="true"/);
    assert.ok(html.includes(key[0]!.toUpperCase() + key.slice(1)));
  }
  const custom = renderToStaticMarkup(<StatusBadge statusKey="other" label="Waiting for a worker" />);
  assert.match(custom, /Waiting for a worker/);
});

test("approval requests name the repository, PR, action and both decisions", () => {
  const request = {
    repo_name: "org/example", pr_number: 42, action_type: "merge_pr",
    description: "Merge into main", details: {}, requested_at: now.toISOString(),
  };
  const html = renderToStaticMarkup(<DecreesPage confirmations={[request]} onConfirm={async () => {}} />);
  assert.match(html, /org\/example/);
  assert.match(html, /Merge PR #42/);
  assert.match(html, /Merge into main/);
  assert.match(html, />Approve</);
  assert.match(html, />Reject</);
});

test("repository and agent links preserve existing deep links", () => {
  for (const page of ["vaults", "acolytes"] as const) {
    const path = buildPath(page, "org/example");
    assert.equal(path, `/${page}/org%2Fexample`);
    assert.deepEqual(parseRoute(path), { page, repoName: "org/example" });
  }
});
