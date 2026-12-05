import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import type { ToolLogEntry } from "../shared/types";

const MEMORY_LIMIT = 500;
const OUTPUT_LIMIT = 4_000;

/** Append-only record of every tool execution, kept on disk as JSON Lines. */
export class ToolLog {
  private readonly entries: ToolLogEntry[] = [];
  private readonly file: string;

  constructor(
    dir: string,
    private readonly onEntry: (entry: ToolLogEntry) => void = () => {},
  ) {
    fs.mkdirSync(dir, { recursive: true });
    this.file = path.join(dir, "tool-log.jsonl");
  }

  record(entry: Omit<ToolLogEntry, "id" | "time">): ToolLogEntry {
    const full: ToolLogEntry = {
      ...entry,
      id: randomUUID(),
      time: new Date().toISOString(),
      output: entry.output.length > OUTPUT_LIMIT ? `${entry.output.slice(0, OUTPUT_LIMIT)}… [truncated]` : entry.output,
    };
    this.entries.push(full);
    if (this.entries.length > MEMORY_LIMIT) this.entries.splice(0, this.entries.length - MEMORY_LIMIT);
    try {
      fs.appendFileSync(this.file, JSON.stringify(full) + "\n", "utf8");
    } catch {
      // Logging must never break tool execution; the in-memory copy remains.
    }
    this.onEntry(full);
    return full;
  }

  recent(): ToolLogEntry[] {
    return [...this.entries];
  }

  filePath(): string {
    return this.file;
  }
}
