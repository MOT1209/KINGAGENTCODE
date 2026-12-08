// In-app update notice and the About dialog's update section.
import { useEffect, useState } from "react";
import { RELEASES_URL, type UpdateStatus } from "../../shared/update";
import { errorText, king } from "./api";
import { useT, type I18n } from "./i18n";

export function useUpdateStatus(): [UpdateStatus, (s: UpdateStatus) => void] {
  const [status, setStatus] = useState<UpdateStatus>({ state: "idle" });
  useEffect(() => {
    void king.updates.status().then(setStatus).catch(() => {});
    return king.on("update:status", setStatus);
  }, []);
  return [status, setStatus];
}

async function run(action: () => Promise<UpdateStatus | void>, set: (s: UpdateStatus) => void) {
  try {
    const s = await action();
    if (s) set(s);
  } catch (e) {
    set({ state: "error", message: errorText(e) });
  }
}

/** Bottom-right notice: shown when a new version is available, downloading or ready to install. */
export function UpdateBanner({ status, onChange }: { status: UpdateStatus; onChange: (s: UpdateStatus) => void }) {
  const { t } = useT();
  const [dismissed, setDismissed] = useState<string | null>(null);
  const version = "version" in status ? status.version : "";
  if (!["available", "downloading", "downloaded"].includes(status.state) || dismissed === `${status.state}:${version}`) return null;

  return (
    <div className="toast" role="status" style={{ bottom: 76, width: 360, maxWidth: 360 }}>
      {status.state === "available" && (
        <>
          <div style={{ fontWeight: 600, marginBottom: 4 }}>{t("updates.available", { version: status.version })}</div>
          {status.notes && (
            <div className="faint" dir="auto" style={{ fontSize: 12, maxHeight: 120, overflow: "auto", whiteSpace: "pre-wrap", marginBottom: 8 }}>
              {status.notes}
            </div>
          )}
          <div className="row" style={{ gap: 6, flexWrap: "wrap" }}>
            <button className="btn primary sm" onClick={() => void run(() => king.updates.download(), onChange)}>
              {t("updates.download")}
            </button>
            <button className="btn ghost sm" onClick={() => void king.app.openExternal(RELEASES_URL)}>
              {t("updates.whatsNew")}
            </button>
            <span className="spacer" />
            <button className="btn ghost sm" onClick={() => setDismissed(`available:${status.version}`)}>
              {t("common.later")}
            </button>
          </div>
        </>
      )}
      {status.state === "downloading" && (
        <>
          <div style={{ fontWeight: 600, marginBottom: 6 }}>{t("updates.downloading", { version: status.version, percent: status.percent })}</div>
          <div style={{ height: 6, borderRadius: 3, background: "var(--border-strong)", overflow: "hidden" }}>
            <div style={{ width: `${status.percent}%`, height: "100%", background: "var(--gold)", transition: "width .3s" }} />
          </div>
        </>
      )}
      {status.state === "downloaded" && (
        <>
          <div style={{ fontWeight: 600, marginBottom: 4 }}>{t("updates.ready", { version: status.version })}</div>
          <div className="faint" style={{ fontSize: 12, marginBottom: 8 }}>
            {t("updates.readyHint")}
          </div>
          <div className="row" style={{ gap: 6 }}>
            <button className="btn primary sm" onClick={() => void run(() => king.updates.install(), onChange)}>
              {t("updates.restart")}
            </button>
            <span className="spacer" />
            <button className="btn ghost sm" onClick={() => setDismissed(`downloaded:${status.version}`)}>
              {t("common.later")}
            </button>
          </div>
        </>
      )}
    </div>
  );
}

const describe = (s: UpdateStatus, t: I18n["t"]): string => {
  switch (s.state) {
    case "idle":
      return t("updates.state.idle");
    case "unsupported":
      return s.reason;
    case "checking":
      return t("updates.state.checking");
    case "up-to-date":
      return t("updates.state.upToDate");
    case "available":
      return t("updates.state.available", { version: s.version });
    case "downloading":
      return t("updates.state.downloading", { version: s.version, percent: s.percent });
    case "downloaded":
      return t("updates.state.downloaded", { version: s.version });
    case "error":
      return t("updates.state.error", { message: s.message });
  }
};

/** The update row in the About dialog. */
export function UpdateSection({ status, onChange }: { status: UpdateStatus; onChange: (s: UpdateStatus) => void }) {
  const { t } = useT();
  const busy = status.state === "checking" || status.state === "downloading";
  return (
    <div className="row" style={{ gap: 8, flexWrap: "wrap", alignItems: "center", margin: "4px 0 12px" }}>
      <span className={status.state === "error" ? "" : "faint"} style={{ fontSize: 12, color: status.state === "error" ? "var(--err)" : undefined }}>
        {describe(status, t)}
      </span>
      <span className="spacer" />
      {status.state === "available" ? (
        <button className="btn primary sm" onClick={() => void run(() => king.updates.download(), onChange)}>
          {t("updates.download")}
        </button>
      ) : status.state === "downloaded" ? (
        <button className="btn primary sm" onClick={() => void run(() => king.updates.install(), onChange)}>
          {t("updates.restart")}
        </button>
      ) : (
        status.state !== "unsupported" && (
          <button className="btn sm" disabled={busy} onClick={() => void run(() => king.updates.check(), onChange)}>
            {t("updates.check")}
          </button>
        )
      )}
    </div>
  );
}
