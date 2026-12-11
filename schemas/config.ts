import { z } from "zod";

export const approvalPolicySchema = z.enum(["all", "landing_only", "none"]);

export const repositoryConfigSchema = z.looseObject({
  path: z.string().trim().min(1).optional(),
  repo: z.string().trim().min(1).optional(),
  name: z.string().trim().min(1).optional(),
  enabled: z.boolean().optional(),
  watch_issues: z.boolean().optional(),
  interactive: z.boolean().optional(),
  approval_policy: approvalPolicySchema.optional(),
  skills: z.array(z.string().trim().min(1)).optional(),
  guidance: z.string().trim().min(1).optional(),
  external_commandments: z.string().trim().min(1).optional(),
  max_agent_minutes: z.number().positive().optional(),
  max_tool_calls: z.number().int().positive().optional(),
  pi_stall_seconds: z.number().positive().optional(),
  pi_max_restarts: z.number().int().min(0).optional(),
  auto_triage_limit: z.number().int().min(0).optional(),
});

export const operatorConfigSchema = z.looseObject({
  repos: z.array(repositoryConfigSchema),
  approval_policy: approvalPolicySchema.optional(),
  skills: z.array(z.string().trim().min(1)).optional(),
  guidance: z.string().trim().min(1).optional(),
  commandments_dir: z.string().trim().min(1).optional(),
  max_agent_minutes: z.number().positive().optional(),
  max_tool_calls: z.number().int().positive().optional(),
  pi_stall_seconds: z.number().positive().optional(),
  pi_max_restarts: z.number().int().min(0).optional(),
  auto_triage_limit: z.number().int().min(0).optional(),
});

export type RepositoryConfig = z.infer<typeof repositoryConfigSchema>;
export type OperatorConfig = z.infer<typeof operatorConfigSchema>;

export function parseOperatorConfig(input: unknown): OperatorConfig {
  const result = operatorConfigSchema.safeParse(input);
  if (!result.success) throw new Error(`Invalid operator config:\n${z.prettifyError(result.error)}`);
  return result.data;
}
