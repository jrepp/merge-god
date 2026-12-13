---
title: Web design and checks
description: Visual and writing conventions for the dashboard and site, with instructions for running the design checks.
group: Project
order: 38
---

## Make the next action clear

Use the same terms across pages. A **repository** contains PRs, a **run**
processes work, and an **approval** lets a maintainer decide whether to proceed.
Keep GitHub labels such as `for-landing` exact. Use sentence case and name the
action in the button. **Pause updates** freezes the dashboard while work
continues. **Restart run** stops the current run and starts a new cycle for that
repository.

Lead the overview with readiness, queue size, activity and results. Keep
approvals visible on every page. Show an em dash for an unavailable rate
and a zero for a measured count of zero. If the queue is empty, explain how
to add work.

## Visual rules

| Element | Convention |
| --- | --- |
| Type | Use the sans serif for controls and body text, monospace for logs and identifiers, and the display face for the wordmark. |
| Size | Use 0.75rem for metadata, 0.875rem or 1rem for reading, 1.125rem to 1.5rem for dashboard headings and metrics, and 2rem to 4rem for site headings. |
| Color | Use shared CSS variables. Gold marks primary actions, green indicates success, amber signals caution, and red flags failures. Pair each status with text. |
| Spacing | Use multiples of 0.25rem. Reserve 1px and 2px for fine adjustments. |
| Corners | Use 4px or 8px for small controls, 12px or 18px for panels, and pill or circular radii for badges and dots. |
| Layout | Use equal columns or a double-width column. Let controls wrap and keep wide tables scrollable within their panel. |
| Interaction | Keep keyboard focus visible, expose selected controls to assistive technology, and respect reduced motion preferences. |

## Run the checks

Run these commands from the repository root after installing npm dependencies.
The setup step uses Cargo to build the pinned OverTruss revision under
`node_modules/.overtruss`. Repeat it after a clean install or a revision change.

```sh
npm run setup:web
npm run audit:web
npm run check:web
```

The audit summarizes findings. The check fails on violations or missing rules.
Set `OVERTRUSS_WEB` to use an existing executable with all seven checks.
The lint workflow installs the pinned version and requires the checks.
Local `npm run ci` runs them when a compatible checker is available.

Edit `overtruss-web.json` to change the design scales. The checker reads
CSS, embedded Astro styles and token references in components. The architecture
tests also compare shared tokens, require at least 4.5 to 1 contrast for text
on shared surfaces and catch arbitrary Tailwind values in the dashboard.
The UI tests render representative states. Before shipping, inspect
narrow and wide layouts, long repository names and keyboard focus in a browser.
