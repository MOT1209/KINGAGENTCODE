// Renderer side of the UI translations: a context with the active language and a `t` function.
import { createContext, useContext, useLayoutEffect, useMemo, type ReactNode } from "react";
import { dirOf, translate, translateOr, type Lang, type MessageKey, type Vars } from "../../shared/i18n";

export interface I18n {
  lang: Lang;
  dir: "ltr" | "rtl";
  /** Translate a known key. */
  t: (key: MessageKey, vars?: Vars) => string;
  /** Translate a key built at runtime, falling back to the given (English) text. */
  tx: (key: string, fallback: string, vars?: Vars) => string;
  /** Format a number for the active language (Latin digits are kept for code-adjacent values). */
  num: (n: number) => string;
  /** "just now", "5m ago", or a date. */
  ago: (iso: string) => string;
  time: (iso: string | number) => string;
}

export function makeI18n(lang: Lang): I18n {
  // Arabic UI with Western digits ("ar-u-nu-latn"): matches token counts, ports and versions shown nearby.
  const locale = lang === "ar" ? "ar-u-nu-latn" : lang === "de" ? "de" : "en";
  const t = (key: MessageKey, vars?: Vars) => translate(lang, key, vars);
  return {
    lang,
    dir: dirOf(lang),
    t,
    tx: (key, fallback, vars) => translateOr(lang, key, fallback, vars),
    num: (n) => n.toLocaleString(locale),
    ago: (iso) => {
      const s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000);
      if (s < 60) return t("common.justNow");
      if (s < 3600) return t("common.minutesAgo", { n: Math.floor(s / 60) });
      if (s < 86400) return t("common.hoursAgo", { n: Math.floor(s / 3600) });
      return new Date(iso).toLocaleDateString(locale);
    },
    time: (v) => new Date(v).toLocaleTimeString(locale),
  };
}

const Ctx = createContext<I18n>(makeI18n("en"));

export function I18nProvider({ lang, fontScale, children }: { lang: Lang; fontScale: number; children: ReactNode }) {
  const value = useMemo(() => makeI18n(lang), [lang]);
  // Before paint, so the first frame is already laid out in the right direction.
  useLayoutEffect(() => {
    const root = document.documentElement;
    root.lang = lang;
    root.dir = value.dir;
    root.style.setProperty("--font-scale", String(fontScale));
  }, [lang, value.dir, fontScale]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useT(): I18n {
  return useContext(Ctx);
}

/** The main process stores new sessions under this English title until the first message. */
const UNTITLED_SESSION = "New session";

export function sessionTitle(title: string, t: I18n["t"]): string {
  return title === UNTITLED_SESSION ? t("sessions.new") : title;
}
