---
title: Usage
description: Operating merge-god — the dashboard, the processing loop, labels, and issue watching.
group: Guides
order: 11
---

## The dashboard

`dashboard.ts` is the real-time web control plane. It reads `config.yaml`,
monitors each enabled repo (directly or with `--workers N` bounded concurrency),
and serves a React + Vite + Tailwind web UX backed by Server-Sent Events (SSE)
at `http://127.0.0.1:4173`.

```bash
npx tsx dashboard.ts                 # run with config.yaml on 127.0.0.1:4173
npx tsx dashboard.ts my-config.yaml  # alternate config
npx tsx dashboard.ts --port 8080 --open  # custom port and open browser
npx tsx dashboard.ts --workers 3     # bound concurrent repos behind SSE
npx tsx dashboard.ts --dry-run       # validate, don't start
```

The published CLI uses the same default:

```bash
npx merge-god@latest dashboard
npx merge-god@latest --config my-config.yaml dashboard --open
```

The web UX streams live fleet readiness, clickable repository sectors, priority
work, PR queues, durable workflow state, agent observations and history, and
non-blocking confirmation approve/decline actions over `GET /api/events`.

## Interactive bootstrap

If `config.yaml` is missing, the dashboard offers to create one:

- Prompts for repository paths with live validation
- Suggests names from the directory
- Verifies each is a real git repo
- Shows a summary before saving
- Optionally runs `--dry-run` afterward

You can also start from the packaged template:

```bash
cp config.example.yaml config.yaml
```

## How PRs get selected

For each repo, the loop iterates open PRs **in order** and processes any that:

- carry a `for-landing` or `for-review` label, and
- are not drafts, labeled WIP / work-in-process, or labeled `duplicate`.

PRs with no recognized label are left alone. Confirmed processing order:
**issues first** (if watching), then PRs.

### Duplicate PRs

The `duplicate` label is a hold, not proof that a PR can be closed. merge-god
removes these PRs from the agent queue and analyzes them directly from current
Git and GitHub state; it does not require the state database.

```bash
npx tsx merge-god.ts duplicates
```

The analyzer calculates stable patch identities for open PRs and checks every
retained commit patch against the target base branch. Its outcomes are:

| Outcome | Behavior |
| --- | --- |
| `already_landed` | Every retained patch is on the base branch. This is the only automatically closable outcome. |
| `canonical_open` | Preferred representative of an exact open patch cluster; land it first. |
| `exact_open_duplicate` | Exact open peer of the canonical PR; keep it open until the canonical PR lands. |
| `embark_candidate` | Different patch with overlapping files; compare retained scope and validate both merge-commit orders in an isolated cohort. |
| `unverified_duplicate` | The label is not supported by exact evidence; compare retained scope and synthesize unique work. |
| `analysis_failed` | Evidence collection was incomplete; do not mutate the PR. |

Analysis is read-only from the PR author's perspective. It may fetch remote Git
objects, but it does not rewrite branches, open the database, comment, label,
or close PRs. To close only exact patches already represented on the base:

```bash
npx tsx merge-god.ts duplicates --close-landed
```

Each closure receives a comment with the stable patch ID and canonical merged
PR when GitHub can identify it, then receives `merge:complete`. Similar titles
or overlapping files never satisfy the automatic-close threshold. Overlap with
different patch identities is routed to embark planning so unique behavior can
be combined and tested without rewriting either source branch.

### `for-landing` vs `for-review`

- **`for-landing`** — the essentials to get the PR merged: resolve conflicts,
  respond to reviews, fix failing CI, then merge.
- **`for-review`** — deeper code and contract review before landing, with
  evidence-backed inline feedback and bounded improvements that preserve the
  owner's intent. Optional polish is not a blocker.

Both modes publish [semantic gates and confidence-qualified findings](./review-contract/)
before attempting a merge. Unresolved demonstrated blockers request changes and
park the PR; they are not silently repaired and merged over an outstanding review.

Aggregate merge-queue PRs still use these labels today. merge-god detects
queue-like PRs during context gathering and records constituent PRs, merge
commits, validation evidence, and blockers. See
[Agent-managed merge queues](./merge-queues/).

### Merge state labels

merge-god also writes one current-state label in the `merge:*` namespace:

