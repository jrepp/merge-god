# Contributing to merge-god

A good first PR fixes one thing that made a merge harder than it needed to be.
A confusing setup step, a missed hold label, or an unreadable dashboard state
all count.

**[Contributor guide](docs/contributing.md)** · [Where to edit](docs/contributing.md#where-to-edit) · [Checks to run](docs/contributing.md#check-your-change) · [Web design guide](docs/web-design.md)

## Before you open a PR

- Branch from `main` and keep the change focused. For a bug, add a test that
  reproduces it. For a setup fix, try the instructions from a fresh checkout.
- Run `npm run ci` for application changes. For public docs, run
  `npm run markdownlint` and build the site with `npm --prefix site run build`
  after installing its dependencies with `npm --prefix site ci`.
- Check `git diff --cached`. Leave local configuration, credentials, databases,
  and unrelated edits out of the commit.
- Use Conventional Commits and a matching PR title. For example,
  `fix(ledger): keep long repository names readable on phones`.

## Tell reviewers what to look for

Describe the problem, what changed, and how to verify it. Include the commands
you ran, their results, and any checks you skipped and why. Call out remaining
work. For a visual change, include desktop and phone screenshots with sample data.

Open a draft if you want feedback before the work is ready to land.
Both `for-review` and `for-landing` can lead to a merge. Leave those labels off
when you only want feedback.
