import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";

const executable = process.platform === "win32" ? "overtruss-web.exe" : "overtruss-web";
const local = join("node_modules", ".overtruss", "bin", executable);
const tool = process.env.OVERTRUSS_WEB || (existsSync(local) ? local : executable);
const checks = [
  "css.design.type-scale",
  "css.design.type-weight-set",
  "css.design.tokens-defined",
  "css.design.spacing-scale",
  "css.design.color-palette",
  "css.design.border-radius",
  "css.design.grid-ratio",
];

const catalog = spawnSync(tool, ["list"], { encoding: "utf8" });
if (catalog.status !== 0 || checks.some((code) => !catalog.stdout.includes(code))) {
  console.error("Run npm run setup:web to install the pinned overtruss-web with all seven design checks.");
  const optional = process.argv.includes("--if-available") && !process.env.OVERTRUSS_WEB && !existsSync(local);
  process.exit(optional && (catalog.error?.code === "ENOENT" || catalog.status === 0) ? 0 : 1);
}

if (process.argv.includes("--audit")) {
  process.exit(spawnSync(tool, ["audit", "."], { stdio: "inherit" }).status ?? 1);
}

for (const code of checks) {
  const result = spawnSync(tool, ["check", code, "."], { stdio: "inherit" });
  if (result.status !== 0) process.exitCode = 1;
}
if (!process.exitCode) console.log("All seven overtruss-web design checks passed.");
