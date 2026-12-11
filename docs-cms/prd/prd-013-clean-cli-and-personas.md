---
title: Clean CLI, Dual-Sided Agent Personas, and Admin Remediation Loop
status: Draft
author: Jacob Repp
created: 2026-12-11T09:05:47Z
target_release: v0.2.0
tags: [agents, cli, personas, product, remediation, user-journeys]
id: prd-013
project_id: merge-god
doc_uuid: 3e278e39-8242-4580-a4c5-9686c1970a11
---

# Executive Summary

`merge-god` automates the last mile of pull-request delivery: resolving merge
conflicts, addressing code reviews, repairing failing CI, and landing PRs across
one or many repositories. As capabilities expanded (loops, worker pools,
trajectories, cohorts, profiling, and a real-time web control plane), the CLI
accumulated overlapping entrypoints and commands that are hard for both humans
and automated agents to navigate.

This PRD defines the **core problem**, the **first-class personas** (explicitly
treating AI agents as personas on both the *usage* side and the *execution*
side), the **canonical user journeys** — including a full **Agent Admin
Remediation & Self-Improvement Loop** — and the traceable requirements for a
clean, composable `merge-god` CLI.

# Problem Statement

## The Core Problem

Maintaining open pull requests across active repositories drains engineering
focus: stale branches rot, flaky CI blocks merges, review feedback sits
unanswered, and multi-repo fleets fail silently when credentials expire, GraphQL
queries fail, or agent runs stall.

`merge-god` exists to turn PR landing into a **label-driven, observable,
self-healing pipeline**. However, the current CLI surface creates friction for
every actor:

1. **Fragmented command taxonomy:** 18+ top-level subcommands (`run`, `repo`,
   `pr-loop`, `scan`, `agent`, `workers`, `dashboard`, `cohort`, `profile`,
   etc.) overlap in purpose and flags, making discovery difficult.
2. **Weak machine-ergonomics for external agents:** Commands mix human-styled
   chalk text with partial JSON logs, lack a universal `--json` contract, and do
   not distinguish operational exit codes (failure vs. blocked vs. config error).
3. **Manual fault triage across fleets:** When repositories crash or fail state
   initialization (for example, GraphQL errors, auth expiration, or broken
   worktrees), an operator or admin agent cannot walk a single CLI journey to
   find failing repos, inspect root cause, remediate, and capture regressions
   back into `merge-god` itself.

# Personas

`merge-god` explicitly models **both humans and AI agents as first-class
personas**. Agents participate on *both* sides of the system boundary:
externally as CLI users/operators, and internally as bounded execution workers.

| ID | Persona | Type | Primary Interface | Core Goal |
|----|---------|------|-------------------|-----------|
| **P1** | **Repo Maintainer / Solo Developer** | Human | CLI (`init`, `doctor`, `pr`, `dashboard`) | Land labeled PRs in one or a few repos with minimal setup and clear safety rails. |
| **P2** | **Fleet / Platform Operator** | Human | CLI + Web Sanctum (`dashboard`, `workers`, `status`) | Operate 10–100+ repositories with bounded concurrency, live visibility, and zero silent failures. |
| **P3** | **External Orchestrating / Admin Agent** | Agent (Usage-side) | CLI (`--json`, `--dry-run`, `--non-interactive`, exit codes) | Drive `merge-god` programmatically (Claude Code, OpenCode, Codex, CI bots) to triage failing repos, run targeted remediations, verify fixes, and file improvements to `merge-god` itself. |
| **P4** | **Internal Execution Agent (`pi`)** | Agent (Execution-side) | Coordination API (`mg_context`, `mg_activity`, `mg_follow_up`, `mg_complete`) | Execute bounded PR remediation turns inside an isolated worktree using grounded context, explicit budgets, and pinned model config. |
| **P5** | **Code Reviewer / Collaborator** | Human (Indirect) | GitHub Labels & PR Comments | Opt PRs in or out via labels (`for-landing`, `for-review`, `for-impl`, `wip`, `duplicate`) and read concise, privacy-safe evidence comments. |

# Goals and Objectives

## Primary Goals

- Establish one clean, predictable `merge-god` CLI with clear verb-noun
  grouping and zero overlapping aliases.
- Make every inspection and operational command first-class for **P3 (External
  Agents)** via deterministic `--json` output, strict exit codes, and
  non-interactive execution.
- Support an end-to-end **Admin Remediation & Self-Improvement Journey** that
  tracks down failing repos, classifies target-repo vs. `merge-god` platform
  faults, verifies recovery, and produces actionable fixes for `merge-god`.
- Keep **P4 (Internal Execution Agent)** isolated behind grounded context,
  durable trajectories, and verifiable completion contracts.

## Success Metrics

