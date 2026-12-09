/**
 * Text clean-up for pdf.js output (Gate 4O). Pure functions, no pdf.js import.
 *
 * - joinItems: builds page text from positioned text items, inserting a space only where
 *   there is a real horizontal gap (pdf.js splits words into fragments at kerning changes).
 * - fixArabicOrder: some producers (e.g. WeasyPrint) store Arabic in visual order, so pdf.js
 *   returns words with reversed letters. Detected from the text itself (logical Arabic has many
 *   words starting with "ال"; reversed text has many ending with "لا"), so correctly ordered
 *   Arabic is never touched.
 * - stripUnmappedGlyphs: glyphs whose font has no Unicode map come out as control characters
 *   mixed with random Latin/IPA/Cyrillic/Armenian letters. Only on text that contains such
 *   control characters, runs of these are removed (and the caller reports it).
 */

export interface PositionedItem {
  str?: string;
  hasEOL?: boolean;
  /** PDF text matrix [a, b, c, d, e, f]: e/f = position, |(a, b)| ≈ font size. */
  transform?: number[];
  width?: number;
}

export function joinItems(items: PositionedItem[]): string {
  let s = "";
  let prev: { x0: number; x1: number; y: number; size: number } | undefined;
  for (const it of items) {
    if (typeof it.str !== "string") continue;
    const t = it.transform;
    const size = t ? Math.hypot(t[0] ?? 0, t[1] ?? 0) || 10 : 10;
    const x0 = t?.[4] ?? 0;
    const x1 = x0 + (it.width ?? 0);
    const y = t?.[5] ?? 0;
    if (it.str) {
      if (prev && s && !s.endsWith("\n")) {
        if (Math.abs(y - prev.y) > Math.max(size, prev.size) * 0.5) s += "\n";
        else {
          // Gap between this fragment and the previous one, in either reading direction.
          const gap = x0 >= prev.x1 - 0.5 ? x0 - prev.x1 : prev.x0 - x1;
          if (gap > Math.min(size, prev.size) * 0.15 && !s.endsWith(" ") && !it.str.startsWith(" ")) s += " ";
        }
      }
      s += it.str;
      prev = { x0, x1, y, size };
    }
    if (it.hasEOL) {
      s += "\n";
      prev = undefined;
    }
  }
  return s
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/* ---------- Arabic visual order ---------- */

// Arabic letters and marks, without Arabic-Indic digits (digits read left to right).
const AR = "\\u0610-\\u061A\\u0620-\\u065F\\u066E-\\u06D3\\u06D5-\\u06EF\\u06FA-\\u06FF\\u0750-\\u077F\\uFB50-\\uFDFF\\uFE70-\\uFEFF";
const AR_WORD = new RegExp(`[${AR}]+`, "g");
const AR_RUN = new RegExp(`[${AR}]+(?:[ \\u00A0]+[${AR}]+)*`, "g");
const MARK = /[ؐ-ًؚ-ٰٟۖ-ۭ]/;

/** Whether the Arabic in this text looks stored in visual (reversed) order. */
export function arabicLooksReversed(text: string): boolean {
  let starts = 0;
  let ends = 0;
  for (const w of text.match(AR_WORD) ?? []) {
    if (w.length < 3) continue;
    if (w.startsWith("ال")) starts++;
    if (w.endsWith("لا")) ends++;
  }
  return ends >= 3 && ends > starts * 2;
}

/** Reverse a run by grapheme (base letter + its following marks), not by code unit. */
function reverseRun(run: string): string {
  const clusters: string[] = [];
  for (const ch of run) {
    if (MARK.test(ch) && clusters.length) clusters[clusters.length - 1] += ch;
    else clusters.push(ch);
  }
  return clusters.reverse().join("");
}

/** Put visually stored Arabic back into reading order; returns the text unchanged otherwise. */
export function fixArabicOrder(text: string): { text: string; fixed: boolean } {
  if (!arabicLooksReversed(text)) return { text, fixed: false };
  return { text: text.replace(AR_RUN, reverseRun), fixed: true };
}

/* ---------- unmapped glyphs ---------- */

const CONTROL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F]/;
// A "junk" character: a control character or a letter from the Latin-1 supplement up to Hebrew
// (Latin extended, IPA, Greek, Cyrillic, Armenian), or a rare Arabic honorific sign
// (U+0610–061A) left behind by unmapped glyphs. Runs may contain / _ . \ - between them.
const J = "\\u0000-\\u0008\\u000B\\u000C\\u000E-\\u001F\\u00C0-\\u05FF\\u0610-\\u061A";
// eslint-disable-next-line no-misleading-character-class -- single code points on purpose: unmapped marks are junk without a base
const JUNK_RUN = new RegExp(`[${J}](?:[${J}/_.\\\\\\-]*[${J}])?`, "g");

export function stripUnmappedGlyphs(text: string): { text: string; removed: number } {
  if (!CONTROL.test(text)) return { text, removed: 0 };
  let removed = 0;
  const out = text.replace(JUNK_RUN, (m) => {
    removed += m.length;
    return "";
  });
  return { text: out.replace(/[ \t]{2,}/g, " ").replace(/ +\n/g, "\n"), removed };
}
