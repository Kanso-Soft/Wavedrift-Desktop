import { memo } from "react";
import { tr, useLanguage } from "../lib/i18n";
import { ModalShell } from "./ModalShell";
import { AlertTriangleIcon, ArrowRightIcon, InfoIcon, ShieldIcon } from "./icons";

interface Props {
  reason: "crash" | "shift_key";
  onChooseSafeMode: () => void;
  onChooseNormal: () => void;
  onChooseResetDsp: () => void;
}

export const SafeModeModal = memo(function SafeModeModal({
  reason,
  onChooseSafeMode,
  onChooseNormal,
  onChooseResetDsp,
}: Props) {
  useLanguage();
  const isShift = reason === "shift_key";

  return (
    <ModalShell
      isOpen={true}
      onClose={onChooseNormal}
      closeOnEscape={false}
      closeOnBackdrop={false}
      showCloseButton={false}
      zIndexClass="z-[120]"
      size="compact"
      icon={
        <div
          className={`flex h-9 w-9 flex-none items-center justify-center rounded-xl border-0 shadow-sm ${
            isShift
              ? "bg-[var(--accent)]/15 text-[var(--accent)]"
              : "bg-amber-500/15 text-amber-400"
          }`}
        >
          {isShift ? <ShieldIcon className="h-5 w-5" /> : <AlertTriangleIcon className="h-5 w-5" />}
        </div>
      }
      title={
        isShift
          ? tr("Запуск в Безопасном режиме")
          : tr("Предыдущая сессия завершилась аварийно")
      }
      footer={
        <div className="flex items-center gap-1.5 text-[12px] text-[var(--text-muted)]">
          <InfoIcon className="h-3.5 w-3.5 text-[var(--accent)] flex-none" />
          <span>
            {tr("Подсказка: зажмите")} <kbd className="px-1.5 py-0.5 rounded-md bg-white/10 font-mono text-[12px] text-white">Shift</kbd> {tr("при запуске плеера для принудительного входа в Safe Mode.")}
          </span>
        </div>
      }
    >
      <p className="text-[13px] text-[var(--text-secondary)] leading-relaxed">
        {isShift
          ? tr("Плеер был запущен с зажатой клавишей Shift. Выберите предпочтительный режим работы для этой сессии:")
          : tr("Обнаружен сбой при работе аудиодвижка (вероятно, стороннего VST-плагина). Выберите способ восстановления:")}
      </p>

      <div className="flex flex-col gap-2.5">
        <button
          onClick={onChooseSafeMode}
          className="group flex items-start gap-3.5 rounded-2xl border-0 bg-[var(--accent)]/15 hover:bg-[var(--accent)]/25 p-4 text-left transition-all duration-150 shadow-sm cursor-pointer"
        >
          <span className="text-[var(--accent)] mt-1 flex-none">
            <ArrowRightIcon className="h-4 w-4" />
          </span>
          <div className="flex-1 min-w-0">
            <div className="flex items-center gap-2">
              <span className="text-[14.5px] font-bold text-white">
                {tr("Запустить в Безопасном режиме")}
              </span>
              <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[12px] font-semibold bg-[var(--accent)]/20 text-[var(--accent)]">
                {tr("Рекомендуется")}
              </span>
            </div>
            <p className="mt-1 text-[12.5px] text-[var(--text-secondary)] leading-relaxed">
              {tr("Мастер обработки DSP переводится в режим")} <b>{tr("ОБХОД")}</b> {tr("(выключен). Плеер загрузится стабильно, и вы сможете безопасно настроить или отключить сбойный плагин в DSP Менеджере.")}
            </p>
          </div>
        </button>

        <button
          onClick={onChooseNormal}
          className="group flex items-start gap-3.5 rounded-2xl border-0 bg-[var(--bg-surface-elevated)]/80 hover:bg-[var(--bg-surface-hover)] p-4 text-left transition-all duration-150 cursor-pointer shadow-sm"
        >
          <span className="text-[var(--text-muted)] mt-1 flex-none">
            <ArrowRightIcon className="h-4 w-4" />
          </span>
          <div className="flex-1 min-w-0">
            <span className="text-[14.5px] font-bold text-white">
              {tr("Запустить в обычном режиме")}
            </span>
            <p className="mt-1 text-[12.5px] text-[var(--text-secondary)] leading-relaxed">
              {tr("Попробовать запустить плеер со всеми текущими эффектами и плагинами. Выберите, если сбой был разовым или не связан с DSP.")}
            </p>
          </div>
        </button>

        <button
          onClick={onChooseResetDsp}
          className="group flex items-start gap-3.5 rounded-2xl border-0 bg-rose-500/15 hover:bg-rose-500/25 p-4 text-left transition-all duration-150 cursor-pointer shadow-sm"
        >
          <span className="text-red-400 mt-1 flex-none">
            <ArrowRightIcon className="h-4 w-4" />
          </span>
          <div className="flex-1 min-w-0">
            <span className="text-[14.5px] font-bold text-red-300">
              {tr("Полностью сбросить цепочку DSP")}
            </span>
            <p className="mt-1 text-[12.5px] text-rose-200/80 leading-relaxed">
              {tr("Очистить список плагинов и эффектов до чистого состояния по умолчанию. Помогает, если конкретный плагин необратимо зависает.")}
            </p>
          </div>
        </button>
      </div>
    </ModalShell>
  );
});
