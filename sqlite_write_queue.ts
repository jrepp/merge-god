/**
 * Dedicated transactional write queue for SQLite writers.
 *
 * Provides a clean contract (`SqliteWriteQueue<TDb>`) that:
 *   1. Serializes async writers FIFO through a single writer lane.
 *   2. Wraps every write in `BEGIN IMMEDIATE` / `COMMIT` (or nested `SAVEPOINT`
 *      when invoked re-entrantly inside an active transaction) with automatic
 *      `ROLLBACK` on failure.
 *   3. Retries transient `SQLITE_BUSY` / `SQLITE_LOCKED` / `database is locked`
 *      errors with bounded jittered backoff.
 *   4. Exposes live queue telemetry (`getStats()`) and graceful `drain()`.
 */

export interface SqliteExecHandle {
  exec(sql: string): void;
}

export interface WriteTxOptions {
  /** Short operation label for diagnostics and metrics. */
  label?: string;
  /** Maximum retry attempts on transient SQLITE_BUSY / locked errors (default: 5). */
  maxRetries?: number;
  /** Initial retry backoff in milliseconds (default: 20). */
  baseBackoffMs?: number;
  /** Upper bound for retry backoff in milliseconds (default: 500). */
  maxBackoffMs?: number;
  /** Use BEGIN IMMEDIATE (default: true). */
  immediate?: boolean;
}

export interface WriteQueueStats {
  queued: number;
  in_flight: number;
  completed: number;
  retries: number;
  failed: number;
  max_depth: number;
  avg_wait_ms: number;
  avg_exec_ms: number;
  last_error: string | null;
}

/** Clean writer contract consumed by stores and services that mutate SQLite. */
export interface SqliteWriteQueue<TDb extends SqliteExecHandle = SqliteExecHandle> {
  /** Enqueue a transactional write onto the serialized FIFO writer lane. */
  enqueue<T>(fn: (db: TDb) => T, opts?: WriteTxOptions): Promise<T>;
  /** Execute a synchronous transactional write with nested savepoint + busy retry support. */
  runSync<T>(fn: (db: TDb) => T, opts?: WriteTxOptions): T;
  /** Wait until all currently enqueued async writes have completed. */
  drain(): Promise<void>;
  /** Snapshot of queue depth, retries, failures, and latency. */
  getStats(): WriteQueueStats;
}

const DEFAULT_MAX_RETRIES = 5;
const DEFAULT_BASE_BACKOFF_MS = 20;
const DEFAULT_MAX_BACKOFF_MS = 500;

/** Returns true when an error represents a transient SQLite lock/busy condition. */
export function isSqliteBusyError(err: unknown): boolean {
  if (!err) return false;
  const code = typeof err === "object" && "errstr" in err
    ? String((err as { errstr?: unknown }).errstr ?? "")
    : typeof err === "object" && "code" in err
      ? String((err as { code?: unknown }).code ?? "")
      : "";
  const message = err instanceof Error ? err.message : String(err);
  const combined = `${code} ${message}`.toLowerCase();
  return (
    combined.includes("sqlite_busy") ||
    combined.includes("sqlite_locked") ||
    combined.includes("database is locked") ||
    combined.includes("database table is locked")
  );
}

function computeBackoffMs(attempt: number, baseMs: number, maxMs: number): number {
  const exp = Math.min(maxMs, baseMs * Math.pow(2, attempt));
  const jitter = Math.floor(Math.random() * Math.max(1, Math.floor(exp * 0.25)));
  return Math.min(maxMs, exp + jitter);
}

function sleepSync(ms: number): void {
  if (ms <= 0) return;
  const sab = new SharedArrayBuffer(4);
  const view = new Int32Array(sab);
  Atomics.wait(view, 0, 0, ms);
}

