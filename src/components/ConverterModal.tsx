import { useState, useEffect, useMemo, useCallback, useRef } from "react";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { listen } from "@tauri-apps/api/event";
import {
  converter,
  system,
  type ConverterDepsInfo,
  type ConverterProgressPayload,
  type OutputFormatConfig,
  type DestinationConfig,
  type ConvertParams,
  type FolderScanResult,
  type ConvertTrackItem,
  vstApi,
  type VstPluginInfo,
  type VstStateChangedPayload,
} from "../api";
import type { Track } from "../types";
import {
  AVAILABLE_DSPS,
  createDspInstance,
  filterAndOrganizeDspCatalog,
  formatDspSummary,
  healVstItemFromScanned,
  inferVstFormat,
  loadDspCatalogPrefs,
  mergeDspCatalogWithScannedVst,
  saveDspCatalogPrefs,
  type AvailableDspDef,
  type DspCatalogPrefs,
  type DspCategory,
  type DspItemConfig,
} from "../lib/dsp";
import { formatError } from "../lib/errors";
import { getEffectiveTrackNo } from "../lib/albums";
import { tr, trf, useLanguage } from "../lib/i18n";
import { appStorage } from "../lib/appStorage";
import { appDialog } from "../lib/appDialog";
import { CheckIcon, CloseIcon, FolderIcon, SlidersIcon } from "./icons";
import { ModalShell } from "./ModalShell";

// Clean monochrome SVG outline icons matching SettingsModal & VideoSettingsDrawer
function ConvertIcon({ className = "w-4 h-4 flex-none" }: { className?: string }) {
  useLanguage();
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M4 12v-3a3 3 0 0 1 3-3h13m0 0-3-3m3 3-3 3" />
      <path d="M20 12v3a3 3 0 0 1-3 3H4m0 0 3 3m-3-3 3-3" />
    </svg>
  );
}

function MusicIcon({ className = "w-4 h-4 flex-none" }: { className?: string }) {
  useLanguage();
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M9 18V5l12-2v13" />
      <circle cx="6" cy="18" r="3" />
      <circle cx="18" cy="16" r="3" />
    </svg>
  );
}

function FolderOpenIcon({ className = "w-4 h-4 flex-none" }: { className?: string }) {
  useLanguage();
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="m6 14 1.45-2.9A2 2 0 0 1 9.24 10H20a2 2 0 0 1 1.94 2.5l-1.55 6a2 2 0 0 1-1.94 1.5H4a2 2 0 0 1-2-2V5c0-1.1.9-2 2-2h3.93a2 2 0 0 1 1.66.9l.82 1.2a2 2 0 0 0 1.66.9H18a2 2 0 0 1 2 2v2" />
    </svg>
  );
}

function FolderTreeIcon({ className = "w-4 h-4 flex-none" }: { className?: string }) {
  useLanguage();
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M20 10a1 1 0 0 0 1-1V6a1 1 0 0 0-1-1h-2.5a1 1 0 0 1-.8-.4l-.9-1.2A1 1 0 0 0 15 3h-2a1 1 0 0 0-1 1v5a1 1 0 0 0 1 1Z" />
      <path d="M20 21a1 1 0 0 0 1-1v-3a1 1 0 0 0-1-1h-2.5a1 1 0 0 1-.8-.4l-.9-1.2A1 1 0 0 0 15 14h-2a1 1 0 0 0-1 1v5a1 1 0 0 0 1 1Z" />
      <path d="M3 3v18h7" />
      <path d="M3 9h9" />
    </svg>
  );
}

function FileTextIcon({ className = "w-4 h-4 flex-none" }: { className?: string }) {
  useLanguage();
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z" />
      <path d="M14 2v4a2 2 0 0 0 2 2h4" />
      <path d="M10 9H8" />
      <path d="M16 13H8" />
      <path d="M16 17H8" />
    </svg>
  );
}

function AlertTriangleIcon({ className = "w-4 h-4 flex-none" }: { className?: string }) {
  useLanguage();
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z" />
      <line x1="12" y1="9" x2="12" y2="13" />
      <line x1="12" y1="17" x2="12.01" y2="17" />
    </svg>
  );
}

function SettingsCogIcon({ className = "w-4 h-4 flex-none" }: { className?: string }) {
  useLanguage();
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z" />
      <circle cx="12" cy="12" r="3" />
    </svg>
  );
}

function MinusIcon({ className = "w-4 h-4 flex-none" }: { className?: string }) {
  useLanguage();
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <line x1="5" y1="12" x2="19" y2="12" />
    </svg>
  );
}

function SearchIcon({ className = "w-3.5 h-3.5 flex-none" }: { className?: string }) {
  useLanguage();
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <circle cx="11" cy="11" r="8" />
      <line x1="21" y1="21" x2="16.65" y2="16.65" />
    </svg>
  );
}

function RefreshIcon({ className = "w-3.5 h-3.5 flex-none" }: { className?: string }) {
  useLanguage();
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M21.5 2v6h-6M21.34 15.57a10 10 0 1 1-.57-8.38l5.67-5.67" />
    </svg>
  );
}

function SaveIcon({ className = "w-3.5 h-3.5 flex-none" }: { className?: string }) {
  useLanguage();
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z" />
      <polyline points="17 21 17 13 7 13 7 21" />
      <polyline points="7 3 7 8 15 8" />
    </svg>
  );
}

function GridIcon({ className = "w-3.5 h-3.5 flex-none" }: { className?: string }) {
  useLanguage();
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <rect x="3" y="3" width="7" height="7" rx="1" />
      <rect x="14" y="3" width="7" height="7" rx="1" />
      <rect x="14" y="14" width="7" height="7" rx="1" />
      <rect x="3" y="14" width="7" height="7" rx="1" />
    </svg>
  );
}

function ListIcon({ className = "w-3.5 h-3.5 flex-none" }: { className?: string }) {
  useLanguage();
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <line x1="8" y1="6" x2="21" y2="6" />
      <line x1="8" y1="12" x2="21" y2="12" />
      <line x1="8" y1="18" x2="21" y2="18" />
      <line x1="3" y1="6" x2="3.01" y2="6" strokeWidth="3" />
      <line x1="3" y1="12" x2="3.01" y2="12" strokeWidth="3" />
      <line x1="3" y1="18" x2="3.01" y2="18" strokeWidth="3" />
    </svg>
  );
}

function ActionSpinner({ className = "h-3.5 w-3.5 flex-none animate-spin" }: { className?: string }) {
  useLanguage();
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
      <path d="M21 12a9 9 0 1 1-6.219-8.56" />
    </svg>
  );
}

export interface ConverterModalProps {
  open: boolean;
  tracks: Track[];
  dspChain: DspItemConfig[];
  vstSearchPaths?: string[];
  minimized?: boolean;
  onMinimizeChange?: (minimized: boolean) => void;
  onClose: () => void;
}

type ModalTab = "overview" | "format" | "destination" | "processing" | "other" | "presets";

interface PresetItem {
  id: string;
  name: string;
  format: OutputFormatConfig;
  destination: DestinationConfig;
  transferTags: boolean;
  transferArt: boolean;
  overwriteMode: string;
  isBuiltIn?: boolean;
}

const CONVERTER_TABS: { key: ModalTab; label: string; icon: React.ComponentType<{ className?: string }> }[] = [
  { key: "overview", label: "Обзор и запуск", icon: ConvertIcon },
  { key: "format", label: "Формат вывода", icon: MusicIcon },
  { key: "destination", label: "Папка и имена", icon: FolderIcon },
  { key: "processing", label: "DSP обработка", icon: SlidersIcon },
  { key: "other", label: "Теги и действия", icon: FileTextIcon },
  { key: "presets", label: "Пресеты настроек", icon: SaveIcon },
];

const BUILTIN_PRESETS: PresetItem[] = [
  {
    id: "default",
    name: "[по умолчанию]",
    format: { codec: "mp3", mode: "cbr", bitrate: "320k" },
    destination: { mode: "source_dir", pattern: "%artist% - %title%" },
    transferTags: true,
    transferArt: true,
    overwriteMode: "rename",
    isBuiltIn: true,
  },
  {
    id: "mp3_320",
    name: "MP3 (LAME) 320 kbps CBR",
    format: { codec: "mp3", mode: "cbr", bitrate: "320k" },
    destination: { mode: "source_dir", pattern: "%artist% - %title%" },
    transferTags: true,
    transferArt: true,
    overwriteMode: "rename",
    isBuiltIn: true,
  },
  {
    id: "mp3_v0",
    name: "MP3 (LAME) V0 (~245 kbps VBR)",
    format: { codec: "mp3", mode: "vbr", bitrate: "v0" },
    destination: { mode: "source_dir", pattern: "%artist% - %title%" },
    transferTags: true,
    transferArt: true,
    overwriteMode: "rename",
    isBuiltIn: true,
  },
  {
    id: "flac_lvl5",
    name: "FLAC (сжатие уровень 5)",
    format: { codec: "flac", compression_level: 5 },
    destination: { mode: "source_dir", pattern: "%artist% - %title%" },
    transferTags: true,
    transferArt: true,
    overwriteMode: "rename",
    isBuiltIn: true,
  },
  {
    id: "wav_16",
    name: "WAV (16-bit PCM)",
    format: { codec: "wav", bit_depth: 16 },
    destination: { mode: "source_dir", pattern: "%artist% - %title%" },
    transferTags: true,
    transferArt: false,
    overwriteMode: "rename",
    isBuiltIn: true,
  },
  {
    id: "wav_24",
    name: "WAV (24-bit Hi-Res PCM)",
    format: { codec: "wav", bit_depth: 24 },
    destination: { mode: "source_dir", pattern: "%artist% - %title%" },
    transferTags: true,
    transferArt: false,
    overwriteMode: "rename",
    isBuiltIn: true,
  },
  {
    id: "opus_128",
    name: "Opus (128 kbps VBR)",
    format: { codec: "opus", bitrate: "128k" },
    destination: { mode: "source_dir", pattern: "%artist% - %title%" },
    transferTags: true,
    transferArt: true,
    overwriteMode: "rename",
    isBuiltIn: true,
  },
  {
    id: "aac_256",
    name: "AAC (256 kbps)",
    format: { codec: "aac", bitrate: "256k" },
    destination: { mode: "source_dir", pattern: "%artist% - %title%" },
    transferTags: true,
    transferArt: true,
    overwriteMode: "rename",
    isBuiltIn: true,
  },
];

const PRESETS_STORAGE_KEY = "wavedrift.converter.userPresets";
const LAST_USED_STORAGE_KEY = "wavedrift.converter.lastUsed";
const CONVERTER_DSP_STORAGE_KEY = "wavedrift.converter.dspChain.v1";
const CONVERTER_APPLY_DSP_KEY = "wavedrift.converter.applyDsp.v1";

