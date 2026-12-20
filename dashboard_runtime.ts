/**
 * Headless runtime & orchestration layer for the merge-god web dashboard.
 *
 * Manages repository monitors (`pr-loop.ts` subprocesses or striped worker
 * concurrency), processes NDJSON event streams in real time, persists state to
 * SQLite (`AppStore` + `SyncStore`), handles confirmation responses, and emits
 * change notifications consumed by the SSE web server.
 */

import { spawn, type ChildProcess } from "node:child_process";
import {
  accessSync,
  closeSync,
  constants as fsConstants,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  statSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import type { Stats } from "node:fs";
import { basename, dirname, resolve } from "node:path";
import * as readline from "node:readline/promises";
import YAML from "yaml";

import { AppStore, DatabaseError as AppDatabaseError } from "./app_store";
import { SyncStore, DatabaseError as SyncDatabaseError } from "@merge-god/github-sync";
import { buildOnlineAnalysisReport, type OnlineAnalysisReport } from "./online_analysis";
import { dashboardContextSummaryFromEvent } from "./dashboard_event_model";
import { reduceDeliveryProgress, type DeliveryProgress } from "./delivery_progress";
import {
  buildDashboardSnapshot,
  buildRepoStateSummary,
  buildWorkflowSnapshotDto,
  isProblemRepoSnapshot,
  statusKeyOf,
  type AgentInvocationSnapshot,
  type AgentObservationSnapshot,
  type AgentTelemetrySnapshot,
  type DashboardSnapshot,
  type ModelEvalRunSnapshot,
  type ModelProviderMetricSnapshot,
  type NotificationSnapshot,
  type PendingConfirmationSnapshot,
  type PrQueueSnapshot,
  type ProcessingPrSnapshot,
  type RepoSnapshot,
  type RepoStatsSnapshot,
  type WorkerPoolSnapshot,
  type WorkerPoolState,
  type WorkerProfileSnapshot,
  type WorkerRunPattern,
  type WorkflowStateSnapshotDto,
} from "./dashboard_projections";
import { prQueueInfoFromPullRequest, prQueueInfoFromRecord, type PrQueueDisplayInfo } from "./pr_queue_display_model";
import {
  activePrStateLabel,
  isProviderAuthFailureText,
  isProviderUnreachableFailureText,
} from "./pr_state";
import { operatorConfigSchema } from "./schemas/config";
import { ExecutionPolicy } from "./execution_policy";
import {
  PRState,
  getBranchesWithPRs,
  getProcessingMode,
  repositoryStateSummary,
  type RepositoryState,
} from "./models";
import { StateTracker, StateTrackerError } from "./state_tracker";
import { stripeRepos } from "./worker_pool";

export interface DbStores {
  syncStore: SyncStore;
  appStore: AppStore;
}

export function isDbError(e: unknown): boolean {
  return e instanceof AppDatabaseError || e instanceof SyncDatabaseError;
}

const WIP_LABELS = new Set(["wip", "work-in-process", "work in process"]);
const ERROR_TRUNCATE_LENGTH = 100;
export const DEFAULT_DB_PATH = "merge-god-state.db";

function errMsg(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

function asRecord(v: unknown): Record<string, unknown> {
  return typeof v === "object" && v !== null ? (v as Record<string, unknown>) : {};
}

function asArray(v: unknown): unknown[] {
  return Array.isArray(v) ? v : [];
}

function toNum(v: unknown, dflt = 0): number {
  return typeof v === "number" && Number.isFinite(v) ? v : dflt;
}

function toStr(v: unknown, dflt = ""): string {
  return typeof v === "string" ? v : dflt;
}

function truncate(s: string, len: number): string {
  return s.length <= len ? s : s.slice(0, len);
}

function conciseFailureText(v: unknown): string {
  if (typeof v !== "string") return "";
  return v.trim().replace(/\s+/g, " ");
}

export function processFailureReason(data: Record<string, unknown>): string {
  const result = asRecord(data["result"]);
  const rawReason = typeof data["reason"] === "string" ? data["reason"] : "";
  const rawStderr = typeof data["stderr"] === "string" ? data["stderr"] : "";
  const explicitBudgetReason = [rawReason, rawStderr]
    .flatMap((s) => s.split(/\r?\n/).map((l) => l.trim()).filter(Boolean))
    .reverse()
    .find((line) => /^pi (?:tool-call budget exceeded|process timed out|watchdog:|runtime error:)/i.test(line));
  if (explicitBudgetReason) return explicitBudgetReason;
  const candidates = [
    data["reason"],
    result["error"],
    result["summary"],
    data["stderr"],
    data["stdout"],
  ];
  const detail = candidates.map(conciseFailureText).find(Boolean);
  const returncode = toNum(data["returncode"], 0);
  if (returncode !== 0 && detail && !detail.startsWith(`pi exited ${returncode}:`)) {
    return `pi exited ${returncode}: ${detail}`;
  }
  if (returncode !== 0) return `pi exited ${returncode}`;
  return detail || "unknown";
}

function nowIso(): string {
  return new Date().toISOString();
}

function toDate(v: unknown): Date {
  if (v instanceof Date) return v;
  if (typeof v === "string") {
    const d = new Date(v);
    if (!Number.isNaN(d.getTime())) return d;
  }
  return new Date(0);
}

function setsIntersect<T>(a: Set<T>, b: Set<T>): boolean {
  for (const v of a) if (b.has(v)) return true;
  return false;
}

export class BoundedArray<T> {
  private readonly items: T[] = [];
  readonly maxlen: number;

  constructor(maxlen: number) {
    this.maxlen = maxlen;
  }

  append(item: T): void {
    this.items.push(item);
    while (this.items.length > this.maxlen) this.items.shift();
  }

  clear(): void {
    this.items.length = 0;
  }

  get length(): number {
    return this.items.length;
  }

  toArray(): T[] {
    return [...this.items];
  }

  sliceLast(n: number): T[] {
    return this.items.slice(Math.max(0, this.items.length - n));
  }
}

export class AgentInvocation {
  pr_number: number | null;
  mode: string;
  prompt: string;
  prompt_size: number;
  timestamp: Date;
  result: Record<string, unknown>;
  duration: number | null;
  success: boolean | null;

  constructor(opts: {
    pr_number: number | null;
    mode: string;
    prompt: string;
    prompt_size: number;
    timestamp: Date;
    result?: Record<string, unknown>;
    duration?: number | null;
    success?: boolean | null;
  }) {
    this.pr_number = opts.pr_number;
    this.mode = opts.mode;
    this.prompt = opts.prompt;
    this.prompt_size = opts.prompt_size;
    this.timestamp = opts.timestamp;
    this.result = opts.result ?? {};
    this.duration = opts.duration ?? null;
    this.success = opts.success ?? null;
  }

  toSnapshot(): AgentInvocationSnapshot {
    const result = asRecord(this.result);
    const rc = result["returncode"];
    return {
      pr_number: this.pr_number,
      mode: this.mode,
      prompt: this.prompt.slice(0, 500),
      prompt_size: this.prompt_size,
      timestamp: this.timestamp.toISOString(),
      duration: this.duration,
      success: this.success,
      returncode: typeof rc === "number" ? rc : null,
      stdout: toStr(result["stdout"]).slice(0, 4000),
      stderr: toStr(result["stderr"]).slice(0, 4000),
    };
  }
}

export class LogWriter {
  readonly logFilePath: string | null;
  private fd: number | null = null;

  constructor(logFilePath: string | null = null) {
    this.logFilePath = logFilePath;
    if (logFilePath) {
      try {
        this.fd = openSync(logFilePath, "a");
        this.writeSeparator();
        this.log(`=== Dashboard started at ${nowIso()} ===`);
      } catch (e) {
        console.error(`Warning: Could not open log file ${logFilePath}: ${errMsg(e)}`);
      }
    }
  }

  private writeSeparator(): void {
    if (this.fd !== null) writeSync(this.fd, "\n" + "=".repeat(80) + "\n");
  }

  log(message: string): void {
    if (this.fd !== null) writeSync(this.fd, `[${nowIso()}] ${message}\n`);
  }

  logJson(event: Record<string, unknown>): void {
    if (this.fd !== null) writeSync(this.fd, JSON.stringify(event) + "\n");
  }

  close(): void {
    if (this.fd !== null) {
      this.log(`=== Dashboard stopped at ${nowIso()} ===`);
      this.writeSeparator();
      closeSync(this.fd);
      this.fd = null;
    }
  }
}

export function parseWorkerProfiles(raw: unknown): WorkerProfileSnapshot[] {
  if (!Array.isArray(raw)) return [];
  const out: WorkerProfileSnapshot[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const rec = item as Record<string, unknown>;
    const provider = typeof rec["provider"] === "string" ? rec["provider"].trim() : "";
    const model = typeof rec["model"] === "string" ? rec["model"].trim() : "";
    if (!provider || !model) continue;
    const name = typeof rec["name"] === "string" && rec["name"].trim()
      ? rec["name"].trim()
      : `${provider}/${model}`;
    out.push({ name, provider, model });
  }
  return out;
}

export function workerProfileKey(profile: { provider: string; model: string }): string {
  return `${profile.provider}/${profile.model}`;
}

export function resolveWorkerProfileWithFailover(
  slotIndex: number,
  profiles: readonly WorkerProfileSnapshot[],
  failedKeys: ReadonlySet<string>,
): { profile: WorkerProfileSnapshot | null; failedOver: boolean } {
  if (profiles.length === 0) return { profile: null, failedOver: false };
  const primaryIdx = ((slotIndex % profiles.length) + profiles.length) % profiles.length;
  const primary = profiles[primaryIdx]!;
  if (!failedKeys.has(workerProfileKey(primary))) {
    return { profile: primary, failedOver: false };
  }
  for (let offset = 1; offset < profiles.length; offset++) {
    const candidate = profiles[(primaryIdx + offset) % profiles.length]!;
    if (!failedKeys.has(workerProfileKey(candidate))) {
      return { profile: candidate, failedOver: true };
    }
  }
  // All profiles have failed at least once: rotate to the next profile to avoid sticking.
  const rotated = profiles[(primaryIdx + 1) % profiles.length]!;
  return { profile: rotated, failedOver: profiles.length > 1 };
}

export function parseWorkerRunPattern(raw: unknown): WorkerRunPattern {
  if (raw === "retry" || raw === "side_by_side" || raw === "failover") return raw;
  return "failover";
}

export function detectSystemicProviderFailure(
  errorMessage: string | null | undefined,
  durationMs: number,
): { isSystemic: boolean; cause: string; reason: string } {
  const raw = errorMessage ?? "";
  const msg = raw.toLowerCase();
  if (isProviderAuthFailureText(raw)) {
    return {
      isSystemic: true,
      cause: "provider_auth",
      reason: `Provider authentication failed (${(raw || "401 Unauthorized").slice(0, 180)})`,
    };
  }
  if (isProviderUnreachableFailureText(raw)) {
    return {
      isSystemic: true,
      cause: "provider_unreachable",
      reason: `Model provider unreachable (${(raw || "connection error").slice(0, 180)})`,
    };
  }
  if (
    msg.includes("zero-token empty response") ||
    (durationMs > 0 && durationMs < 45_000 && msg.includes("without reporting mg_complete"))
  ) {
    return {
      isSystemic: true,
      cause: "rapid_zero_token_failure",
      reason: durationMs > 0
        ? `Rapid agent failure (${Math.round(durationMs / 1000)}s): ${raw.slice(0, 180)}`
        : `Zero-token provider failure: ${raw.slice(0, 180)}`,
    };
  }
  return { isSystemic: false, cause: "none", reason: "" };
}

export function computeRepoFailureCooldownMs(
  consecutiveFailures: number,
  baseMs = 60_000,
  maxMs = 15 * 60_000,
): number {
  if (consecutiveFailures <= 0) return 0;
  return Math.min(maxMs, baseMs * Math.pow(2, Math.min(consecutiveFailures - 1, 6)));
}

export interface WorkerDispatchPlan {
  primary: WorkerProfileSnapshot | null;
  shadowProfiles: WorkerProfileSnapshot[];
  failedOver: boolean;
  retryingSame: boolean;
}

/**
 * Resolve which model profile(s) to run for a repository pass according to the
 * active online run pattern (`failover`, `retry`, or `side_by_side`).
 */
export function planWorkerDispatch(input: {
  pattern: WorkerRunPattern;
  slotIndex: number;
  profiles: readonly WorkerProfileSnapshot[];
  failureCounts: ReadonlyMap<string, number>;
  retryLimit: number;
}): WorkerDispatchPlan {
  const { pattern, slotIndex, profiles, failureCounts, retryLimit } = input;
  if (profiles.length === 0) {
    return { primary: null, shadowProfiles: [], failedOver: false, retryingSame: false };
  }
  const primaryIdx = ((slotIndex % profiles.length) + profiles.length) % profiles.length;
  const primary = profiles[primaryIdx]!;
  const primaryKey = workerProfileKey(primary);
  const primaryFails = failureCounts.get(primaryKey) ?? 0;

  if (pattern === "side_by_side") {
    const shadowProfiles = profiles.filter((_, i) => i !== primaryIdx);
    return { primary, shadowProfiles, failedOver: false, retryingSame: false };
  }

  if (pattern === "retry") {
    const limit = Math.max(1, retryLimit);
    if (primaryFails < limit) {
      return { primary, shadowProfiles: [], failedOver: false, retryingSame: primaryFails > 0 };
    }
    for (let offset = 1; offset < profiles.length; offset++) {
      const candidate = profiles[(primaryIdx + offset) % profiles.length]!;
      const fails = failureCounts.get(workerProfileKey(candidate)) ?? 0;
      if (fails < limit) {
        return { primary: candidate, shadowProfiles: [], failedOver: true, retryingSame: fails > 0 };
      }
    }
    const rotated = profiles[(primaryIdx + 1) % profiles.length]!;
    return { primary: rotated, shadowProfiles: [], failedOver: profiles.length > 1, retryingSame: false };
  }

  // Default: failover
  const failedKeys = new Set<string>();
  for (const [k, cnt] of failureCounts.entries()) {
    if (cnt > 0) failedKeys.add(k);
  }
  const resolved = resolveWorkerProfileWithFailover(slotIndex, profiles, failedKeys);
  return {
    primary: resolved.profile,
    shadowProfiles: [],
    failedOver: resolved.failedOver,
    retryingSame: false,
  };
}

export interface RepoMonitorChangeEvent {
  type: "state" | "confirmation" | "log" | "notification" | "systemic_failure";
  repoName: string;
  notification?: NotificationSnapshot;
  failureReason?: string;
  agentDurationMs?: number | null;
}

export class RepoMonitor {
  readonly config: Record<string, unknown>;
  readonly scriptPath: string;
  readonly doormatConfig: Record<string, unknown>;
  readonly logWriter: LogWriter | null;
  readonly db: DbStores | null;
  readonly dbPath: string | null;
  readonly name: string;
  readonly path: string;
  readonly repo: string | null;
  readonly enabled: boolean;
  readonly watchIssues: boolean;
  readonly interactive: boolean;
  readonly approvalPolicy: string | null;
  readonly skills: string[];
  readonly guidance: string | null;
  readonly externalCommandments: string | null;
  readonly commandmentsDir: string | null;
  readonly maxAgentMinutes: number | null;
  readonly maxToolCalls: number | null;
  readonly piStallSeconds: number | null;
  readonly piMaxRestarts: number | null;
  readonly autoTriageLimit: number | null;
  private readonly onChange: ((event: RepoMonitorChangeEvent) => void) | null;

  process: ChildProcess | null = null;
  status = "idle";
  current_pr: string | null = null;
  lastProcessedPr: number | null = null;
  lastFailureReason: string | null = null;
  lastAgentDurationMs: number | null = null;
  current_action: string | null = null;
  last_update: Date | null = null;
  logs = new BoundedArray<string>(200);
  pending_confirmation: PendingConfirmationSnapshot | null = null;
  stats: RepoStatsSnapshot = { prs_processed: 0, successes: 0, failures: 0, iteration: 0 };

  stateTracker: StateTracker | null = null;
  repoState: RepositoryState | null = null;
  stateLoadError: string | null = null;
  stateLoading = false;
  stateLoaded = false;

  prQueue: PrQueueSnapshot = { for_review: [], for_landing: [], untagged: [] };
  delivery: DeliveryProgress | null = null;
  deliveryHistory = new BoundedArray<DeliveryProgress>(20);
  processingPR: ProcessingPrSnapshot | null = null;
  processingIssue: { number: number; title: string; started_at: string } | null = null;
  currentProcessingId: number | null = null;

  agentHistory = new BoundedArray<AgentInvocation>(50);
  currentAgentInvocation: AgentInvocation | null = null;
  agentObservations = new BoundedArray<AgentObservationSnapshot>(50);
  agentTelemetry: AgentTelemetrySnapshot | null = null;
  agentRunning = false;
  workflowSnapshot: WorkflowStateSnapshotDto | null = null;
  workflowStateError: string | null = null;

  private lineBuffer = "";
  private exited = false;
  private exitCode: number | null = null;

  constructor(opts: {
    repoConfig: Record<string, unknown>;
    scriptPath: string;
    doormatConfig?: Record<string, unknown>;
    logWriter?: LogWriter | null;
    db?: DbStores | null;
    dbPath?: string | null;
    onChange?: ((event: RepoMonitorChangeEvent) => void) | null;
  }) {
    this.config = opts.repoConfig;
    this.scriptPath = opts.scriptPath;
    this.doormatConfig = opts.doormatConfig ?? {};
    this.logWriter = opts.logWriter ?? null;
    this.db = opts.db ?? null;
    this.dbPath = opts.dbPath ?? null;
    this.onChange = opts.onChange ?? null;
    this.name = toStr(opts.repoConfig["name"], "Unknown");
    this.path = toStr(opts.repoConfig["path"], "");
    this.repo = typeof opts.repoConfig["repo"] === "string" ? toStr(opts.repoConfig["repo"]) : null;
    this.enabled = opts.repoConfig["enabled"] !== false;
    this.watchIssues = Boolean(opts.repoConfig["watch_issues"]);
    this.interactive = opts.repoConfig["interactive"] !== false;
    const policyRaw = toStr(opts.repoConfig["approval_policy"]).trim();
    this.approvalPolicy = policyRaw.length > 0 ? policyRaw : null;
    this.skills = asArray(opts.repoConfig["skills"])
      .map((s) => toStr(s).trim())
      .filter(Boolean);
    const guidanceRaw = toStr(opts.repoConfig["guidance"]).trim();
    this.guidance = guidanceRaw.length > 0 ? guidanceRaw : null;
    const extCmdRaw = toStr(opts.repoConfig["external_commandments"]).trim();
    this.externalCommandments = extCmdRaw.length > 0 ? extCmdRaw : null;
    const cmdDirRaw = toStr(opts.repoConfig["commandments_dir"]).trim();
    this.commandmentsDir = cmdDirRaw.length > 0 ? cmdDirRaw : null;
    this.maxAgentMinutes =
      typeof opts.repoConfig["max_agent_minutes"] === "number" && opts.repoConfig["max_agent_minutes"] > 0
        ? opts.repoConfig["max_agent_minutes"]
        : null;
    this.maxToolCalls =
      typeof opts.repoConfig["max_tool_calls"] === "number" && opts.repoConfig["max_tool_calls"] > 0
        ? Math.floor(opts.repoConfig["max_tool_calls"])
        : null;
    this.piStallSeconds =
      typeof opts.repoConfig["pi_stall_seconds"] === "number" && opts.repoConfig["pi_stall_seconds"] > 0
        ? opts.repoConfig["pi_stall_seconds"]
        : null;
    this.piMaxRestarts =
      typeof opts.repoConfig["pi_max_restarts"] === "number" && opts.repoConfig["pi_max_restarts"] >= 0
        ? Math.floor(opts.repoConfig["pi_max_restarts"])
        : null;
    this.autoTriageLimit =
      typeof opts.repoConfig["auto_triage_limit"] === "number" && opts.repoConfig["auto_triage_limit"] >= 0
        ? Math.floor(opts.repoConfig["auto_triage_limit"])
        : null;

    if (this.db) {
      this.recoverStateFromDb();
      this.loadAgentHistoryFromDb();
      this.refreshWorkflowSnapshot();
    }
  }

  private emit(type: RepoMonitorChangeEvent["type"] = "state"): void {
    this.onChange?.({ type, repoName: this.name });
  }

  private appendLog(line: string): void {
    this.logs.append(line);
    this.emit("log");
  }

  private recoverStateFromDb(): void {
    if (!this.db) return;
    try {
      void this.db.syncStore.saveRepository(this.name, this.path).catch((e) => {
        if (isDbError(e)) {
          this.appendLog(`Warning: Failed to save repository: ${errMsg(e).slice(0, ERROR_TRUNCATE_LENGTH)}`);
        }
      });
      const prevState = this.db.appStore.getDashboardState(this.name);
      if (prevState) {
        this.stats.prs_processed = toNum(prevState["prs_processed"]);
        this.stats.successes = toNum(prevState["successes"]);
        this.stats.failures = toNum(prevState["failures"]);
        this.stats.iteration = toNum(prevState["iteration"]);
        this.logs.append(`Recovered state: ${this.stats.prs_processed} PRs processed`);
      }
    } catch (e) {
      if (isDbError(e)) {
        this.logs.append(`Warning: Failed to recover state: ${errMsg(e).slice(0, ERROR_TRUNCATE_LENGTH)}`);
      }
    }
  }

  loadAgentHistoryFromDb(): boolean {
    if (!this.db) return false;
    try {
      const history = this.db.appStore.getProcessingHistory(this.name, null, 50);
      this.agentHistory.clear();
      for (const record of history.slice().reverse()) {
        if (record["completed_at"]) {
          const metadata = asRecord(record["metadata"]);
          const prNumber = toNum(record["pr_number"]);
          const invocation = new AgentInvocation({
            pr_number: prNumber,
            mode: toStr(record["action_type"]),
            prompt: toStr(metadata["title"], `PR #${prNumber}`),
            prompt_size: 0,
            timestamp: toDate(record["started_at"]),
          });
          invocation.success = Boolean(record["success"]);
          invocation.duration = (record["duration_seconds"] as number | null) ?? null;
          invocation.result = {
            returncode: invocation.success ? 0 : 1,
            stdout: invocation.success ? "" : toStr(record["error_message"]),
            stderr: !invocation.success ? toStr(record["error_message"]) : "",
          };
          this.agentHistory.append(invocation);
        }
      }
      return true;
    } catch (e) {
      if (isDbError(e)) {
        this.appendLog(`Warning: Failed to load agent history: ${errMsg(e).slice(0, ERROR_TRUNCATE_LENGTH)}`);
      }
      return false;
    }
  }

  refreshWorkflowSnapshot(): void {
    if (!this.db) return;
    try {
      const state = this.db.appStore.getLatestTrajectoryStateForRepo(this.name, this.path || null);
      this.workflowSnapshot = state ? buildWorkflowSnapshotDto(state) : null;
      this.workflowStateError = null;
    } catch (e) {
      this.workflowSnapshot = null;
      this.workflowStateError = errMsg(e).slice(0, ERROR_TRUNCATE_LENGTH);
    }
  }

  private persistState(): void {
    if (!this.db) return;
    try {
      this.db.appStore.saveDashboardState(
        this.name,
        this.status,
        this.stats as unknown as Record<string, unknown>,
        this.processingPR && typeof this.processingPR.number === "number" ? this.processingPR.number : null,
        {
          pr_queue_sizes: {
            for_review: this.prQueue.for_review.length,
            for_landing: this.prQueue.for_landing.length,
            untagged: this.prQueue.untagged.length,
          },
        },
      );
      if (this.repoState) {
        void this.db.syncStore.saveRepositoryState(this.name, this.repoState).catch((e) => {
          if (isDbError(e)) {
            this.appendLog(`Warning: Failed to save repository state: ${errMsg(e).slice(0, ERROR_TRUNCATE_LENGTH)}`);
          }
        });
      }
    } catch (e) {
      if (isDbError(e)) {
        this.appendLog(`Warning: Failed to persist state: ${errMsg(e).slice(0, ERROR_TRUNCATE_LENGTH)}`);
      }
    }
  }

  loadDoormatCredentials(): boolean {
    try {
      const check = new ExecutionPolicy().runCommandSync("which", ["doormat"], { timeoutMs: 5000 });
      if (check.status !== 0) return true;

      const timeout = toNum(this.doormatConfig["timeout"], 30);
      const doormatCommands: string[][] =
        this.doormatConfig["command"] !== undefined
          ? [[toStr(this.doormatConfig["command"])]]
          : [["doormat"], ["doormat", "login"], ["doormat", "aws", "login"], ["doormat", "exec"]];

      this.appendLog("Loading doormat credentials...");
      for (const cmd of doormatCommands) {
        try {
          const result = new ExecutionPolicy().runCommandSync(cmd[0] ?? "", cmd.slice(1), {
            timeoutMs: timeout * 1000,
          });
          if (result.status === 0) {
            this.appendLog(`Doormat credentials loaded (${cmd.join(" ")})`);
            return true;
          }
        } catch {
          // try next command
        }
      }
      this.appendLog("Warning: Could not load doormat credentials; continuing...");
      return true;
    } catch (e) {
      this.appendLog(`Warning: Doormat error: ${errMsg(e).slice(0, ERROR_TRUNCATE_LENGTH)}`);
      return true;
    }
  }

  populatePrQueueFromState(force: boolean): void {
    if (!this.repoState) return;
    const existingCount =
      this.prQueue.for_review.length +
      this.prQueue.for_landing.length +
      this.prQueue.untagged.length;
    if (!force && existingCount > 0) return;

    const branchesWithPRs = getBranchesWithPRs(this.repoState);
    const forReview: PrQueueDisplayInfo[] = [];
    const forLanding: PrQueueDisplayInfo[] = [];
    const untagged: PrQueueDisplayInfo[] = [];

    for (const branchState of branchesWithPRs) {
      const pr = branchState.pr;
      if (!pr || pr.state !== PRState.OPEN || pr.draft) continue;
      const labelsLower = new Set(pr.labels.map((l) => l.toLowerCase()));
      if (setsIntersect(labelsLower, WIP_LABELS) || labelsLower.has("duplicate")) continue;
      if (activePrStateLabel(pr.labels) !== null) continue;

      const prInfo = prQueueInfoFromPullRequest(pr);
      const mode = getProcessingMode(pr);
      if (mode === "for-review") forReview.push(prInfo);
      else if (mode === "for-landing") forLanding.push(prInfo);
      else untagged.push(prInfo);
    }

    const cmp = (a: PrQueueDisplayInfo, b: PrQueueDisplayInfo): number => {
      if (a.ci_failing !== b.ci_failing) return a.ci_failing ? -1 : 1;
      return a.number - b.number;
    };
    forReview.sort(cmp);
    forLanding.sort(cmp);
    untagged.sort((a, b) => a.number - b.number);

    this.prQueue = { for_review: forReview, for_landing: forLanding, untagged };
    this.emit("state");
  }

  async initializeStateTracker(): Promise<boolean> {
    if (!this.enabled) return false;
    this.stateLoading = true;
    this.emit("state");
    const startTime = Date.now();
    try {
      this.appendLog("Initializing state tracker...");
      this.stateTracker = new StateTracker(this.path);
      this.repoState = await this.stateTracker.buildRepositoryState({
        fetchFirst: false,
        includeClosedPRs: false,
      });
      const summary = repositoryStateSummary(this.repoState);
      this.populatePrQueueFromState(false);

      const elapsed = (Date.now() - startTime) / 1000;
      this.appendLog(
        `State loaded in ${elapsed.toFixed(1)}s: ${summary["total_branches"]} branches, ${summary["branches_with_prs"]} with PRs`,
      );
      this.logWriter?.logJson({
        event: "repo_state_initialized",
        repo: this.name,
        data: summary,
        elapsed_seconds: elapsed,
      });

      this.stateLoaded = true;
      this.stateLoading = false;
      this.stateLoadError = null;
      this.emit("state");
      return true;
    } catch (e) {
      const elapsed = (Date.now() - startTime) / 1000;
      const errorMsg = `Failed to initialize state tracker: ${errMsg(e).slice(0, ERROR_TRUNCATE_LENGTH)}`;
      this.appendLog(`Warning: ${errorMsg}`);
      this.stateLoadError = errorMsg;
      this.stateLoading = false;
      this.stateLoaded = false;
      this.logWriter?.logJson({
        event: "repo_state_error",
        repo: this.name,
        error: errMsg(e),
        elapsed_seconds: elapsed,
      });
      this.emit("state");
      return false;
    }
  }

  async refreshRepositoryState(fetchFirst = false): Promise<boolean> {
    if (!this.stateTracker) return this.initializeStateTracker();
    this.stateLoading = true;
    this.emit("state");
    try {
      this.repoState = await this.stateTracker.buildRepositoryState({
        fetchFirst,
        includeClosedPRs: false,
      });
      this.populatePrQueueFromState(true);
      this.refreshWorkflowSnapshot();
      this.stateLoading = false;
      this.stateLoaded = true;
      this.stateLoadError = null;
      this.emit("state");
      return true;
    } catch (e) {
      this.stateLoading = false;
      if (e instanceof StateTrackerError) {
        this.stateLoadError = errMsg(e).slice(0, ERROR_TRUNCATE_LENGTH);
        this.appendLog(`Warning: State refresh failed: ${this.stateLoadError}`);
      }
      this.emit("state");
      return false;
    }
  }

  private childEnv(extraEnv?: Record<string, string>): NodeJS.ProcessEnv {
    const env: NodeJS.ProcessEnv = { ...process.env, MERGE_GOD_REPO_NAME: this.name, ...extraEnv };
    if (this.skills.length > 0) {
      env["MERGE_GOD_SKILLS"] = JSON.stringify(this.skills);
    }
    if (this.guidance) {
      env["MERGE_GOD_GUIDANCE"] = this.guidance;
    }
    if (this.externalCommandments) {
      env["MERGE_GOD_EXTERNAL_COMMANDMENTS"] = this.externalCommandments;
    }
    if (this.commandmentsDir) {
      env["MERGE_GOD_COMMANDMENTS_DIR"] = this.commandmentsDir;
    }
    if (this.approvalPolicy) {
      env["MERGE_GOD_APPROVAL_POLICY"] = this.approvalPolicy;
    }
    if (this.maxAgentMinutes !== null) {
      env["MERGE_GOD_MAX_AGENT_MINUTES"] = String(this.maxAgentMinutes);
    }
    if (this.maxToolCalls !== null) {
      env["MERGE_GOD_MAX_TOOL_CALLS"] = String(this.maxToolCalls);
    }
    if (this.piStallSeconds !== null) {
      env["MERGE_GOD_PI_STALL_SECONDS"] = String(this.piStallSeconds);
    }
    if (this.piMaxRestarts !== null) {
      env["MERGE_GOD_PI_MAX_RESTARTS"] = String(this.piMaxRestarts);
    }
    if (this.autoTriageLimit !== null) {
      env["MERGE_GOD_AUTO_TRIAGE_LIMIT"] = String(this.autoTriageLimit);
    }
    return env;
  }

  start(extraArgs: string[] = []): boolean {
    if (!this.enabled) {
      this.status = "disabled";
      this.emit("state");
      return false;
    }
    if (this.process && !this.exited) return true;

    this.exited = false;
    this.exitCode = null;
    this.appendLog("Loading branch/PR state in background...");
    void this.initializeStateTracker();
    this.loadDoormatCredentials();

    try {
      const args = ["--import", "tsx", this.scriptPath, this.path];
      if (this.repo) args.push("--repo", this.repo);
      if (this.dbPath) args.push("--db", this.dbPath);
      if (this.watchIssues) args.push("--watch-issues");
      if (this.interactive) args.push("--interactive");
      args.push(...extraArgs);

      const child = spawn(process.execPath, args, {
        stdio: ["pipe", "pipe", "pipe"],
        env: this.childEnv(),
      });
      this.process = child;
      child.stdout?.setEncoding("utf8");
      child.stderr?.setEncoding("utf8");
      child.stdout?.on("data", (data: string) => this.onChildData(data));
      child.stderr?.on("data", (data: string) => this.onChildData(data));
      child.on("exit", (code) => {
        this.exited = true;
        this.exitCode = code;
        this.agentRunning = false;
        this.processingPR = null;
        this.processingIssue = null;
        this.currentAgentInvocation = null;
        if (this.status !== "stopped" && !this.status.startsWith("error:")) {
          this.status = code === 0 ? "idle" : "crashed";
          if (code !== 0) {
            this.appendLog(`Process exited unexpectedly (exit code: ${code ?? "?"})`);
          }
        }
        this.emit("state");
      });

      this.status = "starting";
      this.appendLog(`Starting pr-loop.ts for ${this.name}`);
      this.emit("state");
      return true;
    } catch (e) {
      const errorMsg = errMsg(e).slice(0, ERROR_TRUNCATE_LENGTH);
      this.status = `error: ${errorMsg}`;
      this.appendLog(`CRITICAL: Failed to start: ${errorMsg}`);
      this.emit("state");
      return false;
    }
  }

  /** Run a single bounded pr-loop pass (used by internal worker-pool mode). */
  runBoundedPass(extraEnv?: Record<string, string>, extraArgs: string[] = []): Promise<number> {
    if (!this.enabled) {
      this.status = "disabled";
      return Promise.resolve(0);
    }
    return new Promise((resolvePass) => {
      const args = ["--import", "tsx", this.scriptPath, this.path, "--max-iterations", "1", ...extraArgs];
      if (this.repo) args.push("--repo", this.repo);
      if (this.dbPath) args.push("--db", this.dbPath);
      if (this.watchIssues) args.push("--watch-issues");
      if (this.interactive) args.push("--interactive");

      this.exited = false;
      this.exitCode = null;
      this.lastProcessedPr = null;
      this.lastFailureReason = null;
      this.lastAgentDurationMs = null;
      this.status = "starting";
      this.emit("state");

      const child = spawn(process.execPath, args, {
        stdio: ["pipe", "pipe", "pipe"],
        env: this.childEnv(extraEnv),
      });
      this.process = child;
      child.stdout?.setEncoding("utf8");
      child.stderr?.setEncoding("utf8");
      child.stdout?.on("data", (data: string) => this.onChildData(data));
      child.stderr?.on("data", (data: string) => this.onChildData(data));
      child.on("close", (code) => {
        this.flushLineBuffer();
        this.exited = true;
        this.exitCode = code;
        this.process = null;
        this.agentRunning = false;
        this.processingPR = null;
        this.processingIssue = null;
        this.currentAgentInvocation = null;
        if (this.status !== "stopped") {
          this.status = code === 0 ? "idle" : "error";
        }
        this.refreshWorkflowSnapshot();
        this.emit("state");
        resolvePass(code ?? 1);
      });
      child.on("error", () => {
        this.exited = true;
        this.process = null;
        this.agentRunning = false;
        this.processingPR = null;
        this.processingIssue = null;
        this.currentAgentInvocation = null;
        this.status = "error";
        this.emit("state");
        resolvePass(1);
      });
    });
  }

  private onChildData(data: string): void {
    this.lineBuffer += data;
    let idx: number;
    while ((idx = this.lineBuffer.indexOf("\n")) >= 0) {
      const line = this.lineBuffer.slice(0, idx).trim();
      this.lineBuffer = this.lineBuffer.slice(idx + 1);
      this.consumeChildLine(line);
    }
  }

  private flushLineBuffer(): void {
    const trailing = this.lineBuffer.trim();
    this.lineBuffer = "";
    if (trailing) this.consumeChildLine(trailing);
  }

  private consumeChildLine(line: string): void {
    if (!line) return;
    try {
      const event = JSON.parse(line) as Record<string, unknown>;
      this.processEvent(event);
    } catch {
      if (!this.lastFailureReason && (isProviderAuthFailureText(line) || isProviderUnreachableFailureText(line))) {
        this.lastFailureReason = line.slice(0, ERROR_TRUNCATE_LENGTH);
      }
      this.appendLog(line);
    }
  }

  sendConfirmationResponse(approved: boolean): boolean {
    if (!this.process || !this.process.stdin || !this.pending_confirmation) {
      this.pending_confirmation = null;
      this.emit("confirmation");
      return false;
    }
    const requestId = this.pending_confirmation.request_id ?? undefined;
    try {
      const payload = requestId ? { approved, request_id: requestId } : { approved };
      this.process.stdin.write(JSON.stringify(payload) + "\n");
      this.pending_confirmation = null;
      this.appendLog(approved ? "Confirmation approved via web UI" : "Confirmation declined via web UI");
      this.emit("confirmation");
      return true;
    } catch (e) {
      this.appendLog(`Warning: Error sending confirmation: ${errMsg(e).slice(0, ERROR_TRUNCATE_LENGTH)}`);
      return false;
    }
  }

  stop(): void {
    this.status = "stopped";
    if (this.process && !this.exited) {
      const proc = this.process;
      try {
        proc.kill("SIGTERM");
      } catch {
        // ignore
      }
      setTimeout(() => {
        if (!proc.killed) {
          try {
            proc.kill("SIGKILL");
          } catch {
            // ignore
          }
        }
      }, 5000).unref();
    }
    this.emit("state");
  }

  processEvent(event: Record<string, unknown>): void {
    this.last_update = new Date();
    const eventType = toStr(event["event"]);
    const data = asRecord(event["data"]);
    if ((eventType === "process_pr" || eventType === "process_issue") && data["action"] === "start" && this.delivery) {
      this.deliveryHistory.append({ ...this.delivery });
    }
    this.delivery = reduceDeliveryProgress(this.delivery, eventType, data, this.last_update.toISOString());

    this.logWriter?.logJson({ ...event, repo: this.name });

    if (eventType === "startup") {
      if (this.status === "starting" || this.status === "idle") {
        this.status = "running";
        this.logs.append(`Started monitoring ${this.name}`);
      }
      if (toStr(data["worktree_mode"]) === "fetch_only") {
        this.logs.append(`Using fetch-only sync (${toNum(data["dirty_files"])} local dirty files preserved)`);
      }
    } else if (eventType === "iteration") {
      this.handleIteration(data);
    } else if (eventType === "fetch_prs") {
      this.handleFetchPrs(data);
    } else if (eventType === "process_pr") {
      this.handleProcessPr(data);
    } else if (eventType === "process_issue") {
      const action = toStr(data["action"]);
      if (action === "start" && typeof data["issue_number"] === "number") {
        this.processingIssue = { number: data["issue_number"], title: toStr(data["title"]), started_at: nowIso() };
        this.current_pr = `Issue #${this.processingIssue.number}`;
        this.status = "processing";
        this.agentTelemetry = null;
        this.current_action = `Implementing issue #${this.processingIssue.number}: ${this.processingIssue.title}`;
      } else if (action === "running_pi") {
        this.agentRunning = true;
      } else if (action === "complete" || action.endsWith("_error")) {
        const issueOk = data["success"] === true;
        this.processingIssue = null;
        this.agentRunning = false;
        this.current_pr = null;
        this.current_action = issueOk ? "Implementation PR verified; awaiting review" : "Issue implementation needs attention";
        if (!issueOk) {
          const reason = processFailureReason(data);
          this.stats.failures += 1;
          this.lastFailureReason = reason;
          const dur = toNum(data["duration"]);
          this.lastAgentDurationMs = dur > 0 ? Math.round(dur * 1000) : null;
          if (detectSystemicProviderFailure(reason, this.lastAgentDurationMs ?? 0).isSystemic) {
            this.onChange?.({
              type: "systemic_failure",
              repoName: this.name,
              failureReason: reason,
              agentDurationMs: this.lastAgentDurationMs,
            });
          }
        }
      }
    } else if (eventType === "agent_action") {
      this.handleAgentAction(data);
    } else if (eventType === "agent_observation") {
      this.handleAgentObservation(data);
    } else if (eventType === "git_ops") {
      this.handleGitOpsEvent(data);
    } else if (eventType === "metric") {
      this.handleMetricEvent(data);
    } else if (eventType === "notification") {
      this.handleNotificationEvent(data);
    } else if (eventType === "pi_startup") {
      const modelCfg = asRecord(data["model_config"]);
      const piCfg = asRecord(data["pi_configuration"]);
      const modelId = toStr(modelCfg["id"]).trim() || null;
      const modelName = toStr(modelCfg["name"]).trim() || null;
      const provider = toStr(data["provider"] ?? modelCfg["provider"]).trim() || null;
      const api = toStr(modelCfg["api"]).trim() || null;
      const ctxWin = typeof modelCfg["contextWindow"] === "number" ? modelCfg["contextWindow"] : null;
      const thinkingLevel = toStr(piCfg["thinking_level"]).trim() || null;
      const worktreeCwd = toStr(piCfg["cwd"]).trim() || null;
      const piVersion = toStr(data["pi_version"]).trim() || null;
      const current = this.ensureAgentTelemetry();
      if (modelId) current.model = modelId;
      if (modelName) current.model_name = modelName;
      if (provider) current.provider = provider;
      if (api) current.api = api;
      if (ctxWin) current.context_window = ctxWin;
      if (thinkingLevel) current.thinking_level = thinkingLevel;
      if (worktreeCwd) current.worktree_path = worktreeCwd;
      if (piVersion) current.pi_version = piVersion;
      current.last_activity_at = nowIso();
    } else if (eventType === "agent_progress") {
      const action = toStr(data["action"]);
      const tool = toStr(data["tool"]);
      const detail = toStr(data["detail"]).trim() || null;
      const prRaw = data["pr_number"];
      const prPrefix = typeof prRaw === "number" || typeof prRaw === "string" ? `PR #${prRaw}: `
        : typeof data["issue_number"] === "number" ? `Issue #${data["issue_number"]}: ` : "";
      const current = toNum(data["current"]);
      const total = toNum(data["total"]);
      const percentage = toNum(data["percentage"]);
      const telemetry = this.ensureAgentTelemetry();
      const ts = nowIso();
      telemetry.last_activity_at = ts;
      if (action === "turn_started") {
        telemetry.turns_total = (telemetry.turns_total ?? 0) + 1;
        const turnIdx = typeof data["turn_index"] === "number" ? data["turn_index"] + 1 : telemetry.turns_total;
        telemetry.recent_tools = [
          ...telemetry.recent_tools.slice(-19),
          { timestamp: ts, action: "turn_started", tool: `turn #${turnIdx}`, detail: "LLM reasoning turn started", success: null },
        ];
        this.current_action = `${prPrefix}turn #${turnIdx} reasoning...`;
      } else if (action === "assistant_turn") {
        const model = toStr(data["model"]).trim();
        const provider = toStr(data["provider"]).trim();
        if (model) telemetry.model = model;
        if (provider) telemetry.provider = provider;
        const inTok = toNum(data["input_tokens"]);
        const outTok = toNum(data["output_tokens"]);
        const totTok = toNum(data["total_tokens"], inTok + outTok);
        telemetry.input_tokens = (telemetry.input_tokens ?? 0) + inTok;
        telemetry.output_tokens = (telemetry.output_tokens ?? 0) + outTok;
        telemetry.total_tokens = (telemetry.total_tokens ?? 0) + totTok;
        if (typeof data["cost_usd"] === "number") {
          telemetry.cost_usd = (telemetry.cost_usd ?? 0) + data["cost_usd"];
        }
        telemetry.recent_tools = [
          ...telemetry.recent_tools.slice(-19),
          {
            timestamp: ts,
            action: "assistant_turn",
            tool: telemetry.model ?? "model",
            detail: `${inTok.toLocaleString()} in / ${outTok.toLocaleString()} out (${totTok.toLocaleString()} tok)`,
            success: true,
          },
        ];
      } else if (action === "tool_started" && tool) {
        telemetry.tool_calls_total += 1;
        telemetry.last_tool = tool;
        telemetry.last_tool_detail = detail;
        const breakdown = telemetry.tool_breakdown ?? {};
        const prev = breakdown[tool] ?? { count: 0, failed: 0 };
        breakdown[tool] = { count: prev.count + 1, failed: prev.failed };
        telemetry.tool_breakdown = breakdown;
        telemetry.recent_tools = [
          ...telemetry.recent_tools.slice(-19),
          { timestamp: ts, action: "tool_started", tool, detail, success: null },
        ];
        this.current_action = detail ? `${prPrefix}${tool}: ${detail}` : `${prPrefix}running ${tool}...`;
        this.agentObservations.append({
          timestamp: ts,
          level: "info",
          category: "tool_started",
          summary: detail ? `${prPrefix}${tool}: ${detail}` : `${prPrefix}running ${tool}`,
          detail: detail ?? tool,
          needs: [],
          signal_refs: [],
          grounding_refs: [],
          confidence: null,
          suggested_next: "",
        });
      } else if (action === "tool_progress" && tool) {
        this.current_action = `${prPrefix}${tool} is still running (output received)`;
      } else if (action === "tool_completed" && tool) {
        const ok = data["success"] !== false;
        if (!ok) {
          telemetry.tool_calls_failed += 1;
          const breakdown = telemetry.tool_breakdown ?? {};
          const prev = breakdown[tool] ?? { count: 0, failed: 0 };
          breakdown[tool] = { count: prev.count, failed: prev.failed + 1 };
          telemetry.tool_breakdown = breakdown;
        }
        telemetry.last_tool = tool;
        if (detail) telemetry.last_tool_detail = detail;
        telemetry.recent_tools = [
          ...telemetry.recent_tools.slice(-19),
          { timestamp: ts, action: "tool_completed", tool, detail: detail ?? telemetry.last_tool_detail, success: ok },
        ];
        this.current_action = `${prPrefix}${tool} ${ok ? "completed" : "failed"}${detail ? ` (${detail})` : ""}`;
        this.agentObservations.append({
          timestamp: ts,
          level: ok ? "info" : "warning",
          category: "tool_completed",
          summary: `${prPrefix}${tool} ${ok ? "completed" : "failed"}`,
          detail: detail ?? tool,
          needs: [],
          signal_refs: [],
          grounding_refs: [],
          confidence: null,
          suggested_next: "",
        });
      } else if (action === "watchdog_restart") {
        telemetry.restarts += 1;
        telemetry.recent_tools = [
          ...telemetry.recent_tools.slice(-19),
          { timestamp: ts, action: "watchdog_restart", tool: "watchdog", detail, success: false },
        ];
        this.current_action = `${prPrefix}watchdog restarted pi${detail ? ` (${detail})` : ""}`;
        this.logs.append(`Watchdog restarted pi${detail ? `: ${detail}` : ""}`);
      } else if (total > 0) {
        this.current_action = `Progress: ${current}/${total} (${Math.round(percentage)}%)`;
      } else {
        this.current_action = `${prPrefix}Agent working...`;
      }
    } else if (eventType === "agent_error") {
      this.handleAgentError(data);
    } else if (eventType === "agent_retry") {
      const retryAttempt = toNum(data["retry_attempt"]);
      const maxRetries = toNum(data["max_retries"], 3);
      const backoffSeconds = toNum(data["backoff_seconds"]);
      this.logs.append(`Retry ${retryAttempt}/${maxRetries} (waiting ${backoffSeconds}s)`);
      this.current_action = `Retrying (${retryAttempt}/${maxRetries})...`;
    } else if (eventType === "notification") {
      if (toStr(data["action"]) === "sent") {
        this.logs.append(`Notification: ${toStr(data["title"])}`);
      }
    } else if (eventType === "sync_repo") {
      const action = toStr(data["action"]);
      if (action === "start") this.current_action = "Syncing repository";
      else if (action === "complete") this.current_action = null;
      else if (action === "error") {
        const step = toStr(data["step"], "sync");
        const detail = conciseFailureText(data["stderr"] ?? data["error"] ?? "sync error");
        this.current_action = `Sync error (${step}): ${truncate(detail, 120)}`;
        this.logs.append(`Sync error (${step}): ${truncate(detail, 180)}`);
      }
    } else if (eventType === "validation_error") {
      const errText = conciseFailureText(data["error"] ?? "Validation failed");
      const hint = conciseFailureText(data["hint"]);
      const changes = asArray(data["changes"]).map((c) => toStr(c)).filter(Boolean);
      this.status = `error: ${truncate(errText, 80)}`;
      this.current_action = truncate(errText, 120);
      this.logs.append(`Validation error: ${errText}`);
      if (changes.length > 0) {
        this.logs.append(`Dirty files (${changes.length}): ${changes.slice(0, 5).join(", ")}${changes.length > 5 ? ` +${changes.length - 5} more` : ""}`);
      }
      if (hint) this.logs.append(`Hint: ${hint}`);
    } else if (eventType === "gather_pr_context") {
      this.handleGatherPrContext(data);
    } else if (eventType === "request_confirmation") {
      const actionType = toStr(data["action_type"], "unknown");
      const description = toStr(data["description"], "Perform action");
      const prRaw = data["pr_number"];
      const prNumber = typeof prRaw === "number" || typeof prRaw === "string" ? prRaw : null;
      const requestId = typeof data["request_id"] === "string" ? data["request_id"] : null;
      this.pending_confirmation = {
        request_id: requestId,
        repo_name: this.name,
        action_type: actionType,
        description,
        pr_number: prNumber,
        details: asRecord(data["details"]),
        requested_at: nowIso(),
      };
      this.current_action = `Awaiting confirmation: ${description}`;
      this.logs.append(`Confirmation needed: ${actionType} - ${description}`);
      this.emit("confirmation");
      return;
    } else if (
      eventType === "confirmation_timeout" ||
      eventType === "confirmation_received" ||
      eventType === "confirmation_error"
    ) {
      const incomingId = typeof data["request_id"] === "string" ? data["request_id"] : null;
      if (
        this.pending_confirmation &&
        (!incomingId || !this.pending_confirmation.request_id || this.pending_confirmation.request_id === incomingId)
      ) {
        this.pending_confirmation = null;
        if (eventType === "confirmation_timeout") {
          this.current_action = "Confirmation timed out (retrying next cycle)";
          this.logs.append(`Confirmation timed out after ${toNum(data["timeout_seconds"], 300)}s`);
        }
        this.emit("confirmation");
        return;
      }
    }
    this.emit("state");
  }

  private ensureAgentTelemetry(): AgentTelemetrySnapshot {
    if (!this.agentTelemetry) {
      this.agentTelemetry = {
        model: null,
        model_name: null,
        provider: null,
        api: null,
        context_window: null,
        thinking_level: null,
        pi_version: null,
        worktree_path: null,
        turns_total: 0,
        input_tokens: 0,
        output_tokens: 0,
        total_tokens: 0,
        cost_usd: null,
        tool_calls_total: 0,
        tool_calls_failed: 0,
        tool_breakdown: {},
        restarts: 0,
        last_tool: null,
        last_tool_detail: null,
        last_activity_at: nowIso(),
        recent_tools: [],
      };
    }
    return this.agentTelemetry;
  }

  private handleIteration(data: Record<string, unknown>): void {
    const action = toStr(data["action"]);
    this.stats.iteration = toNum(data["number"]);
    if (action === "start") {
      this.status = "scanning";
      this.current_action = "Scanning for PRs";
    } else if (action === "prs_categorized") {
      const forReview = toNum(data["for_review"]);
      const forLanding = toNum(data["for_landing"]);
      const untagged = toNum(data["untagged"]);
      this.logs.append(
        `Found ${forReview + forLanding} PRs (review:${forReview}, landing:${forLanding}, skip:${untagged})`,
      );
      const prDetails = asRecord(data["pr_details"]);
      if (Object.keys(prDetails).length > 0) {
        this.prQueue = {
          for_review: asArray(prDetails["for_review"]).map((pr) => prQueueInfoFromRecord(pr)),
          for_landing: asArray(prDetails["for_landing"]).map((pr) => prQueueInfoFromRecord(pr)),
          untagged: asArray(prDetails["untagged"]).map((pr) => prQueueInfoFromRecord(pr)),
        };
      }
    } else if (action === "complete" || action === "sleeping") {
      this.status = "idle";
      this.current_pr = null;
      this.current_action = "Waiting for next cycle";
    }
  }

  private handleFetchPrs(data: Record<string, unknown>): void {
    const action = toStr(data["action"]);
    if (action === "skip_draft") {
      this.logs.append(`Skipped draft: PR #${data["pr_number"] ?? "?"} - ${truncate(toStr(data["title"]), 50)}`);
    } else if (action === "skip_wip") {
      this.logs.append(
        `Skipped WIP: PR #${data["pr_number"] ?? "?"} - ${truncate(toStr(data["title"]), 50)} (label: ${toStr(data["wip_label"], "wip")})`,
      );
    } else if (action === "complete") {
      const actionable = toNum(data["for_review"]) + toNum(data["for_landing"]);
      if (actionable === 0) {
        this.status = "idle";
        this.current_action = "Waiting for next cycle";
      }
    }
  }

  private handleProcessPr(data: Record<string, unknown>): void {
    const action = toStr(data["action"]);
    const prNumberRaw = data["pr_number"];
    const prNumber: number | string =
      typeof prNumberRaw === "number" ? prNumberRaw : toStr(prNumberRaw, "?");

    if (action === "start") {
      this.current_pr = `PR #${prNumber}`;
      this.status = "processing";
      this.agentTelemetry = null;
      const title = toStr(data["title"]);
      const mode = toStr(data["mode"], toStr(data["head_branch"]));
      const headBranch = toStr(data["head_branch"]);
      const baseBranch = toStr(data["base_branch"]);
      this.processingPR = {
        number: prNumber,
        title,
        mode,
        head_branch: headBranch,
        base_branch: baseBranch,
        started_at: nowIso(),
      };
      this.current_action = `Processing ${truncate(title, 50)}... (mode: ${mode})`;
      this.logs.append(`PR #${prNumber} started (${mode}): ${truncate(title, 60)}`);
      if (this.db) {
        try {
          this.currentProcessingId = this.db.appStore.recordProcessingStart(
            this.name,
            toNum(prNumber),
            mode,
            { title, head_branch: headBranch, base_branch: baseBranch },
          );
        } catch (e) {
          if (isDbError(e)) {
            this.logs.append(`Warning: DB error: ${errMsg(e).slice(0, ERROR_TRUNCATE_LENGTH)}`);
          }
        }
      }
    } else if (
      action === "gathering_context" ||
      action === "building_context" ||
      action === "initializing_agent"
    ) {
      const phase = toStr(data["phase"]);
      const phaseName = toStr(data["phase_name"]);
      this.current_action = `[${phase}] ${phaseName}...`;
      this.logs.append(`[${phase}] ${phaseName}...`);
    } else if (action === "context_gathered") {
      this.logs.append(`[${toStr(data["phase"])}] Context gathered`);
    } else if (action === "context_built") {
      this.logs.append(`[${toStr(data["phase"])}] Context ready`);
    } else if (action === "agent_initialized") {
      this.logs.append(`[${toStr(data["phase"])}] Agent ready (model: ${toStr(data["model"], "unknown")})`);
    } else if (action === "agent_processing") {
      const phase = toStr(data["phase"]);
      const phaseName = toStr(data["phase_name"], "Processing");
      this.current_action = `[${phase}] ${phaseName}...`;
      this.logs.append(`[${phase}] ${phaseName}...`);
      this.agentRunning = true;
      if (this.processingPR) {
        const prNum = this.processingPR.number;
        this.currentAgentInvocation = new AgentInvocation({
          pr_number: typeof prNum === "number" ? prNum : null,
          mode: this.processingPR.mode,
          prompt: `Processing PR #${prNum}`,
          prompt_size: 0,
          timestamp: new Date(),
        });
      }
    } else if (action === "prompt_generated") {
      const promptSize = toNum(data["prompt_size"]);
      this.current_action = `Prompt generated (${promptSize} chars), starting agent...`;
    } else if (action === "running_bob") {
      this.current_action = "Running agent to process PR...";
      this.agentRunning = true;
    } else if (action === "bob_complete") {
      const returncode = toNum(data["returncode"], -1);
      const stdout = toStr(data["stdout"]);
      const stderr = toStr(data["stderr"]);
      this.current_action =
        returncode === 0
          ? "Agent completed successfully"
          : `Agent completed with errors (code: ${returncode})`;
      this.agentRunning = false;
      if (this.currentAgentInvocation) {
        this.currentAgentInvocation.result = { returncode, stdout, stderr };
        this.currentAgentInvocation.success = returncode === 0;
        this.currentAgentInvocation.duration =
          (Date.now() - this.currentAgentInvocation.timestamp.getTime()) / 1000;
        this.agentHistory.append(this.currentAgentInvocation);
        this.currentAgentInvocation = null;
      }
    } else if (action === "review_pass_start") {
      this.current_action = "Starting second pass for code review...";
    } else if (action === "changes_requested_park") {
      this.processingPR = null;
      this.agentRunning = false;
      this.currentAgentInvocation = null;
      this.current_pr = null;
      this.status = "idle";
      this.current_action = "PR parked: changes and re-review required";
    } else if (action === "complete") {
      const success = Boolean(data["success"]);
      this.agentRunning = false;
      if (this.currentAgentInvocation) {
        this.currentAgentInvocation.success = success;
        this.currentAgentInvocation.duration = toNum(data["duration"]);
        this.currentAgentInvocation.result = { returncode: toNum(data["returncode"], success ? 0 : 1),
          stdout: toStr(asRecord(data["result"])["summary"]), stderr: success ? "" : processFailureReason(data) };
        this.agentHistory.append(this.currentAgentInvocation);
        this.currentAgentInvocation = null;
      }
      const prNumParsed = Number.parseInt(String(prNumber), 10);
      if (Number.isFinite(prNumParsed)) {
        this.lastProcessedPr = prNumParsed;
      }
      const duration = toNum(data["duration"]);
      this.lastAgentDurationMs = duration > 0 ? Math.round(duration * 1000) : null;
      const tasksTotal = toNum(data["tasks_total"]);
      const tasksCompleted = toNum(data["tasks_completed"]);
      const actionsTaken = toNum(data["actions_taken"]);
      if (success) {
        this.stats.successes += 1;
        this.lastFailureReason = null;
        this.logs.append(
          `Completed PR #${prNumber} in ${duration.toFixed(1)}s (${tasksCompleted}/${tasksTotal} tasks, ${actionsTaken} actions)`,
        );
      } else if (data["processing_state"] === "changes_requested" || this.delivery?.phase === "changes_requested") {
        this.lastFailureReason = null;
        this.logs.append(`Parked PR #${prNumber}: published changes requested; awaiting changes, re-review, and explicit unpark`);
      } else {
        this.stats.failures += 1;
        const reason = processFailureReason(data);
        this.lastFailureReason = reason;
        this.logs.append(`Failed PR #${prNumber}: ${truncate(reason, 180)} (after ${duration.toFixed(1)}s)`);
        if (data["provider_failure"] === true || detectSystemicProviderFailure(reason, this.lastAgentDurationMs ?? 0).isSystemic) {
          this.onChange?.({
            type: "systemic_failure",
            repoName: this.name,
            failureReason: reason,
            agentDurationMs: this.lastAgentDurationMs,
          });
        }
      }
      this.stats.prs_processed += 1;
      if (this.db && this.currentProcessingId !== null) {
        try {
          this.db.appStore.recordProcessingComplete(
            this.currentProcessingId,
            success,
            success ? null : processFailureReason(data),
          );
        } catch (e) {
          if (isDbError(e)) {
            this.logs.append(`Warning: DB error: ${errMsg(e).slice(0, ERROR_TRUNCATE_LENGTH)}`);
          }
        }
      }
      this.persistState();
      this.processingPR = null;
      this.current_action = null;
      this.currentProcessingId = null;
    }
  }

  private handleAgentAction(data: Record<string, unknown>): void {
    const actionType = toStr(data["action_type"], "unknown");
    const target = toStr(data["target"]);
    const status = toStr(data["status"]);
    const actionNumber = toNum(data["action_number"]);
    if (status === "completed") {
      this.logs.append(`Action #${actionNumber}: ${actionType} - ${truncate(target, 60)}`);
      this.current_action = `Completed: ${actionType} - ${truncate(target, 40)}`;
    } else if (status === "failed") {
      this.logs.append(`Action #${actionNumber} failed: ${actionType} - ${truncate(target, 60)}`);
    }
  }

  private handleAgentObservation(data: Record<string, unknown>): void {
    const observation: AgentObservationSnapshot = {
      timestamp: toDate(data["timestamp"]).toISOString(),
      level: toStr(data["level"], "info"),
      category: toStr(data["category"], "status"),
      summary: toStr(data["summary"]),
      detail: toStr(data["detail"]),
      needs: asArray(data["needs"]).map((item) => toStr(item)).filter(Boolean),
      signal_refs: asArray(data["signal_refs"]).map((item) => toStr(item)).filter(Boolean),
      grounding_refs: asArray(data["grounding_refs"]).map((item) => toStr(item)).filter(Boolean),
      confidence: typeof data["confidence"] === "number" ? data["confidence"] : null,
      suggested_next: toStr(data["suggested_next"]),
    };
    this.agentObservations.append(observation);
    this.logs.append(`Agent [${observation.category}]: ${truncate(observation.summary, 100)}`);
    this.current_action = `${observation.category}: ${truncate(observation.summary, 70)}`;
  }

  private handleGitOpsEvent(data: Record<string, unknown>): void {
    const event = toStr(data["event"]);
    if (event === "git.worktree.created") {
      this.current_action = "Agent worktree created";
      this.logs.append(`Worktree: ${toStr(data["path"])}`);
    } else if (event === "git.worktree.changes_pushed") {
      const meta = asRecord(data["metadata"]);
      this.logs.append(
        `Worktree hook pushed ${toNum(meta["commits"])} commit(s) to ${toStr(meta["target_branch"], "PR branch")}`,
      );
    } else if (event === "git.worktree.changes_preserved") {
      const recoveryPath = toStr(data["path"]);
      this.current_action = "Unpublished agent work preserved for recovery";
      this.logs.append(`Agent work preserved (not landed): ${recoveryPath}`);
    } else if (event === "git.worktree.changes_dropped") {
      const meta = asRecord(data["metadata"]);
      const dirty = asArray(meta["dirty_files"]).length;
      const commits = toNum(meta["unpushed_commits"]);
      this.logs.append(
        `Worktree hook dropped uncommitted/unpushed changes (dirty=${dirty}, unpushed_commits=${commits})`,
      );
    } else if (event === "git.worktree.pruned") {
      const meta = asRecord(data["metadata"]);
      this.logs.append(`Pruned ${toNum(meta["count"])} stale agent worktree(s)`);
    } else if (event === "git.worktree.removed") {
      this.logs.append("Worktree cleaned up");
    } else if (event === "git.worktree.remove_failed") {
      this.logs.append(`Worktree cleanup failed: ${truncate(toStr(data["error"]), 80)}`);
    }
  }

  private handleMetricEvent(data: Record<string, unknown>): void {
    const name = toStr(data["name"]);
    if (name === "git.command.failures" || name === "git.command.errors") {
      const tags = asRecord(data["tags"]);
      this.logs.append(`Git metric ${name}: ${toStr(tags["command"], "git")}`);
    }
  }

  private handleNotificationEvent(data: Record<string, unknown>): void {
    const title = toStr(data["title"]).trim() || null;
    const message = toStr(data["message"]).trim() || title || "Notification";
    const priority = toStr(data["priority"]).trim() || "default";
    const rawTags = data["tags"];
    const tags = Array.isArray(rawTags)
      ? rawTags.filter((t): t is string => typeof t === "string")
      : [];
    const prNumber = typeof data["pr_number"] === "number"
      ? data["pr_number"]
      : (typeof this.current_pr === "number" ? this.current_pr : null);
    const issueNumber = typeof data["issue_number"] === "number" ? data["issue_number"] : null;
    const delivered = typeof data["delivered"] === "boolean"
      ? data["delivered"]
      : toStr(data["action"]) === "sent";
    const statusCode = typeof data["status"] === "number" ? data["status"] : null;
    const errorMessage = toStr(data["error"]).trim() || null;
    const createdAt = nowIso();

    let snapshot: NotificationSnapshot;
    if (this.db) {
      try {
        snapshot = this.db.appStore.recordNotification({
          repo_name: this.name,
          pr_number: prNumber,
          issue_number: issueNumber,
          title,
          message,
          priority,
          tags,
          channel: "ntfy",
          delivered,
          status_code: statusCode,
          error_message: errorMessage,
          created_at: createdAt,
        });
      } catch {
        snapshot = {
          id: Date.now(),
          repo_name: this.name,
          pr_number: prNumber,
          issue_number: issueNumber,
          title,
          message,
          priority,
          tags,
          channel: "ntfy",
          delivered,
          status_code: statusCode,
          error_message: errorMessage,
          created_at: createdAt,
        };
      }
    } else {
      snapshot = {
        id: Date.now(),
        repo_name: this.name,
        pr_number: prNumber,
        issue_number: issueNumber,
        title,
        message,
        priority,
        tags,
        channel: "ntfy",
        delivered,
        status_code: statusCode,
        error_message: errorMessage,
        created_at: createdAt,
      };
    }

    this.logs.append(`[${priority.toUpperCase()}] ${title ?? "Notification"}: ${message.replace(/\s+/g, " ").slice(0, 140)}`);
    this.onChange?.({ type: "notification", repoName: this.name, notification: snapshot });
  }

  private handleAgentError(data: Record<string, unknown>): void {
    const error = toStr(data["error"], "Unknown error");
    const errorType = toStr(data["error_type"]);
    const willRetry = Boolean(data["will_retry"]);
    if (willRetry) {
      this.logs.append(`Warning: ${errorType}: ${truncate(error, 80)} (retrying ${toNum(data["retry_count"])})`);
    } else {
      this.logs.append(`Error: ${errorType}: ${truncate(error, 80)}`);
    }
  }

  private handleGatherPrContext(data: Record<string, unknown>): void {
    const action = toStr(data["action"]);
    const prNumber = data["pr_number"] ?? "?";
    if (action === "start") {
      this.current_action = `Gathering context for PR #${prNumber}...`;
      this.logs.append("Gathering PR context...");
    } else if (action === "complete") {
      const summary = dashboardContextSummaryFromEvent(data);
      this.logs.append(
        `Context: ${summary.comments} comments, ${summary.reviewComments} reviews, ${summary.commits} commits, ${summary.files} files`,
      );
      if (summary.hasConflicts) this.logs.append("Warning: Merge conflicts detected");
      if (summary.ciFailed > 0) this.logs.append(`Warning: ${summary.ciFailed} CI checks failing`);
    }
  }

  toSnapshot(): RepoSnapshot {
    const statusKey = statusKeyOf(this.status);
    const partial = {
      status_key: statusKey,
      delivery: this.delivery,
      delivery_history: this.deliveryHistory.toArray(),
      pending_confirmation: this.pending_confirmation,
      state_load_error: this.stateLoadError,
    };
    return {
      name: this.name,
      path: this.path,
      repo: this.repo,
      enabled: this.enabled,
      watch_issues: this.watchIssues,
      interactive: this.interactive,
      status: this.status,
      status_key: statusKey,
      is_problem: isProblemRepoSnapshot(partial),
      current_pr: this.current_pr,
      current_action: this.current_action,
      last_update: this.last_update ? this.last_update.toISOString() : null,
      stats: { ...this.stats },
      pr_queue: {
        for_review: [...this.prQueue.for_review],
        for_landing: [...this.prQueue.for_landing],
        untagged: [...this.prQueue.untagged],
      },
      delivery: this.delivery ? { ...this.delivery } : null,
      delivery_history: this.deliveryHistory.toArray().map((entry) => ({ ...entry })),
      processing_pr: this.processingPR ? { ...this.processingPR } : null,
      processing_issue: this.processingIssue ? { ...this.processingIssue } : null,
      agent_running: this.agentRunning,
      current_agent_invocation: this.currentAgentInvocation
        ? this.currentAgentInvocation.toSnapshot()
        : null,
      agent_history: this.agentHistory.toArray().map((i) => i.toSnapshot()),
      agent_observations: this.agentObservations.toArray(),
      agent_telemetry: this.agentTelemetry
        ? { ...this.agentTelemetry, recent_tools: [...this.agentTelemetry.recent_tools] }
        : null,
      workflow_snapshot: this.workflowSnapshot,
      workflow_state_error: this.workflowStateError,
      repo_state_summary: this.repoState ? buildRepoStateSummary(this.repoState) : null,
      state_loading: this.stateLoading,
      state_loaded: this.stateLoaded,
      state_load_error: this.stateLoadError,
      pending_confirmation: this.pending_confirmation,
      logs: this.logs.toArray(),
    };
  }
}

export interface RepoValidationResult {
  name: string;
  path: string;
  enabled: boolean;
  valid: boolean;
  warnings: string[];
  errors: string[];
}

export type SnapshotListener = (snapshot: DashboardSnapshot, reason: string) => void;

export interface DashboardControllerOptions {
  configPath: string;
  scriptPath: string;
  dryRun?: boolean;
  logWriter?: LogWriter | null;
  dbPath?: string | null;
  /** Optional worker pool concurrency limit; when set, repos are striped across N workers behind the scenes. */
  workers?: number | null;
  passDelaySeconds?: number;
  parkProbeIntervalMs?: number;
  probeProviderAuth?: (provider: string) => Promise<boolean>;
}

function defaultProbeProviderAuth(provider: string): Promise<boolean> {
  if (provider.trim().toLowerCase() !== "rhaiis") {
    return Promise.resolve(false);
  }
  return new Promise((resolveProbe) => {
    let settled = false;
    let outLen = 0;
    const child = spawn("rhaiis-cred-helper", ["token"], {
      stdio: ["ignore", "pipe", "ignore"],
    });
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try { child.kill("SIGTERM"); } catch { /* ignore */ }
      resolveProbe(false);
    }, 10_000);
    timer.unref();
    child.stdout?.on("data", (chunk: Buffer | string) => {
      outLen += typeof chunk === "string" ? chunk.trim().length : chunk.toString("utf8").trim().length;
    });
    child.on("error", () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolveProbe(false);
    });
    child.on("close", (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolveProbe(code === 0 && outLen > 0);
    });
  });
}

