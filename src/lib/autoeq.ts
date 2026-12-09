import defaultIndex from "../assets/autoeq_index.json";
import { EqualizerApoParsed, parseEqualizerApoConfig } from "./dsp";
import { trf } from "./i18n";
import { appStorage } from "./appStorage";

export interface AutoEqProfile {
  source: string;
  path: string;
}

export interface AutoEqHeadphoneModel {
  name: string;
  profiles: AutoEqProfile[];
}

const STORAGE_KEY_INDEX = "wavedrift_autoeq_index_v1";
const STORAGE_KEY_UPDATED = "wavedrift_autoeq_updated_at";
const AUTOEQ_INDEX_URL = "https://raw.githubusercontent.com/jaakkopasanen/AutoEq/master/results/INDEX.md";

let inMemoryIndex: AutoEqHeadphoneModel[] | null = null;
const profileTextCache = new Map<string, string>();

/**
 * Loads the AutoEq models index: from localStorage if user updated it, or bundled index fallback.
 */
export function getAutoEqIndex(): AutoEqHeadphoneModel[] {
  if (inMemoryIndex) {
    return inMemoryIndex;
  }

  try {
    const cached = appStorage.getItem(STORAGE_KEY_INDEX);
    if (cached) {
      const parsed = JSON.parse(cached);
      if (Array.isArray(parsed) && parsed.length > 0) {
        inMemoryIndex = parsed;
        return inMemoryIndex;
      }
    }
  } catch (e) {
    console.warn("Failed to load cached AutoEq index from localStorage, using bundled fallback:", e);
  }

  inMemoryIndex = defaultIndex as AutoEqHeadphoneModel[];
  return inMemoryIndex;
}

export function getAutoEqLastUpdated(): string | null {
  try {
    return appStorage.getItem(STORAGE_KEY_UPDATED);
  } catch {
    return null;
  }
}

/**
 * Parse a single markdown link line from AutoEq results/INDEX.md
 * Example: - [Sennheiser HD 600](./oratory1990/over-ear/Sennheiser%20HD%20600) by oratory1990
 */
export function parseAutoEqIndexLine(line: string): { name: string; path: string; source: string } | null {
  const trimmed = line.trim();
  if (!trimmed.startsWith("- [")) return null;

  const closeBracket = trimmed.indexOf("](");
  if (closeBracket === -1) return null;

  const name = trimmed.slice(3, closeBracket).trim();
  let rest = trimmed.slice(closeBracket + 2);
  if (rest.startsWith("./")) {
    rest = rest.slice(2);
  }

  let path: string;
  let source: string;
  if (rest.includes(") by ")) {
    const parts = rest.split(") by ");
    path = parts[0].trim();
    source = parts.slice(1).join(") by ").trim();
  } else {
    path = rest.replace(/\)+$/, "").trim();
    source = "AutoEq";
  }

  return { name, path, source };
}

/**
 * Updates the database index directly from jaakkopasanen/AutoEq on GitHub.
 */
export async function updateAutoEqIndexFromGithub(): Promise<{
  modelsCount: number;
  profilesCount: number;
  updatedAt: string;
}> {
  const resp = await fetch(AUTOEQ_INDEX_URL, { cache: "no-cache" });
  if (!resp.ok) {
    throw new Error(trf("Не удалось загрузить базу AutoEq: HTTP {0} {1}", resp.status, resp.statusText));
  }
  const text = await resp.text();
  const lines = text.split(/\r?\n/);

  const modelMap = new Map<string, AutoEqProfile[]>();
  let totalProfiles = 0;

  for (const line of lines) {
    const item = parseAutoEqIndexLine(line);
    if (item) {
      totalProfiles++;
      let existing = modelMap.get(item.name);
      if (!existing) {
        existing = [];
        modelMap.set(item.name, existing);
      }
      existing.push({ source: item.source, path: item.path });
    }
  }

  const sortedModels: AutoEqHeadphoneModel[] = Array.from(modelMap.entries())
    .map(([name, profiles]) => ({ name, profiles }))
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }));

  inMemoryIndex = sortedModels;
  const now = new Date().toLocaleString();

  try {
    appStorage.setItem(STORAGE_KEY_INDEX, JSON.stringify(sortedModels));
    appStorage.setItem(STORAGE_KEY_UPDATED, now);
  } catch (e) {
    console.warn("Failed to persist updated AutoEq index in localStorage:", e);
  }

  return {
    modelsCount: sortedModels.length,
    profilesCount: totalProfiles,
    updatedAt: now,
  };
}

