import { useSyncExternalStore } from "react";
import { invoke } from "@tauri-apps/api/core";
import { UK_DICT } from "./locales/uk";
import { EN_DICT } from "./locales/en";
import { appStorage } from "./appStorage";

export type AppLanguage = "ru" | "uk" | "en";

export const APP_LANGUAGE_STORAGE_KEY = "wavedrift.language.v1";

export const APP_LANGUAGE_OPTIONS: ReadonlyArray<{
  id: AppLanguage;
  code: string;
  label: string;
}> = [
  { id: "en", code: "EN", label: "English" },
  { id: "uk", code: "UK", label: "Українська" },
  { id: "ru", code: "RU", label: "Русский" },
];

const listeners = new Set<() => void>();

function syncBackendLanguage(lang: AppLanguage): void {
  if (typeof window === "undefined") return;
  const internals = (window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
  if (!internals) return;
  void invoke("set_app_language", { lang }).catch(() => {});
}

function normalizeLanguage(raw: unknown): AppLanguage {
  if (raw === "uk" || raw === "en" || raw === "ru") return raw;
  return "en";
}

function readInitialLanguage(): AppLanguage {
  try {
    const direct = appStorage.getItem(APP_LANGUAGE_STORAGE_KEY);
    if (direct === "ru" || direct === "uk" || direct === "en") {
      return direct;
    }
    const rawSettings = appStorage.getItem("wavedrift.settings.v1");
    if (rawSettings) {
      const parsed = JSON.parse(rawSettings) as { language?: unknown };
      if (parsed && typeof parsed === "object" && parsed.language !== undefined) {
        return normalizeLanguage(parsed.language);
      }
    }
  } catch {
    /* ignore storage failures */
  }
  return "en";
}

let currentLanguage: AppLanguage = typeof window !== "undefined" ? readInitialLanguage() : "en";

if (typeof document !== "undefined") {
  document.documentElement.lang = currentLanguage;
}

if (typeof window !== "undefined") {
  window.addEventListener("storage", (e) => {
    if (e.key === APP_LANGUAGE_STORAGE_KEY && e.newValue) {
      const next = normalizeLanguage(e.newValue);
      if (next !== currentLanguage) {
        currentLanguage = next;
        document.documentElement.lang = next;
        listeners.forEach((cb) => cb());
      }
    } else if (e.key === "wavedrift.settings.v1" && e.newValue) {
      try {
        const parsed = JSON.parse(e.newValue) as { language?: unknown };
        if (parsed?.language) {
          const next = normalizeLanguage(parsed.language);
          if (next !== currentLanguage) {
            currentLanguage = next;
            document.documentElement.lang = next;
            listeners.forEach((cb) => cb());
          }
        }
      } catch {
        /* ignore */
      }
    }
  });
}

export function refreshLanguageFromStorage(): void {
  const next = readInitialLanguage();
  syncBackendLanguage(next);
  if (next !== currentLanguage) {
    currentLanguage = next;
    if (typeof document !== "undefined") {
      document.documentElement.lang = next;
    }
    listeners.forEach((cb) => cb());
  }
}

export function getAppLanguage(): AppLanguage {
  return currentLanguage;
}

export function setAppLanguage(lang: AppLanguage): void {
  const next = normalizeLanguage(lang);
  currentLanguage = next;
  try {
    appStorage.setItem(APP_LANGUAGE_STORAGE_KEY, next);
  } catch {
    /* ignore */
  }
  if (typeof document !== "undefined") {
    document.documentElement.lang = next;
  }
  syncBackendLanguage(next);
  listeners.forEach((cb) => cb());
}

function subscribeLanguage(cb: () => void): () => void {
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
}

export function useLanguage(): AppLanguage {
  return useSyncExternalStore(subscribeLanguage, getAppLanguage, getAppLanguage);
}

export function getIntlLocale(lang: AppLanguage = currentLanguage): string {
  if (lang === "uk") return "uk-UA";
  if (lang === "en") return "en-US";
  return "ru-RU";
}

function decodeHtmlEntities(s: string): string {
  if (!s.includes("&")) return s;
  return s
    .replace(/&laquo;/g, "«")
    .replace(/&raquo;/g, "»")
    .replace(/&mdash;/g, "—")
    .replace(/&ndash;/g, "–")
    .replace(/&rarr;/g, "→")
    .replace(/&larr;/g, "←")
    .replace(/&bull;/g, "•")
    .replace(/&hellip;/g, "…")
    .replace(/&nbsp;/g, " ");
}

const DICTS: Record<Exclude<AppLanguage, "ru">, Record<string, string>> = {
  uk: UK_DICT,
  en: EN_DICT,
};

export function tr(ruText: string, lang: AppLanguage = currentLanguage): string {
  if (!ruText || lang === "ru") return ruText;
  const dict = DICTS[lang];
  const direct = dict[ruText];
  if (direct !== undefined) return direct;

  const decoded = decodeHtmlEntities(ruText);
  if (decoded !== ruText && dict[decoded] !== undefined) {
    return dict[decoded];
  }

  const trimmed = decoded.trim();
  if (trimmed && dict[trimmed] !== undefined) {
    const leadMatch = ruText.match(/^\s*/);
    const trailMatch = ruText.match(/\s*$/);
    return `${leadMatch ? leadMatch[0] : ""}${dict[trimmed]}${trailMatch ? trailMatch[0] : ""}`;
  }
  return ruText;
}

export function trf(ruTemplate: string, ...args: ReadonlyArray<unknown>): string {
  const translated = tr(ruTemplate);
  return translated.replace(/\{(\d+)\}/g, (_, idxStr: string) => {
    const idx = Number(idxStr);
    const val = args[idx];
    return val !== undefined ? String(val) : `{${idxStr}}`;
  });
}

export function pluralForm(
  count: number,
  ru: readonly [string, string, string],
  uk: readonly [string, string, string],
  en: readonly [string, string],
  lang: AppLanguage = currentLanguage,
): string {
  const abs = Math.abs(Math.trunc(count));
  if (lang === "en") {
    return abs === 1 ? en[0] : en[1];
  }
  const forms = lang === "uk" ? uk : ru;
  const rem10 = abs % 10;
  const rem100 = abs % 100;
  if (rem10 === 1 && rem100 !== 11) return forms[0];
  if (rem10 >= 2 && rem10 <= 4 && (rem100 < 10 || rem100 >= 20)) return forms[1];
  return forms[2];
}