- An external agent (**P3**) can complete the full admin remediation loop
  (discover -> diagnose -> classify -> remediate -> verify) using only
  `merge-god ... --json` commands with zero interactive prompts or log scraping.
- Every CLI subcommand documents its read/write effect, supports `--dry-run`
  for mutations, and returns a documented exit code.
- New users (**P1**) go from zero to a validated config and live web dashboard
  in under 3 minutes (`init` -> `doctor` -> `dashboard`).

# User Journeys

## UJ-1: Solo Maintainer Onboarding and Single-PR Landing (P1)

1. Run `merge-god init` in a repository checkout to generate `config.yaml`.
2. Run `merge-god doctor` to verify Node, `git`, `gh` auth, `pi`, and repo paths.
3. Preview a single PR with `merge-god pr <number> --dry-run`.
4. Execute `merge-god pr <number>` or open `merge-god dashboard --open` to watch
   live progress.

## UJ-2: Multi-Repo Fleet Operation (P2)

1. Configure 10–100+ repositories in `config.yaml`.
2. Launch `merge-god dashboard --workers <N>` (or headless `merge-god workers`)
   so bounded concurrency processes the fleet while streaming unified state over
   SSE to the web UI.
3. Approve or decline pending high-risk confirmations non-blockingly in the UI
   or via CLI.

## UJ-3: Agent Admin Remediation and Self-Improvement Loop (P3 -> P2 / P4)

This is the core operational feedback loop for an external admin agent (**P3**)
maintaining a fleet *and* improving `merge-god` itself:

1. **Discover Fleet Faults (Read-Only):**
   - Agent invokes `merge-god status --json` and `merge-god doctor --json` to
     enumerate all configured repos, their last known state, active crashes,
     state-tracker errors, and failed runs.
2. **Triage and Inspect Failing Repos (Read-Only):**
   - Agent invokes `merge-god diagnose [repo] --json` (or `merge-god history
     --failed --json`) to retrieve structured failure evidence: exit codes,
     GraphQL/GitHub API errors, `pi` startup/model config, tool error counts,
     trajectory phase, and blockers.
3. **Classify Fault Ownership:**
   - The structured diagnostic output distinguishes **external/target-repo
     faults** (expired `gh` auth, missing remote, failing target tests, merge
     conflict) from **`merge-god` platform faults** (uncaught exception, schema
     validation mismatch, malformed GraphQL query, coordination timeout, prompt
     regression).
4. **Remediate Target Repo or Resume Interrupted Work:**
   - For recoverable repo/PR failures, the agent runs a bounded preview
     (`merge-god pr <n> --repo <name> --dry-run --json` or
     `merge-god run <name> --once --dry-run --json`), then executes the single
     remediation pass or `merge-god resume --repo <name> --json` and confirms
     the repo transitions to healthy.
5. **Feed Platform Faults Back Into `merge-god` (Self-Improvement):**
   - For `merge-god` platform faults, the agent captures a sanitized,
     privacy-safe incident bundle (redacting tokens and local paths), adds a
     reproducing unit/harness test in the `merge-god` repository, implements the
     fix, verifies `npm run ci`, and opens a PR via `merge-god new-pr` so the
     platform continuously hardens from real fleet failures.

## UJ-4: Bounded Internal Agent Execution Turn (P4)

1. `merge-god` prepares an isolated git worktree, gathers grounded PR context,
   resolves pinned `PI_PROVIDER`/`PI_MODEL` settings, and starts the local
   coordination API.
2. `pi` (**P4**) reads context via `mg_context`, reports progress via
   `mg_activity`, records follow-up work via `mg_follow_up`, and closes out via
   `mg_complete`.
3. `merge-god` independently verifies live git/GitHub state before marking the
   PR complete or updating labels.

## UJ-5: Label-Driven Reviewer Control (P5)

1. Reviewer adds `for-review` or `for-landing` to opt a PR into automation, or
   `wip` / `duplicate` to hold it.
2. Unlabeled PRs are never mutated.
3. Evidence comments posted to PRs stay concise and never leak local paths,
   tokens, or internal URLs.

# Requirements

## Functional Requirements

