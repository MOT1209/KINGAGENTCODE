/**
 * Composer helpers: slash commands (/), file mentions (@), attachments (images, long pastes,
 * mentioned files) and the image viewer. The main process validates everything again.
 */
import { useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import {
  ATTACH_LIMITS,
  IMAGE_MAX_EDGE,
  PREVIEW_MAX_EDGE,
  expandCommand,
  sniffImageType,
  type CustomCommand,
  type ImageAttachment,
  type ImageMediaType,
  type TextAttachment,
} from "../../shared/attachments";
import type { SessionMode } from "../../shared/types";
import type { MessageKey } from "../../shared/i18n";
import { Icon } from "./brand";
import { useFocusTrap } from "./layout";
import { useT } from "./i18n";

/* ---------- attachments in the composer ---------- */

export interface DraftAttachments {
  images: ImageAttachment[];
  texts: TextAttachment[];
  files: string[];
  /** Skills chosen with $ (names). */
  skills: string[];
  /** Earlier conversations referenced with #. */
  conversations: Array<{ id: string; title: string }>;
}

export const NO_ATTACHMENTS: DraftAttachments = { images: [], texts: [], files: [], skills: [], conversations: [] };

export const hasAttachments = (a: DraftAttachments) => a.images.length > 0 || a.texts.length > 0 || a.files.length > 0 || a.conversations.length > 0;

export const imageSrc = (img: Pick<ImageAttachment, "mediaType" | "data">) => `data:${img.mediaType};base64,${img.data}`;

function readAsDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result));
    r.onerror = () => reject(r.error ?? new Error("read failed"));
    r.readAsDataURL(blob);
  });
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("not an image"));
    img.src = src;
  });
}

function draw(img: HTMLImageElement, maxEdge: number): HTMLCanvasElement {
  const scale = Math.min(1, maxEdge / Math.max(img.naturalWidth, img.naturalHeight));
  const c = document.createElement("canvas");
  c.width = Math.max(1, Math.round(img.naturalWidth * scale));
  c.height = Math.max(1, Math.round(img.naturalHeight * scale));
  c.getContext("2d")!.drawImage(img, 0, 0, c.width, c.height);
  return c;
}

function jpeg(c: HTMLCanvasElement, quality: number): string {
  // JPEG has no transparency: paint transparent areas white instead of black.
  const out = document.createElement("canvas");
  out.width = c.width;
  out.height = c.height;
  const ctx = out.getContext("2d")!;
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, out.width, out.height);
  ctx.drawImage(c, 0, 0);
  return out.toDataURL("image/jpeg", quality);
}

const base64Of = (dataUrl: string) => dataUrl.slice(dataUrl.indexOf(",") + 1);
const bytesOf = (b64: string) => Math.floor((b64.length * 3) / 4);

/**
 * Turns a file or pasted image into what the model receives: at most 1568 px on the long edge
 * (larger only costs tokens), PNG kept when it is small, otherwise JPEG; plus a small preview.
 */
export async function prepareImage(blob: Blob, name: string): Promise<ImageAttachment> {
  const head = new Uint8Array(await blob.slice(0, 16).arrayBuffer());
  const type = sniffImageType(head);
  if (!type) throw new Error("unsupported");
  const original = await readAsDataUrl(blob);
  const img = await loadImage(original);
  const big = Math.max(img.naturalWidth, img.naturalHeight) > IMAGE_MAX_EDGE;
  let mediaType: ImageMediaType;
  let data: string;
  if (!big && (type === "image/png" || type === "image/jpeg") && blob.size <= 3 * 1024 * 1024) {
    mediaType = type;
    data = base64Of(original);
  } else {
    const c = draw(img, IMAGE_MAX_EDGE);
    const png = type === "image/png" ? c.toDataURL("image/png") : "";
    if (png && bytesOf(base64Of(png)) <= 3 * 1024 * 1024) {
      mediaType = "image/png";
      data = base64Of(png);
    } else {
      mediaType = "image/jpeg";
      data = base64Of(jpeg(c, 0.9));
    }
  }
  if (bytesOf(data) > ATTACH_LIMITS.imageBytes) {
    mediaType = "image/jpeg";
    data = base64Of(jpeg(draw(img, 1024), 0.8));
  }
  const preview = jpeg(draw(img, PREVIEW_MAX_EDGE), 0.8);
  return { name, mediaType, data, preview };
}

