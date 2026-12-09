import React, { createContext, useContext, useRef, useState, useCallback, useMemo } from "react";
import type { FacetFilter, FacetKind } from "../types";

export type DragPayload =
  | { type: "facet"; kind: FacetKind; value: string; contextFilters?: FacetFilter[] }
  | { type: "facet_all"; kind: FacetKind; values?: string[]; contextFilters?: FacetFilter[] }
  | { type: "facet_multiple"; kind: FacetKind; values: string[]; contextFilters?: FacetFilter[] }
  | { type: "track"; id: number; title: string; artist?: string }
  | { type: "tracks"; ids: number[]; count: number }
  | { type: "reorder"; tabId: string; trackId: number; fromIndex: number; title?: string }
  | { type: "active_selection"; count?: number; ids?: number[] };

export type DropTarget =
  | { type: "tab"; tabId: string }
  | { type: "table"; insertIndex?: number; targetTrackId?: number; insertAfter?: boolean }
  | { type: "showcase" }
  | { type: "new_tab" };

interface DragContextValue {
  isDragging: boolean;
  activePayload: DragPayload | null;
  hoveredTabId: string | null;
  hoveredTableInsertIndex: number | null;
  isTableHovered: boolean;
  isShowcaseHovered: boolean;
  isNewTabHovered: boolean;
  startDrag: (
    e: React.PointerEvent,
    payload: DragPayload,
    title: string,
    subtitle?: string,
  ) => void;
  setDropHandler: (
    handler: (target: DropTarget, payload: DragPayload) => void | Promise<void>,
  ) => void;
}

const DragContext = createContext<DragContextValue | null>(null);

export function useDragDrop() {
  const ctx = useContext(DragContext);
  if (!ctx) {
    throw new Error("useDragDrop must be used within a DragProvider");
  }
  return ctx;
}

interface DragPreviewInfo {
  title: string;
  subtitle?: string;
  initialX: number;
  initialY: number;
}