| Label | Meaning |
| --- | --- |
| `merge:ready` | The PR may be processed or selected for a merge group. |
| `merge:processing` | merge-god is actively processing this PR. |
| `merge:embarked` | The PR is part of a multi-PR merge group. |
| `merge:blocked` | External input, credentials, permissions, or another blocker is needed. |
| `merge:changes-requested` | Blocking review comments are published; parked until changes, re-review, and explicit unpark. |
| `merge:failed` | Processing failed and needs investigation. |
| `merge:complete` | Processing completed from merge-god's perspective. |

The `for-*` labels are operator intent; `merge:*` labels are merge-god's output.
Only one `merge:*` state label should be present at a time. Clear a terminal
state label before asking merge-god to retry a PR. A changes-requested park does
not expire on a timer or disappear after a push; outstanding formal change
requests must also be resolved through review.

### Review gate cache comments

merge-god may also maintain one PR comment headed `Merge God status`. When work
is blocked, the comment starts with **Required action**, followed by the same five
semantic gates, their confidence and evidence, and separate execution checks.
It records the reviewed head, coverage, semantic verdict, and formal review state.
Supporting run evidence is placed in a collapsed **Technical details** section.
This comment is for reviewer scanning only.

The comment is **not** a source of truth. Merge decisions must use the durable
trajectory/database state and validation evidence. A routine cache-refresh failure
is logged. Publishing blocking feedback and its summary is required before a
changes-requested park is recorded; publication failures do not manufacture a
successful park receipt. Old owned duplicate snapshots are marked superseded.

## Start a pull request

`new-pr` prepares a branch and opens or updates its pull request with exactly
one processing-mode label. The default is the safer `for-review` mode and a
draft PR, so merge-god will not process partially written work.

Prepare a branch in the current checkout:

```bash
merge-god new-pr feat/clear-status-output
```

Or keep the current checkout untouched by using a new worktree:

```bash
merge-god new-pr feat/clear-status-output \
  --worktree ../merge-god-clear-status
```

The first invocation fetches the base branch and prepares the branch. If the
branch has no commits beyond the base, it stops and prints the path where work
should continue. After committing, rerun the same command to push without
force, create the draft PR, and apply `for-review`:

```bash
merge-god new-pr feat/clear-status-output \
  --title "feat(cli): clarify status output"
```

Use `--mode for-landing` for the basic landing pass, `--label NAME` for
additional labels, and `--ready` only when the PR should enter merge-god's
queue immediately. On an existing PR, the command repairs its mode labels and
marks it ready when requested. `--dry-run` prints the inferred repository,
base, worktree, labels, and planned operations without fetching or changing
local or GitHub state.

## Process or resume one PR

From inside a repository checkout, one command syncs current PR context and
runs the agent:

```bash
npx tsx merge-god.ts pr 123
```

The current checkout is preferred over repositories in `config.yaml`. Pass
`--repo-path` only when invoking the command from somewhere else. If PR 123 has
an unfinished trajectory, `pr` resumes it automatically instead of creating a
second run.

Each agent launch emits two `pi_startup` JSON events. The `orchestrator` phase
records the Pi version, CLI and extension configuration, configuration-file
snapshots, and configured provider/model. The `session` phase records the
provider, model configuration, and thinking level resolved by Pi itself. The
same data is stored in trajectory events named `pi.runtime.configured` and
`pi.session.configured`. Prompts and credential values are redacted; environment
reporting contains key names only.

Resume interrupted work without looking up a database run ID:

```bash
npx tsx merge-god.ts resume      # latest resumable PR in this checkout
npx tsx merge-god.ts resume 123  # require resumable work for PR 123
```

`resume` fails cleanly when no matching trajectory is resumable. Add
`--dry-run` to either command to inspect the inferred repository, database, and
operation without syncing or invoking an agent. The lower-level `scan` and
`agent` commands remain available for process-isolation debugging.

## Bounded loop runs

Use bounded controls when testing merge-god against a whole repository without
starting a long-running daemon:

```bash
npx tsx merge-god.ts repo --once --dry-run
npx tsx merge-god.ts run --once
npx tsx merge-god.ts run --once --dry-run
npx tsx merge-god.ts duplicates
npx tsx pr-loop.ts /path/to/repo --once --dry-run
npx tsx merge-god.ts pr-loop /path/to/repo --max-iterations 3 --idle-sleep-seconds 30
```

`--dry-run` is a global switch and may appear before or after the command:

