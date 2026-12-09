import { memo, useMemo, useRef, useState } from "react";
import {
  getSavedEqProfiles,
  deleteEqProfile,
  readApoFileToProfile,
  downloadProfileAsFile,
  type CustomEqProfile,
} from "../lib/eqProfiles";
import { tr, trf, useLanguage } from "../lib/i18n";
import { appDialog } from "../lib/appDialog";
import { ModalShell } from "./ModalShell";
import {
  CheckIcon,
  ClipboardIcon,
  CloseIcon,
  DownloadIcon,
  EmptyInboxIcon,
  FolderIcon,
  FolderOpenIcon,
  HeadphonesIcon,
  TrashIcon,
} from "./icons";

interface Props {
  isOpen: boolean;
  onClose: () => void;
  onApplyProfile: (profile: CustomEqProfile) => void;
  currentEqType?: "parametric" | "graphic";
  zIndexClass?: string;
}

export const SavedProfilesModal = memo(function SavedProfilesModal({
  isOpen,
  onClose,
  onApplyProfile,
  currentEqType,
  zIndexClass,
}: Props) {
  useLanguage();
  const [profiles, setProfiles] = useState<CustomEqProfile[]>(() => getSavedEqProfiles());
  const [search, setSearch] = useState("");
  const [activeTab, setActiveTab] = useState<"all" | "parametric" | "graphic" | "file" | "autoeq">("all");
  const [notification, setNotification] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const refreshList = () => {
    setProfiles(getSavedEqProfiles());
  };

  const showNotification = (msg: string) => {
    setNotification(msg);
    setTimeout(() => setNotification(null), 4000);
  };

  const filteredProfiles = useMemo(() => {
    const q = search.trim().toLowerCase();
    return profiles.filter((p) => {
      if (activeTab === "parametric" && p.eqType !== "parametric") return false;
      if (activeTab === "graphic" && p.eqType !== "graphic") return false;
      if (activeTab === "file" && p.source !== "file") return false;
      if (activeTab === "autoeq" && p.source !== "autoeq") return false;

      if (!q) return true;
      return (
        p.name.toLowerCase().includes(q) ||
        (p.notes && p.notes.toLowerCase().includes(q))
      );
    });
  }, [profiles, search, activeTab]);

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (!files || files.length === 0) return;

    let importedCount = 0;
    for (let i = 0; i < files.length; i++) {
      try {
        await readApoFileToProfile(files[i]);
        importedCount++;
      } catch (err) {
        console.error("Failed to import file:", files[i].name, err);
      }
    }

    if (fileInputRef.current) {
      fileInputRef.current.value = "";
    }

    refreshList();
    if (importedCount > 0) {
      showNotification(trf("Успешно импортировано {0} файл(ов) Equalizer APO!", importedCount));
    } else {
      showNotification(tr("Ошибка при чтении выбранных файлов."));
    }
  };

  const handleDelete = async (p: CustomEqProfile) => {
    if (p.id.startsWith("builtin_")) return;
    const ok = await appDialog.confirm({
      title: tr("Удалить профиль"),
      message: trf("Удалить профиль «{0}»?", p.name),
      confirmLabel: tr("Удалить"),
      tone: "danger",
    });
    if (!ok) return;
    deleteEqProfile(p.id);
    refreshList();
    showNotification(trf("Профиль «{0}» удалён.", p.name));
  };

  const handleApply = (p: CustomEqProfile) => {
    onApplyProfile(p);
    onClose();
  };

  return (
    <ModalShell
      isOpen={isOpen}
      onClose={onClose}
      size="wide"
      heightMode="fixed"
      zIndexClass={zIndexClass}
      bodyClassName="p-0 flex flex-col overflow-hidden"
      icon={
        <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-purple-500/20 text-purple-400">
          <ClipboardIcon className="h-5 w-5" />
        </span>
      }
      title={
        <span className="flex items-center gap-2">
          <span>{tr("Мои профили эквалайзера")}</span>
          <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-[12px] font-mono font-semibold bg-[var(--accent)]/15 text-[var(--accent)] border-0">
            {profiles.length} {tr("сохранено")}
          </span>
        </span>
      }
      subtitle={tr("Локальные файлы Equalizer APO, сохраненные пресеты и замеры наушников")}
      headerActions={
        <>
          <input
            type="file"
            ref={fileInputRef}
            onChange={handleFileUpload}
            accept=".txt,.csv"
            multiple
            className="hidden"
          />
          <button
            onClick={() => fileInputRef.current?.click()}
            title={tr("Выбрать один или несколько файлов .txt на компьютере (ParametricEQ.txt / GraphicEQ.txt / config.txt)")}
            className="flex h-[34px] items-center gap-1.5 rounded-xl border-0 bg-purple-500/20 px-3.5 text-[12.5px] font-semibold text-purple-200 hover:bg-purple-500/30 transition-colors shadow-sm cursor-pointer"
          >
            <FolderOpenIcon className="h-3.5 w-3.5" />
            <span>{tr("Загрузить .txt с диска")}</span>
          </button>
        </>
      }
      footer={
        <>
          <span className="text-[12px] text-[var(--text-muted)]">
            {tr("Поддерживаются файлы Equalizer APO: ParametricEQ.txt, GraphicEQ.txt, config.txt")}
          </span>
          <span className="text-[12px] text-[var(--text-muted)] hidden md:inline">
            {tr("Подсказка: файл можно перетащить (drag-and-drop) прямо на график эквалайзера")}
          </span>
        </>
      }
    >

        {/* Notification Banner */}
        {notification && (
          <div className="border-0 bg-purple-950/50 px-5 py-2 text-[12.5px] text-purple-200 flex items-center justify-between shadow-sm">
            <span>{notification}</span>
            <button onClick={() => setNotification(null)} className="text-purple-400 hover:text-white p-1">
              <CloseIcon className="h-3.5 w-3.5" />
            </button>
          </div>
        )}

        {/* Search & Tabs */}
        <div className="border-0 p-3 bg-[var(--bg-surface)] flex flex-wrap items-center justify-between gap-2.5">
          <div className="relative flex-1 min-w-[240px]">
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={tr("Поиск по названию профиля, модели наушников или заметкам...")}
              className="w-full rounded-xl border-0 bg-[var(--bg-well)] px-3.5 py-2 text-[13.5px] text-white placeholder-[var(--text-muted)] focus:ring-2 focus:ring-[var(--accent)] focus:outline-none transition-all shadow-inner"
            />
            {search && (
              <button
                onClick={() => setSearch("")}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[12px] text-[var(--text-muted)] hover:text-white"
              >
                <CloseIcon className="h-3.5 w-3.5" />
              </button>
            )}
          </div>

          <div className="studio-segmented-track w-auto">
            <button
              type="button"
              onClick={() => setActiveTab("all")}
              className={`studio-segmented-item px-3 py-1 text-[12px] ${
                activeTab === "all" ? "active" : ""
              }`}
            >
              {tr("Все (")}{profiles.length})
            </button>
            <button
              type="button"
              onClick={() => setActiveTab("parametric")}
              className={`studio-segmented-item px-2.5 py-1 text-[12px] ${
                activeTab === "parametric" ? "active" : ""
              }`}
            >
              PEQ
            </button>
            <button
              type="button"
              onClick={() => setActiveTab("graphic")}
              className={`studio-segmented-item px-2.5 py-1 text-[12px] ${
                activeTab === "graphic" ? "active" : ""
              }`}
            >
              GraphicEQ
            </button>
            <button
              type="button"
              onClick={() => setActiveTab("file")}
              className={`studio-segmented-item px-2.5 py-1 text-[12px] inline-flex items-center gap-1.5 ${
                activeTab === "file" ? "active" : ""
              }`}
            >
              <FolderIcon className="h-3 w-3" />
              <span>{tr("Диск")}</span>
            </button>
            <button
              type="button"
              onClick={() => setActiveTab("autoeq")}
              className={`studio-segmented-item px-2.5 py-1 text-[12px] inline-flex items-center gap-1.5 ${
                activeTab === "autoeq" ? "active" : ""
              }`}
            >
              <HeadphonesIcon className="h-3 w-3" />
              <span>AutoEq</span>
            </button>
          </div>
        </div>

        {/* Profile List */}
        <div className="flex-1 overflow-y-auto p-4 space-y-2.5 bg-[var(--bg-well)]">
          {filteredProfiles.length === 0 ? (
            <div className="flex flex-col items-center justify-center py-10 px-4 text-center text-[var(--text-dim)] space-y-2">
              <EmptyInboxIcon className="h-10 w-10 text-[var(--text-dim)]" />
              <p className="text-[12.5px]">{tr("Профили не найдены.")}</p>
              <p className="text-[12.5px] text-[var(--text-dim)]">
                {tr("Загрузите файл .txt с помощью кнопки вверху или перетащите его прямо на график эквалайзера.")}
              </p>
            </div>
          ) : (
            filteredProfiles.map((p) => {
              const isParametric = p.eqType === "parametric";
              const bandCount = isParametric ? (p.bands?.length ?? 0) : (p.graphicBands?.length ?? 0);
              const isCompatible = !currentEqType || currentEqType === p.eqType;

              return (
                <div
                  key={p.id}
                  className="flex items-center justify-between gap-3 p-3.5 rounded-xl border-0 bg-[var(--bg-surface)] hover:bg-[var(--bg-surface-elevated)] transition-all group shadow-sm"
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <div
                      className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl text-sm font-bold ${
                        isParametric
                          ? "bg-[var(--accent)]/15 text-[var(--accent)] border-0"
                          : "bg-emerald-500/20 text-emerald-300 border-0"
                      }`}
                    >
                      {isParametric ? "PEQ" : "31B"}
                    </div>

                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="text-[13.5px] font-bold text-white truncate max-w-md">
                          {tr(p.name)}
                        </span>
                        {p.source === "autoeq" && (
                          <span className="studio-badge-accent text-[12px]">
                            AutoEq
                          </span>
                        )}
                        {p.source === "file" && (
                          <span className="studio-badge-warning text-[12px]">
                            {tr("Файл")}
                          </span>
                        )}
                        {p.source === "preset" && (
                          <span className="studio-badge-accent text-[12px]">
                            {tr("Пресет")}
                          </span>
                        )}
                      </div>

                      <div className="flex items-center gap-3 text-[12px] text-[var(--text-muted)] mt-0.5">
                        <span>Preamp: <strong className="text-white font-mono tabular-nums">{p.preamp > 0 ? `+${p.preamp}` : p.preamp} dB</strong></span>
                        <span>•</span>
                        <span>{tr("Полос:")} <strong className="text-white font-mono tabular-nums">{bandCount}</strong></span>
                        {p.notes && (
                          <>
                            <span>•</span>
                            <span className="truncate max-w-xs">{tr(p.notes)}</span>
                          </>
                        )}
                      </div>
                    </div>
                  </div>

                  {/* Actions */}
                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      onClick={() => downloadProfileAsFile(p)}
                      title={tr("Экспортировать профиль в файл Equalizer APO (.txt)")}
                      className="flex h-8 px-2.5 items-center justify-center gap-1.5 rounded-xl border-0 bg-white/5 text-[12px] font-medium text-[var(--text-secondary)] hover:text-white hover:bg-white/10 transition-colors"
                    >
                      <DownloadIcon className="h-3 w-3" />
                      <span>{tr("Экспорт")}</span>
                    </button>

                    {!p.id.startsWith("builtin_") && (
                      <button
                        onClick={() => handleDelete(p)}
                        title={tr("Удалить профиль")}
                        className="flex h-8 w-8 items-center justify-center rounded-xl border-0 bg-white/5 text-[12px] text-red-400 hover:bg-red-500/20 hover:text-red-300 transition-colors"
                      >
                        <TrashIcon className="h-3.5 w-3.5" />
                      </button>
                    )}

                    <button
                      onClick={() => handleApply(p)}
                      className={`flex h-8 px-3.5 items-center justify-center gap-1.5 rounded-xl border-0 text-[12.5px] shadow-sm transition-all ${
                        isCompatible
                          ? "bg-[var(--accent)] text-[#0b0f19] font-bold hover:brightness-110 active:scale-[0.98]"
                          : "bg-white/10 text-white hover:bg-white/20 font-medium"
                      }`}
                      title={isCompatible ? tr("Применить этот профиль к текущему эквалайзеру") : tr("Тип профиля отличается от текущего эквалайзера")}
                    >
                      <CheckIcon className="h-3 w-3" />
                      <span>{tr("Применить")}</span>
                    </button>
                  </div>
                </div>
              );
            })
          )}
        </div>
    </ModalShell>
  );
});