export class DashboardController {
  readonly configPath: string;
  readonly scriptPath: string;
  readonly dryRun: boolean;
  readonly logWriter: LogWriter | null;
  readonly startTime = new Date();
  readonly workers: number | null;
  readonly passDelaySeconds: number;

  monitors: RepoMonitor[] = [];
  db: DbStores | null = null;
  private dbPath: string | null = null;
  private readonly listeners = new Set<SnapshotListener>();
  private running = false;
  private targetWorkers = 0;
  private activeWorkerLoops = 0;
  private nextWorkerSlot = 0;
  private dispatchCursor = 0;
  private readonly inFlightRepos = new Set<string>();
  private workerProfiles: WorkerProfileSnapshot[] = [];
  private runPattern: WorkerRunPattern = "failover";
  private retryLimit = 2;
  private parkedReason: string | null = null;
  private parkedCause: string | null = null;
  private parkedAt: string | null = null;
  private resumeWorkers: number | null = null;
  private providerAuthRunbook: string | null = null;
  private consecutiveSystemicFailures = 0;
  private readonly parkEventsByCause = new Map<string, number>();
  private readonly failedProfileCountsByRepo = new Map<string, Map<string, number>>();
  private readonly consecutiveFailuresByRepo = new Map<string, number>();
  private readonly repoCooldownUntilMs = new Map<string, number>();
  private readonly inMemoryModelAttempts: Array<{
    provider: string;
    model: string;
    success: boolean;
    duration_ms: number;
    error_message: string | null;
    created_at: string;
  }> = [];
  private recentNotifications: NotificationSnapshot[] = [];
  private workflowPollHandle: ReturnType<typeof setInterval> | null = null;
  private notifyTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly parkProbeIntervalMs: number;
  private readonly probeProviderAuthFn: (provider: string) => Promise<boolean>;
  private lastParkProbeAtMs = 0;
  private parkProbeInFlight = false;

