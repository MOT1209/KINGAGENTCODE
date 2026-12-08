// UI language for text the main process shows to the user (errors, notices,
// approval requests, test results). It follows the UI language setting; the
// default is English so modules used without Electron (tests) stay English.
// Text sent to the model (tool results, feedback) stays English on purpose.
import { translate, type Lang, type MessageKey, type Vars } from "../shared/i18n";

let current: Lang = "en";

export function setMainLanguage(lang: Lang): void {
  current = lang;
}

export function mainLanguage(): Lang {
  return current;
}

/** Translate a message into the current UI language. */
export function tm(key: MessageKey, vars?: Vars): string {
  return translate(current, key, vars);
}
