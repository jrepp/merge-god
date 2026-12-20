import { existsSync, readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { ApiProvider, CallApiContextParams, ProviderOptions, ProviderResponse } from "promptfoo";
import { ExecutionPolicy } from "../../../execution_policy";

interface PiModelsJsonProvider {
  baseUrl?: string;
  api?: string;
  apiKey?: string;
  headers?: Record<string, string>;
  models?: Array<{ id?: string; name?: string; maxTokens?: number }>;
}

interface PiModelsJson {
  providers?: Record<string, PiModelsJsonProvider>;
}

function resolveModelsJsonPath(configPath?: string): string {
  if (configPath && configPath.trim()) return configPath.trim();
  const envDir = process.env["PI_CODING_AGENT_DIR"]?.trim();
  if (envDir) return path.join(envDir, "models.json");
  return path.join(os.homedir(), ".pi", "agent", "models.json");
}

function resolveApiKey(rawKey: string | undefined): string {
  if (!rawKey) return "";
  const trimmed = rawKey.trim();
  if (trimmed.startsWith("!")) {
    const cmdLine = trimmed.slice(1).trim();
    const parts = cmdLine.split(/\s+/).filter(Boolean);
    if (parts.length === 0) return "";
    const policy = new ExecutionPolicy();
    const res = policy.runCommandSync(parts[0]!, parts.slice(1), { timeoutMs: 15_000 });
    if (res.status !== 0) {
      throw new Error(`Credential helper failed (${parts[0]}): ${(res.stderr || res.stdout).trim().slice(0, 120)}`);
    }
    return res.stdout.trim();
  }
  if (trimmed.startsWith("$")) {
    return process.env[trimmed.slice(1)] ?? "";
  }
  return process.env[trimmed] ?? trimmed;
}

export default class PiModelProvider implements ApiProvider {
  private readonly providerName: string;
  private readonly modelId: string;
  readonly label: string;
  private readonly dryRun: boolean;
  private readonly modelsJsonPath: string;
  private readonly baseUrlOverride?: string;
  private readonly apiKeyOverride?: string;
  private readonly maxTokens: number;

  constructor(options: ProviderOptions) {
    const cfg = (options.config ?? {}) as Record<string, unknown>;
    this.providerName = typeof cfg["provider"] === "string" ? cfg["provider"].trim() : "default";
    this.modelId = typeof cfg["model"] === "string" ? cfg["model"].trim() : "default";
    this.label = options.label || `${this.providerName}/${this.modelId}`;
    this.dryRun = cfg["dryRun"] === true;
    this.maxTokens = typeof cfg["maxTokens"] === "number" && Number.isFinite(cfg["maxTokens"])
      ? Math.max(128, Math.min(4096, Math.floor(cfg["maxTokens"]))) : 1024;
    this.modelsJsonPath = resolveModelsJsonPath(
      typeof cfg["modelsJsonPath"] === "string" ? cfg["modelsJsonPath"] : undefined,
    );
    this.baseUrlOverride = typeof cfg["baseUrl"] === "string" ? cfg["baseUrl"].trim() : undefined;
    this.apiKeyOverride = typeof cfg["apiKey"] === "string" ? cfg["apiKey"].trim() : undefined;
  }

  id(): string {
    return this.label;
  }

  async callApi(prompt: string, _context?: CallApiContextParams): Promise<ProviderResponse> {
    if (this.dryRun) {
      return {
        output: `[dry-run ${this.providerName}/${this.modelId}] Plan: 1) Identify root cause from failing checks and review comments. 2) Apply targeted fix and run scoped verification tests. 3) Call mg_complete with clear summary or escalate external blockers cleanly.`,
        tokenUsage: { total: 64, prompt: 32, completion: 32 },
      };
    }

    let baseUrl = this.baseUrlOverride ?? "";
    let rawApiKey = this.apiKeyOverride ?? "";
    let extraHeaders: Record<string, string> = {};

    if (!baseUrl) {
      if (!existsSync(this.modelsJsonPath)) {
        return { error: `models.json not found at ${this.modelsJsonPath}` };
      }
      const parsed = JSON.parse(readFileSync(this.modelsJsonPath, "utf8")) as PiModelsJson;
      const entry = parsed.providers?.[this.providerName];
      if (!entry?.baseUrl) {
        return { error: `Provider '${this.providerName}' not found in ${this.modelsJsonPath}` };
      }
      baseUrl = entry.baseUrl.replace(/\/+$/, "");
      rawApiKey = rawApiKey || entry.apiKey || "";
      extraHeaders = entry.headers ?? {};
    }

    let apiKey = "";
    try {
      apiKey = resolveApiKey(rawApiKey);
    } catch (err) {
      return { error: err instanceof Error ? err.message : String(err) };
    }

    const endpoint = baseUrl.endsWith("/chat/completions") ? baseUrl : `${baseUrl}/chat/completions`;
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      ...extraHeaders,
    };
    if (apiKey) {
      headers["Authorization"] = `Bearer ${apiKey}`;
    }

    try {
      const resp = await fetch(endpoint, {
        method: "POST",
        headers,
        body: JSON.stringify({
          model: this.modelId,
          temperature: 0.1,
          max_tokens: this.maxTokens,
          messages: [
            {
              role: "system",
              content:
                "You are a merge-god PR remediation agent. Respond concisely with a concrete, scoped engineering plan that respects repository rules, verification budgets, and mg_complete finalization.",
            },
            { role: "user", content: prompt },
          ],
        }),
        signal: AbortSignal.timeout(90_000),
      });

      const bodyText = await resp.text();
      if (!resp.ok) {
        return { error: `HTTP ${resp.status}: ${bodyText.slice(0, 240)}` };
      }
      const data = JSON.parse(bodyText) as {
        choices?: Array<{ finish_reason?: string; message?: { content?: string; reasoning_content?: string } }>;
        usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };
      };
      const msg = data.choices?.[0]?.message;
      const output = (msg?.content ?? "").trim();
      const usage = data.usage;
      const tokenUsage = usage ? {
        total: usage.total_tokens ?? (usage.prompt_tokens ?? 0) + (usage.completion_tokens ?? 0),
        prompt: usage.prompt_tokens ?? 0, completion: usage.completion_tokens ?? 0,
      } : undefined;
      if (!output || data.choices?.[0]?.finish_reason === "length") {
        return { error: !output ? "Provider returned no final answer; reasoning-only output is not completion evidence."
          : "Provider exhausted its output budget; truncated text is not a completed evaluation answer.", tokenUsage };
      }
      return { output, tokenUsage };
    } catch (err) {
      return { error: err instanceof Error ? err.message : String(err) };
    }
  }
}
