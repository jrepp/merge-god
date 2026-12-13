import { useCallback, useEffect, useState } from "react";

export type PageId = "sanctum" | "sectors" | "ledger" | "vaults" | "acolytes" | "alerts" | "analysis" | "decrees";

export interface DashboardRoute {
  page: PageId;
  repoName: string | null;
}

export function parseRoute(pathname: string): DashboardRoute {
  const trimmed = pathname.replace(/\/+$/, "") || "/";
  if (trimmed === "/") return { page: "sanctum", repoName: null };
  if (trimmed === "/sectors") return { page: "sectors", repoName: null };
  if (trimmed === "/ledger") return { page: "ledger", repoName: null };
  if (trimmed === "/alerts") return { page: "alerts", repoName: null };
  if (trimmed === "/analysis") return { page: "analysis", repoName: null };
  if (trimmed === "/decrees") return { page: "decrees", repoName: null };
  if (trimmed === "/vaults") return { page: "vaults", repoName: null };
  if (trimmed.startsWith("/vaults/")) {
    return { page: "vaults", repoName: decodeURIComponent(trimmed.slice("/vaults/".length)) };
  }
  if (trimmed === "/acolytes") return { page: "acolytes", repoName: null };
  if (trimmed.startsWith("/acolytes/")) {
    return { page: "acolytes", repoName: decodeURIComponent(trimmed.slice("/acolytes/".length)) };
  }
  return { page: "sanctum", repoName: null };
}

export function buildPath(page: PageId, repoName?: string | null): string {
  if (page === "sanctum") return "/";
  if ((page === "vaults" || page === "acolytes") && repoName) {
    return `/${page}/${encodeURIComponent(repoName)}`;
  }
  return `/${page}`;
}

export function useDashboardRoute(): {
  route: DashboardRoute;
  navigate: (page: PageId, repoName?: string | null) => void;
} {
  const [route, setRoute] = useState<DashboardRoute>(() => parseRoute(window.location.pathname));

  useEffect(() => {
    const onPop = () => setRoute(parseRoute(window.location.pathname));
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  const navigate = useCallback((page: PageId, repoName?: string | null) => {
    const nextPath = buildPath(page, repoName);
    if (window.location.pathname !== nextPath) {
      window.history.pushState(null, "", nextPath);
    }
    setRoute({ page, repoName: repoName ?? null });
    window.scrollTo({ top: 0, behavior: "smooth" });
  }, []);

  return { route, navigate };
}
