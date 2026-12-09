import { tr, trf } from ".//i18n";
export type DspCategory = "resample" | "eq" | "spatial" | "dynamics" | "channel" | "vst";

export type ParametricFilterType = "PK" | "LS" | "HS" | "LP" | "HP" | "BP" | "NO" | "AP";

export interface ParametricBand {
  id: string;
  enabled: boolean;
  type: ParametricFilterType;
  freq: number; // Hz, e.g. 1000
  gain: number; // dB, e.g. 3.0
  q: number; // Q factor, e.g. 1.41
}

export interface AvailableDspDef {
  type: string;
  name: string;
  desc: string;
  category: DspCategory;
  categoryLabel: string;
  icon: string;
  defaultParams: Record<string, any>;
  hasConfig?: boolean;
}

export interface DspItemConfig {
  id: string;
  dspType: string;
  name: string;
  category: DspCategory;
  enabled: boolean;
  params: Record<string, any>;
  /** Output device routing: undefined / empty / ["ALL"] applies to all output devices;
   * otherwise active only when current output device matches one of the entries. */
  targetDevices?: string[];
}

export interface DspPreset {
  id: string;
  name: string;
  description?: string;
  /** Optional output device name/id for automatic profile activation when that output becomes active. */
  targetDevice?: string | null;
  chain: DspItemConfig[];
}

// 31-band ISO standard frequencies (1/3 octave)
export const EQ31_FREQUENCIES_HZ: number[] = [
  20, 25, 31.5, 40, 50, 63, 80, 100, 125, 160, 200, 250, 315, 400, 500,
  630, 800, 1000, 1250, 1600, 2000, 2500, 3150, 4000, 5000, 6300, 8000,
  10000, 12500, 16000, 20000,
];

export const EQ31_FREQUENCIES_LABELS: string[] = [
  "20", "25", "31.5", "40", "50", "63", "80", "100", "125", "160", "200",
  "250", "315", "400", "500", "630", "800", "1k", "1.25k", "1.6k", "2k",
  "2.5k", "3.15k", "4k", "5k", "6.3k", "8k", "10k", "12.5k", "16k", "20k",
];

// Backward-compat 18-band list
export const EQ_FREQUENCIES = [
  "55", "77", "110", "156", "220", "311", "440", "622", "880",
  "1.2k", "1.8k", "2.5k", "3.5k", "5k", "7k", "10k", "14k", "20k",
];

export const DEFAULT_PARAMETRIC_BANDS: ParametricBand[] = [
  { id: "band_1", enabled: true, type: "LS", freq: 80, gain: 2.0, q: 0.71 },
  { id: "band_2", enabled: true, type: "PK", freq: 250, gain: -1.0, q: 1.41 },
  { id: "band_3", enabled: true, type: "PK", freq: 1000, gain: 1.5, q: 2.0 },
  { id: "band_4", enabled: true, type: "PK", freq: 4000, gain: 2.0, q: 1.41 },
  { id: "band_5", enabled: true, type: "HS", freq: 10000, gain: 2.5, q: 0.71 },
];

export const AVAILABLE_DSPS: AvailableDspDef[] = [
  {
    type: "resampler_sox",
    name: "Resampler (SoX)",
    desc: "Профессиональный передискретизатор звука на базе эталонной библиотеки SoX",
    category: "resample",
    categoryLabel: "Ресемплер",
    icon: "zap",
    hasConfig: true,
    defaultParams: { targetRate: 48000, quality: "very_high" },
  },
  {
    type: "equalizer_apo_param",
    name: "Equalizer APO — Параметрический EQ",
    desc: "Интерактивный параметрический эквалайзер с живой кривой АЧХ. Полная совместимость с Equalizer APO",
    category: "eq",
    categoryLabel: "Equalizer APO",
    icon: "sliders",
    hasConfig: true,
    defaultParams: {
      preamp: 0,
      bands: [
        { id: "b1", enabled: true, type: "LS", freq: 80, gain: 2.5, q: 0.71 },
        { id: "b2", enabled: true, type: "PK", freq: 240, gain: -1.5, q: 1.41 },
        { id: "b3", enabled: true, type: "PK", freq: 1000, gain: 1.0, q: 2.0 },
        { id: "b4", enabled: true, type: "PK", freq: 3500, gain: 2.0, q: 1.5 },
        { id: "b5", enabled: true, type: "HS", freq: 10000, gain: 2.5, q: 0.71 },
      ],
    },
  },
  {
    type: "equalizer_apo_graphic",
    name: "Equalizer APO — GraphicEQ (FIR)",
    desc: "Прецизионный Minimum-Phase FIR эквалайзер, совместимый с синтаксисом Equalizer APO GraphicEQ",
    category: "eq",
    categoryLabel: "Equalizer APO",
    icon: "activity",
    hasConfig: true,
    defaultParams: {
      bands: Array(31).fill(0),
      frequencies: EQ31_FREQUENCIES_HZ,
      preamp: 0,
      normalizePeaks: true,
    },
  },
  {
    type: "equalizer_apo_convolution",
    name: "Equalizer APO — Сверточный процессор (Convolver)",
    desc: "Нативная БПФ-свёртка импульсов (.wav/.flac) с защитой от клиппинга MConvolutionEZ",
    category: "spatial",
    categoryLabel: "Equalizer APO",
    icon: "wave",
    hasConfig: true,
    defaultParams: {
      impulsePath: "",
      dryWet: 100,
      gainDb: 0,
      normalizePeaks: true,
    },
  },
  {
    type: "equalizer_18",
    name: "18-полосный EQ (Legacy)",
    desc: "Классический 18-полосный графический эквалайзер",
    category: "eq",
    categoryLabel: "Эквалайзер",
    icon: "sliders",
    hasConfig: true,
    defaultParams: {
      bands: Array(18).fill(0),
      preamp: 0,
    },
  },
  {
    type: "crossfeed_bauer",
    name: "Crossfeed (Bauer)",
    desc: "Естественная стереопанорама для наушников, снижение утомляемости слуха",
    category: "spatial",
    categoryLabel: "Пространство",
    icon: "headphones",
    hasConfig: true,
    defaultParams: { cutoffHz: 700, feedLevelDb: -4.5 },
  },
  {
    type: "crossfeed_meier",
    name: "Meier Crossfeed",
    desc: "Бинауральный алгоритм Яна Мейера с частотно-зависимой стереофильтрацией",
    category: "spatial",
    categoryLabel: "Пространство",
    icon: "headphones",
    hasConfig: true,
    defaultParams: { level: 3 },
  },
  {
    type: "replaygain",
    name: "ReplayGain 2.0 (EBU R128)",
    desc: "Авто-выравнивание громкости треков и альбомов по стандарту ITU-R BS.1770 / EBU R128",
    category: "dynamics",
    categoryLabel: "Динамика",
    icon: "speaker",
    hasConfig: true,
    defaultParams: { mode: "album", targetLufs: -18, preventClipping: true, preampDb: 0 },
  },
  {
    type: "limiter_advanced",
    name: "Advanced Limiter",
    desc: "Мягкий пиковый лимитер с упреждением (lookahead) для прозрачной защиты от клиппинга",
    category: "dynamics",
    categoryLabel: "Динамика",
    icon: "shield",
    hasConfig: true,
    defaultParams: { thresholdDb: -0.2, releaseMs: 50, softKnee: true },
  },
  {
    type: "limiter_hard",
    name: "Hard -6dB limiter",
    desc: "Жесткий защитный ограничитель максимального уровня -6 dB для безопасного прослушивания",
    category: "dynamics",
    categoryLabel: "Динамика",
    icon: "clip",
    hasConfig: true,
    defaultParams: { thresholdDb: -6.0 },
  },
  {
    type: "convolver",
    name: "Convolver",
    desc: "Алгоритмический ревербератор пространств (Freeverb) — не свёртка сэмплированного IR, а классический комб/аллпасс-движок, звучащий близко к нему без задержки и файлов",
    category: "spatial",
    categoryLabel: "Пространство",
    icon: "spatial",
    hasConfig: true,
    defaultParams: { impulse: "studio_hall", dryWet: 25, stereoWidth: 100 },
  },
  {
    type: "downmix_mono",
    name: "Downmix channels to mono",
    desc: "Сведение стереоканалов в моносигнал",
    category: "channel",
    categoryLabel: "Каналы",
    icon: "channel",
    hasConfig: true,
    defaultParams: { sumGainDb: -3.0, mode: "sum" },
  },
  {
    type: "mono_to_stereo",
    name: "Convert mono to stereo",
    desc: "Преобразование моно в стерео (L/R) с настройкой панорамы и ширины",
    category: "channel",
    categoryLabel: "Каналы",
    icon: "channel",
    hasConfig: true,
    defaultParams: { pan: 0, width: 0, gainDb: 0, mode: "duplicate" },
  },
  {
    type: "pulse",
    name: "Pulse",
    desc: "Субгармонический энхансер и синтезатор глубокого басового фундамента",
    category: "eq",
    categoryLabel: "Эквалайзер",
    icon: "activity",
    hasConfig: true,
    defaultParams: { freqHz: 60, boostDb: 3.5 },
  },
  {
    type: "vst_izotope_tbc2",
    name: "iZotope Tonal Balance Control 2 (VST3)",
    desc: "Профессиональный анализатор и мастер-контроллер тонального баланса 64-bit (iZotope VST3)",
    category: "vst",
    categoryLabel: "VST3 Плагин",
    icon: "plug",
    hasConfig: true,
    defaultParams: {
      dllPath: "C:\\Program Files\\Common Files\\VST3\\iZotope\\Tonal Balance Control 2.vst3",
      format: "VST3",
      is64bit: true,
      latency: 128,
    },
  },
  {
    type: "vst_pro_q",
    name: "FabFilter Pro-Q 3",
    desc: "Профессиональный 24-полосный эквалайзер с динамическим режимом и линейной фазой (VST3)",
    category: "vst",
    categoryLabel: "VST3 Плагин",
    icon: "plug",
    hasConfig: true,
    defaultParams: {
      dllPath: "C:\\Program Files\\Common Files\\VST3\\FabFilter\\FabFilter Pro-Q 3.vst3",
      format: "VST3",
      is64bit: true,
      latency: 128,
    },
  },
  {
    type: "vst_mathaudio",
    name: "MathAudio Headphone EQ",
    desc: "Программная калибровка АЧХ наушников под кривую Хармана (VST3)",
    category: "vst",
    categoryLabel: "VST3 Плагин",
    icon: "plug",
    hasConfig: true,
    defaultParams: {
      dllPath: "C:\\Program Files\\Common Files\\VST3\\MathAudio\\Headphone EQ.vst3",
      format: "VST3",
      is64bit: true,
      latency: 128,
    },
  },
  {
    type: "vst_mconvolution",
    name: "MConvolutionEZ",
    desc: "Бесплатный конвольвер импульсов пространства от MeldaProduction (VST3)",
    category: "vst",
    categoryLabel: "VST3 Плагин",
    icon: "plug",
    hasConfig: true,
    defaultParams: {
      dllPath: "C:\\Program Files\\Common Files\\VST3\\MeldaProduction\\Reverb\\MConvolutionEZ.vst3",
      format: "VST3",
      is64bit: true,
      latency: 256,
    },
  },
  {
    type: "resampler_ssrc",
    name: "Resampler (dBpoweramp/SSRC)",
    desc: "Высокоточный классический алгоритм ресемплинга Shibatch SSRC",
    category: "resample",
    categoryLabel: "Ресемплер",
    icon: "zap",
    hasConfig: true,
    defaultParams: { targetRate: 96000, quality: "high" },
  },
  {
    type: "resampler_pphs",
    name: "Resampler (PPHS)",
    desc: "Сверхбыстрый ресемплер Peter Pawlowski High Speed для мгновенного отклика",
    category: "resample",
    categoryLabel: "Ресемплер",
    icon: "zap",
    hasConfig: true,
    defaultParams: { targetRate: 48000, ultraMode: true },
  },
];

