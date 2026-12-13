---
title: Contributing
description: Set up a checkout, run your first test, and send a focused pull request.
group: Project
order: 19
---

Start with a moment when merge-god made you stop and wonder what it was doing.
A clearer error, a missing test, or a better explanation of a blocked PR makes
the next run easier for everyone.

## Start with one test

Use Git, Node.js 22 or newer, and npm. Clone your fork if you plan to push
there. If you have push access to the project, you can clone it directly.

```bash
git clone https://github.com/jrepp/merge-god.git
cd merge-god
git switch -c fix/hold-labels
npm ci
node --import tsx --test tests/label_gate_model.test.ts
```

This test runs locally without GitHub credentials, Pi, or a `config.yaml`.
It checks a distinction that matters when the queue is moving. A PR labeled
`for-landing` can enter the queue, but `do-not-merge` still blocks the merge.

To investigate a missed hold, add the exact label to the examples in
`tests/label_gate_model.test.ts`. Run the test to see it fail, update
`isBlockingMergeLabel` in `label_gate_model.ts`, then run it again.
Include a similar label that should still pass so the fix stays narrow.

## Where to edit

| If you're changing… | Start here |
| --- | --- |
| CLI commands or onboarding | `merge-god.ts`, `schemas/config.ts`, `config.example.yaml` |
| PR selection and processing | `pr-loop.ts` and the relevant root `*_model.ts` |
| GitHub sync | `packages/github-sync/src/` and its workspace tests |
| Pi tools and coordination | `pi/agent_interactions.ts` and `coordination.ts` |
| Dashboard data | `dashboard_runtime.ts`, `dashboard_projections.ts`, `dashboard_server.ts` |
| The Sanctum and other dashboard views | `packages/dashboard-ui/src/` |
| Public guides and reference pages | `docs/*.md` |
| Homepage, layout, and styling | `site/src/` |
| Proposals and design decisions | `docs-cms/` |

The app uses strict TypeScript and ES modules. Keep functions and methods in
`camelCase` and preserve `snake_case` fields in stored data and API responses.
Many files in `merge_god/` re-export root modules. Follow the export to the
implementation before editing.

## Work on the dashboard

Run the component tests with sample data first.

```bash
npm --workspace @merge-god/dashboard-ui test
```

For a live run, follow the [setup guide](https://jrepp.github.io/merge-god/docs/installation/)
and [configure Pi](https://jrepp.github.io/merge-god/docs/pi-provider-setup/).
Choose a test repository you control. The dashboard starts workers that can
push changes and merge labeled PRs. In the merge-god checkout, use
[`config.yaml`](https://jrepp.github.io/merge-god/docs/configuration/#repositories)
to enable only your test repo. Check the paths before starting the dashboard.

```bash
npm run dashboard -- --dry-run
```

For live UI development, run `npm run dashboard` in one terminal and
`npm run dev:ui` in another. Open <http://localhost:5173/>. Vite forwards API
requests to the dashboard on port 4173.

Keep the Sanctum recognizable. A glance at the Ledger should tell someone
which repo is blocked and why. Check an empty queue, a long repo name, an
active run, and a failure. Try the controls with a keyboard and reduced motion.
The [web design guide](https://jrepp.github.io/merge-god/docs/web-design/)
covers the artwork, language, and interaction details.

## Work on the docs

Astro renders the Markdown in `docs/` directly. For a new page, use a lowercase
filename and copy the `title`, `description`, `group`, and `order` fields from
a neighboring guide. Update them for your page.

```bash
npm --prefix site ci
npm --prefix site run dev
```

Open <http://localhost:4321/merge-god/docs/> and follow the links a new reader
would use. The site has its own lockfile and dependency install.

## Check your change

Run commands from the repository root. Start with the smallest test that
exercises your change, then run the applicable checks before opening a PR.

| Change | Checks |
| --- | --- |
| Application, CLI, dashboard, or workspace code | `npm run ci` |
| TypeScript architecture boundaries | `npm run check:ts` |
| Dashboard or site visuals | `npm run check:web` and a desktop and phone review |
| Public docs | `npm run markdownlint` and `npm --prefix site run build` |
| Site or shared artwork | `npm --prefix site run build` |
| Design records in `docs-cms/` | `docuchango validate --verbose` |

For a fast type check, run `npm run typecheck`. The full `npm run ci` also
builds the dashboard, runs tests and coverage, checks the installable package,
and lints Markdown. It runs the web checks when the checker is available.
With Cargo installed, run `npm run setup:web` after a clean install to build
the pinned checker. To enable local Git hooks, run `pre-commit install` if
you have pre-commit installed.

## Open a pull request

Review `git status --short` and `git diff --cached` before committing. Keep
local settings, tokens, database files, and unrelated changes out of the PR.
Use one focused commit per coherent change.

Use `type(scope): description` for commits and the PR title. The scope is
optional. Keep the type and scope lowercase, start the description with a verb,
and aim for a subject under 72 characters.

```text
fix(ledger): keep long repository names readable on phones
test(labels): cover mixed-case hold labels
docs: explain how to manage external repositories
```

Choose from `feat`, `fix`, `docs`, `test`, `refactor`, `perf`, `build`, `ci`, and
`chore`. Push your branch to your fork or the project and open a PR against
`jrepp/merge-god` on `main`.

Give reviewers enough information to repeat your check.

- **Problem** — What went wrong, and how can someone reproduce it?
- **Change** — What happens now? Include desktop and phone screenshots for UI changes.
- **Verification** — Which commands ran and what passed? Explain skipped or failing checks.
- **Follow-up** — What still needs attention or was deliberately left out?

Use a draft for early feedback. Both `for-landing` and `for-review` authorize
work toward a merge. The latter adds a second review pass. Leave both off
until the PR is ready to land.
