/**
 * Image annotation before sending: draw, arrows, text, erase, six colors, undo. The marks are
 * burned into a new image at the image's own resolution when the user presses Done; the
 * original attachment is replaced, nothing else is kept.
 */
import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import type { ImageAttachment } from "../../shared/attachments";
import { Icon } from "./brand";
import { useFocusTrap } from "./layout";
import { useT } from "./i18n";
import { imageSrc, prepareImage } from "./composer";

type Pt = { x: number; y: number };
export type Shape =
  | { type: "pen"; color: string; width: number; points: Pt[] }
  | { type: "arrow"; color: string; width: number; from: Pt; to: Pt }
  | { type: "text"; color: string; size: number; at: Pt; text: string };
type Tool = "pen" | "arrow" | "text" | "erase";

export const COLORS = ["#3b82f6", "#ef4444", "#f59e0b", "#22c55e", "#ffffff", "#111111"] as const;

const isRtl = (s: string) => /[\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufefc]/.test(s);

function drawArrow(g: CanvasRenderingContext2D, from: Pt, to: Pt, width: number) {
  const head = width * 4;
  const ang = Math.atan2(to.y - from.y, to.x - from.x);
  g.beginPath();
  g.moveTo(from.x, from.y);
  g.lineTo(to.x - Math.cos(ang) * head * 0.6, to.y - Math.sin(ang) * head * 0.6);
  g.stroke();
  g.beginPath();
  g.moveTo(to.x, to.y);
  g.lineTo(to.x - head * Math.cos(ang - Math.PI / 7), to.y - head * Math.sin(ang - Math.PI / 7));
  g.lineTo(to.x - head * Math.cos(ang + Math.PI / 7), to.y - head * Math.sin(ang + Math.PI / 7));
  g.closePath();
  g.fill();
}

export function drawShapes(g: CanvasRenderingContext2D, shapes: Shape[]) {
  g.lineCap = "round";
  g.lineJoin = "round";
  for (const s of shapes) {
    g.strokeStyle = s.color;
    g.fillStyle = s.color;
    if (s.type === "pen") {
      g.lineWidth = s.width;
      g.beginPath();
      s.points.forEach((p, i) => (i ? g.lineTo(p.x, p.y) : g.moveTo(p.x, p.y)));
      if (s.points.length === 1) g.lineTo(s.points[0]!.x + 0.1, s.points[0]!.y);
      g.stroke();
    } else if (s.type === "arrow") {
      g.lineWidth = s.width;
      drawArrow(g, s.from, s.to, s.width);
    } else {
      g.font = `600 ${s.size}px system-ui, "Segoe UI", Tahoma, sans-serif`;
      g.textBaseline = "top";
      // Shaped in its own direction, but always placed rightwards from the click (as the field is).
      g.direction = isRtl(s.text) ? "rtl" : "ltr";
      g.textAlign = "left";
      // A dark or light outline keeps the text readable on any background.
      g.lineWidth = Math.max(2, s.size / 8);
      g.strokeStyle = s.color === "#111111" ? "#ffffff" : "rgba(0,0,0,0.75)";
      g.strokeText(s.text, s.at.x, s.at.y);
      g.fillText(s.text, s.at.x, s.at.y);
    }
  }
}

function distToSegment(p: Pt, a: Pt, b: Pt): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len = dx * dx + dy * dy;
  const t = len ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len)) : 0;
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

/** Index of the topmost shape under `p`, or -1. `measure` gives a text's width. */
export function hitTest(shapes: Shape[], p: Pt, tolerance: number, measure: (s: Extract<Shape, { type: "text" }>) => number): number {
  for (let i = shapes.length - 1; i >= 0; i--) {
    const s = shapes[i]!;
    if (s.type === "pen") {
      const pts = s.points;
      if (pts.length === 1 && Math.hypot(p.x - pts[0]!.x, p.y - pts[0]!.y) <= tolerance + s.width) return i;
      for (let j = 1; j < pts.length; j++) if (distToSegment(p, pts[j - 1]!, pts[j]!) <= tolerance + s.width / 2) return i;
    } else if (s.type === "arrow") {
      if (distToSegment(p, s.from, s.to) <= tolerance + s.width) return i;
    } else {
      const w = measure(s);
      const left = s.at.x;
      if (p.x >= left - tolerance && p.x <= left + w + tolerance && p.y >= s.at.y - tolerance && p.y <= s.at.y + s.size * 1.2 + tolerance) return i;
    }
  }
  return -1;
}

