---
title: Pi provider setup
description: Configure the local embedded Pi agent and onboard model providers for merge-god.
group: Guides
order: 14
---

merge-god launches the local `pi` command for each agent run and injects its
coordination extension automatically. Provider credentials, the default
provider, and the default model are owned by Pi rather than `config.yaml`.

## 1. Locate Pi's configuration

Pi reads global configuration from `~/.pi/agent` by default:

| File | Purpose |
| --- | --- |
| `settings.json` | Selects the default provider, model, and thinking level |
| `models.json` | Adds custom providers and models |
| `auth.json` | Pi-managed credentials; treat this file as sensitive |

Set `PI_CODING_AGENT_DIR` before starting merge-god to use another directory.
Project-specific Pi settings can also live in `.pi/settings.json`.

## 2. Configure a built-in provider

Export the provider's credential in the environment that starts merge-god.
For example:

```bash
export ANTHROPIC_API_KEY="..."
pi --list-models anthropic
```

Then merge these defaults into `~/.pi/agent/settings.json`, using a model ID
reported by `pi --list-models`:

```json
{
  "defaultProvider": "anthropic",
  "defaultModel": "MODEL_ID_FROM_PI",
  "defaultThinkingLevel": "high"
}
```

Pi supports other built-in providers through their corresponding environment
variables, such as `OPENAI_API_KEY`, `GEMINI_API_KEY`, or
`OPENROUTER_API_KEY`. `pi --help` lists the credentials supported by the
installed Pi version.

## 3. Add a compatible provider

For an internal gateway or local model server, add the provider to
`~/.pi/agent/models.json`. This example keeps the secret in an environment
variable rather than JSON:

```json
{
  "providers": {
    "company-gateway": {
      "baseUrl": "https://llm.example.com/v1",
      "api": "openai-completions",
      "apiKey": "COMPANY_LLM_API_KEY",
      "models": [
        {
          "id": "company-coder",
          "name": "Company Coder",
          "reasoning": true,
          "contextWindow": 128000,
          "maxTokens": 16384,
          "compat": {
            "supportsDeveloperRole": false,
            "supportsReasoningEffort": false
          }
        }
      ]
    }
  }
}
```

Export `COMPANY_LLM_API_KEY`, then select `company-gateway` and
`company-coder` in `settings.json`. Supported API adapters include
`openai-completions`, `openai-responses`, `anthropic-messages`, and
`google-generative-ai`.

The `apiKey` value may be an environment variable name or a command prefixed
with `!` that prints a credential. Do not commit literal credentials. Providers
that require a custom wire protocol or OAuth flow need a Pi provider extension
instead of a `models.json` entry.

## 4. Verify the provider

First verify Pi can discover the provider and complete a real request:

```bash
pi --list-models company-gateway
pi --provider company-gateway --model company-coder \
  --print "Reply with exactly: provider-ok"
```

Then verify merge-god's local prerequisites and inspect a PR plan without
starting the agent:

```bash
merge-god doctor
merge-god pr 123 --dry-run
```

`merge-god doctor` verifies that `pi` is installed; the direct `pi --print`
request is what verifies provider authentication and model access. Once both
checks pass, run a labelled test PR through `merge-god pr 123` for an end-to-end
check.

## 5. Verify trajectory telemetry

The bundled merge-god Pi extension records lifecycle events at the source. It
times the agent, each turn, and every tool call, and accumulates the model,
input/output/cache tokens, and exact cost reported on Pi assistant messages.
The agent does not have to estimate or manually report these values.

After processing the labelled test PR, inspect the result:

```bash
merge-god history
merge-god history <run-prefix>
merge-god history --profile
```

For a custom provider, configure accurate model prices in Pi so its
message-level `usage.cost.total` is meaningful. Provider costs use the Pi model
definition's input, output, cache-read, and cache-write rates. A free local
model may legitimately report zero; unavailable usage or cost remains unknown
in merge-god instead of being inferred from wall-clock time.

## Environment note

Pi inherits the environment of the merge-god process, so credentials exported
only in an interactive shell will not automatically reach a service, cron job,
or terminal multiplexer started elsewhere. Configure credentials where
merge-god itself is launched.

The target repository's `.env` file is not a general Pi credential loader.
merge-god imports only `ZAI_API_KEY`, `PI_PROVIDER`, and `PI_MODEL` from that
file. `PI_PROVIDER` and `PI_MODEL` pin the model the agent runs on — merge-god
passes them to pi as `--provider`/`--model` CLI flags, so they do not depend
on ambient shell state. For example:

```ini
PI_PROVIDER=rhaiis
PI_MODEL=glm-5-3
```

Export all other provider variables in the parent environment or use Pi's
credential files and key-command support.

## Parked Worker & Provider Auth Recovery Runbook

When a model provider session expires (`HTTP 401 Unauthorized`, credential helper
failure, or repeated zero-token rapid failures), `merge-god` automatically
transitions the worker pool into the **`parked`** state so open PRs do not
accumulate false `merge:failed` / `merge:blocked` labels.

### 1. Prometheus Alerting (`GET /metrics`)

Scrape `http://127.0.0.1:4173/metrics` with Prometheus and alert when workers
park:

```yaml
- alert: MergeGodWorkerPoolParked
  expr: merge_god_worker_pool_parked == 1
  for: 1m
  labels:
    severity: critical
  annotations:
    summary: "merge-god worker pool is parked"
    description: "Inspect /api/workers for parked_reason and run the provider auth recovery runbook."
```

Key exported metrics include:

- `merge_god_worker_pool_parked` (`1` when parked, `0` otherwise)
- `merge_god_worker_pool_state{state="running|paused|parked"}`
- `merge_god_worker_pool_parked_duration_seconds`
- `merge_god_worker_pool_park_events_total{cause="..."}`
- `merge_god_model_runs_total{provider,model,outcome}` & `merge_god_model_eval_pass_rate{provider,model,suite}`
- `merge_god_db_write_queue_retries_total` & `merge_god_db_write_queue_failed_total`

### 2. Re-authenticating a Credential Helper (`!cmd` in `models.json`)

For providers backed by a short-lived SSO credential helper (such as
`apiKey: "!rhaiis-cred-helper token"` or another custom key helper):

1. Re-authenticate interactively:

   ```bash
   <your-cred-helper> login
   ```

2. Install the helper's background keepalive (if supported) so idle sessions do
   not expire:

   ```bash
   <your-cred-helper> keepalive --install
   ```

3. Verify the helper returns a valid token, then unpark the worker pool online
   (zero restart required):

   ```bash
   curl -X POST http://127.0.0.1:4173/api/workers/unpark
   ```

You can also attach your local team-specific instructions to `config.yaml` via
`provider_auth_runbook:` so they appear automatically in `/api/workers` and
urgent `/alerts` notifications whenever the pool parks on an auth failure.
