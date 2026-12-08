import { afterEach, describe, expect, it } from "vitest";
import { ar } from "../src/shared/i18n/ar";
import { en } from "../src/shared/i18n/en";
import { de } from "../src/shared/i18n/de";
import { LANGS, LANG_NATIVE_NAME, dirOf, placeholdersOf, resolveAgentLang, resolveLang, translate, translateOr } from "../src/shared/i18n";
import { clampFontScale, defaultSettings, normalizeSettings } from "../src/main/settings";
import { buildSystemPrompt } from "../src/main/agent/systemPrompt";
import type { ProjectSummary } from "../src/shared/types";
import { mainLanguage, setMainLanguage, tm } from "../src/main/i18n";
import { httpStatusError } from "../src/main/agent/providers/openaiCompatible";
import { ProviderError } from "../src/main/agent/providers/types";
import { HttpJsonError } from "../src/main/httpJson";
import { testResultFromError } from "../src/main/opencode";

describe("translations", () => {
  const keys = Object.keys(en) as Array<keyof typeof en>;

  it("Arabic defines every English key, with no extra or empty entries", () => {
    expect(Object.keys(ar).sort()).toEqual([...keys].sort());
    for (const k of keys) expect(ar[k].trim(), k).not.toBe("");
  });

  it("keeps the same {placeholders} in every language", () => {
    for (const k of keys) expect(placeholdersOf(ar[k]), k).toEqual(placeholdersOf(en[k]));
  });

  it("actually translates the interface (Arabic script in most entries)", () => {
    const arabic = keys.filter((k) => /[\u0600-\u06FF]/.test(ar[k]));
    expect(arabic.length / keys.length).toBeGreaterThan(0.85);
  });

  it("fills placeholders and leaves unknown ones visible", () => {
    expect(translate("en", "git.changes", { n: 3 })).toBe("Changes (3)");
    expect(translate("ar", "git.changes", { n: 3 })).toBe("التغييرات (3)");
    expect(translate("en", "git.changes")).toBe("Changes ({n})");
  });

  it("runtime keys fall back to the shared catalog label; English always uses that label", () => {
    expect(translateOr("ar", "models.filter.free", "Verified Free")).toBe("مجاني موثّق");
    expect(translateOr("en", "models.filter.free", "Verified Free")).toBe("Verified Free");
    expect(translateOr("ar", "models.filter.does-not-exist", "Fallback")).toBe("Fallback");
  });
});

describe("language resolution", () => {
  it("follows the OS locale for the system preference", () => {
    expect(resolveLang("system", "ar-SA")).toBe("ar");
    expect(resolveLang("system", "AR")).toBe("ar");
    expect(resolveLang("system", "en-US")).toBe("en");
    expect(resolveLang("system", "fr")).toBe("en");
    expect(resolveLang(undefined, undefined)).toBe("en");
  });
  it("an explicit choice wins over the OS locale", () => {
    expect(resolveLang("en", "ar-EG")).toBe("en");
    expect(resolveLang("ar", "en-US")).toBe("ar");
  });
  it("the agent language follows the UI unless set", () => {
    expect(resolveAgentLang("auto", "ar")).toBe("ar");
    expect(resolveAgentLang(undefined, "en")).toBe("en");
    expect(resolveAgentLang("en", "ar")).toBe("en");
  });
  it("Arabic is right to left", () => {
    expect(dirOf("ar")).toBe("rtl");
    expect(dirOf("en")).toBe("ltr");
  });
});

describe("language and appearance settings", () => {
  it("older settings files get the new defaults", () => {
    const s = normalizeSettings({ theme: "light" });
    expect(s).toMatchObject({ theme: "light", language: "system", agentLanguage: "auto", fontScale: 1, defaultSessionMode: "plan" });
    expect(defaultSettings()).toMatchObject({ language: "system", agentLanguage: "auto", fontScale: 1, defaultSessionMode: "plan" });
  });
  it("keeps valid choices and replaces invalid ones", () => {
    expect(normalizeSettings({ language: "ar", agentLanguage: "en", fontScale: 1.1, defaultSessionMode: "build" })).toMatchObject({
      language: "ar",
      agentLanguage: "en",
      fontScale: 1.1,
      // "build" from before 0.3.3 becomes "manual", which asks exactly as "build" did.
      defaultSessionMode: "manual",
    });
    for (const m of ["auto", "acceptEdits", "plan", "manual"] as const) expect(normalizeSettings({ defaultSessionMode: m }).defaultSessionMode).toBe(m);
    const bad = normalizeSettings({ language: "fr", agentLanguage: 3, fontScale: "big", defaultSessionMode: "yolo" } as never);
    expect(bad).toMatchObject({ language: "system", agentLanguage: "auto", fontScale: 1, defaultSessionMode: "plan" });
  });
  it("clamps the text size", () => {
    expect(clampFontScale(5)).toBe(1.25);
    expect(clampFontScale(0.1)).toBe(0.9);
    expect(clampFontScale(Number.NaN)).toBe(1);
  });
  it("normalizing is idempotent", () => {
    const once = normalizeSettings({ language: "ar", fontScale: 1.25 });
    expect(normalizeSettings(JSON.parse(JSON.stringify(once)))).toEqual(once);
  });
});