export function AnnotateDialog(p: { image: ImageAttachment; onDone: (img: ImageAttachment) => void; onCancel: () => void }) {
  const { t } = useT();
  const ref = useRef<HTMLDivElement>(null);
  useFocusTrap(ref);
  const canvas = useRef<HTMLCanvasElement>(null);
  const base = useRef<HTMLImageElement | null>(null);
  const [size, setSize] = useState<{ w: number; h: number } | null>(null);
  const [tool, setTool] = useState<Tool>("pen");
  const [color, setColor] = useState<string>(COLORS[1]);
  const [shapes, setShapes] = useState<Shape[]>([]);
  const [history, setHistory] = useState<Shape[][]>([]);
  const [draft, setDraft] = useState<Shape | null>(null);
  const [typing, setTyping] = useState<{ at: Pt; screen: Pt; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const img = new Image();
    img.onload = () => {
      base.current = img;
      setSize({ w: img.naturalWidth, h: img.naturalHeight });
    };
    img.src = imageSrc(p.image);
  }, [p.image]);

  const unit = size ? Math.max(size.w, size.h) : 1000;
  const strokeWidth = Math.max(3, Math.round(unit / 300));
  const textSize = Math.max(16, Math.round(unit / 30));

  useLayoutEffect(() => {
    const c = canvas.current;
    const img = base.current;
    if (!c || !img || !size) return;
    const g = c.getContext("2d")!;
    g.clearRect(0, 0, c.width, c.height);
    g.drawImage(img, 0, 0);
    drawShapes(g, draft ? [...shapes, draft] : shapes);
  }, [shapes, draft, size]);

  const commit = (next: Shape[]) => {
    setHistory((h) => [...h, shapes]);
    setShapes(next);
  };
  const undo = () => {
    setHistory((h) => {
      if (!h.length) return h;
      setShapes(h[h.length - 1]!);
      return h.slice(0, -1);
    });
  };

  const toImage = (e: ReactPointerEvent): { at: Pt; screen: Pt } => {
    const r = canvas.current!.getBoundingClientRect();
    const sx = size!.w / r.width;
    const sy = size!.h / r.height;
    return { at: { x: (e.clientX - r.left) * sx, y: (e.clientY - r.top) * sy }, screen: { x: e.clientX - r.left, y: e.clientY - r.top } };
  };

  const measure = (s: Extract<Shape, { type: "text" }>) => {
    const g = canvas.current!.getContext("2d")!;
    g.font = `600 ${s.size}px system-ui, "Segoe UI", Tahoma, sans-serif`;
    return g.measureText(s.text).width;
  };

  const commitText = () => {
    if (typing && typing.text.trim()) commit([...shapes, { type: "text", color, size: textSize, at: typing.at, text: typing.text.trim() }]);
    setTyping(null);
  };

  const onDown = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    if (!size || busy) return;
    const { at, screen } = toImage(e);
    // Without this the click moves focus away from the text field it is about to open.
    e.preventDefault();
    if (tool === "text") {
      if (typing) commitText();
      else setTyping({ at, screen, text: "" });
      return;
    }
    if (tool === "erase") {
      const i = hitTest(shapes, at, strokeWidth * 2, measure);
      if (i >= 0) commit(shapes.filter((_, j) => j !== i));
      return;
    }
    e.currentTarget.setPointerCapture(e.pointerId);
    setDraft(tool === "pen" ? { type: "pen", color, width: strokeWidth, points: [at] } : { type: "arrow", color, width: strokeWidth, from: at, to: at });
  };
  const onMove = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    if (!draft) return;
    const { at } = toImage(e);
    setDraft(draft.type === "pen" ? { ...draft, points: [...draft.points, at] } : draft.type === "arrow" ? { ...draft, to: at } : draft);
  };
  const onUp = () => {
    if (!draft) return;
    const ok = draft.type !== "arrow" || Math.hypot(draft.to.x - draft.from.x, draft.to.y - draft.from.y) > strokeWidth * 2;
    if (ok) commit([...shapes, draft]);
    setDraft(null);
  };

  const done = async () => {
    if (typing) commitText();
    if (!shapes.length && !typing?.text.trim()) return p.onCancel();
    setBusy(true);
    try {
      const c = canvas.current!;
      const blob = await new Promise<Blob | null>((r) => c.toBlob(r, "image/png"));
      if (!blob) throw new Error("encode");
      p.onDone(await prepareImage(blob, p.image.name));
    } catch {
      setBusy(false);
    }
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (typing) return; // the text field handles its own keys
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") {
        e.preventDefault();
        undo();
      } else if (e.key === "Escape") {
        e.preventDefault();
        p.onCancel();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  });

  const tools: Array<{ id: Tool; icon: string; label: string }> = [
    { id: "pen", icon: "pencil", label: t("annotate.draw") },
    { id: "arrow", icon: "arrow", label: t("annotate.arrow") },
    { id: "text", icon: "text", label: t("annotate.text") },
    { id: "erase", icon: "eraser", label: t("annotate.erase") },
  ];

  return (
    <div className="overlay annotate" role="dialog" aria-modal="true" aria-label={t("annotate.title", { name: p.image.name })} ref={ref}>
      <div className="annotate-bar" role="toolbar" aria-label={t("annotate.tools")}>
        {tools.map((x) => (
          <button key={x.id} className={`btn ghost sm ${tool === x.id ? "active" : ""}`} aria-pressed={tool === x.id} onClick={() => setTool(x.id)} title={x.label}>
            <Icon name={x.icon} size={14} /> <span className="annotate-label">{x.label}</span>
          </button>
        ))}
        <span className="annotate-sep" />
        {COLORS.map((c) => (
          <button
            key={c}
            className={`annotate-color ${color === c ? "active" : ""}`}
            style={{ background: c }}
            aria-pressed={color === c}
            aria-label={t("annotate.color", { color: c })}
            onClick={() => setColor(c)}
          />
        ))}
        <span className="annotate-sep" />
        <button className="btn ghost sm" onClick={undo} disabled={!history.length} title="Ctrl+Z">
          <Icon name="undo" size={14} /> {t("annotate.undo")}
        </button>
        <button className="btn primary sm" onClick={() => void done()} disabled={busy}>
          {t("annotate.done")}
        </button>
        <button className="btn ghost sm" onClick={p.onCancel} aria-label={t("common.cancel")}>
          <Icon name="close" size={14} />
        </button>
      </div>
      <div className="annotate-stage">
        {size ? (
          <div className="annotate-canvas-wrap" style={{ aspectRatio: `${size.w} / ${size.h}` }}>
            <canvas
              ref={canvas}
              width={size.w}
              height={size.h}
              className={`annotate-canvas tool-${tool}`}
              onPointerDown={onDown}
              onPointerMove={onMove}
              onPointerUp={onUp}
              onPointerCancel={onUp}
            />
            {typing && (
              <input
                className="annotate-text-input"
                dir="auto"
                autoFocus
                style={{ left: typing.screen.x, top: typing.screen.y, color }}
                value={typing.text}
                placeholder={t("annotate.typeHere")}
                onChange={(e) => setTyping({ ...typing, text: e.target.value })}
                onKeyDown={(e) => {
                  if (e.nativeEvent.isComposing) return;
                  if (e.key === "Enter") {
                    e.preventDefault();
                    commitText();
                  } else if (e.key === "Escape") {
                    e.preventDefault();
                    setTyping(null);
                  }
                }}
                onBlur={commitText}
              />
            )}
          </div>
        ) : (
          <span className="spinner" />
        )}
      </div>
      <div className="annotate-caption mono" dir="ltr">
        {p.image.name}
      </div>
    </div>
  );
}
