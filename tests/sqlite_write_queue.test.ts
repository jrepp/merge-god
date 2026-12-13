import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, test } from "node:test";

import { AppStore } from "../app_store";
import {
  isSqliteBusyError,
  SerializedSqliteWriteQueue,
  type SqliteExecHandle,
} from "../sqlite_write_queue";

describe("SerializedSqliteWriteQueue", () => {
  test("serializes concurrent async writers FIFO inside BEGIN IMMEDIATE transactions", async () => {
    const sqlLog: string[] = [];
    const fakeDb: SqliteExecHandle = {
      exec(sql: string) {
        sqlLog.push(sql);
      },
    };
    const queue = new SerializedSqliteWriteQueue(fakeDb);
    const order: number[] = [];

    const results = await Promise.all([
      queue.enqueue(() => {
        order.push(1);
        return "a";
      }, { label: "first" }),
      queue.enqueue(() => {
        order.push(2);
        return "b";
      }, { label: "second" }),
      queue.enqueue(() => {
        order.push(3);
        return "c";
      }, { label: "third" }),
    ]);

    await queue.drain();
    assert.deepEqual(results, ["a", "b", "c"]);
    assert.deepEqual(order, [1, 2, 3]);
    assert.deepEqual(sqlLog, [
      "BEGIN IMMEDIATE",
      "COMMIT",
      "BEGIN IMMEDIATE",
      "COMMIT",
      "BEGIN IMMEDIATE",
      "COMMIT",
    ]);
    const stats = queue.getStats();
    assert.equal(stats.completed, 3);
    assert.equal(stats.failed, 0);
    assert.equal(stats.retries, 0);
    assert.equal(stats.queued, 0);
    assert.equal(stats.max_depth, 3);
  });

  test("rolls back failing transactions and continues serving subsequent writers", async () => {
    const sqlLog: string[] = [];
    const fakeDb: SqliteExecHandle = {
      exec(sql: string) {
        sqlLog.push(sql);
      },
    };
    const queue = new SerializedSqliteWriteQueue(fakeDb);

    await assert.rejects(
      () =>
        queue.enqueue(() => {
          throw new Error("boom");
        }),
      /boom/,
    );
    const ok = await queue.enqueue(() => 42);
    assert.equal(ok, 42);
    assert.deepEqual(sqlLog, ["BEGIN IMMEDIATE", "ROLLBACK", "BEGIN IMMEDIATE", "COMMIT"]);
    assert.equal(queue.getStats().failed, 1);
    assert.equal(queue.getStats().completed, 1);
    assert.equal(queue.getStats().last_error, "boom");
  });

  test("retries transient SQLITE_BUSY errors with backoff and tracks retry telemetry", async () => {
    let attempts = 0;
    const fakeDb: SqliteExecHandle = {
      exec(sql: string) {
        if (sql === "BEGIN IMMEDIATE" && attempts < 2) {
          attempts += 1;
          throw new Error("SQLITE_BUSY: database is locked");
        }
      },
    };
    const queue = new SerializedSqliteWriteQueue(fakeDb);

    assert.equal(isSqliteBusyError(new Error("database is locked")), true);
    assert.equal(isSqliteBusyError(new Error("constraint violation")), false);

    const val = await queue.enqueue(() => "recovered", {
      maxRetries: 4,
      baseBackoffMs: 1,
      maxBackoffMs: 5,
    });
    assert.equal(val, "recovered");
    assert.equal(queue.getStats().retries, 2);
    assert.equal(queue.getStats().completed, 1);
    assert.equal(queue.getStats().failed, 0);
  });

  test("supports nested runSync savepoints without breaking outer transaction", () => {
    const sqlLog: string[] = [];
    const fakeDb: SqliteExecHandle = {
      exec(sql: string) {
        sqlLog.push(sql);
      },
    };
    const queue = new SerializedSqliteWriteQueue(fakeDb);

    const out = queue.runSync(() => {
      assert.throws(() => {
        queue.runSync(() => {
          throw new Error("inner fail");
        });
      }, /inner fail/);
      return queue.runSync(() => "inner ok");
    });

    assert.equal(out, "inner ok");
    assert.equal(sqlLog[0], "BEGIN IMMEDIATE");
    assert.ok(sqlLog.some((s) => s.startsWith("SAVEPOINT mg_sp_")));
    assert.ok(sqlLog.some((s) => s.startsWith("ROLLBACK TO SAVEPOINT mg_sp_")));
    assert.equal(sqlLog[sqlLog.length - 1], "COMMIT");
  });

  test("AppStore.enqueueWrite serializes real SQLite mutations and reports queue stats", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "mg-write-queue-"));
    const dbPath = path.join(dir, "state.db");
    const store = new AppStore(dbPath);
    try {
      await Promise.all(
        Array.from({ length: 10 }, (_, idx) =>
          store.enqueueWrite((db) => {
            db.prepare(
              `INSERT INTO notifications (repo_name, title, message, priority, tags, channel, delivered, created_at)
               VALUES (?, ?, ?, 'default', '[]', 'ntfy', 1, ?)`,
            ).run("repo-a", `Alert ${idx}`, `Body ${idx}`, new Date().toISOString());
          }, { label: `insert-${idx}` }),
        ),
      );
      await store.writeQueue.drain();
      assert.equal(store.listNotifications({ limit: 20 }).length, 10);
      const stats = store.getWriteQueueStats();
      assert.ok(stats.completed >= 10);
      assert.equal(stats.failed, 0);
      assert.equal(stats.queued, 0);
    } finally {
      store.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
