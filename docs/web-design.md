---
title: Web design and checks
description: Visual and writing conventions for the dashboard and site, with instructions for running the design checks.
group: Project
order: 38
---

## Keep the Sanctum recognizable

“The tiny merge deity for tired PR queues.” The queue is tired. The deity
commands the room. Keep the hood upright, the gaze focused and the hands
powerful enough to hold the whole fleet. The joke is the scale of the force
we've summoned to fix a failing check. Play it straight.

Take a little attitude from an '80s rock album cover. Let the lettering cut
into the dark. Light the face and the three-branch sigil like a stage.
Start with a strong silhouette and push one proportion. The vault key has
an oversized open bow, a straight shaft and just two teeth. The raven is
all beak and swept feathers. Check each icon at 32px and 40px beside its
neighbors. Pair the names with plain descriptions, including on phones.

Vary the weight of each stroke. A broad gold bevel ends in a hairline.
Long, heavy ticks set the rhythm of the readiness dial, with fine ticks
between them. Concentrate brush marks, wear and sharp highlights at the
focal point. Leave the shadows, dial face and space behind text quiet.

Let the artwork respond to the work. Embers rise during a run, the astrolabe
flares when the success count increases, and the Sanctum goes still when idle.
Keep the figures readable with motion turned off. Give buttons a pressed state
and keyboard focus. Keep decisions explicit, especially **Approve** and **Reject**.

The public homepage shares the Sanctum artwork. Its dial charges the branch
seal in a loop. Only the dashboard shows live readiness. Give the site controls
the same weight as the relics, with a raised rim that sinks under pressure.

In the ledger, make each state legible in silhouette at 20px. A flame means
processing, an eye means scanning, a bolt means running and a crescent means
idle. A warning crest marks errors. Keep the text beside each symbol. Give the
repository name more weight than its owner so repeated prefixes recede.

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
| Type | Use Signika for actions and body text, JetBrains Mono for logs and code, and Cinzel for the wordmark, page names and headings. Bundle fonts locally. |
| Size | Use 0.75rem for metadata, 0.875rem or 1rem for reading, 1.125rem to 1.5rem for dashboard headings and metrics, and 2rem to 4rem for site headings. |
| Color | Use shared CSS variables. Gold marks primary actions, green indicates success, amber signals caution, and red flags failures. Pair each status with text. |
| Spacing | Use multiples of 0.25rem. Reserve 1px and 2px for fine adjustments. |
| Corners | Use 4px for framed panels and beveled controls, 8px for inputs, 12px or 18px for site cards, and pill or circular radii for badges and dots. |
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
The UI tests render representative states. Compare the old and new views at
narrow and wide widths in a browser. Watch a run start and finish, pause
updates, and inspect a blocked PR with a long repository name. Try the same
controls with a keyboard and reduced motion. Cover the wordmark. What still
makes this feel like merge-god?
