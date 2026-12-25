import { useCallback } from "react";
import { create } from "zustand";
import { api, isTauriRuntime } from "../lib/tauri";
import { en } from "./locales/en";
import { zhCN, type MessageKey } from "./locales/zh-CN";

export type Locale = "zh-CN" | "en";
export type { MessageKey };

export const SUPPORTED_LOCALES: ReadonlyArray<{ code: Locale; label: string }> = [
  { code: "zh-CN", label: "简体中文" },
  { code: "en", label: "English" },
];

const LOCALE_STORAGE_KEY = "encore:locale";

const MESSAGES: Record<Locale, Record<MessageKey, string>> = {
  "zh-CN": zhCN,
  en,
};

function readInitialLocale(): Locale {
  try {
    const saved = window.localStorage.getItem(LOCALE_STORAGE_KEY);
    if (saved === "zh-CN" || saved === "en") return saved;
  } catch {
    // Ignore storage access errors
  }
  if (typeof navigator !== "undefined" && navigator.language) {
    return navigator.language.toLowerCase().startsWith("zh") ? "zh-CN" : "en";
  }
  return "zh-CN";
}

function applyLocaleToDocument(locale: Locale): void {
  if (typeof document !== "undefined") {
    document.documentElement.lang = locale;
  }
}

export function syncNativeLocale(locale: Locale): void {
  if (!isTauriRuntime()) return;
  void api.setLocale(locale).catch(() => {});
}

const initialLocale = readInitialLocale();
applyLocaleToDocument(initialLocale);

interface I18nState {
  locale: Locale;
  setLocale: (locale: Locale) => void;
}

export const useI18nStore = create<I18nState>((set, get) => ({
  locale: initialLocale,
  setLocale: (locale) => {
    if (get().locale === locale) return;
    try {
      window.localStorage.setItem(LOCALE_STORAGE_KEY, locale);
    } catch {
      // Ignore storage access errors
    }
    applyLocaleToDocument(locale);
    syncNativeLocale(locale);
    set({ locale });
  },
}));

export function getLocale(): Locale {
  return useI18nStore.getState().locale;
}

export function translate(
  locale: Locale,
  key: MessageKey,
  params?: Record<string, string | number>,
): string {
  let text = MESSAGES[locale][key] ?? zhCN[key];
  if (!params) return text;
  for (const [k, v] of Object.entries(params)) {
    text = text.replaceAll(`{${k}}`, String(v));
  }
  return text;
}

export function t(
  key: MessageKey,
  params?: Record<string, string | number>,
): string {
  return translate(getLocale(), key, params);
}

export function useI18n() {
  const locale = useI18nStore((s) => s.locale);
  const setLocale = useI18nStore((s) => s.setLocale);
  const boundT = useCallback(
    (
      key: MessageKey,
      params?: Record<string, string | number>,
    ): string => translate(locale, key, params),
    [locale],
  );
  return { locale, setLocale, t: boundT };
}
