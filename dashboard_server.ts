/**
 * Real-time HTTP + Server-Sent Events (SSE) server for the merge-god web UX.
 *
 * Serves the React + Vite + Tailwind SPA from `packages/dashboard-ui/dist/`
 * and streams live DashboardSnapshot updates over `GET /api/events`.
 */

import http, { type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import type { DashboardSnapshot } from "./dashboard_projections";
import type { DashboardController } from "./dashboard_runtime";
import { renderDashboardPrometheusMetrics } from "./prometheus_metrics";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)));
export const DEFAULT_UI_DIST_DIR = resolve(REPO_ROOT, "packages", "dashboard-ui", "dist");
export const DEFAULT_DASHBOARD_HOST = "127.0.0.1";
export const DEFAULT_DASHBOARD_PORT = 4173;

const MIME_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".txt": "text/plain; charset=utf-8",
};

export interface DashboardServerOptions {
  controller: DashboardController;
  host?: string;
  port?: number;
  uiDistDir?: string;
  keepaliveMs?: number;
}

export interface DashboardServerHandle {
  host: string;
  port: number;
  url: string;
  stop: () => Promise<void>;
}

function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "Content-Length": Buffer.byteLength(body),
  });
  res.end(body);
}

function readJsonBody(req: IncomingMessage, maxBytes = 64 * 1024): Promise<Record<string, unknown>> {
  return new Promise((resolveBody, rejectBody) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on("data", (chunk: Buffer) => {
      total += chunk.length;
      if (total > maxBytes) {
        rejectBody(new Error("Request body too large"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      const text = Buffer.concat(chunks).toString("utf8").trim();
      if (!text) {
        resolveBody({});
        return;
      }
      try {
        const parsed = JSON.parse(text);
        if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
          resolveBody(parsed as Record<string, unknown>);
        } else {
          rejectBody(new Error("JSON body must be an object"));
        }
      } catch {
        rejectBody(new Error("Invalid JSON body"));
      }
    });
    req.on("error", (err) => rejectBody(err));
  });
}

function isAllowedOrigin(req: IncomingMessage): boolean {
  const origin = req.headers.origin;
  if (!origin) return true;
  try {
    const parsed = new URL(origin);
    if (["localhost", "127.0.0.1", "[::1]", "::1"].includes(parsed.hostname)) return true;
    const hostHeader = req.headers.host;
    if (hostHeader && parsed.host === hostHeader) return true;
    return false;
  } catch {
    return false;
  }
}

function serveStaticAsset(res: ServerResponse, uiDistDir: string, pathname: string): void {
  if (!existsSync(uiDistDir)) {
    const fallbackHtml = [
      "<!doctype html><html><head><meta charset='utf-8'><title>merge-god</title></head>",
      "<body style='font-family:system-ui,sans-serif;padding:2rem;background:#0f172a;color:#e2e8f0'>",
      "<h1>merge-god dashboard UI not built</h1>",
      "<p>Run <code>npm run build:ui</code> to build the React + Vite + Tailwind frontend.</p>",
      "<p>API is live at <a style='color:#38bdf8' href='/api/snapshot'>/api/snapshot</a>.</p>",
      "</body></html>",
    ].join("");
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end(fallbackHtml);
    return;
  }

  const normalized = pathname === "/" ? "/index.html" : pathname;
  const candidate = resolve(uiDistDir, "." + normalized);
  let target = candidate;

  if (!target.startsWith(uiDistDir) || !existsSync(target) || statSync(target).isDirectory()) {
    target = join(uiDistDir, "index.html");
  }

  if (!existsSync(target)) {
    res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("Not found");
    return;
  }

  const ext = extname(target).toLowerCase();
  const contentType = MIME_TYPES[ext] ?? "application/octet-stream";
  const content = readFileSync(target);
  const cacheControl = ext === ".html" ? "no-cache" : "public, max-age=31536000, immutable";
  res.writeHead(200, {
    "Content-Type": contentType,
    "Cache-Control": cacheControl,
    "Content-Length": content.length,
  });
  res.end(content);
}

export async function startDashboardServer(
  options: DashboardServerOptions,
): Promise<DashboardServerHandle> {
  const {
    controller,
    host = DEFAULT_DASHBOARD_HOST,
    port = DEFAULT_DASHBOARD_PORT,
    uiDistDir = DEFAULT_UI_DIST_DIR,
    keepaliveMs = 15_000,
  } = options;

  const sseClients = new Set<ServerResponse>();
  let eventId = 0;

  const writeSseSnapshot = (res: ServerResponse, snapshot: DashboardSnapshot): void => {
    eventId += 1;
    res.write(`id: ${eventId}\nevent: snapshot\ndata: ${JSON.stringify(snapshot)}\n\n`);
  };

  const unsubscribe = controller.subscribe((snapshot) => {
    for (const client of sseClients) {
      try {
        writeSseSnapshot(client, snapshot);
      } catch {
        sseClients.delete(client);
      }
    }
  });

  const keepaliveHandle = setInterval(() => {
    for (const client of sseClients) {
      try {
        client.write(": keepalive\n\n");
      } catch {
        sseClients.delete(client);
      }
    }
  }, keepaliveMs);
  keepaliveHandle.unref();

  const server = http.createServer((req, res) => {
    void handleRequest(req, res).catch((err) => {
      if (!res.headersSent) {
        sendJson(res, 500, { error: err instanceof Error ? err.message : String(err) });
      }
    });
  });

  async function handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const method = req.method ?? "GET";
    const parsedUrl = new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`);
    const pathname = parsedUrl.pathname;

    if (method === "POST" && !isAllowedOrigin(req)) {
      sendJson(res, 403, { error: "Forbidden origin" });
      return;
    }

    if (method === "GET" && pathname === "/metrics") {
      const body = renderDashboardPrometheusMetrics(
        controller.getSnapshot(),
        controller.db?.appStore.getWriteQueueStats() ?? null,
      );
      res.writeHead(200, {
        "Content-Type": "text/plain; version=0.0.4; charset=utf-8",
        "Cache-Control": "no-store",
      });
      res.end(body);
      return;
    }

    if (method === "GET" && pathname === "/api/healthz") {
      sendJson(res, 200, {
        ok: true,
        service: "merge-god-dashboard",
        uptime_ms: Math.max(0, Date.now() - controller.startTime.getTime()),
        write_queue: controller.db?.appStore.getWriteQueueStats() ?? null,
      });
      return;
    }

    if (method === "GET" && pathname === "/api/snapshot") {
      sendJson(res, 200, controller.getSnapshot());
      return;
    }

    if (method === "GET" && pathname === "/api/active") {
      const runs = controller.getActiveRuns();
      sendJson(res, 200, { count: runs.length, runs });
      return;
    }

    if (method === "GET" && pathname === "/api/notifications") {
      const parsedUrl = new URL(req.url ?? pathname, "http://127.0.0.1");
      const limitRaw = parsedUrl.searchParams.get("limit");
      const limit = limitRaw ? Number.parseInt(limitRaw, 10) : 100;
      const priority = parsedUrl.searchParams.get("priority") || undefined;
      const repoName = parsedUrl.searchParams.get("repo") || undefined;
      const notifications = controller.getNotifications({
        limit: Number.isFinite(limit) ? limit : 100,
        priority,
        repoName,
      });
      sendJson(res, 200, { count: notifications.length, notifications });
      return;
    }

    if (method === "GET" && pathname === "/api/workers") {
      sendJson(res, 200, controller.getWorkerPoolStatus());
      return;
    }

    if (method === "POST" && pathname === "/api/workers/park") {
      let body: Record<string, unknown> = {};
      try {
        body = await readJsonBody(req);
      } catch {
        // empty body is fine
      }
      const reason = typeof body["reason"] === "string" && body["reason"].trim()
        ? body["reason"].trim()
        : "Operator parked worker pool";
      const cause = typeof body["cause"] === "string" && body["cause"].trim()
        ? body["cause"].trim()
        : "manual";
      sendJson(res, 200, { ok: true, ...controller.parkWorkers(reason, cause) });
      return;
    }

    if (method === "POST" && pathname === "/api/workers/unpark") {
      let body: Record<string, unknown> = {};
      try {
        body = await readJsonBody(req);
      } catch {
        // empty body is fine
      }
      const workers = typeof body["workers"] === "number" && Number.isInteger(body["workers"])
        ? body["workers"]
        : undefined;
      sendJson(res, 200, { ok: true, ...controller.unparkWorkers(workers) });
      return;
    }

    if (method === "GET" && pathname === "/api/model-metrics") {
      const metrics = controller.getModelProviderMetrics();
      sendJson(res, 200, { count: metrics.length, metrics });
      return;
    }

    if (method === "GET" && pathname === "/api/model-evals") {
      const latest = controller.getModelEvalRuns();
      const history = controller.getModelEvalHistory(50);
      sendJson(res, 200, { count: latest.length, latest, history });
      return;
    }

    if (method === "POST" && pathname === "/api/model-evals/run") {
      const result = controller.triggerModelEvalRun();
      sendJson(res, result.started ? 202 : 400, result);
      return;
    }

    if (method === "GET" && pathname === "/api/analysis") {
      const parsedUrl = new URL(req.url ?? pathname, "http://127.0.0.1");
      const limitRaw = parsedUrl.searchParams.get("limit");
      const limit = limitRaw ? Number.parseInt(limitRaw, 10) : 200;
      sendJson(res, 200, controller.getOnlineAnalysis(Number.isFinite(limit) ? limit : 200));
      return;
    }

    if (method === "POST" && pathname === "/api/workers") {
      let body: Record<string, unknown>;
      try {
        body = await readJsonBody(req);
      } catch (err) {
        sendJson(res, 400, { error: err instanceof Error ? err.message : "Invalid body" });
        return;
      }
      const rawWorkers = body["workers"];
      const rawPattern = body["run_pattern"];
      const rawRetryLimit = body["retry_limit"];
      const hasWorkers = rawWorkers !== undefined;
      const hasPattern = rawPattern !== undefined;

      if (!hasWorkers && !hasPattern) {
        sendJson(res, 400, { error: "Field 'workers' or 'run_pattern' is required" });
        return;
      }
      if (hasWorkers && (typeof rawWorkers !== "number" || !Number.isInteger(rawWorkers) || rawWorkers < 0)) {
        sendJson(res, 400, { error: "Field 'workers' (non-negative integer) is required" });
        return;
      }
      if (hasPattern && rawPattern !== "failover" && rawPattern !== "retry" && rawPattern !== "side_by_side") {
        sendJson(res, 400, { error: "Field 'run_pattern' must be one of: failover, retry, side_by_side" });
        return;
      }
      if (hasWorkers) {
        controller.setWorkerCount(rawWorkers as number);
      }
      if (hasPattern) {
        const retryLimit = typeof rawRetryLimit === "number" && Number.isInteger(rawRetryLimit) ? rawRetryLimit : undefined;
        controller.setRunPattern(rawPattern as "failover" | "retry" | "side_by_side", retryLimit);
      }
      sendJson(res, 200, { ok: true, ...controller.getWorkerPoolStatus() });
      return;
    }

    if (method === "GET" && pathname === "/api/events") {
      res.writeHead(200, {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache, no-transform",
        Connection: "keep-alive",
        "X-Accel-Buffering": "no",
      });
      res.write("retry: 2000\n\n");
      sseClients.add(res);
      writeSseSnapshot(res, controller.getSnapshot());
      req.on("close", () => {
        sseClients.delete(res);
      });
      return;
    }

    if (method === "POST" && pathname === "/api/refresh") {
      await controller.refreshAll(true);
      sendJson(res, 200, { ok: true });
      return;
    }

    const repoMatch = pathname.match(/^\/api\/repos\/([^/]+)(?:\/(refresh|confirm|start|stop))?$/);
    if (repoMatch) {
      const repoName = decodeURIComponent(repoMatch[1]!);
      const action = repoMatch[2];

      if (method === "GET" && !action) {
        const snapshot = controller.getRepoSnapshot(repoName);
        if (!snapshot) {
          sendJson(res, 404, { error: `Repository not found: ${repoName}` });
          return;
        }
        sendJson(res, 200, snapshot);
        return;
      }

      if (method === "POST" && action === "refresh") {
        const ok = await controller.refreshRepo(repoName, true);
        if (!ok && !controller.getMonitor(repoName)) {
          sendJson(res, 404, { error: `Repository not found: ${repoName}` });
          return;
        }
        sendJson(res, 200, { ok });
        return;
      }

      if (method === "POST" && action === "confirm") {
        if (!controller.getMonitor(repoName)) {
          sendJson(res, 404, { error: `Repository not found: ${repoName}` });
          return;
        }
        let body: Record<string, unknown>;
        try {
          body = await readJsonBody(req);
        } catch (err) {
          sendJson(res, 400, { error: err instanceof Error ? err.message : "Invalid body" });
          return;
        }
        if (typeof body["approved"] !== "boolean") {
          sendJson(res, 400, { error: "Field 'approved' (boolean) is required" });
          return;
        }
        const ok = controller.confirmRepo(repoName, body["approved"]);
        sendJson(res, 200, { ok, approved: body["approved"] });
        return;
      }

      if (method === "POST" && action === "start") {
        if (!controller.getMonitor(repoName)) {
          sendJson(res, 404, { error: `Repository not found: ${repoName}` });
          return;
        }
        const ok = controller.startRepo(repoName);
        sendJson(res, 200, { ok });
        return;
      }

      if (method === "POST" && action === "stop") {
        if (!controller.getMonitor(repoName)) {
          sendJson(res, 404, { error: `Repository not found: ${repoName}` });
          return;
        }
        const ok = controller.stopRepo(repoName);
        sendJson(res, 200, { ok });
        return;
      }

      if (method === "POST" && action === "restart") {
        if (!controller.getMonitor(repoName)) {
          sendJson(res, 404, { error: `Repository not found: ${repoName}` });
          return;
        }
        const ok = controller.restartRepo(repoName);
        sendJson(res, 200, { ok, restarted: ok });
        return;
      }
    }

    if (pathname.startsWith("/api/")) {
      sendJson(res, 404, { error: `Unknown API route: ${method} ${pathname}` });
      return;
    }

    if (method === "GET" || method === "HEAD") {
      serveStaticAsset(res, uiDistDir, pathname);
      return;
    }

    sendJson(res, 405, { error: `Method not allowed: ${method}` });
  }

  await new Promise<void>((resolveListen, rejectListen) => {
    server.once("error", rejectListen);
    server.listen(port, host, () => {
      server.removeListener("error", rejectListen);
      resolveListen();
    });
  });

  const addr = server.address() as AddressInfo;
  const boundHost = addr.address === "::" ? "127.0.0.1" : addr.address;
  const boundPort = addr.port;
  const url = `http://${boundHost}:${boundPort}`;

  return {
    host: boundHost,
    port: boundPort,
    url,
    stop: async () => {
      unsubscribe();
      clearInterval(keepaliveHandle);
      for (const client of sseClients) {
        try {
          client.end();
        } catch {
          // ignore
        }
      }
      sseClients.clear();
      await new Promise<void>((resolveClose) => server.close(() => resolveClose()));
    },
  };
}