export const formatSize = (n: number) => (n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${Math.round(n / 1024)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);

/* ---------- slash commands ---------- */

export type BuiltinAction = { kind: "new" } | { kind: "mode"; mode: SessionMode } | { kind: "model" } | { kind: "openCommands" } | { kind: "openSkills" };

export interface SlashCommand {
  name: string;
  description: string;
  /** Runs at once when chosen. */
  action?: BuiltinAction;
  /** A prompt sent to the agent (with $ARGUMENTS). */
  prompt?: string;
  source: "builtin" | "project" | "user" | "script";
  /** A ready-made task template: the user's own command with this name replaces it. */
  template?: boolean;
}

const REVIEW_PROMPT =
  "Review the uncommitted changes in this project (use git_status and git_diff). List bugs, risks and missing tests, the most important first, with file and line. Do not change any files.\n\n$ARGUMENTS";
const INIT_PROMPT =
  "Read this project and write a KINGAGENT.md at its root for coding agents: what the project is, how to install, build, test and run it, the code layout, and the conventions to follow. Keep it short and factual. If the file already exists, show what you would change and ask before overwriting it.\n\n$ARGUMENTS";

const EXPLAIN_PROMPT =
  "Explain how this works, for someone new to the project: what it does, how the parts connect, and where to look, with file and line. Do not change any files. If nothing is named below, explain the project as a whole.\n\n$ARGUMENTS";
const FIX_PROMPT =
  "Fix this problem. First reproduce it or find the failing test, then find the cause, make the smallest change that fixes it, and run the project's tests. Say what the cause was. If nothing is named below, ask me what is wrong.\n\n$ARGUMENTS";
const TESTS_PROMPT =
  "Write tests for this, following the project's existing test setup. Cover the normal case, the edge cases and the errors, and run them. If a test shows a bug, report it instead of changing the code to hide it. If nothing is named below, test the uncommitted changes.\n\n$ARGUMENTS";

export function builtinCommands(t: (k: MessageKey) => string): SlashCommand[] {
  const b = (name: string, key: MessageKey, rest: Partial<SlashCommand>): SlashCommand => ({ name, description: t(key), source: "builtin", ...rest });
  return [
    b("new", "composer.cmd.new", { action: { kind: "new" } }),
    b("review", "composer.cmd.review", { prompt: REVIEW_PROMPT }),
    b("init", "composer.cmd.init", { prompt: INIT_PROMPT }),
    b("explain", "composer.cmd.explain", { prompt: EXPLAIN_PROMPT, template: true }),
    b("fix", "composer.cmd.fix", { prompt: FIX_PROMPT, template: true }),
    b("tests", "composer.cmd.tests", { prompt: TESTS_PROMPT, template: true }),
    b("model", "composer.cmd.model", { action: { kind: "model" } }),
    b("plan", "composer.cmd.plan", { action: { kind: "mode", mode: "plan" } }),
    b("manual", "composer.cmd.manual", { action: { kind: "mode", mode: "manual" } }),
    b("accept-edits", "composer.cmd.acceptEdits", { action: { kind: "mode", mode: "acceptEdits" } }),
    b("auto", "composer.cmd.auto", { action: { kind: "mode", mode: "auto" } }),
    b("commands", "composer.cmd.commands", { action: { kind: "openCommands" } }),
    b("skills", "composer.cmd.skills", { action: { kind: "openSkills" } }),
  ];
}

/** Built-ins first; a custom command replaces a template, but no other built-in. */
export function allCommands(builtins: SlashCommand[], custom: CustomCommand[]): SlashCommand[] {
  const own = new Set(custom.map((c) => c.name));
  const kept = builtins.filter((c) => !(c.template && own.has(c.name)));
  const taken = new Set(kept.map((c) => c.name));
  return [...kept, ...custom.filter((c) => !taken.has(c.name)).map((c) => ({ name: c.name, description: c.description, prompt: c.body, source: c.source }))];
}

export function matchCommands(commands: SlashCommand[], query: string): SlashCommand[] {
  const q = query.toLowerCase();
  return commands.filter((c) => c.name.startsWith(q)).concat(commands.filter((c) => !c.name.startsWith(q) && c.name.includes(q)));
}

/**
 * What submitting the draft means: a known slash command (with its arguments) or a plain message.
 * Unknown "/words" are sent as they are (they may be paths).
 */
export function parseSubmit(draft: string, commands: SlashCommand[]): { command: SlashCommand; args: string } | null {
  const m = /^\/([a-z0-9][a-z0-9_-]*)(?:\s+([\s\S]*))?$/i.exec(draft.trim());
  if (!m) return null;
  const command = commands.find((c) => c.name === m[1]!.toLowerCase());
  return command ? { command, args: m[2] ?? "" } : null;
}

export const commandPrompt = (c: SlashCommand, args: string) => expandCommand(c.prompt ?? "", args).trim();

/* ---------- suggestion menu (/ and @) ---------- */

export interface MenuItem {
  key: string;
  label: string;
  detail?: string;
  badge?: string;
  icon: string;
  /** Plain text (a conversation title), not a code-style name. */
  plain?: boolean;
}

export function SuggestMenu(p: { items: MenuItem[]; active: number; onPick: (i: number) => void; onHover: (i: number) => void; label: string; empty?: string }) {
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    list.current?.querySelector<HTMLElement>(`[data-i="${p.active}"]`)?.scrollIntoView({ block: "nearest" });
  }, [p.active]);
  return (
    <div className="popover suggest-menu" role="listbox" aria-label={p.label} ref={list}>
      {p.items.length === 0 && <div className="faint fs-sm suggest-empty">{p.empty}</div>}
      {p.items.map((it, i) => (
        <button
          key={it.key}
          data-i={i}
          role="option"
          aria-selected={i === p.active}
          className={`picker-item suggest-item ${i === p.active ? "selected" : ""}`}
          // Keep focus in the textarea.
          onMouseDown={(e) => e.preventDefault()}
          onMouseEnter={() => p.onHover(i)}
          onClick={() => p.onPick(i)}
        >
          <Icon name={it.icon} size={14} />
          {it.plain ? (
            <span className="suggest-label truncate" dir="auto">
              {it.label}
            </span>
          ) : (
            <bdi className="suggest-label mono" dir="ltr">
              {it.label}
            </bdi>
          )}
          {it.detail && (
            <span className="suggest-detail faint truncate" dir="auto">
              {it.detail}
            </span>
          )}
          {it.badge && <span className="chip suggest-badge">{it.badge}</span>}
        </button>
      ))}
    </div>
  );
}