export const BUILTIN_DSP_PRESETS: DspPreset[] = [
  {
    id: "preset_default",
    name: "По умолчанию (Resampler SoX)",
    description: "Базовый пресет: качественный ресемплинг SoX до 48 кГц",
    chain: [
      {
        id: "dsp_default_sox",
        dspType: "resampler_sox",
        name: "Resampler (SoX)",
        category: "resample",
        enabled: true,
        params: { targetRate: 48000, quality: "very_high", passband: 99.0, phase: "linear" },
      },
    ],
  },
  {
    id: "preset_flat",
    name: "Чистый звук (без DSP)",
    description: "Отключает все фильтры и эквалайзеры для bit-transparent вывода",
    chain: [],
  },
];

export function createDspInstance(def: AvailableDspDef): DspItemConfig {
  return {
    id: `dsp_${def.type}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    dspType: def.type,
    name: def.name,
    category: def.category,
    enabled: true,
    params: JSON.parse(JSON.stringify(def.defaultParams)),
  };
}

export function formatDspSummary(item: DspItemConfig): string {
  switch (item.dspType) {
    case "resampler_sox":
    case "resampler_ssrc":
    case "resampler_pphs":
      return trf("{0} кГц", (item.params.targetRate ?? 48000) / 1000);
    case "equalizer_31":
    case "equalizer_apo_graphic": {
      const p = item.params.preamp ?? 0;
      const bandCount = (item.params.bands as number[] | undefined)?.length ?? 31;
      return trf("{0} полос{1}", bandCount, p !== 0 ? ` (${p > 0 ? "+" : ""}${p} dB)` : "");
    }
    case "equalizer_apo_param": {
      const bands = (item.params.bands as ParametricBand[]) ?? [];
      const act = bands.filter((b) => b.enabled).length;
      const p = item.params.preamp ?? 0;
      return trf("{0} парам. фильтров{1}", act, p !== 0 ? ` (${p > 0 ? "+" : ""}${p} dB)` : "");
    }
    case "equalizer_18": {
      const p = item.params.preamp ?? 0;
      return trf("18 полос{0}", p !== 0 ? ` (${p > 0 ? "+" : ""}${p} dB)` : "");
    }
    case "crossfeed_bauer":
      return trf("{0} Гц, {1} dB", item.params.cutoffHz ?? 700, item.params.feedLevelDb ?? -4.5);
    case "crossfeed_meier":
      return trf("Уровень {0}", item.params.level ?? 3);
    case "replaygain":
      return trf("{0}, {1} LUFS", item.params.mode === "album" ? tr("Альбом") : tr("Трек"), item.params.targetLufs ?? -18);
    case "limiter_advanced":
      return trf("Порог {0} dB", item.params.thresholdDb ?? -0.2);
    case "limiter_hard":
      return tr("Порог -6.0 dB");
    case "convolver":
      return `IR: ${item.params.impulse ?? "studio"}, ${item.params.dryWet ?? 25}%`;
    case "equalizer_apo_convolution": {
      const p = String(item.params.impulsePath ?? "").trim();
      const base = p ? p.split(/[\\/]/).pop() ?? p : "IR";
      const mix = Math.round(Number(item.params.dryWet ?? 100));
      return `${base} (${mix}%)`;
    }
    case "downmix_mono": {
      const mode = item.params.mode ?? "sum";
      const modeStr = mode === "left" ? tr("Канал L") : mode === "right" ? tr("Канал R") : mode === "diff" ? tr("Разность L-R") : "L+R";
      const g = item.params.sumGainDb ?? -3.0;
      return trf("Моно: {0} ({1}{2} dB)", modeStr, g >= 0 ? "+" : "", g.toFixed(1));
    }
    case "mono_to_stereo": {
      const pan = item.params.pan ?? 0;
      const width = item.params.width ?? 0;
      const panStr = pan === 0 ? tr("Центр") : pan < 0 ? `${Math.round(-pan * 100)}% L` : `${Math.round(pan * 100)}% R`;
      return width > 0.01 ? trf("Псевдо-стерео ({0}, база {1}%)", panStr, Math.round(width * 100)) : trf("Дуо-моно ({0})", panStr);
    }
    case "vst_izotope_tbc2":
    case "vst_pro_q":
    case "vst_mathaudio":
    case "vst_mconvolution":
    default:
      if (item.dspType.startsWith("vst_")) {
        const b64 = item.params?.stateBase64;
        const stateInfo = b64 ? trf("Стейт {0} КБ", (b64.length * 0.75 / 1024).toFixed(1)) : tr("По умолчанию");
        const fmt = inferVstFormat(item);
        return `${fmt} 64-bit • ${stateInfo}`;
      }
      return tr("Активен");
  }
}

export interface ScannedVstRef {
  id: string;
  name: string;
  vendor: string;
  path: string;
  format: string;
  is_64bit: boolean;
  file_size: number;
}

function normalizeVstStem(raw: string): string {
  const file = raw.split(/[\\/]/).pop() ?? raw;
  const dot = file.lastIndexOf(".");
  const stem = dot > 0 ? file.slice(0, dot) : file;
  return stem.toLowerCase().replace(/[^a-z0-9]/g, "");
}

export function inferVstFormat(item: DspItemConfig): "VST3" | "VST2" {
  const fmt = String(item.params?.format ?? "").toUpperCase();
  if (fmt === "VST3" || fmt === "VST2") return fmt;
  const p = String(item.params?.dllPath || item.params?.path || "").toLowerCase();
  if (p.endsWith(".vst3")) return "VST3";
  if (p.endsWith(".dll")) return "VST2";
  return item.dspType.includes("vst3") ? "VST3" : "VST2";
}

/**
 * Heals stale or relocated VST paths (e.g. legacy `MeldaProduction\MConvolutionEZ.vst3`
 * vs actual `MeldaProduction\Reverb\MConvolutionEZ.vst3` / `MConvolutionEZ.dll`) using live
 * scan results from the user's machine.
 */
export function healVstItemFromScanned(
  item: DspItemConfig,
  scanned: readonly ScannedVstRef[],
): DspItemConfig {
  if (!item.dspType.startsWith("vst_") || scanned.length === 0) return item;
  const currentPath = String(item.params?.dllPath || item.params?.path || "");
  const exact = scanned.find(
    (s) => s.path.toLowerCase() === currentPath.toLowerCase(),
  );
  if (exact) {
    if (
      item.params?.format === exact.format &&
      item.params?.is64bit === exact.is_64bit
    ) {
      return item;
    }
    return {
      ...item,
      params: {
        ...item.params,
        dllPath: exact.path,
        format: exact.format,
        is64bit: exact.is_64bit,
      },
    };
  }

  const wantedStem = normalizeVstStem(currentPath || item.name);
  if (!wantedStem) return item;
  const wantedExt = currentPath.toLowerCase().endsWith(".vst3")
    ? "VST3"
    : currentPath.toLowerCase().endsWith(".dll")
      ? "VST2"
      : "";

  const candidates = scanned.filter(
    (s) => normalizeVstStem(s.path) === wantedStem || normalizeVstStem(s.name) === wantedStem,
  );
  if (candidates.length === 0) return item;

  candidates.sort((a, b) => {
    const score = (c: ScannedVstRef) =>
      (c.is_64bit ? 4 : 0) +
      (wantedExt && c.format.toUpperCase() === wantedExt ? 2 : 0) +
      (c.format.toUpperCase() === "VST2" ? 1 : 0);
    return score(b) - score(a);
  });

  const best = candidates[0];
  return {
    ...item,
    params: {
      ...item.params,
      dllPath: best.path,
      format: best.format,
      is64bit: best.is_64bit,
    },
  };
}

/**
 * Merges static non-VST DSP definitions with dynamically discovered VST plugins.
 * Once a scan returns results, un-installed hardcoded VST placeholders are omitted so
 * only verified local VST binaries appear in the picker.
 */
export function mergeDspCatalogWithScannedVst(
  baseDsps: readonly AvailableDspDef[],
  scanned: readonly ScannedVstRef[],
  vstIcon = "plug",
): AvailableDspDef[] {
  const scannedPaths = new Set(scanned.map((s) => s.path.toLowerCase()));
  const list: AvailableDspDef[] = baseDsps.filter((item) => {
    if (item.category !== "vst") return true;
    if (scanned.length === 0) return true;
    const p = String(item.defaultParams?.dllPath || "").toLowerCase();
    return Boolean(p && scannedPaths.has(p));
  });

  for (const p of scanned) {
    const exists = list.some(
      (item) =>
        item.defaultParams?.dllPath &&
        String(item.defaultParams.dllPath).toLowerCase() === p.path.toLowerCase(),
    );
    if (!exists) {
      list.push({
        type: `vst_scanned_${p.id}`,
        name: p.name,
        desc: `${p.vendor ? `${p.vendor} • ` : ""}${p.format} (${p.is_64bit ? "64-bit" : "32-bit"})${p.file_size > 0 ? ` • ${(p.file_size / 1024 / 1024).toFixed(1)} MB` : ""}`,
        category: "vst",
        categoryLabel: p.format,
        icon: vstIcon,
        hasConfig: true,
        defaultParams: {
          dllPath: p.path,
          latency: 128,
          is64bit: p.is_64bit,
          format: p.format,
        },
      });
    }
  }
  return list;
}

export interface DspCatalogPrefs {
  hiddenKeys: string[];
  pinnedKeys: string[];
  hideDuplicates: boolean;
  preferredFormat: "VST3" | "VST2";
}

export const DEFAULT_DSP_CATALOG_PREFS: DspCatalogPrefs = {
  hiddenKeys: [],
  pinnedKeys: [],
  hideDuplicates: true,
  preferredFormat: "VST3",
};

const DSP_CATALOG_PREFS_KEY = "wavedrift.dsp.catalogPrefs.v1";

export function loadDspCatalogPrefs(): DspCatalogPrefs {
  try {
    const ls = typeof globalThis !== "undefined" ? (globalThis as { localStorage?: Storage }).localStorage : undefined;
    const raw = ls?.getItem(DSP_CATALOG_PREFS_KEY);
    if (!raw) return { ...DEFAULT_DSP_CATALOG_PREFS };
    const parsed = JSON.parse(raw) as Partial<DspCatalogPrefs>;
    return {
      hiddenKeys: Array.isArray(parsed.hiddenKeys)
        ? parsed.hiddenKeys.filter((x): x is string => typeof x === "string")
        : [],
      pinnedKeys: Array.isArray(parsed.pinnedKeys)
        ? parsed.pinnedKeys.filter((x): x is string => typeof x === "string")
        : [],
      hideDuplicates:
        typeof parsed.hideDuplicates === "boolean"
          ? parsed.hideDuplicates
          : DEFAULT_DSP_CATALOG_PREFS.hideDuplicates,
      preferredFormat:
        parsed.preferredFormat === "VST2" || parsed.preferredFormat === "VST3"
          ? parsed.preferredFormat
          : DEFAULT_DSP_CATALOG_PREFS.preferredFormat,
    };
  } catch {
    return { ...DEFAULT_DSP_CATALOG_PREFS };
  }
}

export function saveDspCatalogPrefs(prefs: DspCatalogPrefs): void {
  try {
    const ls = typeof globalThis !== "undefined" ? (globalThis as { localStorage?: Storage }).localStorage : undefined;
    ls?.setItem(DSP_CATALOG_PREFS_KEY, JSON.stringify(prefs));
  } catch {
    /* ignore storage errors */
  }
}

export function getDspCatalogKey(def: AvailableDspDef): string {
  if (def.category === "vst" && typeof def.defaultParams?.dllPath === "string" && def.defaultParams.dllPath.trim()) {
    return String(def.defaultParams.dllPath).trim().toLowerCase();
  }
  return def.type;
}

function getDefVstFormat(def: AvailableDspDef): "VST3" | "VST2" {
  const fmt = String(def.defaultParams?.format ?? def.categoryLabel ?? "").toUpperCase();
  if (fmt.includes("VST3")) return "VST3";
  const p = String(def.defaultParams?.dllPath ?? "").toLowerCase();
  if (p.endsWith(".vst3")) return "VST3";
  return "VST2";
}

function getVstDedupGroupKey(def: AvailableDspDef): string {
  // Collapse exact VST2/VST3 pairs for the same plugin name while preserving
  // distinct variants like "(Mono)" or "(SC)" as separate entries unless hidden.
  return def.name.trim().toLowerCase().replace(/[^a-z0-9а-яё]+/gi, "");
}

export interface OrganizedDspCatalogItem {
  def: AvailableDspDef;
  key: string;
  isHidden: boolean;
  isPinned: boolean;
  duplicateFormats: Array<"VST3" | "VST2">;
}

export interface OrganizedDspCatalogResult {
  items: OrganizedDspCatalogItem[];
  hiddenCount: number;
  pinnedCount: number;
  duplicateCollapsedCount: number;
}

export function filterAndOrganizeDspCatalog(
  catalog: readonly AvailableDspDef[],
  prefs: DspCatalogPrefs,
  opts: {
    category: "all" | DspCategory;
    search: string;
    showHidden?: boolean;
    onlyPinned?: boolean;
  },
): OrganizedDspCatalogResult {
  const hiddenSet = new Set(prefs.hiddenKeys.map((k) => k.toLowerCase()));
  const pinnedSet = new Set(prefs.pinnedKeys.map((k) => k.toLowerCase()));

  // Track which VST format copies exist for each plugin stem and which one wins
  const vstGroups = new Map<string, AvailableDspDef[]>();
  for (const def of catalog) {
    if (def.category !== "vst") continue;
    const gk = getVstDedupGroupKey(def);
    if (!gk) continue;
    const arr = vstGroups.get(gk);
    if (arr) arr.push(def);
    else vstGroups.set(gk, [def]);
  }

  const chosenWinnerKeyByGroup = new Map<string, string>();
  const formatsByGroup = new Map<string, Array<"VST3" | "VST2">>();
  let duplicateCollapsedCount = 0;

  for (const [gk, defs] of vstGroups.entries()) {
    const fmtSet = new Set<"VST3" | "VST2">();
    for (const d of defs) fmtSet.add(getDefVstFormat(d));
    formatsByGroup.set(gk, Array.from(fmtSet));

    if (defs.length > 1) {
      const sorted = [...defs].sort((a, b) => {
        const score = (d: AvailableDspDef) => {
          const k = getDspCatalogKey(d);
          const isPin = pinnedSet.has(k) ? 16 : 0;
          const isVisible = !hiddenSet.has(k) ? 8 : 0;
          const is64 = d.defaultParams?.is64bit !== false ? 4 : 0;
          const matchesPref = getDefVstFormat(d) === prefs.preferredFormat ? 2 : 0;
          const isScanned = d.type.startsWith("vst_scanned_") ? 1 : 0;
          return isPin + isVisible + is64 + matchesPref + isScanned;
        };
        return score(b) - score(a);
      });
      chosenWinnerKeyByGroup.set(gk, getDspCatalogKey(sorted[0]));
      if (prefs.hideDuplicates && !opts.showHidden) {
        duplicateCollapsedCount += defs.length - 1;
      }
    } else {
      chosenWinnerKeyByGroup.set(gk, getDspCatalogKey(defs[0]));
    }
  }

  let hiddenCount = 0;
  let pinnedCount = 0;
  const tokens = opts.search
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);

  const visible: OrganizedDspCatalogItem[] = [];

  for (const def of catalog) {
    const key = getDspCatalogKey(def);
    const keyLower = key.toLowerCase();
    const isHidden = hiddenSet.has(keyLower);
    const isPinned = pinnedSet.has(keyLower);

    if (isHidden) hiddenCount += 1;
    if (isPinned && !isHidden) pinnedCount += 1;

    if (def.category === "vst" && prefs.hideDuplicates && !opts.showHidden) {
      const gk = getVstDedupGroupKey(def);
      const winnerKey = chosenWinnerKeyByGroup.get(gk);
      if (winnerKey && winnerKey !== key) {
        continue;
      }
    }

    if (opts.showHidden) {
      if (!isHidden) continue;
    } else {
      if (isHidden) continue;
    }

    if (opts.onlyPinned && !isPinned) continue;
    if (opts.category !== "all" && def.category !== opts.category) continue;

    if (tokens.length > 0) {
      const haystack = `${def.name} ${def.desc} ${def.categoryLabel} ${String(def.defaultParams?.dllPath ?? "")}`.toLowerCase();
      if (!tokens.every((tok) => haystack.includes(tok))) continue;
    }

    const dupFmts =
      def.category === "vst"
        ? formatsByGroup.get(getVstDedupGroupKey(def)) ?? [getDefVstFormat(def)]
        : [];

    visible.push({
      def,
      key,
      isHidden,
      isPinned,
      duplicateFormats: dupFmts,
    });
  }

  // Reaper Favorites behavior: pinned items always float cleanly to top
  visible.sort((a, b) => Number(b.isPinned) - Number(a.isPinned));

  return {
    items: visible,
    hiddenCount,
    pinnedCount,
    duplicateCollapsedCount,
  };
}

// ---------------------------------------------------------------------------
// Transfer function calculation for Biquad parametric filters (Cookbook)
// ---------------------------------------------------------------------------
export interface RbjBiquadCoeffs {
  b0: number;
  b1: number;
  b2: number;
  a1: number;
  a2: number;
}

/**
 * Computes normalized RBJ Audio EQ Cookbook direct-form biquad coefficients (a0 = 1).
 * Matches `src-tauri/src/audio/dsp/biquad.rs` mathematically (`PK`, `LS`, `HS`, `LP`, `HP`, `BP`, `NO`, `AP`).
 */
export function computeRbjBiquadCoeffs(
  type: string,
  freq: number,
  gainDb: number,
  q: number,
  sampleRate = 48000
): RbjBiquadCoeffs | null {
  const f0 = Math.max(10, Math.min(freq, sampleRate * 0.495));
  const safeQ = Math.max(0.05, Math.min(q, 25.0));
  const omega0 = (2 * Math.PI * f0) / sampleRate;
  const cosOmega0 = Math.cos(omega0);
  const sinOmega0 = Math.sin(omega0);
  const alpha = sinOmega0 / (2 * safeQ);
  const A = Math.pow(10, gainDb / 40);

  let b0 = 1, b1 = 0, b2 = 0;
  let a0 = 1, a1 = 0, a2 = 0;

  switch (type) {
    case "PK": {
      b0 = 1 + alpha * A;
      b1 = -2 * cosOmega0;
      b2 = 1 - alpha * A;
      a0 = 1 + alpha / A;
      a1 = -2 * cosOmega0;
      a2 = 1 - alpha / A;
      break;
    }
    case "LS": {
      // Equalizer APO BiQuad.cpp (LSC / LS with Q): alpha = sin(w0) / (2 * Q)
      const sqrtA = Math.sqrt(A);
      b0 = A * (A + 1 - (A - 1) * cosOmega0 + 2 * sqrtA * alpha);
      b1 = 2 * A * (A - 1 - (A + 1) * cosOmega0);
      b2 = A * (A + 1 - (A - 1) * cosOmega0 - 2 * sqrtA * alpha);
      a0 = A + 1 + (A - 1) * cosOmega0 + 2 * sqrtA * alpha;
      a1 = -2 * (A - 1 + (A + 1) * cosOmega0);
      a2 = A + 1 + (A - 1) * cosOmega0 - 2 * sqrtA * alpha;
      break;
    }
    case "HS": {
      // Equalizer APO BiQuad.cpp (HSC / HS with Q): alpha = sin(w0) / (2 * Q)
      const sqrtA = Math.sqrt(A);
      b0 = A * (A + 1 + (A - 1) * cosOmega0 + 2 * sqrtA * alpha);
      b1 = -2 * A * (A - 1 + (A + 1) * cosOmega0);
      b2 = A * (A + 1 + (A - 1) * cosOmega0 - 2 * sqrtA * alpha);
      a0 = A + 1 - (A - 1) * cosOmega0 + 2 * sqrtA * alpha;
      a1 = 2 * (A - 1 - (A + 1) * cosOmega0);
      a2 = A + 1 - (A - 1) * cosOmega0 - 2 * sqrtA * alpha;
      break;
    }
    case "LP": {
      b0 = (1 - cosOmega0) / 2;
      b1 = 1 - cosOmega0;
      b2 = (1 - cosOmega0) / 2;
      a0 = 1 + alpha;
      a1 = -2 * cosOmega0;
      a2 = 1 - alpha;
      break;
    }
    case "HP": {
      b0 = (1 + cosOmega0) / 2;
      b1 = -(1 + cosOmega0);
      b2 = (1 + cosOmega0) / 2;
      a0 = 1 + alpha;
      a1 = -2 * cosOmega0;
      a2 = 1 - alpha;
      break;
    }
    case "BP": {
      // Constant 0 dB peak gain RBJ bandpass
      b0 = alpha;
      b1 = 0;
      b2 = -alpha;
      a0 = 1 + alpha;
      a1 = -2 * cosOmega0;
      a2 = 1 - alpha;
      break;
    }
    case "NO": {
      b0 = 1;
      b1 = -2 * cosOmega0;
      b2 = 1;
      a0 = 1 + alpha;
      a1 = -2 * cosOmega0;
      a2 = 1 - alpha;
      break;
    }
    case "AP": {
      b0 = 1 - alpha;
      b1 = -2 * cosOmega0;
      b2 = 1 + alpha;
      a0 = 1 + alpha;
      a1 = -2 * cosOmega0;
      a2 = 1 - alpha;
      break;
    }
    default:
      return null;
  }

  return {
    b0: b0 / a0,
    b1: b1 / a0,
    b2: b2 / a0,
    a1: a1 / a0,
    a2: a2 / a0,
  };
}

export function calculateCombinedResponse(
  bands: ParametricBand[],
  preampDb: number,
  frequencies: number[],
  sampleRate = 48000
): number[] {
  const responses: number[] = new Array(frequencies.length).fill(preampDb);

  for (const band of bands) {
    if (!band.enabled) continue;
    const coeffs = computeRbjBiquadCoeffs(band.type, band.freq, band.gain, band.q, sampleRate);
    if (!coeffs) continue;
    const { b0: nb0, b1: nb1, b2: nb2, a1: na1, a2: na2 } = coeffs;

    // Evaluate H(e^jw) at each frequency
    for (let i = 0; i < frequencies.length; i++) {
      const f = frequencies[i];
      const w = (2 * Math.PI * f) / sampleRate;
      const cosW = Math.cos(w);
      const cos2W = Math.cos(2 * w);
      const sinW = Math.sin(w);
      const sin2W = Math.sin(2 * w);

      const numReal = nb0 + nb1 * cosW + nb2 * cos2W;
      const numImag = -(nb1 * sinW + nb2 * sin2W);
      const denReal = 1 + na1 * cosW + na2 * cos2W;
      const denImag = -(na1 * sinW + na2 * sin2W);

      const numMag2 = numReal * numReal + numImag * numImag;
      const denMag2 = denReal * denReal + denImag * denImag;
      const denSafe = Math.max(1e-12, denMag2);
      const ratio = numMag2 / denSafe;
      if (Number.isFinite(ratio) && ratio > 0) {
        const gainDb = 10 * Math.log10(ratio);
        if (Number.isFinite(gainDb)) {
          responses[i] += gainDb;
        }
      }
    }
  }

  return responses.map((r) => (Number.isFinite(r) ? r : preampDb));
}

// ---------------------------------------------------------------------------
// Multi-Stage DSP Frequency Response Analysis (Global Chain Curve)
// ---------------------------------------------------------------------------

export const EQ18_FREQUENCIES_HZ: number[] = [
  55, 77, 110, 156, 220, 311, 440, 622, 880, 1200, 1800, 2500, 3500, 5000, 7000, 10000, 14000, 20000,
];

export function generateLogFrequencies(count = 200, minF = 20, maxF = 20000): number[] {
  const minLog = Math.log10(minF);
  const maxLog = Math.log10(maxF);
  const freqs: number[] = [];
  for (let i = 0; i < count; i++) {
    const t = i / (count - 1);
    freqs.push(Math.pow(10, minLog + t * (maxLog - minLog)));
  }
  return freqs;
}

export function calculate31BandResponse(
  bands: number[],
  preampDb: number,
  freqs: number[],
  sampleRate = 48000
): number[] {
  const parametricBands: ParametricBand[] = [];
  for (let i = 0; i < EQ31_FREQUENCIES_HZ.length; i++) {
    const gain = bands[i] ?? 0;
    if (Math.abs(gain) > 0.05) {
      parametricBands.push({
        id: `band_31_${i}`,
        enabled: true,
        type: "PK",
        freq: EQ31_FREQUENCIES_HZ[i],
        gain,
        q: 4.318,
      });
    }
  }
  return calculateCombinedResponse(parametricBands, preampDb, freqs, sampleRate);
}

export function calculate18BandResponse(
  bands: number[],
  preampDb: number,
  freqs: number[],
  sampleRate = 48000
): number[] {
  const parametricBands: ParametricBand[] = [];
  for (let i = 0; i < EQ18_FREQUENCIES_HZ.length; i++) {
    const gain = bands[i] ?? 0;
    if (Math.abs(gain) > 0.05) {
      parametricBands.push({
        id: `band_18_${i}`,
        enabled: true,
        type: "PK",
        freq: EQ18_FREQUENCIES_HZ[i],
        gain,
        q: 1.41,
      });
    }
  }
  return calculateCombinedResponse(parametricBands, preampDb, freqs, sampleRate);
}

export function calculateGraphicEqResponse(
  customFreqs: number[] | undefined,
  bands: number[],
  preampDb: number,
  targetFreqs: number[],
  _sampleRate = 48000
): number[] {
  const freqs = customFreqs && customFreqs.length > 0 ? customFreqs : EQ31_FREQUENCIES_HZ;
  const safePreamp = Number.isFinite(preampDb) ? preampDb : 0;

  // Collect valid (freq, gain) points
  const points: { freq: number; gain: number }[] = [];
  for (let i = 0; i < freqs.length; i++) {
    const f = freqs[i];
    const g = bands[i] ?? 0;
    if (typeof f === "number" && Number.isFinite(f) && f > 0 && typeof g === "number" && Number.isFinite(g)) {
      points.push({ freq: f, gain: g });
    }
  }

  if (points.length === 0) {
    return targetFreqs.map(() => safePreamp);
  }

  // Sort points by frequency ascending
  points.sort((a, b) => a.freq - b.freq);

  // Deduplicate consecutive identical frequencies
  const cleanPoints: { freq: number; gain: number }[] = [];
  for (let i = 0; i < points.length; i++) {
    if (cleanPoints.length > 0 && Math.abs(cleanPoints[cleanPoints.length - 1].freq - points[i].freq) < 1e-4) {
      cleanPoints[cleanPoints.length - 1].gain = points[i].gain;
    } else {
      cleanPoints.push(points[i]);
    }
  }

  const firstP = cleanPoints[0];
  const lastP = cleanPoints[cleanPoints.length - 1];

  // Equalizer APO GraphicEQ defines frequency response via piecewise linear
  // interpolation in logarithmic frequency space (log10(f)).
  return targetFreqs.map((f) => {
    if (!Number.isFinite(f) || f <= 0) return safePreamp;
    if (f <= firstP.freq) {
      return firstP.gain + safePreamp;
    }
    if (f >= lastP.freq) {
      return lastP.gain + safePreamp;
    }

    // Binary search for surrounding segment [p0, p1]
    let low = 0;
    let high = cleanPoints.length - 1;
    while (low <= high) {
      const mid = (low + high) >> 1;
      if (cleanPoints[mid].freq <= f) {
        low = mid + 1;
      } else {
        high = mid - 1;
      }
    }
    const idx0 = Math.max(0, Math.min(cleanPoints.length - 2, high));
    const p0 = cleanPoints[idx0];
    const p1 = cleanPoints[idx0 + 1];

    if (!p1 || p0.freq >= p1.freq) {
      return p0.gain + safePreamp;
    }

    const logF0 = Math.log10(p0.freq);
    const logF1 = Math.log10(p1.freq);
    const logF = Math.log10(f);
    const span = logF1 - logF0;
    const t = span > 1e-9 ? (logF - logF0) / span : 0;
    const interpolatedGain = p0.gain + t * (p1.gain - p0.gain) + safePreamp;
    return Number.isFinite(interpolatedGain) ? interpolatedGain : safePreamp;
  });
}

export function calculateBauerCrossfeedResponse(
  cutoffHz: number,
  feedLevelDb: number,
  freqs: number[],
  sampleRate = 48000
): number[] {
  const crossLinear = Math.pow(10, Math.min(0, Math.max(-24, feedLevelDb)) / 20);
  const directGain = 1.0 / (1.0 + crossLinear);
  const crossGain = crossLinear * directGain;
  const fc = Math.max(200, Math.min(2000, cutoffHz));
  const alpha = 1.0 - Math.exp((-2 * Math.PI * fc) / sampleRate);
  const decay = 1.0 - alpha;

  return freqs.map((f) => {
    const w = (2 * Math.PI * f) / sampleRate;
    const cosW = Math.cos(w);
    const sinW = Math.sin(w);
    // H_lp(e^jw) = alpha / (1 - decay * e^-jw)
    const denReal = 1.0 - decay * cosW;
    const denImag = decay * sinW;
    const denMag2 = Math.max(1e-18, denReal * denReal + denImag * denImag);
    const lpReal = (alpha * denReal) / denMag2;
    const lpImag = -(alpha * denImag) / denMag2;

    const real = directGain + crossGain * lpReal;
    const imag = crossGain * lpImag;
    const mag2 = real * real + imag * imag;
    return 10 * Math.log10(Math.max(1e-12, mag2));
  });
}

// ---------------------------------------------------------------------------
// Minimum-Phase FIR Synthesis & Procedural Room Impulse (Pure TS, Web Audio)
// Mirrors `src-tauri/src/audio/dsp/convolver.rs` for zero-drift Cinema parity
// ---------------------------------------------------------------------------

/** In-place iterative radix-2 Cooley-Tukey FFT (`re.length === im.length === N`, N power of 2). */
function fftRadix2(re: Float64Array, im: Float64Array, inverse: boolean): void {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; (j & bit) !== 0; bit >>= 1) {
      j ^= bit;
    }
    j ^= bit;
    if (i < j) {
      const tr = re[i];
      const ti = im[i];
      re[i] = re[j];
      im[i] = im[j];
      re[j] = tr;
      im[j] = ti;
    }
  }

  const sign = inverse ? 1 : -1;
  for (let len = 2; len <= n; len <<= 1) {
    const half = len >> 1;
    const angle = (sign * 2 * Math.PI) / len;
    const wStepRe = Math.cos(angle);
    const wStepIm = Math.sin(angle);
    for (let i = 0; i < n; i += len) {
      let wRe = 1.0;
      let wIm = 0.0;
      for (let j = 0; j < half; j++) {
        const uRe = re[i + j];
        const uIm = im[i + j];
        const vRe = re[i + j + half] * wRe - im[i + j + half] * wIm;
        const vIm = re[i + j + half] * wIm + im[i + j + half] * wRe;
        re[i + j] = uRe + vRe;
        im[i + j] = uIm + vIm;
        re[i + j + half] = uRe - vRe;
        im[i + j + half] = uIm - vIm;
        const nextWRe = wRe * wStepRe - wIm * wStepIm;
        wIm = wRe * wStepIm + wIm * wStepRe;
        wRe = nextWRe;
      }
    }
  }

  if (inverse) {
    const invN = 1.0 / n;
    for (let i = 0; i < n; i++) {
      re[i] *= invN;
      im[i] *= invN;
    }
  }
}

/**
 * Synthesizes a causal Minimum-Phase FIR impulse response (`Float32Array` of length `nFft`)
 * from Equalizer APO log-frequency points (`AutoEQ` 127-band or 31-band GraphicEQ).
 * Prevents adjacent peaking-filter overlap ripple in Cinema `ConvolverNode`.
 */
export function synthesizeMinPhaseFir(
  freqs: number[],
  gainsDb: number[],
  preampDb: number,
  sampleRate = 48000,
  nFft = 8192
): Float32Array {
  const n = (nFft & (nFft - 1)) === 0 && nFft >= 512 ? nFft : 8192;
  const preamp = Number.isFinite(preampDb) ? Math.max(-40, Math.min(24, preampDb)) : 0;

  if (freqs.length === 0 || gainsDb.length === 0) {
    const unit = new Float32Array(n);
    unit[0] = Math.pow(10, preamp / 20);
    return unit;
  }

  // Pair, sanitize, sort by frequency ascending, and merge duplicates
  const rawPts: Array<{ f: number; g: number }> = [];
  const count = Math.min(freqs.length, gainsDb.length);
  for (let i = 0; i < count; i++) {
    const f = freqs[i];
    const g = gainsDb[i];
    if (Number.isFinite(f) && f > 0 && Number.isFinite(g)) {
      rawPts.push({ f, g: Math.max(-48, Math.min(36, g)) });
    }
  }
  rawPts.sort((a, b) => a.f - b.f);

  const pts: Array<{ f: number; g: number }> = [];
  for (const pt of rawPts) {
    if (pts.length > 0 && Math.abs(pt.f - pts[pts.length - 1].f) <= 1e-6) {
      pts[pts.length - 1].g = pt.g;
    } else {
      pts.push(pt);
    }
  }

  if (pts.length === 0) {
    const unit = new Float32Array(n);
    unit[0] = Math.pow(10, preamp / 20);
    return unit;
  }

  const nyquist = sampleRate * 0.5;
  const logFreqs = pts.map((p) => Math.log10(Math.max(1.0, p.f)));
  const half = n >> 1;

  const magLinear = new Float64Array(n);
  const re = new Float64Array(n);
  const im = new Float64Array(n);

  for (let k = 0; k <= half; k++) {
    const freqHz = (k * sampleRate) / n;
    let gainDb: number;
    if (freqHz <= pts[0].f) {
      gainDb = pts[0].g;
    } else if (freqHz >= pts[pts.length - 1].f) {
      // Smooth Nyquist taper past 18 kHz if highest point stops short
      const lastF = pts[pts.length - 1].f;
      if (lastF < 18000 && freqHz > lastF) {
        const span = Math.max(1e-3, Math.log10(nyquist) - Math.log10(lastF));
        const t = Math.min(1, (Math.log10(freqHz) - Math.log10(lastF)) / span);
        gainDb = pts[pts.length - 1].g * (1 - t);
      } else {
        gainDb = pts[pts.length - 1].g;
      }
    } else {
      const targetLog = Math.log10(Math.max(1.0, freqHz));
      let lo = 0;
      let hi = logFreqs.length - 1;
      while (hi - lo > 1) {
        const mid = (lo + hi) >> 1;
        if (logFreqs[mid] <= targetLog) lo = mid;
        else hi = mid;
      }
      const span = logFreqs[hi] - logFreqs[lo];
      const t = span > 1e-9 ? (targetLog - logFreqs[lo]) / span : 0;
      gainDb = pts[lo].g + t * (pts[hi].g - pts[lo].g);
    }

    const totalDb = Math.max(-80, Math.min(36, gainDb + preamp));
    const lin = Math.pow(10, totalDb / 20);
    magLinear[k] = lin;
    re[k] = Math.log(Math.max(1e-9, lin));
    if (k > 0 && k < half) {
      magLinear[n - k] = lin;
      re[n - k] = re[k];
    }
  }

  // Real cepstrum via IFFT(log |H|)
  fftRadix2(re, im, true);

  // Fold negative-time quefrencies to causal minimum-phase lifter
  for (let q = 1; q < half; q++) {
    re[q] *= 2.0;
    im[q] *= 2.0;
    re[n - q] = 0.0;
    im[n - q] = 0.0;
  }

  // Forward FFT -> log H_min(w)
  fftRadix2(re, im, false);

  // Complex exponential H_min(w) = |H(w)| * exp(i * phase(w))
  for (let k = 0; k < n; k++) {
    const phase = im[k];
    const mag = magLinear[k];
    re[k] = mag * Math.cos(phase);
    im[k] = mag * Math.sin(phase);
  }

  // Final IFFT -> causal minimum-phase impulse response
  fftRadix2(re, im, true);

  // Gentle 5% raised-cosine taper on the tail to avoid truncation ripple
  const out = new Float32Array(n);
  const fadeSamples = Math.max(1, Math.floor(n / 20));
  const fadeStart = n - fadeSamples;
  for (let i = 0; i < n; i++) {
    let val = re[i];
    if (i >= fadeStart) {
      const t = (i - fadeStart) / fadeSamples;
      val *= 0.5 * (1.0 + Math.cos(Math.PI * t));
    }
    out[i] = Number.isFinite(val) ? val : 0;
  }

  return out;
}

/**
 * Generates a deterministic studio-calibrated stereo impulse response buffer for Cinema built-in
 * `convolver` presets (`small_room`, `studio_hall`, `cathedral`), matching `convolver.rs`.
 */
export function createSynthRoomImpulse(
  preset: string,
  stereoWidth: number,
  sampleRate = 48000
): { left: Float32Array; right: Float32Array } {
  let rt60: number;
  let preDelayMs: number;
  let earlyGain: number;
  let density: number;

  switch (preset) {
    case "small_room":
      rt60 = 0.45;
      preDelayMs = 8.0;
      earlyGain = 0.45;
      density = 0.85;
      break;
    case "cathedral":
      rt60 = 2.4;
      preDelayMs = 24.0;
      earlyGain = 0.25;
      density = 1.0;
      break;
    default: // "studio_hall"
      rt60 = 1.1;
      preDelayMs = 14.0;
      earlyGain = 0.35;
      density = 0.9;
      break;
  }

  const len = Math.max(512, Math.min(Math.round(rt60 * 1.5 * sampleRate), sampleRate * 4));
  const left = new Float32Array(len);
  const right = new Float32Array(len);
  const width = Math.max(0, Math.min(1.5, stereoWidth));

  // Direct impulse at t = 0
  left[0] = 1.0;
  right[0] = 1.0;

  const preDelaySamples = Math.round((preDelayMs / 1000) * sampleRate);
  const erDelaysMs = [1.5, 4.2, 7.8, 12.1, 17.5, 23.0, 29.5, 36.2];
  const erGains = [0.75, 0.62, 0.50, 0.42, 0.34, 0.27, 0.21, 0.16];
  for (let i = 0; i < erDelaysMs.length; i++) {
    const idxL = preDelaySamples + Math.round((erDelaysMs[i] / 1000) * sampleRate);
    const idxR = preDelaySamples + Math.round(((erDelaysMs[i] + (i % 2 === 0 ? 1.1 : -0.8) * width) / 1000) * sampleRate);
    if (idxL >= 1 && idxL < len) left[idxL] += earlyGain * erGains[i];
    if (idxR >= 1 && idxR < len) right[idxR] += earlyGain * erGains[i];
  }

  // Late diffuse velvet tail with 1-pole HF damping and true M/S width decorrelation
  let stateL = 0x9e3779b9 >>> 0;
  let stateR = 0x517cc1b7 >>> 0;
  let lpL = 0.0;
  let lpR = 0.0;
  const decayConstant = 6.907755 / Math.max(0.1, rt60 * sampleRate);

  for (let i = Math.max(1, preDelaySamples); i < len; i++) {
    stateL = (Math.imul(stateL, 1664525) + 1013904223) >>> 0;
    stateR = (Math.imul(stateR, 22695477) + 1) >>> 0;
    const rawL = (stateL / 2147483648.0) - 1.0;
    const rawR = (stateR / 2147483648.0) - 1.0;

    lpL = lpL * 0.45 + rawL * 0.55;
    lpR = lpR * 0.45 + rawR * 0.55;

    const env = Math.exp(-decayConstant * (i - preDelaySamples)) * 0.12 * density;
    const mid = 0.5 * (lpL + lpR);
    const side = 0.5 * (lpL - lpR) * width;
    left[i] += (mid + side) * env;
    right[i] += (mid - side) * env;
  }

  return { left, right };
}

export interface StageCurveInfo {
  id: string;
  name: string;
  dspType: string;
  color: string;
  curve: number[];
  peakGain: number;
  minGain: number;
  maxGain: number;
  preamp: number;
  isVst: boolean;
  isMeasured?: boolean;
}

export interface TotalChainResponse {
  frequencies: number[];
  totalCurve: number[];
  stages: StageCurveInfo[];
  totalPreamp: number;
  minGain: number;
  maxGain: number;
}

const STAGE_PALETTE = [
  "#22d3ee", // cyan
  "#a855f7", // purple
  "#f59e0b", // amber
  "#10b981", // emerald
  "#ec4899", // pink
  "#3b82f6", // blue
  "#14b8a6", // teal
  "#f97316", // orange
];

export function calculateTotalChainResponse(
  chain: DspItemConfig[],
  frequencies: number[],
  sampleRate = 48000,
  vstResponses?: Record<string, number[]>
): TotalChainResponse {
  const totalCurve = new Array(frequencies.length).fill(0);
  const stages: StageCurveInfo[] = [];
  let totalPreamp = 0;
  let colorIdx = 0;

  for (const item of chain) {
    if (!item.enabled) continue;

    let stageCurve: number[] | null = null;
    let stagePreamp = 0;
    const isVst = item.dspType.startsWith("vst_");

    switch (item.dspType) {
      case "equalizer_apo_param": {
        stagePreamp = item.params.preamp ?? 0;
        stageCurve = calculateCombinedResponse(
          item.params.bands ?? [],
          stagePreamp,
          frequencies,
          sampleRate
        );
        break;
      }
      case "equalizer_31": {
        stagePreamp = item.params.preamp ?? 0;
        stageCurve = calculate31BandResponse(
          item.params.bands ?? [],
          stagePreamp,
          frequencies,
          sampleRate
        );
        break;
      }
      case "equalizer_apo_graphic": {
        stagePreamp = item.params.preamp ?? 0;
        stageCurve = calculateGraphicEqResponse(
          item.params.frequencies,
          item.params.bands ?? [],
          stagePreamp,
          frequencies,
          sampleRate
        );
        break;
      }
      case "equalizer_18": {
        stagePreamp = item.params.preamp ?? 0;
        stageCurve = calculate18BandResponse(
          item.params.bands ?? [],
          stagePreamp,
          frequencies,
          sampleRate
        );
        break;
      }
      case "crossfeed_bauer": {
        const fc = item.params.cutoffHz ?? 700;
        const feedDb = item.params.feedLevelDb ?? -4.5;
        stageCurve = calculateBauerCrossfeedResponse(fc, feedDb, frequencies);
        break;
      }
      case "crossfeed_meier": {
        const level = item.params.level ?? 3.0;
        const feedDb = -10.5 + Math.max(1, Math.min(5, level)) * 1.5;
        stageCurve = calculateBauerCrossfeedResponse(650, feedDb, frequencies);
        break;
      }
      case "replaygain": {
        stagePreamp = item.params.preampDb ?? 0;
        stageCurve = new Array(frequencies.length).fill(stagePreamp);
        break;
      }
      default: {
        if (isVst) {
          const measured = vstResponses ? vstResponses[item.id] : undefined;
          if (measured && measured.length === frequencies.length) {
            stageCurve = [...measured];
          } else {
            // Unmeasured VST defaults to flat 0 dB response
            stageCurve = new Array(frequencies.length).fill(0);
          }
        }
        break;
      }
    }

    if (stageCurve) {
      let maxAbs = 0;
      let stageMin = 0;
      let stageMax = 0;
      for (let i = 0; i < frequencies.length; i++) {
        const val = Number.isFinite(stageCurve[i]) ? stageCurve[i] : 0;
        stageCurve[i] = val;
        totalCurve[i] += val;
        const absVal = Math.abs(val);
        if (absVal > maxAbs) {
          maxAbs = absVal;
        }
        if (i === 0) {
          stageMin = val;
          stageMax = val;
        } else {
          if (val < stageMin) stageMin = val;
          if (val > stageMax) stageMax = val;
        }
      }
      totalPreamp += Number.isFinite(stagePreamp) ? stagePreamp : 0;

      stages.push({
        id: item.id,
        name: item.name,
        dspType: item.dspType,
        color: STAGE_PALETTE[colorIdx % STAGE_PALETTE.length],
        curve: stageCurve,
        peakGain: maxAbs,
        minGain: stageMin,
        maxGain: stageMax,
        preamp: stagePreamp,
        isVst,
        isMeasured: isVst ? !!(vstResponses && vstResponses[item.id]) : undefined,
      });

      colorIdx++;
    }
  }

  let minGain = 0;
  let maxGain = 0;
  for (let i = 0; i < totalCurve.length; i++) {
    const g = Number.isFinite(totalCurve[i]) ? totalCurve[i] : 0;
    totalCurve[i] = g;
    if (i === 0) {
      minGain = g;
      maxGain = g;
    } else {
      if (g < minGain) minGain = g;
      if (g > maxGain) maxGain = g;
    }
  }

  return {
    frequencies,
    totalCurve,
    stages,
    totalPreamp,
    minGain,
    maxGain,
  };
}


// ---------------------------------------------------------------------------
// Equalizer APO Configuration Parsers & Exporters
// ---------------------------------------------------------------------------
export interface EqualizerApoParsed {
  preamp: number;
  bands: ParametricBand[];
  graphicEqBands?: number[];
  graphicEqFrequencies?: number[];
  convolutionPath?: string;
}

export function parseEqualizerApoConfig(rawText: string): EqualizerApoParsed {
  const lines = rawText.split(/\r?\n/);
  let preamp = 0;
  const bands: ParametricBand[] = [];
  let convolutionPath: string | undefined = undefined;
  let graphicEqBands: number[] | undefined = undefined;
  let graphicEqFrequencies: number[] | undefined = undefined;

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;

    // 1. Preamp: -3.5 dB (also accept locale decimal comma)
    const preampMatch = trimmed.match(/^Preamp:\s*([+-]?\d+(?:[.,]\d+)?)/i);
    if (preampMatch) {
      preamp = parseFloat(preampMatch[1].replace(",", "."));
      continue;
    }

    // 2. Convolution: "path.wav"
    const convMatch = trimmed.match(/^Convolution:\s*["']?([^"']+)["']?/i);
    if (convMatch) {
      convolutionPath = convMatch[1].trim();
      continue;
    }

    // 3. GraphicEQ: 20 0; 25 1.5; ...
    if (trimmed.startsWith("GraphicEQ:")) {
      const parsedG = parseGraphicEqApo(trimmed);
      graphicEqBands = parsedG.bands;
      graphicEqFrequencies = parsedG.frequencies;
      continue;
    }

    // 4. Parametric Filter directive
    // Matches: Filter 1: ON PK Fc 1000 Hz Gain 3 dB Q 1.41
    // Matches: Filter: ON LSC Fc 105 Hz Gain 5.5 dB Q 0.71
    // Matches: Filter: ON HSC Fc 8000 Hz Gain -2.0 dB Q 0.71
    // Matches: Filter: ON LP Fc 18000 Hz Q 0.707
    // Matches: Filter: ON HP Fc 35 Hz
    // Matches: Filter: ON PEQ Fc 2500 Hz Gain -3.0 dB BW Oct 1.41
    const filterMatch = trimmed.match(
      /^Filter(?:\s+\d+)?:\s*(ON|OFF)\s+([A-Za-z0-9_]+)\s+(.+)$/i
    );
    if (filterMatch) {
      const enabled = filterMatch[1].toUpperCase() === "ON";
      const rawType = filterMatch[2].toUpperCase();
      const rest = filterMatch[3];

      let type: ParametricFilterType | null = null;
      if (rawType === "PK" || rawType === "PEQ" || rawType === "BELL") {
        type = "PK";
      } else if (rawType === "LS" || rawType === "LSC" || rawType === "LOWSHELF") {
        type = "LS";
      } else if (rawType === "HS" || rawType === "HSC" || rawType === "HIGHSHELF") {
        type = "HS";
      } else if (rawType === "LP" || rawType === "LOWPASS" || rawType === "LPQ") {
        type = "LP";
      } else if (rawType === "HP" || rawType === "HIGHPASS" || rawType === "HPQ") {
        type = "HP";
      } else if (rawType === "NO" || rawType === "NOTCH") {
        type = "NO";
      }

      if (type) {
        // Extract Fc
        const fcMatch = rest.match(/Fc\s+([+-]?\d+(?:[.,]\d+)?)/i);
        const freq = fcMatch ? parseFloat(fcMatch[1].replace(",", ".")) : 1000;

        // Extract Gain (optional, defaults to 0 for LP/HP/NO)
        const gainMatch = rest.match(/Gain\s+([+-]?\d+(?:[.,]\d+)?)/i);
        const gain = gainMatch ? parseFloat(gainMatch[1].replace(",", ".")) : 0;

        // Extract Q or BW
        const qMatch = rest.match(/Q\s+([+-]?\d+(?:[.,]\d+)?)/i);
        let q = qMatch ? parseFloat(qMatch[1].replace(",", ".")) : 0.707;
        if (!qMatch) {
          const bwMatch = rest.match(/BW\s+(?:Oct\s+)?([+-]?\d+(?:[.,]\d+)?)/i);
          if (bwMatch) {
            const bw = parseFloat(bwMatch[1].replace(",", "."));
            const p = Math.pow(2, bw);
            if (p > 1) {
              q = Math.sqrt(p) / (p - 1);
            }
          } else if (type === "PK") {
            q = 1.41;
          }
        }

        bands.push({
          id: `apo_${bands.length + 1}_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
          enabled,
          type,
          freq: Math.max(10, Math.min(24000, freq)),
          gain: Math.max(-30, Math.min(30, gain)),
          q: Math.max(0.1, Math.min(20, Math.round(q * 100) / 100)),
        });
      }
    }
  }

  return { preamp, bands, graphicEqBands, graphicEqFrequencies, convolutionPath };
}

