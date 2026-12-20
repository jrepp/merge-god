export const PI_TOOL_NAMES = {
  context: "mg_context",
  activity: "mg_activity",
  follow_up: "mg_follow_up",
  complete: "mg_complete",
} as const;

export type PiToolName = typeof PI_TOOL_NAMES[keyof typeof PI_TOOL_NAMES];

export const PI_CONTEXT_VIEWS = [
  "work",
  "trajectory",
  "trajectory_full",
  "tooling",
  "health",
] as const;

export const PI_ACTIVITY_ACTIONS = [
  "event",
  "observe",
  "heartbeat",
  "propose",
  "create_child",
  "close_activity",
  "review",
] as const;

export const PI_TOOL_SURFACE = Object.values(PI_TOOL_NAMES);

export const PI_AGENT_INSTRUCTION =
  "You are merge-god's agent in an isolated worktree. " +
  `Call ${PI_TOOL_NAMES.context} view=work and follow its policies. ` +
  `For PRs, publish a current-head inline/semantic review with ${PI_TOOL_NAMES.activity} action=review before merging. ` +
  "Blocking reviews publish findings, then park and end the run: stop. " +
  `Otherwise call ${PI_TOOL_NAMES.complete} exactly once. Use ${PI_TOOL_NAMES.follow_up} only for grounded remediation PRs.`;
