import assert from "node:assert/strict";
import { test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { DeliveryBoard, deliveryEntries } from "../src/components/DeliveryBoard";
import { SanctumOverviewPage } from "../src/components/SanctumOverviewPage";
import { deliveryFixture, deliveryRepo, fixtureTime } from "./delivery-fixtures";

const render = (mode: Parameters<typeof deliveryFixture>[0], live = true) => renderToStaticMarkup(
  <DeliveryBoard repos={deliveryFixture(mode).repos} nowMs={fixtureTime.getTime()} live={live} onInspect={() => {}} />,
);

test("the forge leads the overview and separates historical run reports from verified landings", () => {
  const snapshot = deliveryFixture();
  snapshot.fleet.successes = 123;
  const html = renderToStaticMarkup(<SanctumOverviewPage snapshot={snapshot} nowMs={fixtureTime.getTime()} onNavigate={() => {}} />);
  assert.ok(html.indexOf("The forge") < html.indexOf("Covenant fleet"));
  assert.match(html, /Remediating locally/);
  assert.match(html, /Checking \/ waiting for CI/);
  assert.match(html, /Legacy run reports are not verified landings/);
  assert.match(html, /No new push verified/);
  assert.match(html, /Published changes verified · not merged/);
  assert.match(html, /aria-current="step"/);
});

test("blocked and preserved work stay visible even when no agent is running", () => {
  const html = render("blocked");
  assert.match(html, /Independent reviewer approval is required/);
  assert.match(html, /Work preserved · not landed/);
  assert.match(html, /Recovery copy retained/);
  assert.match(html, /Full evidence \/ blocker/);
  assert.match(html, /Recorded outcome/);
});

test("changes requested remains an explicit park with a link to blocking feedback", () => {
  const repo = deliveryRepo("changes_requested");
  repo.delivery!.review_url = "https://example.test/owner/repo/pull/42#pullrequestreview-1";
  repo.delivery!.detail = "Blocking findings published. Address changes and obtain explicit re-review/unpark.";
  const html = renderToStaticMarkup(<DeliveryBoard repos={[repo]} nowMs={fixtureTime.getTime()} onInspect={() => {}} />);
  assert.match(html, /Changes requested · parked/);
  assert.match(html, /Blocking review published/);
  assert.match(html, /Read blocking review/);
  assert.doesNotMatch(html, /aria-current="step"/);
  assert.doesNotMatch(html, /data-phase="merged"/);
});

test("only verified merge evidence gets the merged treatment", () => {
  const repo = deliveryRepo("merged");
  repo.delivery!.merge_verified = false;
  const html = renderToStaticMarkup(<DeliveryBoard repos={[repo]} nowMs={fixtureTime.getTime()} onInspect={() => {}} />);
  assert.doesNotMatch(html, /data-phase="merged"/);
  assert.match(html, /Attempting landing/);
  assert.match(render("merged"), /data-phase="merged"/);
});

test("idle and paused views remain explicit without implying agents stopped", () => {
  assert.match(render("idle"), /The forge stands ready/);
  assert.match(render("idle"), /running process alone is not a landing/);
  assert.match(render("active", false), /Updates not live · last received evidence/);
});

test("a draining pool distinguishes paused dispatch from agents still working", () => {
  const html = renderToStaticMarkup(<DeliveryBoard repos={deliveryFixture().repos}
    workers={{ target_workers: 0, active_workers: 2, max_workers: 4, state: "parked", parked_reason: "Graceful upgrade" }}
    nowMs={fixtureTime.getTime()} onInspect={() => {}} />);
  assert.match(html, /Dispatch paused/);
  assert.match(html, /2 active worker\(s\) finishing current work/);
  assert.match(html, /Graceful upgrade/);
});

test("the same PR is counted once using its latest evidence", () => {
  const repo = deliveryRepo("merged");
  repo.delivery_history = [{ ...repo.delivery! }, { ...repo.delivery!, updated_at: "2026-11-30T00:00:00Z" }];
  assert.equal(deliveryEntries([repo]).length, 1);
});

test("pre-PR issue implementation is labeled as an issue, not a landed PR", () => {
  const repo = deliveryRepo("fixing");
  repo.delivery!.target_kind = "issue";
  repo.processing_issue = { number: repo.delivery!.pr_number, title: "Repair main CI", started_at: fixtureTime.toISOString() };
  repo.processing_pr = null;
  const html = renderToStaticMarkup(<DeliveryBoard repos={[repo]} nowMs={fixtureTime.getTime()} onInspect={() => {}} />);
  assert.match(html, /Issue #42/);
  assert.match(html, /Inspect evidence for example\/validation-service-42 issue #42/);
  assert.match(html, /No new push verified/);
  assert.doesNotMatch(html, /data-phase="merged"/);
});

test("a newer unknown delivery state does not crash the overview or manufacture a verdict", () => {
  const repo = deliveryRepo("fixing");
  Object.assign(repo.delivery!, { phase: "future-state" });
  const html = renderToStaticMarkup(<DeliveryBoard repos={[repo]} nowMs={fixtureTime.getTime()} onInspect={() => {}} />);
  assert.match(html, /Delivery state unavailable · inspect evidence/);
  assert.doesNotMatch(html, /data-phase="merged"/);
});

test("older snapshots show missing evidence rather than invented publication", () => {
  const repo = deliveryRepo("fixing");
  delete repo.delivery;
  const html = renderToStaticMarkup(<DeliveryBoard repos={[repo]} nowMs={fixtureTime.getTime()} onInspect={() => {}} />);
  assert.match(html, /Detailed work evidence is not available/);
  assert.match(html, /No new push verified/);
  assert.match(html, /—/);
});
