---
title: Quickstart
description: Connect your first repository and land a pull request.
group: Getting Started
order: 3
---

[Install merge-god](https://jrepp.github.io/merge-god/docs/installation/) and [configure Pi](https://jrepp.github.io/merge-god/docs/pi-provider-setup/)
before your first run.

## 1. Add a repository

Run this in the directory where you want to keep `config.yaml`. Replace
`/path/to/repo` with the path to a local checkout that has a GitHub remote.

```bash
merge-god init --repo /path/to/repo
```

Already have a config? [Add the repository](https://jrepp.github.io/merge-god/docs/configuration/#repositories)
to the existing `repos` list.

## 2. Check your machine

Run `doctor` to check Node, Git, `gh`, GitHub authentication, `pi`, and repository paths.

```bash
merge-god doctor
```

It accepts existing GitHub auth from `GITHUB_TOKEN`, `GH_TOKEN`, or
`gh auth token`. Run `gh auth login` only if no token is available.

## 3. Open the dashboard

```bash
merge-god dashboard --open
```

Leave the command running. The Sanctum shows the queue and current activity
across your enabled repositories.

## 4. Drive it with labels

Add `for-landing` to a PR you're ready to merge, or choose another label below.

| Label | Behavior |
| --- | --- |
| `for-landing` | Resolve conflicts, address reviews, fix CI, then merge. |
| `for-review` | Add a second review for quality and security before merging. |
| `duplicate` | Pause processing while you check for overlapping changes with `merge-god duplicates`. |
| _(no label)_ | Skipped. |

Want the agent to implement issues too? Enable
[issue watching](https://jrepp.github.io/merge-god/docs/usage/#issue-watching) and label issues `for-impl`.
