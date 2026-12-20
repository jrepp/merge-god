export const COORDINATOR_INTERVAL_MS = 30 * 60 * 1000;

export const COORDINATOR_PROMPT = `Scheduled merge-god coordinator check-in.
This is a trusted-team delivery workflow. Review against the PR owner's intent
and project semantics, fix bounded defects, and aim to land. Block for material
breakage or misalignment, not optional polish or invented process requirements.
Inspect the configured merge-god service and workers: process and HTTP health,
recent logs, queue progress, stuck or failed work, and PR branch/CI state.
Compare outcomes since the previous check-in: completions, failures, retries,
duration, token usage, and cost where recorded. Distinguish stale database state
from live workers, and report missing evidence rather than assuming success.
Read .agents/skills/promptfoo-eval/SKILL.md and run npm run prompt:eval.
This is an offline render-contract check, not a live model performance evaluation.
Use anonymized structural fixtures for regressions; never copy secrets, internal
URLs, local paths, or personal data into eval fixtures. Run paid evaluations only
with an already approved provider and spending scope.
For corrective work, respect existing user authorization, repository instructions,
and PR label gates. Validate focused changes before pushing to the authorized PR
branch on origin. Never force-push, push directly to main, bypass CI/review gates,
or start/restart services or expand the worker fleet without authorization.
The timer itself grants no new permission to commit, push, merge, or spend.
End with a concise report of evidence, evaluation results, actions, and blockers.
Do not wait or create another timer; the project-local hook schedules the next check.`;

type CoordinatorContext = {
  cwd: string;
  mode: string;
  hasUI: boolean;
  isIdle(): boolean;
  hasPendingMessages(): boolean;
  sessionManager: { getBranch(): ReadonlyArray<unknown> };
  ui: {
    notify(message: string, level: "info" | "warning" | "error"): void;
    setStatus(key: string, text: string | undefined): void;
  };
};

type CoordinatorAPI = {
  on(event: "session_start" | "session_tree" | "session_shutdown" | "agent_settled",
    handler: (event: { aborted?: boolean }, ctx: CoordinatorContext) => void): unknown;
  registerCommand(name: string, command: {
    description: string;
    handler(args: string, ctx: CoordinatorContext): Promise<void>;
  }): void;
  appendEntry(type: string, data: { enabled: boolean }): void;
  sendMessage(message: { customType: string; content: string; display: boolean },
    options: { triggerTurn: boolean; deliverAs: "followUp" }): void;
};

type CoordinatorDependencies = {
  isCoordinatorContext(ctx: CoordinatorContext): boolean;
  now(): number;
  schedule(callback: () => void, interval: number): () => void;
};

const STATE_TYPE = "merge-god-coordinator";

function restoreEnabled(entries: ReadonlyArray<unknown>): boolean {
  let enabled = true;
  for (const entry of entries) {
    if (!entry || typeof entry !== "object") continue;
    const value = entry as { type?: string; customType?: string; data?: { enabled?: unknown } };
    if (value.type === "custom" && value.customType === STATE_TYPE &&
        typeof value.data?.enabled === "boolean") {
      enabled = value.data.enabled;
    }
  }
  return enabled;
}

export function registerCoordinator(pi: CoordinatorAPI, dependencies: CoordinatorDependencies): void {
  let enabled = false;
  let pending = false;
  let cancel: (() => void) | undefined;
  let nextCheck: number | undefined;

  function status(ctx: CoordinatorContext): string {
    const text = pending ? "check due; waiting for idle" : enabled
      ? `next check ${new Date(nextCheck!).toISOString()}` : "stopped";
    const message = `merge-god coordinator: ${text}`;
    if (ctx.hasUI) ctx.ui.setStatus(STATE_TYPE, message);
    return message;
  }

  function flush(ctx: CoordinatorContext): void {
    if (!pending || !dependencies.isCoordinatorContext(ctx) ||
        !ctx.isIdle() || ctx.hasPendingMessages()) return;
    pending = false;
    try {
      pi.sendMessage({ customType: STATE_TYPE, content: COORDINATOR_PROMPT, display: true },
        { triggerTurn: true, deliverAs: "followUp" });
    } catch (error) {
      if (ctx.hasUI) ctx.ui.notify(`Coordinator check failed: ${String(error)}`, "error");
    }
    status(ctx);
  }

  function stop(): void {
    cancel?.();
    cancel = undefined;
    enabled = false;
    pending = false;
    nextCheck = undefined;
  }

  function start(ctx: CoordinatorContext): void {
    stop();
    enabled = true;
    nextCheck = dependencies.now() + COORDINATOR_INTERVAL_MS;
    cancel = dependencies.schedule(() => {
      if (!enabled) return;
      nextCheck = dependencies.now() + COORDINATOR_INTERVAL_MS;
      pending = true;
      flush(ctx);
      status(ctx);
    }, COORDINATOR_INTERVAL_MS);
    status(ctx);
  }

  function restore(_event: unknown, ctx: CoordinatorContext): void {
    stop();
    if (!dependencies.isCoordinatorContext(ctx)) return;
    if (restoreEnabled(ctx.sessionManager.getBranch())) start(ctx);
    else status(ctx);
  }

  pi.on("session_start", restore);
  pi.on("session_tree", restore);
  pi.on("session_shutdown", (_event, ctx) => {
    stop();
    if (ctx.hasUI) ctx.ui.setStatus(STATE_TYPE, undefined);
  });
  pi.on("agent_settled", (event, ctx) => {
    if (event.aborted) pending = false;
    else flush(ctx);
    if (dependencies.isCoordinatorContext(ctx)) status(ctx);
  });

  pi.registerCommand("mg-coordinator", {
    description: "Coordinator check-ins every 30 minutes: start | stop | status | now",
    async handler(args, ctx) {
      if (!dependencies.isCoordinatorContext(ctx)) {
        if (ctx.hasUI) ctx.ui.notify("Coordinator is only available in interactive sessions at the project root, not PR workers.", "warning");
        return;
      }
      switch (args.trim() || "status") {
        case "start":
          start(ctx);
          pi.appendEntry(STATE_TYPE, { enabled: true });
          break;
        case "stop":
          stop();
          pi.appendEntry(STATE_TYPE, { enabled: false });
          break;
        case "now":
          pending = true;
          flush(ctx);
          break;
        case "status":
          break;
        default:
          ctx.ui.notify("Usage: /mg-coordinator start | stop | status | now", "warning");
          return;
      }
      ctx.ui.notify(status(ctx), "info");
    },
  });
}