export function exportEqualizerApoConfig(
  bands: ParametricBand[],
  preamp: number,
  convolutionPath?: string
): string {
  const lines: string[] = [];
  lines.push("# Wavedrift - Equalizer APO configuration");
  if (preamp !== 0) {
    lines.push(`Preamp: ${preamp > 0 ? "+" : ""}${preamp.toFixed(1)} dB`);
  } else {
    lines.push(`Preamp: 0.0 dB`);
  }

  let filterIndex = 1;
  for (const b of bands) {
    const status = b.enabled ? "ON" : "OFF";
    const type = b.type;
    const fc = Math.round(b.freq * 10) / 10;
    const gain = (b.gain >= 0 ? "+" : "") + b.gain.toFixed(1);
    const q = b.q.toFixed(2);
    lines.push(`Filter ${filterIndex}: ${status} ${type} Fc ${fc} Hz Gain ${gain} dB Q ${q}`);
    filterIndex++;
  }

  if (convolutionPath) {
    lines.push(`Convolution: "${convolutionPath}"`);
  }

  return lines.join("\n");
}

export function exportGraphicEqApo(bands: number[], preamp = 0, frequencies?: number[]): string {
  const freqs = frequencies ?? EQ31_FREQUENCIES_HZ;
  const parts: string[] = [];
  for (let i = 0; i < freqs.length; i++) {
    const freq = freqs[i];
    const val = bands[i] ?? 0;
    parts.push(`${freq} ${val.toFixed(1)}`);
  }
  const preampLine = `Preamp: ${preamp > 0 ? "+" : ""}${preamp.toFixed(1)} dB`;
  return `# Wavedrift - Equalizer APO GraphicEQ\n${preampLine}\nGraphicEQ: ${parts.join("; ")};`;
}