  constructor(opts: DashboardControllerOptions) {
    this.configPath = opts.configPath;
    this.scriptPath = opts.scriptPath;
    this.dryRun = opts.dryRun ?? false;
    this.logWriter = opts.logWriter ?? null;
    this.workers = opts.workers ?? null;
    this.passDelaySeconds = opts.passDelaySeconds ?? 5;
    this.parkProbeIntervalMs = opts.parkProbeIntervalMs ?? 30_000;
    this.probeProviderAuthFn = opts.probeProviderAuth ?? defaultProbeProviderAuth;

    if (!this.dryRun && opts.dbPath) {
      try {
        const resolvedDbPath = resolve(opts.dbPath);
        const syncStore = new SyncStore(resolvedDbPath);
        const appStore = new AppStore(resolvedDbPath);
        this.db = { syncStore, appStore };
        this.dbPath = resolvedDbPath;
        try {
          this.recentNotifications = appStore.listNotifications({ limit: 100 });
        } catch {
          this.recentNotifications = [];
        }
        this.logWriter?.log(`Database initialized: ${resolvedDbPath}`);
      } catch (e) {
        if (isDbError(e)) {
          this.logWriter?.log(`Warning: Failed to initialize database: ${errMsg(e)}`);
        }
      }
    }
  }

