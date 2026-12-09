import { useCallback, useEffect, useRef, useState } from "react";
import { tr, useLanguage } from "../lib/i18n";
import { ModalShell } from "./ModalShell";
import { EditIcon } from "./icons";

export interface PromptDialogOptions {
  /** Heading shown above the input, e.g. "Название нового плейлиста:". */
  title: string;
  defaultValue?: string;
  /** Label for the primary button, e.g. "Создать" / "Переименовать". */
  confirmLabel?: string;
}

interface PromptState extends PromptDialogOptions {
  resolve: (value: string | null) => void;
}

export function usePromptDialog() {
  useLanguage();
  const [state, setState] = useState<PromptState | null>(null);
  const [value, setValue] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);
  const resolvedRef = useRef(false);

  const promptText = useCallback((options: PromptDialogOptions): Promise<string | null> => {
    return new Promise((resolve) => {
      resolvedRef.current = false;
      setValue(options.defaultValue ?? "");
      setState({ ...options, resolve });
    });
  }, []);

  const finish = useCallback((result: string | null) => {
    setState((cur) => {
      if (cur && !resolvedRef.current) {
        resolvedRef.current = true;
        cur.resolve(result);
      }
      return null;
    });
  }, []);

  useEffect(() => {
    if (!state) return;
    inputRef.current?.focus();
    inputRef.current?.select();
  }, [state]);

  const trimmed = value.trim();

  const submit = () => {
    if (!trimmed) return;
    finish(trimmed);
  };

  const dialogElement = (
    <ModalShell
      isOpen={state !== null}
      onClose={() => finish(null)}
      title={state?.title ?? ""}
      icon={<EditIcon className="h-4.5 w-4.5 text-[var(--accent)]" />}
      size="compact"
      className="!w-[min(560px,92vw)]"
      bodyClassName="px-6 py-5"
      zIndexClass="z-[10050]"
      footer={
        <div className="flex w-full items-center justify-end gap-2.5">
          <button
            type="button"
            onClick={() => finish(null)}
            className="px-4 py-2 rounded-xl text-[12.5px] font-semibold text-[var(--text-dim)] hover:bg-white/10 hover:text-white transition-colors duration-150 border-0 cursor-pointer"
          >
            {tr("Отмена")}
          </button>
          <button
            type="button"
            onClick={submit}
            disabled={!trimmed}
            className="px-5 py-2 rounded-xl text-[13px] font-bold bg-[var(--accent)] text-[#0b0f19] hover:brightness-110 active:scale-95 transition-all duration-150 disabled:opacity-40 disabled:cursor-not-allowed shadow-sm border-0 cursor-pointer"
          >
            {state?.confirmLabel ?? tr("Подтвердить")}
          </button>
        </div>
      }
    >
      <input
        ref={inputRef}
        type="text"
        value={value}
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            submit();
          }
        }}
        className="w-full rounded-xl border border-[var(--border)] bg-[var(--bg-well)] px-4 py-2.5 text-[13.5px] text-white outline-none focus:ring-2 focus:ring-[var(--accent)] transition-all shadow-inner placeholder-[var(--text-dim)] font-sans"
      />
    </ModalShell>
  );

  return { promptText, dialogElement, isOpen: state !== null };
}