export function parseGraphicEqApo(line: string): { bands: number[]; frequencies: number[]; preamp?: number } {
  const rawLines = line.split(/\r?\n/);
  let preamp: number | undefined;
  let geqLine = line;
  for (const l of rawLines) {
    const trimmed = l.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const preMatch = trimmed.match(/^Preamp:\s*([+-]?\d+(?:[.,]\d+)?)\s*dB/i);
    if (preMatch) {
      preamp = parseFloat(preMatch[1].replace(",", "."));
    } else if (/^GraphicEQ:/i.test(trimmed)) {
      geqLine = trimmed;
    }
  }
  const clean = geqLine.replace(/^GraphicEQ:\s*/i, "");
  const pairs = clean.split(";");
  const freqGainMap: { freq: number; gain: number }[] = [];

  for (const p of pairs) {
    const parts = p.trim().split(/\s+/);
    if (parts.length >= 2) {
      const f = parseFloat(parts[0].replace(",", "."));
      const g = parseFloat(parts[1].replace(",", "."));
      if (!isNaN(f) && !isNaN(g) && f > 0) {
        freqGainMap.push({ freq: f, gain: Math.round(g * 10) / 10 });
      }
    }
  }

  if (freqGainMap.length === 0) {
    return { bands: Array(31).fill(0), frequencies: [...EQ31_FREQUENCIES_HZ], preamp };
  }

  // Sort points by frequency ascending
  freqGainMap.sort((a, b) => a.freq - b.freq);

  return {
    bands: freqGainMap.map((p) => p.gain),
    frequencies: freqGainMap.map((p) => p.freq),
    preamp,
  };
}