/**
 * Searches the 6,000+ headphone models with instant multi-word matching and ranking.
 */
export function searchAutoEqModels(query: string, limit = 80): AutoEqHeadphoneModel[] {
  const index = getAutoEqIndex();
  const q = query.trim().toLowerCase();
  if (!q) {
    return index.slice(0, limit);
  }

  const qWords = q.split(/\s+/).filter(Boolean);
  const qNormalized = q.replace(/[^a-z0-9]/g, "");

  const exactMatches: AutoEqHeadphoneModel[] = [];
  const startsWithMatches: AutoEqHeadphoneModel[] = [];
  const allWordsMatches: AutoEqHeadphoneModel[] = [];
  const partialMatches: AutoEqHeadphoneModel[] = [];

  for (const item of index) {
    const nameLower = item.name.toLowerCase();
    const nameNormalized = nameLower.replace(/[^a-z0-9]/g, "");

    if (nameLower === q) {
      exactMatches.push(item);
      continue;
    }

    if (nameLower.startsWith(q)) {
      startsWithMatches.push(item);
      continue;
    }

    const allWords = qWords.every((w) => nameLower.includes(w));
    if (allWords) {
      allWordsMatches.push(item);
      continue;
    }

    if (qNormalized && nameNormalized.includes(qNormalized)) {
      partialMatches.push(item);
    }
  }

  return [...exactMatches, ...startsWithMatches, ...allWordsMatches, ...partialMatches].slice(0, limit);
}

/**
 * Fetches the Equalizer APO text profile (ParametricEQ.txt or GraphicEQ.txt) from GitHub or local cache.
 */
export async function fetchAutoEqProfileText(
  profile: AutoEqProfile,
  format: "parametric" | "graphic"
): Promise<string> {
  const cacheKey = `autoeq_cache_${profile.path}_${format}`;
  if (profileTextCache.has(cacheKey)) {
    return profileTextCache.get(cacheKey)!;
  }

  try {
    const local = appStorage.getItem(cacheKey);
    if (local) {
      profileTextCache.set(cacheKey, local);
      return local;
    }
  } catch {}

  const lastSeg = profile.path.split("/").pop() || "";
  const decodedFolder = decodeURIComponent(lastSeg);
  const suffix = format === "parametric" ? "ParametricEQ.txt" : "GraphicEQ.txt";
  const fileName = `${decodedFolder} ${suffix}`;
  const encodedFile = encodeURIComponent(fileName);
  const url = `https://raw.githubusercontent.com/jaakkopasanen/AutoEq/master/results/${profile.path}/${encodedFile}`;

  const resp = await fetch(url);
  if (!resp.ok) {
    throw new Error(trf("Ошибка загрузки профиля с GitHub (HTTP {0} {1})", resp.status, resp.statusText));
  }

  const text = await resp.text();
  profileTextCache.set(cacheKey, text);

  try {
    appStorage.setItem(cacheKey, text);
  } catch {}

  return text;
}

/**
 * Parses and returns Equalizer APO configuration from an AutoEq profile.
 */
export async function loadAndParseAutoEqProfile(
  profile: AutoEqProfile,
  format: "parametric" | "graphic"
): Promise<EqualizerApoParsed> {
  const text = await fetchAutoEqProfileText(profile, format);
  return parseEqualizerApoConfig(text);
}
