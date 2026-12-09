import { useSyncExternalStore } from "react";
import { listen } from "@tauri-apps/api/event";
import { replaygainApi, type ReplayGainProgressPayload } from "../api";
import { tr, useLanguage } from "../lib/i18n";

export interface ReplayGainScanState {
  current: number;
  total: number;
}

let currentScan: ReplayGainScanState | null = null;
const listeners = new Set<() => void>();
let listenerSetup = false;
let hasLiveEvent = false;

function setupListeners() {
  if (listenerSetup) return;
  listenerSetup = true;

  listen<ReplayGainProgressPayload>("replaygain:progress", (e) => {
    hasLiveEvent = true;
    currentScan = { current: e.payload.current, total: e.payload.total };
    listeners.forEach((l) => l());
  }).catch(() => {});

  listen("replaygain:complete", () => {
    hasLiveEvent = true;
    currentScan = null;
    listeners.forEach((l) => l());
  }).catch(() => {});

  replaygainApi
    .getStatus()
    .then((st) => {
      // Discard stale getStatus result if any live event (progress or complete)
      // has already arrived, or if currentScan is already set.
      if (!hasLiveEvent && st.is_scanning && currentScan === null) {
        currentScan = { current: Number(st.scanned), total: Number(st.total) };
        listeners.forEach((l) => l());
      }
    })
    .catch(() => {});
}

export function subscribeReplayGain(onStoreChange: () => void) {
  setupListeners();
  listeners.add(onStoreChange);
  return () => {
    listeners.delete(onStoreChange);
  };
}

export function getReplayGainSnapshot(): ReplayGainScanState | null {
  return currentScan;
}

export function getIsReplayGainScanning(): boolean {
  return currentScan !== null;
}

export function useReplayGainScan(): ReplayGainScanState | null {
  useLanguage();
  return useSyncExternalStore(subscribeReplayGain, getReplayGainSnapshot);
}

export function useIsReplayGainScanning(): boolean {
  useLanguage();
  return useSyncExternalStore(subscribeReplayGain, getIsReplayGainScanning);
}

/**
 * Isolated ReplayGain progress pill for the main window titlebar.
 * Subscribes directly to the replaygain event store so progress updates
 * do NOT trigger full AppContent / PlaylistTable / FacetColumn re-renders.
 */
export function ReplayGainPill({ scanActive }: { scanActive?: boolean }) {
  useLanguage();
  const rgScan = useReplayGainScan();

  if (!rgScan || scanActive) return null;

  const total = Math.max(rgScan.total, rgScan.current);

  return (
    <span
      className="font-mono tabular-nums text-xs text-[var(--accent)] font-medium flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-[var(--accent)]/10 border-0"
      data-tauri-drag-region="false"
    >
      <svg
        width="13"
        height="13"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        className="animate-spin flex-none transform-gpu will-change-transform"
      >
        <path d="m16 16 3-8 3 8c-.87.65-1.92 1-3 1s-2.13-.35-3-1Z" />
        <path d="m2 16 3-8 3 8c-.87.65-1.92 1-3 1s-2.13-.35-3-1Z" />
        <path d="M7 21h10" />
        <path d="M12 3v18" />
        <path d="M3 7h2c2 0 5-1 7-2 2 1 5 2 7 2h2" />
      </svg>
      <span>ReplayGain {rgScan.current}/{total}…</span>
    </span>
  );
}

/**
 * Isolated ReplayGain progress badge for the Settings Modal header.
 */
export function ReplayGainSettingsPill({
  scanActive,
  rescanning,
}: {
  scanActive?: boolean;
  rescanning?: boolean;
}) {
  useLanguage();
  const rgScan = useReplayGainScan();

  if (!rgScan || scanActive || rescanning) return null;

  const total = Math.max(rgScan.total, rgScan.current);

  return (
    <span className="font-mono text-xs text-[var(--cyan)] font-medium flex items-center gap-1.5 ml-2 px-2.5 py-0.5 rounded-full bg-[var(--cyan)]/15 border-0 shadow-sm">
      <svg
        className="h-3.5 w-3.5 flex-none text-[var(--cyan)] animate-pulse"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <path d="m16 16 3-8 3 8c-.87.65-1.92 1-3 1s-2.13-.35-3-1Z" />
        <path d="m2 16 3-8 3 8c-.87.65-1.92 1-3 1s-2.13-.35-3-1Z" />
        <path d="M7 21h10" />
        <path d="M12 3v18" />
        <path d="M3 7h2c2 0 5-1 7-2 2 1 5 2 7 2h2" />
      </svg>
      <span>ReplayGain {rgScan.current}/{total}…</span>
    </span>
  );
}

/**
 * Isolated ReplayGain badge for the Library Popover header.
 */
export function ReplayGainLibraryBadge({ isScanning }: { isScanning: boolean }) {
  useLanguage();
  const rgScan = useReplayGainScan();

  if (rgScan) {
    const total = Math.max(rgScan.total, rgScan.current);
    return (
      <span className="font-mono text-xs px-2 py-0.5 rounded-lg bg-amber-500/10 border-0 text-amber-400">
        ReplayGain: {rgScan.current}/{total}
      </span>
    );
  }
  if (isScanning) {
    return (
      <span className="font-mono text-xs px-2 py-0.5 rounded-lg bg-[var(--accent)]/10 border-0 text-[var(--accent)] animate-pulse">
        {tr("Сканирование…")}
      </span>
    );
  }
  return null;
}
