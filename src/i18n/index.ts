import en from "./locales/en.json";
import pt from "./locales/pt.json";
import type { LanguageSetting, ResolvedLocale } from "../types";

const LOCALES: Record<ResolvedLocale, Record<string, string>> = { en, pt };

function detectRuntimeLocale(): string {
  try {
    const locMgr = (
      window as unknown as {
        LocalizationManager?: { GetPreferredLocales?: () => string[] };
      }
    )?.LocalizationManager;
    const steamLocales = locMgr?.GetPreferredLocales?.();
    if (Array.isArray(steamLocales) && steamLocales.length > 0 && steamLocales[0]) {
      return String(steamLocales[0]);
    }
  } catch {
    /* ignore */
  }
  if (typeof document !== "undefined" && document.documentElement?.lang) {
    return document.documentElement.lang;
  }
  if (typeof navigator !== "undefined" && navigator.language) {
    return navigator.language;
  }
  return "en";
}

export function resolveLocale(setting: LanguageSetting = "auto", explicitLang?: string): ResolvedLocale {
  if (setting === "pt" || setting === "en") {
    return setting;
  }
  const raw = (explicitLang ?? detectRuntimeLocale()).toLowerCase();
  if (raw.startsWith("pt") || raw.includes("portuguese") || raw.includes("brazilian")) {
    return "pt";
  }
  return "en";
}

export function translate(
  locale: ResolvedLocale,
  key: string,
  params?: Record<string, string | number>,
): string {
  const dict = LOCALES[locale] ?? LOCALES.en;
  let value = dict[key] ?? LOCALES.en[key] ?? key;
  if (params) {
    for (const [k, v] of Object.entries(params)) {
      value = value.replace(new RegExp(`\\{\\{${k}\\}\\}`, "g"), String(v));
    }
  }
  return value;
}

export function createTranslator(locale: ResolvedLocale) {
  return (key: string, params?: Record<string, string | number>) => translate(locale, key, params);
}