export interface EqCurveStats {
  /** Maximum boost above 0 dB across 20 Hz..20 kHz with Preamp = 0. */
  rawPeakDb: number;
  /** Resulting peak (dBFS relative to 0 dBFS unity input) including current Preamp. */
  effectivePeakDb: number;
  /** Amount of digital clipping above 0 dBFS (0 if safe). */
  clippingDb: number;
  /** Safe Preamp to keep maximum curve peak at -0.1 dBFS (<= 0, never boosts cuts). */
  recommendedPreampDb: number;
  /** Perceptual loudness delta (RMS energy across 200 Hz..4 kHz) including current Preamp. */
  loudnessOffsetDb: number;
  /** Preamp needed so EQ matches 0 dB perceived loudness for A/B comparison. */
  matchedPreampDb: number;
}

const STATS_BASE_FREQS = generateLogFrequencies(240, 20, 20000);

function computeCurveStats(
  zeroPreampCurve: number[],
  evalFreqs: number[],
  preampDb: number
): EqCurveStats {
  let rawPeakDb = -120;
  let midLinearSum = 0;
  let midCount = 0;

  for (let i = 0; i < evalFreqs.length; i++) {
    const db = Number.isFinite(zeroPreampCurve[i]) ? zeroPreampCurve[i] : 0;
    if (db > rawPeakDb) rawPeakDb = db;
    const f = evalFreqs[i];
    if (f >= 200 && f <= 4000) {
      midLinearSum += Math.pow(10, db / 10);
      midCount++;
    }
  }
  if (!Number.isFinite(rawPeakDb) || rawPeakDb < -119) rawPeakDb = 0;

  const midZeroPreampDb =
    midCount > 0 ? 10 * Math.log10(Math.max(1e-12, midLinearSum / midCount)) : 0;

  const safePreamp = Number.isFinite(preampDb) ? preampDb : 0;
  const effectivePeakDb = rawPeakDb + safePreamp;
  const clippingDb = Math.max(0, effectivePeakDb);
  const recommendedPreampDb =
    rawPeakDb > -0.1 ? Math.max(-24, Math.floor(-(rawPeakDb + 0.1) * 10) / 10) : 0;
  const loudnessOffsetDb = midZeroPreampDb + safePreamp;
  const matchedPreampDb = Math.max(-24, Math.min(18, Math.round(-midZeroPreampDb * 10) / 10));

  return {
    rawPeakDb: Math.round(rawPeakDb * 10) / 10,
    effectivePeakDb: Math.round(effectivePeakDb * 10) / 10,
    clippingDb: Math.round(clippingDb * 10) / 10,
    recommendedPreampDb,
    loudnessOffsetDb: Math.round(loudnessOffsetDb * 10) / 10,
    matchedPreampDb,
  };
}

