/**
 * Pure PR processing-state label policy.
 *
 * Side-effectful callers create, add, and remove labels. This module only owns
 * the stable state vocabulary and deterministic label selection rules.
 */

export type PrProcessingState = "ready" | "processing" | "embarked" | "blocked" | "failed" | "complete";

export interface PrStateLabelDefinition {
  name: string;
  color: string;
  description: string;
}

export const PR_STATE_LABELS: Record<PrProcessingState, PrStateLabelDefinition> = {
  ready: {
    name: "merge:ready",
    color: "0D6E6E",
    description: "merge-god may process or embark this PR",
  },
  processing: {
    name: "merge:processing",
    color: "026AA2",
    description: "merge-god is actively processing this PR",
  },
  embarked: {
    name: "merge:embarked",
    color: "6B21A8",
    description: "merge-god included this PR in an embark cohort",
  },
  blocked: {
    name: "merge:blocked",
    color: "C2410C",
    description: "merge-god is blocked and needs human input or external state",
  },
  failed: {
    name: "merge:failed",
    color: "BE123C",
    description: "merge-god processing failed",
  },
  complete: {
    name: "merge:complete",
    color: "115E59",
    description: "merge-god completed processing for this PR",
  },
};

export const ACTIVE_PR_PROCESSING_STATES: PrProcessingState[] = [
  "processing",
  "embarked",
  "blocked",
  "failed",
  "complete",
];

function normalizedLabel(value: unknown): string {
  return typeof value === "string" ? value.trim().toLowerCase() : "";
}

export function prStateLabel(state: PrProcessingState): PrStateLabelDefinition {
  return PR_STATE_LABELS[state];
}

export function prStateLabelNames(states: PrProcessingState[] = Object.keys(PR_STATE_LABELS) as PrProcessingState[]): string[] {
  return states.map((state) => prStateLabel(state).name);
}

export function isPrStateLabel(value: unknown): boolean {
  const label = normalizedLabel(value);
  return prStateLabelNames().includes(label);
}

export function activePrStateLabel(labels: unknown[]): string | null {
  const activeLabels = prStateLabelNames(ACTIVE_PR_PROCESSING_STATES);
  for (const labelRaw of labels) {
    const label = normalizedLabel(labelRaw);
    if (activeLabels.includes(label)) return label;
  }
  return null;
}

export const DEFAULT_STALE_PROCESSING_MINUTES = 45;

/**
 * Determine whether a `merge:processing` label is stale (likely orphaned by a
 * crashed or restarted worker) based on the PR's `updatedAt` timestamp.
 */
export function isStaleProcessingLabel(
  stateLabel: string | null | undefined,
  updatedAtIso: unknown,
  staleMinutes = DEFAULT_STALE_PROCESSING_MINUTES,
  nowMs = Date.now(),
): boolean {
  if (normalizedLabel(stateLabel) !== PR_STATE_LABELS.processing.name) return false;
  if (typeof updatedAtIso !== "string" || !updatedAtIso.trim()) return false;
  const updatedMs = Date.parse(updatedAtIso);
  if (!Number.isFinite(updatedMs)) return false;
  const thresholdMs = Math.max(1, staleMinutes) * 60 * 1000;
  return nowMs - updatedMs >= thresholdMs;
}

export function stalePrStateLabelNames(targetState: PrProcessingState): string[] {
  const targetLabel = prStateLabel(targetState).name;
  return prStateLabelNames().filter((label) => label !== targetLabel);
}

export interface PrAgentStateDecisionLike {
  success?: boolean;
  failure_state?: "blocked" | "failed" | null;
}

export function prStateFromAgentDecision(decision: PrAgentStateDecisionLike): PrProcessingState {
  if (decision.success) return "complete";
  if (decision.failure_state === "blocked") return "blocked";
  return "ready";
}
