/**
 * Cross-repository merge guidance consistency audit.
 *
 * Inspects every configured repository for canonical merge rules
 * (`commandments.yaml` vs legacy aliases), agent context (`AGENTS.md` /
 * `CLAUDE.md`), repo-local skill directories (`.agents/skills`, `.pi/skills`,
 * `.claude/skills`, `skills-src`), and PR contribution templates.
 */

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import YAML from "yaml";

import { parseOperatorConfig } from "./schemas/config";

const CANONICAL_RULES_FILE = "commandments.yaml";
const LEGACY_RULES_FILES = [".commandments.yaml", ".merge-rules.yaml"];
const AGENT_CONTEXT_FILES = ["AGENTS.md", "CLAUDE.md"];
const PR_GUIDELINE_FILES = [
  "CONTRIBUTING.md",
  ".github/CONTRIBUTING.md",
  ".github/PULL_REQUEST_TEMPLATE.md",
  "PULL_REQUEST_TEMPLATE.md",
];
const SKILL_ROOT_CANDIDATES = [
  ".agents/skills",
  ".pi/skills",
  ".claude/skills",
  "skills-src",
];

export type GuidanceDriftCode =
  | "missing_repo_path"
  | "missing_commandments"
  | "legacy_rules_alias"
  | "missing_agents_md"
  | "missing_pr_guidelines"
  | "empty_commandments";

export interface RepoGuidanceAudit {
  name: string;
  path: string;
  enabled: boolean;
  rules_file: string | null;
  rules_canonical: boolean;
  agent_context_files: string[];
  pr_guideline_files: string[];
  skill_dirs: string[];
  discovered_skills: string[];
  drift: GuidanceDriftCode[];
  compliant: boolean;
  recommendations: string[];
}

export interface FleetGuidanceAuditReport {
  generated_at: string;
  config_path: string;
  bundle_redacted: boolean;
  summary: {
    total: number;
    enabled: number;
    compliant: number;
    drifted: number;
    with_canonical_commandments: number;
    with_agents_md: number;
    with_skills: number;
    drift_counts: Record<string, number>;
  };
  repos: RepoGuidanceAudit[];
}

/** Discover skill directories and skill names within a repository checkout. */
export function discoverRepoSkills(repoPath: string): { skillDirs: string[]; skills: string[] } {
  const skillDirs: string[] = [];
  const skills: string[] = [];

  for (const rel of SKILL_ROOT_CANDIDATES) {
    const abs = join(repoPath, rel);
    if (!existsSync(abs)) continue;
    try {
      if (!statSync(abs).isDirectory()) continue;
      skillDirs.push(rel);
      for (const entry of readdirSync(abs, { withFileTypes: true })) {
        if (entry.name.startsWith(".")) continue;
        if (entry.isDirectory()) {
          const skillMd = join(abs, entry.name, "SKILL.md");
          if (existsSync(skillMd)) {
            skills.push(`${rel}/${entry.name}`);
          } else {
            skills.push(`${rel}/${entry.name}`);
          }
        }
      }
    } catch {
      // ignore unreadable directories
    }
  }

  return { skillDirs, skills: skills.sort() };
}

