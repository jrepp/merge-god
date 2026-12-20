/**
 * Pure PR processing-state label policy.
 *
 * Side-effectful callers create, add, and remove labels. This module only owns
 * the stable state vocabulary and deterministic label selection rules.
 */

export type PrProcessingState =
  | "ready"
  | "processing"
  | "embarked"
  | "blocked"
  | "changes_requested"
  | "failed"
  | "failed:compliance"
  | "failed:security"
  | "complete";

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
  changes_requested: {
    name: "merge:changes-requested",
    color: "C2410C",
    description: "Published blocking review findings; parked pending changes and re-review",
  },
  failed: {
    name: "merge:failed",
    color: "BE123C",
    description: "merge-god processing failed",
  },
  "failed:compliance": {
    name: "failed:compliance",
    color: "9F1239",
    description: "merge-god detected failing compliance, SOX, audit, or governance policy checks",
  },
  "failed:security": {
    name: "failed:security",
    color: "881337",
    description: "merge-god detected failing security, vulnerability, or secret-scanning checks",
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
  "changes_requested",
  "failed",
  "failed:compliance",
  "failed:security",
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
  const parked = PR_STATE_LABELS.changes_requested.name;
  if (labels.some((label) => normalizedLabel(label) === parked)) return parked;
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

export function isSecurityFailureText(text: string): boolean {
  return /\b(security finding|security check|security scan|vulnerability|vulnerabilities|cve-\d{4}-\d+|cwe-\d+|codeql|snyk|trivy|mend|gosec|bandit|semgrep|secret scan|secrets? detected|vault radar|sbom|supply[- ]chain)\b/i.test(
    text,
  );
}

export function isComplianceFailureText(text: string): boolean {
  return /\b(sox|compliance|soc2|hipaa|gdpr|dco|cla|signed-off-by|license check|policy check|governance|audit trail|change[- ]management|jira tracking|associated jira|release[- ]label)\b/i.test(
    text,
  );
}

export function isProviderAuthFailureText(text: string): boolean {
  return /\b(401|provider http 401|provider http 403|unauthorized|credential helper|cred-helper|invalid api key|api key auth failed|failed to resolve api key|missing api key|no api key|provider authentication failed|authentication failed for provider|auth failed for provider|token expired|re-authenticate|possible expired session)\b/i.test(
    text,
  );
}

export function isProviderUnreachableFailureText(text: string): boolean {
  return /\b(econnrefused|enotfound|econnreset|etimedout|502 bad gateway|503 service unavailable|504 gateway timeout|provider http 50[0234]|provider auto-retry exhausted|model provider unreachable|provider unreachable)\b/i.test(
    text,
  );
}

export function isSystemicProviderErrorText(text: string): boolean {
  return isProviderAuthFailureText(text) || isProviderUnreachableFailureText(text);
}

export interface PrAgentStateDecisionLike {
  success?: boolean;
  failure_state?: "blocked" | "changes_requested" | "failed" | "failed:compliance" | "failed:security" | null;
  retry_exhausted?: boolean;
}

export function prStateFromAgentDecision(decision: PrAgentStateDecisionLike): PrProcessingState {
  if (decision.success) return "complete";
  if (decision.failure_state === "failed:security") return "failed:security";
  if (decision.failure_state === "failed:compliance") return "failed:compliance";
  if (decision.failure_state === "changes_requested") return "changes_requested";
  if (decision.failure_state === "blocked") return "blocked";
  if (decision.retry_exhausted) return "failed";
  return "ready";
}
