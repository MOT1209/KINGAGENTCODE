// UI translations shared by the main process (menu) and the renderer.
// English is the source dictionary; every other language must define every key
// (enforced by the `Dictionary` type and by tests/i18n.test.ts).
import { en } from "./en";
import { ar } from "./ar";
import { de } from "./de";

export type Lang = "en" | "ar" | "de";
export type LanguagePref = "system" | Lang;
export type AgentLanguagePref = "auto" | Lang;
export type MessageKey = keyof typeof en;
export type Dictionary = Record<MessageKey, string>;
export type Vars = Record<string, string | number>;

export const LANGS: readonly Lang[] = ["en", "ar", "de"];
export const DICTIONARIES: Record<Lang, Dictionary> = { en, ar, de };
/** Native names, shown untranslated in the language picker. */
export const LANG_NATIVE_NAME: Record<Lang, string> = { en: "English", ar: "العربية", de: "Deutsch" };

export function isLang(v: unknown): v is Lang {
  return typeof v === "string" && (LANGS as readonly string[]).includes(v);
}

export function dirOf(lang: Lang): "ltr" | "rtl" {
  return lang === "ar" ? "rtl" : "ltr";
}

/** The UI language for a preference: "system" follows the OS locale (ar-* → Arabic, de-* → German). */
export function resolveLang(pref: LanguagePref | undefined, systemLocale: string | undefined): Lang {
  if (isLang(pref)) return pref;
  const base = (systemLocale ?? "").toLowerCase().split(/[-_]/)[0];
  return isLang(base) ? base : "en";
}

/** The language the agent should reply in: "auto" follows the UI language. */
export function resolveAgentLang(pref: AgentLanguagePref | undefined, uiLang: Lang): Lang {
  return isLang(pref) ? pref : uiLang;
}

function fill(text: string, vars?: Vars): string {
  if (!vars) return text;
  return text.replace(/\{(\w+)\}/g, (m, name: string) => (name in vars ? String(vars[name]) : m));
}

export function translate(lang: Lang, key: MessageKey, vars?: Vars): string {
  return fill(DICTIONARIES[lang][key] ?? en[key] ?? key, vars);
}

/**
 * Lookup for keys built at runtime (e.g. catalog filter ids): returns the fallback
 * text, normally the English label from a shared catalog, when the key is unknown.
 */
export function translateOr(lang: Lang, key: string, fallback: string, vars?: Vars): string {
  // In English the shared catalog's own label is the source of truth.
  if (lang === "en") return fill(fallback, vars);
  const dict = DICTIONARIES[lang] as Record<string, string>;
  return fill(dict[key] ?? fallback, vars);
}

/** The placeholders ({name}) a message uses, for consistency checks. */
export function placeholdersOf(text: string): string[] {
  return [...new Set([...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]!))].sort();
}
