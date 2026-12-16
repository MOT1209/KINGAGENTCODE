/** Instant commands (Phase 5.3, after Freefall): a small en/ar/de grammar the user types in the
 * Computer Workspace. A match becomes ordinary actions on the selected window and runs through
 * the same session (protected checks, verification, Stop); no model call, no key. Anything else
 * returns null: it is a task for the agent in chat. */
import type { ComputerAction } from "../../shared/computer";
import { shortcutAllowed } from "./policy";

const NOTCH = 120;
const DEFAULT_NOTCHES = 3;
const MAX_COUNT = 10;

const key = (windowId: string, ...keys: string[]): ComputerAction => ({ kind: "keyboard_shortcut", windowId, keys });

/** Phrase → actions; `n` is the optional trailing count (scrolls only). */
const RULES: Array<{ re: RegExp; build: (w: string, n: number) => ComputerAction[] }> = [
  { re: /^(scroll down|down|مرر لتحت|مرر للأسفل|مرر للاسفل|انزل|نزل|runter|nach unten)$/, build: (w, n) => [{ kind: "scroll", windowId: w, deltaY: NOTCH * DEFAULT_NOTCHES * n }] },
  { re: /^(scroll up|up|مرر لفوق|مرر للأعلى|مرر للاعلى|اطلع|طلع|hoch|nach oben)$/, build: (w, n) => [{ kind: "scroll", windowId: w, deltaY: -NOTCH * DEFAULT_NOTCHES * n }] },
  { re: /^(page down|صفحة لتحت|صفحة للأسفل|الصفحة التالية|seite runter|bild runter)$/, build: (w) => [key(w, "pagedown")] },
  { re: /^(page up|صفحة لفوق|صفحة للأعلى|الصفحة السابقة|seite hoch|bild hoch)$/, build: (w) => [key(w, "pageup")] },
  { re: /^(top|go to top|البداية|لأعلى الصفحة|nach ganz oben|anfang)$/, build: (w) => [key(w, "ctrl", "home")] },
  { re: /^(bottom|go to bottom|النهاية|لأسفل الصفحة|nach ganz unten|ende)$/, build: (w) => [key(w, "ctrl", "end")] },
  { re: /^(next tab|التبويب التالي|التاب التالي|nächster tab)$/, build: (w) => [key(w, "ctrl", "tab")] },
  { re: /^(find|search|بحث|ابحث|suchen)$/, build: (w) => [key(w, "ctrl", "f")] },
  { re: /^(undo|تراجع|rückgängig)$/, build: (w) => [key(w, "ctrl", "z")] },
  { re: /^(redo|إعادة|اعادة|wiederholen)$/, build: (w) => [key(w, "ctrl", "y")] },
  { re: /^(select all|تحديد الكل|alles auswählen)$/, build: (w) => [key(w, "ctrl", "a")] },
  { re: /^(copy|نسخ|انسخ|kopieren)$/, build: (w) => [key(w, "ctrl", "c")] },
  { re: /^(focus|bring to front|اظهر النافذة|أظهر النافذة|fokus|nach vorne)$/, build: (w) => [{ kind: "focus", windowId: w }] },
];

/** Lower-case, Arabic-Indic digits to ASCII, polite words and end punctuation dropped. */
function normalize(text: string): string {
  return text
    .normalize("NFKC")
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .toLowerCase()
    .replace(/^(please|bitte|لو سمحت|من فضلك)\s+|\s+(please|bitte|لو سمحت|من فضلك)$/g, "")
    .replace(/[.!؟?،,]+$/u, "")
    .replace(/\s+/g, " ")
    .trim();
}

export function parseInstant(text: string, windowId: string): ComputerAction[] | null {
  if (text.length > 100) return null;
  const s = normalize(text);
  // press <keys>: "press ctrl+f", "اضغط enter", "drücke tab"; only allowlisted shortcuts.
  const press = /^(press|اضغط|إضغط|drücke|druck)\s+([a-z+ ]{1,30})$/.exec(s);
  if (press) {
    const keys = press[2].split(/\s*\+\s*|\s+/).filter(Boolean);
    return shortcutAllowed(keys) ? [key(windowId, ...keys)] : null;
  }
  const count = /^(.*?)\s+(\d{1,2})$/.exec(s);
  const phrase = count ? count[1] : s;
  const n = count ? Number(count[2]) : 1;
  if (n < 1 || n > MAX_COUNT) return null;
  for (const r of RULES) {
    if (!r.re.test(phrase)) continue;
    const actions = r.build(windowId, n);
    // A count only means something for a scroll ("scroll down 3"), never "copy 3".
    if (count && actions[0]?.kind !== "scroll") return null;
    return actions;
  }
  return null;
}