export function analyzeParametricCurveStats(
  bands: ParametricBand[],
  preampDb: number
): EqCurveStats {
  const extraFreqs = bands
    .filter((b) => b.enabled && Number.isFinite(b.freq) && b.freq >= 20 && b.freq <= 20000)
    .map((b) => b.freq);
  const evalFreqs = extraFreqs.length > 0 ? [...STATS_BASE_FREQS, ...extraFreqs] : STATS_BASE_FREQS;
  const zeroCurve = calculateCombinedResponse(bands, 0, evalFreqs);
  return computeCurveStats(zeroCurve, evalFreqs, preampDb);
}

export function analyzeGraphicCurveStats(
  frequencies: number[],
  bands: number[],
  preampDb: number
): EqCurveStats {
  const evalFreqs =
    frequencies.length > 0 ? [...STATS_BASE_FREQS, ...frequencies] : STATS_BASE_FREQS;
  const zeroCurve = calculateGraphicEqResponse(frequencies, bands, 0, evalFreqs);
  return computeCurveStats(zeroCurve, evalFreqs, preampDb);
}

// ---------------------------------------------------------------------------
// DSP Output Device Routing & Active Profile Resolution Helpers
// ---------------------------------------------------------------------------
export const DSP_TARGET_ALL = "ALL";

