import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import type { ToolLogEntry } from "../shared/types";
import { isSecretName } from "./childEnv";

const MEMORY_LIMIT = 500;
const OUTPUT_LIMIT = 4_000;
/** Strings longer than this in a tool's input (e.g. whole file contents) are summarized. */
const INPUT_STRING_LIMIT = 300;
/** The log is rotated to tool-log.1.jsonl when it grows past this. */
export const LOG_ROTATE_BYTES = 10 * 1024 * 1024;

export const REDACTED = "[redacted]";

/** Argument names whose value is a credential (besides the environment-style names childEnv knows). */
const SECRET_KEY = /^(?:authorization|proxy[-_]?authorization|cookie|set[-_]?cookie|password|passwd|passphrase|secret|client[-_]?secret|token|access[-_]?token|refresh[-_]?token|id[-_]?token|api[-_]?key|x[-_]api[-_]key|private[-_]?key|credentials?)$/i;

export function isSecretKey(name: string): boolean {
  return SECRET_KEY.test(name) || isSecretName(name);
}

/**
 * Well-known credential shapes, masked wherever they appear in logged text:
 * bearer/basic headers, GitHub/OpenAI/Anthropic/Slack/Google/AWS keys, JWTs,
 * and passwords inside URLs.
 */
const SECRET_PATTERNS: Array<[RegExp, string]> = [
  [/\b(Bearer|Basic|token)\s+[A-Za-z0-9._~+/=-]{8,}/gi, `$1 ${REDACTED}`],
  [/\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/g, REDACTED],
  [/\bsk-(?:ant-|proj-)?[A-Za-z0-9_-]{16,}\b/g, REDACTED],
  [/\bxox[abposr]-[A-Za-z0-9-]{10,}\b/g, REDACTED],
  [/\bAIza[0-9A-Za-z_-]{30,}\b/g, REDACTED],
  [/\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, REDACTED],
  [/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g, REDACTED],
  [/\b([a-z][a-z0-9+.-]*:\/\/[^\s:/@]+):[^\s@/]+@/gi, `$1:${REDACTED}@`],
];

export function redactText(text: string): string {
  let out = text;
  for (const [re, replacement] of SECRET_PATTERNS) out = out.replace(re, replacement);
  return out;
}

/**
 * Copy of a tool input for the log: values under credential-like names are
 * masked, credential-shaped strings are masked anywhere, and long strings are
 * shortened so logs never hold whole files.
 */
export function summarizeInput(value: unknown, depth = 0): unknown {
  if (typeof value === "string") {
    const text = redactText(value);
    return text.length > INPUT_STRING_LIMIT ? `${text.slice(0, 120)}… [${text.length} characters]` : text;
  }
  if (depth > 6 || value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.slice(0, 50).map((v) => summarizeInput(v, depth + 1));
  return Object.fromEntries(
    Object.entries(value).map(([k, v]) => [k, isSecretKey(k) && v !== null && v !== undefined && v !== "" ? REDACTED : summarizeInput(v, depth + 1)]),
  );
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
      output: redactText(entry.output.length > OUTPUT_LIMIT ? `${entry.output.slice(0, OUTPUT_LIMIT)}… [truncated]` : entry.output),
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