describe("agent reply language", () => {
  const summary: ProjectSummary = {
    root: "C:/p",
    name: "p",
    fileCount: 1,
    truncated: false,
    topExtensions: [],
    manifests: [],
    readmeExcerpt: "",
    isGitRepo: false,
    branch: null,
  };
  const base = { summary, mode: "manual" as const, reaAvailable: false, runsOwnTools: false, platform: "win32" as const };
  it("asks for Arabic replies only when requested", () => {
    expect(buildSystemPrompt({ ...base, replyLanguage: "ar" })).toContain("in Arabic");
    expect(buildSystemPrompt({ ...base, replyLanguage: "en" })).not.toContain("in Arabic");
    expect(buildSystemPrompt(base)).not.toContain("## Language");
  });
});

describe("main-process messages", () => {
  afterEach(() => setMainLanguage("en"));

  it("default to English, so behaviour without Electron is unchanged", () => {
    expect(mainLanguage()).toBe("en");
    expect(tm("main.agent.busy")).toBe("The agent is already working in this session.");
  });

  it("follow the UI language once it is set", () => {
    setMainLanguage("ar");
    expect(tm("main.agent.busy")).toBe(ar["main.agent.busy"]);
    expect(tm("main.test.timeout", { model: "m", seconds: 60 })).toContain("60");
  });

  it("keep the error status when the message is translated", () => {
    setMainLanguage("ar");
    const rejected = httpStatusError("X", 401, "", undefined);
    expect(rejected.message).toMatch(/[\u0600-\u06FF]/);
    expect(rejected.status).toBe("INVALID_API_KEY");
    expect(httpStatusError("X", 404, "", undefined).status).toBe("INVALID_ENDPOINT");

    const timeout = new HttpJsonError(tm("main.net.timeout", { label: "X", host: "h", seconds: 5 }), undefined, "", true, true);
    expect(testResultFromError(timeout, Date.now()).status).toBe("SERVICE_UNAVAILABLE");
    const refused = new HttpJsonError(tm("main.net.refused", { host: "h" }), undefined, "", true);
    expect(testResultFromError(refused, Date.now()).status).toBe("INVALID_ENDPOINT");
    const unknownModel = new ProviderError(tm("main.provider.ocNotInCatalog", { model: "m", catalog: "c" }), "MODEL_NOT_FOUND");
    expect(testResultFromError(unknownModel, Date.now()).status).toBe("MODEL_NOT_FOUND");
  });
});

describe("German", () => {
  const keys = Object.keys(en) as Array<keyof typeof en>;

  it("defines every English key, with no extra or empty entries", () => {
    expect(Object.keys(de).sort()).toEqual([...keys].sort());
    for (const k of keys) expect(de[k].trim(), k).not.toBe("");
  });

  it("keeps the same {placeholders} as English", () => {
    for (const k of keys) expect(placeholdersOf(de[k]), k).toEqual(placeholdersOf(en[k]));
  });

  it("actually translates the interface (most entries differ from English)", () => {
    const translated = keys.filter((k) => de[k] !== en[k]);
    expect(translated.length / keys.length).toBeGreaterThan(0.85);
  });

  it("is offered, resolved from de-* locales and left to right", () => {
    expect(LANGS).toContain("de");
    expect(LANG_NATIVE_NAME.de).toBe("Deutsch");
    expect(resolveLang("system", "de-DE")).toBe("de");
    expect(resolveLang("system", "de_AT")).toBe("de");
    expect(resolveLang("de", "ar-EG")).toBe("de");
    expect(resolveAgentLang("auto", "de")).toBe("de");
    expect(dirOf("de")).toBe("ltr");
    expect(translate("de", "git.changes", { n: 2 })).toBe("Änderungen (2)");
  });

  it("settings keep a German choice; older files are unchanged", () => {
    expect(normalizeSettings({ language: "de", agentLanguage: "de" })).toMatchObject({ language: "de", agentLanguage: "de" });
    expect(normalizeSettings({ language: "ar" })).toMatchObject({ language: "ar", agentLanguage: "auto" });
    expect(normalizeSettings({ language: "de-DE" } as never)).toMatchObject({ language: "system" });
  });

  it("main-process messages follow German", () => {
    setMainLanguage("de");
    try {
      expect(tm("main.agent.cancelled")).toBe("Aufgabe abgebrochen.");
    } finally {
      setMainLanguage("en");
    }
  });

  it("asks the agent for German replies only when requested", () => {
    const summary: ProjectSummary = {
      root: "C:/p",
      name: "p",
      fileCount: 1,
      truncated: false,
      topExtensions: [],
      manifests: [],
      readmeExcerpt: "",
      isGitRepo: false,
      branch: null,
    };
    const base = { summary, mode: "manual" as const, reaAvailable: false, runsOwnTools: false, platform: "win32" as const };
    expect(buildSystemPrompt({ ...base, replyLanguage: "de" })).toContain("in German");
    expect(buildSystemPrompt({ ...base, replyLanguage: "ar" })).not.toContain("in German");
  });
});
