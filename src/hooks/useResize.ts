import { useCallback, useRef, useState } from "react";
import { appStorage } from "../lib/appStorage";

function loadJSON<T>(key: string, fallback: T): T {
  try {
    const raw = appStorage.getItem(key);
    if (raw) return JSON.parse(raw) as T;
  } catch {
    /* ignore — falls back below */
  }
  return fallback;
}
function saveJSON(key: string, value: unknown) {
  try {
    appStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* private browsing / quota — fine to just not persist */
  }
}

/** One ratio (0-100), draggable along one axis, clamped to [min, max]. Used
 * for the top/bottom library-row split and the preview-panel width. */
export function useSingleResize(storageKey: string, initial: number, min: number, max: number, invert = false) {
  const [value, setValue] = useState(() => loadJSON(storageKey, initial));
  const valRef = useRef(value);
  valRef.current = value;

  const startDrag = useCallback(
    (
      e: React.PointerEvent,
      opts: {
        axis: "x" | "y";
        containerPx: number;
        unit: "percent" | "px";
        maxPx?: number;
        minPx?: number;
      },
    ) => {
      e.preventDefault();
      const startPos = opts.axis === "x" ? e.clientX : e.clientY;
      const startValue = valRef.current;
      let latestVal = startValue;
      const effectiveMin = opts.minPx != null ? opts.minPx : min;
      const effectiveMax = opts.maxPx != null ? Math.min(max, opts.maxPx) : max;

      document.body.style.cursor = opts.axis === "x" ? "col-resize" : "row-resize";
      document.body.style.userSelect = "none";

      function move(ev: PointerEvent) {
        const pos = opts.axis === "x" ? ev.clientX : ev.clientY;
        const delta = (pos - startPos) * (invert ? -1 : 1);
        const deltaVal = opts.unit === "percent" ? (delta / Math.max(1, opts.containerPx)) * 100 : delta;
        latestVal = Math.max(effectiveMin, Math.min(effectiveMax, startValue + deltaVal));
        setValue(latestVal);
      }
      function up() {
        document.body.style.cursor = "";
        document.body.style.userSelect = "";
        window.removeEventListener("pointermove", move);
        window.removeEventListener("pointerup", up);
        window.removeEventListener("pointercancel", up);
        saveJSON(storageKey, latestVal);
      }
      window.addEventListener("pointermove", move);
      window.addEventListener("pointerup", up);
      window.addEventListener("pointercancel", up);
    },
    [min, max, storageKey, invert],
  );

  const reset = useCallback(() => {
    setValue(initial);
    saveJSON(storageKey, initial);
  }, [initial, storageKey]);

  const set = useCallback(
    (newVal: number) => {
      const clamped = Math.max(min, Math.min(max, newVal));
      setValue(clamped);
      saveJSON(storageKey, clamped);
    },
    [min, max, storageKey],
  );

  return { value, startDrag, reset, set };
}

/** N adjacent percentages summing to 100 — dragging the splitter between
 * index i and i+1 trades width only between those two neighbors (the same
 * zero-sum, recompute-from-drag-start-snapshot model already validated for
 * table-column resize elsewhere in this codebase's reference notes), so
 * the group's total never needs a separate "how much space is left" check
 * and never drifts off 100. */
export function useResizeGroup(storageKey: string, min = 8, defaultRatios?: number[]) {
  const [sizes, setSizesState] = useState<number[]>(() => {
    const loaded = loadJSON<number[]>(storageKey, []);
    if (loaded && loaded.length > 0 && Math.abs(loaded.reduce((a, b) => a + b, 0) - 100) < 0.5) {
      return loaded;
    }
    return defaultRatios ?? [];
  });
  const dragRef = useRef<{ index: number; startX: number; startA: number; startB: number; totalPx: number } | null>(
    null,
  );

  const setSizes = useCallback(
    (next: number[]) => {
      setSizesState(next);
      saveJSON(storageKey, next);
    },
    [storageKey],
  );

  /** Ensures `sizes` has exactly `n` entries, redistributing evenly when the
   * count changes (a column added/removed) while leaving existing widths
   * alone otherwise — call on every render with the current column count. */
  const syncCount = useCallback(
    (n: number, defaultRatiosOverride?: number[]) => {
      setSizesState((prev) => {
        if (prev.length === n && Math.abs(prev.reduce((a, b) => a + b, 0) - 100) < 0.5) return prev;
        const fallback = defaultRatiosOverride ?? defaultRatios;
        const next =
          fallback && fallback.length === n && Math.abs(fallback.reduce((a, b) => a + b, 0) - 100) < 0.5
            ? fallback
            : n > 0
            ? new Array(n).fill(100 / n)
            : [];
        saveJSON(storageKey, next);
        return next;
      });
    },
    [storageKey, defaultRatios],
  );

  const startDrag = useCallback(
    (index: number, e: React.PointerEvent, containerEl: HTMLElement) => {
      e.preventDefault();
      e.stopPropagation();
      const totalPx = containerEl.getBoundingClientRect().width;
      dragRef.current = { index, startX: e.clientX, startA: sizes[index], startB: sizes[index + 1], totalPx };
      document.body.style.cursor = "col-resize";
      document.body.style.userSelect = "none";

      function move(ev: PointerEvent) {
        const ds = dragRef.current;
        if (!ds) return;
        const deltaPct = ((ev.clientX - ds.startX) / ds.totalPx) * 100;
        const newA = Math.max(min, Math.min(ds.startA + ds.startB - min, ds.startA + deltaPct));
        const newB = ds.startA + ds.startB - newA;
        setSizesState((prev) => {
          const next = [...prev];
          next[ds.index] = newA;
          next[ds.index + 1] = newB;
          return next;
        });
      }

      function up() {
        dragRef.current = null;
        document.body.style.cursor = "";
        document.body.style.userSelect = "";
        window.removeEventListener("pointermove", move);
        window.removeEventListener("pointerup", up);
        window.removeEventListener("pointercancel", up);
        setSizesState((curr) => {
          saveJSON(storageKey, curr);
          return curr;
        });
      }

      window.addEventListener("pointermove", move);
      window.addEventListener("pointerup", up);
      window.addEventListener("pointercancel", up);
    },
    [sizes, min, storageKey],
  );

  const resetPair = useCallback(
    (index: number) => {
      setSizesState((prev) => {
        const next = [...prev];
        if (defaultRatios && defaultRatios[index] !== undefined && defaultRatios[index + 1] !== undefined) {
          const sum = next[index] + next[index + 1];
          const defaultSum = defaultRatios[index] + defaultRatios[index + 1];
          if (defaultSum > 0) {
            next[index] = (defaultRatios[index] / defaultSum) * sum;
            next[index + 1] = sum - next[index];
            saveJSON(storageKey, next);
            return next;
          }
        }
        const mid = (next[index] + next[index + 1]) / 2;
        next[index] = mid;
        next[index + 1] = mid;
        saveJSON(storageKey, next);
        return next;
      });
    },
    [storageKey, defaultRatios],
  );

  const resetAll = useCallback(
    (overrideRatios?: number[]) => {
      setSizesState((prev) => {
        const target = overrideRatios ?? defaultRatios;
        const next =
          target && target.length > 0
            ? target
            : prev.length > 0
            ? new Array(prev.length).fill(100 / prev.length)
            : [];
        saveJSON(storageKey, next);
        return next;
      });
    },
    [storageKey, defaultRatios],
  );

  return { sizes, setSizes, syncCount, startDrag, resetPair, resetAll };
}
