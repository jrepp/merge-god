---
title: Configuration
description: The complete reference for config.yaml, the runtime config created from config.example.yaml.
group: Guides
order: 10
---

merge-god reads `config.yaml` by default. The repository ships
`config.example.yaml` as the commented template; copy it or run `init` to create
your local `config.yaml`.

Point the dashboard at any other YAML file with
`npx tsx dashboard.ts path/to/config.yaml` or
`merge-god --config path/to/config.yaml dashboard`.

You can also bootstrap one interactively: run `npx tsx dashboard.ts` with no
config present and it will walk you through adding repos with live validation.

To start with multiple repositories, repeat `--repo` for each checkout.

```bash
merge-god init --repo /Users/you/dev/api --repo /Users/you/dev/web
```

## Repositories

The heart of the config is the `repos` list. Each entry is a repository to
monitor.

```yaml
repos:
  - path: /Users/you/dev/my-project
    repo: github.example.com/owner/my-project
    name: "My Project"
    enabled: true
    watch_issues: false
    interactive: true
```

| Field | Type | Default | Description |
| --- | --- | --- | --- |
| `path` | string | — **required** | Absolute path to a local git repo with a GitHub remote. |
| `repo` | string | inferred | Expected `HOST/OWNER/REPO`, `OWNER/REPO`, or GitHub URL. Startup fails before mutation if the checkout remote does not match. |
| `name` | string | dir name | Display name in the dashboard. |
| `enabled` | bool | `true` | Set `false` to skip this repo. |
| `watch_issues` | bool | `false` | Monitor `for-impl` issues and implement them as PRs. See [Usage](https://jrepp.github.io/merge-god/docs/usage/#issue-watching). |
| `interactive` | bool | `true` | In TUI mode, prompt for confirmation before acting. Ignored (always off) in non-TUI mode. |

```yaml
repos:
  - path: /Users/you/dev/disabled-repo
    name: "Disabled Project"
    enabled: false   # skipped entirely
```

## External repositories

You can keep merge rules outside a project that has no policy file of its own.
In your local `config.yaml`, set `commandments_dir` to an absolute path outside
the checkout. Give each repository a unique name.

```yaml
commandments_dir: /Users/you/merge-god-rules
repos:
  - name: api
    path: /Users/you/dev/api
```

From the directory containing `config.yaml`, preview the rule summary, then
save the rules for `api`.

```bash
merge-god commandments show --repo api
merge-god commandments derive --repo api
```

Review `/Users/you/merge-god-rules/api.yaml`. merge-god draws on the project's
contributor instructions and build scripts, with default rules when needed.
Running `derive` again reuses the saved file. To use a different file for one
repo, set its `external_commandments` to the absolute file path.

Explicit `guidance` and [repo-local merge rules](#merge-rules) take precedence
over external rules. Set `enabled: false` on a repo to pause processing on the
next dashboard launch.

## Label-based processing

Labels live on GitHub, not in the config — but they're how you steer merge-god.

| Label | Applied to | Effect |
| --- | --- | --- |
| `for-landing` | PR | Process to land: conflicts → reviews → CI → merge. |
| `for-review` | PR | `for-landing` **plus** a second quality-review pass. |
| `duplicate` | PR | Hold normal processing pending patch-equivalence and base-containment analysis. |
| `for-impl` | Issue | Implement the issue as a PR (requires `watch_issues: true`). |

A PR with **no label is skipped**. Drafts and WIP/work-in-process PRs are always
excluded. Duplicate-labeled PRs are also excluded from normal agent processing;
use `merge-god duplicates` to inspect them without reading the database.

## Doormat (AWS credentials)

If you use `doormat` for short-lived AWS credentials, merge-god refreshes them
before launching each repo monitor. It's auto-detected — but you can pin a
custom command:

```yaml
doormat:
  command: ["doormat", "aws", "login"]   # exact invocation
  timeout: 30                            # seconds (default: 30)
```

Credential refresh is **non-fatal**: if it fails, processing continues and the
attempt is logged.

## Telemetry and Opik

merge-god can emit OpenTelemetry traces and metrics for debugging PR and issue
agent runs. Telemetry is disabled by default. Enable it with Opik environment
variables or a generic OTLP HTTP endpoint.

For Opik Cloud:

```bash
export OPIK_API_KEY="your-opik-api-key"
export OPIK_WORKSPACE_NAME="default"
export OPIK_PROJECT_NAME="merge-god"
```

For any OTLP HTTP collector:

```bash
export OTEL_EXPORTER_OTLP_ENDPOINT="http://localhost:4318"
export OTEL_EXPORTER_OTLP_HEADERS="Authorization=Bearer%20token"
```

For a self-hosted Opik instance started with `./opik.sh`:

```bash
export OTEL_EXPORTER_OTLP_ENDPOINT="http://localhost:5173/api/v1/private/otel"
export OTEL_EXPORTER_OTLP_HEADERS="Comet-Workspace=default,projectName=merge-god-local"
```

For local debugging without a collector:

```bash
export MERGE_GOD_TELEMETRY_EXPORTER="console"
```

Set `MERGE_GOD_TELEMETRY_ENABLED=false` to force telemetry off even when Opik or
OTLP variables are present.

Each PR processing attempt is traced as `merge_god.process_pr`, with child spans
for context gathering and pi agent execution. Issue implementation runs are
traced as `merge_god.process_issue`. PR runs also carry the durable trajectory
identifiers (`run_id`, workset, work item, activity, and activity session) into
the pi work item. The pi extension reports Pi's configured tool manifest,
including built-in and extension tools, plus paired tool-call start/completion
measurements back to the coordinator. This connects
the high-level OpenTelemetry trace to the ordered SQLite trajectory events and
the lowest-level remediation tool calls.

Durable trajectory reads include a normalized hierarchy from run through
workset, work item, activity, activity session, agent turn, and tool call. Each
level exposes an external `open`, `closed`, `blocked`, `failed`, or `canceled`
state plus the underlying raw status. A resume cursor identifies unfinished
activities, sessions, turns, and tool calls. On restart, an unfinished PR agent
trajectory is reused with a replacement session after abandoned leaves are
marked interrupted.

Tool-call tracing records the tool name, parameter names, outcome, duration, and
correlation identifiers. It does not store parameter values. A successful
trajectory cannot close while a child remediation activity is still open;
failed trajectories explicitly cancel unfinished descendants and emit a final
closeout report for every lifecycle level.

The Pi bootstrap instruction is intentionally short. Detailed work context is
loaded with `mg_context`, whose default trajectory view is compact;
`trajectory_full` is available for forensic inspection. Lifecycle mutations
and structured observations are consolidated under `mg_activity` so the model sees a smaller,
explicit coordination surface.

Key metrics:

| Metric | Meaning |
| --- | --- |
| `merge_god.prompt.rendered` | Count of rendered or submitted prompts, tagged by prompt kind. |
| `merge_god.prompt.size` | Prompt size histogram in characters. |
| `merge_god.agent.run` | Agent run count tagged by agent kind and result status. |
| `merge_god.agent.duration` | Agent run duration histogram in seconds. |
| `merge_god.pi.tool_call` | Pi extension tool-call count tagged by tool and result. |
| `merge_god.pi.tool_call.duration` | Pi extension tool-call duration histogram in milliseconds. |

## Metrics endpoint

Beyond push-based OTLP telemetry, `pr-loop` can expose a pull-based Prometheus
endpoint for internal scraping. Start the loop with `--metrics-port <port>`
(or set `MERGE_GOD_METRICS_PORT`); it binds `127.0.0.1` by default and serves:

- `GET /metrics` — Prometheus text format: `merge_god_loop_iterations_total`,
  `merge_god_repo_sync_failures_total`, `merge_god_prs_processed_total` /
  `merge_god_issues_processed_total` (labeled `result=success|failure|skipped`),
  `merge_god_queue_size` (labeled `queue=for-review|for-landing|untagged`),
  `merge_god_active_prs` / `merge_god_active_issues`, and process gauges
  (uptime, RSS, heap). When the loop is started with a repository identity
  (`--repo OWNER/REPO`), every loop metric also carries a `repo` label, so a
  single Prometheus can distinguish multiple loop targets.
- `GET /events` — JSON ring of recent PR lifecycle events
  (`merge_god_pr_events_total`-shaped records with `pr`, `event`, `result`,
  `seconds`, and an ISO `timestamp`); `?limit=N` caps the response (default
  100, maximum 500). Useful for dashboards and annotations that want
  per-PR detail beyond aggregated counters. The same events also feed the
  `merge_god_pr_events_total` counter (labeled `repo`, `pr`, `event`,
  `result`), the `merge_god_loop_state` phase gauge (`syncing`, `processing`,
  `idle`; `1` marks the active series), and the
  `merge_god_pr_processing_seconds` last-duration gauge.
- Agent-level instruments, sourced from persisted trajectory data: counters
  `merge_god_agent_tokens_total` (labeled `direction=input|output|cache_creation|cache_read|total`),
  `merge_god_agent_turns_total` (labeled `status`), `merge_god_agent_api_calls_total`
  (one model request per turn in the pi runtime; reported directly by the
  Claude runtime), `merge_god_agent_tool_calls_total` (labeled `tool`, `status`),
  `merge_god_agent_workflows_total` (labeled `result`), `merge_god_agent_runs_total`
  (labeled `status`), `merge_god_agent_tasks_total` (labeled `result`; the pi
  runtime does not emit per-task breakdowns), plus the
  `merge_god_agent_run_duration_seconds` gauge for the most recent run.
- `GET /healthz` — JSON liveness probe.

A ready-made Grafana dashboard consuming these metrics lives at
`ops/grafana/merge-god.json`; it defaults to a 24-hour window and includes
queue depth, per-PR event rates, live loop phase, and processing duration
panels. Import it and point it at your Prometheus scrape of the loop targets.

`--metrics-host` overrides the bind address when a scraper cannot reach
loopback. Keep the endpoint off public interfaces; it exposes operational
metadata only, but it is unauthenticated.

## Merge rules

Each repository can define root-level merge policy in `commandments.yaml`. Keep
this file small: use it for plain-language rules, a human-readable remediation
mode, and portable Workflow-IR references. Put detailed gate graphs, evidence
requirements, check selection, retries, and remediation routing in Workflow-IR.

```yaml
version: 1
title: Merge God local merge rules

rules:
  - Run as many applicable gates as possible before making a final merge decision.
  - A failed gate should trigger remediation when the fix remains within the configured mode.
  - Final decisions must include evidence for skipped, failed, remediated, and passing gates.
  - Underlying bug-fix PRs must link back to the PR that exposed the problem and cite signal, grounding, and validation evidence.

remediation:
  mode: bounded-fixes

workflow_ir:
  - docs/workflow-ir/review-workflows/underlying-remediation-pr.workflow-ir.md
  - git+https://github.com/acme/workflow-policies.git@3f4b1f7e2d6c9a8b0e1d2c3a4f5b6c7d8e9f0123//review/pre-landing.workflow-ir.md#wf.acme.pre-landing
```

`rules` are natural-language policy for prompt-driven judgment.
`remediation.mode` names how much fixing merge-god may do before it should stop
or escalate. `workflow_ir` points at executable gate definitions. Plain refs are
repo-relative, so they migrate cleanly only when the referenced files move with
the policy. Remote Git refs are supported when they are pinned to an immutable
commit hash. If a referenced Workflow-IR file is missing, unpinned, or
unsupported in the new repo, merge-god should report that ref as skipped
evidence rather than treating it as a passing gate.

For compatibility, `remediation.threshold` is still accepted as an alias for
`remediation.mode`; existing values such as `bounded` continue to work. Hidden
file names are also still accepted as aliases, but `commandments.yaml` is the
documented name. File precedence is `commandments.yaml`, `commandments.yml`,
`merge-rules.yaml`, `merge-rules.yml`, `.commandments.yaml`,
`.commandments.yml`, `.merge-rules.yaml`, `.merge-rules.yml`.

Supported fields:

| Field | Type | Description |
| --- | --- | --- |
| `version` | number | Schema version. Use `1`. |
| `title` | string | Human-readable name for the rule set. |
| `rules` | string[] | Natural-language merge requirements. |
| `remediation.mode` | string | Human-readable fixing level before stopping or escalating. |
| `remediation.threshold` | string | Compatibility alias for `remediation.mode`. |
| `workflow_ir` | string[] | Repo-relative or pinned remote Git Workflow-IR refs that define executable gates. |

Workflow-IR ref examples:

| Ref type | Example | Portability |
| --- | --- | --- |
| Repo-relative file | `docs/workflow-ir/review-workflows/underlying-remediation-pr.workflow-ir.md` | Requires that file to exist in each target repo. |
| Repo-relative file plus workflow id | `docs/workflow-ir/review-workflows/pre-landing-review.workflow-ir.md#wf.merge-god.pre-landing-review` | Requires that file and workflow id to exist in each target repo. |
| Pinned Git repository ref | `git+https://github.com/acme/workflow-policies.git@3f4b1f7e2d6c9a8b0e1d2c3a4f5b6c7d8e9f0123//review/pre-landing.workflow-ir.md#wf.acme.pre-landing` | Portable across repos because the policy source is external and immutable. |
| GitHub blob permalink | `https://github.com/acme/workflow-policies/blob/3f4b1f7e2d6c9a8b0e1d2c3a4f5b6c7d8e9f0123/review/pre-landing.workflow-ir.md#wf.acme.pre-landing` | Portable when the URL uses a commit SHA, not a branch or tag. |

Do not use branch names such as `main`, moving tags, or unpinned raw URLs for
merge policy. Unpinned remote refs are mutable and should be reported as skipped
evidence.

Rule examples:

| Rule type | Example |
| --- | --- |
| Evidence breadth | `Run as many applicable gates as possible before making a final merge decision.` |
| Failed-gate remediation | `A failed gate should trigger remediation when the fix remains within the configured mode.` |
| Scope control | `Remediation must preserve the PR's retained scope and stop before unrelated redesign.` |
| Final evidence | `Final decisions must include evidence for skipped, failed, remediated, and passing gates.` |
| Human escalation | `Escalate when remediation would exceed the configured mode or require product judgment.` |

Remediation mode examples:

| Mode | Compatibility value | Meaning |
| --- | --- |
| `observe-only` | `observe` | Gather evidence only; do not mutate the branch. |
| `validate-only` | `validate` | Run gates and report findings; do not apply fixes. |
| `mechanical-fixes` | `mechanical` | Apply generated or mechanical fixes, then rerun affected gates. |
| `bounded-fixes` | `bounded` | Fix conflicts or CI failures when retained scope stays unchanged. |
| `maintainer-approved` | `maintainer-approved` | Allow broader remediation only when a human-approved gate says so. |

### PR remediation labels

A pull request may lower its remediation autonomy with one visible label. The
label is a cap, not a request that the model may exceed. The repository mode,
risk policy, and global operations budget remain ceilings.
Merge God ensures these labels exist when a non-dry-run PR loop starts.

| Label | Effect |
| --- | --- |
| `remediation:observe-only` | Gather evidence only. Do not launch a mutating PR agent. |
| `remediation:validate-only` | Run validation and report findings without branch changes. |
| `remediation:mechanical-fixes` | Permit generated, formatting, and other mechanical fixes within the mechanical budget. |
| `remediation:bounded-fixes` | Permit scoped conflict, review, and CI fixes that preserve retained PR scope. |
| `remediation:maintainer-approved` | Request broader remediation. The label event must be attributed to an authorized maintainer. |

The effective mode is the least permissive of the PR label, repository mode,
risk ceiling, and global ceiling. With no threshold label, the repository mode
is used. Merge God never lets a model increase its own threshold.

Multiple remediation labels are ambiguous and fail closed to `observe-only`.
An unverified `remediation:maintainer-approved` label also fails closed. The
review-gate status comment records the requested mode, source, effective mode,
downgrade reasons, and budget so operators can inspect the decision on the PR.

| Effective mode | Fix attempts | Files | Changed lines | Duration | Input tokens |
| --- | ---: | ---: | ---: | ---: | ---: |
| `observe-only` | 0 | 0 | 0 | 10 minutes | 8,000 |
| `validate-only` | 0 | 0 | 0 | 20 minutes | 16,000 |
| `mechanical-fixes` | 2 | 10 | 500 | 30 minutes | 32,000 |
| `bounded-fixes` | 3 | 25 | 1,500 | 60 minutes | 64,000 |
| `maintainer-approved` | 5 | 50 | 5,000 | 120 minutes | 128,000 |

Budgets are deterministic guardrail inputs. A model prompt may describe them,
but mutation permission is enforced by the trajectory tool policy before a
mutating pi activity starts. The current one-shot PR agent is mutation-oriented,
so `observe-only` and `validate-only` stop after context and gate collection
until a dedicated read-only activity is selected.

## Validating your config

Always dry-run after editing:

```bash
npx tsx dashboard.ts --dry-run
```

It verifies that every `path` exists and is a valid git repo, that
`pr-loop.ts` is present, and summarizes what would launch — then exits
without starting anything.

Need a starting shape? See [Scenarios](https://jrepp.github.io/merge-god/docs/scenarios/) for complete example
configs.