  async initDb(): Promise<void> {
    if (!this.db) return;
    try {
      await this.db.syncStore.initialize();
    } catch (e) {
      if (isDbError(e)) {
        this.logWriter?.log(`Warning: Failed to initialize sync store: ${errMsg(e)}`);
      }
    }
  }

  subscribe(listener: SnapshotListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private scheduleNotify(reason: string, immediate = false): void {
    if (this.listeners.size === 0) return;
    if (immediate) {
      if (this.notifyTimer) {
        clearTimeout(this.notifyTimer);
        this.notifyTimer = null;
      }
      const snapshot = this.getSnapshot();
      for (const listener of this.listeners) listener(snapshot, reason);
      return;
    }
    if (this.notifyTimer) return;
    this.notifyTimer = setTimeout(() => {
      this.notifyTimer = null;
      const snapshot = this.getSnapshot();
      for (const listener of this.listeners) listener(snapshot, reason);
    }, 150);
    this.notifyTimer.unref();
  }

  loadConfig(): { ok: boolean; error?: string } {
    let config: unknown;
    try {
      config = YAML.parse(readFileSync(this.configPath, "utf8"));
    } catch (e) {
      return { ok: false, error: errMsg(e) };
    }

    const validated = operatorConfigSchema.safeParse(config);
    if (!validated.success) {
      return {
        ok: false,
        error: `Invalid operator config: ${validated.error.issues[0]?.message ?? "unknown error"}`,
      };
    }

    const cfg = asRecord(validated.data);
    const repos = asArray(cfg["repos"]);
    if (repos.length === 0) {
      return { ok: false, error: "'repos' must be a non-empty list" };
    }

    const doormatConfig = asRecord(cfg["doormat"]);
    this.workerProfiles = parseWorkerProfiles(cfg["worker_profiles"]);
    this.runPattern = parseWorkerRunPattern(cfg["run_pattern"]);
    if (typeof cfg["provider_auth_runbook"] === "string" && cfg["provider_auth_runbook"].trim()) {
      this.providerAuthRunbook = cfg["provider_auth_runbook"].trim();
    }
    if (typeof cfg["worker_retry_limit"] === "number" && Number.isInteger(cfg["worker_retry_limit"]) && cfg["worker_retry_limit"] >= 1) {
      this.retryLimit = cfg["worker_retry_limit"];
    }
    if (this.workerProfiles.length > 0) {
      this.logWriter?.log(
        `Loaded ${this.workerProfiles.length} worker profile(s): ${this.workerProfiles.map(workerProfileKey).join(", ")}`,
      );
    }
    const defaultSkills = asArray(cfg["skills"])
      .map((s) => toStr(s).trim())
      .filter(Boolean);
    const defaultGuidance = toStr(cfg["guidance"]).trim() || null;
    const defaultCommandmentsDir = toStr(cfg["commandments_dir"]).trim() || null;
    this.monitors = [];

    for (const repoRaw of repos) {
      const repoConfig = { ...asRecord(repoRaw) };
      if (typeof repoConfig["path"] !== "string") continue;
      if (typeof repoConfig["name"] !== "string") {
        repoConfig["name"] = basename(repoConfig["path"]);
      }
      if (repoConfig["enabled"] === undefined) repoConfig["enabled"] = true;
      const repoSkills = asArray(repoConfig["skills"])
        .map((s) => toStr(s).trim())
        .filter(Boolean);
      if (defaultSkills.length > 0 || repoSkills.length > 0) {
        repoConfig["skills"] = [...defaultSkills, ...repoSkills];
      }
      if (repoConfig["guidance"] === undefined && defaultGuidance) {
        repoConfig["guidance"] = defaultGuidance;
      }
      if (repoConfig["commandments_dir"] === undefined && defaultCommandmentsDir) {
        repoConfig["commandments_dir"] = defaultCommandmentsDir;
      }
      if (repoConfig["approval_policy"] === undefined && typeof cfg["approval_policy"] === "string") {
        repoConfig["approval_policy"] = cfg["approval_policy"];
      }
      if (repoConfig["max_agent_minutes"] === undefined && typeof cfg["max_agent_minutes"] === "number") {
        repoConfig["max_agent_minutes"] = cfg["max_agent_minutes"];
      }
      if (repoConfig["max_tool_calls"] === undefined && typeof cfg["max_tool_calls"] === "number") {
        repoConfig["max_tool_calls"] = cfg["max_tool_calls"];
      }
      if (repoConfig["pi_stall_seconds"] === undefined && typeof cfg["pi_stall_seconds"] === "number") {
        repoConfig["pi_stall_seconds"] = cfg["pi_stall_seconds"];
      }
      if (repoConfig["pi_max_restarts"] === undefined && typeof cfg["pi_max_restarts"] === "number") {
        repoConfig["pi_max_restarts"] = cfg["pi_max_restarts"];
      }
      if (repoConfig["auto_triage_limit"] === undefined && typeof cfg["auto_triage_limit"] === "number") {
        repoConfig["auto_triage_limit"] = cfg["auto_triage_limit"];
      }

      const monitor = new RepoMonitor({
        repoConfig,
        scriptPath: this.scriptPath,
        doormatConfig,
        logWriter: this.logWriter,
        db: this.db,
        dbPath: this.dbPath,
        onChange: (ev) => {
          if (ev.type === "systemic_failure" && ev.failureReason && !this.parkedAt) {
            const systemic = detectSystemicProviderFailure(ev.failureReason, ev.agentDurationMs ?? 0);
            if (systemic.isSystemic && systemic.cause === "provider_auth") {
              this.parkWorkers(systemic.reason, systemic.cause);
            }
            return;
          }
          if (ev.type === "notification" && ev.notification) {
            this.recentNotifications = [ev.notification, ...this.recentNotifications].slice(0, 150);
          }
          this.scheduleNotify(
            `${ev.repoName}:${ev.type}`,
            ev.type === "confirmation" || ev.type === "notification",
          );
        },
      });
      this.monitors.push(monitor);
    }

    if (this.monitors.length === 0) {
      return { ok: false, error: "No valid repositories found in config" };
    }
    return { ok: true };
  }

  getMonitor(name: string): RepoMonitor | undefined {
    return this.monitors.find((m) => m.name === name);
  }

  getSnapshot(): DashboardSnapshot {
    for (const m of this.monitors) {
      if (m.enabled) m.refreshWorkflowSnapshot();
    }
    return {
      ...buildDashboardSnapshot(
        this.startTime,
        this.monitors.map((m) => m.toSnapshot()),
      ),
      worker_pool: this.getWorkerPoolStatus(),
      notifications: this.getNotifications({ limit: 100 }),
    };
  }

  getNotifications(options?: { limit?: number; repoName?: string; priority?: string }): NotificationSnapshot[] {
    const limit = Math.max(1, Math.min(500, options?.limit ?? 100));
    if (this.db) {
      try {
        return this.db.appStore.listNotifications({
          limit,
          repoName: options?.repoName,
          priority: options?.priority,
        });
      } catch {
        // fall through to in-memory buffer
      }
    }
    let items = this.recentNotifications;
    if (options?.repoName) items = items.filter((n) => n.repo_name === options.repoName);
    if (options?.priority) items = items.filter((n) => n.priority === options.priority);
    return items.slice(0, limit);
  }

  getWorkerPoolStatus(): WorkerPoolSnapshot {
    const enabledCount = this.monitors.filter((m) => m.enabled).length;
    const maxWorkers = Math.max(16, enabledCount);
    const state: WorkerPoolState = this.parkedAt
      ? "parked"
      : this.targetWorkers > 0
        ? "running"
        : "paused";
    return {
      target_workers: this.targetWorkers,
      active_workers: this.activeWorkerLoops,
      max_workers: maxWorkers,
      state,
      parked_reason: this.parkedReason,
      parked_cause: this.parkedCause,
      parked_at: this.parkedAt,
      resume_workers: this.resumeWorkers,
      provider_auth_runbook: this.providerAuthRunbook,
      park_events: Object.fromEntries(this.parkEventsByCause.entries()),
      run_pattern: this.runPattern,
      retry_limit: this.retryLimit,
      profiles: this.workerProfiles,
      metrics: this.getModelProviderMetrics(),
      eval_runs: this.getModelEvalRuns(),
    };
  }

  /** Park the worker pool cleanly (operator action or automatic provider/auth circuit breaker). */
  parkWorkers(reason: string, cause = "manual"): WorkerPoolSnapshot {
    if (!this.parkedAt) {
      this.resumeWorkers = this.targetWorkers > 0 ? this.targetWorkers : (this.resumeWorkers ?? 1);
      this.parkedAt = nowIso();
    }
    this.parkedReason = reason.trim() || "Worker pool parked";
    this.parkedCause = cause.trim() || "manual";
    this.parkEventsByCause.set(this.parkedCause, (this.parkEventsByCause.get(this.parkedCause) ?? 0) + 1);
    this.targetWorkers = 0;
    this.logWriter?.log(`PARKED worker pool (cause=${this.parkedCause}): ${this.parkedReason}`);
    if (this.db) {
      try {
        const runbookSuffix =
          this.parkedCause === "provider_auth" && this.providerAuthRunbook
            ? `\n\nRunbook:\n${this.providerAuthRunbook}`
            : "";
        const rec = this.db.appStore.recordNotification({
          repo_name: null,
          title: `Worker Pool Parked (${this.parkedCause})`,
          message: `${this.parkedReason}${runbookSuffix}`,
          priority: "urgent",
          tags: ["rotating_light", "pause_button"],
          channel: "internal",
          delivered: true,
        });
        this.recentNotifications = [rec, ...this.recentNotifications].slice(0, 150);
      } catch {
        // ignore notification persistence error
      }
    }
    this.scheduleNotify("workers_parked", true);
    return this.getWorkerPoolStatus();
  }

  /** Unpark the worker pool and restore saved (or requested) worker concurrency. */
  unparkWorkers(requestedWorkers?: number): WorkerPoolSnapshot {
    const restore =
      typeof requestedWorkers === "number" && Number.isInteger(requestedWorkers) && requestedWorkers > 0
        ? requestedWorkers
        : (this.resumeWorkers ?? Math.max(1, this.workerProfiles.length));
    this.parkedAt = null;
    this.parkedReason = null;
    this.parkedCause = null;
    this.consecutiveSystemicFailures = 0;
    this.repoCooldownUntilMs.clear();
    this.consecutiveFailuresByRepo.clear();
    this.logWriter?.log(`UNPARKED worker pool -> restoring ${restore} worker(s)`);
    return this.setWorkerCount(restore);
  }

  /** Dynamically update online worker run pattern and/or retry limit without restart. */
  setRunPattern(pattern: WorkerRunPattern, retryLimit?: number): WorkerPoolSnapshot {
    this.runPattern = parseWorkerRunPattern(pattern);
    if (typeof retryLimit === "number" && Number.isInteger(retryLimit) && retryLimit >= 1 && retryLimit <= 10) {
      this.retryLimit = retryLimit;
    }
    this.logWriter?.log(`Updated online worker run pattern to '${this.runPattern}' (retry_limit=${this.retryLimit})`);
    this.scheduleNotify("run_pattern_updated", true);
    return this.getWorkerPoolStatus();
  }

  getModelEvalRuns(): ModelEvalRunSnapshot[] {
    if (!this.db) return [];
    try {
      return this.db.appStore.listLatestModelEvalRuns();
    } catch {
      return [];
    }
  }

  getModelEvalHistory(limit = 50): ModelEvalRunSnapshot[] {
    if (!this.db) return [];
    try {
      return this.db.appStore.listModelEvalHistory(limit);
    } catch {
      return [];
    }
  }

  getOnlineAnalysis(limit = 200): OnlineAnalysisReport {
    const history = this.db ? this.db.appStore.listRecentProcessingHistory(limit) : [];
    return buildOnlineAnalysisReport({
      history,
      modelMetrics: this.getModelProviderMetrics(),
      evalRuns: this.getModelEvalRuns(),
      notifications: this.getNotifications({ limit: 100 }),
    });
  }

  triggerModelEvalRun(): { started: boolean; reason?: string } {
    if (this.workerProfiles.length === 0) {
      return { started: false, reason: "No worker_profiles configured" };
    }
    const evalScript = resolve(dirname(this.scriptPath), "model_eval.ts");
    const args = ["--import", "tsx", evalScript, this.configPath];
    if (this.dbPath) args.push("--db", this.dbPath);
    const child = spawn(process.execPath, args, {
      cwd: dirname(this.scriptPath),
      stdio: ["ignore", "pipe", "pipe"],
    });
    child.on("exit", (code) => {
      this.logWriter?.log(`Model comparison eval finished (exit=${code ?? -1})`);
      this.scheduleNotify("model_eval_complete", true);
    });
    return { started: true };
  }

  getModelProviderMetrics(): ModelProviderMetricSnapshot[] {
    if (this.db) {
      try {
        return this.db.appStore.listModelProviderMetrics();
      } catch {
        // fall through to in-memory summary
      }
    }
    const grouped = new Map<string, {
      provider: string;
      model: string;
      runs: number;
      successes: number;
      failures: number;
      totalDurationMs: number;
      lastSuccessAt: string | null;
      lastFailureAt: string | null;
      lastError: string | null;
    }>();
    for (const a of this.inMemoryModelAttempts) {
      const key = `${a.provider}/${a.model}`;
      const g = grouped.get(key) ?? {
        provider: a.provider,
        model: a.model,
        runs: 0,
        successes: 0,
        failures: 0,
        totalDurationMs: 0,
        lastSuccessAt: null,
        lastFailureAt: null,
        lastError: null,
      };
      g.runs += 1;
      g.totalDurationMs += a.duration_ms;
      if (a.success) {
        g.successes += 1;
        g.lastSuccessAt = a.created_at;
      } else {
        g.failures += 1;
        g.lastFailureAt = a.created_at;
        if (a.error_message) g.lastError = a.error_message;
      }
      grouped.set(key, g);
    }
    return [...grouped.values()]
      .sort((a, b) => b.runs - a.runs)
      .map((g) => ({
        provider: g.provider,
        model: g.model,
        runs: g.runs,
        successes: g.successes,
        failures: g.failures,
        success_rate: g.runs > 0 ? Math.round((g.successes / g.runs) * 1000) / 10 : 0,
        avg_duration_ms: g.runs > 0 ? Math.round(g.totalDurationMs / g.runs) : 0,
        last_success_at: g.lastSuccessAt,
        last_failure_at: g.lastFailureAt,
        last_error: g.lastError,
      }));
  }

  /** Dynamically scale the concurrent worker pool live without restarting the dashboard. */
  setWorkerCount(requested: number): WorkerPoolSnapshot {
    const enabledCount = this.monitors.filter((m) => m.enabled).length;
    const maxWorkers = Math.max(16, enabledCount);
    const clamped = Math.max(0, Math.min(maxWorkers, Math.floor(requested)));
    this.targetWorkers = clamped;
    this.logWriter?.log(`Scaled worker pool target to ${clamped} (active=${this.activeWorkerLoops})`);
    if (this.running) {
      this.ensureWorkerLoops();
    }
    this.scheduleNotify("workers_scaled", true);
    return this.getWorkerPoolStatus();
  }

  getRepoSnapshot(name: string): RepoSnapshot | null {
    const monitor = this.getMonitor(name);
    if (!monitor) return null;
    if (monitor.enabled) monitor.refreshWorkflowSnapshot();
    return monitor.toSnapshot();
  }

  startAll(): void {
    this.running = true;
    const enabled = this.monitors.filter((m) => m.enabled);

    if (this.workers && this.workers > 0) {
      this.targetWorkers = this.workers;
      for (const monitor of enabled) {
        void monitor.initializeStateTracker();
      }
      this.ensureWorkerLoops();
    } else {
      this.targetWorkers = enabled.length;
      for (const monitor of enabled) monitor.start();
    }

    this.workflowPollHandle = setInterval(() => {
      if (!this.running) return;
      void this.maybeProbeParkedProviderRecovery();
      this.scheduleNotify("heartbeat");
    }, 3000);
    this.workflowPollHandle.unref();
    this.scheduleNotify("started", true);
  }

  async maybeProbeParkedProviderRecovery(nowMs = Date.now()): Promise<boolean> {
    if (!this.parkedAt || this.parkedCause !== "provider_auth" || this.parkProbeInFlight) {
      return false;
    }
    if (nowMs - this.lastParkProbeAtMs < this.parkProbeIntervalMs) {
      return false;
    }
    const providers = [...new Set(
      this.workerProfiles.map((p) => p.provider.trim()).filter(Boolean),
    )];
    if (providers.length === 0) {
      const envProv = process.env["PI_PROVIDER"]?.trim();
      if (envProv) providers.push(envProv);
    }
    if (providers.length === 0) return false;

    this.parkProbeInFlight = true;
    this.lastParkProbeAtMs = nowMs;
    try {
      for (const provider of providers) {
        const ok = await this.probeProviderAuthFn(provider);
        if (!ok) return false;
      }
      if (!this.parkedAt || this.parkedCause !== "provider_auth") return false;
      this.unparkWorkers();
      if (this.db) {
        try {
          const rec = this.db.appStore.recordNotification({
            repo_name: null,
            title: "Worker Pool Automatically Unparked",
            message: `Provider credentials verified (${providers.join(", ")}); worker pool automatically resumed.`,
            priority: "default",
            tags: ["white_check_mark", "arrow_forward"],
            channel: "internal",
            delivered: true,
          });
          this.recentNotifications = [rec, ...this.recentNotifications].slice(0, 150);
        } catch {
          // ignore notification persistence error
        }
      }
      return true;
    } finally {
      this.parkProbeInFlight = false;
    }
  }

  private ensureWorkerLoops(): void {
    while (this.running && this.activeWorkerLoops < this.targetWorkers) {
      const slotIndex = this.nextWorkerSlot++;
      this.activeWorkerLoops += 1;
      void this.runDynamicWorker(slotIndex);
    }
  }

  private pickNextAvailableMonitor(nowMs = Date.now()): RepoMonitor | null {
    const enabled = this.monitors.filter((m) => m.enabled && m.status !== "stopped");
    if (enabled.length === 0) return null;
    for (let i = 0; i < enabled.length; i++) {
      const idx = (this.dispatchCursor + i) % enabled.length;
      const candidate = enabled[idx]!;
      if (this.inFlightRepos.has(candidate.name)) continue;
      const cooldownUntil = this.repoCooldownUntilMs.get(candidate.name) ?? 0;
      if (cooldownUntil > nowMs) continue;
      this.dispatchCursor = (idx + 1) % enabled.length;
      return candidate;
    }
    return null;
  }

  private recordModelPassOutcome(
    repoName: string,
    prNumber: number | null,
    profile: WorkerProfileSnapshot | null,
    success: boolean,
    durationMs: number,
    errorMessage: string | null,
    agentDurationMs?: number | null,
  ): void {
    const provider = profile?.provider ?? (process.env["PI_PROVIDER"]?.trim() || "default");
    const model = profile?.model ?? (process.env["PI_MODEL"]?.trim() || "default");
    const createdAt = nowIso();

    if (profile) {
      if (success) {
        this.failedProfileCountsByRepo.delete(repoName);
        this.consecutiveSystemicFailures = 0;
      } else {
        const counts = this.failedProfileCountsByRepo.get(repoName) ?? new Map<string, number>();
        const key = workerProfileKey(profile);
        counts.set(key, (counts.get(key) ?? 0) + 1);
        this.failedProfileCountsByRepo.set(repoName, counts);
      }
    }

    if (!success) {
      const systemic = detectSystemicProviderFailure(errorMessage, agentDurationMs ?? durationMs);
      if (systemic.isSystemic) {
        this.consecutiveSystemicFailures += 1;
        const threshold = systemic.cause === "provider_auth" ? 1 : 2;
        if (this.consecutiveSystemicFailures >= threshold && !this.parkedAt) {
          this.parkWorkers(systemic.reason, systemic.cause);
        }
      } else {
        this.consecutiveSystemicFailures = 0;
        const repoFails = (this.consecutiveFailuresByRepo.get(repoName) ?? 0) + 1;
        this.consecutiveFailuresByRepo.set(repoName, repoFails);
        const cooldownMs = computeRepoFailureCooldownMs(repoFails);
        if (cooldownMs > 0) {
          this.repoCooldownUntilMs.set(repoName, Date.now() + cooldownMs);
        }
      }
    } else {
      this.consecutiveSystemicFailures = 0;
      this.consecutiveFailuresByRepo.delete(repoName);
      this.repoCooldownUntilMs.delete(repoName);
    }

    this.inMemoryModelAttempts.push({
      provider,
      model,
      success,
      duration_ms: durationMs,
      error_message: errorMessage,
      created_at: createdAt,
    });
    if (this.inMemoryModelAttempts.length > 500) {
      this.inMemoryModelAttempts.splice(0, this.inMemoryModelAttempts.length - 500);
    }

    if (this.db) {
      try {
        this.db.appStore.recordModelAttempt({
          repo_name: repoName,
          pr_number: prNumber,
          provider,
          model,
          success,
          duration_ms: durationMs,
          error_message: errorMessage,
          created_at: createdAt,
        });
      } catch {
        // ignore metric persistence error
      }
    }
  }

  private async runDynamicWorker(slotIndex: number): Promise<void> {
    try {
      while (this.running && this.activeWorkerLoops <= this.targetWorkers) {
        const monitor = this.pickNextAvailableMonitor();
        if (!monitor) {
          await new Promise((r) => setTimeout(r, Math.max(1000, this.passDelaySeconds * 1000)));
          continue;
        }
        const failureCounts = this.failedProfileCountsByRepo.get(monitor.name) ?? new Map<string, number>();
        const plan = planWorkerDispatch({
          pattern: this.runPattern,
          slotIndex,
          profiles: this.workerProfiles,
          failureCounts,
          retryLimit: this.retryLimit,
        });
        const profile = plan.primary;
        const extraEnv: Record<string, string> | undefined = profile
          ? { PI_PROVIDER: profile.provider, PI_MODEL: profile.model }
          : undefined;
        if (profile && plan.failedOver) {
          this.logWriter?.log(
            `Worker #${slotIndex + 1} [${this.runPattern}] failing over ${monitor.name} to ${workerProfileKey(profile)}`,
          );
        } else if (profile && plan.retryingSame) {
          this.logWriter?.log(
            `Worker #${slotIndex + 1} [retry] retrying ${monitor.name} on ${workerProfileKey(profile)}`,
          );
        }

        const prevFailures = monitor.stats.failures;
        const prevProcessed = monitor.stats.prs_processed;
        const startedAt = Date.now();
        this.inFlightRepos.add(monitor.name);
        try {
          const exitCode = await monitor.runBoundedPass(extraEnv);
          const durationMs = Date.now() - startedAt;
          const hadPrActivity = monitor.stats.prs_processed > prevProcessed || exitCode !== 0 || monitor.stats.failures > prevFailures;
          if (hadPrActivity) {
            const success = exitCode === 0 && monitor.stats.failures === prevFailures;
            const prNum = monitor.lastProcessedPr ?? (typeof monitor.current_pr === "number" ? monitor.current_pr : null);
            const failureReason = success
              ? null
              : (monitor.lastFailureReason || (monitor.status.startsWith("error") ? monitor.status : `exit code ${exitCode}`));
            this.recordModelPassOutcome(
              monitor.name,
              prNum,
              profile,
              success,
              durationMs,
              failureReason,
              monitor.lastAgentDurationMs,
            );
          }

          // Side-by-side online comparison: execute shadow profiles in safe non-mutating --dry-run mode.
          if (!this.parkedAt && this.runPattern === "side_by_side" && plan.shadowProfiles.length > 0 && hadPrActivity) {
            for (const shadow of plan.shadowProfiles) {
              const shadowStart = Date.now();
              this.logWriter?.log(
                `Worker #${slotIndex + 1} [side_by_side] running non-mutating shadow comparison for ${monitor.name} on ${workerProfileKey(shadow)}`,
              );
              const shadowExit = await monitor.runBoundedPass(
                { PI_PROVIDER: shadow.provider, PI_MODEL: shadow.model, MERGE_GOD_DRY_RUN: "1" },
                ["--dry-run"],
              );
              const shadowDur = Date.now() - shadowStart;
              const prNum = typeof monitor.current_pr === "number" ? monitor.current_pr : null;
              this.recordModelPassOutcome(
                monitor.name,
                prNum,
                shadow,
                shadowExit === 0,
                shadowDur,
                shadowExit === 0 ? null : `shadow exit code ${shadowExit}`,
              );
            }
          }
        } finally {
          this.inFlightRepos.delete(monitor.name);
        }
        if (!this.running || this.parkedAt || this.activeWorkerLoops > this.targetWorkers) break;
        await new Promise((r) => setTimeout(r, this.passDelaySeconds * 1000));
      }
    } finally {
      this.activeWorkerLoops = Math.max(0, this.activeWorkerLoops - 1);
      this.scheduleNotify("worker_exited");
    }
  }

  stopAll(): void {
    this.running = false;
    if (this.workflowPollHandle) {
      clearInterval(this.workflowPollHandle);
      this.workflowPollHandle = null;
    }
    if (this.notifyTimer) {
      clearTimeout(this.notifyTimer);
      this.notifyTimer = null;
    }
    for (const monitor of this.monitors) monitor.stop();
  }

  async refreshRepo(name: string, fetchFirst = true): Promise<boolean> {
    const monitor = this.getMonitor(name);
    if (!monitor) return false;
    const ok = await monitor.refreshRepositoryState(fetchFirst);
    this.scheduleNotify(`${name}:refresh`, true);
    return ok;
  }

  async refreshAll(fetchFirst = true): Promise<void> {
    const enabled = this.monitors.filter((m) => m.enabled);
    await Promise.all(enabled.map((m) => m.refreshRepositoryState(fetchFirst)));
    this.scheduleNotify("refresh_all", true);
  }

  confirmRepo(name: string, approved: boolean): boolean {
    const monitor = this.getMonitor(name);
    if (!monitor) return false;
    const ok = monitor.sendConfirmationResponse(approved);
    this.scheduleNotify(`${name}:confirmation`, true);
    return ok;
  }

  startRepo(name: string): boolean {
    const monitor = this.getMonitor(name);
    if (!monitor) return false;
    this.repoCooldownUntilMs.delete(name);
    this.consecutiveFailuresByRepo.delete(name);
    const ok = monitor.start();
    this.scheduleNotify(`${name}:start`, true);
    return ok;
  }

  stopRepo(name: string): boolean {
    const monitor = this.getMonitor(name);
    if (!monitor) return false;
    monitor.stop();
    this.scheduleNotify(`${name}:stop`, true);
    return true;
  }

  /** Stop any current run for a repository and immediately re-fire a fresh cycle. */
  restartRepo(name: string): boolean {
    const monitor = this.getMonitor(name);
    if (!monitor || !monitor.enabled) return false;
    this.repoCooldownUntilMs.delete(name);
    this.consecutiveFailuresByRepo.delete(name);
    monitor.stop();
    monitor.processingPR = null;
    monitor.processingIssue = null;
    monitor.agentRunning = false;
    monitor.agentTelemetry = null;
    monitor.pending_confirmation = null;
    monitor.current_action = "Restarting run…";
    monitor.logs.append("Operator requested a restart");
    const ok = monitor.start();
    this.scheduleNotify(`${name}:restart`, true);
    return ok;
  }

  /** Concise check-in list of all active / in-flight PR and agent runs. */
  getActiveRuns(): Array<{
    repo_name: string;
    status: string;
    pr_number: number | string | null;
    pr_title: string | null;
    issue_number: number | null;
    issue_title: string | null;
    mode: string | null;
    agent_running: boolean;
    started_at: string | null;
    elapsed_seconds: number | null;
    current_action: string | null;
    model: string | null;
    provider: string | null;
    tool_calls_total: number;
    tool_calls_failed: number;
    restarts: number;
    last_tool: string | null;
    last_tool_detail: string | null;
    last_activity_age_seconds: number | null;
    recent_tools: AgentTelemetrySnapshot["recent_tools"];
  }> {
    const now = Date.now();
    const runs = [];
    for (const monitor of this.monitors) {
      if (!monitor.processingPR && !monitor.processingIssue && !monitor.agentRunning) continue;
      const startedAt = monitor.processingPR?.started_at ?? monitor.processingIssue?.started_at ?? monitor.currentAgentInvocation?.timestamp.toISOString() ?? null;
      const startedMs = startedAt ? Date.parse(startedAt) : NaN;
      const tel = monitor.agentTelemetry;
      const lastActMs = tel?.last_activity_at ? Date.parse(tel.last_activity_at) : NaN;
      runs.push({
        repo_name: monitor.name,
        status: monitor.status,
        pr_number: monitor.processingPR?.number ?? monitor.currentAgentInvocation?.pr_number ?? null,
        pr_title: monitor.processingPR?.title ?? null,
        issue_number: monitor.processingIssue?.number ?? null,
        issue_title: monitor.processingIssue?.title ?? null,
        mode: monitor.processingPR?.mode ?? (monitor.processingIssue ? "for-impl" : monitor.currentAgentInvocation?.mode ?? null),
        agent_running: monitor.agentRunning,
        started_at: startedAt,
        elapsed_seconds: Number.isFinite(startedMs) ? Math.max(0, Math.round((now - startedMs) / 1000)) : null,
        current_action: monitor.current_action,
        model: tel?.model ?? null,
        provider: tel?.provider ?? null,
        tool_calls_total: tel?.tool_calls_total ?? 0,
        tool_calls_failed: tel?.tool_calls_failed ?? 0,
        restarts: tel?.restarts ?? 0,
        last_tool: tel?.last_tool ?? null,
        last_tool_detail: tel?.last_tool_detail ?? null,
        last_activity_age_seconds: Number.isFinite(lastActMs) ? Math.max(0, Math.round((now - lastActMs) / 1000)) : null,
        recent_tools: tel ? [...tel.recent_tools] : [],
      });
    }
    return runs;
  }

  validateRepo(monitor: RepoMonitor): RepoValidationResult {
    const result: RepoValidationResult = {
      name: monitor.name,
      path: monitor.path,
      enabled: monitor.enabled,
      valid: true,
      warnings: [],
      errors: [],
    };
    if (!monitor.enabled) {
      result.warnings.push("Repository is disabled");
      return result;
    }
    if (!existsSync(monitor.path)) {
      result.valid = false;
      result.errors.push(`Path does not exist: ${monitor.path}`);
      return result;
    }
    let stat: Stats;
    try {
      stat = statSync(monitor.path);
    } catch {
      result.valid = false;
      result.errors.push(`Path is not a directory: ${monitor.path}`);
      return result;
    }
    if (!stat.isDirectory()) {
      result.valid = false;
      result.errors.push(`Path is not a directory: ${monitor.path}`);
      return result;
    }
    if (!existsSync(resolve(monitor.path, ".git"))) {
      result.valid = false;
      result.errors.push("Not a git repository (no .git directory)");
      return result;
    }
    try {
      new ExecutionPolicy().runCommandSync("gh", ["auth", "status"], {
        timeoutMs: 5000,
        stdio: "ignore",
      });
    } catch {
      result.warnings.push("GitHub CLI (gh) may not be authenticated");
    }
    return result;
  }

  performDryRun(): { ok: boolean; results: RepoValidationResult[]; scriptError?: string } {
    if (this.monitors.length === 0) {
      return { ok: false, results: [], scriptError: "No repositories configured" };
    }
    if (!existsSync(this.scriptPath)) {
      return { ok: false, results: [], scriptError: `pr-loop.ts not found at ${this.scriptPath}` };
    }
    try {
      const stat = statSync(this.scriptPath);
      if (!stat.isFile()) {
        return { ok: false, results: [], scriptError: `${this.scriptPath} is not a file` };
      }
      accessSync(this.scriptPath, fsConstants.R_OK);
    } catch {
      return { ok: false, results: [], scriptError: `${this.scriptPath} is not readable` };
    }

    const results = this.monitors.map((m) => this.validateRepo(m));
    const hasErrors = results.some((r) => r.enabled && !r.valid);
    return { ok: !hasErrors, results };
  }
}

async function confirmAsk(question: string, defaultValue: boolean): Promise<boolean> {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  try {
    const hint = defaultValue ? "[Y/n]" : "[y/N]";
    const answer = await rl.question(`${question} ${hint} `);
    const a = answer.trim().toLowerCase();
    if (a === "") return defaultValue;
    return a === "y" || a === "yes";
  } finally {
    rl.close();
  }
}

async function promptAsk(question: string, defaultValue?: string): Promise<string> {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  try {
    const suffix = defaultValue !== undefined ? ` (default: ${defaultValue}) ` : " ";
    const answer = await rl.question(question + suffix);
    const trimmed = answer.trim();
    return trimmed || (defaultValue ?? "");
  } finally {
    rl.close();
  }
}

export async function bootstrapConfig(configPath: string): Promise<boolean> {
  console.log(`\nNo configuration file found at: ${configPath}`);
  if (!(await confirmAsk("Create a configuration file now?", true))) {
    return false;
  }

  const repos: Array<{ path: string; name: string; enabled: boolean }> = [];
  while (true) {
    let repoPath = "";
    while (!repoPath) {
      repoPath = await promptAsk("  Repository path (absolute path)", "");
      if (repoPath) repoPath = resolve(repoPath);
    }
    const repoName = await promptAsk("  Repository name (display name)", basename(repoPath));
    const enabled = await confirmAsk("  Enable this repository?", true);
    repos.push({ path: repoPath, name: repoName, enabled });
    if (!(await confirmAsk("Add another repository?", false))) break;
  }

  if (!(await confirmAsk(`Save configuration to ${configPath}?`, true))) {
    return false;
  }

  mkdirSync(dirname(configPath), { recursive: true });
  const header =
    "# merge-god Configuration File\n" +
    `# Created: ${new Date().toISOString().replace("T", " ").slice(0, 19)} UTC\n\n`;
  writeFileSync(configPath, header + YAML.stringify({ repos }));
  return confirmAsk("Validate configuration now (dry-run)?", true);
}
