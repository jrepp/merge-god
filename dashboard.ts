#!/usr/bin/env node
/**
 * Real-time Web Dashboard entrypoint for merge-god PR automation.
 *
 * Launches the DashboardController (monitoring configured repositories via
 * pr-loop.ts or striped worker concurrency) and serves the React + Vite +
 * Tailwind web UX with live Server-Sent Events (SSE) updates.
 *
 * Usage:
 *   tsx dashboard.ts [config_file] [--host 127.0.0.1] [--port 4173] [--workers N] [--open]
 *   tsx dashboard.ts --dry-run
 */

import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { parseArgs } from "node:util";
import { fileURLToPath, pathToFileURL } from "node:url";
import { spawn } from "node:child_process";
import chalk from "chalk";

import {
  bootstrapConfig,
  DashboardController,
  DEFAULT_DB_PATH,
  LogWriter,
} from "./dashboard_runtime";
import {
  DEFAULT_DASHBOARD_HOST,
  DEFAULT_DASHBOARD_PORT,
  startDashboardServer,
} from "./dashboard_server";

export interface DashboardCliArgs {
  config: string;
  dryRun: boolean;
  logFile: string;
  dbPath: string;
  host: string;
  port: number;
  workers: number | null;
  open: boolean;
}

export function parseDashboardCliArgs(argv = process.argv.slice(2)): DashboardCliArgs {
  const { values, positionals } = parseArgs({
    args: argv,
    options: {
      "dry-run": { type: "boolean", default: false },
      "log-file": { type: "string" },
      "db-path": { type: "string" },
      host: { type: "string" },
      port: { type: "string" },
      workers: { type: "string" },
      open: { type: "boolean", default: false },
    },
    allowPositionals: true,
  });

  const port = values.port !== undefined ? Number(values.port) : DEFAULT_DASHBOARD_PORT;
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error(`Invalid --port value: ${values.port}`);
  }

  let workers: number | null = null;
  if (values.workers !== undefined) {
    workers = Number(values.workers);
    if (!Number.isInteger(workers) || workers <= 0) {
      throw new Error(`Invalid --workers value: ${values.workers}`);
    }
  }

  return {
    config: positionals[0] ?? "config.yaml",
    dryRun: values["dry-run"] ?? false,
    logFile: values["log-file"] ?? "merge-god-dashboard.log",
    dbPath: values["db-path"] ?? DEFAULT_DB_PATH,
    host: values.host ?? DEFAULT_DASHBOARD_HOST,
    port,
    workers,
    open: values.open ?? false,
  };
}

function openBrowser(url: string): void {
  const cmd =
    process.platform === "darwin" ? "open" : process.platform === "win32" ? "cmd" : "xdg-open";
  const args = process.platform === "win32" ? ["/c", "start", "", url] : [url];
  try {
    const child = spawn(cmd, args, { detached: true, stdio: "ignore" });
    child.unref();
  } catch {
    // non-fatal
  }
}

export async function main(argv = process.argv.slice(2)): Promise<void> {
  const args = parseDashboardCliArgs(argv);

  let logWriter: LogWriter | null = null;
  if (!args.dryRun) {
    logWriter = new LogWriter(args.logFile);
  }

  if (!existsSync(args.config)) {
    const runDryRun = await bootstrapConfig(args.config);
    if (!existsSync(args.config)) process.exit(1);
    if (runDryRun) args.dryRun = true;
  }

  const scriptPath = resolve(dirname(fileURLToPath(import.meta.url)), "pr-loop.ts");
  if (!existsSync(scriptPath)) {
    console.error(chalk.red(`Error: pr-loop.ts not found at ${scriptPath}`));
    process.exit(1);
  }

  const controller = new DashboardController({
    configPath: args.config,
    scriptPath,
    dryRun: args.dryRun,
    logWriter,
    dbPath: args.dbPath,
    workers: args.workers,
  });

  await controller.initDb();

  const loaded = controller.loadConfig();
  if (!loaded.ok) {
    console.error(chalk.red(`Error: ${loaded.error}`));
    logWriter?.close();
    process.exit(1);
  }

  if (args.dryRun) {
    const dryRun = controller.performDryRun();
    if (dryRun.scriptError) {
      console.error(chalk.red(`Error: ${dryRun.scriptError}`));
      process.exit(1);
    }
    console.log(chalk.bold.cyan("\nDry Run Mode"));
    console.log(`Config: ${args.config}`);
    console.log(chalk.green(`Found pr-loop.ts at ${scriptPath}`));
    for (const r of dryRun.results) {
      const badge = !r.enabled
        ? chalk.dim("DISABLED")
        : r.valid
          ? chalk.green("VALID")
          : chalk.red("INVALID");
      console.log(`  [${badge}] ${r.name} (${r.path})`);
      for (const err of r.errors) console.log(chalk.red(`    - ${err}`));
      for (const warn of r.warnings) console.log(chalk.yellow(`    - ${warn}`));
    }
    process.exit(dryRun.ok ? 0 : 1);
  }

  const server = await startDashboardServer({
    controller,
    host: args.host,
    port: args.port,
  });

  controller.startAll();

  const enabledCount = controller.monitors.filter((m) => m.enabled).length;
  console.log(chalk.bold.cyan("\nmerge-god Web Dashboard"));
  console.log(`  URL:          ${chalk.green(server.url)}`);
  console.log(`  SSE Stream:   ${chalk.dim(`${server.url}/api/events`)}`);
  console.log(`  Repositories: ${enabledCount} enabled`);
  if (args.workers) console.log(`  Worker Pool:  ${args.workers} concurrent workers`);
  console.log(`  Log File:     ${chalk.dim(resolve(args.logFile))}\n`);

  if (args.open) openBrowser(server.url);

  let stopping = false;
  const shutdown = async (signal: string): Promise<void> => {
    if (stopping) return;
    stopping = true;
    console.log(chalk.yellow(`\nReceived ${signal}, shutting down...`));
    controller.stopAll();
    await server.stop();
    logWriter?.close();
    process.exit(0);
  };

  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  void main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
