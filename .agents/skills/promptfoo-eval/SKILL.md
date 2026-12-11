---
name: promptfoo-eval
description: Run and optimize merge-god's Promptfoo prompt evaluation and LLM profiling harness for PR, issue, and review prompts.
---

# Promptfoo Prompt Evaluation & Optimization Skill

Use this skill whenever modifying `pr_prompt.ts`, `evals/promptfoo/prompts/pr-agent-overlay.md`, or investigating agent prompt quality regressions.

## Commands

```bash
# Fast offline contract check (dryRun: true, zero LLM cost)
npm run prompt:eval

# Live LLM optimization pass (override provider via MERGE_GOD_PROMPTFOO_PROVIDER)
npm run prompt:optimize

# Inspect results in the Promptfoo UI
npm run prompt:view
```

## Workflow

1. **Baseline first:** Run `npm run prompt:eval` to verify all prompt rendering contracts pass before editing.
2. **Sample & anonymize real failures:** When profiling against real repository PRs (for example, high-fanout CI matrices or `mergeable: UNKNOWN` states), extract only structural shapes (check counts, failure categories, review decisions, labels). **Never** copy corporate hostnames, internal URLs, tokens, local filesystem paths, or PII into `evals/promptfoo/`.
3. **Add targeted assertions:** Add anonymized fixtures to `evals/promptfoo/promptfooconfig.yaml` (render contract) and `evals/promptfoo/pr-agent-optimization.yaml` (LLM behavioral assertions).
4. **Optimize & verify:** Refine `evals/promptfoo/prompts/pr-agent-overlay.md` or `pr_prompt.ts`, re-run `npm run prompt:eval` (and `npm run prompt:optimize` when an upstream model key is configured), then run `npm run ci`.
