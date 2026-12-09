// The integrated terminal (xterm.js). Loaded on demand: xterm is the largest
// library in the UI and most sessions never open the terminal.
import { useEffect, useRef, useState } from "react";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import "@xterm/xterm/css/xterm.css";
import { king } from "./api";
import { Icon } from "./brand";
import { useT } from "./i18n";
import type { MessageKey } from "../../shared/i18n";
import type { TerminalProfileId, TerminalProfileInfo } from "../../shared/types";

function cssVar(name: string): string {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

/** xterm colours from the design tokens, so the terminal follows the light and dark themes. */
function terminalTheme() {
  return {
    background: cssVar("--term-bg"),
    foreground: cssVar("--term-fg"),
    cursor: cssVar("--term-cursor"),
    cursorAccent: cssVar("--term-bg"),
    selectionBackground: cssVar("--term-selection"),
    // xterm's default ANSI white/yellow vanish on a light background.
    ...(document.documentElement.dataset.theme === "light"
      ? { white: "#5f6676", brightWhite: "#1b1f29", yellow: "#9a5c00", brightYellow: "#b26b00", brightBlack: "#6f7583" }
      : {}),
  };
}

const PROFILE_KEY = "kingagent.terminal.profile";

function storedProfile(): string | null {
  try {
    return localStorage.getItem(PROFILE_KEY);
  } catch {
    return null;
  }
}

function storeProfile(id: string): void {
  try {
    localStorage.setItem(PROFILE_KEY, id);
  } catch {
    // storage unavailable: the choice lasts for this window only
  }
}

export function TerminalPanel({ height, onClose, cwdLabel }: { height: number; onClose: () => void; cwdLabel: string }) {
  const { t } = useT();
  const host = useRef<HTMLDivElement>(null);
  /** null while the shell runs; the exit code once it has ended. */
  const [exitCode, setExitCode] = useState<number | null>(null);
  const [profiles, setProfiles] = useState<TerminalProfileInfo[] | null>(null);
  const [profile, setProfile] = useState<TerminalProfileId | null>(null);
  useEffect(() => {
    let alive = true;
    king.terminal
      .profiles()
      .then((list) => {
        if (!alive) return;
        setProfiles(list);
        const saved = storedProfile();
        setProfile((list.find((p) => p.id === saved) ?? list[0])?.id ?? "default");
      })
      .catch(() => alive && setProfile("default"));
    return () => {
      alive = false;
    };
  }, []);
  useEffect(() => {
    if (!profile) return;
    setExitCode(null);
    const term = new Terminal({
      fontFamily: cssVar("--font-mono") || "Consolas, monospace",
      fontSize: 13,
      cursorBlink: true,
      allowProposedApi: false,
      theme: terminalTheme(),
    });
    // Follow theme switches (data-theme on <html>) while the terminal is open.
    const themeWatch = new MutationObserver(() => {
      term.options.theme = terminalTheme();
    });
    themeWatch.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(host.current!);
    fit.fit();
    let id: number | null = null;
    let disposed = false;
    const offData = king.on("terminal:data", (tid, data) => {
      if (tid === id) term.write(data);
    });
    const offExit = king.on("terminal:exit", (tid, code) => {
      if (tid !== id) return;
      setExitCode(code);
      term.write(`\r\n\x1b[33m[process exited with code ${code}]\x1b[0m\r\n`);
    });
    king.terminal
      .create(term.cols, term.rows, profile)
      .then((tid) => {
        if (disposed) void king.terminal.kill(tid);
        else id = tid;
      })
      .catch((err: Error) => term.write(`\x1b[31m${err.message}\x1b[0m\r\n`));
    const input = term.onData((data) => {
      if (id !== null) void king.terminal.write(id, data);
    });
    const ro = new ResizeObserver(() => {
      try {
        fit.fit();
        if (id !== null) void king.terminal.resize(id, term.cols, term.rows);
      } catch {
        /* hidden */
      }
    });
    ro.observe(host.current!);
    return () => {
      disposed = true;
      themeWatch.disconnect();
      ro.disconnect();
      input.dispose();
      offData();
      offExit();
      if (id !== null) void king.terminal.kill(id);
      term.dispose();
    };
  }, [profile]);
  return (
    <div className="terminal-wrap" style={{ height }}>
      <div className="panel-head">
        <Icon name="terminal" size={14} /> {t("views.terminal")} <span className="faint panel-head-sub truncate">· {cwdLabel}</span>
        <span className="spacer" />
        {profiles && profiles.length > 1 && profile && (
          <select
            className="term-shell"
            value={profile}
            aria-label={t("views.terminal.shell")}
            title={`${t("views.terminal.shellHint")}\n${profiles.find((p) => p.id === profile)?.file ?? ""}`}
            onChange={(e) => {
              const id = e.target.value as TerminalProfileId;
              storeProfile(id);
              setProfile(id);
            }}
          >
            {profiles.map((p) => (
              <option key={p.id} value={p.id}>
                {t(`terminal.profile.${p.id}` as MessageKey)}
              </option>
            ))}
          </select>
        )}
        <span className={`term-state ${exitCode === null ? "live" : "ended"}`} role="status">
          <span className={`dot ${exitCode === null ? "ok" : exitCode === 0 ? "" : "err"}`} />
          {exitCode === null ? t("views.terminal.running") : t("views.terminal.exited", { code: exitCode })}
        </span>
        <button className="icon-btn" title={t("views.closeTerminal")} aria-label={t("views.closeTerminal")} onClick={onClose}>
          <Icon name="close" size={14} />
        </button>
      </div>
      <div className="terminal-host" dir="ltr" ref={host} />
    </div>
  );
}

