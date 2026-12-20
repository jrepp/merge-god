---
title: Semantic reviews and requested changes
description: Evidence-backed semantic gates, confidence-qualified inline findings, and explicit per-PR review parks.
group: Guides
order: 16
---

## Review to help the owner land the change

merge-god reviews against the PR owner's intent and the project's contracts.
It should repair bounded defects and help a trusted team move forward, not turn
personal style preferences into landing requirements. Review changed lines with
the surrounding code, callers, and tests. Leave useful findings at their actual
diff locations; do not manufacture a comment on every line.

A successful command, a published review, and a merged PR are different facts.
Only GitHub's merged state establishes a landing.

## One semantic-gate vocabulary

Every structured review and Merge God status comment uses the same five gates:

| Gate ID | Question |
| --- | --- |
| `owner-intent` | Does the change deliver the owner's stated purpose without unrelated scope? |
| `correctness` | Do the changed paths preserve their functional contracts and failure behavior? |
| `security` | Are trust boundaries, credentials, authorization, and relevant security requirements preserved? |
| `compatibility` | Does the change fit the project's interfaces, architecture, and compatibility commitments? |
| `validation` | What tests, repros, or other checks support the assessment of this head? |

Each gate has a result, explanation, confidence, confidence rationale, and
concrete evidence references. Results are `pass`, `blocked`, `unknown`, or
`skipped`. A pass requires evidence. An unknown is not a pass. A skipped gate
needs an explanation of why it does not apply. A non-blocking question does not
by itself make an otherwise evidence-supported gate unknown; unknown is for a
material gap in the gate assessment, not optional polish.

Execution checks such as CI, mergeability, and repository policy are shown
separately. They are refreshed at completion rather than copying the initial
blocker snapshot into a final verdict. A merged PR's comment calls for follow-up
on unresolved findings or post-merge failures, not another landing attempt.

## State confidence, not certainty theater

Confidence is qualitative, not a calibrated probability:

| Confidence | Meaning |
| --- | --- |
| High | Concrete code-path or contract evidence, or a demonstrated repro, supports the finding. |
| Medium | The concern is plausible, but named assumptions still need verification. |
| Low | A question or hypothesis needs investigation before it can support a change. |

Severity describes impact; confidence describes the strength of the evidence.
They are independent. Every finding explains what is known, what is assumed,
and what evidence would settle the uncertainty.

Findings are explicitly **blocking**, **suggestion — non-blocking**, or
**question — non-blocking**. Only unresolved material defects or demonstrated
owner-intent/contract violations may block, and blocking findings require high
confidence plus concrete evidence. An environmental CI outage, missing approval,
or inability to reproduce is not by itself a demonstrated code defect.

Proposed patches are suggestions for a reviewer to inspect, not instructions to
auto-apply a speculative change. Findings must not reproduce literal secrets,
private machine paths, or inaccessible local-only evidence.

## Publish inline reviews against an exact head

The agent uses `mg_activity` with `action=review` and a structured `review`:

- `head_sha`, `summary`, and `verdict` (`approve`, `comment`, or `changes_requested`);
- declared `coverage` (`complete` or `partial`) and `reviewed_paths`;
- exactly one row for each canonical gate;
- actionable findings with a stable ID, gate, kind, severity, confidence,
  confidence rationale, explanation, requested change, and evidence references;
- repository-relative `path`, actual diff `line`, and `side` when locatable;
- an optional code-only `suggestion` when a concrete patch is appropriate.

The publisher checks the current GitHub head and changed files. Complete coverage
must account for every changed file. A line must exist on the requested side of
the actual diff; binary, truncated, or otherwise unanchorable findings stay in
the visible summary instead of being posted at a guessed location.

The same semantic gates appear in the formal review and the maintained status
comment. Retries reuse owned review markers where possible, and duplicate owned
status snapshots are archived as superseded rather than left as competing
current verdicts.

Reviews apply only to their recorded head. Pushing changes after a review
requires a fresh review. Stale reports are labeled as such and cannot supply
current passing gates. Standard agent `gh` merge commands check review readiness
and fail closed if the review is missing, stale, incomplete, blocked, or cannot
be verified. CI, independent approvals, and repository merge rules still apply.
This check is not an operating-system sandbox for arbitrary shell programs.

## Changes requested means parked

The publication order is deliberate:

1. Publish the evidence-backed review and actionable inline blocking comments.
2. Publish the matching semantic-gate status summary.
3. Confirm that the PR head is still current.
4. Apply **`merge:changes-requested`**.
5. End the agent run with the published review receipt.

A failure to publish blocking feedback does not produce a successful park
receipt. A label failure remains an explicit publication failure and can be
retried without deliberately duplicating the review. An already-published
GitHub `CHANGES_REQUESTED` review is also a hold: merge-god publishes its blocking
status summary before applying the explicit per-PR park and does not silently
repair and merge over that review.

This is a **per-PR hold**, not a fleet-wide worker-pool shutdown. Discovery skips
parked PRs. A newer commit or an expired worker timer does not clear the park.
The dashboard calls it **Changes requested · parked**, not merged or a generic
worker crash.

To resume, address the published blockers and obtain a fresh eligible review.
Any outstanding formal change requests must be resolved through the review
process. Then an owner or authorized tool explicitly clears
`merge:changes-requested` and requeues the PR with `for-review` or `for-landing`.
Clearing the label does not bypass an outstanding GitHub change request.

## Formal review eligibility is explicit

When the authenticated account did not author the PR, the publisher can submit
GitHub `REQUEST_CHANGES` or `APPROVE` reviews. When the account authored the PR,
it publishes a clearly labeled `COMMENT` review instead of pretending to be an
independent reviewer. Blocking findings still apply the explicit park label.
The maintained comment distinguishes the semantic verdict, GitHub's formal
review state, and the park state.