/** Arrow keys, Enter/Tab and Escape for an open menu. Returns true when the key was used. */
export function menuKey(e: ReactKeyboardEvent, count: number, active: number, setActive: (i: number) => void, pick: (i: number) => void, close: () => void): boolean {
  if (e.key === "ArrowDown" && count) {
    setActive((active + 1) % count);
  } else if (e.key === "ArrowUp" && count) {
    setActive((active - 1 + count) % count);
  } else if ((e.key === "Enter" || e.key === "Tab") && !e.shiftKey && count) {
    pick(active);
  } else if (e.key === "Escape") {
    close();
  } else {
    return false;
  }
  e.preventDefault();
  return true;
}

/* ---------- chips ---------- */

export function AttachmentChips(p: { value: DraftAttachments; onChange: (a: DraftAttachments) => void; onView: (index: number) => void }) {
  const { t } = useT();
  const a = p.value;
  if (!hasAttachments(a) && !a.skills.length && !a.conversations.length) return null;
  return (
    <div className="attach-row" aria-label={t("composer.attachments")}>
      {a.conversations.map((c) => (
        <span key={`c${c.id}`} className="chip attach-chip conversation" title={t("composer.conversationChip")}>
          <Icon name="chat" size={12} />
          <span className="truncate" dir="auto">
            {c.title}
          </span>
          <button className="attach-chip-x" aria-label={t("composer.remove", { name: c.title })} onClick={() => p.onChange({ ...a, conversations: a.conversations.filter((x) => x.id !== c.id) })}>
            <Icon name="close" size={10} />
          </button>
        </span>
      ))}
      {a.skills.map((k) => (
        <span key={`s${k}`} className="chip attach-chip skill" title={t("composer.skillChip")}>
          <Icon name="spark" size={12} />
          <span className="mono">${k}</span>
          <button className="attach-chip-x" aria-label={t("composer.remove", { name: k })} onClick={() => p.onChange({ ...a, skills: a.skills.filter((x) => x !== k) })}>
            <Icon name="close" size={10} />
          </button>
        </span>
      ))}
      {a.images.map((img, i) => (
        <div key={`i${i}`} className="attach-thumb">
          <button className="attach-thumb-btn" onClick={() => p.onView(i)} title={img.name} aria-label={t("composer.viewImage", { name: img.name })}>
            <img src={img.preview} alt={img.name} />
          </button>
          <button className="attach-x" aria-label={t("composer.remove", { name: img.name })} onClick={() => p.onChange({ ...a, images: a.images.filter((_, j) => j !== i) })}>
            <Icon name="close" size={10} />
          </button>
        </div>
      ))}
      {a.texts.map((x, i) => (
        <span key={`t${i}`} className="chip attach-chip" title={x.text.slice(0, 400)}>
          <Icon name="doc" size={12} />
          <span className="mono">{x.name}</span>
          <span className="faint">{formatSize(new Blob([x.text]).size)}</span>
          <button className="attach-chip-x" aria-label={t("composer.remove", { name: x.name })} onClick={() => p.onChange({ ...a, texts: a.texts.filter((_, j) => j !== i) })}>
            <Icon name="close" size={10} />
          </button>
        </span>
      ))}
      {a.files.map((f) => (
        <span key={`f${f}`} className="chip attach-chip" title={f}>
          <Icon name="file" size={12} />
          <span className="mono truncate" dir="ltr">
            {f}
          </span>
          <button className="attach-chip-x" aria-label={t("composer.remove", { name: f })} onClick={() => p.onChange({ ...a, files: a.files.filter((x) => x !== f) })}>
            <Icon name="close" size={10} />
          </button>
        </span>
      ))}
    </div>
  );
}

