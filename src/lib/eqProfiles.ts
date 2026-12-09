import { save as saveFileDialog } from "@tauri-apps/plugin-dialog";
import {
  parseEqualizerApoConfig,
  exportEqualizerApoConfig,
  exportGraphicEqApo,
  type ParametricBand,
} from "./dsp";
import { tr, trf } from "./i18n";
import { appStorage } from "./appStorage";
import { system } from "../api";

export interface CustomEqProfile {
  id: string;
  name: string;
  eqType: "parametric" | "graphic";
  source: "file" | "autoeq" | "manual" | "preset";
  preamp: number;
  bands?: ParametricBand[];
  graphicBands?: number[];
  graphicFrequencies?: number[];
  createdAt: number;
  notes?: string;
}

const STORAGE_KEY = "wavedrift.dsp.customEqProfiles";
const LAST_SELECTED_KEY = "wavedrift.dsp.lastSelectedProfileId";

export const BUILTIN_PROFILES: CustomEqProfile[] = [
  {
    id: "builtin_harman_over_ear",
    name: "Harman Target 2018 (Over-Ear)",
    eqType: "parametric",
    source: "preset",
    preamp: -4.0,
    bands: [
      { id: "b1", enabled: true, type: "LS", freq: 105, gain: 5.5, q: 0.71 },
      { id: "b2", enabled: true, type: "PK", freq: 200, gain: -1.0, q: 1.41 },
      { id: "b3", enabled: true, type: "PK", freq: 1200, gain: -1.5, q: 2.0 },
      { id: "b4", enabled: true, type: "PK", freq: 3000, gain: 2.5, q: 1.41 },
      { id: "b5", enabled: true, type: "HS", freq: 10000, gain: 1.5, q: 0.71 },
    ],
    createdAt: 1725000000000,
    notes: "Официальная кривая Harman Target Curve 2018 для полноразмерных наушников",
  },
  {
    id: "builtin_bass_boost",
    name: "Sub-Bass & Warmth Boost (+4.5 dB)",
    eqType: "parametric",
    source: "preset",
    preamp: -3.5,
    bands: [
      { id: "b1", enabled: true, type: "LS", freq: 80, gain: 4.5, q: 0.71 },
      { id: "b2", enabled: true, type: "PK", freq: 250, gain: -0.5, q: 1.41 },
      { id: "b3", enabled: true, type: "PK", freq: 1000, gain: 0.5, q: 2.0 },
      { id: "b4", enabled: true, type: "HS", freq: 10000, gain: 1.5, q: 0.71 },
    ],
    createdAt: 1725000000000,
    notes: "Глубокий акцент на суб-бас и теплоту вокала без потери прозрачности высоких",
  },
  {
    id: "builtin_vocal_clarity",
    name: "Vocal Clarity & Air",
    eqType: "parametric",
    source: "preset",
    preamp: -2.0,
    bands: [
      { id: "b1", enabled: true, type: "HP", freq: 40, gain: 0, q: 0.71 },
      { id: "b2", enabled: true, type: "PK", freq: 250, gain: -1.5, q: 1.0 },
      { id: "b3", enabled: true, type: "PK", freq: 3000, gain: 2.5, q: 1.41 },
      { id: "b4", enabled: true, type: "HS", freq: 8000, gain: 2.0, q: 0.71 },
    ],
    createdAt: 1725000000000,
    notes: "Улучшение разборчивости речи и вокала, удаление гула на низких частотах",
  },
];

export function getSavedEqProfiles(): CustomEqProfile[] {
  try {
    const raw = appStorage.getItem(STORAGE_KEY);
    if (!raw) return BUILTIN_PROFILES;
    const parsed: CustomEqProfile[] = JSON.parse(raw);
    const customOnly = parsed.filter((p) => !p.id.startsWith("builtin_"));
    return [...BUILTIN_PROFILES, ...customOnly];
  } catch {
    return BUILTIN_PROFILES;
  }
}

