import { useCallback, useEffect, useRef, useState } from "react";
import {
  finishCurrentAppDialog,
  subscribeAppDialogs,
  type AppDialogRequest,
} from "../lib/appDialog";
import { tr, useLanguage } from "../lib/i18n";
import { ModalShell } from "./ModalShell";
import { AlertTriangleIcon, EditIcon, InfoIcon } from "./icons";

export function AppDialogHost() {
  useLanguage();
  const [current, setCurrent] = useState<AppDialogRequest | null>(null);
  const [inputValue, setInputValue] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const primaryBtnRef = useRef<HTMLButtonElement>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    return subscribeAppDialogs((next) => {
      if (next && !previousFocusRef.current && typeof document !== "undefined") {
        previousFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      }
      if (!next && previousFocusRef.current) {
        const prev = previousFocusRef.current;
        previousFocusRef.current = null;
        requestAnimationFrame(() => {
          if (prev.isConnected) prev.focus();
        });
      }
      if (next?.kind === "prompt") {
        setInputValue(next.options.defaultValue ?? "");
      } else {
        setInputValue("");
      }
      setCurrent(next);
    });
  }, []);

  useEffect(() => {
    if (!current) return;
    const raf = requestAnimationFrame(() => {
      if (current.kind === "prompt") {
        if (current.options.multiline) {
          textareaRef.current?.focus();
          textareaRef.current?.select();
        } else {
          inputRef.current?.focus();
          inputRef.current?.select();
        }
      } else {
        primaryBtnRef.current?.focus();
      }
    });
    return () => cancelAnimationFrame(raf);
  }, [current]);

  const handleCancel = useCallback(() => {
    if (!current) return;
    if (current.kind === "prompt") finishCurrentAppDialog(null);
    else if (current.kind === "confirm") finishCurrentAppDialog(false);
    else finishCurrentAppDialog(undefined);
  }, [current]);

  const trimmed = inputValue.trim();
  const canSubmitPrompt =
    current?.kind === "prompt" && (current.options.allowEmpty ? true : trimmed.length > 0);

  const handleConfirm = useCallback(() => {
    if (!current) return;
    if (current.kind === "prompt") {
      if (!current.options.allowEmpty && !inputValue.trim()) return;
      finishCurrentAppDialog(current.options.allowEmpty ? inputValue.trim() : inputValue.trim());
    } else if (current.kind === "confirm") {
      finishCurrentAppDialog(true);
    } else {
      finishCurrentAppDialog(undefined);
    }
  }, [current, inputValue]);

  const isMultilinePrompt = current?.kind === "prompt" && Boolean(current.options.multiline);
  const isDanger = current?.kind === "confirm" && current.options.tone === "danger";
  const isAlertError = current?.kind === "alert" && current.options.tone === "error";
  const isAlertWarn = current?.kind === "alert" && current.options.tone === "warning";

  const title = !current
    ? ""
    : current.kind === "prompt"
    ? current.options.title
    : current.kind === "confirm"
    ? current.options.title ?? tr("Подтверждение")
    : current.options.title ??
      (isAlertError ? tr("Ошибка") : isAlertWarn ? tr("Внимание") : tr("Уведомление"));

  const subtitle = current?.kind === "prompt" ? current.options.subtitle : undefined;

  const icon = !current ? null : current.kind === "prompt" ? (
    <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-[var(--accent)]/15 text-[var(--accent)] flex-none">
      <EditIcon className="h-4.5 w-4.5" />
    </span>
  ) : isDanger || isAlertError ? (
    <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-rose-500/15 text-rose-400 flex-none">
      <AlertTriangleIcon className="h-4.5 w-4.5" />
    </span>
  ) : isAlertWarn ? (
    <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-amber-500/15 text-amber-400 flex-none">
      <AlertTriangleIcon className="h-4.5 w-4.5" />
    </span>
  ) : (
    <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-[var(--accent)]/15 text-[var(--accent)] flex-none">
      <InfoIcon className="h-4.5 w-4.5" />
    </span>
  );

  return (
    <ModalShell
      isOpen={current !== null}
      onClose={handleCancel}
      title={title}
      subtitle={subtitle}
      icon={icon}
      size="compact"
      className={isMultilinePrompt ? "!w-[min(680px,92vw)]" : "!w-[min(540px,92vw)]"}
      bodyClassName="px-6 py-5 space-y-3.5"
      zIndexClass="z-[10060]"
      footer={
        <div className="flex w-full items-center justify-between gap-3">
          <div className="text-[12px] text-[var(--text-muted)]">
            {isMultilinePrompt ? tr("Ctrl+Enter — применить") : ""}
          </div>
          <div className="flex items-center gap-2.5">
            {current?.kind !== "alert" && (
              <button
                type="button"
                onClick={handleCancel}
                className="px-4 py-2 rounded-xl text-[13px] font-semibold text-[var(--text-secondary)] bg-white/5 hover:bg-white/10 hover:text-white transition-colors duration-150 border-0 cursor-pointer"
              >
                {(current?.kind === "prompt" || current?.kind === "confirm"
                  ? current.options.cancelLabel
                  : undefined) ?? tr("Отмена")}
              </button>
            )}
            <button
              ref={primaryBtnRef}
              type="button"
              onClick={handleConfirm}
              disabled={current?.kind === "prompt" && !canSubmitPrompt}
              className={`px-5 py-2 rounded-xl text-[13px] font-bold active:scale-95 transition-all duration-150 disabled:opacity-40 disabled:cursor-not-allowed shadow-sm border-0 cursor-pointer ${
                isDanger || isAlertError
                  ? "bg-rose-500 text-white hover:bg-rose-400"
                  : "bg-[var(--accent)] text-[#0b0f19] hover:brightness-110"
              }`}
            >
              {(current?.kind === "prompt"
                ? current.options.confirmLabel ?? tr("Применить")
                : current?.kind === "confirm"
                ? current.options.confirmLabel ?? tr("Подтвердить")
                : current?.options.confirmLabel ?? tr("Понятно"))}
            </button>
          </div>
        </div>
      }
    >
      {current?.kind === "prompt" && (
        <>
          {current.options.message && (
            <p className="text-[13px] leading-relaxed text-[var(--text-secondary)] whitespace-pre-line">
              {current.options.message}
            </p>
          )}
          {current.options.multiline ? (
            <textarea
              ref={textareaRef}
              rows={current.options.rows ?? 5}
              value={inputValue}
              placeholder={current.options.placeholder}
              onChange={(e) => setInputValue(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
                  e.preventDefault();
                  handleConfirm();
                }
              }}
              className={`w-full rounded-xl border border-[var(--border)] bg-[var(--bg-well)] px-4 py-3 text-[13px] text-white outline-none focus:border-[var(--accent)] focus:ring-2 focus:ring-[var(--accent)]/40 transition-all shadow-inner placeholder-[var(--text-muted)] resize-y min-h-[110px] ${
                current.options.monospace ? "font-mono" : "font-sans"
              }`}
            />
          ) : (
            <input
              ref={inputRef}
              type="text"
              value={inputValue}
              placeholder={current.options.placeholder}
              onChange={(e) => setInputValue(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  handleConfirm();
                }
              }}
              className={`w-full rounded-xl border border-[var(--border)] bg-[var(--bg-well)] px-4 py-2.5 text-[13.5px] text-white outline-none focus:border-[var(--accent)] focus:ring-2 focus:ring-[var(--accent)]/40 transition-all shadow-inner placeholder-[var(--text-muted)] ${
                current.options.monospace ? "font-mono" : "font-sans"
              }`}
            />
          )}
        </>
      )}

      {(current?.kind === "confirm" || current?.kind === "alert") && (
        <p className="text-[13.5px] leading-relaxed text-[var(--text-primary)] whitespace-pre-line">
          {current.options.message}
        </p>
      )}
    </ModalShell>
  );
}
