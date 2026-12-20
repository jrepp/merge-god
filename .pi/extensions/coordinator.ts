import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { registerCoordinator } from "../../pi/coordinator.ts";

const projectRoot = realpathSync(fileURLToPath(new URL("../../", import.meta.url)));

export default function coordinator(pi: ExtensionAPI): void {
  registerCoordinator(pi, {
    isCoordinatorContext(ctx) {
      if (!ctx.hasUI || !["tui", "rpc"].includes(ctx.mode) || process.env.MERGE_GOD_API) return false;
      try {
        return realpathSync(ctx.cwd) === projectRoot;
      } catch {
        return false;
      }
    },
    now: Date.now,
    schedule(callback, interval) {
      const timer = setInterval(callback, interval);
      timer.unref();
      return () => clearInterval(timer);
    },
  });
}
