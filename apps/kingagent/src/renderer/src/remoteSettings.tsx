/**
 * Settings → Remote: use KingAgent from a phone or another browser (docs/REMOTE_CONTROL_PLAN.md).
 * Turning it on, the route, pairing with a QR code, devices and what each may do.
 */
import { useEffect, useMemo, useState } from "react";
import qrcode from "qrcode-generator";
import type { RemotePairRequest, RemoteStatus, Settings } from "../../shared/types";
import { errorText, king } from "./api";
import { Icon } from "./brand";
import { useT } from "./i18n";

const SCOPES = ["sessions:read", "chat:send", "approvals:respond", "mode:auto"] as const;

/** A QR code drawn as SVG rectangles (no HTML from the library). */
export function QrCode({ text, size = 200 }: { text: string; size?: number }) {
  const cells = useMemo(() => {
    const qr = qrcode(0, "M");
    qr.addData(text);
    qr.make();
    const n = qr.getModuleCount();
    const dark: Array<[number, number]> = [];
    for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (qr.isDark(r, c)) dark.push([c, r]);
    return { n, dark };
  }, [text]);
  const m = 4; // quiet zone
  const total = cells.n + m * 2;
  return (
    <svg width={size} height={size} viewBox={`0 0 ${total} ${total}`} className="qr" role="img" aria-label="QR code" shapeRendering="crispEdges">
      <rect width={total} height={total} fill="#fff" />
      {cells.dark.map(([x, y]) => (
        <rect key={`${x},${y}`} x={x + m} y={y + m} width={1} height={1} fill="#000" />
      ))}
    </svg>
  );
}

export function useRemoteStatus(): [RemoteStatus | null, () => void] {
  const [status, setStatus] = useState<RemoteStatus | null>(null);
  const refresh = () => {
    king.remote
      .status()
      .then(setStatus)
      .catch(() => setStatus(null));
  };
  useEffect(() => {
    refresh();
    return king.on("remote:changed", refresh);
  }, []);
  return [status, refresh];
}