export function normalizeDeviceKey(name: string | null | undefined): string {
  return (name ?? "").trim().replace(/\s+/g, " ").toLowerCase();
}

export function doesDeviceMatch(
  target: string | null | undefined,
  activeDevice: string | null | undefined,
): boolean {
  const normTarget = normalizeDeviceKey(target);
  if (!normTarget || normTarget === "all") return true;
  const normActive = normalizeDeviceKey(activeDevice);
  if (!normActive) return false;
  return normTarget === normActive;
}

/**
 * Returns true if the module's targetDevices routing matches `activeDevice`
 * (regardless of the module's manual `enabled` switch).
 */
export function isDspItemRoutedToDevice(
  item: Pick<DspItemConfig, "targetDevices">,
  activeDevice: string | null | undefined,
): boolean {
  const targets = item.targetDevices;
  if (!targets || targets.length === 0) return true;
  if (targets.some((t) => normalizeDeviceKey(t) === "all")) return true;
  const normActive = normalizeDeviceKey(activeDevice);
  if (!normActive) return false;
  return targets.some((t) => normalizeDeviceKey(t) === normActive);
}

/**
 * Filters a DSP chain down to modules eligible to run on `activeDevice`.
 * Modules with `enabled: false` stay disabled or excluded cleanly for audio engine dispatch.
 */