export function saveEqProfile(
  profile: Omit<CustomEqProfile, "id" | "createdAt"> & { id?: string; createdAt?: number }
): CustomEqProfile {
  const current = getSavedEqProfiles().filter((p) => !p.id.startsWith("builtin_"));
  const id = profile.id || `eq_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  const fullProfile: CustomEqProfile = {
    ...profile,
    id,
    createdAt: profile.createdAt || Date.now(),
  };

  const existingIdx = current.findIndex((p) => p.id === id);
  let updated: CustomEqProfile[];
  if (existingIdx !== -1) {
    updated = [...current];
    updated[existingIdx] = fullProfile;
  } else {
    updated = [fullProfile, ...current];
  }
  appStorage.setItem(STORAGE_KEY, JSON.stringify(updated));
  return fullProfile;
}

export function deleteEqProfile(id: string): void {
  const current = getSavedEqProfiles().filter((p) => !p.id.startsWith("builtin_"));
  const updated = current.filter((p) => p.id !== id);
  appStorage.setItem(STORAGE_KEY, JSON.stringify(updated));
}

export function getLastSelectedProfileId(): string | null {
  return appStorage.getItem(LAST_SELECTED_KEY);
}

export function setLastSelectedProfileId(id: string): void {
  appStorage.setItem(LAST_SELECTED_KEY, id);
}

export function parseApoTextToProfile(
  name: string,
  rawText: string,
  source: "file" | "autoeq" | "manual" = "file",
): CustomEqProfile {
  const parsed = parseEqualizerApoConfig(rawText);

  if (parsed.graphicEqBands && parsed.bands.length === 0) {
    return {
      id: `eq_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      name,
      eqType: "graphic",
      source,
      preamp: parsed.preamp,
      graphicBands: parsed.graphicEqBands,
      graphicFrequencies: parsed.graphicEqFrequencies,
      createdAt: Date.now(),
      notes: trf("Импортировано из файла GraphicEQ Equalizer APO ({0} полос)", parsed.graphicEqBands.length),
    };
  }

  return {
    id: `eq_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    name,
    eqType: "parametric",
    source,
    preamp: parsed.preamp,
    bands: parsed.bands,
    createdAt: Date.now(),
    notes: trf("Импортировано из файла Equalizer APO ({0} полос)", parsed.bands.length),
  };
}

export async function readApoFileToProfile(file: File): Promise<CustomEqProfile> {
  const text = await file.text();
  const cleanName = file.name.replace(/\.[^/.]+$/, "");
  const profile = parseApoTextToProfile(cleanName, text, "file");
  return saveEqProfile(profile);
}

export function downloadProfileAsFile(profile: CustomEqProfile): void {
  let content = "";
  if (profile.eqType === "parametric" && profile.bands) {
    content = exportEqualizerApoConfig(profile.bands, profile.preamp);
  } else if (profile.eqType === "graphic" && profile.graphicBands) {
    content = exportGraphicEqApo(profile.graphicBands, profile.preamp);
  } else {
    return;
  }

  const blob = new Blob([content], { type: "text/plain;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  const sanitizedName = profile.name.replace(/[/\\?%*:|"<>]/g, "_");
  a.href = url;
  a.download = `${sanitizedName}_EqualizerAPO.txt`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

/**
 * Opens a native Save dialog and exports an Equalizer APO `.txt` configuration file.
 * Returns the saved path, or `null` if cancelled by user.
 */
export async function saveApoTextFile(
  content: string,
  defaultFilename = "EqualizerAPO_config.txt",
): Promise<string | null> {
  const selectedPath = await saveFileDialog({
    title: tr("Сохранить конфигурацию Equalizer APO (.txt)"),
    defaultPath: defaultFilename,
    filters: [
      { name: "Equalizer APO Config (*.txt)", extensions: ["txt"] },
      { name: tr("Все файлы (*.*)"), extensions: ["*"] },
    ],
  });

  if (!selectedPath) {
    return null;
  }

  await system.writeTextFile(selectedPath, content);
  return selectedPath;
}