```bash
merge-god --dry-run repo --once
merge-god repo --once --dry-run
```

For repository processing, dry-run follows the normal discovery, context,
gate, and prompt-building path. Read-only Git and GitHub commands execute so the
plan reflects current state. Mutating commands, notifications, delays, and agent
launches are intercepted by the injected execution policy and emitted as
structured `operation_trace` events with `outcome: would_execute`. Every log
event includes `dry_run: true`.

When OpenTelemetry is configured, projected and executed operations are also
recorded in the `merge_god.operation` counter and
`merge_god.operation.duration` histogram. Their attributes include operation
kind, effect (`read` or `mutation`), outcome (`executed` or `would_execute`),
status, and dry-run mode. This makes planned comments, label changes, Git syncs,
notifications, and agent launches measurable without performing them. Dry-run
does not invoke the agent, so it cannot predict merges or other tool calls that
the model would have chosen inside that run.

`repo` infers the current git checkout. `run` uses the sole enabled repository
from `config.yaml`, including its optional `repo` identity guard, for dashboards
and automation. Pass a path to `pr-loop` explicitly when more than one
repository is enabled. The root CLI and dashboard pass one central state
database to repository workers; target checkouts no longer receive a stray
`merge-god-state.db`.

- `--once` runs one loop iteration and exits.
- `--max-iterations N` runs at most `N` loop iterations.
- `--dry-run` inspects the current checkout, discovers PRs, gathers remote
  context, and builds the stack/order/gate/agent plan without fetching,
  switching branches, pulling, opening a state database, invoking agents, or
  changing GitHub state.
- `--idle-sleep-seconds N`, `--sync-failure-sleep-seconds N`, and
  `--between-items-sleep-seconds N` tune loop pacing for CI, local testing, or
  daemon operation.

The normal loop still runs continuously when no bound is supplied.

## Issue watching

Enable per-repo with `watch_issues: true`. merge-god then watches for issues
labeled `for-impl` and treats them as **primary tasks** (processed before PRs):

1. Creates a new branch from the issue
2. Implements the feature or fix described
3. Opens a PR
4. Links the PR back to the issue

This lets you turn a backlog issue into a landed change end-to-end.

## Observability

- **Metrics endpoint** — `pr-loop` can serve Prometheus text-format metrics and
  a JSON liveness probe from a loopback HTTP listener for internal scraping:

  ```bash
  npx tsx pr-loop.ts /path/to/repo --metrics-port 9102
  # or: MERGE_GOD_METRICS_PORT=9102 npx tsx pr-loop.ts /path/to/repo
  ```

  - `GET /metrics` — Prometheus exposition (`text/plain; version=0.0.4`) with
    loop iterations, sync failures, PR/issue outcomes (`success`, `failure`,
    `skipped`), queue sizes per label, active work, and process gauges.
  - `GET /healthz` — JSON `{ok, service, uptime_seconds}` for probes.
  - `GET /` — JSON service index (service name, uptime, endpoint map).
  - `--metrics-host` narrows or widens the bind address (default
    `127.0.0.1`; keep it off shared interfaces).

  Scrape snippet:

  ```yaml
  scrape_configs:
    - job_name: merge-god
      metrics_path: /metrics
      static_configs:
        - targets: ["127.0.0.1:9102"]
  ```

- **Trajectory history** — inspect elapsed time, exact Pi-reported cost, token
  usage, turn count, and tool reliability without polling the database:

  ```bash
  merge-god history
  merge-god history <run-prefix>
  merge-god history --profile
  merge-god history --repo owner/repo --limit 100 --json
  ```

  The default view is a compact historical run table. A run ID or unique prefix
  drills into its agent, turn, and tool-call timeline. `--profile` aggregates
  average and p95 run duration, total cost and tokens, slowest runs, and per-tool
  latency and failures for profile-guided optimization. In-progress and
  interrupted work remains visible; unavailable provider usage or cost is shown
  as `—` rather than estimated.
- **Structured logging** — every run emits JSON events with timestamps and repo
  context to `merge-god-dashboard.log` (configurable).
- **Notifications** — send real-time updates (start, complete, errors) to an
  [ntfy.sh](https://ntfy.sh) topic.
- **Inspectable prompts** — the full prompt generated for each PR can be viewed;
  see [prompt-example.md](./prompt-example.md) for a complete example.