export function auditSingleRepoGuidance(opts: {
  name: string;
  repoPath: string;
  enabled: boolean;
  configuredGuidance?: string | null;
  configuredSkills?: string[];
  bundle?: boolean;
}): RepoGuidanceAudit {
  const displayPath = opts.bundle ? `<repo:${opts.name}>` : opts.repoPath;
  if (!opts.enabled) {
    return {
      name: opts.name,
      path: displayPath,
      enabled: false,
      rules_file: null,
      rules_canonical: false,
      agent_context_files: [],
      pr_guideline_files: [],
      skill_dirs: [],
      discovered_skills: [],
      drift: [],
      compliant: true,
      recommendations: [],
    };
  }

  if (!opts.repoPath || !existsSync(opts.repoPath)) {
    return {
      name: opts.name,
      path: displayPath,
      enabled: true,
      rules_file: null,
      rules_canonical: false,
      agent_context_files: [],
      pr_guideline_files: [],
      skill_dirs: [],
      discovered_skills: [],
      drift: ["missing_repo_path"],
      compliant: false,
      recommendations: [`Verify repository checkout path for ${opts.name}`],
    };
  }

  const drift: GuidanceDriftCode[] = [];
  const recommendations: string[] = [];

  let rulesFile: string | null = null;
  let rulesCanonical = false;
  const configuredGuidance = opts.configuredGuidance?.trim() || null;
  const configuredGuidancePath = configuredGuidance ? resolve(opts.repoPath, configuredGuidance) : null;
  const canonicalPath = join(opts.repoPath, CANONICAL_RULES_FILE);
  if (configuredGuidance && configuredGuidancePath && existsSync(configuredGuidancePath)) {
    rulesFile = configuredGuidance;
    rulesCanonical = true;
    const text = readFileSync(configuredGuidancePath, "utf8").trim();
    if (!text) {
      drift.push("empty_commandments");
      recommendations.push(`Populate ${configuredGuidance} with merge-gate rules.`);
    }
  } else if (existsSync(canonicalPath)) {
    rulesFile = CANONICAL_RULES_FILE;
    rulesCanonical = true;
    const text = readFileSync(canonicalPath, "utf8").trim();
    if (!text) {
      drift.push("empty_commandments");
      recommendations.push(`Populate ${CANONICAL_RULES_FILE} with merge-gate rules.`);
    }
  } else {
    const legacy = LEGACY_RULES_FILES.find((f) => existsSync(join(opts.repoPath, f))) ?? null;
    if (legacy) {
      rulesFile = legacy;
      drift.push("legacy_rules_alias");
      recommendations.push(`Rename ${legacy} to canonical ${CANONICAL_RULES_FILE} or set guidance in config.yaml.`);
    } else {
      drift.push("missing_commandments");
      recommendations.push(`Add ${CANONICAL_RULES_FILE} or point guidance in config.yaml to a repo-local markdown/YAML rule file.`);
    }
  }

  const agentContextFiles = AGENT_CONTEXT_FILES.filter((f) => existsSync(join(opts.repoPath, f)));
  if (agentContextFiles.length === 0) {
    drift.push("missing_agents_md");
    recommendations.push("Add AGENTS.md describing repository architecture, build/test commands, and review conventions.");
  }

  const prGuidelineFiles = PR_GUIDELINE_FILES.filter((f) => existsSync(join(opts.repoPath, f)));
  if (prGuidelineFiles.length === 0) {
    drift.push("missing_pr_guidelines");
    recommendations.push("Add CONTRIBUTING.md or .github/PULL_REQUEST_TEMPLATE.md.");
  }

  const { skillDirs, skills } = discoverRepoSkills(opts.repoPath);
  for (const configuredSkill of opts.configuredSkills ?? []) {
    const abs = resolve(opts.repoPath, configuredSkill);
    if (existsSync(abs) && !skills.includes(configuredSkill)) {
      skills.push(configuredSkill);
    }
  }
  skills.sort();

  return {
    name: opts.name,
    path: displayPath,
    enabled: true,
    rules_file: rulesFile,
    rules_canonical: rulesCanonical,
    agent_context_files: agentContextFiles,
    pr_guideline_files: prGuidelineFiles,
    skill_dirs: skillDirs,
    discovered_skills: skills,
    drift,
    compliant: drift.length === 0,
    recommendations,
  };
}

export function auditFleetGuidance(options: {
  configPath: string;
  repoFilter?: string;
  bundle?: boolean;
}): FleetGuidanceAuditReport {
  const rawYaml = YAML.parse(readFileSync(options.configPath, "utf8"));
  const config = parseOperatorConfig(rawYaml);
  const bundle = Boolean(options.bundle);

  const defaultSkills = Array.isArray(config.skills) ? config.skills : [];
  const defaultGuidance = typeof config.guidance === "string" ? config.guidance : null;

  const repos: RepoGuidanceAudit[] = [];
  for (const entry of config.repos) {
    const repoPath = typeof entry.path === "string" ? entry.path : "";
    const name = typeof entry.name === "string" && entry.name.trim() ? entry.name : basename(repoPath || "unknown");
    if (options.repoFilter && name !== options.repoFilter) continue;
    const repoSkills = Array.isArray(entry.skills) ? entry.skills : [];
    const repoGuidance = typeof entry.guidance === "string" ? entry.guidance : defaultGuidance;
    repos.push(
      auditSingleRepoGuidance({
        name,
        repoPath,
        enabled: entry.enabled !== false,
        configuredGuidance: repoGuidance,
        configuredSkills: [...defaultSkills, ...repoSkills],
        bundle,
      }),
    );
  }

  const driftCounts: Record<string, number> = {};
  let enabled = 0;
  let compliant = 0;
  let drifted = 0;
  let withCanonical = 0;
  let withAgents = 0;
  let withSkills = 0;

  for (const r of repos) {
    if (!r.enabled) continue;
    enabled += 1;
    if (r.compliant) compliant += 1;
    else drifted += 1;
    if (r.rules_canonical) withCanonical += 1;
    if (r.agent_context_files.length > 0) withAgents += 1;
    if (r.discovered_skills.length > 0) withSkills += 1;
    for (const code of r.drift) {
      driftCounts[code] = (driftCounts[code] ?? 0) + 1;
    }
  }

  return {
    generated_at: new Date().toISOString(),
    config_path: bundle ? "<config.yaml>" : resolve(options.configPath),
    bundle_redacted: bundle,
    summary: {
      total: repos.length,
      enabled,
      compliant,
      drifted,
      with_canonical_commandments: withCanonical,
      with_agents_md: withAgents,
      with_skills: withSkills,
      drift_counts: driftCounts,
    },
    repos,
  };
}
