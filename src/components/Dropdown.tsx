import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { CheckIcon } from "./icons";

export interface MenuItem {
  label: string;
  value: string;
  selected?: boolean;
  danger?: boolean;
  sep?: boolean;
  icon?: React.ReactNode;
  shortcut?: string;
  /** If present (and non-empty), this row opens a submenu on hover instead
   * of being directly pickable — `value`/`onPick` are unused for it, only
   * its children ever reach `onPick`. */
  children?: MenuItem[];
}

function getAutoIcon(item: MenuItem): React.ReactNode | null {
  if (item.icon) return item.icon;
  if (item.sep) return null;
  const val = item.value;
  const lbl = item.label.toLowerCase();

  if (val === "play" || val === "play_selected") {
    return (
      <svg className="w-4 h-4 flex-none" viewBox="0 0 24 24" fill="currentColor">
        <polygon points="6 3 20 12 6 21 6 3" />
      </svg>
    );
  }
  if (val === "enqueue") {
    return (
      <svg className="w-4 h-4 flex-none" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <line x1="8" y1="6" x2="21" y2="6" />
        <line x1="8" y1="12" x2="21" y2="12" />
        <line x1="8" y1="18" x2="16" y2="18" />
        <line x1="3" y1="6" x2="3.01" y2="6" />
        <line x1="3" y1="12" x2="3.01" y2="12" />
        <line x1="3" y1="18" x2="3.01" y2="18" />
      </svg>
    );
  }
  if (
    val === "toggle_favorite_album" ||
    ((lbl.includes("альбом") || lbl.includes("album")) &&
      (lbl.includes("избранн") || lbl.includes("вибран") || lbl.includes("favorit") || val.includes("album")))
  ) {
    return (
      <svg className="w-4 h-4 flex-none" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <circle cx="12" cy="12" r="10" />
        <circle cx="12" cy="12" r="3" />
        <line x1="12" y1="2" x2="12" y2="4" />
      </svg>
    );
  }
  if (val === "toggle_favorite" || val === "favorite") {
    const isRemove = lbl.includes("удалить") || lbl.includes("видалит") || lbl.includes("убрат") || lbl.includes("remove");
    if (isRemove) {
      // Modern Lucide StarOff (pure vector outline, currentColor)
      return (
        <svg className="w-4 h-4 flex-none" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <path d="M8.34 8.34 2 9.27l5 4.87L5.82 21 12 17.77 18.18 21l-.59-3.43" />
          <path d="M18.42 12.76 22 9.27l-6.91-1.01L12 2l-1.44 2.91" />
          <line x1="2" y1="2" x2="22" y2="22" />
        </svg>
      );
    }
    // Modern Lucide Star (pure vector outline, currentColor)
    return (
      <svg className="w-4 h-4 flex-none" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2" />
      </svg>
    );
  }
  if (val.startsWith("add_to_filters") || val.startsWith("add_filter")) {
    return (
      <svg className="w-4 h-4 flex-none" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <polygon points="22 3 2 3 10 12.46 10 19 14 21 14 12.46 22 3" />
      </svg>
    );
  }
  if (val.startsWith("isolate_filters") || val.startsWith("filter_") || val === "isolate") {
    return (
      <svg className="w-4 h-4 flex-none" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z" />
        <circle cx="12" cy="12" r="3" />
      </svg>
    );
  }
  if (val === "other_filters_menu" || val === "toggle_multi") {
    return (
      <svg className="w-4 h-4 flex-none" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <line x1="4" y1="21" x2="4" y2="14" />
        <line x1="4" y1="10" x2="4" y2="3" />
        <line x1="12" y1="21" x2="12" y2="12" />
        <line x1="12" y1="8" x2="12" y2="3" />
        <line x1="20" y1="21" x2="20" y2="16" />
        <line x1="20" y1="12" x2="20" y2="3" />
        <line x1="1" y1="14" x2="7" y2="14" />
        <line x1="9" y1="8" x2="15" y2="8" />
        <line x1="17" y1="16" x2="23" y2="16" />
      </svg>
    );
  }
  if (val === "copy" || val.startsWith("copy_")) {
    return (
      <svg className="w-4 h-4 flex-none" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <rect x="9" y="9" width="13" height="13" rx="2" ry="2" />
        <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
      </svg>
    );
  }
  if (val.startsWith("add_to_pl") || val.startsWith("add_facet_to_pl")) {
    return (
      <svg className="w-4 h-4 flex-none" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <path d="M11 5h10" />
        <path d="M11 9h10" />
        <path d="M11 13h4" />
        <path d="M3 17a3 3 0 1 0 6 0 3 3 0 0 0-6 0z" />
        <path d="M9 17V4h4" />
      </svg>
    );
  }
  if (val === "reveal") {
    return (
      <svg className="w-4 h-4 flex-none" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z" />
      </svg>
    );
  }
  if (val === "tags") {
    return (
      <svg className="w-4 h-4 flex-none" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <path d="M20.59 13.41l-7.17 7.17a2 2 0 0 1-2.83 0L2 12V2h10l8.59 8.59a2 2 0 0 1 0 2.82z" />
        <line x1="7" y1="7" x2="7.01" y2="7" />
      </svg>
    );
  }
  if (val === "convert" || val === "convert_selected") {
    return (
      <svg className="w-4 h-4 flex-none" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <polyline points="23 4 23 10 17 10" />
        <polyline points="1 20 1 14 7 14" />
        <path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15" />
      </svg>
    );
  }
  if (val === "replaygain_menu" || val.startsWith("recheck_rg")) {
    return (
      <svg className="w-4 h-4 flex-none" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <path d="M12 3v18" />
        <path d="M8 8v8" />
        <path d="M16 6v12" />
        <path d="M4 11v2" />
        <path d="M20 10v4" />
      </svg>
    );
  }
  if (val === "remove" || val === "remove_folder_from_lib" || val === "close") {
    return (
      <svg className="w-4 h-4 flex-none" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <polyline points="3 6 5 6 21 6" />
        <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
      </svg>
    );
  }
  if (val === "remove_duplicates") {
    return (
      <svg className="w-4 h-4 flex-none" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2" />
        <rect x="8" y="2" width="8" height="4" rx="1" ry="1" />
        <path d="m9 14 2 2 4-4" />
      </svg>
    );
  }
  if (val === "clear" || val === "clear_col" || val === "clear_playlist") {
    return (
      <svg className="w-4 h-4 flex-none" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <circle cx="12" cy="12" r="10" />
        <line x1="15" y1="9" x2="9" y2="15" />
        <line x1="9" y1="9" x2="15" y2="15" />
      </svg>
    );
  }
  if (val === "rename") {
    return (
      <svg className="w-4 h-4 flex-none" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <path d="M17 3a2.828 2.828 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5L17 3z" />
      </svg>
    );
  }
  if (val === "export_playlist") {
    return (
      <svg className="w-4 h-4 flex-none" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
        <polyline points="7 10 12 15 17 10" />
        <line x1="12" y1="15" x2="12" y2="3" />
      </svg>
    );
  }
  if (val === "import_into_playlist") {
    return (
      <svg className="w-4 h-4 flex-none" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
        <polyline points="17 8 12 3 7 8" />
        <line x1="12" y1="3" x2="12" y2="15" />
      </svg>
    );
  }
  if (val === "send_showcase") {
    return (
      <svg className="w-4 h-4 flex-none" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <rect width="7" height="7" x="3" y="3" rx="1" />
        <rect width="7" height="7" x="14" y="3" rx="1" />
        <rect width="7" height="7" x="14" y="14" rx="1" />
        <rect width="7" height="7" x="3" y="14" rx="1" />
      </svg>
    );
  }
  if (val === "new_playlist") {
    return (
      <svg className="w-4 h-4 flex-none" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <line x1="12" y1="5" x2="12" y2="19" />
        <line x1="5" y1="12" x2="19" y2="12" />
      </svg>
    );
  }
  if (val === "remove_selected") {
    return (
      <svg className="w-4 h-4 flex-none" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <polyline points="3 6 5 6 21 6" />
        <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
      </svg>
    );
  }
  if (val === "order_shuffle" || val === "order_random") {
    return (
      <svg className="w-4 h-4 flex-none" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <path d="m18 14 4 4-4 4" />
        <path d="m18 2 4 4-4 4" />
        <path d="M2 18h1.973a4 4 0 0 0 3.3-1.7l5.454-8.6a4 4 0 0 1 3.3-1.7H22" />
        <path d="M2 6h1.972a4 4 0 0 1 3.6 2.2" />
        <path d="M22 18h-6.027a4 4 0 0 1-3.3-1.7l-1.346-2.1" />
      </svg>
    );
  }
  if (val === "order_repeat_playlist" || val === "order_repeat_track") {
    return (
      <svg className="w-4 h-4 flex-none" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <path d="m17 2 4 4-4 4" />
        <path d="M3 11v-1a4 4 0 0 1 4-4h14" />
        <path d="m7 22-4-4 4-4" />
        <path d="M21 13v1a4 4 0 0 1-4 4H3" />
      </svg>
    );
  }
  if (val === "order_default") {
    return (
      <svg className="w-4 h-4 flex-none" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <line x1="21" y1="6" x2="3" y2="6" />
        <line x1="21" y1="12" x2="9" y2="12" />
        <line x1="21" y1="18" x2="7" y2="18" />
      </svg>
    );
  }
  if (val === "act_stop") {
    return (
      <svg className="w-4 h-4 flex-none" viewBox="0 0 24 24" fill="currentColor">
        <rect x="6" y="6" width="12" height="12" rx="2" />
      </svg>
    );
  }
  if (val === "act_rewind_5") {
    return (
      <svg className="w-4 h-4 flex-none" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <polygon points="11 19 2 12 11 5 11 19" />
        <polygon points="22 19 13 12 22 5 22 19" />
      </svg>
    );
  }
  if (val === "act_forward_5") {
    return (
      <svg className="w-4 h-4 flex-none" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <polygon points="13 19 22 12 13 5 13 19" />
        <polygon points="2 19 11 12 2 5 2 19" />
      </svg>
    );
  }
  if (val === "act_toggle_viz") {
    return (
      <svg className="w-4 h-4 flex-none" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <line x1="18" y1="20" x2="18" y2="10" />
        <line x1="12" y1="20" x2="12" y2="4" />
        <line x1="6" y1="20" x2="6" y2="14" />
      </svg>
    );
  }
  return null;
}