export function DragProvider({ children }: { children: React.ReactNode }) {
  const [isDragging, setIsDragging] = useState(false);
  const [activePayload, setActivePayload] = useState<DragPayload | null>(null);
  const [preview, setPreview] = useState<DragPreviewInfo | null>(null);
  const [hoveredTabId, setHoveredTabId] = useState<string | null>(null);
  const [hoveredTableInsertIndex, setHoveredTableInsertIndex] = useState<number | null>(null);
  const [isTableHovered, setIsTableHovered] = useState(false);
  const [isShowcaseHovered, setIsShowcaseHovered] = useState(false);
  const [isNewTabHovered, setIsNewTabHovered] = useState(false);

  const ghostRef = useRef<HTMLDivElement>(null);
  const dropHandlerRef = useRef<((target: DropTarget, payload: DragPayload) => void | Promise<void>) | null>(null);
  const dragRef = useRef<{
    payload: DragPayload;
    title: string;
    subtitle?: string;
    startX: number;
    startY: number;
    hasMoved: boolean;
  } | null>(null);

  const setDropHandler = useCallback(
    (handler: (target: DropTarget, payload: DragPayload) => void | Promise<void>) => {
      dropHandlerRef.current = handler;
    },
    [],
  );

  const startDrag = useCallback(
    (
      e: React.PointerEvent,
      payload: DragPayload,
      title: string,
      subtitle?: string,
    ) => {
      // Only drag on primary mouse button
      if (e.button !== 0) return;

      dragRef.current = {
        payload,
        title,
        subtitle,
        startX: e.clientX,
        startY: e.clientY,
        hasMoved: false,
      };

      let rafId: number | null = null;
      let lastX = e.clientX;
      let lastY = e.clientY;

      // Local cached state to avoid redundant React state dispatches during drag
      let curHoveredTabId: string | null = null;
      let curIsTableHovered = false;
      let curIsShowcaseHovered = false;
      let curIsNewTabHovered = false;
      let curHoveredTableInsertIndex: number | null = null;

      const checkDropTargets = (x: number, y: number) => {
        const el = document.elementFromPoint(x, y);
        if (!el) {
          if (curHoveredTabId !== null) { curHoveredTabId = null; setHoveredTabId(null); }
          if (curIsTableHovered) { curIsTableHovered = false; setIsTableHovered(false); }
          if (curIsShowcaseHovered) { curIsShowcaseHovered = false; setIsShowcaseHovered(false); }
          if (curIsNewTabHovered) { curIsNewTabHovered = false; setIsNewTabHovered(false); }
          if (curHoveredTableInsertIndex !== null) { curHoveredTableInsertIndex = null; setHoveredTableInsertIndex(null); }
          return;
        }

        const showcaseTarget = el.closest("[data-drop-showcase]");
        const newIsShowcase = !!showcaseTarget;
        if (newIsShowcase !== curIsShowcaseHovered) {
          curIsShowcaseHovered = newIsShowcase;
          setIsShowcaseHovered(newIsShowcase);
        }
        if (newIsShowcase) {
          if (curHoveredTabId !== null) { curHoveredTabId = null; setHoveredTabId(null); }
          if (curIsTableHovered) { curIsTableHovered = false; setIsTableHovered(false); }
          if (curIsNewTabHovered) { curIsNewTabHovered = false; setIsNewTabHovered(false); }
          if (curHoveredTableInsertIndex !== null) { curHoveredTableInsertIndex = null; setHoveredTableInsertIndex(null); }
          return;
        }

        const tabTarget = el.closest("[data-drop-tab-id]");
        const newTabId = tabTarget ? tabTarget.getAttribute("data-drop-tab-id") : null;
        if (newTabId !== curHoveredTabId) {
          curHoveredTabId = newTabId;
          setHoveredTabId(newTabId);
        }
        if (newTabId) {
          if (curIsTableHovered) { curIsTableHovered = false; setIsTableHovered(false); }
          if (curIsNewTabHovered) { curIsNewTabHovered = false; setIsNewTabHovered(false); }
          if (curHoveredTableInsertIndex !== null) { curHoveredTableInsertIndex = null; setHoveredTableInsertIndex(null); }
          return;
        }

        // Empty space of the tab bar itself (not on any individual tab)
        const newTabTarget = el.closest("[data-drop-new-tab]");
        const newIsNewTab = !!newTabTarget;
        if (newIsNewTab !== curIsNewTabHovered) {
          curIsNewTabHovered = newIsNewTab;
          setIsNewTabHovered(newIsNewTab);
        }
        if (newIsNewTab) {
          if (curIsTableHovered) { curIsTableHovered = false; setIsTableHovered(false); }
          if (curHoveredTableInsertIndex !== null) { curHoveredTableInsertIndex = null; setHoveredTableInsertIndex(null); }
          return;
        }

        const tableTarget = el.closest("[data-drop-table]");
        const newIsTable = !!tableTarget;
        if (newIsTable !== curIsTableHovered) {
          curIsTableHovered = newIsTable;
          setIsTableHovered(newIsTable);
        }

        let newInsertIdx: number | null = null;
        if (newIsTable) {
          const rowTarget = el.closest("[data-track-index]");
          if (rowTarget) {
            const rawIdx = rowTarget.getAttribute("data-track-index");
            if (rawIdx != null) {
              const rect = rowTarget.getBoundingClientRect();
              const midY = rect.top + rect.height / 2;
              const idx = parseInt(rawIdx, 10);
              newInsertIdx = y > midY ? idx + 1 : idx;
            }
          }
        }
        if (newInsertIdx !== curHoveredTableInsertIndex) {
          curHoveredTableInsertIndex = newInsertIdx;
          setHoveredTableInsertIndex(newInsertIdx);
        }
      };

      const onPointerMove = (moveEvt: PointerEvent) => {
        const d = dragRef.current;
        if (!d) return;

        lastX = moveEvt.clientX;
        lastY = moveEvt.clientY;

        const dx = lastX - d.startX;
        const dy = lastY - d.startY;
        if (!d.hasMoved) {
          if (Math.hypot(dx, dy) > 5) {
            d.hasMoved = true;
            window.getSelection()?.removeAllRanges();
            setIsDragging(true);
            setActivePayload(d.payload);
            setPreview({
              title: d.title,
              subtitle: d.subtitle,
              initialX: lastX,
              initialY: lastY,
            });
          } else {
            return;
          }
        }

        // Direct DOM update for the drag ghost: 0 React re-renders on mousemove
        if (ghostRef.current) {
          ghostRef.current.style.transform = `translate3d(${lastX + 14}px, ${lastY + 14}px, 0)`;
        }

        // Throttle hit testing via requestAnimationFrame (runs at most once per display frame)
        if (!rafId) {
          rafId = requestAnimationFrame(() => {
            rafId = null;
            checkDropTargets(lastX, lastY);
          });
        }
      };

      const onPointerUp = (upEvt: PointerEvent) => {
        window.removeEventListener("pointermove", onPointerMove);
        window.removeEventListener("pointerup", onPointerUp);
        window.removeEventListener("pointercancel", onPointerUp);

        if (rafId) {
          cancelAnimationFrame(rafId);
          rafId = null;
        }

        const d = dragRef.current;
        dragRef.current = null;

        if (d && d.hasMoved && upEvt.type !== "pointercancel") {
          // Identify drop destination
          const el = document.elementFromPoint(upEvt.clientX, upEvt.clientY);
          let target: DropTarget | null = null;

          if (el) {
            const showcaseTarget = el.closest("[data-drop-showcase]");
            if (showcaseTarget) {
              target = { type: "showcase" };
            } else {
              const tabTarget = el.closest("[data-drop-tab-id]");
              if (tabTarget) {
                const tabId = tabTarget.getAttribute("data-drop-tab-id");
                if (tabId) target = { type: "tab", tabId };
              } else if (el.closest("[data-drop-new-tab]")) {
                target = { type: "new_tab" };
              } else {
                const tableTarget = el.closest("[data-drop-table]");
                if (tableTarget) {
                  const rowTarget = el.closest("[data-track-index]");
                  let insertIndex: number | undefined;
                  let targetTrackId: number | undefined;
                  let insertAfter: boolean | undefined;
                  if (rowTarget) {
                    const rawIdx = rowTarget.getAttribute("data-track-index");
                    const rawId = rowTarget.getAttribute("data-track-id");
                    if (rawId != null) {
                      targetTrackId = parseInt(rawId, 10);
                    }
                    if (rawIdx != null) {
                      const rect = rowTarget.getBoundingClientRect();
                      const midY = rect.top + rect.height / 2;
                      const idx = parseInt(rawIdx, 10);
                      insertAfter = upEvt.clientY > midY;
                      insertIndex = insertAfter ? idx + 1 : idx;
                    }
                  } else {
                    // Dropped in empty area of table — insert at end
                    insertIndex = Infinity;
                    insertAfter = true;
                  }
                  target = { type: "table", insertIndex, targetTrackId, insertAfter };
                }
              }
            }
          }

          if (target && dropHandlerRef.current) {
            dropHandlerRef.current(target, d.payload);
          }
        }

        setIsDragging(false);
        setActivePayload(null);
        setPreview(null);
        setHoveredTabId(null);
        setIsTableHovered(false);
        setIsShowcaseHovered(false);
        setIsNewTabHovered(false);
        setHoveredTableInsertIndex(null);
      };

      window.addEventListener("pointermove", onPointerMove, { passive: true });
      window.addEventListener("pointerup", onPointerUp);
      window.addEventListener("pointercancel", onPointerUp);
    },
    [],
  );

  const contextValue = useMemo(
    () => ({
      isDragging,
      activePayload,
      hoveredTabId,
      hoveredTableInsertIndex,
      isTableHovered,
      isShowcaseHovered,
      isNewTabHovered,
      startDrag,
      setDropHandler,
    }),
    [
      isDragging,
      activePayload,
      hoveredTabId,
      hoveredTableInsertIndex,
      isTableHovered,
      isShowcaseHovered,
      isNewTabHovered,
      startDrag,
      setDropHandler,
    ],
  );

  return (
    <DragContext.Provider value={contextValue}>
      {children}

      {/* Floating neon drag ghost under cursor — direct GPU transform with 0ms transition latency */}
      {isDragging && preview && (
        <div
          ref={ghostRef}
          className="pointer-events-none fixed top-0 left-0 z-[9999] flex items-center gap-2 rounded-lg border-0 bg-[var(--panel-2)]/95 px-3 py-1.5 shadow-[0_8px_24px_rgba(0,0,0,0.6)] backdrop-blur-md"
          style={{
            transform: `translate3d(${preview.initialX + 14}px, ${preview.initialY + 14}px, 0)`,
            willChange: "transform",
          }}
        >
          <span className="flex h-5 w-5 flex-none items-center justify-center rounded bg-[var(--cyan)]/20 text-xs font-bold text-[var(--cyan)]">
            {activePayload?.type === "reorder" ? (
              <svg className="h-3 w-3" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                <polyline points="7 15 12 20 17 15" />
                <polyline points="7 9 12 4 17 9" />
              </svg>
            ) : (
              <svg className="h-3 w-3" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                <polyline points="9 14 4 9 9 4" />
                <path d="M20 20v-7a4 4 0 0 0-4-4H4" />
              </svg>
            )}
          </span>
          <div className="flex flex-col min-w-0 pr-1">
            <span className="truncate max-w-[220px] text-xs font-semibold text-white">
              {preview.title}
            </span>
            {preview.subtitle && (
              <span className="truncate max-w-[220px] text-xs text-[var(--text-dim)]">
                {preview.subtitle}
              </span>
            )}
          </div>
        </div>
      )}
    </DragContext.Provider>
  );
}