export function filterDspChainForDevice(
  chain: DspItemConfig[],
  activeDevice: string | null | undefined,
): DspItemConfig[] {
  return chain.filter((item) => item.enabled && isDspItemRoutedToDevice(item, activeDevice));
}

/**
 * Formats a concise human-readable label for a module's output device routing badge.
 */
export function formatDspTargetLabel(targetDevices?: string[]): string {
  if (!targetDevices || targetDevices.length === 0) return DSP_TARGET_ALL;
  const specific = targetDevices.filter((t) => {
    const k = normalizeDeviceKey(t);
    return k.length > 0 && k !== "all";
  });
  if (specific.length === 0) return DSP_TARGET_ALL;
  if (specific.length === 1) return specific[0];
  return trf("{0} устр.", specific.length);
}

export function cloneDspChain(chain: DspItemConfig[], renewIds = false): DspItemConfig[] {
  return chain.map((item, idx) => ({
    ...item,
    id: renewIds
      ? `dsp_${item.dspType}_${Date.now()}_${idx}_${Math.random().toString(36).slice(2, 6)}`
      : item.id,
    params: JSON.parse(JSON.stringify(item.params ?? {})),
    targetDevices:
      Array.isArray(item.targetDevices) && item.targetDevices.length > 0
        ? [...item.targetDevices]
        : undefined,
  }));
}

export interface AutoProfileSwitchResult {
  nextProfileId: string;
  nextChain: DspItemConfig[];
  nextFallbackProfileId: string | null;
}

/**
 * Resolves automatic DSP profile switching when the active physical output device changes.
 * - If a custom profile has `targetDevice` matching `activeOutputDevice`, activates it
 *   (remembering `currentProfileId` as fallback if it wasn't bound to a specific device).
 * - If no profile matches `activeOutputDevice`, and the currently active profile IS bound
 *   to another specific device, restores `fallbackProfileId` (if still present and unbound).
 */
export function resolveAutoProfileForDevice(params: {
  activeOutputDevice: string | null;
  profiles: DspPreset[];
  currentProfileId: string | null;
  fallbackProfileId: string | null;
  autoSwitchEnabled: boolean;
}): AutoProfileSwitchResult | null {
  const { activeOutputDevice, profiles, currentProfileId, fallbackProfileId, autoSwitchEnabled } = params;
  if (!autoSwitchEnabled || !activeOutputDevice || profiles.length === 0) {
    return null;
  }

  const matched = profiles.find(
    (p) =>
      p.targetDevice &&
      normalizeDeviceKey(p.targetDevice) !== "all" &&
      doesDeviceMatch(p.targetDevice, activeOutputDevice),
  );

  const currentProfile = profiles.find((p) => p.id === currentProfileId) ?? null;

  if (matched) {
    if (matched.id === currentProfileId) return null;
    const isCurrentUnbound = !currentProfile?.targetDevice || normalizeDeviceKey(currentProfile.targetDevice) === "all";
    return {
      nextProfileId: matched.id,
      nextChain: cloneDspChain(matched.chain, false),
      nextFallbackProfileId: isCurrentUnbound ? currentProfileId : fallbackProfileId,
    };
  }

  const currentIsBoundElsewhere = Boolean(
    currentProfile?.targetDevice &&
      normalizeDeviceKey(currentProfile.targetDevice) !== "all" &&
      !doesDeviceMatch(currentProfile.targetDevice, activeOutputDevice),
  );
  if (!currentIsBoundElsewhere) return null;

  const fallback =
    (fallbackProfileId &&
      profiles.find(
        (p) =>
          p.id === fallbackProfileId &&
          (!p.targetDevice || normalizeDeviceKey(p.targetDevice) === "all"),
      )) ||
    profiles.find((p) => !p.targetDevice || normalizeDeviceKey(p.targetDevice) === "all") ||
    null;

  if (!fallback || fallback.id === currentProfileId) return null;
  return {
    nextProfileId: fallback.id,
    nextChain: cloneDspChain(fallback.chain, false),
    nextFallbackProfileId: fallback.id,
  };
}
