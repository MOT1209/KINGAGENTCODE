import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import type { ToolLogEntry } from "../shared/types";

const MEMORY_LIMIT = 500;
const OUTPUT_LIMIT = 4_000;
/** Strings longer than this in a tool's input (e.g. whole file contents) are summarized. */
const INPUT_STRING_LIMIT = 300;
/** The log is rotated to tool-log.1.jsonl when it grows past this. */
export const LOG_ROTATE_BYTES = 10 * 1024 * 1024;

/** Copy of a tool input with long strings shortened, so logs never hold whole files. */
export function summarizeInput(value: unknown, depth = 0): unknown {
  if (typeof value === "string") {
    return value.length > INPUT_STRING_LIMIT ? `${value.slice(0, 120)}… [${value.length} characters]` : value;
  }
  if (depth > 6 || value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.slice(0, 50).map((v) => summarizeInput(v, depth + 1));
  return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, summarizeInput(v, depth + 1)]));
}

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
      input: summarizeInput(entry.input),
      id: randomUUID(),
      time: new Date().toISOString(),
      output: entry.output.length > OUTPUT_LIMIT ? `${entry.output.slice(0, OUTPUT_LIMIT)}… [truncated]` : entry.output,
    };
    this.entries.push(full);
    if (this.entries.length > MEMORY_LIMIT) this.entries.splice(0, this.entries.length - MEMORY_LIMIT);
    try {
      this.rotateIfNeeded();
      fs.appendFileSync(this.file, JSON.stringify(full) + "\n", "utf8");
    } catch {
      // Logging must never break tool execution; the in-memory copy remains.
    }
    this.onEntry(full);
    return full;
  }

  private rotateIfNeeded(): void {
    try {
      if (fs.statSync(this.file).size < LOG_ROTATE_BYTES) return;
    } catch {
      return; // no log yet
    }
    fs.renameSync(this.file, this.file.replace(/\.jsonl$/, ".1.jsonl")); // replaces the previous backup
  }

  recent(): ToolLogEntry[] {
    return [...this.entries];
  }

  filePath(): string {
    return this.file;
  }
}
