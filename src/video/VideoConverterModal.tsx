import React, { useState, useEffect } from "react";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { listen } from "@tauri-apps/api/event";
import {
  videoApi,
  system,
  type VideoConvertParams,
  type VideoFormatConfig,
  type VideoDestinationConfig,
  type VideoProgressPayload,
  type VideoMediaInfo,
} from "../api";
import { tr, trf, useLanguage } from "../lib/i18n";
import { FolderIcon } from "../components/icons";
import { ModalShell } from "../components/ModalShell";

interface VideoConverterModalProps {
  isOpen: boolean;
  onClose: () => void;
  currentVideoPath?: string | null;
  defaultSourcePath?: string | null;
  mediaInfo?: VideoMediaInfo | null;
  onShowToast?: (msg: string, durationMs?: number) => void;
}

interface PresetItem {
  id: string;
  name: string;
  description: string;
  category: "video" | "audio" | "remux";
  format: VideoFormatConfig;
}

const BUILTIN_PRESETS: PresetItem[] = [
  {
    id: "mp4_h264",
    name: "MP4 (H.264 + AAC)",
    description: "Универсальный стандарт для ПК, телефонов и ТВ",
    category: "video",
    format: {
      container: "mp4",
      video_codec: "h264",
      resolution: "original",
      fps: "original",
      crf: 22,
      audio_codec: "aac",
      audio_bitrate: "256k",
      downmix_stereo: true,
      hwaccel: "auto",
    },
  },
  {
    id: "mp4_hevc",
    name: "MP4 (HEVC / H.265)",
    description: "Максимальное сжатие и 4K/1080p качество",
    category: "video",
    format: {
      container: "mp4",
      video_codec: "hevc",
      resolution: "original",
      fps: "original",
      crf: 24,
      audio_codec: "aac",
      audio_bitrate: "256k",
      downmix_stereo: false,
      hwaccel: "auto",
    },
  },
  {
    id: "smart_remux",
    name: "Быстрый Remux (MP4 Copy)",
    description: "0% потери качества видео, конвертация только звука в AAC (100x скорость)",
    category: "remux",
    format: {
      container: "mp4",
      video_codec: "copy",
      resolution: "original",
      fps: "original",
      audio_codec: "aac",
      audio_bitrate: "256k",
      downmix_stereo: false,
    },
  },
  {
    id: "webm_vp9",
    name: "WebM (VP9 + Opus)",
    description: "Современный открытый веб-формат",
    category: "video",
    format: {
      container: "webm",
      video_codec: "vp9",
      resolution: "original",
      fps: "original",
      crf: 28,
      audio_codec: "opus",
      audio_bitrate: "128k",
      downmix_stereo: true,
    },
  },
  {
    id: "extract_mp3",
    name: "Извлечь MP3 (320 kbps)",
    description: "Конвертировать аудиодорожку в MP3 высочайшего качества",
    category: "audio",
    format: {
      container: "mp3",
      video_codec: "none",
      resolution: "original",
      fps: "original",
      audio_codec: "mp3",
      audio_bitrate: "320k",
      downmix_stereo: true,
    },
  },
  {
    id: "extract_flac",
    name: "Извлечь FLAC (Lossless)",
    description: "Без сжатия качества, оригинальный звук",
    category: "audio",
    format: {
      container: "flac",
      video_codec: "none",
      resolution: "original",
      fps: "original",
      audio_codec: "flac",
      downmix_stereo: false,
    },
  },
  {
    id: "extract_aac",
    name: "Извлечь AAC (256 kbps)",
    description: "Чистый звук M4A/AAC для мобильных устройств",
    category: "audio",
    format: {
      container: "aac",
      video_codec: "none",
      resolution: "original",
      fps: "original",
      audio_codec: "aac",
      audio_bitrate: "256k",
      downmix_stereo: true,
    },
  },
];

