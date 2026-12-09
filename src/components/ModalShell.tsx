import React, { useEffect, useId, useRef } from "react";
import { createPortal } from "react-dom";
import { tr, useLanguage } from "../lib/i18n";
import { CloseIcon } from "./icons";

/** LIFO stack of open ModalShell instance IDs so Escape always closes only the topmost dialog. */
const activeModalEscapeStack: string[] = [];

export interface ModalShellProps {
  isOpen: boolean;
  onClose: () => void;
  title: React.ReactNode;
  subtitle?: React.ReactNode;
  icon?: React.ReactNode;
  headerActions?: React.ReactNode;
  children: React.ReactNode;
  footer?: React.ReactNode;
  size?: "wide" | "settings" | "dialog" | "compact";
  heightMode?: "auto" | "fixed" | "full";
  className?: string;
  bodyClassName?: string;
  ariaLabel?: string;
  closeOnEscape?: boolean;
  closeOnBackdrop?: boolean;
  showCloseButton?: boolean;
  zIndexClass?: string;
}

/**
 * ModalShell — Canonical Desktop Modal Shell Component.
 *
 * Implements the 2026 Desktop Invariant:
 * - Proportions: settings (1260px), wide (1140px), dialog (880px), compact (760px)
 * - Header/Footer: strictly 56px
 * - Luma Stepping: border: none !important, surface elevation via background & shadow
 * - LIFO Keyboard & Backdrop: Topmost-only Escape listener, backdrop click isolation & fullscreen portal
 * - Font floor: >= 12px everywhere inside
 */
export const ModalShell: React.FC<ModalShellProps> = ({
  isOpen,
  onClose,
  title,
  subtitle,
  icon,
  headerActions,
  children,
  footer,
  size = "dialog",
  heightMode = "auto",
  className = "",
  bodyClassName = "p-6 space-y-5",
  ariaLabel,
  closeOnEscape = true,
  closeOnBackdrop = true,
  showCloseButton = true,
  zIndexClass = "z-[600]",
}) => {
  useLanguage();
  const modalRef = useRef<HTMLDivElement>(null);
  const instanceId = useId();

  useEffect(() => {
    if (!isOpen || !closeOnEscape) return;
    activeModalEscapeStack.push(instanceId);
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        const topId = activeModalEscapeStack[activeModalEscapeStack.length - 1];
        if (topId !== instanceId) return;
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", handleKeyDown, true);
    return () => {
      const idx = activeModalEscapeStack.lastIndexOf(instanceId);
      if (idx !== -1) activeModalEscapeStack.splice(idx, 1);
      window.removeEventListener("keydown", handleKeyDown, true);
    };
  }, [isOpen, closeOnEscape, onClose, instanceId]);

  if (!isOpen) return null;

  const sizeClass =
    size === "wide"
      ? "w-[min(1140px,94vw)]"
      : size === "settings"
      ? "w-[min(1260px,95vw)]"
      : size === "dialog"
      ? "w-[min(880px,94vw)]"
      : "w-[min(760px,92vw)]";

  const heightClass =
    heightMode === "fixed"
      ? "h-[min(740px,88vh)]"
      : heightMode === "full"
      ? "h-[min(860px,90vh)]"
      : "h-auto max-h-[88vh]";

  const portalTarget =
    (typeof document !== "undefined" && (document.fullscreenElement as HTMLElement)) ||
    (typeof document !== "undefined" ? document.body : null);

  const modalNode = (
    <div
      className={`fixed inset-0 ${zIndexClass} flex items-center justify-center p-4 bg-black/60 backdrop-blur-md animate-in fade-in duration-150 select-none`}
      onClick={(e) => {
        if (closeOnBackdrop && e.target === e.currentTarget) onClose();
      }}
      role="dialog"
      aria-modal="true"
      aria-label={ariaLabel || (typeof title === "string" ? title : "Dialog")}
    >
      <div
        ref={modalRef}
        className={`${sizeClass} ${heightClass} flex flex-col rounded-2xl bg-[var(--bg-card)] border-0 shadow-2xl overflow-hidden transition-all duration-200 ${className}`}
        onClick={(e) => e.stopPropagation()}
        style={{
          boxShadow:
            "0 24px 64px -12px rgba(0, 0, 0, 0.95), 0 0 32px rgba(0, 0, 0, 0.4)",
        }}
      >
        {/* Standard Modal Header: 56px */}
        <div className="h-14 px-6 flex items-center justify-between border-0 bg-[var(--bg-surface)] flex-shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            {icon && (
              <div className="flex-none text-[var(--accent)] flex items-center justify-center">
                {icon}
              </div>
            )}
            <div className="min-w-0 flex items-baseline gap-2.5 truncate">
              <h2 className="text-[15px] font-bold text-white tracking-tight truncate">
                {title}
              </h2>
              {subtitle && (
                <span className="text-[12.5px] text-[var(--text-muted)] truncate hidden sm:inline">
                  {subtitle}
                </span>
              )}
            </div>
            {headerActions && (
              <div className="flex items-center gap-2 ml-2 flex-none">
                {headerActions}
              </div>
            )}
          </div>
          {showCloseButton && (
            <button
              type="button"
              onClick={onClose}
              className="w-8 h-8 rounded-lg flex items-center justify-center text-[var(--text-muted)] hover:text-white hover:bg-white/10 active:scale-95 transition-all cursor-pointer flex-none ml-3"
              title={tr("Закрыть (Esc)")}
              aria-label="Close"
            >
              <CloseIcon className="w-4 h-4" />
            </button>
          )}
        </div>

        {/* Modal Scrollable Body */}
        <div className={`flex-1 overflow-y-auto min-h-0 custom-scrollbar text-[13px] text-slate-200 ${bodyClassName}`}>
          {children}
        </div>

        {/* Standard Modal Footer: 56px (Optional) */}
        {footer && (
          <div className="h-14 px-6 flex items-center justify-between border-0 bg-[var(--bg-surface)] flex-shrink-0">
            {footer}
          </div>
        )}
      </div>
    </div>
  );

  return portalTarget ? createPortal(modalNode, portalTarget) : modalNode;
};