interface MenuState {
  x: number;
  y: number;
  items: MenuItem[];
  onPick: (value: string) => void;
}

/** One shared popup primitive for both anchor-triggered dropdowns (facet
 * picker, view-mode menu, scope/preset buttons) and cursor-triggered
 * context menus (right-click) — adaptive to all 10 color themes, with
 * 8pt grid desktop sizing, vector SVG icons, and smooth backdrop blur. */
export function useMenu() {
  const [menu, setMenu] = useState<MenuState | null>(null);
  const openAnchorRef = useRef<HTMLElement | null>(null);

  function openAtAnchor(anchor: HTMLElement, items: MenuItem[], onPick: (value: string) => void) {
    if (openAnchorRef.current === anchor) {
      close();
      return;
    }
    openAnchorRef.current = anchor;
    const r = anchor.getBoundingClientRect();
    setMenu({ x: r.left, y: r.bottom + 6, items, onPick });
  }
  function openAtPoint(x: number, y: number, items: MenuItem[], onPick: (value: string) => void) {
    openAnchorRef.current = null;
    setMenu({ x, y, items, onPick });
  }
  function close() {
    openAnchorRef.current = null;
    setMenu(null);
  }

  return { menu, openAtAnchor, openAtPoint, close };
}

export function MenuPortal({ menu, onClose }: { menu: MenuState | null; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ x: number; y: number } | null>(null);

  useLayoutEffect(() => {
    if (!menu || !ref.current) {
      setPos(null);
      return;
    }
    const r = ref.current.getBoundingClientRect();
    const x = Math.min(menu.x, window.innerWidth - r.width - 12);
    let y = menu.y;
    if (y + r.height > window.innerHeight - 12) {
      y = Math.max(12, menu.y - r.height);
      if (y + r.height > window.innerHeight - 12) {
        y = Math.max(12, window.innerHeight - r.height - 12);
      }
    }
    setPos({ x: Math.max(12, x), y: Math.max(12, y) });
  }, [menu]);

  useEffect(() => {
    if (!menu) return;
    const handleOutside = (e: MouseEvent | PointerEvent) => {
      const target = e.target as HTMLElement | null;
      if (target?.closest?.('[data-menu-portal="true"]')) {
        return;
      }
      onClose();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    const onBlur = () => {
      onClose();
    };

    const timer = setTimeout(() => {
      window.addEventListener("pointerdown", handleOutside, true);
      window.addEventListener("contextmenu", handleOutside, true);
      window.addEventListener("keydown", onKey);
      window.addEventListener("blur", onBlur);
    }, 0);

    return () => {
      clearTimeout(timer);
      window.removeEventListener("pointerdown", handleOutside, true);
      window.removeEventListener("contextmenu", handleOutside, true);
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("blur", onBlur);
    };
  }, [menu, onClose]);

  if (!menu) return null;

  return createPortal(
    <>
      {/* Invisible backdrop overlay capturing any clicks / contextmenu / wheel on free space outside the menu */}
      <div
        className="fixed inset-0 z-[9998] bg-transparent"
        onPointerDown={(e) => {
          e.stopPropagation();
          onClose();
        }}
        onClick={(e) => {
          e.stopPropagation();
          onClose();
        }}
        onContextMenu={(e) => {
          e.preventDefault();
          e.stopPropagation();
          onClose();
        }}
        onWheel={onClose}
      />
      <div
        ref={ref}
        data-menu-portal="true"
        style={{
          position: "fixed",
          top: pos?.y ?? menu.y,
          left: pos?.x ?? menu.x,
          visibility: pos ? "visible" : "hidden",
          maxHeight: "calc(100vh - 28px)",
        }}
        className="z-[9999] min-w-[240px] max-w-[340px] overflow-y-auto overflow-x-hidden rounded-2xl border-0 bg-[var(--bg-surface-elevated,var(--panel-2))] backdrop-blur-2xl p-1.5 shadow-2xl text-[var(--text-primary,var(--text))]"
        onClick={(e) => e.stopPropagation()}
        onPointerDown={(e) => e.stopPropagation()}
      >
        <MenuRows items={menu.items} onPick={menu.onPick} onDone={onClose} />
      </div>
    </>,
    (typeof document !== "undefined" && (document.fullscreenElement as HTMLElement)) || document.body,
  );
}

/** One level of menu rows — recurses into a flyout submenu (opened on
 * hover, matching native OS context-menu convention) for any item with
 * `children`. A parent row with children is never itself pickable; only
 * leaf rows reach `onPick`. */
function MenuRows({
  items,
  onPick,
  onDone,
}: {
  items: MenuItem[];
  onPick: (value: string) => void;
  onDone: () => void;
}) {
  const [openIdx, setOpenIdx] = useState<number | null>(null);

  // If any item at this level has an icon, reserve space for alignment
  const anyHasIcon = items.some((it) => !it.sep && getAutoIcon(it) !== null);

  return (
    <div className="flex flex-col gap-0.5">
      {items.map((it, i) => {
        if (it.sep) {
          return (
            <div
              key={`sep_${i}`}
              className="my-1.5 mx-1.5 h-px bg-white/10"
            />
          );
        }
        if (it.children && it.children.length > 0) {
          return (
            <SubmenuRow
              key={it.value + i}
              item={it}
              open={openIdx === i}
              anyHasIcon={anyHasIcon}
              onOpen={() => setOpenIdx(i)}
              onClose={() => setOpenIdx((cur) => (cur === i ? null : cur))}
              onPick={onPick}
              onDone={onDone}
            />
          );
        }

        const icon = getAutoIcon(it);

        return (
          <div
            key={it.value + i}
            onMouseEnter={() => setOpenIdx(null)}
            onClick={() => {
              onPick(it.value);
              onDone();
            }}
            className={`group flex cursor-pointer items-center justify-between gap-3 rounded-lg px-3 py-1.5 min-h-[34px] text-[13.5px] font-medium transition-colors select-none ${
              it.danger
                ? "text-[var(--accent)] hover:bg-[var(--accent)]/15 hover:text-white active:bg-[var(--accent)]/25 font-semibold"
                : it.selected
                ? "text-[var(--cyan,#2fd8e6)] font-semibold bg-[var(--status-accent-bg,rgba(47,216,230,0.14))]"
                : "text-[var(--text-primary,var(--text))] hover:bg-[var(--bg-surface-hover,var(--panel-3))] hover:text-white active:bg-[var(--bg-surface-hover,var(--panel-3))]/80"
            }`}
          >
            <div className="flex items-center gap-2.5 min-w-0">
              {icon ? (
                <span
                  className={`flex-none ${
                    it.danger
                      ? "text-[var(--accent)] group-hover:text-white"
                      : "opacity-80 group-hover:opacity-100"
                  } transition-opacity`}
                >
                  {icon}
                </span>
              ) : anyHasIcon ? (
                <span className="w-4 h-4 flex-none" />
              ) : null}
              <span className="truncate" title={it.label}>
                {it.label}
              </span>
            </div>
            {it.selected && (
              <CheckIcon className="h-4 w-4 flex-none text-[var(--cyan,#2fd8e6)]" />
            )}
            {it.shortcut && (
              <kbd className="ml-auto flex-none text-xs font-mono opacity-70 px-1.5 py-0.5 rounded-lg bg-white/10 border-0 shadow-sm">
                {it.shortcut}
              </kbd>
            )}
          </div>
        );
      })}
    </div>
  );
}

function SubmenuRow({
  item,
  open,
  anyHasIcon,
  onOpen,
  onClose,
  onPick,
  onDone,
}: {
  item: MenuItem;
  open: boolean;
  anyHasIcon: boolean;
  onOpen: () => void;
  onClose: () => void;
  onPick: (value: string) => void;
  onDone: () => void;
}) {
  const rowRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const closeTimerRef = useRef<number | null>(null);
  const [coords, setCoords] = useState<{ x: number; y: number } | null>(null);

  const clearTimer = () => {
    if (closeTimerRef.current !== null) {
      clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
  };

  const handleMouseEnter = () => {
    clearTimer();
    onOpen();
  };

  const handleMouseLeave = () => {
    clearTimer();
    closeTimerRef.current = window.setTimeout(() => {
      onClose();
      closeTimerRef.current = null;
    }, 180);
  };

  useEffect(() => {
    return () => clearTimer();
  }, []);

  useLayoutEffect(() => {
    if (!open || !rowRef.current) {
      setCoords(null);
      return;
    }
    const rowRect = rowRef.current.getBoundingClientRect();
    const panelWidth = panelRef.current?.offsetWidth || 230;
    const panelHeight = panelRef.current?.offsetHeight || 120;

    // Horizontal placement: try right first, fallback to left if overflow
    let x = rowRect.right + 4;
    if (x + panelWidth > window.innerWidth - 12) {
      x = Math.max(12, rowRect.left - panelWidth - 4);
    }

    // Vertical placement clamped to viewport
    let y = rowRect.top;
    if (y + panelHeight > window.innerHeight - 12) {
      y = Math.max(12, window.innerHeight - panelHeight - 12);
    }

    setCoords({ x, y });
  }, [open]);

  const icon = getAutoIcon(item);

  return (
    <div
      ref={rowRef}
      className="relative"
      onMouseEnter={handleMouseEnter}
      onMouseLeave={handleMouseLeave}
      onClick={(e) => {
        e.stopPropagation();
        if (open) {
          clearTimer();
          onClose();
        } else {
          handleMouseEnter();
        }
      }}
    >
      <div
        className={`group flex cursor-pointer items-center justify-between gap-3 rounded-lg px-3 py-1.5 min-h-[34px] text-[13.5px] font-medium transition-colors select-none ${
          open
            ? "bg-[var(--bg-surface-hover,var(--panel-3))] text-white"
            : "text-[var(--text-primary,var(--text))] hover:bg-[var(--bg-surface-hover,var(--panel-3))] hover:text-white"
        }`}
      >
        <div className="flex items-center gap-2.5 min-w-0">
          {icon ? (
            <span className="flex-none opacity-80 group-hover:opacity-100 transition-opacity">
              {icon}
            </span>
          ) : anyHasIcon ? (
            <span className="w-4 h-4 flex-none" />
          ) : null}
          <span className="max-w-[270px] truncate" title={item.label}>
            {item.label}
          </span>
        </div>
        <svg
          width="14"
          height="14"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.2"
          strokeLinecap="round"
          strokeLinejoin="round"
          className={`flex-none transition-colors ${
            open
              ? "text-white"
              : "text-[var(--text-muted,var(--text-faint))] group-hover:text-[var(--text-primary,var(--text))]"
          }`}
        >
          <path d="m9 18 6-6-6-6" />
        </svg>
      </div>

      {open &&
        createPortal(
          <div
            ref={panelRef}
            data-menu-portal="true"
            onMouseEnter={handleMouseEnter}
            onMouseLeave={handleMouseLeave}
            style={{
              position: "fixed",
              top: coords?.y ?? (rowRef.current ? rowRef.current.getBoundingClientRect().top : 0),
              left: coords?.x ?? (rowRef.current ? rowRef.current.getBoundingClientRect().right + 4 : 0),
              visibility: coords ? "visible" : "hidden",
              maxHeight: "calc(100vh - 28px)",
            }}
            className="z-[10000] min-w-[230px] max-w-[340px] overflow-y-auto overflow-x-hidden rounded-2xl border-0 bg-[var(--bg-surface-elevated,var(--panel-2))] backdrop-blur-2xl p-1.5 shadow-2xl text-[var(--text-primary,var(--text))]"
            onClick={(e) => e.stopPropagation()}
            onPointerDown={(e) => e.stopPropagation()}
          >
            {/* Invisible hover bridge covering the gap between row and submenu */}
            <div
              className={`absolute top-0 bottom-0 pointer-events-auto ${
                coords && rowRef.current && coords.x > rowRef.current.getBoundingClientRect().left
                  ? "-left-4 w-5"
                  : "-right-4 w-5"
              }`}
            />
            <MenuRows items={item.children ?? []} onPick={onPick} onDone={onDone} />
          </div>,
          (typeof document !== "undefined" && (document.fullscreenElement as HTMLElement)) || document.body,
        )}
    </div>
  );
}