| ID | Requirement | Priority |
|----|-------------|----------|
| FR-1 | The CLI SHALL expose a clean, non-overlapping top-level command surface grouped by intent (`init`, `doctor`, `status`, `diagnose`, `dashboard`, `run`, `pr`, `resume`, `new-pr`, `workers`, `history`, `duplicates`). | Must Have |
| FR-2 | Every read and write CLI command SHALL support `--json` emitting a single, schema-validated JSON payload (or NDJSON event stream for long-running loops) on stdout with zero ANSI escape sequences. | Must Have |
| FR-3 | The CLI SHALL enforce deterministic exit codes across all commands: `0` success, `1` operational/runtime failure, `2` invalid usage or configuration error, `3` blocked or awaiting human action. | Must Have |
| FR-4 | All state-mutating CLI commands SHALL support `--dry-run` to emit projected actions without modifying git, GitHub, or SQLite state, and `--non-interactive` to guarantee zero blocking stdin prompts for **P3** agents. | Must Have |
| FR-5 | The CLI SHALL provide a `diagnose` workflow that inspects configured repos, SQLite trajectories, and recent failures to report failing repos, root-cause error categories (`auth`, `git`, `github_api`, `agent`, `platform`), and recommended next commands. | Must Have |
| FR-6 | The `diagnose` workflow SHALL export a sanitized incident summary (redacting tokens, credentials, and private paths) suitable for filing a reproducing test or PR against `merge-god` itself. | Should Have |
| FR-7 | The CLI SHALL support bounded single-pass execution (`--once`, `--max-iterations`, `--repo <name>`) so **P3** admin agents can verify remediation on one failing repo without starting an infinite loop. | Must Have |
| FR-8 | The CLI SHALL keep **P4 (Internal Execution Agent)** isolated behind the coordination API (`mg_*` tools), explicit remediation budgets, and verified post-run completion checks. | Must Have |

## Non-Functional Requirements

| ID | Requirement | Target |
|----|-------------|--------|
| NFR-1 | CLI startup and `--help` / `--dry-run` latency | < 500ms on local Node 22+ |
| NFR-2 | Machine output purity under `--json` | 100% parseable JSON on stdout; diagnostics only on stderr |
| NFR-3 | Privacy and secret hygiene in diagnostics and PR comments | Zero raw tokens, credentials, or local filesystem secrets leaked |
| NFR-4 | Backwards-clean CLI design | Remove legacy TUI flags and redundant command aliases rather than accumulating shims |

# Acceptance Criteria

- [ ] **AC-1** (Requirement: FR-1): `merge-god --help` lists the canonical command taxonomy with one-line descriptions and zero redundant legacy aliases.
- [ ] **AC-2** (Requirement: FR-2): Running `status --json`, `doctor --json`, `diagnose --json`, and `history --json` produces valid JSON on stdout with no ANSI escape codes.
- [ ] **AC-3** (Requirement: FR-3): Invalid flags or malformed `config.yaml` exit with code `2`; failing repo checks exit with code `1`; blocked/confirmation-pending items exit with code `3`; healthy runs exit with code `0`.
- [ ] **AC-4** (Requirement: FR-4): Running any mutating command with `--dry-run --non-interactive --json` completes without blocking on stdin and without mutating git, GitHub, or SQLite state.
- [ ] **AC-5** (Requirement: FR-5): Given a fleet with a crashing or GraphQL-failing repository, `merge-god diagnose --json` identifies the failing repo, classifies the fault category, and emits a concrete remediation command.
- [ ] **AC-6** (Requirement: FR-6): `merge-god diagnose --bundle --json` redacts environment secrets, tokens, and user-specific paths before outputting an incident record.
- [ ] **AC-7** (Requirement: FR-7): An external agent can remediate and verify a single failing repository using `merge-god run <repo> --once --json` or `merge-god resume --repo <repo> --json` without affecting other repos.
- [ ] **AC-8** (Requirement: FR-8): Internal execution agent (`pi`) turns continue to run inside isolated worktrees with verified completion and recorded trajectories.

# Out of Scope

- Replacing GitHub labels as the primary PR opt-in/opt-out control plane.
- Multi-tenant hosted SaaS authentication or remote browser multi-user RBAC.
- Re-introducing terminal ANSI TUI screens.

# Dependencies

- `merge-god.ts` (Commander CLI dispatcher)
- `dashboard_runtime.ts` and `dashboard_server.ts` (real-time web control plane)
- `app_store.ts` and `@merge-god/github-sync` (durable SQLite state and trajectories)
- `reviewer_privacy_model.ts` (redaction rules for sanitized diagnostics)
- `pi/extensions/merge-god` (internal execution agent tool contract)

# Risks and Mitigations

| Risk | Impact | Mitigation |
|------|--------|------------|
| External agents (**P3**) parse noisy stdout and break on human formatting | High | Enforce strict `--json` stdout purity (NFR-2) via automated CLI contract tests. |
| Admin remediation loops trigger unbounded retries on broken repos | High | Require bounded `--once` / `--max-iterations` controls and explicit fault classification (`auth` vs `platform`). |
| Incident bundles accidentally leak credentials or private repo paths | High | Route all diagnostic bundle serialization through `reviewer_privacy_model.ts` redaction tests. |

# Open Questions

- Should `merge-god diagnose` also inspect the live dashboard HTTP endpoint (`/api/snapshot`) when running, or read exclusively from `config.yaml`, `git`/`gh`, and SQLite so it works identically offline?
- Should exit code `3` (blocked / needs human) be opt-in or default across `run --once` and `pr`?
