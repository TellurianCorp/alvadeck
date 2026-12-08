import en from "./locales/en.json";
import ja from "./locales/ja.json";
import pt from "./locales/pt.json";
import zh from "./locales/zh.json";
import type { LanguageSetting, ResolvedLocale } from "../types";

const LOCALES: Record<ResolvedLocale, Record<string, string>> = { en, pt, ja, zh };

export function resolveLocale(setting: LanguageSetting = "auto", browserLang?: string): ResolvedLocale {
  if (setting !== "auto") {
    return setting;
  }
  const raw = (browserLang ?? (typeof navigator !== "undefined" ? navigator.language : "en")).toLowerCase();
  if (raw.startsWith("pt")) return "pt";
  if (raw.startsWith("ja")) return "ja";
  if (raw.startsWith("zh")) return "zh";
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