export function ConverterModal({
  open,
  tracks,
  dspChain,
  vstSearchPaths = [],
  minimized = false,
  onMinimizeChange,
  onClose,
}: ConverterModalProps) {
  useLanguage();
  const [activeTab, setActiveTab] = useState<ModalTab>("overview");
  const [isConvertingMode, setIsConvertingMode] = useState(false);
  const [deps, setDeps] = useState<ConverterDepsInfo | null>(null);

  // DSP export state — local to converter and persisted in localStorage.
  const [applyDsp, setApplyDsp] = useState(false);
  const [exportDspChain, setExportDspChain] = useState<DspItemConfig[]>([]);
  const [configuringDsp, setConfiguringDsp] = useState<DspItemConfig | null>(null);
  const [showAddDspPicker, setShowAddDspPicker] = useState(false);
  const [scannedPlugins, setScannedPlugins] = useState<VstPluginInfo[]>([]);
  const [scanningVst, setScanningVst] = useState(false);
  const [dspSearch, setDspSearch] = useState("");
  const [dspCategory, setDspCategory] = useState<"all" | DspCategory>("all");
  const [catalogPrefs, setCatalogPrefs] = useState<DspCatalogPrefs>(() => loadDspCatalogPrefs());
  const [showHiddenDsp, setShowHiddenDsp] = useState(false);
  const [onlyPinnedDsp, setOnlyPinnedDsp] = useState(false);
  const [vstOpening, setVstOpening] = useState(false);
  const [vstSaveStatus, setVstSaveStatus] = useState<string | null>(null);

  // Settings state
  const [format, setFormat] = useState<OutputFormatConfig>({ codec: "mp3", mode: "cbr", bitrate: "320k" });
  const [destination, setDestination] = useState<DestinationConfig>({ mode: "source_dir", pattern: "%artist% - %title%" });
  const [transferTags, setTransferTags] = useState(true);
  const [transferArt, setTransferArt] = useState(true);
  const [openFolderAfter, setOpenFolderAfter] = useState(false);
  const [overwriteMode, setOverwriteMode] = useState<"overwrite" | "rename" | "skip">("rename");

  // Source selection mode: individual playlist tracks vs whole catalog folder
  const [sourceMode, setSourceMode] = useState<"tracks" | "folder">(tracks.length > 0 ? "tracks" : "folder");
  const [sourceFolder, setSourceFolder] = useState<string | null>(() => {
    try {
      return appStorage.getItem("wavedrift.converter.lastSourceFolder");
    } catch {
      return null;
    }
  });
  const [folderScan, setFolderScan] = useState<FolderScanResult | null>(null);
  const [scanningFolder, setScanningFolder] = useState(false);
  const wasOpenRef = useRef(false);

  // Catalog / Folder specific options (persisted)
  const [preserveStructure, setPreserveStructure] = useState<boolean>(() => {
    try {
      const v = appStorage.getItem("wavedrift.converter.preserveStructure");
      return v !== null ? JSON.parse(v) : true;
    } catch {
      return true;
    }
  });
  const [includeRootFolder, setIncludeRootFolder] = useState<boolean>(() => {
    try {
      const v = appStorage.getItem("wavedrift.converter.includeRootFolder");
      return v !== null ? JSON.parse(v) : true;
    } catch {
      return true;
    }
  });
  const [copyAdditionalFiles, setCopyAdditionalFiles] = useState<boolean>(() => {
    try {
      const v = appStorage.getItem("wavedrift.converter.copyAdditionalFiles");
      return v !== null ? JSON.parse(v) : true;
    } catch {
      return true;
    }
  });
  const [smartPassthrough, setSmartPassthrough] = useState<boolean>(() => {
    try {
      const v = appStorage.getItem("wavedrift.converter.smartPassthrough");
      return v !== null ? JSON.parse(v) : false;
    } catch {
      return false;
    }
  });
  const [smartSync, setSmartSync] = useState<boolean>(() => {
    try {
      const v = appStorage.getItem("wavedrift.converter.smartSync");
      return v !== null ? JSON.parse(v) : false;
    } catch {
      return false;
    }
  });

  // Presets state
  const [userPresets, setUserPresets] = useState<PresetItem[]>([]);
  const [selectedPresetId, setSelectedPresetId] = useState<string>("default");
  const [presetFilter, setPresetFilter] = useState<"all" | "mp3" | "lossless" | "aac_opus" | "user">("all");
  const [presetViewMode, setPresetViewMode] = useState<"grid" | "list">("grid");

  // Converting state
  const [progress, setProgress] = useState<ConverterProgressPayload | null>(null);
  const [lastFinishedDir, setLastFinishedDir] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const handleCloseOrCancel = useCallback(async () => {
    if (isConvertingMode && !progress?.completed && !progress?.cancelled) {
      const ok = await appDialog.confirm({
        title: tr("Остановить конвертацию"),
        message: tr("Остановить конвертацию?"),
        confirmLabel: tr("Остановить"),
        tone: "danger",
      });
      if (ok) {
        converter.cancel();
        setIsConvertingMode(false);
        onClose();
      }
    } else {
      setIsConvertingMode(false);
      onClose();
    }
  }, [isConvertingMode, progress?.completed, progress?.cancelled, onClose]);

  const updateExportDspChain = useCallback((next: DspItemConfig[]) => {
    setExportDspChain(next);
    try {
      appStorage.setItem(CONVERTER_DSP_STORAGE_KEY, JSON.stringify(next));
    } catch {
      /* ignore */
    }
  }, []);

  const updateApplyDsp = useCallback((val: boolean) => {
    setApplyDsp(val);
    try {
      appStorage.setItem(CONVERTER_APPLY_DSP_KEY, JSON.stringify(val));
    } catch {
      /* ignore */
    }
  }, []);

  const handleImportFromPlayer = useCallback(() => {
    const fromPlayer = JSON.parse(JSON.stringify(dspChain));
    updateExportDspChain(fromPlayer);
  }, [dspChain, updateExportDspChain]);

  const handleClearDsp = useCallback(async () => {
    if (exportDspChain.length === 0) return;
    const ok = await appDialog.confirm({
      title: tr("Очистить DSP"),
      message: tr("Очистить цепочку DSP для конвертации?"),
      confirmLabel: tr("Очистить"),
      tone: "danger",
    });
    if (ok) {
      updateExportDspChain([]);
      setConfiguringDsp(null);
    }
  }, [exportDspChain.length, updateExportDspChain]);

  const handleToggleDsp = useCallback((id: string) => {
    setExportDspChain((prev) => {
      const next = prev.map((i) => (i.id === id ? { ...i, enabled: !i.enabled } : i));
      try {
        appStorage.setItem(CONVERTER_DSP_STORAGE_KEY, JSON.stringify(next));
      } catch {}
      return next;
    });
  }, []);

  const handleMoveUp = useCallback((idx: number) => {
    if (idx <= 0) return;
    setExportDspChain((prev) => {
      const next = [...prev];
      const item = next.splice(idx, 1)[0];
      next.splice(idx - 1, 0, item);
      try {
        appStorage.setItem(CONVERTER_DSP_STORAGE_KEY, JSON.stringify(next));
      } catch {}
      return next;
    });
  }, []);

  const handleMoveDown = useCallback((idx: number) => {
    setExportDspChain((prev) => {
      if (idx >= prev.length - 1) return prev;
      const next = [...prev];
      const item = next.splice(idx, 1)[0];
      next.splice(idx + 1, 0, item);
      try {
        appStorage.setItem(CONVERTER_DSP_STORAGE_KEY, JSON.stringify(next));
      } catch {}
      return next;
    });
  }, []);

  const handleRemoveDsp = useCallback((id: string) => {
    setExportDspChain((prev) => {
      const next = prev.filter((i) => i.id !== id);
      try {
        appStorage.setItem(CONVERTER_DSP_STORAGE_KEY, JSON.stringify(next));
      } catch {}
      return next;
    });
    setConfiguringDsp((prev) => (prev?.id === id ? null : prev));
  }, []);

  const handleAddDsp = useCallback((def: AvailableDspDef) => {
    const inst = createDspInstance(def);
    setExportDspChain((prev) => {
      const next = [...prev, inst];
      try {
        appStorage.setItem(CONVERTER_DSP_STORAGE_KEY, JSON.stringify(next));
      } catch {}
      return next;
    });
    setShowAddDspPicker(false);
  }, []);

  const handleUpdateParams = useCallback((id: string, patch: Record<string, any>) => {
    setExportDspChain((prev) => {
      const next = prev.map((i) => (i.id === id ? { ...i, params: { ...i.params, ...patch } } : i));
      try {
        appStorage.setItem(CONVERTER_DSP_STORAGE_KEY, JSON.stringify(next));
      } catch {}
      return next;
    });
    setConfiguringDsp((prev) => (prev && prev.id === id ? { ...prev, params: { ...prev.params, ...patch } } : prev));
  }, []);

  // Trigger real VST scan for converter
  const performVstScan = useCallback(async (customPaths?: string[]) => {
    setScanningVst(true);
    try {
      const paths = customPaths ?? vstSearchPaths ?? [];
      const raw = await vstApi.scanPlugins(paths);
      setScannedPlugins(Array.isArray(raw) ? raw : []);
    } catch (err) {
      console.warn("Converter VST scan error:", err);
    } finally {
      setScanningVst(false);
    }
  }, [vstSearchPaths]);

  // Initial VST scan & fresh catalog prefs when modal is opened
  useEffect(() => {
    if (!open) return;
    setCatalogPrefs(loadDspCatalogPrefs());
    performVstScan();
  }, [open, performVstScan]);

  // Auto-heal stale/moved VST paths in converter chain once scan results arrive
  useEffect(() => {
    if (!open || scannedPlugins.length === 0) return;
    setExportDspChain((prev) => {
      let changed = false;
      const healed = prev.map((item) => {
        const next = healVstItemFromScanned(item, scannedPlugins);
        if (next !== item) changed = true;
        return next;
      });
      if (!changed) return prev;
      try {
        appStorage.setItem(CONVERTER_DSP_STORAGE_KEY, JSON.stringify(healed));
      } catch {}
      setConfiguringDsp((cfg) => (cfg ? healVstItemFromScanned(cfg, scannedPlugins) : cfg));
      return healed;
    });
  }, [open, scannedPlugins]);

  // Listen for background VST state chunks saved
  useEffect(() => {
    if (!open) return;
    const unlistenPromise = listen<VstStateChangedPayload>("vst:state_changed", (event) => {
      const { instance_id, state_base64 } = event.payload;
      if (!state_base64) return;
      handleUpdateParams(instance_id, { stateBase64: state_base64 });
    });

    return () => {
      unlistenPromise.then((unlisten) => unlisten());
    };
  }, [open, handleUpdateParams]);

  const handleOpenVstGui = async (dsp: DspItemConfig) => {
    const effective = healVstItemFromScanned(dsp, scannedPlugins);
    if (effective !== dsp) {
      handleUpdateParams(dsp.id, {
        dllPath: effective.params.dllPath,
        format: effective.params.format,
        is64bit: effective.params.is64bit,
      });
    }
    const dllPath = effective.params?.dllPath || effective.params?.path;
    if (!dllPath) {
      await appDialog.alert({
        title: tr("Путь не указан"),
        message: tr("Не указан путь к файлу плагина (DLL/VST3)!"),
        tone: "warning",
      });
      return;
    }
    setVstOpening(true);
    try {
      await vstApi.openEditor(
        effective.id,
        dllPath,
        effective.name,
        effective.params?.stateBase64
      );
      setVstSaveStatus(tr("Окно плагина открыто"));
      setTimeout(() => setVstSaveStatus(null), 4000);
    } catch (e) {
      await appDialog.alert({
        title: tr("Ошибка VST"),
        message: trf("Ошибка открытия окна VST: {0}", String(e)),
        tone: "error",
      });
    } finally {
      setVstOpening(false);
    }
  };

  const handlePickVstFile = async (dsp: DspItemConfig) => {
    try {
      const selected = await openDialog({
        multiple: false,
        title: tr("Выберите файл плагина (DLL / VST3)"),
        defaultPath: dsp.params?.dllPath || dsp.params?.path || undefined,
        filters: [{ name: "VST Plugins", extensions: ["dll", "vst3"] }],
      });
      if (selected && typeof selected === "string") {
        const isVst3 = selected.toLowerCase().endsWith(".vst3");
        handleUpdateParams(dsp.id, {
          dllPath: selected,
          format: isVst3 ? "VST3" : "VST2",
        });
      }
    } catch (e) {
      console.error("VST file picker error:", e);
    }
  };

  const handleSyncVstState = async (dsp: DspItemConfig) => {
    try {
      const state = await vstApi.getState(dsp.id);
      if (state) {
        handleUpdateParams(dsp.id, { stateBase64: state });
        setVstSaveStatus(trf("Настройки зафиксированы ({0} КБ)", ((state.length * 0.75) / 1024).toFixed(1)));
      } else {
        setVstSaveStatus(tr("Плагин использует настройки по умолчанию"));
      }
      setTimeout(() => setVstSaveStatus(null), 3500);
    } catch (e) {
      setVstSaveStatus(trf("Ошибка: {0}", String(e)));
    }
  };

  // Dynamically merge discovered VST plugins into available DSPs
  const combinedConverterDsps = useMemo(
    () => mergeDspCatalogWithScannedVst(AVAILABLE_DSPS, scannedPlugins, "vst"),
    [scannedPlugins]
  );

  const updateConverterCatalogPrefs = useCallback(
    (updater: (prev: DspCatalogPrefs) => DspCatalogPrefs) => {
      setCatalogPrefs((prev) => {
        const next = updater(prev);
        saveDspCatalogPrefs(next);
        return next;
      });
    },
    []
  );

  const toggleConverterPinKey = useCallback(
    (key: string) => {
      const k = key.toLowerCase();
      updateConverterCatalogPrefs((prev) => {
        const exists = prev.pinnedKeys.some((x) => x.toLowerCase() === k);
        return {
          ...prev,
          pinnedKeys: exists
            ? prev.pinnedKeys.filter((x) => x.toLowerCase() !== k)
            : [...prev.pinnedKeys, key],
        };
      });
    },
    [updateConverterCatalogPrefs]
  );

  const toggleConverterHideKey = useCallback(
    (key: string) => {
      const k = key.toLowerCase();
      updateConverterCatalogPrefs((prev) => {
        const exists = prev.hiddenKeys.some((x) => x.toLowerCase() === k);
        return {
          ...prev,
          hiddenKeys: exists
            ? prev.hiddenKeys.filter((x) => x.toLowerCase() !== k)
            : [...prev.hiddenKeys, key],
        };
      });
    },
    [updateConverterCatalogPrefs]
  );

  const organizedConverterCatalog = useMemo(
    () =>
      filterAndOrganizeDspCatalog(combinedConverterDsps, catalogPrefs, {
        category: dspCategory,
        search: dspSearch,
        showHidden: showHiddenDsp,
        onlyPinned: onlyPinnedDsp,
      }),
    [combinedConverterDsps, catalogPrefs, dspCategory, dspSearch, showHiddenDsp, onlyPinnedDsp]
  );

  // Folder scan handlers
  const handleScanFolder = useCallback(async (dirPath: string) => {
    if (!dirPath) return;
    setScanningFolder(true);
    try {
      const res = await converter.scanFolder(dirPath);
      setFolderScan(res);
      setSourceFolder(dirPath);
      try {
        appStorage.setItem("wavedrift.converter.lastSourceFolder", dirPath);
      } catch {}
    } catch (err) {
      console.error("Folder scan failed:", err);
      await appDialog.alert({
        title: tr("Ошибка сканирования"),
        message: trf("Не удалось просканировать папку: {0}", String(err)),
        tone: "error",
      });
    } finally {
      setScanningFolder(false);
    }
  }, []);

  const handlePickSourceFolder = useCallback(async () => {
    try {
      const selected = await openDialog({
        directory: true,
        multiple: false,
        title: tr("Выберите папку для конвертации"),
        defaultPath: sourceFolder || undefined,
      });
      if (selected && typeof selected === "string") {
        await handleScanFolder(selected);
      }
    } catch (err) {
      console.error("Pick source folder error:", err);
    }
  }, [sourceFolder, handleScanFolder]);

  // Load deps and presets on open
  useEffect(() => {
    if (!open) {
      wasOpenRef.current = false;
      return;
    }
    if (wasOpenRef.current) return;
    wasOpenRef.current = true;

    setActiveTab("overview");
    setIsConvertingMode(false);
    setProgress(null);
    setErrorMessage(null);
    setConfiguringDsp(null);
    setShowAddDspPicker(false);
    setDspSearch("");
    setDspCategory("all");

    if (tracks.length > 0) {
      setSourceMode("tracks");
    } else {
      setSourceMode("folder");
    }

    try {
      const savedDsp = appStorage.getItem(CONVERTER_DSP_STORAGE_KEY);
      if (savedDsp) {
        setExportDspChain(JSON.parse(savedDsp));
      } else {
        setExportDspChain(JSON.parse(JSON.stringify(dspChain)));
      }
      const savedApply = appStorage.getItem(CONVERTER_APPLY_DSP_KEY);
      if (savedApply !== null) {
        setApplyDsp(JSON.parse(savedApply));
      } else {
        setApplyDsp(false);
      }
    } catch {
      setExportDspChain(JSON.parse(JSON.stringify(dspChain)));
      setApplyDsp(false);
    }

    converter.checkDependencies().then(setDeps).catch(console.error);

    try {
      const saved = appStorage.getItem(PRESETS_STORAGE_KEY);
      if (saved) {
        setUserPresets(JSON.parse(saved));
      }
      const last = appStorage.getItem(LAST_USED_STORAGE_KEY);
      if (last) {
        const parsed = JSON.parse(last);
        if (parsed.format) setFormat(parsed.format);
        if (parsed.destination) setDestination(parsed.destination);
        if (parsed.transferTags !== undefined) setTransferTags(parsed.transferTags);
        if (parsed.transferArt !== undefined) setTransferArt(parsed.transferArt);
        if (parsed.overwriteMode) setOverwriteMode(parsed.overwriteMode);
        setSelectedPresetId("last_used");
      }
    } catch {
      /* ignore */
    }
  }, [open, dspChain, tracks.length]);

  // Auto-scan saved folder if in folder mode and no scan result yet
  useEffect(() => {
    if (open && sourceMode === "folder" && sourceFolder && !folderScan && !scanningFolder) {
      handleScanFolder(sourceFolder);
    }
  }, [open, sourceMode, sourceFolder, folderScan, scanningFolder, handleScanFolder]);

  // Effective tracks list: either selected playlist tracks or scanned folder tracks
  const effectiveTracks = useMemo<(Track | ConvertTrackItem)[]>(() => {
    if (sourceMode === "folder") {
      return folderScan?.tracks ?? [];
    }
    return tracks;
  }, [sourceMode, folderScan, tracks]);

  // Listen to converter progress
  useEffect(() => {
    if (!open) return;
    const unlisten = listen<ConverterProgressPayload>("converter:progress", (e) => {
      setProgress(e.payload);
      if (e.payload.output_path) {
        const parts = e.payload.output_path.split(/[/\\]/);
        parts.pop();
        setLastFinishedDir(parts.join("\\"));
      }
    });
    return () => {
      unlisten.then((u) => u());
    };
  }, [open]);

  // Escape key handling
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && open && !e.defaultPrevented) {
        if (minimized) return;
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        if (configuringDsp) {
          setConfiguringDsp(null);
        } else if (showAddDspPicker) {
          setShowAddDspPicker(false);
        } else if (isConvertingMode) {
          if (!progress?.completed && !progress?.cancelled) {
            onMinimizeChange?.(true);
          } else {
            setIsConvertingMode(false);
            onClose();
          }
        } else if (activeTab !== "overview") {
          setActiveTab("overview");
        } else {
          onClose();
        }
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [open, configuringDsp, showAddDspPicker, isConvertingMode, activeTab, onClose, minimized, progress?.completed, progress?.cancelled, onMinimizeChange]);

  const allPresets = useMemo(() => {
    const lastUsedItem: PresetItem = {
      id: "last_used",
      name: tr("[последний использованный]"),
      format,
      destination,
      transferTags,
      transferArt,
      overwriteMode,
      isBuiltIn: true,
    };
    return [lastUsedItem, ...BUILTIN_PRESETS, ...userPresets];
  }, [format, destination, transferTags, transferArt, overwriteMode, userPresets]);

  const filteredPresets = useMemo(() => {
    return allPresets.filter((p) => {
      if (presetFilter === "all") return true;
      if (presetFilter === "mp3") return p.format.codec === "mp3";
      if (presetFilter === "lossless") return p.format.codec === "flac" || p.format.codec === "wav" || p.format.codec === "alac";
      if (presetFilter === "aac_opus") return p.format.codec === "aac" || p.format.codec === "opus" || p.format.codec === "vorbis";
      if (presetFilter === "user") return !p.isBuiltIn;
      return true;
    });
  }, [allPresets, presetFilter]);

  const applyPreset = useCallback((preset: PresetItem) => {
    setFormat(preset.format);
    setDestination(preset.destination);
    setTransferTags(preset.transferTags);
    setTransferArt(preset.transferArt);
    setOverwriteMode((preset.overwriteMode as "overwrite" | "rename" | "skip") || "rename");
    setSelectedPresetId(preset.id);
  }, []);

  const saveCurrentAsPreset = useCallback(async () => {
    const name = await appDialog.prompt({
      title: tr("Новый пресет конвертации"),
      message: tr("Введите название нового пресета:"),
      defaultValue: trf("Мой пресет ({0})", format.codec.toUpperCase()),
      confirmLabel: tr("Сохранить"),
    });
    if (!name || !name.trim()) return;
    const newPreset: PresetItem = {
      id: "user_" + Date.now(),
      name: name.trim(),
      format,
      destination,
      transferTags,
      transferArt,
      overwriteMode,
    };
    const next = [...userPresets, newPreset];
    setUserPresets(next);
    setSelectedPresetId(newPreset.id);
    try {
      appStorage.setItem(PRESETS_STORAGE_KEY, JSON.stringify(next));
    } catch {
      /* ignore */
    }
  }, [format, destination, transferTags, transferArt, overwriteMode, userPresets]);

  const deleteSelectedPreset = useCallback(async () => {
    const preset = userPresets.find((p) => p.id === selectedPresetId);
    if (!preset) return;
    const ok = await appDialog.confirm({
      title: tr("Удалить пресет"),
      message: trf("Удалить пресет «{0}»?", preset.name),
      confirmLabel: tr("Удалить"),
      tone: "danger",
    });
    if (!ok) return;
    const next = userPresets.filter((p) => p.id !== selectedPresetId);
    setUserPresets(next);
    setSelectedPresetId("default");
    try {
      appStorage.setItem(PRESETS_STORAGE_KEY, JSON.stringify(next));
    } catch {
      /* ignore */
    }
  }, [selectedPresetId, userPresets]);

  // Live preview of output filename for first track
  const filenamePreview = useMemo(() => {
    const list = effectiveTracks;
    if (list.length === 0) return "—";
    const t = list[0];
    const artist = t.artist || tr("Неизвестный артист");
    const album = t.album || tr("Неизвестный альбом");
    const title = t.title || tr("Трек");
    const effectiveNo = getEffectiveTrackNo(t);
    const trackNo = effectiveNo ? String(effectiveNo).padStart(2, "0") : "01";
    let res = destination.pattern;
    res = res.replace(/%artist%/g, artist);
    res = res.replace(/%album_artist%/g, t.album_artist || artist);
    res = res.replace(/%album%/g, album);
    res = res.replace(/%title%/g, title);
    res = res.replace(/%track%/g, trackNo);
    res = res.replace(/%tracknumber%/g, trackNo);
    res = res.replace(/%year%/g, t.year ? String(t.year) : "");
    res = res.replace(/%genre%/g, t.genre || "");
    res = res.replace(/%filename%/g, title);
    const ext = format.codec === "vorbis" ? "ogg" : format.codec === "aac" || format.codec === "alac" ? "m4a" : format.codec;
    return `${res}.${ext}`;
  }, [effectiveTracks, destination.pattern, format.codec]);

  // Live mirroring and target path sample
  const samplePaths = useMemo(() => {
    const sampleTrackPath =
      (sourceMode === "folder" ? folderScan?.tracks[0]?.path : tracks[0]?.path) ||
      "D:\\Music\\Collection\\Subfolder\\01.flac";
    const ext =
      format.codec === "vorbis"
        ? "ogg"
        : format.codec === "aac" || format.codec === "alac"
        ? "m4a"
        : format.codec;

    const targetDir =
      destination.mode === "custom_dir" && destination.custom_path
        ? destination.custom_path
        : "E:\\Music\\Converted";

    if (sourceMode === "folder" && sourceFolder && preserveStructure) {
      const normSrcRoot = sourceFolder.replace(/\//g, "\\").replace(/\\+$/, "");
      const rootName = normSrcRoot.split("\\").pop() || "Folder";

      const normTarget = targetDir.replace(/\//g, "\\").replace(/\\+$/, "");
      let base = normTarget;
      if (includeRootFolder && !normTarget.toLowerCase().endsWith(`\\${rootName.toLowerCase()}`)) {
        base = `${normTarget}\\${rootName}`;
      }

      const normSample = sampleTrackPath.replace(/\//g, "\\");
      let relDir = "";
      if (normSample.toLowerCase().startsWith(normSrcRoot.toLowerCase())) {
        const remainder = normSample.slice(normSrcRoot.length).replace(/^\\+/, "");
        const parts = remainder.split("\\");
        parts.pop(); // remove filename
        relDir = parts.join("\\");
      } else {
        relDir = "Subfolder";
      }

      const sampleFileBase = filenamePreview !== "—" ? filenamePreview.replace(/\.[^.]+$/, "") : "01. Title";
      const sampleDst = `${base}${relDir ? `\\${relDir}` : ""}\\${sampleFileBase}.${ext}`;
      return {
        src: sampleTrackPath,
        dst: sampleDst,
        rootName,
      };
    }

    const sampleFile = filenamePreview !== "—" ? filenamePreview : `01. Title.${ext}`;
    return {
      src: sampleTrackPath,
      dst: `${targetDir}\\${sampleFile}`,
      rootName: sourceFolder ? sourceFolder.split(/[/\\]/).pop() || "" : "",
    };
  }, [
    sourceMode,
    folderScan,
    tracks,
    format.codec,
    destination,
    sourceFolder,
    preserveStructure,
    includeRootFolder,
    filenamePreview,
  ]);

  // Start conversion
  const handleStartConvert = async () => {
    if (effectiveTracks.length === 0) return;

    let effectiveCustomPath = destination.custom_path;
    let effectiveMode = destination.mode;

    if (sourceMode === "folder" && effectiveMode === "source_dir") {
      effectiveMode = "custom_dir";
    }

    if (effectiveMode === "ask_every_time" || (effectiveMode === "custom_dir" && !effectiveCustomPath)) {
      try {
        const selected = await openDialog({
          directory: true,
          multiple: false,
          title: tr("Выберите папку для сохранения конвертированных файлов"),
          defaultPath: destination.custom_path || undefined,
        });
        if (!selected || typeof selected !== "string") {
          return;
        }
        effectiveCustomPath = selected;
        effectiveMode = "custom_dir";
        setDestination((prev) => ({ ...prev, mode: "custom_dir", custom_path: selected }));
      } catch (e) {
        console.error("Folder picker error:", e);
        return;
      }
    }

    const effectiveDestination: DestinationConfig = {
      ...destination,
      mode: effectiveMode === "ask_every_time" ? "custom_dir" : effectiveMode,
      custom_path: effectiveCustomPath,
      preserve_folder_structure: sourceMode === "folder" ? preserveStructure : false,
      source_root_path: sourceMode === "folder" ? (sourceFolder || undefined) : undefined,
      include_root_folder: sourceMode === "folder" ? includeRootFolder : false,
      copy_additional_files: sourceMode === "folder" ? copyAdditionalFiles : false,
      smart_passthrough: smartPassthrough,
    };

    const finalOverwriteMode = smartSync ? "skip" : overwriteMode;

    try {
      appStorage.setItem(
        LAST_USED_STORAGE_KEY,
        JSON.stringify({
          format,
          destination: effectiveDestination,
          transferTags,
          transferArt,
          overwriteMode: finalOverwriteMode,
        }),
      );
    } catch {
      /* ignore */
    }

    setIsConvertingMode(true);
    setProgress({
      index: 0,
      total: effectiveTracks.length,
      current_track: effectiveTracks[0]?.title || "",
      output_path: "",
      percent: 0,
      status: tr("Подготовка..."),
      completed: false,
      cancelled: false,
    });
    setErrorMessage(null);

    const convertParams: ConvertParams = {
      tracks: effectiveTracks.map((t) => ({
        id: t.id,
        path: t.path,
        title: t.title,
        artist: t.artist || undefined,
        album_artist: t.album_artist || undefined,
        album: t.album || undefined,
        track_no: getEffectiveTrackNo(t) || undefined,
        year: t.year || undefined,
        genre: t.genre || undefined,
      })),
      format,
      destination: effectiveDestination,
      transfer_tags: transferTags,
      transfer_art: transferArt,
      overwrite_mode: finalOverwriteMode,
      apply_dsp: applyDsp,
      dsp_chain: exportDspChain,
    };

    try {
      await converter.start(convertParams);
    } catch (err) {
      setErrorMessage(formatError(err));
    }
  };

  const handlePickCustomFolder = async () => {
    try {
      const selected = await openDialog({
        directory: true,
        multiple: false,
        title: tr("Выберите папку для сохранения файлов"),
        defaultPath: destination.custom_path || undefined,
      });
      if (selected && typeof selected === "string") {
        setDestination((prev) => ({ ...prev, mode: "custom_dir", custom_path: selected }));
      }
    } catch (e) {
      console.error("Folder picker error:", e);
    }
  };

  const formatSummary = useMemo(() => {
    if (format.codec === "flac") {
      return trf("FLAC (уровень сжатия {0}, без потерь)", format.compression_level ?? 5);
    }
    if (format.codec === "wav") {
      return trf("WAV ({0}-bit PCM, без сжатия)", format.bit_depth || 16);
    }
    if (format.codec === "opus") {
      return `Opus (${format.bitrate || "128k"} VBR)`;
    }
    if (format.codec === "aac") {
      return `AAC (${format.bitrate || "256k"})`;
    }
    if (format.codec === "vorbis") {
      return `Ogg Vorbis (${format.bitrate || "q6"})`;
    }
    if (format.codec === "alac") {
      return tr("ALAC (Apple Lossless, без потерь)");
    }
    if (format.mode === "vbr") {
      return `MP3 (LAME VBR ${format.bitrate?.toUpperCase() || "V0"})`;
    }
    return `MP3 (LAME CBR ${format.bitrate || "320k"})`;
  }, [format]);

  const enabledDspItems = useMemo(() => exportDspChain.filter((i) => i.enabled), [exportDspChain]);

  if (!open) return null;

  // Render minimized floating chip if minimized
  if (minimized) {
    return (
      <div
        className="fixed bottom-4 right-4 z-[9999] flex flex-col rounded-2xl border-0 shadow-2xl bg-[var(--bg-canvas)] p-3.5 select-none w-88 backdrop-blur-md"
        onClick={() => onMinimizeChange?.(false)}
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <ConvertIcon className="w-4.5 h-4.5 text-[var(--cyan)] flex-none" />
            <span className="font-bold text-[13.5px] text-white truncate">
              {isConvertingMode ? (progress?.completed ? tr("Конвертация завершена") : tr("Конвертация...")) : tr("Аудио-конвертер")}
            </span>
          </div>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onMinimizeChange?.(false);
              }}
              title={tr("Развернуть")}
              aria-label={tr("Развернуть")}
              className="flex h-8 w-8 items-center justify-center rounded-xl text-white/70 hover:bg-white/10 hover:text-white transition-colors"
            >
              <svg className="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <polyline points="15 3 21 3 21 9" />
                <polyline points="9 21 3 21 3 15" />
                <line x1="21" y1="3" x2="14" y2="10" />
                <line x1="3" y1="21" x2="10" y2="14" />
              </svg>
            </button>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                handleCloseOrCancel();
              }}
              title={isConvertingMode && !progress?.completed && !progress?.cancelled ? tr("Остановить и закрыть") : tr("Закрыть")}
              aria-label={tr("Закрыть")}
              className="flex h-8 w-8 items-center justify-center rounded-xl text-white/70 hover:bg-white/10 hover:text-white transition-colors"
            >
              <CloseIcon className="w-4 h-4" />
            </button>
          </div>
        </div>

        {isConvertingMode && !progress?.completed && !progress?.cancelled && (
          <div className="mt-3 space-y-2">
            <div className="h-2 w-full overflow-hidden rounded-full bg-[var(--bg-well)] border-0 shadow-inner">
              <div
                className="h-full rounded-full bg-[var(--accent)] transition-all duration-200"
                style={{ width: `${Math.max(2, Math.min(100, progress?.percent || 0))}%` }}
              />
            </div>
            <div className="flex items-center justify-between text-[12.5px] text-white/75 gap-2 font-medium">
              <span className="truncate" title={progress?.current_track || progress?.status || ""}>
                {progress?.current_track || progress?.status || tr("Обработка...")}
              </span>
              <span className="flex-none font-mono text-[12.5px] text-cyan-300 font-bold">
                {format.codec.toUpperCase()}
              </span>
            </div>
          </div>
        )}

        {errorMessage && (
          <div className="mt-2.5 rounded-xl border-0 shadow-sm bg-red-500/15 p-2.5 text-[12.5px] text-red-200 truncate" title={errorMessage}>
            {errorMessage}
          </div>
        )}

        {progress?.completed && (
          <div className="mt-3 space-y-2.5">
            <div className="text-[13px] text-white/80">
              {tr("Успешно обработано:")} <strong className="text-white tabular-nums font-bold">{progress.total}</strong> {tr("треков (")}{format.codec.toUpperCase()})
            </div>
            <div className="flex items-center gap-2">
              {(lastFinishedDir || progress?.output_path) && (
                <button
                  type="button"
                  onClick={async (e) => {
                    e.stopPropagation();
                    const target = progress?.output_path || lastFinishedDir;
                    if (!target) return;
                    try {
                      await system.revealPath(target);
                    } catch (err) {
                      console.error("Failed to reveal output path:", err);
                    }
                  }}
                  className="flex flex-1 items-center justify-center gap-1.5 rounded-xl border-0 bg-[var(--bg-surface)] px-3.5 py-2 text-[13px] text-white hover:bg-white/10 transition-colors shadow-sm font-semibold cursor-pointer"
                >
                  <FolderOpenIcon className="w-4 h-4 flex-none text-[var(--cyan)]" />
                  <span>{tr("Открыть папку")}</span>
                </button>
              )}
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onClose();
                }}
                className="rounded-xl bg-[var(--cyan)] px-4 py-2 text-[13px] font-bold text-black hover:brightness-110 shadow-sm transition-all cursor-pointer"
              >
                {tr("Готово")}
              </button>
            </div>
          </div>
        )}

        {progress?.cancelled && (
          <div className="mt-3 flex items-center justify-between text-[13px]">
            <span className="text-amber-400 font-semibold">{tr("Остановлено")}</span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onMinimizeChange?.(false);
                  setIsConvertingMode(false);
                  setActiveTab("overview");
                }}
                className="rounded-xl px-3 py-1.5 text-[12.5px] text-white bg-white/10 hover:bg-white/20 border-0 shadow-sm cursor-pointer"
              >
                {tr("К настройкам")}
              </button>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onClose();
                }}
                className="rounded-xl px-3 py-1.5 text-[12.5px] text-white bg-white/10 hover:bg-white/20 border-0 shadow-sm cursor-pointer"
              >
                {tr("Закрыть")}
              </button>
            </div>
          </div>
        )}

        {!isConvertingMode && (
          <div className="mt-3 flex items-center justify-between text-[12.5px] text-white/75">
            <span className="truncate max-w-[220px]">
              {sourceMode === "folder"
                ? trf("Каталог: {0} треков", effectiveTracks.length)
                : trf("Выбрано: {0} треков", tracks.length)}
            </span>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onMinimizeChange?.(false);
              }}
              className="rounded-xl bg-[var(--cyan)] px-3.5 py-1.5 text-[12.5px] font-bold text-black hover:brightness-110 flex-none shadow-sm cursor-pointer"
            >
              {tr("Развернуть")}
            </button>
          </div>
        )}
      </div>
    );
  }

  return (
    <div
      className="settings-modal-backdrop"
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          if (isConvertingMode && !progress?.completed && !progress?.cancelled) {
            onMinimizeChange?.(true);
          } else {
            onClose();
          }
        }
      }}
    >
      <div
        data-modal="converter"
        className={`settings-modal-window ${isConvertingMode ? "!w-[560px] !max-w-[95vw] !h-auto !min-h-0" : ""}`}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Modal Header */}
        <div className="settings-modal-header select-none">
          <div className="settings-modal-title">
            <ConvertIcon className="h-4.5 w-4.5 flex-none text-[var(--accent)]" />
            <span>{tr("Аудио-конвертер")}</span>
            <span className="settings-modal-title-sub">Wavedrift Audio Transcoder</span>
            {sourceMode === "folder" ? (
              <span className="font-mono text-[12.5px] text-cyan-300 font-bold flex items-center gap-1.5 ml-2 px-3 py-1 rounded-full bg-cyan-500/15 border-0 shadow-sm">
                {tr("Каталог:")} {folderScan ? trf("{0} файлов", folderScan.tracks.length) : scanningFolder ? tr("Сканирование…") : tr("Папка")}
              </span>
            ) : (
              <span className="font-mono text-[12.5px] text-cyan-300 font-bold flex items-center gap-1.5 ml-2 px-3 py-1 rounded-full bg-cyan-500/15 border-0 shadow-sm">
                {tr("Выбрано:")} {tracks.length} {tr("треков")}
              </span>
            )}
          </div>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => onMinimizeChange?.(true)}
              title={tr("Свернуть окно")}
              aria-label={tr("Свернуть окно")}
              className="settings-modal-close-btn"
            >
              <MinusIcon className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={handleCloseOrCancel}
              title={tr("Закрыть")}
              aria-label={tr("Закрыть")}
              className="settings-modal-close-btn"
            >
              <CloseIcon className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Modal Body: Either Converting Progress or Tabbed Studio Layout */}
        {isConvertingMode ? (
          <div className="flex flex-1 flex-col p-8 items-center justify-center overflow-y-auto">
            <div className="w-full max-w-lg space-y-6 text-center">
              {progress?.completed ? (
                <div className="space-y-4 animate-in fade-in zoom-in duration-300">
                  <div className="mx-auto flex h-16 w-16 items-center justify-center rounded-full bg-emerald-500/20 text-emerald-400 border-0 shadow-lg">
                    <CheckIcon className="w-8 h-8" />
                  </div>
                  <div>
                    <h3 className="text-xl font-bold text-white">{tr("Конвертация завершена!")}</h3>
                    <p className="text-[14px] text-white/75 mt-1">
                      {tr("Успешно обработано аудиофайлов:")} <strong className="text-white font-mono">{progress.total}</strong> ({format.codec.toUpperCase()})
                    </p>
                  </div>

                  <div className="flex justify-center gap-3 pt-3">
                    {(lastFinishedDir || progress?.output_path) && (
                      <button
                        type="button"
                        onClick={async () => {
                          const target = progress?.output_path || lastFinishedDir;
                          if (!target) return;
                          try {
                            await system.revealPath(target);
                          } catch (e) {
                            console.error("Failed to reveal output path:", e);
                          }
                        }}
                        className="rounded-xl border-0 shadow-sm bg-[var(--bg-surface)] hover:bg-white/10 px-5 py-2.5 text-[13.5px] font-semibold text-white transition-colors flex items-center gap-2 cursor-pointer"
                      >
                        <FolderOpenIcon className="w-4.5 h-4.5 flex-none text-[var(--cyan)]" />
                        <span>{tr("Открыть папку")}</span>
                      </button>
                    )}
                    <button
                      onClick={() => {
                        setIsConvertingMode(false);
                        onClose();
                      }}
                      className="settings-done-btn px-6 py-2.5 text-[13.5px] font-bold rounded-xl cursor-pointer"
                    >
                      {tr("Закрыть")}
                    </button>
                  </div>
                </div>
              ) : progress?.cancelled ? (
                <div className="space-y-4">
                  <div className="mx-auto flex h-16 w-16 items-center justify-center rounded-full bg-amber-500/20 text-amber-400 border-0 shadow-md">
                    <AlertTriangleIcon className="w-8 h-8" />
                  </div>
                  <div>
                    <h3 className="text-xl font-bold text-white">{tr("Конвертация остановлена")}</h3>
                    <p className="text-[14px] text-white/75 mt-1">{tr("Процесс был прерван пользователем")}</p>
                  </div>
                  <button
                    onClick={() => setIsConvertingMode(false)}
                    className="rounded-xl bg-[var(--bg-surface)] hover:bg-white/10 border-0 shadow-sm px-5 py-2.5 text-[13.5px] font-semibold text-white transition-colors cursor-pointer"
                  >
                    {tr("Вернуться к настройкам")}
                  </button>
                </div>
              ) : (
                <div className="space-y-5">
                  <div className="flex items-center justify-between text-[13.5px]">
                    <span className="font-semibold text-white truncate max-w-[360px] text-left">
                      {progress?.status || tr("Обработка аудиофайлов...")}
                    </span>
                    <span className="font-mono text-cyan-300 font-bold text-lg">
                      {progress ? Math.round(progress.percent) : 0}%
                    </span>
                  </div>

                  {/* Progress Bar */}
                  <div className="h-3 w-full overflow-hidden rounded-full bg-[var(--bg-well)] border-0 shadow-inner p-0.5">
                    <div
                      className="h-full rounded-full bg-[var(--accent)] transition-all duration-200"
                      style={{ width: `${Math.max(2, Math.min(100, progress?.percent || 0))}%` }}
                    />
                  </div>

                  <div className="flex items-center justify-between text-[13px] text-white/75">
                    <span>
                      {tr("Обработано:")} <strong className="text-white font-mono">{progress?.index || 0}</strong> {tr("из")}{" "}
                      <strong className="text-white font-mono">{progress?.total || effectiveTracks.length}</strong> {tr("треков")}
                    </span>
                    <span className="font-mono text-cyan-300 font-bold">{format.codec.toUpperCase()}</span>
                  </div>

                  {errorMessage && (
                    <div className="rounded-xl border-0 shadow-sm bg-red-500/15 p-3.5 text-left text-[13px] text-red-200">
                      {errorMessage}
                    </div>
                  )}

                  <div className="pt-2">
                    <button
                      onClick={() => converter.cancel()}
                      className="rounded-xl border-0 shadow-sm bg-red-500/15 hover:bg-red-500/25 px-6 py-2.5 text-[13.5px] font-bold text-red-300 transition-all cursor-pointer"
                    >
                      {tr("Прервать конвертацию")}
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>
        ) : (
          <div className="settings-modal-body">
            {/* Left Category Sidebar */}
            <nav className="settings-modal-sidebar select-none">
              {CONVERTER_TABS.map((tab) => {
                const Icon = tab.icon;
                const isActive = activeTab === tab.key;
                return (
                  <button
                    key={tab.key}
                    type="button"
                    onClick={() => setActiveTab(tab.key)}
                    className={`settings-nav-btn ${isActive ? "active" : ""}`}
                  >
                    <Icon className="nav-svg-icon h-4 w-4 flex-none" />
                    <span className="truncate">{tr(tab.label)}</span>
                  </button>
                );
              })}
            </nav>

            {/* Right Tab Content Pane */}
            <div className="settings-modal-content [scrollbar-gutter:stable] text-[13.5px] text-[var(--text-primary)]">
              {/* 1. ОБЗОР И ЗАПУСК */}
              {activeTab === "overview" && (
                <div className="space-y-5">
                  {/* Mode Switcher */}
                  <div className="flex flex-wrap items-center justify-between gap-3 pb-2 border-b border-white/5">
                    <div>
                      <h3 className="font-bold text-lg text-white tracking-tight">{tr("Параметры аудио-конвертера")}</h3>
                      <p className="text-[13.5px] text-white/75 mt-0.5 leading-normal">{tr("Конфигурация кодирования, путей и DSP-обработки")}</p>
                    </div>

                    <div className="studio-segmented-track w-auto p-1">
                      <button
                        type="button"
                        onClick={() => setSourceMode("tracks")}
                        className={`studio-segmented-item gap-2 px-4 py-2 text-[13px] font-semibold ${
                          sourceMode === "tracks" ? "active" : ""
                        }`}
                      >
                        <MusicIcon className="w-4 h-4 flex-none" />
                        <span>{tr("Выбранные треки (")}{tracks.length})</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setSourceMode("folder");
                          if (!sourceFolder) handlePickSourceFolder();
                        }}
                        className={`studio-segmented-item gap-2 px-4 py-2 text-[13px] font-semibold ${
                          sourceMode === "folder" ? "active" : ""
                        }`}
                      >
                        <FolderIcon className="w-4 h-4 flex-none" />
                        <span>{tr("Каталог (папка целиком)")}</span>
                      </button>
                    </div>
                  </div>

                  {/* Catalog Source Folder Card (only when in folder mode) */}
                  {sourceMode === "folder" && (
                    <div className="settings-group-card space-y-4">
                      <div className="flex items-center justify-between">
                        <div className="flex items-center gap-3">
                          <div className="w-10 h-10 rounded-xl bg-[var(--cyan)]/15 text-[var(--cyan)] flex items-center justify-center flex-none">
                            <FolderIcon className="w-5 h-5 text-[var(--cyan)] flex-none" />
                          </div>
                          <div>
                            <div className="settings-group-card-title">{tr("Исходный каталог для конвертации")}</div>
                            <div className="text-[13px] text-white/75 mt-0.5">{tr("Рекурсивный поиск аудиофайлов и подпапок")}</div>
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={handlePickSourceFolder}
                          disabled={scanningFolder}
                          className="h-9 rounded-xl bg-[var(--cyan)] px-4 text-[13px] font-bold text-black hover:brightness-110 shadow-sm transition-all flex items-center gap-2 disabled:opacity-50 cursor-pointer"
                        >
                          <FolderOpenIcon className="w-4 h-4 flex-none" />
                          <span>{sourceFolder ? tr("Сменить папку…") : tr("Выбрать папку…")}</span>
                        </button>
                      </div>

                      {/* Folder path display / Empty state */}
                      {sourceFolder ? (
                        <div className="flex items-center gap-3 rounded-2xl bg-[var(--bg-well)] px-4.5 py-3.5 border-0">
                          <FolderIcon className="w-5 h-5 text-[var(--cyan)] flex-none" />
                          <div className="flex-1 min-w-0">
                            <span className="font-mono text-[13px] text-white truncate block font-medium" title={sourceFolder}>
                              {sourceFolder}
                            </span>
                          </div>
                          {scanningFolder && (
                            <div className="flex items-center gap-2 text-[12.5px] font-bold text-cyan-300 flex-none animate-pulse">
                              <ActionSpinner className="h-4 w-4 flex-none text-[var(--cyan)]" />
                              <span>{tr("Сканирование…")}</span>
                            </div>
                          )}
                        </div>
                      ) : (
                        <div
                          onClick={handlePickSourceFolder}
                          className="flex flex-col items-center justify-center p-8 rounded-2xl bg-[var(--bg-well)] hover:bg-[var(--bg-surface-elevated)] transition-all cursor-pointer group text-center space-y-3 select-none border-0 shadow-sm"
                        >
                          <div className="w-14 h-14 rounded-2xl bg-[var(--cyan)]/15 text-[var(--cyan)] flex items-center justify-center group-hover:scale-105 transition-transform shadow-md">
                            <FolderOpenIcon className="w-7 h-7" />
                          </div>
                          <div>
                            <div className="text-[15.5px] font-bold text-white group-hover:text-[var(--cyan)] transition-colors">
                              {tr("Выберите папку с аудиофайлами")}
                            </div>
                            <div className="text-[13px] text-white/75 mt-1 leading-normal max-w-md mx-auto">
                              {tr("Нажмите для выбора папки с альбомами, дискографиями или отдельными треками")}
                            </div>
                          </div>
                        </div>
                      )}

                      {/* Folder scan statistics badges */}
                      {folderScan && !scanningFolder && (
                        <div className="flex flex-wrap items-center gap-2.5 pt-1 text-[13px]">
                          <span className="inline-flex items-center gap-2 rounded-xl bg-emerald-500/15 px-3.5 py-1.5 text-emerald-300 font-semibold border-0 shadow-sm">
                            <MusicIcon className="w-4 h-4 flex-none" />
                            <span><strong>{folderScan.tracks.length}</strong> {tr("аудиофайлов")}</span>
                          </span>
                          <span className="inline-flex items-center gap-2 rounded-xl bg-cyan-500/15 px-3.5 py-1.5 text-cyan-300 font-semibold border-0 shadow-sm">
                            <FolderIcon className="w-4 h-4 flex-none" />
                            <span><strong>{folderScan.total_subfolders}</strong> {tr("подкаталогов")}</span>
                          </span>
                          {folderScan.additional_files_count > 0 && (
                            <span className="inline-flex items-center gap-2 rounded-xl bg-indigo-500/15 px-3.5 py-1.5 text-indigo-300 font-semibold border-0 shadow-sm">
                              <FileTextIcon className="w-4 h-4 flex-none" />
                              <span><strong>{folderScan.additional_files_count}</strong> {tr("сопутствующих файлов (.cue, .txt, обложки)")}</span>
                            </span>
                          )}
                        </div>
                      )}
                    </div>
                  )}

                  {/* Empty tracks warning when in tracks mode */}
                  {sourceMode === "tracks" && tracks.length === 0 && (
                    <div className="rounded-2xl border-0 shadow-sm bg-amber-500/15 p-4 text-[13px] text-amber-200 flex items-center justify-between gap-3">
                      <div className="flex items-center gap-3">
                        <AlertTriangleIcon className="w-5 h-5 text-amber-400 flex-none" />
                        <span>{tr("В плейлисте не выбраны треки. Вы можете переключиться в режим «Каталог (папка целиком)».")}</span>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          setSourceMode("folder");
                          if (!sourceFolder) handlePickSourceFolder();
                        }}
                        className="h-9 px-4 rounded-xl bg-amber-500/25 hover:bg-amber-500/35 text-[13px] font-bold text-amber-100 border-0 shadow-sm flex items-center gap-1.5 cursor-pointer whitespace-nowrap flex-none"
                      >
                        <span>{tr("Режим каталога")}</span>
                        <svg className="w-3.5 h-3.5 flex-none" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><polyline points="9 18 15 12 9 6" /></svg>
                      </button>
                    </div>
                  )}

                  {/* 4 Balanced Summary Cards in Bento 2x2 Grid */}
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    {/* Card 1: Output format */}
                    <div
                      onClick={() => setActiveTab("format")}
                      className="settings-group-card group border-0 shadow-sm hover:bg-[var(--bg-surface-elevated)] transition-all flex flex-col justify-between cursor-pointer"
                    >
                      <div>
                        <div className="flex items-center justify-between mb-2">
                          <div className="settings-group-card-title group-hover:text-[var(--cyan)] transition-colors">
                            {tr("Формат вывода")}
                          </div>
                          <span className="text-[12.5px] font-mono px-3.5 py-1 rounded-lg bg-cyan-500/20 text-cyan-300 font-bold border-0 shadow-sm">
                            {format.codec.toUpperCase()}
                          </span>
                        </div>
                        <div className="text-[14.5px] font-bold text-white mt-1">
                          {formatSummary}
                        </div>
                        <div className="text-[13px] text-white/75 mt-1.5 leading-relaxed">
                          {tr("Кодек (MP3, FLAC, WAV, Opus, AAC), разрядность и качество сжатия.")}
                        </div>
                      </div>
                      <div className="mt-4 inline-flex items-center gap-2 text-[13px] font-bold text-[var(--cyan)] group-hover:underline">
                        <span>{tr("Настроить формат…")}</span>
                        <svg className="w-3.5 h-3.5 flex-none" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><polyline points="9 18 15 12 9 6" /></svg>
                      </div>
                    </div>

                    {/* Card 2: Destination */}
                    <div
                      onClick={() => setActiveTab("destination")}
                      className="settings-group-card group border-0 shadow-sm hover:bg-[var(--bg-surface-elevated)] transition-all flex flex-col justify-between cursor-pointer"
                    >
                      <div>
                        <div className="flex items-center justify-between mb-2">
                          <div className="settings-group-card-title group-hover:text-[var(--cyan)] transition-colors">
                            {tr("Папка назначения")}
                          </div>
                          <span className="text-[12.5px] font-bold px-3.5 py-1 rounded-lg bg-white/10 text-white/90 border-0 shadow-sm">
                            {destination.mode === "source_dir"
                              ? tr("Рядом с исходным")
                              : destination.mode === "ask_every_time"
                              ? tr("Спрашивать")
                              : tr("Указанная папка")}
                          </span>
                        </div>
                        <div className="text-[14.5px] font-bold text-white mt-1 truncate" title={destination.custom_path || tr("Папка назначения")}>
                          {destination.mode === "source_dir"
                            ? tr("В каталоге с исходными файлами")
                            : destination.custom_path || tr("Папка не выбрана")}
                        </div>
                        <div className="text-[13px] text-white/75 mt-1.5 leading-relaxed">
                          {sourceMode === "folder"
                            ? trf("Структура подпапок: {0}", preserveStructure ? tr("сохраняется") : tr("в один каталог"))
                            : trf("Шаблон имени: {0}", destination.pattern)}
                        </div>
                      </div>
                      <div className="mt-4 inline-flex items-center gap-2 text-[13px] font-bold text-[var(--cyan)] group-hover:underline">
                        <span>{tr("Настроить пути…")}</span>
                        <svg className="w-3.5 h-3.5 flex-none" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><polyline points="9 18 15 12 9 6" /></svg>
                      </div>
                    </div>

                    {/* Card 3: Processing (DSP) */}
                    <div
                      onClick={() => setActiveTab("processing")}
                      className="settings-group-card group border-0 shadow-sm hover:bg-[var(--bg-surface-elevated)] transition-all flex flex-col justify-between cursor-pointer"
                    >
                      <div>
                        <div className="flex items-center justify-between mb-2">
                          <div className="settings-group-card-title group-hover:text-[var(--cyan)] transition-colors">
                            {tr("DSP обработка")}
                          </div>
                          <span className={`text-[12.5px] px-3.5 py-1 rounded-lg font-bold border-0 shadow-sm ${
                            applyDsp && enabledDspItems.length > 0
                              ? "bg-emerald-500/20 text-emerald-300"
                              : "bg-white/10 text-white/70"
                          }`}>
                            {applyDsp && enabledDspItems.length > 0 ? tr("С эффектами") : tr("Чистый звук")}
                          </span>
                        </div>
                        <div className="text-[14.5px] font-bold text-white mt-1">
                          {exportDspChain.length === 0
                            ? tr("Цепочка пуста (без эффектов)")
                            : trf("Стадий: {0} (активно: {1})", exportDspChain.length, enabledDspItems.length)}
                        </div>
                        <div className="text-[13px] text-white/75 mt-1.5 leading-relaxed">
                          {tr("Ресемплер, ReplayGain нормализация, эквалайзер и VST плагины.")}
                        </div>
                      </div>
                      <div className="mt-4 inline-flex items-center gap-2 text-[13px] font-bold text-[var(--cyan)] group-hover:underline">
                        <span>{tr("Настроить эффекты…")}</span>
                        <svg className="w-3.5 h-3.5 flex-none" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><polyline points="9 18 15 12 9 6" /></svg>
                      </div>
                    </div>

                    {/* Card 4: Other / Tags */}
                    <div
                      onClick={() => setActiveTab("other")}
                      className="settings-group-card group border-0 shadow-sm hover:bg-[var(--bg-surface-elevated)] transition-all flex flex-col justify-between cursor-pointer"
                    >
                      <div>
                        <div className="flex items-center justify-between mb-2">
                          <div className="settings-group-card-title group-hover:text-[var(--cyan)] transition-colors">
                            {tr("Теги и действия")}
                          </div>
                          <span className="text-[12.5px] font-bold px-3.5 py-1 rounded-lg bg-white/10 text-white/90 border-0 shadow-sm">
                            {overwriteMode === "overwrite" ? tr("Перезапись") : overwriteMode === "rename" ? tr("Переименование") : tr("Пропуск")}
                          </span>
                        </div>
                        <div className="text-[14.5px] font-bold text-white mt-1">
                          {transferTags ? tr("Перенос тегов и метаданных") : tr("Без переноса тегов")}
                          {transferArt ? tr(" + обложки") : ""}
                        </div>
                        <div className="text-[13px] text-white/75 mt-1.5 leading-relaxed">
                          {tr("Действия при коллизиях имен и открытие Проводника Windows.")}
                        </div>
                      </div>
                      <div className="mt-4 inline-flex items-center gap-2 text-[13px] font-bold text-[var(--cyan)] group-hover:underline">
                        <span>{tr("Настроить опции…")}</span>
                        <svg className="w-3.5 h-3.5 flex-none" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><polyline points="9 18 15 12 9 6" /></svg>
                      </div>
                    </div>
                  </div>

                  {/* System Codec Status Chip */}
                  <div className="flex items-center justify-between rounded-xl bg-[var(--bg-well)]/80 px-4.5 py-3 text-[13px] border-0">
                    <div className="flex items-center gap-2.5">
                      <div className={`h-2.5 w-2.5 rounded-full ${deps?.ffmpeg_available ? "bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.6)]" : "bg-rose-400"}`} />
                      <span className="text-white/80 font-medium">{tr("Движок кодирования:")}</span>
                      <span
                        className="inline-flex items-center gap-1.5 px-3 py-1 rounded-lg bg-white/10 font-mono text-[12.5px] font-semibold text-white cursor-help shadow-sm"
                        title={deps?.ffmpeg_path ? trf("Исполняемый файл: {0}\n{1}", deps.ffmpeg_path, deps.ffmpeg_version || "") : (deps?.ffmpeg_version || "FFmpeg")}
                      >
                        {deps?.ffmpeg_available ? (
                          <>
                            <span className="text-emerald-400 font-bold">●</span>
                            <span>{deps?.ffmpeg_version?.match(/\d+\.\d+(\.\d+)?/)?.[0] ? `FFmpeg ${deps.ffmpeg_version.match(/\d+\.\d+(\.\d+)?/)![0]}` : "FFmpeg"}</span>
                            <span className="text-white/70">•</span>
                            <span className="text-emerald-300 font-sans font-normal">{tr("Готов к работе")}</span>
                          </>
                        ) : (
                          <span className="text-rose-400">{tr("Не установлен")}</span>
                        )}
                      </span>
                    </div>
                    <span className="text-[12.5px] text-white/75 font-medium">
                      {deps?.ffmpeg_available ? tr("Аппаратное и программное кодирование") : tr("Требуется установка FFmpeg")}
                    </span>
                  </div>
                </div>
              )}

              {/* 2. ФОРМАТ ВЫВОДА */}
              {activeTab === "format" && (
                <div className="space-y-5">
                  <div className="pb-2 border-0">
                    <h3 className="font-bold text-lg text-white tracking-tight">{tr("Выбор формата вывода и параметров кодека")}</h3>
                    <p className="text-[13.5px] text-white/75 mt-0.5 leading-normal">
                      {tr("Выберите целевой контейнер и настройте качество сжатия аудио")}
                    </p>
                  </div>

                  {/* Formats Table */}
                  <div className="overflow-hidden rounded-2xl border-0 shadow-sm bg-[var(--bg-well)]">
                    <table className="w-full text-left text-[13px] border-collapse">
                      <thead>
                        <tr className="border-b border-white/5 bg-[var(--bg-surface)] text-[12px] uppercase tracking-wider text-white/80 font-bold">
                          <th className="py-3 px-4">{tr("Имя формата")}</th>
                          <th className="py-3 px-4">{tr("Средний битрейт")}</th>
                          <th className="py-3 px-4">{tr("Параметры")}</th>
                        </tr>
                      </thead>
                      <tbody>
                        {[
                          {
                            name: "MP3 (LAME) 320 kbps",
                            bitrate: "320 kbps",
                            settings: tr("320 kbps CBR (максимальное качество MP3)"),
                            cfg: { codec: "mp3", mode: "cbr", bitrate: "320k" },
                          },
                          {
                            name: "MP3 (LAME) V0",
                            bitrate: "~245 kbps",
                            settings: tr("VBR V0 (переменный битрейт высшего качества)"),
                            cfg: { codec: "mp3", mode: "vbr", bitrate: "v0" },
                          },
                          {
                            name: "MP3 (LAME) V2",
                            bitrate: "~190 kbps",
                            settings: tr("VBR V2 (оптимальный баланс качества/размера)"),
                            cfg: { codec: "mp3", mode: "vbr", bitrate: "v2" },
                          },
                          {
                            name: "FLAC",
                            bitrate: tr("Без потерь"),
                            settings: tr("Сжатие уровень 5 (стандарт lossless)"),
                            cfg: { codec: "flac", compression_level: 5 },
                          },
                          {
                            name: "WAV (16-bit)",
                            bitrate: "1411 kbps",
                            settings: tr("16-bit PCM (CD Quality, без сжатия)"),
                            cfg: { codec: "wav", bit_depth: 16 },
                          },
                          {
                            name: "WAV (24-bit)",
                            bitrate: "2304 kbps",
                            settings: tr("24-bit PCM (Studio Master, без сжатия)"),
                            cfg: { codec: "wav", bit_depth: 24 },
                          },
                          {
                            name: "Opus",
                            bitrate: "128 kbps",
                            settings: tr("128 kbps VBR (современный кодек высшей точности)"),
                            cfg: { codec: "opus", bitrate: "128k" },
                          },
                          {
                            name: "AAC (M4A)",
                            bitrate: "256 kbps",
                            settings: tr("256 kbps CBR (стандарт Apple Music)"),
                            cfg: { codec: "aac", bitrate: "256k" },
                          },
                          {
                            name: "Ogg Vorbis",
                            bitrate: "~192 kbps",
                            settings: tr("q6.0 (отличное качество Vorbis)"),
                            cfg: { codec: "vorbis", bitrate: "q6" },
                          },
                          {
                            name: "ALAC (Apple Lossless)",
                            bitrate: tr("Без потерь"),
                            settings: tr("Контейнер M4A, lossless сжатие Apple"),
                            cfg: { codec: "alac" },
                          },
                        ].map((f, i) => {
                          const isSelected =
                            format.codec === f.cfg.codec &&
                            (format.codec !== "mp3" || (format.mode === f.cfg.mode && format.bitrate === f.cfg.bitrate)) &&
                            (format.codec !== "wav" || format.bit_depth === f.cfg.bit_depth);
                          return (
                            <tr
                              key={i}
                              onClick={() => setFormat(f.cfg as OutputFormatConfig)}
                              className={`cursor-pointer border-b border-white/5 last:border-b-0 transition-colors ${
                                isSelected
                                  ? "bg-[color-mix(in_srgb,var(--accent)_20%,transparent)] text-white font-medium"
                                  : "hover:bg-white/5 text-[var(--text-primary)]"
                              }`}
                            >
                              <td className="py-3 px-4 font-bold text-white flex items-center gap-2.5 text-[13.5px]">
                                {isSelected && <CheckIcon className="w-4 h-4 text-[var(--accent)] flex-none stroke-[2.5]" />}
                                <span>{f.name}</span>
                              </td>
                              <td className="py-3 px-4 font-mono text-white/80 text-[13px]">{f.bitrate}</td>
                              <td className="py-3 px-4 text-white/75 text-[13px]">{f.settings}</td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>

                  {/* Codec-Specific Controls */}
                  <div className="settings-group-card space-y-4 border-0 shadow-sm">
                    <div className="settings-group-card-title">{tr("Параметры выбранного кодека (")}{format.codec.toUpperCase()})</div>

                    {format.codec === "mp3" && (
                      <div className="space-y-3.5">
                        <div className="flex items-center gap-4">
                          <span className="text-[13px] font-semibold text-white/80">{tr("Режим битрейта:")}</span>
                          <div className="studio-segmented-track w-auto p-1">
                            <button
                              type="button"
                              onClick={() => setFormat((p) => ({ ...p, mode: "cbr", bitrate: "320k" }))}
                              className={`studio-segmented-item px-4 py-2 text-[13px] font-semibold ${format.mode === "cbr" ? "active" : ""}`}
                            >
                              {tr("CBR (Постоянный)")}
                            </button>
                            <button
                              type="button"
                              onClick={() => setFormat((p) => ({ ...p, mode: "vbr", bitrate: "v0" }))}
                              className={`studio-segmented-item px-4 py-2 text-[13px] font-semibold ${format.mode === "vbr" ? "active" : ""}`}
                            >
                              {tr("VBR (Переменный)")}
                            </button>
                          </div>
                        </div>

                        <div className="flex items-center gap-4">
                          <span className="text-[13px] font-semibold text-white/80">{tr("Целевой битрейт:")}</span>
                          {format.mode === "vbr" ? (
                            <select
                              value={format.bitrate || "v0"}
                              onChange={(e) => setFormat((p) => ({ ...p, bitrate: e.target.value }))}
                              className="rounded-xl border-0 shadow-sm bg-[var(--bg-well)] px-4 py-2 text-[13px] font-medium text-white focus:outline-none focus:ring-1 focus:ring-[var(--accent)]"
                            >
                              <option value="v0">{tr("V0 (~245 kbps, Extreme / Лучшее)")}</option>
                              <option value="v2">{tr("V2 (~190 kbps, Standard / Рекомендуемое)")}</option>
                              <option value="v4">V4 (~160 kbps, Medium)</option>
                            </select>
                          ) : (
                            <select
                              value={format.bitrate || "320k"}
                              onChange={(e) => setFormat((p) => ({ ...p, bitrate: e.target.value }))}
                              className="rounded-xl border-0 shadow-sm bg-[var(--bg-well)] px-4 py-2 text-[13px] font-medium text-white focus:outline-none focus:ring-1 focus:ring-[var(--accent)]"
                            >
                              <option value="320k">{tr("320 kbps (Максимальное качество)")}</option>
                              <option value="256k">256 kbps</option>
                              <option value="192k">192 kbps</option>
                              <option value="128k">128 kbps</option>
                            </select>
                          )}
                        </div>
                      </div>
                    )}

                    {format.codec === "flac" && (
                      <div className="flex items-center gap-4">
                        <span className="text-[13px] font-semibold text-white/80">{tr("Уровень сжатия (0 = быстро, 8 = макс. сжатие):")}</span>
                        <input
                          type="range"
                          min={0}
                          max={8}
                          value={format.compression_level ?? 5}
                          onChange={(e) => setFormat((p) => ({ ...p, compression_level: Number(e.target.value) }))}
                          className="w-52 accent-[var(--cyan)]"
                        />
                        <span className="font-mono text-sm text-[var(--cyan)] font-bold">{format.compression_level ?? 5}</span>
                      </div>
                    )}

                    {format.codec === "wav" && (
                      <div className="flex items-center gap-4">
                        <span className="text-[13px] font-semibold text-white/80">{tr("Разрядность квантования:")}</span>
                        <div className="studio-segmented-track w-auto p-1">
                          <button
                            type="button"
                            onClick={() => setFormat((p) => ({ ...p, bit_depth: 16 }))}
                            className={`studio-segmented-item px-4 py-2 text-[13px] font-semibold ${
                              format.bit_depth === 16 || !format.bit_depth ? "active" : ""
                            }`}
                          >
                            16-bit PCM (CD Quality)
                          </button>
                          <button
                            type="button"
                            onClick={() => setFormat((p) => ({ ...p, bit_depth: 24 }))}
                            className={`studio-segmented-item px-4 py-2 text-[13px] font-semibold ${
                              format.bit_depth === 24 ? "active" : ""
                            }`}
                          >
                            24-bit PCM (Studio Master)
                          </button>
                        </div>
                      </div>
                    )}

                    {(format.codec === "opus" || format.codec === "aac") && (
                      <div className="flex items-center gap-4">
                        <span className="text-[13px] font-semibold text-white/80">{tr("Битрейт:")}</span>
                        <select
                          value={format.bitrate || "128k"}
                          onChange={(e) => setFormat((p) => ({ ...p, bitrate: e.target.value }))}
                          className="rounded-xl border-0 shadow-sm bg-[var(--bg-well)] px-4 py-2 text-[13px] font-medium text-white focus:outline-none"
                        >
                          <option value="96k">96 kbps</option>
                          <option value="128k">128 kbps</option>
                          <option value="160k">160 kbps</option>
                          <option value="192k">192 kbps</option>
                          <option value="256k">256 kbps</option>
                          <option value="320k">320 kbps</option>
                        </select>
                      </div>
                    )}
                  </div>
                </div>
              )}

              {/* 3. ПАПКА И ИМЕНА */}
              {activeTab === "destination" && (
                <div className="space-y-5">
                  <div className="pb-2 border-0">
                    <h3 className="font-bold text-lg text-white tracking-tight">{tr("Параметры назначения и путей")}</h3>
                    <p className="text-[13.5px] text-white/75 mt-0.5 leading-normal">
                      {tr("Куда сохранять сконвертированные файлы и как формировать их имена")}
                    </p>
                  </div>

                  {/* Mode & Path Card */}
                  <div className="settings-group-card space-y-4 border-0 shadow-sm">
                    <div className="settings-group-card-title">{tr("Папка сохранения")}</div>

                    <div className="space-y-3">
                      {sourceMode !== "folder" && (
                        <div
                          onClick={() => setDestination((p) => ({ ...p, mode: "source_dir" }))}
                          className={`flex items-center justify-between rounded-2xl p-4.5 cursor-pointer transition-all border-0 ${
                            destination.mode === "source_dir"
                              ? "bg-[var(--cyan)]/15 shadow-md"
                              : "bg-[var(--bg-well)] hover:bg-[var(--bg-surface-elevated)] shadow-sm"
                          }`}
                        >
                          <div>
                            <div className={`text-[14.5px] font-bold ${destination.mode === "source_dir" ? "text-[var(--cyan)]" : "text-white"}`}>
                              {tr("Сохранять в ту же папку, где находится исходный файл")}
                            </div>
                            <div className="text-[13px] text-white/75 mt-0.5 leading-normal">{tr("Сконвертированные файлы будут созданы рядом с оригиналами")}</div>
                          </div>
                          <div className={`h-5 w-5 rounded-full border-0 flex items-center justify-center flex-none ${
                            destination.mode === "source_dir" ? "bg-[var(--cyan)]" : "bg-white/10"
                          }`}>
                            {destination.mode === "source_dir" && <div className="h-2 w-2 rounded-full bg-black" />}
                          </div>
                        </div>
                      )}

                      <div
                        onClick={() => setDestination((p) => ({ ...p, mode: "custom_dir" }))}
                        className={`flex flex-col gap-3.5 rounded-2xl p-4.5 cursor-pointer transition-all border-0 ${
                          destination.mode === "custom_dir" || (sourceMode === "folder" && destination.mode !== "ask_every_time")
                            ? "bg-[var(--cyan)]/15 shadow-md"
                            : "bg-[var(--bg-well)] hover:bg-[var(--bg-surface-elevated)] shadow-sm"
                        }`}
                      >
                        <div className="flex items-center justify-between">
                          <div>
                            <div className={`text-[14.5px] font-bold ${destination.mode === "custom_dir" || (sourceMode === "folder" && destination.mode !== "ask_every_time") ? "text-[var(--cyan)]" : "text-white"}`}>
                              {tr("Сохранять в указанную папку")}
                            </div>
                            <div className="text-[13px] text-white/75 mt-0.5 leading-normal">{tr("Все треки будут экспортированы в единую целевую директорию")}</div>
                          </div>
                          <div className={`h-5 w-5 rounded-full border-0 flex items-center justify-center flex-none ${
                            destination.mode === "custom_dir" || (sourceMode === "folder" && destination.mode !== "ask_every_time") ? "bg-[var(--cyan)]" : "bg-white/10"
                          }`}>
                            {(destination.mode === "custom_dir" || (sourceMode === "folder" && destination.mode !== "ask_every_time")) && <div className="h-2 w-2 rounded-full bg-black" />}
                          </div>
                        </div>

                        {(destination.mode === "custom_dir" || sourceMode === "folder") && destination.mode !== "ask_every_time" && (
                          <div className="flex items-center gap-2.5 mt-1" onClick={(e) => e.stopPropagation()}>
                            <input
                              type="text"
                              value={destination.custom_path || ""}
                              onChange={(e) => setDestination((p) => ({ ...p, custom_path: e.target.value }))}
                              placeholder="C:\Music\Converted"
                              className="flex-1 rounded-xl border-0 shadow-sm bg-[var(--bg-surface)] px-4 py-2.5 text-[13px] text-white focus:outline-none font-mono"
                            />
                            <button
                              type="button"
                              onClick={handlePickCustomFolder}
                              className="h-10 rounded-xl bg-[var(--cyan)] px-4.5 text-[13px] font-bold text-black hover:brightness-110 shadow-sm transition-all flex items-center gap-2 flex-none cursor-pointer"
                            >
                              <FolderOpenIcon className="w-4 h-4 flex-none" />
                              <span>{tr("Обзор…")}</span>
                            </button>
                          </div>
                        )}
                      </div>

                      <div
                        onClick={() => setDestination((p) => ({ ...p, mode: "ask_every_time" }))}
                        className={`flex items-center justify-between rounded-2xl p-4.5 cursor-pointer transition-all border-0 ${
                          destination.mode === "ask_every_time"
                            ? "bg-[var(--cyan)]/15 shadow-md"
                            : "bg-[var(--bg-well)] hover:bg-[var(--bg-surface-elevated)] shadow-sm"
                        }`}
                      >
                        <div>
                          <div className={`text-[14.5px] font-bold ${destination.mode === "ask_every_time" ? "text-[var(--cyan)]" : "text-white"}`}>
                            {tr("Спрашивать папку перед каждым запуском")}
                          </div>
                          <div className="text-[13px] text-white/75 mt-0.5 leading-normal">{tr("Диалог выбора папки откроется при нажатии «Конвертировать»")}</div>
                        </div>
                        <div className={`h-5 w-5 rounded-full border-0 flex items-center justify-center flex-none ${
                          destination.mode === "ask_every_time" ? "bg-[var(--cyan)]" : "bg-white/10"
                        }`}>
                          {destination.mode === "ask_every_time" && <div className="h-2 w-2 rounded-full bg-black" />}
                        </div>
                      </div>
                    </div>
                  </div>

                  {/* File Naming Template Card */}
                  <div className="settings-group-card space-y-4 border-0 shadow-sm">
                    <div>
                      <div className="settings-group-card-title">{tr("Шаблон имени выходного файла")}</div>
                      <div className="text-[13px] text-white/75 mt-0.5 leading-normal">{tr("Используйте переменные метаданных для формирования имени каждого трека.")}</div>
                    </div>

                    <input
                      type="text"
                      value={destination.pattern}
                      onChange={(e) => setDestination((p) => ({ ...p, pattern: e.target.value }))}
                      className="w-full rounded-xl border-0 shadow-sm bg-[var(--bg-well)] px-4 py-2.5 font-mono text-[13.5px] text-white focus:outline-none"
                    />

                    <div className="flex flex-wrap items-center gap-2 pt-1">
                      {[
                        { label: "%artist%", desc: tr("Исполнитель") },
                        { label: "%title%", desc: tr("Название трека") },
                        { label: "%album%", desc: tr("Альбом") },
                        { label: "%track%", desc: tr("Номер трека") },
                        { label: "%year%", desc: tr("Год") },
                        { label: "%genre%", desc: tr("Жанр") },
                      ].map((t) => (
                        <button
                          key={t.label}
                          type="button"
                          onClick={() => setDestination((p) => ({ ...p, pattern: `${p.pattern} ${t.label}`.trim() }))}
                          title={t.desc}
                          className="rounded-xl border-0 shadow-sm bg-[var(--bg-well)] hover:bg-[var(--cyan)]/20 hover:text-[var(--cyan)] px-3 py-1.5 font-mono text-[12.5px] text-white font-medium transition-all cursor-pointer"
                        >
                          {t.label}
                        </button>
                      ))}
                    </div>

                    <div className="rounded-2xl bg-[var(--bg-well)] p-4 border-0 shadow-sm space-y-1.5 font-mono">
                      <div className="text-[13.5px] uppercase tracking-wider text-white font-bold">
                        {tr("Предпросмотр имени файла:")}
                      </div>
                      <div className="text-cyan-300 font-bold text-[14px] truncate" title={filenamePreview}>
                        {filenamePreview}
                      </div>
                    </div>
                  </div>

                  {/* Catalog Mode Hierarchy & Smart Options */}
                  {sourceMode === "folder" && (
                    <div className="space-y-4">
                      {/* Group 1: Folder Hierarchy & Mirroring */}
                      <div className="settings-group-card space-y-3">
                        <div className="flex items-center gap-2">
                          <FolderTreeIcon className="w-4.5 h-4.5 text-[var(--cyan)] flex-none" />
                          <div>
                            <div className="settings-group-card-title">{tr("Структура папок и зеркалирование")}</div>
                            <div className="settings-checkbox-sub">{tr("Настройка воспроизведения иерархии подкаталогов")}</div>
                          </div>
                        </div>

                        <div className="space-y-2 pt-1">
                          {/* Option 1: Mirror Tree */}
                          <div
                            onClick={() => {
                              const next = !preserveStructure;
                              setPreserveStructure(next);
                              try { appStorage.setItem("wavedrift.converter.preserveStructure", JSON.stringify(next)); } catch {}
                            }}
                            className="flex items-center justify-between rounded-xl bg-[var(--bg-well)] p-3.5 hover:bg-[var(--bg-well)]/80 cursor-pointer transition-all"
                          >
                            <div className="min-w-0 pr-3">
                              <div className="text-[13.5px] font-semibold text-white">{tr("Сохранять структуру подпапок (Mirror Tree)")}</div>
                              <div className="settings-checkbox-sub">{tr("Воспроизводит точное дерево каталогов в целевой папке")}</div>
                            </div>
                            <label className="ui-switch pointer-events-none flex-none">
                              <input type="checkbox" checked={preserveStructure} readOnly />
                              <span className="ui-slider-toggle" />
                            </label>
                          </div>

                          {/* Option 2: Root folder */}
                          <div
                            onClick={() => {
                              if (!preserveStructure) return;
                              const next = !includeRootFolder;
                              setIncludeRootFolder(next);
                              try { appStorage.setItem("wavedrift.converter.includeRootFolder", JSON.stringify(next)); } catch {}
                            }}
                            className={`flex items-center justify-between rounded-xl bg-[var(--bg-well)] p-3.5 transition-all ${
                              !preserveStructure ? "opacity-40 cursor-not-allowed" : "hover:bg-[var(--bg-well)]/80 cursor-pointer"
                            }`}
                          >
                            <div className="min-w-0 pr-3">
                              <div className="text-[13.5px] font-semibold text-white">
                                {tr("Включать имя корневой папки")} {samplePaths.rootName ? `(«${samplePaths.rootName}»)` : ""}
                              </div>
                              <div className="settings-checkbox-sub">{tr("Создает родительскую папку внутри целевого каталога")}</div>
                            </div>
                            <label className="ui-switch pointer-events-none flex-none">
                              <input type="checkbox" checked={includeRootFolder} disabled={!preserveStructure} readOnly />
                              <span className="ui-slider-toggle" />
                            </label>
                          </div>
                        </div>
                      </div>

                      {/* Group 2: Smart Sync & Duplicate Handling */}
                      <div className="settings-group-card space-y-3">
                        <div className="flex items-center gap-2">
                          <SlidersIcon className="w-4.5 h-4.5 text-[var(--cyan)] flex-none" />
                          <div>
                            <div className="settings-group-card-title">{tr("Умная синхронизация и сопутствующие файлы")}</div>
                            <div className="settings-checkbox-sub">{tr("Правила пропуска дубликатов, прямого копирования и переноса метафайлов")}</div>
                          </div>
                        </div>

                        <div className="space-y-2 pt-1">
                          {/* Option 3: Additional files */}
                          <div
                            onClick={() => {
                              const next = !copyAdditionalFiles;
                              setCopyAdditionalFiles(next);
                              try { appStorage.setItem("wavedrift.converter.copyAdditionalFiles", JSON.stringify(next)); } catch {}
                            }}
                            className="flex items-center justify-between rounded-xl bg-[var(--bg-well)] p-3.5 hover:bg-[var(--bg-well)]/80 cursor-pointer transition-all"
                          >
                            <div className="min-w-0 pr-3">
                              <div className="text-[13.5px] font-semibold text-white">{tr("Копировать сопутствующие файлы (.cue, .txt, обложки)")}</div>
                              <div className="settings-checkbox-sub">{tr("Переносит буклеты и CUE-листы в соответствующие подпапки без изменений")}</div>
                            </div>
                            <label className="ui-switch pointer-events-none flex-none">
                              <input type="checkbox" checked={copyAdditionalFiles} readOnly />
                              <span className="ui-slider-toggle" />
                            </label>
                          </div>

                          {/* Option 4: Smart Passthrough */}
                          <div
                            onClick={() => {
                              const next = !smartPassthrough;
                              setSmartPassthrough(next);
                              try { appStorage.setItem("wavedrift.converter.smartPassthrough", JSON.stringify(next)); } catch {}
                            }}
                            className="flex items-center justify-between rounded-xl bg-[var(--bg-well)] p-3.5 hover:bg-[var(--bg-well)]/80 cursor-pointer transition-all"
                          >
                            <div className="min-w-0 pr-3">
                              <div className="text-[13.5px] font-semibold text-white">{tr("Прямое копирование без пережатия (Pass-through)")}</div>
                              <div className="settings-checkbox-sub">{tr("Для треков, уже закодированных в целевом формате (100x скорость)")}</div>
                            </div>
                            <label className="ui-switch pointer-events-none flex-none">
                              <input type="checkbox" checked={smartPassthrough} readOnly />
                              <span className="ui-slider-toggle" />
                            </label>
                          </div>

                          {/* Option 5: Smart Sync */}
                          <div
                            onClick={() => {
                              const next = !smartSync;
                              setSmartSync(next);
                              try { appStorage.setItem("wavedrift.converter.smartSync", JSON.stringify(next)); } catch {}
                            }}
                            className="flex items-center justify-between rounded-xl bg-[var(--bg-well)] p-3.5 hover:bg-[var(--bg-well)]/80 cursor-pointer transition-all"
                          >
                            <div className="min-w-0 pr-3">
                              <div className="text-[13.5px] font-semibold text-white">{tr("Умный пропуск существующих (Smart Sync)")}</div>
                              <div className="settings-checkbox-sub">{tr("Пропускать уже существующие в папке назначения треки")}</div>
                            </div>
                            <label className="ui-switch pointer-events-none flex-none">
                              <input type="checkbox" checked={smartSync} readOnly />
                              <span className="ui-slider-toggle" />
                            </label>
                          </div>
                        </div>
                      </div>

                      {/* Live Visual Structure Preview */}
                      <div className="rounded-2xl bg-[var(--bg-well)]/90 p-4 space-y-3">
                        <div className="flex items-center justify-between">
                          <div className="flex items-center gap-2">
                            <FolderTreeIcon className="w-4 h-4 text-[var(--cyan)] flex-none" />
                            <span className="text-[13.5px] font-bold text-white tracking-wide">{tr("Предпросмотр структуры каталогов")}</span>
                          </div>
                          <span className="text-[12.5px] font-mono text-cyan-300 font-semibold px-3 py-1 rounded-full bg-cyan-500/15 border-0 shadow-sm">
                            {tr("Живой расчет путей")}
                          </span>
                        </div>

                        <div className="grid grid-cols-1 md:grid-cols-2 gap-3 items-stretch">
                          {/* Source Card */}
                          <div className="p-4 rounded-xl bg-white/[0.04] space-y-2.5 min-w-0 flex flex-col justify-between border-0 shadow-sm">
                            <div className="flex items-center gap-2 text-[13px] font-bold text-white uppercase tracking-wider">
                              <span className="px-2 py-0.5 rounded-md bg-white/10 text-white font-mono text-[12px] font-bold">SRC</span>
                              <span>{tr("Исходный файл")}</span>
                            </div>
                            <div className="font-mono text-[13px] text-white/90 truncate" title={samplePaths.src}>
                              {samplePaths.src}
                            </div>
                            <div className="text-[12px] text-white/70 flex items-center gap-2 font-mono pt-1 border-0">
                              <span className="px-2 py-0.5 rounded bg-white/10 text-[var(--cyan)] font-bold uppercase">
                                .{samplePaths.src.split('.').pop() || "flac"}
                              </span>
                              <span>{tr("Оригинал")}</span>
                            </div>
                          </div>

                          {/* Destination Card */}
                          <div className="p-4 rounded-xl bg-cyan-500/15 space-y-2.5 min-w-0 flex flex-col justify-between border-0 shadow-sm">
                            <div className="flex items-center gap-2 text-[13px] font-bold text-cyan-300 uppercase tracking-wider">
                              <span className="px-2 py-0.5 rounded-md bg-cyan-500/25 text-cyan-300 font-mono text-[12px] font-bold">DST</span>
                              <span>{tr("Результат зеркалирования")}</span>
                            </div>
                            <div className="font-mono text-[13px] text-white font-bold truncate" title={samplePaths.dst}>
                              {samplePaths.dst}
                            </div>
                            <div className="text-[12px] text-white/75 flex items-center gap-2 font-mono pt-1 border-0">
                              <span className="px-2 py-0.5 rounded bg-cyan-500/25 text-white font-bold uppercase">
                                .{format.codec === "vorbis" ? "ogg" : format.codec === "aac" || format.codec === "alac" ? "m4a" : format.codec}
                              </span>
                              <span className="text-cyan-300 font-semibold">{tr("Новый файл")}</span>
                            </div>
                          </div>
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* 4. DSP ОБРАБОТКА */}
              {activeTab === "processing" && (
                <div className="space-y-5">
                  <div className="flex items-center justify-between pb-2 border-b border-white/5">
                    <div>
                      <h3 className="font-bold text-lg text-white tracking-tight">{tr("Обработка аудио (DSP цепочка и VST)")}</h3>
                      <p className="text-[13.5px] text-white/75 mt-0.5 leading-normal">
                        {tr("Эффекты будут записаны непосредственно в экспортируемые файлы")}
                      </p>
                    </div>

                    {/* Master DSP toggle */}
                    <div
                      onClick={() => updateApplyDsp(!applyDsp)}
                      className="flex items-center gap-3 cursor-pointer select-none bg-[var(--bg-well)] hover:bg-[var(--bg-well)]/80 px-4 py-2.5 rounded-xl border-0 shadow-sm transition-all"
                    >
                      <span className="text-[13px] font-semibold text-white">
                        {applyDsp ? tr("Эффекты включены") : tr("Чистый звук (Bypass)")}
                      </span>
                      <label className="ui-switch pointer-events-none flex-none">
                        <input type="checkbox" checked={applyDsp} readOnly />
                        <span className="ui-slider-toggle" />
                      </label>
                    </div>
                  </div>

                  {/* Toolbar Actions */}
                  <div className="flex flex-wrap items-center gap-3">
                    <button
                      type="button"
                      onClick={() => setShowAddDspPicker(true)}
                      className="h-9 inline-flex items-center gap-2 rounded-xl bg-[var(--cyan)] px-4.5 text-[13px] font-bold text-black hover:brightness-110 shadow-sm transition-all cursor-pointer"
                    >
                      <span>{tr("Добавить эффект…")}</span>
                    </button>
                    <button
                      type="button"
                      onClick={handleImportFromPlayer}
                      className="h-9 inline-flex items-center gap-2 rounded-xl border-0 shadow-sm bg-[var(--bg-well)] px-4.5 text-[13px] font-semibold text-white hover:bg-white/10 transition-colors cursor-pointer"
                      title={tr("Скопировать текущие активные DSP эффекты из основного аудиоплеера")}
                    >
                      <RefreshIcon className="w-4 h-4 text-[var(--cyan)] flex-none" />
                      <span>{tr("Импорт из плеера")}</span>
                    </button>
                    {exportDspChain.length > 0 && (
                      <button
                        type="button"
                        onClick={handleClearDsp}
                        className="h-9 rounded-xl px-4 text-[13px] font-semibold text-red-400 hover:bg-red-500/10 transition-colors cursor-pointer"
                      >
                        {tr("Очистить цепочку")}
                      </button>
                    )}
                  </div>

                  {/* Active DSP List */}
                  <div className="settings-group-card space-y-4 border-0 shadow-sm">
                    <div className="flex items-center justify-between">
                      <div className="settings-group-card-title">{tr("Активная цепочка DSP конвертера")}</div>
                      <span className="text-[12.5px] font-mono text-white/90 font-bold px-3 py-1 rounded-full bg-white/10 border-0 shadow-sm">
                        {exportDspChain.length} {exportDspChain.length === 1 ? tr("стадия") : tr("стадий")}
                      </span>
                    </div>

                    {exportDspChain.length === 0 ? (
                      <div className="py-8 text-center text-[13.5px] text-white/75">
                        {tr("Цепочка пуста. Нажмите «Добавить эффект…» для добавления эквалайзера, ReplayGain или VST плагина.")}
                      </div>
                    ) : (
                      <div className="space-y-2.5">
                        {exportDspChain.map((item, idx) => {
                          const def = combinedConverterDsps.find((d) => d.type === item.dspType);
                          const hasConfig = def?.hasConfig ?? true;
                          const desc = def?.desc || "";

                          return (
                          <div
                            key={item.id}
                            className={`flex items-center justify-between rounded-2xl border-0 p-3.5 transition-colors shadow-sm ${
                              item.enabled && applyDsp
                                ? "bg-emerald-500/15"
                                : "bg-[var(--bg-well)] opacity-80"
                            }`}
                          >
                            <div className="flex items-center gap-3 min-w-0 flex-1">
                              <span className="font-mono text-[13px] text-white/70 w-6 text-right flex-none font-bold">
                                #{idx + 1}
                              </span>
                              <div className="min-w-0 flex-1">
                                <div className="flex items-center gap-2">
                                  <span className={`text-[14px] font-bold text-white truncate ${!item.enabled ? "line-through opacity-60" : ""}`}>
                                    {tr(item.name)}
                                  </span>
                                  {hasConfig && (
                                    <span className="font-mono text-[13px] text-cyan-300 tabular-nums font-bold">
                                      {formatDspSummary(item)}
                                    </span>
                                  )}
                                </div>
                                {desc && <div className="text-[12.5px] text-white/75 truncate mt-0.5">{tr(desc)}</div>}
                              </div>
                            </div>

                            <div className="flex items-center gap-2 flex-none ml-2">
                              {/* Reorder Buttons */}
                              <button
                                type="button"
                                onClick={() => handleMoveUp(idx)}
                                disabled={idx === 0}
                                className="h-9 w-9 rounded-xl bg-white/5 text-white hover:bg-white/10 disabled:opacity-20 flex items-center justify-center cursor-pointer text-base font-bold transition-colors"
                                title={tr("Переместить выше")}
                              >
                                ↑
                              </button>
                              <button
                                type="button"
                                onClick={() => handleMoveDown(idx)}
                                disabled={idx === exportDspChain.length - 1}
                                className="h-9 w-9 rounded-xl bg-white/5 text-white hover:bg-white/10 disabled:opacity-20 flex items-center justify-center cursor-pointer text-base font-bold transition-colors"
                                title={tr("Переместить ниже")}
                              >
                                ↓
                              </button>

                              {/* Config Button */}
                              {hasConfig && (
                                <button
                                  type="button"
                                  onClick={() => setConfiguringDsp(item)}
                                  className="h-9 px-3.5 rounded-xl bg-cyan-500/20 text-cyan-300 hover:bg-cyan-500/30 text-[13px] font-bold flex items-center gap-1.5 cursor-pointer transition-colors shadow-sm"
                                  title={tr("Настроить параметры эффекта")}
                                >
                                  <SettingsCogIcon className="w-3.5 h-3.5" />
                                  <span>{tr("Настроить")}</span>
                                </button>
                              )}

                              {/* Bypass Toggle */}
                              <button
                                type="button"
                                onClick={() => handleToggleDsp(item.id)}
                                className={`h-9 px-3.5 rounded-xl text-[13px] font-bold cursor-pointer border-0 shadow-sm transition-colors ${
                                  item.enabled
                                    ? "bg-emerald-500/20 text-emerald-300"
                                    : "bg-white/10 text-white/70"
                                }`}
                              >
                                {item.enabled ? tr("Вкл") : "Bypass"}
                              </button>

                              {/* Remove Button */}
                              <button
                                type="button"
                                onClick={() => handleRemoveDsp(item.id)}
                                className="h-9 w-9 rounded-xl text-white/60 hover:text-red-400 hover:bg-red-500/15 flex items-center justify-center cursor-pointer transition-colors"
                                title={tr("Удалить стадию")}
                              >
                                <CloseIcon className="w-4 h-4" />
                              </button>
                            </div>
                          </div>
                        );
                      })}
                      </div>
                    )}
                  </div>

                  {/* Local Parameter Configuration Modal */}
                  {configuringDsp && (
                    <ModalShell
                      isOpen={true}
                      onClose={() => setConfiguringDsp(null)}
                      title={`${tr("Настройка:")} ${configuringDsp.name}`}
                      subtitle={tr("Параметры действуют исключительно при конвертации аудио")}
                      icon={<SettingsCogIcon className="w-4.5 h-4.5 text-[var(--accent)] flex-none" />}
                      size="dialog"
                      zIndexClass="z-[610]"
                      footer={
                        <div className="flex w-full justify-end">
                          <button
                            type="button"
                            onClick={() => setConfiguringDsp(null)}
                            className="h-9 px-6 text-[13px] font-bold rounded-xl bg-[var(--accent)] text-[#0b0f19] hover:brightness-110 shadow-sm transition-all cursor-pointer"
                          >
                            {tr("Применить")}
                          </button>
                        </div>
                      }
                    >
                        <div className="space-y-4">
                          {/* Resamplers */}
                          {configuringDsp.dspType.startsWith("resampler") && (
                            <div className="space-y-3">
                              <div>
                                <label className="text-[13.5px] text-white font-bold">
                                  {tr("Целевая частота дискретизации")}
                                </label>
                                <div className="grid grid-cols-3 gap-2.5 mt-2">
                                  {[44100, 48000, 88200, 96000, 176400, 192000].map((rate) => {
                                    const isSel = configuringDsp.params.targetRate === rate;
                                    return (
                                      <button
                                        key={rate}
                                        type="button"
                                        onClick={() => handleUpdateParams(configuringDsp.id, { targetRate: rate })}
                                        className={`rounded-xl border-0 py-2.5 font-mono text-[13.5px] font-bold transition-all cursor-pointer shadow-sm ${
                                          isSel
                                            ? "bg-[var(--cyan)] text-black font-bold shadow-md ring-2 ring-[var(--cyan)]/40 scale-[1.02]"
                                            : "bg-[var(--bg-well)] text-white/90 hover:bg-white/10 hover:text-white"
                                        }`}
                                      >
                                        {rate / 1000} {tr("кГц")}
                                      </button>
                                    );
                                  })}
                                </div>
                              </div>

                              <div className="pt-1">
                                <label className="text-[13.5px] text-white font-bold">
                                  {tr("Качество ресемплинга (Алгоритм SoXR)")}
                                </label>
                                <div className="grid grid-cols-3 gap-2.5 mt-2">
                                  {[
                                    { key: "standard", label: tr("Стандартное") },
                                    { key: "high", label: tr("Высокое") },
                                    { key: "very_high", label: tr("Ультра (SoXR)") },
                                  ].map((q) => (
                                    <button
                                      key={q.key}
                                      type="button"
                                      onClick={() => handleUpdateParams(configuringDsp.id, { quality: q.key })}
                                      className={`rounded-xl border-0 py-2.5 text-[13.5px] font-bold transition-all cursor-pointer shadow-sm ${
                                        configuringDsp.params.quality === q.key
                                          ? "bg-[var(--cyan)] text-black font-bold shadow-md ring-2 ring-[var(--cyan)]/40 scale-[1.02]"
                                          : "bg-[var(--bg-well)] text-white/90 hover:bg-white/10 hover:text-white"
                                      }`}
                                    >
                                      {q.label}
                                    </button>
                                  ))}
                                </div>
                              </div>
                            </div>
                          )}

                          {/* ReplayGain */}
                          {configuringDsp.dspType === "replaygain" && (
                            <div className="space-y-4">
                              <div>
                                <label className="text-[13px] text-white/80 font-semibold">
                                  {tr("Режим нормализации громкости")}
                                </label>
                                <div className="grid grid-cols-2 gap-2 mt-2">
                                  {[
                                    { key: "album", label: tr("По альбому (Album Gain)") },
                                    { key: "track", label: tr("По треку (Track Gain)") },
                                  ].map((m) => (
                                    <button
                                      key={m.key}
                                      type="button"
                                      onClick={() => handleUpdateParams(configuringDsp.id, { mode: m.key })}
                                      className={`rounded-xl border-0 py-2.5 text-[13px] font-semibold transition-all cursor-pointer shadow-sm ${
                                        configuringDsp.params.mode === m.key
                                          ? "bg-[var(--cyan)] text-black font-bold shadow-md"
                                          : "bg-[var(--bg-well)] text-white/80 hover:bg-white/10 hover:text-white"
                                      }`}
                                    >
                                      {m.label}
                                    </button>
                                  ))}
                                </div>
                              </div>

                              <div>
                                <div className="flex justify-between text-[13px]">
                                  <span className="text-white/80">{tr("Целевая громкость:")}</span>
                                  <span className="font-mono text-cyan-300 font-bold">
                                    {configuringDsp.params.targetLufs ?? -18} LUFS
                                  </span>
                                </div>
                                <input
                                  type="range"
                                  min={-24}
                                  max={-12}
                                  step={0.5}
                                  value={configuringDsp.params.targetLufs ?? -18}
                                  onChange={(e) => handleUpdateParams(configuringDsp.id, { targetLufs: parseFloat(e.target.value) })}
                                  className="w-full accent-[var(--cyan)] mt-1.5"
                                />
                              </div>
                            </div>
                          )}

                          {/* VST / VST3 Plugin Configuration */}
                          {configuringDsp.dspType.startsWith("vst_") && (
                            <div className="space-y-4">
                              <div className="rounded-xl border-0 bg-cyan-950/30 p-4.5 space-y-3.5 shadow-sm">
                                <div className="flex items-center justify-between gap-2">
                                  <div className="flex items-center gap-2.5 min-w-0 flex-1">
                                    <SlidersIcon className="w-5 h-5 text-cyan-400 flex-none" />
                                    <div className="min-w-0 flex-1">
                                      <div className="font-bold text-white text-[14px] truncate">
                                        {configuringDsp.name}
                                      </div>
                                      <div className="text-[12.5px] text-white/75 font-mono truncate">
                                        {configuringDsp.params.dllPath || configuringDsp.params.path || tr("Плагин VST")}
                                      </div>
                                    </div>
                                  </div>
                                  <span className="rounded-lg bg-cyan-500/20 text-cyan-300 font-mono text-[12.5px] px-3 py-1 border-0 shadow-sm font-semibold flex-none">
                                    {inferVstFormat(configuringDsp)} {configuringDsp.params.is64bit === false ? "32-bit" : "64-bit"}
                                  </span>
                                </div>

                                <div className="flex items-center gap-2">
                                  <input
                                    type="text"
                                    value={configuringDsp.params.dllPath || configuringDsp.params.path || ""}
                                    onChange={(e) => {
                                      const val = e.target.value;
                                      const isVst3 = val.toLowerCase().endsWith(".vst3");
                                      handleUpdateParams(configuringDsp.id, {
                                        dllPath: val,
                                        format: isVst3 ? "VST3" : val.toLowerCase().endsWith(".dll") ? "VST2" : configuringDsp.params.format,
                                      });
                                    }}
                                    placeholder="C:\Program Files\Common Files\VST3\..."
                                    className="flex-1 min-w-0 rounded-xl border border-[var(--border)] bg-[var(--bg-well)] px-3 h-9 text-[12.5px] text-white placeholder-white/40 outline-none focus:ring-2 focus:ring-[var(--cyan)] font-mono"
                                  />
                                  <button
                                    type="button"
                                    onClick={() => handlePickVstFile(configuringDsp)}
                                    className="h-9 px-3 rounded-xl bg-white/10 hover:bg-white/15 text-[12.5px] font-semibold text-white transition-colors cursor-pointer flex-none"
                                  >
                                    {tr("Обзор…")}
                                  </button>
                                </div>

                                <div className="pt-1">
                                  <button
                                    type="button"
                                    onClick={() => handleOpenVstGui(configuringDsp)}
                                    disabled={vstOpening}
                                    className="w-full flex items-center justify-center gap-2 rounded-xl bg-[var(--cyan)] py-2.5 px-4 font-bold text-black shadow-md hover:brightness-110 transition-all disabled:opacity-50 cursor-pointer"
                                  >
                                    <SlidersIcon className="w-4 h-4 flex-none" />
                                    <span className="text-[13px] font-bold">
                                      {vstOpening ? tr("Запуск окна плагина...") : tr("Открыть интерфейс VST (GUI)")}
                                    </span>
                                  </button>
                                  <p className="text-[12.5px] text-white/75 text-center mt-2.5 leading-relaxed">
                                    {tr("Открывает нативное Win32-окно плагина для точной настройки кривых эквализации, компрессии и параметров перед экспортом.")}
                                  </p>
                                </div>
                              </div>

                              <div className="flex items-center gap-2 pt-1">
                                <button
                                  type="button"
                                  onClick={() => handleSyncVstState(configuringDsp)}
                                  className="flex-1 flex items-center justify-center gap-1.5 rounded-xl border-0 shadow-sm bg-[var(--bg-well)] hover:bg-white/10 h-10 px-3 text-[13px] text-white transition-all font-semibold cursor-pointer"
                                >
                                  <SaveIcon className="w-3.5 h-3.5 flex-none" />
                                  <span>{tr("Синхронизировать настройки")}</span>
                                </button>
                              </div>

                              {vstSaveStatus && (
                                <div className="flex items-center justify-center gap-1.5 text-[13px] text-cyan-300 bg-cyan-500/10 border-0 shadow-sm rounded-xl p-2.5 text-center">
                                  <CheckIcon className="w-3.5 h-3.5 text-emerald-400 flex-none" />
                                  <span>{vstSaveStatus}</span>
                                </div>
                              )}
                            </div>
                          )}
                        </div>
                    </ModalShell>
                  )}

                  {/* Add DSP Picker Modal */}
                  {showAddDspPicker && (
                    <ModalShell
                      isOpen={true}
                      onClose={() => setShowAddDspPicker(false)}
                      title={tr("Добавить DSP эффект")}
                      icon={<SlidersIcon className="w-4.5 h-4.5 text-[var(--accent)] flex-none" />}
                      size="dialog"
                      heightMode="fixed"
                      zIndexClass="z-[610]"
                    >
                        {/* Search & Categories */}
                        <div className="space-y-2.5">
                          <div className="flex items-center gap-2">
                            <div className="relative flex-1">
                              <SearchIcon className="absolute left-3 top-3 w-4 h-4 text-white/60" />
                              <input
                                type="text"
                                value={dspSearch}
                                onChange={(e) => setDspSearch(e.target.value)}
                                placeholder={tr("Поиск DSP эффектов и VST плагинов...")}
                                className="w-full h-10 rounded-xl border border-[var(--border)] shadow-sm bg-[var(--bg-well)] pl-10 pr-3 text-[13.5px] text-white focus:outline-none focus:ring-2 focus:ring-[var(--accent)]"
                              />
                            </div>
                            <button
                              type="button"
                              onClick={() => performVstScan()}
                              disabled={scanningVst}
                              className="h-10 px-3.5 rounded-xl bg-[var(--bg-well)] hover:bg-white/10 text-[12.5px] font-semibold text-cyan-300 flex items-center gap-1.5 cursor-pointer flex-none disabled:opacity-50"
                            >
                              <RefreshIcon className={`w-3.5 h-3.5 ${scanningVst ? "animate-spin" : ""}`} />
                              <span>{scanningVst ? tr("Скан...") : tr("Скан VST")}</span>
                            </button>
                          </div>
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex flex-wrap items-center gap-1.5">
                              {([
                                { key: "all", label: "Все" },
                                { key: "eq", label: "Эквалайзеры" },
                                { key: "resample", label: "Ресемплинг" },
                                { key: "dynamics", label: "Динамика" },
                                { key: "spatial", label: "Пространство" },
                                { key: "vst", label: "VST плагины" },
                              ] as const).map((tab) => (
                                <button
                                  key={tab.key}
                                  type="button"
                                  onClick={() => {
                                    setDspCategory(tab.key);
                                    setShowHiddenDsp(false);
                                  }}
                                  className={`rounded-lg px-2.5 py-1 text-[12px] font-semibold cursor-pointer transition-colors ${
                                    dspCategory === tab.key && !showHiddenDsp
                                      ? "bg-[var(--cyan)] text-black font-bold"
                                      : "bg-white/5 text-white/75 hover:bg-white/10 hover:text-white"
                                  }`}
                                >
                                  {tr(tab.label)}
                                </button>
                              ))}
                              {organizedConverterCatalog.pinnedCount > 0 && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setOnlyPinnedDsp((v) => !v);
                                    setShowHiddenDsp(false);
                                  }}
                                  className={`rounded-lg px-2.5 py-1 text-[12px] font-semibold cursor-pointer transition-colors ${
                                    onlyPinnedDsp && !showHiddenDsp
                                      ? "bg-amber-400 text-black font-bold"
                                      : "bg-white/5 text-amber-300 hover:bg-white/10"
                                  }`}
                                >
                                  {tr("Избранные")} ({organizedConverterCatalog.pinnedCount})
                                </button>
                              )}
                              {(organizedConverterCatalog.hiddenCount > 0 || showHiddenDsp) && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setShowHiddenDsp((v) => !v);
                                    setOnlyPinnedDsp(false);
                                  }}
                                  className={`rounded-lg px-2.5 py-1 text-[12px] font-semibold cursor-pointer transition-colors ${
                                    showHiddenDsp
                                      ? "bg-rose-400 text-black font-bold"
                                      : "bg-white/5 text-white/75 hover:bg-white/10"
                                  }`}
                                >
                                  {tr("Скрытые")} ({organizedConverterCatalog.hiddenCount})
                                </button>
                              )}
                            </div>
                            <div className="flex items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() =>
                                  updateConverterCatalogPrefs((prev) => ({
                                    ...prev,
                                    hideDuplicates: !prev.hideDuplicates,
                                  }))
                                }
                                title={tr("Скрывать дубликаты VST2/VST3 одного и того же плагина")}
                                className={`rounded-lg px-2.5 py-1 text-[12px] font-semibold cursor-pointer transition-colors tabular-nums ${
                                  catalogPrefs.hideDuplicates
                                    ? "bg-cyan-500/20 text-cyan-300"
                                    : "bg-white/5 text-white/65 hover:bg-white/10 hover:text-white"
                                }`}
                              >
                                {tr("Без дублей")}
                                {catalogPrefs.hideDuplicates && organizedConverterCatalog.duplicateCollapsedCount > 0
                                  ? ` (-${organizedConverterCatalog.duplicateCollapsedCount})`
                                  : ""}
                              </button>
                              {catalogPrefs.hideDuplicates && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    updateConverterCatalogPrefs((prev) => ({
                                      ...prev,
                                      preferredFormat: prev.preferredFormat === "VST3" ? "VST2" : "VST3",
                                    }))
                                  }
                                  className="rounded-lg px-2 py-1 font-mono text-[12px] font-bold bg-white/10 text-white/85 hover:text-cyan-300 cursor-pointer"
                                >
                                  {catalogPrefs.preferredFormat}
                                </button>
                              )}
                            </div>
                          </div>
                        </div>

                        {/* Available Effects Grid */}
                        <div className="space-y-2">
                          {organizedConverterCatalog.items.map(({ def, key, isHidden, isPinned, duplicateFormats }) => (
                            <div
                              key={key}
                              onClick={() => handleAddDsp(def)}
                              className={`group flex items-center justify-between gap-3 rounded-xl border-0 p-3.5 cursor-pointer transition-all shadow-sm ${
                                isHidden
                                  ? "bg-white/[0.03] opacity-75 hover:opacity-100 hover:bg-[var(--bg-surface-elevated)]"
                                  : "bg-[var(--bg-well)] hover:bg-[var(--bg-surface-elevated)]"
                              }`}
                            >
                              <div className="min-w-0 flex-1">
                                <div className="text-[13.5px] font-bold text-white truncate">{tr(def.name)}</div>
                                <div className="text-[12.5px] text-white/75 mt-0.5 truncate">{tr(def.desc)}</div>
                                {typeof def.defaultParams?.dllPath === "string" && def.defaultParams.dllPath && (
                                  <div className="text-[12px] text-cyan-300/80 font-mono truncate mt-0.5">
                                    {def.defaultParams.dllPath}
                                  </div>
                                )}
                              </div>
                              <div className="flex items-center gap-1.5 flex-none">
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    toggleConverterPinKey(key);
                                  }}
                                  title={isPinned ? tr("Убрать из избранного") : tr("Закрепить вверху списка")}
                                  className={`h-8 w-8 rounded-lg flex items-center justify-center transition-colors cursor-pointer ${
                                    isPinned
                                      ? "bg-amber-400/15 text-amber-300"
                                      : "bg-white/5 text-white/50 hover:bg-white/10 hover:text-amber-300"
                                  }`}
                                >
                                  <svg className="w-3.5 h-3.5" viewBox="0 0 24 24" fill={isPinned ? "currentColor" : "none"} stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                                    <polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2" />
                                  </svg>
                                </button>
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    toggleConverterHideKey(key);
                                  }}
                                  title={isHidden ? tr("Показать в списке") : tr("Скрыть из списка")}
                                  className={`h-8 w-8 rounded-lg flex items-center justify-center transition-colors cursor-pointer ${
                                    isHidden
                                      ? "bg-emerald-500/15 text-emerald-300 hover:bg-emerald-500/25"
                                      : "bg-white/5 text-white/50 hover:bg-rose-500/15 hover:text-rose-300"
                                  }`}
                                >
                                  {isHidden ? (
                                    <svg className="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                                      <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z" />
                                      <circle cx="12" cy="12" r="3" />
                                    </svg>
                                  ) : (
                                    <svg className="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                                      <path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19m-6.72-1.07a3 3 0 1 1-4.24-4.24" />
                                      <line x1="1" y1="1" x2="23" y2="23" />
                                    </svg>
                                  )}
                                </button>
                                <span
                                  className="text-[12px] font-mono px-3 py-1 rounded-lg bg-white/10 text-white/80 font-semibold flex-none border-0 shadow-sm"
                                  title={duplicateFormats.length > 1 && catalogPrefs.hideDuplicates ? trf("Доступны форматы: {0}", duplicateFormats.join(" + ")) : undefined}
                                >
                                  {tr(def.categoryLabel)}
                                  {duplicateFormats.length > 1 && catalogPrefs.hideDuplicates ? " •" : ""}
                                </span>
                              </div>
                            </div>
                          ))}
                        </div>
                    </ModalShell>
                  )}
                </div>
              )}

              {/* 5. ТЕГИ И ДЕЙСТВИЯ */}
              {activeTab === "other" && (
                <div className="space-y-5">
                  <div className="pb-2 border-0">
                    <h3 className="font-bold text-lg text-white tracking-tight">{tr("Параметры метаданных и поведение")}</h3>
                    <p className="text-[13.5px] text-white/75 mt-0.5 leading-normal">
                      {tr("Настройка переноса тегов, обложек альбомов и действий по завершении")}
                    </p>
                  </div>

                  {/* Metadata Card */}
                  <div className="settings-group-card space-y-4 border-0 shadow-sm">
                    <div className="settings-group-card-title">{tr("Метаданные трека")}</div>

                    <div className="space-y-3">
                      <div
                        onClick={() => setTransferTags(!transferTags)}
                        className="flex items-center justify-between rounded-2xl border-0 shadow-sm bg-[var(--bg-well)] hover:bg-[var(--bg-surface-elevated)] p-4 cursor-pointer transition-all"
                      >
                        <div className="min-w-0 pr-3">
                          <div className="text-[14.5px] font-bold text-white">{tr("Переносить теги треков (ID3 / Vorbis)")}</div>
                          <div className="text-[13px] text-white/75 mt-0.5 leading-normal">{tr("Исполнитель, название, альбом, жанр, номер трека, год выпуска")}</div>
                        </div>
                        <label className="ui-switch pointer-events-none flex-none">
                          <input type="checkbox" checked={transferTags} readOnly />
                          <span className="ui-slider-toggle" />
                        </label>
                      </div>

                      <div
                        onClick={() => setTransferArt(!transferArt)}
                        className="flex items-center justify-between rounded-2xl border-0 shadow-sm bg-[var(--bg-well)] hover:bg-[var(--bg-surface-elevated)] p-4 cursor-pointer transition-all"
                      >
                        <div className="min-w-0 pr-3">
                          <div className="text-[14.5px] font-bold text-white">{tr("Переносить вшитые обложки альбомов (Cover Art)")}</div>
                          <div className="text-[13px] text-white/75 mt-0.5 leading-normal">{tr("Сохраняет фронтальную обложку альбома внутри сжатого аудиофайла")}</div>
                        </div>
                        <label className="ui-switch pointer-events-none flex-none">
                          <input type="checkbox" checked={transferArt} readOnly />
                          <span className="ui-slider-toggle" />
                        </label>
                      </div>
                    </div>
                  </div>

                  {/* File Collision & Actions Card */}
                  <div className="settings-group-card space-y-4 border-0 shadow-sm">
                    <div className="settings-group-card-title">{tr("Действие при совпадении имени файла")}</div>

                    <div className="space-y-3">
                      {[
                        { key: "rename" as const, title: tr("Добавить номер к имени нового файла"), desc: tr("Например: «Имя (1).mp3» — оба файла сохранятся на диске") },
                        { key: "overwrite" as const, title: tr("Перезаписать существующий файл"), desc: tr("Старый файл будет заменен новой сконвертированной копией") },
                        { key: "skip" as const, title: tr("Пропустить конвертацию файла"), desc: tr("Существующий файл не трогается, конвертация файла пропускается") },
                      ].map((opt) => {
                        const isSel = overwriteMode === opt.key;
                        return (
                          <div
                            key={opt.key}
                            onClick={() => setOverwriteMode(opt.key)}
                            className={`flex items-center justify-between rounded-2xl border-0 shadow-sm p-4 cursor-pointer transition-all ${
                              isSel
                                ? "bg-[var(--accent)]/15 shadow-md"
                                : "bg-[var(--bg-well)] hover:bg-[var(--bg-surface-elevated)]"
                            }`}
                          >
                            <div className="min-w-0 pr-3">
                              <div className={`text-[14.5px] font-bold ${isSel ? "text-[var(--accent)]" : "text-white"}`}>
                                {opt.title}
                              </div>
                              <div className="text-[13px] text-white/75 mt-0.5 leading-normal">{opt.desc}</div>
                            </div>
                            <div className={`h-5 w-5 rounded-full border-0 flex items-center justify-center flex-none ${
                              isSel ? "bg-[var(--accent)]" : "bg-white/10"
                            }`}>
                              {isSel && <div className="h-2 w-2 rounded-full bg-black" />}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>

                  {/* Post-Action Card */}
                  <div className="settings-group-card space-y-4 border-0 shadow-sm">
                    <div className="settings-group-card-title">{tr("Поведение по завершении")}</div>
                    <div
                      onClick={() => setOpenFolderAfter(!openFolderAfter)}
                      className="flex items-center justify-between rounded-2xl border-0 shadow-sm bg-[var(--bg-well)] hover:bg-[var(--bg-surface-elevated)] p-4 cursor-pointer transition-all"
                    >
                      <div className="min-w-0 pr-3">
                        <div className="text-[14.5px] font-bold text-white">{tr("Открыть целевую папку в Проводнике Windows")}</div>
                        <div className="text-[13px] text-white/75 mt-0.5 leading-normal">{tr("Автоматически показать директорию со сконвертированными треками")}</div>
                      </div>
                      <label className="ui-switch pointer-events-none flex-none">
                        <input type="checkbox" checked={openFolderAfter} readOnly />
                        <span className="ui-slider-toggle" />
                      </label>
                    </div>
                  </div>
                </div>
              )}

              {/* 6. ПРЕСЕТЫ НАСТРОЕК */}
              {activeTab === "presets" && (
                <div className="space-y-4">
                  {/* Presets Header with Action & View Switcher */}
                  <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-white/5">
                    <div>
                      <h3 className="font-bold text-lg text-white tracking-tight">{tr("Библиотека пресетов")}</h3>
                      <p className="text-[13.5px] text-white/75 mt-0.5 leading-normal">
                        {tr("Быстрое переключение конфигураций кодирования и параметров экспорта")}
                      </p>
                    </div>

                    <div className="flex items-center gap-3">
                      {/* Grid / List View Toggle */}
                      <div className="studio-segmented-track w-auto p-0.5">
                        <button
                          type="button"
                          onClick={() => setPresetViewMode("grid")}
                          title={tr("Сетка карточек (Bento)")}
                          className={`studio-segmented-item px-3 py-1.5 text-[12.5px] font-semibold ${
                            presetViewMode === "grid" ? "active" : ""
                          }`}
                        >
                          <GridIcon className="w-4 h-4" />
                        </button>
                        <button
                          type="button"
                          onClick={() => setPresetViewMode("list")}
                          title={tr("Табличный список")}
                          className={`studio-segmented-item px-3 py-1.5 text-[12.5px] font-semibold ${
                            presetViewMode === "list" ? "active" : ""
                          }`}
                        >
                          <ListIcon className="w-4 h-4" />
                        </button>
                      </div>

                      <button
                        onClick={saveCurrentAsPreset}
                        className="inline-flex items-center gap-2 rounded-xl bg-[var(--cyan)] px-4.5 py-2.5 text-[13px] font-bold text-black hover:brightness-110 shadow-sm transition-all cursor-pointer whitespace-nowrap flex-none"
                      >
                        <SaveIcon className="w-4 h-4 flex-none" />
                        <span>{tr("Сохранить текущие…")}</span>
                      </button>
                    </div>
                  </div>

                  {/* Filter Pills */}
                  <div className="studio-segmented-track w-auto flex-wrap gap-1 p-1">
                    <button
                      type="button"
                      onClick={() => setPresetFilter("all")}
                      className={`studio-segmented-item px-3.5 py-1.5 text-[13px] font-semibold ${
                        presetFilter === "all" ? "active" : ""
                      }`}
                    >
                      {tr("Все (")}{allPresets.length})
                    </button>
                    <button
                      type="button"
                      onClick={() => setPresetFilter("mp3")}
                      className={`studio-segmented-item px-3.5 py-1.5 text-[13px] font-semibold ${
                        presetFilter === "mp3" ? "active" : ""
                      }`}
                    >
                      MP3 LAME
                    </button>
                    <button
                      type="button"
                      onClick={() => setPresetFilter("lossless")}
                      className={`studio-segmented-item px-3.5 py-1.5 text-[13px] font-semibold ${
                        presetFilter === "lossless" ? "active" : ""
                      }`}
                    >
                      FLAC & WAV
                    </button>
                    <button
                      type="button"
                      onClick={() => setPresetFilter("aac_opus")}
                      className={`studio-segmented-item px-3.5 py-1.5 text-[13px] font-semibold ${
                        presetFilter === "aac_opus" ? "active" : ""
                      }`}
                    >
                      AAC & Opus
                    </button>
                    {userPresets.length > 0 && (
                      <button
                        type="button"
                        onClick={() => setPresetFilter("user")}
                        className={`studio-segmented-item px-3.5 py-1.5 text-[13px] font-semibold ${
                          presetFilter === "user" ? "active" : ""
                        }`}
                      >
                        {tr("Мои (")}{userPresets.length})
                      </button>
                    )}
                  </div>

                  {filteredPresets.length === 0 ? (
                    <div className="flex flex-col items-center justify-center h-48 rounded-2xl bg-[var(--bg-surface)] p-6 text-center space-y-2 border-0 shadow-sm">
                      <span className="text-base font-semibold text-white">{tr("В этой категории нет пресетов")}</span>
                      <span className="text-[13px] text-white/75">
                        {tr("Выберите другую категорию или сохраните текущую конфигурацию кнопкой вверху")}
                      </span>
                    </div>
                  ) : presetViewMode === "grid" ? (
                    /* 2-Column Bento Grid */
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
                      {filteredPresets.map((p) => {
                        const isSelected = p.id === selectedPresetId;
                        const codec = p.format.codec.toUpperCase();
                        const qualityLabel =
                          p.format.codec === "flac"
                            ? trf("Lossless (Сжатие {0})", p.format.compression_level ?? 5)
                            : p.format.codec === "wav"
                            ? `${p.format.bit_depth || 16}-bit PCM`
                            : p.format.codec === "opus"
                            ? `${p.format.bitrate || "128k"} VBR`
                            : p.format.codec === "aac"
                            ? `${p.format.bitrate || "256k"}`
                            : p.format.mode === "vbr"
                            ? `VBR ${p.format.bitrate?.toUpperCase() || "V0"}`
                            : `CBR ${p.format.bitrate || "320k"}`;

                        const codecColor =
                          codec === "FLAC"
                            ? "bg-emerald-500/25 text-emerald-300"
                            : codec === "WAV"
                            ? "bg-purple-500/25 text-purple-300"
                            : codec === "OPUS"
                            ? "bg-blue-500/25 text-blue-300"
                            : codec === "AAC"
                            ? "bg-amber-500/25 text-amber-300"
                            : "bg-cyan-500/25 text-cyan-300";

                        return (
                          <div
                            key={p.id}
                            onClick={() => setSelectedPresetId(p.id)}
                            onDoubleClick={() => applyPreset(p)}
                            className={`group relative flex flex-col justify-between rounded-2xl p-5 transition-all cursor-pointer border-0 shadow-sm ${
                              isSelected
                                ? "bg-[var(--cyan)]/20 shadow-lg shadow-[var(--cyan)]/10"
                                : "bg-[var(--bg-surface)] hover:bg-[var(--bg-surface-elevated)]"
                            }`}
                          >
                            <div>
                              {/* Card Top: Codec Badge + Custom Tag + Delete */}
                              <div className="flex items-center justify-between gap-2 mb-2.5">
                                <div className="flex items-center gap-2">
                                  <span className={`px-3 py-1 rounded-xl font-mono text-[12.5px] font-bold border-0 shadow-sm ${codecColor}`}>
                                    {codec}
                                  </span>
                                  {!p.isBuiltIn ? (
                                    <span className="text-[12px] px-3 py-1 rounded-full font-mono bg-purple-500/25 text-purple-300 font-bold border-0 shadow-sm">
                                      {tr("Пользовательский")}
                                    </span>
                                  ) : isSelected ? (
                                    <span className="text-[12px] px-3 py-1 rounded-full font-mono bg-cyan-500/25 text-cyan-300 font-bold border-0 shadow-sm">
                                      {tr("Активен")}
                                    </span>
                                  ) : null}
                                </div>

                                {!p.isBuiltIn && (
                                  <button
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      deleteSelectedPreset();
                                    }}
                                    className="rounded-xl p-2 text-white/60 hover:text-red-400 hover:bg-red-500/15 transition-colors cursor-pointer"
                                    title={tr("Удалить пресет")}
                                  >
                                    <CloseIcon className="w-4 h-4" />
                                  </button>
                                )}
                              </div>

                              {/* Preset Name */}
                              <h4
                                className="text-[16px] font-bold text-white tracking-tight line-clamp-1 group-hover:text-[var(--cyan)] transition-colors"
                                title={tr(p.name)}
                              >
                                {tr(p.name)}
                              </h4>

                              {/* Structured Metadata Chips */}
                              <div className="flex flex-wrap items-center gap-2 mt-3.5">
                                <span className="inline-flex items-center gap-1.5 rounded-xl bg-white/10 px-3.5 py-1.5 text-[12.5px] font-mono border-0 shadow-sm">
                                  <span className="text-white/70 font-medium">{tr("Качество:")}</span>
                                  <strong className="text-white font-bold">{qualityLabel}</strong>
                                </span>
                                <span className="inline-flex items-center gap-1.5 rounded-xl bg-white/10 px-3.5 py-1.5 text-[12.5px] border-0 shadow-sm">
                                  <span className="text-white/70 font-medium">{tr("Папка:")}</span>
                                  <span className="text-white font-semibold truncate max-w-[140px]">
                                    {p.destination.mode === "source_dir" ? tr("Рядом с исходным") : tr("Указанная")}
                                  </span>
                                </span>
                                <span
                                  className={`inline-flex items-center gap-1.5 rounded-xl px-3.5 py-1.5 text-[12.5px] border-0 shadow-sm ${
                                    p.transferTags
                                      ? "bg-emerald-500/20 text-emerald-300 font-bold"
                                      : "bg-white/10 text-white/60"
                                  }`}
                                >
                                  {p.transferTags ? tr("Теги + Обложки") : tr("Без тегов")}
                                </span>
                              </div>
                            </div>

                            {/* Card Bottom Action Bar */}
                            <div className="mt-4 pt-3.5 border-0 flex items-center justify-between gap-3">
                              <div className="flex items-center gap-2 text-[13px] font-medium text-[var(--text-primary)] select-none">
                                <span className={`w-2.5 h-2.5 rounded-full flex-none ${
                                  isSelected ? "bg-[var(--cyan)] shadow-[0_0_8px_rgba(0,242,254,0.7)]" : "bg-white/60"
                                }`} />
                                <span>{isSelected ? tr("Текущие настройки") : tr("Двойной клик для выбора")}</span>
                              </div>

                              {isSelected ? (
                                <div className="h-9 px-4.5 rounded-xl bg-cyan-500/25 text-cyan-300 font-bold text-[13.5px] shadow-sm flex items-center justify-center gap-1.5 select-none border-0">
                                  <CheckIcon className="w-4 h-4 stroke-[2.5]" />
                                  <span>{tr("Выбран")}</span>
                                </div>
                              ) : (
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    applyPreset(p);
                                  }}
                                  className="h-9 px-5 rounded-xl bg-[var(--cyan)] text-black hover:brightness-110 font-bold text-[13.5px] transition-all shadow-md cursor-pointer border-0 active:scale-[0.98] flex items-center justify-center gap-1.5"
                                >
                                  <CheckIcon className="w-4 h-4 stroke-[2.5]" />
                                  <span>{tr("Применить")}</span>
                                </button>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  ) : (
                    /* Strict Tabular List Mode with 100% Vertical Alignment */
                    <div className="space-y-2.5">
                      {filteredPresets.map((p) => {
                        const isSelected = p.id === selectedPresetId;
                        const codec = p.format.codec.toUpperCase();
                        const qualityLabel =
                          p.format.codec === "flac"
                            ? trf("Lossless (Сжатие {0})", p.format.compression_level ?? 5)
                            : p.format.codec === "wav"
                            ? `${p.format.bit_depth || 16}-bit PCM`
                            : p.format.codec === "opus"
                            ? `${p.format.bitrate || "128k"} VBR`
                            : p.format.codec === "aac"
                            ? `${p.format.bitrate || "256k"}`
                            : p.format.mode === "vbr"
                            ? `VBR ${p.format.bitrate?.toUpperCase() || "V0"}`
                            : `CBR ${p.format.bitrate || "320k"}`;

                        const codecColor =
                          codec === "FLAC"
                            ? "bg-emerald-500/25 text-emerald-300"
                            : codec === "WAV"
                            ? "bg-purple-500/25 text-purple-300"
                            : codec === "OPUS"
                            ? "bg-blue-500/25 text-blue-300"
                            : codec === "AAC"
                            ? "bg-amber-500/25 text-amber-300"
                            : "bg-cyan-500/25 text-cyan-300";

                        return (
                          <div
                            key={p.id}
                            onClick={() => setSelectedPresetId(p.id)}
                            onDoubleClick={() => applyPreset(p)}
                            className={`flex items-center justify-between gap-4 rounded-2xl px-5 py-4 transition-all cursor-pointer border-0 shadow-sm ${
                              isSelected
                                ? "bg-[var(--cyan)]/20 shadow-md"
                                : "bg-[var(--bg-surface)] hover:bg-[var(--bg-surface-elevated)]"
                            }`}
                          >
                            {/* Col 1: Codec Badge & Name (fixed min-w-[240px]) */}
                            <div className="flex items-center gap-3 min-w-[240px] max-w-[280px]">
                              <span className={`px-3 py-1 rounded-xl font-mono text-[12.5px] font-bold flex-none border-0 shadow-sm ${codecColor}`}>
                                {codec}
                              </span>
                              <div className="min-w-0">
                                <div className="text-[15px] font-bold text-white truncate" title={tr(p.name)}>
                                  {tr(p.name)}
                                </div>
                                {!p.isBuiltIn && (
                                  <div className="text-[12px] text-purple-300 font-bold mt-0.5">{tr("Пользовательский")}</div>
                                )}
                              </div>
                            </div>

                            {/* Col 2: Structured Metadata Chips */}
                            <div className="flex items-center gap-2 flex-wrap flex-1 min-w-0">
                              <span className="inline-flex items-center gap-1.5 rounded-xl bg-white/10 px-3.5 py-1.5 text-[12.5px] text-[var(--text-secondary)] font-mono border-0 shadow-sm">
                                <span className="text-white/70 font-medium">{tr("Качество:")}</span>
                                <strong className="text-white font-bold">{qualityLabel}</strong>
                              </span>
                              <span className="inline-flex items-center gap-1.5 rounded-xl bg-white/10 px-3.5 py-1.5 text-[12.5px] text-[var(--text-secondary)] border-0 shadow-sm">
                                <span className="text-white/70 font-medium">{tr("Папка:")}</span>
                                <span className="text-white font-semibold truncate max-w-[140px]">
                                  {p.destination.mode === "source_dir" ? tr("Рядом с исходным") : tr("Указанная")}
                                </span>
                              </span>
                              <span
                                className={`inline-flex items-center gap-1.5 rounded-xl px-3.5 py-1.5 text-[12.5px] border-0 shadow-sm ${
                                  p.transferTags
                                    ? "bg-emerald-500/20 text-emerald-300 font-bold"
                                    : "bg-white/10 text-white/60"
                                }`}
                              >
                                {p.transferTags ? tr("Теги + Обложки") : tr("Без тегов")}
                              </span>
                            </div>

                            {/* Col 3: Strict 140px Action Column - 100% pixel-perfect vertical alignment */}
                            <div className="flex items-center justify-end gap-2 w-[140px] flex-none">
                              {!p.isBuiltIn && (
                                <button
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    deleteSelectedPreset();
                                  }}
                                  className="rounded-xl p-2 text-white/60 hover:text-red-400 hover:bg-red-500/15 transition-colors cursor-pointer"
                                  title={tr("Удалить пресет")}
                                >
                                  <CloseIcon className="w-4 h-4" />
                                </button>
                              )}

                              {isSelected ? (
                                <div className="h-9 w-32 rounded-xl bg-[var(--cyan)]/25 text-[var(--cyan)] font-bold text-[13.5px] shadow-sm flex items-center justify-center gap-1.5 select-none border-0">
                                  <CheckIcon className="w-4 h-4 stroke-[2.5]" />
                                  <span>{tr("Выбран")}</span>
                                </div>
                              ) : (
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    applyPreset(p);
                                  }}
                                  className="h-9 w-32 rounded-xl bg-[var(--cyan)] text-black hover:brightness-110 font-bold text-[13.5px] transition-all shadow-md cursor-pointer border-0 active:scale-[0.98] flex items-center justify-center gap-1.5"
                                >
                                  <CheckIcon className="w-4 h-4 stroke-[2.5]" />
                                  <span>{tr("Применить")}</span>
                                </button>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        )}

        {/* Modal Window Footer (Visible on all tabs when not converting) */}
        {!isConvertingMode && (
          <div className="settings-modal-footer select-none">
            <div className="text-[13.5px] text-white/80">
              {sourceMode === "folder" ? (
                <span>
                  {tr("Режим каталога:")}{" "}
                  <strong className="text-white font-bold">
                    {sourceFolder
                      ? folderScan
                        ? trf("{0} аудиофайлов ({1} подпапок)", folderScan.tracks.length, folderScan.total_subfolders)
                        : scanningFolder
                        ? tr("Сканирование каталога…")
                        : tr("Папка выбрана")
                      : tr("Папка не выбрана")}
                  </strong>
                </span>
              ) : (
                <span>
                  {tr("Выбрано треков для конвертации:")} <strong className="text-white font-bold">{tracks.length}</strong>
                </span>
              )}
            </div>

            <div className="flex items-center gap-3">
              <button
                onClick={onClose}
                className="h-10 rounded-xl border-0 shadow-sm bg-white/10 px-5 text-[13.5px] font-bold text-white hover:bg-white/15 transition-all cursor-pointer"
              >
                {tr("Отмена")}
              </button>
              <button
                onClick={handleStartConvert}
                disabled={effectiveTracks.length === 0 || !deps?.ffmpeg_available || scanningFolder}
                title={
                  !deps?.ffmpeg_available
                    ? tr("Для конвертации требуется установленный FFmpeg")
                    : effectiveTracks.length === 0
                    ? sourceMode === "folder"
                        ? tr("В выбранной папке не найдено подходящих аудиофайлов")
                        : tr("Нет выбранных треков")
                    : undefined
                }
                className="settings-done-btn h-10 px-7 text-[14px] font-bold rounded-xl disabled:opacity-50 disabled:pointer-events-none cursor-pointer shadow-md"
              >
                {tr("Конвертировать")} {effectiveTracks.length > 0 ? `(${effectiveTracks.length})` : ""}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
