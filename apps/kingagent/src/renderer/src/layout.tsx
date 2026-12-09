// Shell layout helpers: persisted panel sizes, drag/keyboard resizers, media queries and the
// dialog focus trap. UI-only state: it lives in localStorage, never in the settings file.
import { useCallback, useEffect, useRef, useState, type KeyboardEvent as RKeyboardEvent, type PointerEvent as RPointerEvent, type RefObject } from "react";

export interface LayoutPrefs {
  sideW: number;
  rightW: number;
  rightOpen: boolean;
  termH: number;
}

const KEY = "kingagent.layout.v1";
export const LIMITS = {
  sideW: [200, 480],
  rightW: [260, 480],
  termH: [120, 640],
} as const;
const DEFAULTS: LayoutPrefs = { sideW: 290, rightW: 320, rightOpen: true, termH: 260 };

export const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v));

/** Parse stored prefs defensively: anything malformed falls back to defaults. */
export function parseLayout(raw: string | null): LayoutPrefs {
  let v: Partial<LayoutPrefs> = {};
  try {
    const parsed: unknown = raw ? JSON.parse(raw) : {};
    if (parsed && typeof parsed === "object") v = parsed as Partial<LayoutPrefs>;
  } catch {
    /* defaults */
  }
  const num = (x: unknown, d: number, [lo, hi]: readonly [number, number]) => (typeof x === "number" && Number.isFinite(x) ? clamp(Math.round(x), lo, hi) : d);
  return {
    sideW: num(v.sideW, DEFAULTS.sideW, LIMITS.sideW),
    rightW: num(v.rightW, DEFAULTS.rightW, LIMITS.rightW),
    rightOpen: typeof v.rightOpen === "boolean" ? v.rightOpen : DEFAULTS.rightOpen,
    termH: num(v.termH, DEFAULTS.termH, LIMITS.termH),
  };
}

export function useLayoutPrefs(): [LayoutPrefs, (patch: Partial<LayoutPrefs>) => void] {
  const [prefs, setPrefs] = useState<LayoutPrefs>(() => {
    try {
      return parseLayout(localStorage.getItem(KEY));
    } catch {
      return DEFAULTS;
    }
  });
  useEffect(() => {
    const id = window.setTimeout(() => {
      try {
        localStorage.setItem(KEY, JSON.stringify(prefs));
      } catch {
        /* storage unavailable */
      }
    }, 200);
    return () => window.clearTimeout(id);
  }, [prefs]);
  const update = useCallback((patch: Partial<LayoutPrefs>) => setPrefs((p) => ({ ...p, ...patch })), []);
  return [prefs, update];
}

export function useMediaQuery(query: string): boolean {
  const [match, setMatch] = useState(() => window.matchMedia(query).matches);
  useEffect(() => {
    const mq = window.matchMedia(query);
    const on = () => setMatch(mq.matches);
    on();
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, [query]);
  return match;
}

/**
 * A drag handle between two areas. `grow` says which pointer direction makes the value larger:
 * "end" = towards the inline end (right in LTR, left in RTL), "start" = towards the inline start,
 * "up" = upwards (for a panel below the handle).
 */
export function Resizer({
  value,
  min,
  max,
  grow,
  scale = 1,
  label,
  className,
  onChange,
}: {
  value: number;
  min: number;
  max: number;
  grow: "end" | "start" | "up";
  scale?: number;
  label: string;
  className?: string;
  onChange: (v: number) => void;
}) {
  const [dragging, setDragging] = useState(false);
  const vertical = grow !== "up";
  const sign = () => {
    if (grow === "up") return -1;
    const rtl = document.documentElement.dir === "rtl";
    return (grow === "end") !== rtl ? 1 : -1;
  };
  const onPointerDown = (e: RPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const start = vertical ? e.clientX : e.clientY;
    const base = value;
    const s = sign();
    const el = e.currentTarget;
    el.setPointerCapture(e.pointerId);
    setDragging(true);
    const move = (ev: PointerEvent) => {
      const delta = ((vertical ? ev.clientX : ev.clientY) - start) / scale;
      onChange(clamp(Math.round(base + s * delta), min, max));
    };
    const up = () => {
      setDragging(false);
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", up);
      el.removeEventListener("pointercancel", up);
    };
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", up);
    el.addEventListener("pointercancel", up);
  };
  const onKeyDown = (e: RKeyboardEvent<HTMLDivElement>) => {
    const step = e.shiftKey ? 48 : 16;
    let next: number | null = null;
    if (vertical && (e.key === "ArrowLeft" || e.key === "ArrowRight")) {
      const towardsRight = e.key === "ArrowRight" ? 1 : -1;
      next = value + towardsRight * sign() * step;
    } else if (!vertical && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
      next = value + (e.key === "ArrowUp" ? step : -step);
    } else if (e.key === "Home") next = min;
    else if (e.key === "End") next = max;
    if (next === null) return;
    e.preventDefault();
    onChange(clamp(next, min, max));
  };
  return (
    <div
      role="separator"
      tabIndex={0}
      aria-label={label}
      title={label}
      aria-orientation={vertical ? "vertical" : "horizontal"}
      aria-valuenow={value}
      aria-valuemin={min}
      aria-valuemax={max}
      className={`resizer ${vertical ? "resizer-x" : "resizer-y"} ${dragging ? "dragging" : ""} ${className ?? ""}`}
      onPointerDown={onPointerDown}
      onKeyDown={onKeyDown}
    />
  );
}

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"]), summary';

/**
 * Keep Tab focus inside a modal while it is open and give focus back to whatever had it before.
 * `initial` picks the element focused on open (default: the first focusable one).
 */
export function useFocusTrap(ref: RefObject<HTMLElement | null>, initial?: RefObject<HTMLElement | null>) {
  useEffect(() => {
    const root = ref.current;
    if (!root) return;
    const before = document.activeElement as HTMLElement | null;
    const items = () => Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE)).filter((el) => el.offsetParent !== null || el === document.activeElement);
    const first = initial?.current ?? items()[0] ?? root;
    if (!root.contains(document.activeElement)) first.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Tab") return;
      const list = items();
      if (!list.length) {
        e.preventDefault();
        return;
      }
      const a = list[0]!;
      const z = list[list.length - 1]!;
      if (e.shiftKey && (document.activeElement === a || !root.contains(document.activeElement))) {
        e.preventDefault();
        z.focus();
      } else if (!e.shiftKey && (document.activeElement === z || !root.contains(document.activeElement))) {
        e.preventDefault();
        a.focus();
      }
    };
    document.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("keydown", onKey, true);
      if (before && document.contains(before)) before.focus();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
}

/** Close a popover on outside click or Escape. */
export function useDismiss(ref: RefObject<HTMLElement | null>, open: boolean, close: () => void) {
  const closeRef = useRef(close);
  closeRef.current = close;
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) closeRef.current();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        closeRef.current();
      }
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey, true);
    };
  }, [open, ref]);
}

/**
 * Props that make a list row or tab (a non-button element) usable from the keyboard: it can be
 * focused, Enter and Space activate it, and screen readers announce it as a button. Keys that
 * bubble up from a real control inside the row (for example a close button) are ignored.
 */
export function pressable(onPress: () => void) {
  return {
    role: "button",
    tabIndex: 0,
    onClick: onPress,
    onKeyDown: (e: RKeyboardEvent<HTMLElement>) => {
      if (e.target !== e.currentTarget || (e.key !== "Enter" && e.key !== " ")) return;
      e.preventDefault();
      onPress();
    },
  } as const;
}
