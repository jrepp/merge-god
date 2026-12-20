import assert from "node:assert/strict";
import { test } from "node:test";
import { COORDINATOR_INTERVAL_MS, COORDINATOR_PROMPT, registerCoordinator } from "../pi/coordinator";

type API = Parameters<typeof registerCoordinator>[0];
type Dependencies = Parameters<typeof registerCoordinator>[1];
type Context = Parameters<Dependencies["isCoordinatorContext"]>[0];

function harness() {
  const handlers = new Map<string, (event: { aborted?: boolean }, ctx: Context) => void>();
  const commands = new Map<string, Parameters<API["registerCommand"]>[1]>();
  const messages: Parameters<API["sendMessage"]>[] = [];
  const entries: unknown[] = [];
  const notifications: string[] = [];
  const timers = new Set<() => void>();
  let time = 0;
  let eligible = true;
  let idle = true;
  let queued = false;
  let failSend = false;
  let footer: string | undefined;
  const ctx: Context = {
    cwd: "/project", mode: "tui", hasUI: true,
    isIdle: () => idle,
    hasPendingMessages: () => queued,
    sessionManager: { getBranch: () => entries },
    ui: {
      notify: (message) => { notifications.push(message); },
      setStatus: (_key, message) => { footer = message; },
    },
  };
  registerCoordinator({
    on(event, handler) { handlers.set(event, handler); },
    registerCommand(name, command) { commands.set(name, command); },
    appendEntry(customType, data) { entries.push({ type: "custom", customType, data }); },
    sendMessage(...args) {
      if (failSend) throw new Error("delivery failed");
      messages.push(args);
    },
  }, {
    isCoordinatorContext: () => eligible,
    now: () => time,
    schedule(callback, interval) {
      assert.equal(interval, 30 * 60 * 1000);
      timers.add(callback);
      return () => { timers.delete(callback); };
    },
  });
  return {
    ctx, entries, timers, messages, notifications,
    get footer() { return footer; },
    setEligible(value: boolean) { eligible = value; },
    setIdle(value: boolean) { idle = value; },
    setQueued(value: boolean) { queued = value; },
    setFailSend(value: boolean) { failSend = value; },
    emit(event: string, value = {}) { handlers.get(event)!(value, ctx); },
    async command(args: string) { await commands.get("mg-coordinator")!.handler(args, ctx); },
    tick() {
      time += COORDINATOR_INTERVAL_MS;
      for (const callback of [...timers]) callback();
    },
  };
}

test("coordinator starts at session start, not extension load, with a 30-minute delay", () => {
  const h = harness();
  assert.equal(h.timers.size, 0);
  h.emit("session_start");
  assert.equal(h.timers.size, 1);
  assert.equal(h.messages.length, 0);
  assert.match(h.footer!, /1970-01-01T00:30:00.000Z/);
  h.tick();
  assert.deepEqual(h.messages, [[{
    customType: "merge-god-coordinator", content: COORDINATOR_PROMPT, display: true,
  }, { triggerTurn: true, deliverAs: "followUp" }]]);
  h.tick();
  assert.equal(h.messages.length, 2);
});

test("busy and queued sessions coalesce missed intervals until final idle", () => {
  const h = harness();
  h.emit("session_start");
  h.setIdle(false);
  h.tick();
  h.tick();
  assert.equal(h.messages.length, 0);
  assert.match(h.footer!, /waiting for idle/);
  h.setIdle(true);
  h.setQueued(true);
  h.emit("agent_settled");
  assert.equal(h.messages.length, 0);
  h.setQueued(false);
  h.emit("agent_settled");
  h.emit("agent_settled");
  assert.equal(h.messages.length, 1);
});

test("abort discards an overdue check rather than restarting an interrupted run", () => {
  const h = harness();
  h.emit("session_start");
  h.setIdle(false);
  h.tick();
  h.setIdle(true);
  h.emit("agent_settled", { aborted: true });
  h.emit("agent_settled");
  assert.equal(h.messages.length, 0);
  h.tick();
  assert.equal(h.messages.length, 1);
});

test("stop cancels pending work and persists across reload; start is idempotent", async () => {
  const h = harness();
  h.emit("session_start");
  h.setIdle(false);
  h.tick();
  await h.command("stop");
  assert.equal(h.timers.size, 0);
  h.setIdle(true);
  h.emit("agent_settled");
  h.emit("session_start");
  h.tick();
  assert.equal(h.messages.length, 0);
  assert.equal(h.timers.size, 0);
  await h.command("start");
  await h.command("start");
  assert.equal(h.timers.size, 1);
  h.emit("session_start");
  assert.equal(h.timers.size, 1);
  h.tick();
  assert.equal(h.messages.length, 1);
});

test("manual checks work while stopped, and status or invalid commands never trigger work", async () => {
  const h = harness();
  h.emit("session_start");
  await h.command("stop");
  await h.command("");
  await h.command("status");
  await h.command("invalid");
  assert.equal(h.messages.length, 0);
  assert.match(h.notifications.at(-1)!, /Usage:/);
  await h.command("now");
  assert.equal(h.messages.length, 1);
  assert.equal(h.timers.size, 0);
});

test("shutdown cleans up and tree navigation restores only active-branch state", async () => {
  const h = harness();
  h.emit("session_start");
  h.emit("session_shutdown");
  assert.equal(h.timers.size, 0);
  assert.equal(h.footer, undefined);
  h.tick();
  assert.equal(h.messages.length, 0);
  h.emit("session_start");
  await h.command("stop");
  h.entries.length = 0;
  h.entries.push(null, { type: "custom", customType: "other", data: { enabled: false } });
  h.emit("session_tree");
  assert.equal(h.timers.size, 1);
});

test("ineligible worker, headless, or outside-root contexts cannot schedule or request checks", async () => {
  const h = harness();
  h.setEligible(false);
  h.emit("session_start");
  await h.command("start");
  await h.command("now");
  assert.equal(h.timers.size, 0);
  assert.equal(h.messages.length, 0);
  h.setEligible(true);
  h.emit("session_start");
  h.setEligible(false);
  h.tick();
  h.emit("agent_settled");
  assert.equal(h.messages.length, 0);
});

test("delivery errors are reported without a tight retry loop", () => {
  const h = harness();
  h.emit("session_start");
  h.setFailSend(true);
  assert.doesNotThrow(() => h.tick());
  assert.match(h.notifications.at(-1)!, /delivery failed/);
  h.setFailSend(false);
  h.emit("agent_settled");
  assert.equal(h.messages.length, 0);
  h.tick();
  assert.equal(h.messages.length, 1);
});