function sleepAsync(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

interface PendingTask<TDb extends SqliteExecHandle> {
  enqueuedAt: number;
  opts: WriteTxOptions;
  run: (db: TDb) => unknown;
  resolve: (value: unknown) => void;
  reject: (err: unknown) => void;
}

/**
 * Single-lane transactional write queue bound to a SQLite database handle.
 */
export class SerializedSqliteWriteQueue<TDb extends SqliteExecHandle = SqliteExecHandle>
  implements SqliteWriteQueue<TDb>
{
  private readonly db: TDb;
  private readonly queue: PendingTask<TDb>[] = [];
  private processing = false;
  private txDepth = 0;
  private savepointSeq = 0;

  private completed = 0;
  private retries = 0;
  private failed = 0;
  private maxDepth = 0;
  private totalWaitMs = 0;
  private totalExecMs = 0;
  private lastError: string | null = null;
  private drainWaiters: Array<() => void> = [];

  constructor(db: TDb) {
    this.db = db;
  }

  enqueue<T>(fn: (db: TDb) => T, opts: WriteTxOptions = {}): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      this.queue.push({
        enqueuedAt: Date.now(),
        opts,
        run: fn as (db: TDb) => unknown,
        resolve: resolve as (value: unknown) => void,
        reject,
      });
      if (this.queue.length > this.maxDepth) {
        this.maxDepth = this.queue.length;
      }
      if (!this.processing) {
        this.processing = true;
        queueMicrotask(() => {
          void this.pump();
        });
      }
    });
  }

  runSync<T>(fn: (db: TDb) => T, opts: WriteTxOptions = {}): T {
    const maxRetries = opts.maxRetries ?? DEFAULT_MAX_RETRIES;
    const baseBackoffMs = opts.baseBackoffMs ?? DEFAULT_BASE_BACKOFF_MS;
    const maxBackoffMs = opts.maxBackoffMs ?? DEFAULT_MAX_BACKOFF_MS;
    const beginSql = opts.immediate === false ? "BEGIN" : "BEGIN IMMEDIATE";

    const startedAt = Date.now();
    for (let attempt = 0; ; attempt++) {
      try {
        const result = this.executeInTransaction(fn, beginSql);
        this.completed += 1;
        this.totalExecMs += Date.now() - startedAt;
        return result;
      } catch (err) {
        if (this.txDepth === 0 && isSqliteBusyError(err) && attempt < maxRetries) {
          this.retries += 1;
          sleepSync(computeBackoffMs(attempt, baseBackoffMs, maxBackoffMs));
          continue;
        }
        this.failed += 1;
        this.lastError = err instanceof Error ? err.message : String(err);
        throw err;
      }
    }
  }

  drain(): Promise<void> {
    if (!this.processing && this.queue.length === 0) {
      return Promise.resolve();
    }
    return new Promise<void>((resolve) => {
      this.drainWaiters.push(resolve);
    });
  }

  getStats(): WriteQueueStats {
    const done = this.completed;
    return {
      queued: this.queue.length,
      in_flight: this.processing ? 1 : 0,
      completed: this.completed,
      retries: this.retries,
      failed: this.failed,
      max_depth: this.maxDepth,
      avg_wait_ms: done > 0 ? Math.round((this.totalWaitMs / done) * 10) / 10 : 0,
      avg_exec_ms: done > 0 ? Math.round((this.totalExecMs / done) * 10) / 10 : 0,
      last_error: this.lastError,
    };
  }

  private executeInTransaction<T>(fn: (db: TDb) => T, beginSql: string): T {
    if (this.txDepth > 0) {
      const sp = `mg_sp_${++this.savepointSeq}`;
      this.db.exec(`SAVEPOINT ${sp}`);
      this.txDepth += 1;
      try {
        const value = fn(this.db);
        this.db.exec(`RELEASE SAVEPOINT ${sp}`);
        return value;
      } catch (err) {
        try {
          this.db.exec(`ROLLBACK TO SAVEPOINT ${sp}`);
          this.db.exec(`RELEASE SAVEPOINT ${sp}`);
        } catch {
          // ignore secondary rollback failure
        }
        throw err;
      } finally {
        this.txDepth -= 1;
      }
    }

    this.db.exec(beginSql);
    this.txDepth = 1;
    try {
      const value = fn(this.db);
      this.db.exec("COMMIT");
      return value;
    } catch (err) {
      try {
        this.db.exec("ROLLBACK");
      } catch {
        // ignore secondary rollback failure
      }
      throw err;
    } finally {
      this.txDepth = 0;
    }
  }

  private async pump(): Promise<void> {
    try {
      while (this.queue.length > 0) {
        const task = this.queue.shift()!;
        const waitMs = Date.now() - task.enqueuedAt;
        this.totalWaitMs += waitMs;

        const maxRetries = task.opts.maxRetries ?? DEFAULT_MAX_RETRIES;
        const baseBackoffMs = task.opts.baseBackoffMs ?? DEFAULT_BASE_BACKOFF_MS;
        const maxBackoffMs = task.opts.maxBackoffMs ?? DEFAULT_MAX_BACKOFF_MS;
        const beginSql = task.opts.immediate === false ? "BEGIN" : "BEGIN IMMEDIATE";

        const execStartedAt = Date.now();
        let settled = false;
        for (let attempt = 0; !settled; attempt++) {
          try {
            const value = this.executeInTransaction(task.run, beginSql);
            this.completed += 1;
            this.totalExecMs += Date.now() - execStartedAt;
            task.resolve(value);
            settled = true;
          } catch (err) {
            if (isSqliteBusyError(err) && attempt < maxRetries) {
              this.retries += 1;
              await sleepAsync(computeBackoffMs(attempt, baseBackoffMs, maxBackoffMs));
              continue;
            }
            this.failed += 1;
            this.lastError = err instanceof Error ? err.message : String(err);
            task.reject(err);
            settled = true;
          }
        }
      }
    } finally {
      this.processing = false;
      if (this.queue.length === 0 && this.drainWaiters.length > 0) {
        const waiters = this.drainWaiters;
        this.drainWaiters = [];
        for (const resolve of waiters) resolve();
      }
    }
  }
}