export function RemoteSettingsPane({ draft, setDraft, saved }: { draft: Settings; setDraft: (s: Settings) => void; saved: Settings }) {
  const { t } = useT();
  const [status] = useRemoteStatus();
  const [pair, setPair] = useState<{ link: string; expiresAt: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const r = draft.remote;
  const set = (patch: Partial<Settings["remote"]>) => setDraft({ ...draft, remote: { ...r, ...patch } });
  const unsaved = JSON.stringify(saved.remote) !== JSON.stringify(draft.remote);

  return (
    <div className="remote-settings">
      <p className="muted mt-0">{t("remote.settings.intro")}</p>
      <label className="row gap-8">
        <input type="checkbox" checked={r.enabled} onChange={(e) => set({ enabled: e.target.checked })} />
        <span>{t("remote.settings.enable")}</span>
      </label>
      <fieldset className="remote-routes" disabled={!r.enabled}>
        <legend className="faint fs-sm">{t("remote.settings.route")}</legend>
        {(["tailscale", "local", "lan"] as const).map((route) => (
          <label key={route} className="row gap-8 align-start">
            <input type="radio" name="route" checked={r.route === route} onChange={() => set({ route })} />
            <span>
              <b>{t(`remote.route.${route}`)}</b>
              <span className="faint fs-sm block">{t(`remote.route.${route}.hint`)}</span>
            </span>
          </label>
        ))}
      </fieldset>
      {r.enabled && r.route === "tailscale" && (
        <label className="block">
          <span className="faint fs-sm">{t("remote.settings.tailnetName")}</span>
          <input
            dir="ltr"
            placeholder="my-pc.tail1234.ts.net"
            value={r.hostNames[0] ?? ""}
            onChange={(e) => set({ hostNames: e.target.value.trim() ? [e.target.value.trim().toLowerCase()] : [] })}
          />
        </label>
      )}
      <label className="block">
        <span className="faint fs-sm">{t("remote.settings.port")}</span>
        <input type="number" dir="ltr" min={1024} max={65535} value={r.port} onChange={(e) => set({ port: Number(e.target.value) || r.port })} />
      </label>
      {unsaved && <div className="notice info fs-sm">{t("remote.settings.saveFirst")}</div>}

      {status && (
        <div className="remote-status">
          <div className="row gap-8">
            <span className={`dot ${status.running ? "ok" : status.error ? "err" : ""}`} />
            <b>{status.running ? t("remote.status.running") : status.enabled ? t("remote.status.stopped") : t("remote.status.off")}</b>
          </div>
          {status.error && <div className="notice error fs-sm">{status.error}</div>}
          {status.running && status.urls.map((u) => (
            <div key={u} className="mono fs-sm" dir="ltr">
              {u}
            </div>
          ))}
          {status.running && status.route === "tailscale" && status.serveCommand && (
            <div className="fs-sm">
              {t("remote.status.serve")}
              <pre className="remote-cmd" dir="ltr">
                {status.serveCommand}
              </pre>
            </div>
          )}
          {status.running && status.route === "lan" && status.certificate && (
            <div className="notice info fs-sm">
              <div>{t("remote.lan.warning")}</div>
              <div className="mt-4">{t("remote.lan.fingerprint")}</div>
              <div className="mono remote-fp" dir="ltr">
                {status.certificate.fingerprint}
              </div>
              <div className="faint">{t("remote.lan.firewall")}</div>
            </div>
          )}
          {status.running && status.route === "tailscale" && !status.urls.length && <div className="notice warn fs-sm">{t("remote.status.needName")}</div>}
          {status.running && status.urls.length > 0 && (
            <button
              className="btn primary"
              onClick={() => {
                setError(null);
                king.remote
                  .pairStart()
                  .then(setPair)
                  .catch((e) => setError(errorText(e)));
              }}
            >
              <Icon name="plus" size={14} /> {t("remote.pair")}
            </button>
          )}
          {pair && (
            <div className="remote-pair">
              <QrCode text={pair.link} />
              <div className="grow minw-0">
                <p className="mt-0">{t("remote.pair.scan")}</p>
                <div className="mono fs-sm remote-link" dir="ltr">
                  {pair.link}
                </div>
                <p className="faint fs-sm">{t("remote.pair.expires", { time: new Date(pair.expiresAt).toLocaleTimeString() })}</p>
              </div>
            </div>
          )}
          {error && <div className="notice error fs-sm">{error}</div>}

          <h4>{t("remote.devices")}</h4>
          {status.devices.length === 0 && <p className="faint fs-sm">{t("remote.devices.none")}</p>}
          {status.devices.map((d) => (
            <div key={d.id} className="remote-device">
              <div className="row gap-8">
                <span className={`dot ${d.connected ? "ok" : ""}`} />
                <b className="grow truncate" dir="auto">
                  {d.name}
                </b>
                <button className="btn sm danger" onClick={() => void king.remote.revoke(d.id)}>
                  {t("remote.devices.remove")}
                </button>
              </div>
              <div className="faint fs-sm">{t("remote.devices.lastSeen", { time: new Date(d.lastSeenAt).toLocaleString() })}</div>
              <div className="remote-scopes">
                {SCOPES.map((s) => (
                  <label key={s} className="row gap-6">
                    <input
                      type="checkbox"
                      checked={d.scopes.includes(s)}
                      onChange={(e) => void king.remote.setScopes(d.id, e.target.checked ? [...d.scopes, s] : d.scopes.filter((x) => x !== s))}
                    />
                    <span className="fs-sm">{t(`remote.scope.${s}`)}</span>
                  </label>
                ))}
              </div>
            </div>
          ))}
          {status.devices.some((d) => d.connected) && (
            <button className="btn sm" onClick={() => void king.remote.disconnectAll()}>
              {t("remote.disconnectAll")}
            </button>
          )}
        </div>
      )}
    </div>
  );
}

/** Shown on the desktop whenever a device asks to pair (wherever the user is). */
export function PairRequestDialog({ req, onClose }: { req: RemotePairRequest; onClose: () => void }) {
  const { t } = useT();
  const decide = (ok: boolean) => {
    void king.remote.pairDecide(req.id, ok).finally(onClose);
  };
  return (
    <div className="overlay">
      <div className="dialog" role="dialog" aria-modal="true" aria-label={t("remote.pairRequest.title")}>
        <div className="dialog-head">
          <span className="approval-kind">
            <Icon name="globe" size={17} />
          </span>
          <div>
            <h2>{t("remote.pairRequest.title")}</h2>
            <div className="faint fs-sm" dir="auto">
              {t("remote.pairRequest.body", { name: req.deviceName, from: req.from })}
            </div>
          </div>
        </div>
        <div className="dialog-body">
          <div className="remote-code-desktop" dir="ltr">
            {req.code}
          </div>
          <p className="faint fs-sm mb-0">{t("remote.pairRequest.check")}</p>
        </div>
        <div className="dialog-foot">
          <span className="spacer" />
          <button className="btn" onClick={() => decide(false)}>
            {t("remote.deny")}
          </button>
          <button className="btn primary" onClick={() => decide(true)}>
            {t("remote.pairRequest.allow")}
          </button>
        </div>
      </div>
    </div>
  );
}
