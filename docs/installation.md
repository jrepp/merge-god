---
title: Installation
description: Prerequisites and setup for merge-god.
group: Getting Started
order: 2
---

## Prerequisites

| Tool | Why | Notes |
| --- | --- | --- |
| **Node.js 22+** | Runtime | Check with `node --version` |
| **npm / npx** | Package runner | Ships with Node.js |
| **[gh](https://cli.github.com/)** | GitHub API access | Existing token auth is fine; use `gh auth login` only if needed |
| **`pi`** | The AI coding agent | Must be on your `PATH`. Follow [Pi provider setup](https://jrepp.github.io/merge-god/docs/pi-provider-setup/) to configure credentials and a default model. |
| **Git** | Repo operations | With a GitHub remote |

### Optional

- **`doormat`** — AWS credential manager. If present, the dashboard refreshes
  credentials before launching each repo monitor. See
  [Configuration](https://jrepp.github.io/merge-god/docs/configuration/#doormat-aws-credentials).

## 1. Check prerequisites

```bash
node --version
gh --version
pi --version
```

## 2. Make sure GitHub API auth is available

merge-god checks `GITHUB_TOKEN`, then `GH_TOKEN`, then the GitHub CLI.
If neither environment variable is set, check the CLI login.

```bash
gh auth token >/dev/null || gh auth login
```

## 3. Install from source

Clone merge-god, install its dependencies, and build the web dashboard.

```bash
git clone https://github.com/jrepp/merge-god.git
cd merge-god
npm ci
npm run build:ui
npm link
```

`npm link` makes the `merge-god` command available from other directories.
Keep the checkout in place while you use it.

Next, follow the [quickstart](https://jrepp.github.io/merge-god/docs/quickstart/) to connect your first repository
and check your setup.