/* ---------- image viewer ---------- */

export function ImageViewer(p: { images: Array<{ src: string; name: string }>; start: number; onClose: () => void; onEdit?: (index: number) => void }) {
  const { t } = useT();
  const [i, setI] = useState(Math.min(Math.max(0, p.start), p.images.length - 1));
  const ref = useRef<HTMLDivElement>(null);
  useFocusTrap(ref);
  const n = p.images.length;
  const img = p.images[i];
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") p.onClose();
      else if (e.key === "ArrowRight") setI((x) => (x + 1) % n);
      else if (e.key === "ArrowLeft") setI((x) => (x - 1 + n) % n);
      else return;
      e.preventDefault();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [n, p]);
  if (!img) return null;
  return (
    <div className="overlay viewer" role="dialog" aria-modal="true" aria-label={img.name} ref={ref} onClick={(e) => e.target === e.currentTarget && p.onClose()}>
      <button className="btn ghost viewer-close" onClick={p.onClose} aria-label={t("common.close")}>
        <Icon name="close" size={16} />
      </button>
      {n > 1 && (
        <button className="btn ghost viewer-nav prev" dir="ltr" onClick={() => setI((x) => (x - 1 + n) % n)} aria-label={t("composer.prevImage")}>
          ‹
        </button>
      )}
      <figure className="viewer-figure">
        <img src={img.src} alt={img.name} />
        <figcaption className="mono" dir="ltr">
          {img.name} {n > 1 ? `(${i + 1}/${n})` : ""}
          {p.onEdit && (
            <button className="btn primary sm viewer-edit" onClick={() => p.onEdit!(i)} title={t("annotate.edit")} aria-label={t("annotate.edit")}>
              <Icon name="pencil" size={13} />
            </button>
          )}
        </figcaption>
      </figure>
      {n > 1 && (
        <button className="btn ghost viewer-nav next" dir="ltr" onClick={() => setI((x) => (x + 1) % n)} aria-label={t("composer.nextImage")}>
          ›
        </button>
      )}
    </div>
  );
}

/* ---------- file search for @ ---------- */

/** Debounced project file search for the @ menu. */
export function useFileSearch(query: string | null, search: (q: string) => Promise<string[]>): string[] {
  const [results, setResults] = useState<string[]>([]);
  const seq = useRef(0);
  useEffect(() => {
    if (query === null) return;
    const mine = ++seq.current;
    const timer = setTimeout(() => {
      search(query)
        .then((r) => mine === seq.current && setResults(r))
        .catch(() => mine === seq.current && setResults([]));
    }, 80);
    return () => clearTimeout(timer);
  }, [query, search]);
  return useMemo(() => (query === null ? [] : results), [query, results]);
}
