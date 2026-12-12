import { useCallback, useEffect, useRef, useState } from "react";
import type { DashboardSnapshot } from "../types";

export type StreamStatus = "connecting" | "connected" | "reconnecting" | "paused";

export interface DashboardStreamState {
  snapshot: DashboardSnapshot | null;
  status: StreamStatus;
  paused: boolean;
  lastError: string | null;
  setPaused: (paused: boolean) => void;
  refreshAll: () => Promise<void>;
  refreshRepo: (repoName: string) => Promise<void>;
  confirmRepo: (repoName: string, approved: boolean) => Promise<void>;
  startRepo: (repoName: string) => Promise<void>;
  stopRepo: (repoName: string) => Promise<void>;
  restartRepo: (repoName: string) => Promise<void>;
  setWorkers: (workers: number) => Promise<void>;
}

async function postJson(url: string, body?: Record<string, unknown>): Promise<void> {
  const res = await fetch(url, {
    method: "POST",
    headers: body ? { "Content-Type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) {
    const text = await res.text().catch(() => res.statusText);
    throw new Error(text || `HTTP ${res.status}`);
  }
}

export function useDashboardStream(): DashboardStreamState {
  const [snapshot, setSnapshot] = useState<DashboardSnapshot | null>(null);
  const [status, setStatus] = useState<StreamStatus>("connecting");
  const [paused, setPausedState] = useState(false);
  const [lastError, setLastError] = useState<string | null>(null);
  const pausedRef = useRef(false);
  const bufferedRef = useRef<DashboardSnapshot | null>(null);

  const setPaused = useCallback((next: boolean) => {
    pausedRef.current = next;
    setPausedState(next);
    if (!next && bufferedRef.current) {
      setSnapshot(bufferedRef.current);
      bufferedRef.current = null;
      setStatus("connected");
    } else if (next) {
      setStatus("paused");
    }
  }, []);

  useEffect(() => {
    let active = true;
    const source = new EventSource("/api/events");

    source.addEventListener("open", () => {
      if (!active) return;
      setLastError(null);
      setStatus(pausedRef.current ? "paused" : "connected");
    });

    source.addEventListener("snapshot", (ev: MessageEvent<string>) => {
      if (!active) return;
      try {
        const next = JSON.parse(ev.data) as DashboardSnapshot;
        if (pausedRef.current) {
          bufferedRef.current = next;
        } else {
          setSnapshot(next);
          setStatus("connected");
        }
      } catch (err) {
        setLastError(err instanceof Error ? err.message : "Failed to parse SSE payload");
      }
    });

    source.addEventListener("error", () => {
      if (!active) return;
      if (!pausedRef.current) {
        setStatus("reconnecting");
      }
    });

    return () => {
      active = false;
      source.close();
    };
  }, []);

  const refreshAll = useCallback(async () => {
    await postJson("/api/refresh");
  }, []);

  const refreshRepo = useCallback(async (repoName: string) => {
    await postJson(`/api/repos/${encodeURIComponent(repoName)}/refresh`);
  }, []);

  const confirmRepo = useCallback(async (repoName: string, approved: boolean) => {
    await postJson(`/api/repos/${encodeURIComponent(repoName)}/confirm`, { approved });
  }, []);

  const startRepo = useCallback(async (repoName: string) => {
    await postJson(`/api/repos/${encodeURIComponent(repoName)}/start`);
  }, []);

  const stopRepo = useCallback(async (repoName: string) => {
    await postJson(`/api/repos/${encodeURIComponent(repoName)}/stop`);
  }, []);

  const restartRepo = useCallback(async (repoName: string) => {
    await postJson(`/api/repos/${encodeURIComponent(repoName)}/restart`);
  }, []);

  const setWorkers = useCallback(async (workers: number) => {
    await postJson("/api/workers", { workers });
  }, []);

  return {
    snapshot,
    status,
    paused,
    lastError,
    setPaused,
    refreshAll,
    refreshRepo,
    confirmRepo,
    startRepo,
    stopRepo,
    restartRepo,
    setWorkers,
  };
}