// Clean monochrome SVG outline icons
function VideoIcon({ className = "w-4 h-4 flex-none" }: { className?: string }) {
  useLanguage();
  return (
    <svg width="16" height="16" style={{ minWidth: 16, minHeight: 16 }} className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="m22 8-6 4 6 4V8Z" />
      <rect width="14" height="12" x="2" y="6" rx="2" />
    </svg>
  );
}

function MusicIcon({ className = "w-4 h-4 flex-none" }: { className?: string }) {
  useLanguage();
  return (
    <svg width="16" height="16" style={{ minWidth: 16, minHeight: 16 }} className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M9 18V5l12-2v13" />
      <circle cx="6" cy="18" r="3" />
      <circle cx="18" cy="16" r="3" />
    </svg>
  );
}

function ZapIcon({ className = "w-4 h-4 flex-none" }: { className?: string }) {
  useLanguage();
  return (
    <svg width="16" height="16" style={{ minWidth: 16, minHeight: 16 }} className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2" />
    </svg>
  );
}

function PlayIcon({ className = "w-4 h-4 flex-none" }: { className?: string }) {
  useLanguage();
  return (
    <svg width="16" height="16" style={{ minWidth: 16, minHeight: 16 }} className={className} viewBox="0 0 24 24" fill="currentColor">
      <polygon points="5 3 19 12 5 21 5 3" />
    </svg>
  );
}

