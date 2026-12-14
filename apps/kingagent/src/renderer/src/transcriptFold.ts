import type { TranscriptItem } from "../../shared/types";

/**
 * Finished turns fold their tool calls and reasoning behind one "Worked for 7.4s" line, placed
 * where the first of them was (T3 Code style). Answers, warnings and errors stay visible.
 */
export function foldTurns(items: TranscriptItem[]): { lineAt: Map<number, number>; folded: Map<number, number> } {
  const lineAt = new Map<number, number>(); // index where the line is drawn -> index of its "worked" item
  const folded = new Map<number, number>(); // folded item index -> index of its "worked" item
  let start = 0;
  items.forEach((item, i) => {
    if (item.kind === "user") start = i + 1;
    if (item.kind !== "worked") return;
    let first = -1;
    for (let j = start; j < i; j++) {
      const k = items[j]!.kind;
      if (k === "tool" || k === "thinking") {
        if (first < 0) first = j;
        folded.set(j, i);
      }
    }
    lineAt.set(first < 0 ? i : first, i);
    start = i + 1;
  });
  return { lineAt, folded };
}

export function formatDuration(ms: number): string {
  const s = ms / 1000;
  if (s < 60) return `${s < 10 ? s.toFixed(1) : Math.round(s)}s`;
  const m = Math.floor(s / 60);
  return `${m}m ${Math.round(s - m * 60)}s`;
}
