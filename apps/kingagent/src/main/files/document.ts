/** Common result of reading a document (PDF, Office, OpenDocument). */
export interface DocSection {
  /** "Page 3", "Slide 2", "Sheet 'Budget'", "Body", "Header" … */
  label: string;
  /** 1-based number of the page/slide/sheet, when the format has them. */
  index?: number;
  text: string;
}

export interface DocumentContent {
  format: string;
  /** Pages, slides or sheets in the whole document (not only the ones returned). */
  total?: number;
  unit?: "page" | "slide" | "sheet";
  metadata: Record<string, unknown>;
  sections: DocSection[];
  /** Things the reader could not represent (images, charts, unsupported features …). */
  warnings: string[];
}

/** Parse "1-3,5,8-" into a predicate over 1-based numbers. Empty/undefined selects everything. */
export function parseRange(spec: string | undefined, max: number): (n: number) => boolean {
  if (!spec || !spec.trim()) return () => true;
  const parts = spec
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  const ranges: Array<[number, number]> = [];
  for (const p of parts) {
    const m = /^(\d+)?\s*(-)?\s*(\d+)?$/.exec(p);
    if (!m || (!m[1] && !m[3])) throw new Error(`Invalid range "${p}". Use forms like "3", "2-5", "7-" or "1-3,6".`);
    const a = m[1] ? Number(m[1]) : 1;
    const b = m[2] ? (m[3] ? Number(m[3]) : max) : a;
    if (a < 1 || b < a) throw new Error(`Invalid range "${p}".`);
    ranges.push([a, b]);
  }
  return (n) => ranges.some(([a, b]) => n >= a && n <= b);
}