export const VideoConverterModal: React.FC<VideoConverterModalProps> = ({
  isOpen,
  onClose,
  currentVideoPath,
  defaultSourcePath,
  mediaInfo,
  onShowToast,
}) => {
  useLanguage();
  const [selectedPresetId, setSelectedPresetId] = useState<string>("mp4_h264");
  const [activeTab, setActiveTab] = useState<"presets" | "custom" | "destination">("presets");

  // Format configuration
  const [format, setFormat] = useState<VideoFormatConfig>({ ...BUILTIN_PRESETS[0].format });

  // Destination configuration
  const [destination, setDestination] = useState<VideoDestinationConfig>({
    mode: "source_dir",
    custom_path: undefined,
    overwrite_mode: "rename",
  });

  // Selected files queue
  const [files, setFiles] = useState<string[]>([]);

  // Progress state
  const [isConverting, setIsConverting] = useState<boolean>(false);
  const [progress, setProgress] = useState<VideoProgressPayload | null>(null);

  // Initialize with current video path if provided
  useEffect(() => {
    const src = currentVideoPath || defaultSourcePath;
    if (isOpen && src && files.length === 0) {
      setFiles([src]);
    }
  }, [isOpen, currentVideoPath, defaultSourcePath, files.length]);

  // Sync preset changes to format config
  const handleSelectPreset = (preset: PresetItem) => {
    setSelectedPresetId(preset.id);
    setFormat({ ...preset.format });
  };

  // Listen to Tauri conversion progress events
  useEffect(() => {
    if (!isOpen) return;

    const unlisten = listen<VideoProgressPayload>("video:convert-progress", (event) => {
      const p = event.payload;
      setProgress(p);
      if (
        p.status === "completed" ||
        p.status === "cancelled" ||
        (p.status === "error" && p.current_index >= p.total_count)
      ) {
        setIsConverting(false);
      } else {
        setIsConverting(true);
      }
    });

    return () => {
      unlisten.then((fn) => fn());
    };
  }, [isOpen]);

  const handleAddFiles = async () => {
    try {
      const selected = await openDialog({
        multiple: true,
        filters: [
          {
            name: tr("Видеофайлы"),
            extensions: ["mp4", "mkv", "webm", "avi", "mov", "ts", "flv", "wmv", "m2ts", "vob"],
          },
        ],
      });
      if (selected) {
        const paths = Array.isArray(selected) ? selected : [selected];
        setFiles((prev) => {
          const set = new Set([...prev, ...paths]);
          return Array.from(set);
        });
      }
    } catch (e) {
      console.error("Open dialog error:", e);
    }
  };

  const handleSelectDestinationFolder = async () => {
    try {
      const selected = await openDialog({
        directory: true,
        multiple: false,
      });
      if (selected && typeof selected === "string") {
        setDestination((prev) => ({
          ...prev,
          mode: "custom_dir",
          custom_path: selected,
        }));
      }
    } catch (e) {
      console.error("Select directory error:", e);
    }
  };

  const handleStartConversion = async () => {
    if (files.length === 0) return;

    setIsConverting(true);
    setProgress(null);

    const params: VideoConvertParams = {
      files,
      format,
      destination,
    };

    try {
      await videoApi.convertStart(params);
      onShowToast?.(tr("Конвертация видео запущена"));
    } catch (err) {
      console.error("Failed to start video conversion:", err);
      setIsConverting(false);
      onShowToast?.(trf("Ошибка запуска: {0}", err));
    }
  };

  const handleCancelConversion = async () => {
    try {
      await videoApi.convertCancel();
      onShowToast?.(tr("Конвертация отменена"));
    } catch (e) {
      console.error("Cancel conversion error:", e);
    }
  };

  const renderFooter = () => {
    if (isConverting || progress) {
      return (
        <div className="flex w-full justify-end gap-3">
          {isConverting ? (
            <button
              type="button"
              onClick={handleCancelConversion}
              className="px-5 py-2 rounded-xl bg-[var(--accent)]/15 hover:bg-[var(--accent)]/25 text-[var(--accent)] font-semibold text-[13px] border-0 shadow-sm transition-colors cursor-pointer"
            >
              {tr("Остановить")}
            </button>
          ) : (
            <>
              {progress?.output_file && (
                <button
                  type="button"
                  onClick={() => system.revealPath(progress.output_file!)}
                  className="px-5 py-2 rounded-xl bg-[var(--panel-2)] hover:bg-[var(--panel-3)] text-white font-semibold text-[13px] border-0 shadow-sm transition-colors cursor-pointer"
                >
                  {tr("Показать в папке")}
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  setIsConverting(false);
                  setProgress(null);
                }}
                className="px-5 py-2 rounded-xl bg-[var(--accent)] text-[#0b0f19] font-bold text-[13px] hover:brightness-110 border-0 shadow-sm transition-all cursor-pointer"
              >
                {tr("Готово")}
              </button>
            </>
          )}
        </div>
      );
    }

    return (
      <div className="flex w-full items-center justify-between gap-3">
        <span className="text-[12.5px] text-zinc-300">
          {tr("Выходной формат:")} <strong className="text-white font-mono uppercase">{format.container}</strong>
        </span>
        <div className="flex gap-2.5">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 rounded-xl bg-[var(--panel-2)]/80 hover:bg-[var(--panel-3)] text-white font-semibold text-[12.5px] border-0 transition-colors cursor-pointer"
          >
            {tr("Отмена")}
          </button>
          <button
            type="button"
            onClick={handleStartConversion}
            disabled={files.length === 0}
            className="px-5 py-2 rounded-xl bg-[var(--accent)] text-[#0b0f19] font-bold text-[13px] shadow-lg shadow-[var(--accent)]/20 transition-all flex items-center gap-1.5 disabled:opacity-50 border-0 cursor-pointer hover:brightness-110 active:scale-95"
          >
            <PlayIcon className="w-3.5 h-3.5 fill-current" />
            <span>{tr("Начать конвертацию")}</span>
          </button>
        </div>
      </div>
    );
  };

  return (
    <ModalShell
      isOpen={isOpen}
      onClose={onClose}
      size="dialog"
      zIndexClass="z-[550]"
      bodyClassName="p-0 flex flex-col flex-1 min-h-0 overflow-hidden"
      icon={
        <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-[var(--accent)]/15 text-[var(--accent)] flex-none">
          <VideoIcon className="w-4.5 h-4.5" />
        </div>
      }
      title={tr("Конвертер видео Wavedrift")}
      subtitle={tr("Быстрое перекодирование, Remux без потерь и извлечение аудио")}
      footer={renderFooter()}
    >
        {/* Conversion In-Progress View */}
        {isConverting || progress ? (
          <div className="p-6 space-y-5 flex-1 overflow-y-auto">
            <div className="bg-[var(--panel-2)]/80 p-5 rounded-2xl border-0 shadow-sm space-y-4">
              <div className="flex items-center justify-between gap-4">
                <div className="min-w-0 flex-1">
                  <span className="text-[12.5px] font-bold text-[var(--accent)] uppercase tracking-wider">
                    {progress?.status === "completed"
                      ? tr("Конвертация успешно завершена")
                      : progress?.status === "error"
                      ? tr("Ошибка при конвертации")
                      : progress?.status === "cancelled"
                      ? tr("Конвертация отменена")
                      : trf("Обработка ({0} из {1})", progress?.current_index || 1, progress?.total_count || files.length)}
                  </span>
                  <div className="text-sm font-medium text-white truncate mt-0.5">
                    {progress?.current_file || files[0]}
                  </div>
                </div>
                <span className="font-mono text-xl font-bold text-[var(--accent)] tabular-nums flex-none">
                  {Math.round(progress?.percent || 0)}%
                </span>
              </div>

              {/* Progress Bar */}
              <div className="w-full bg-[var(--panel-2)] h-2.5 rounded-full overflow-hidden">
                <div
                  className={`h-full transition-all duration-300 rounded-full ${
                    progress?.status === "error"
                      ? "bg-rose-500"
                      : progress?.status === "completed"
                      ? "bg-emerald-400"
                      : "bg-[var(--accent)]"
                  }`}
                  style={{ width: `${progress?.percent || 0}%` }}
                />
              </div>

              {/* Stats Grid */}
              <div className="grid grid-cols-3 gap-3 text-[12.5px] pt-1">
                <div className="bg-[var(--bg)]/50 p-2.5 rounded-xl border-0 shadow-sm">
                  <div className="text-zinc-300 font-medium">{tr("Скорость:")}</div>
                  <div className="font-mono font-bold text-white mt-0.5 tabular-nums">{progress?.speed_str || "1.0x"}</div>
                </div>
                <div className="bg-[var(--bg)]/50 p-2.5 rounded-xl border-0 shadow-sm">
                  <div className="text-zinc-300 font-medium">{tr("FPS кодирования:")}</div>
                  <div className="font-mono font-bold text-white mt-0.5 tabular-nums">
                    {progress?.fps ? `${Math.round(progress.fps)} fps` : "—"}
                  </div>
                </div>
                <div className="bg-[var(--bg)]/50 p-2.5 rounded-xl border-0 shadow-sm">
                  <div className="text-zinc-300 font-medium">{tr("Осталось (ETA):")}</div>
                  <div className="font-mono font-bold text-white mt-0.5 tabular-nums">
                    {progress?.eta_secs
                      ? trf("{0}м {1}с", Math.floor(progress.eta_secs / 60), progress.eta_secs % 60)
                      : tr("Вычисляется...")}
                  </div>
                </div>
              </div>

              {progress?.error_message && (
                <div className="p-3 bg-rose-500/10 border-0 text-rose-300 rounded-xl text-[12.5px] shadow-sm">
                  {progress.error_message}
                </div>
              )}
            </div>
          </div>
        ) : (
          /* Normal Setup View */
          <div className="flex-1 overflow-hidden flex flex-col">
            {/* Nav Tabs */}
            <div className="px-6 pt-3 pb-3 border-0 bg-[var(--bg-surface)]">
              <div className="studio-segmented-track w-full">
                <button
                  type="button"
                  onClick={() => setActiveTab("presets")}
                  className={`studio-segmented-item flex-1 py-2 text-[12.5px] font-semibold ${
                    activeTab === "presets" ? "active" : ""
                  }`}
                >
                  {tr("Пресеты")}
                </button>
                <button
                  type="button"
                  onClick={() => setActiveTab("custom")}
                  className={`studio-segmented-item flex-1 py-2 text-[12.5px] font-semibold ${
                    activeTab === "custom" ? "active" : ""
                  }`}
                >
                  {tr("Параметры видео")}
                </button>
                <button
                  type="button"
                  onClick={() => setActiveTab("destination")}
                  className={`studio-segmented-item flex-1 py-2 text-[12.5px] font-semibold ${
                    activeTab === "destination" ? "active" : ""
                  }`}
                >
                  {tr("Куда сохранить")}
                </button>
              </div>
            </div>

            <div className="p-6 flex-1 overflow-y-auto space-y-4">
              {/* Tab 1: Presets */}
              {activeTab === "presets" && (
                <div className="space-y-3">
                  <div className="text-[13.5px] font-bold text-white uppercase tracking-wider">
                    {tr("Выберите формат конвертации")}
                  </div>
                  <div className="grid grid-cols-1 gap-2.5">
                    {BUILTIN_PRESETS.map((p) => {
                      const isSelected = selectedPresetId === p.id;
                      return (
                        <div
                          key={p.id}
                          onClick={() => handleSelectPreset(p)}
                          className={`p-4 rounded-2xl border-0 cursor-pointer transition-all flex items-center justify-between ${
                            isSelected
                              ? "bg-[var(--accent)]/15 ring-1 ring-[var(--accent)]/40 shadow-sm"
                              : "bg-[var(--panel-2)]/70 hover:bg-[var(--panel-2)]"
                          }`}
                        >
                          <div className="flex items-center gap-3.5">
                            <div
                              className={`p-2.5 rounded-xl border-0 flex-none ${
                                isSelected
                                  ? "bg-[var(--accent)] text-[#0b0f19] font-bold shadow-sm"
                                  : "bg-white/5 text-[var(--text-muted)]"
                              }`}
                            >
                              {p.category === "audio" ? (
                                <MusicIcon className="w-4 h-4" />
                              ) : p.category === "remux" ? (
                                <ZapIcon className="w-4 h-4" />
                              ) : (
                                <VideoIcon className="w-4 h-4" />
                              )}
                            </div>
                            <div>
                              <div className="font-semibold text-sm text-white flex items-center gap-2">
                                <span>{tr(p.name)}</span>
                                {p.category === "remux" && (
                                  <span className="studio-badge-warning text-[12.5px] font-mono font-bold">
                                    {tr("100x Скорость")}
                                  </span>
                                )}
                                {p.category === "audio" && (
                                  <span className="studio-badge-accent text-[12.5px] font-mono font-bold">
                                    {tr("Аудио")}
                                  </span>
                                )}
                              </div>
                              <div className="text-[12.5px] text-zinc-300 mt-0.5">{tr(p.description)}</div>
                            </div>
                          </div>
                          <div
                            className={`w-4 h-4 rounded-full flex items-center justify-center flex-none ${
                              isSelected ? "bg-[var(--accent)]" : "bg-white/20"
                            }`}
                          >
                            {isSelected && <div className="w-1.5 h-1.5 rounded-full bg-black" />}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Tab 2: Custom video/audio settings */}
              {activeTab === "custom" && (
                <div className="space-y-4 text-[12.5px]">
                  {/* Resolution */}
                  <div className="space-y-2">
                    <label className="font-bold text-[13px] text-white">{tr("Разрешение видео")}</label>
                    <div className="studio-segmented-track w-full">
                      {["original", "4k", "1080p", "720p", "480p"].map((res) => (
                        <button
                          key={res}
                          type="button"
                          onClick={() => setFormat((prev) => ({ ...prev, resolution: res }))}
                          className={`studio-segmented-item flex-1 py-2 text-[12.5px] ${
                            format.resolution === res ? "active font-bold" : ""
                          }`}
                        >
                          {res === "original" ? tr("Исходное") : res.toUpperCase()}
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* Quality CRF */}
                  {format.video_codec !== "copy" && format.video_codec !== "none" && (
                    <div className="space-y-2.5 bg-[var(--panel-2)]/70 p-4 rounded-2xl border-0">
                      <div className="flex justify-between">
                        <span className="font-bold text-[13px] text-white">{tr("Качество сжатия (CRF):")}</span>
                        <span className="font-mono text-[var(--accent)] font-bold text-[12.5px] tabular-nums">
                          {format.crf || 22} ({format.crf && format.crf <= 18 ? tr("Высокое") : format.crf && format.crf >= 26 ? tr("Малый размер") : tr("Баланс")})
                        </span>
                      </div>
                      <input
                        type="range"
                        min={16}
                        max={28}
                        step={1}
                        value={format.crf || 22}
                        onChange={(e) => setFormat((prev) => ({ ...prev, crf: parseInt(e.target.value) }))}
                        className="w-full accent-[var(--accent)] cursor-pointer h-1.5"
                      />
                      <div className="flex justify-between text-[12.5px] text-zinc-300 font-mono tabular-nums">
                        <span>{tr("16 (Максимальное)")}</span>
                        <span>{tr("22 (Рекомендовано)")}</span>
                        <span>{tr("28 (Компактное)")}</span>
                      </div>
                    </div>
                  )}

                  {/* Audio Track Selector */}
                  {mediaInfo?.audio_tracks && mediaInfo.audio_tracks.length > 1 && (
                    <div className="space-y-2">
                      <label className="font-bold text-[13px] text-white">{tr("Выбор аудиодорожки для конвертации")}</label>
                      <select
                        value={format.audio_stream_index ?? 0}
                        onChange={(e) => setFormat((prev) => ({ ...prev, audio_stream_index: parseInt(e.target.value) }))}
                        className="w-full bg-[var(--panel-2)]/70 border-0 rounded-xl px-3.5 py-2.5 text-white text-[12.5px] outline-none focus:bg-[var(--panel-2)] transition-colors"
                      >
                        {mediaInfo.audio_tracks.map((t) => (
                          <option key={t.index} value={t.index}>
                            {t.title} ({t.codec.toUpperCase()}, {t.channel_layout})
                          </option>
                        ))}
                      </select>
                    </div>
                  )}

                  {/* Stereo downmix toggle */}
                  <div
                    onClick={() => setFormat((prev) => ({ ...prev, downmix_stereo: !prev.downmix_stereo }))}
                    className="flex items-center justify-between p-4 rounded-2xl bg-[var(--panel-2)]/70 border-0 cursor-pointer hover:bg-[var(--panel-2)] transition-all"
                  >
                    <div className="min-w-0 pr-3">
                      <div className="font-bold text-white text-[13px]">{tr("Даунмикс в Stereo 2.0")}</div>
                      <div className="text-[12.5px] text-zinc-300 mt-0.5">
                        {tr("Объединять многоканальный звук 5.1/7.1 в 2 канала для смартфонов и наушников")}
                      </div>
                    </div>
                    <label className="ui-switch pointer-events-none flex-none">
                      <input
                        type="checkbox"
                        checked={format.downmix_stereo}
                        readOnly
                      />
                      <span className="ui-slider-toggle" />
                    </label>
                  </div>
                </div>
              )}

              {/* Tab 3: Destination */}
              {activeTab === "destination" && (
                <div className="space-y-4 text-[12.5px]">
                  <div className="space-y-2">
                    <label className="font-bold text-[13px] text-white">{tr("Каталог сохранения")}</label>
                    <div className="space-y-2.5">
                      <label
                        onClick={() => setDestination((prev) => ({ ...prev, mode: "source_dir" }))}
                        className={`flex items-center gap-3 p-4 rounded-2xl border-0 cursor-pointer transition-all ${
                          destination.mode === "source_dir"
                            ? "bg-[var(--accent)]/15 border-l-[3px] border-l-[var(--accent)] text-white shadow-sm"
                            : "bg-[var(--panel-2)]/70 text-[var(--text-dim)] hover:bg-[var(--panel-2)] border-l-[3px] border-l-transparent"
                        }`}
                      >
                        <div
                          className={`w-4 h-4 rounded-full flex items-center justify-center flex-none ${
                            destination.mode === "source_dir" ? "bg-[var(--accent)]" : "bg-white/20"
                          }`}
                        >
                          {destination.mode === "source_dir" && <div className="w-1.5 h-1.5 rounded-full bg-black" />}
                        </div>
                        <span className="font-semibold text-[13px]">{tr("В ту же папку, где находится исходный видеофайл")}</span>
                      </label>

                      <label
                        onClick={handleSelectDestinationFolder}
                        className={`flex items-center justify-between p-4 rounded-2xl border-0 cursor-pointer transition-all ${
                          destination.mode === "custom_dir"
                            ? "bg-[var(--accent)]/15 border-l-[3px] border-l-[var(--accent)] text-white shadow-sm"
                            : "bg-[var(--panel-2)]/70 text-[var(--text-dim)] hover:bg-[var(--panel-2)] border-l-[3px] border-l-transparent"
                        }`}
                      >
                        <div className="flex items-center gap-3 truncate pr-2">
                          <div
                            className={`w-4 h-4 rounded-full flex items-center justify-center flex-none ${
                              destination.mode === "custom_dir" ? "bg-[var(--accent)]" : "bg-white/20"
                            }`}
                          >
                            {destination.mode === "custom_dir" && <div className="w-1.5 h-1.5 rounded-full bg-black" />}
                          </div>
                          <span className="truncate font-semibold text-[13px]">
                            {destination.custom_path ? destination.custom_path : tr("Выбрать другую папку на диске...")}
                          </span>
                        </div>
                        <FolderIcon className="w-4 h-4 text-[var(--accent)] flex-none" />
                      </label>
                    </div>
                  </div>

                  {/* Overwrite mode */}
                  <div className="space-y-2">
                    <label className="font-bold text-[13px] text-white">{tr("При совпадении имени файла")}</label>
                    <div className="grid grid-cols-3 gap-2">
                      {[
                        { id: "rename", label: tr("Переименовать (1)") },
                        { id: "overwrite", label: tr("Перезаписать") },
                        { id: "skip", label: tr("Пропустить") },
                      ].map((m) => (
                        <button
                          key={m.id}
                          onClick={() => setDestination((prev) => ({ ...prev, overwrite_mode: m.id }))}
                          className={`py-2.5 px-3 rounded-xl border-0 text-[12.5px] font-semibold text-center transition-all cursor-pointer ${
                            destination.overwrite_mode === m.id
                              ? "bg-[var(--accent)] text-[#0b0f19] font-bold shadow-sm"
                              : "bg-[var(--panel-2)]/70 text-[var(--text)] hover:bg-[var(--panel-2)]"
                          }`}
                        >
                          {m.label}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>
              )}

              {/* Source Files Queue info */}
              <div className="bg-[var(--panel)]/60 p-3 rounded-xl border-0 flex items-center justify-between text-[12.5px]">
                <div className="flex items-center gap-2 truncate pr-2">
                  <span className="text-[var(--text-dim)]">{tr("Файлов для конвертации:")}</span>
                  <span className="font-mono font-bold text-white tabular-nums">{files.length}</span>
                </div>
                <button
                  onClick={handleAddFiles}
                  className="px-3 py-1 bg-[var(--panel-2)] hover:bg-[var(--panel-3)] text-[var(--accent)] rounded-lg text-[12.5px] font-semibold border-0 transition-colors flex-none"
                >
                  {tr("+ Добавить файлы")}
                </button>
              </div>
            </div>
          </div>
        )}
    </ModalShell>
  );
};
