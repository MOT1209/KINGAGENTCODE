import { useEffect, useId, useRef, useState } from "react";
import { SESSION_MODES, type SessionMode } from "../../shared/modes";
import { Icon } from "./brand";
import { useT } from "./i18n";

/**
 * Compact permission-mode menu beside the composer. It only asks the main process to
 * change the mode (onChange → IPC); what each mode allows is enforced there.
 * Keyboard: Enter/Space/ArrowUp/ArrowDown open; arrows, Home/End move; Enter selects;
 * Escape or Tab closes.
 */
export function ModeSelector({ mode, onChange, disabled, compact }: { mode: SessionMode; onChange: (m: SessionMode) => void; disabled?: boolean; compact?: boolean }) {
  const { t } = useT();
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(() => SESSION_MODES.indexOf(mode));
  const rootRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const id = useId();

  useEffect(() => {
    if (!open) return;
    setActive(SESSION_MODES.indexOf(mode));
    listRef.current?.focus();
    const onDown = (e: MouseEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [open, mode]);

  const choose = (m: SessionMode) => {
    setOpen(false);
    buttonRef.current?.focus();
    if (m !== mode) onChange(m);
  };

  const onListKey = (e: React.KeyboardEvent) => {
    const n = SESSION_MODES.length;
    if (e.key === "ArrowDown") setActive((i) => (i + 1) % n);
    else if (e.key === "ArrowUp") setActive((i) => (i - 1 + n) % n);
    else if (e.key === "Home") setActive(0);
    else if (e.key === "End") setActive(n - 1);
    else if (e.key === "Enter" || e.key === " ") choose(SESSION_MODES[active]!);
    else if (e.key === "Escape") {
      setOpen(false);
      buttonRef.current?.focus();
    } else if (e.key === "Tab") {
      setOpen(false);
      return;
    } else return;
    e.preventDefault();
    e.stopPropagation();
  };

  return (
    <div className="mode-select" ref={rootRef}>
      <button
        ref={buttonRef}
        type="button"
        className={`mode-trigger mode-${mode} ${compact ? "compact" : ""}`}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={`${id}-list`}
        aria-label={`${t("chat.modeMenu")}: ${t(`chat.mode.${mode}`)}`}
        title={compact ? `${t(`chat.modeDesc.${mode}`)}\n${t("chat.modeHint")}` : t("chat.modeHint")}
        disabled={disabled}
        onClick={() => setOpen((o) => !o)}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown" || e.key === "ArrowUp") {
            e.preventDefault();
            setOpen(true);
          }
        }}
      >
        <Icon name={`mode-${mode}`} size={14} />
        <span className="mode-name">{t(`chat.mode.${mode}`)}</span>
        <Icon name="chevron" size={12} className="mode-chevron" />
      </button>
      {open && (
        <div
          ref={listRef}
          id={`${id}-list`}
          className="mode-menu"
          role="listbox"
          tabIndex={-1}
          aria-label={t("chat.modeMenu")}
          aria-activedescendant={`${id}-opt-${SESSION_MODES[active]}`}
          onKeyDown={onListKey}
        >
          <div className="mode-menu-head">
            <span>{t("chat.modeMenu")}</span>
            <kbd title={t("chat.modeShortcutHint")}>{t("chat.modeShortcut")}</kbd>
          </div>
          {SESSION_MODES.map((m, i) => (
            <div
              key={m}
              id={`${id}-opt-${m}`}
              role="option"
              aria-selected={m === mode}
              className={`mode-option mode-${m} ${i === active ? "active" : ""}`}
              onMouseEnter={() => setActive(i)}
              onClick={() => choose(m)}
            >
              <span className="mode-icon">
                <Icon name={`mode-${m}`} size={16} />
              </span>
              <span className="mode-text">
                <b>{t(`chat.mode.${m}`)}</b>
                <span>{t(`chat.modeDesc.${m}`)}</span>
              </span>
              <span className="mode-check">{m === mode && <Icon name="check" size={14} />}</span>
            </div>
          ))}
          <div className="mode-menu-foot">
            <Icon name="shield" size={12} /> {t("chat.modeAlwaysAsks")}
          </div>
        </div>
      )}
    </div>
  );
}
