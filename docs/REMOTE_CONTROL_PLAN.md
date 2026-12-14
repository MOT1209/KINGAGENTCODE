# Remote control from phone and web — design plan

Status: **R1 done (2026-12-14): PRs #39 (server, pairing, phone page, settings, Tailscale) and the home Wi-Fi route; merged.** Next: push notifications (D4) and an optional native app. What the user sees and the limits: [KNOWN_LIMITATIONS.md](KNOWN_LIMITATIONS.md); security: [SECURITY_REVIEW.md §18](SECURITY_REVIEW.md).

| Decision | Answer |
|---|---|
| D1 Route | **Tailscale and same Wi-Fi (LAN)** in v1; no hosted relay |
| D2 Client | **Web app (PWA)** served by the desktop |
| D3 Approvals from the phone | **Per device, off until the user turns it on** |
| D4 Push notifications | **Later**; in-app alerts only in v1 |

LAN with a web app: phone browsers do not trust the desktop's self-signed certificate, so the first visit shows a warning that the user accepts by hand, and the app cannot be installed to the home screen over that route. The desktop shows the certificate's fingerprint so the user can compare it in the browser before accepting. Tailscale has a real certificate and is the recommended route.

## 1. Goal

Use a KingAgent that runs on the desktop from a phone or another computer:

- see the project's conversations and follow a running turn live;
- send a message (text, images, `/` commands, `@` files, `$` skills);
- answer approval requests (approve / deny with feedback) and stop a turn;
- see the files a turn changed and their diffs;
- get told when a turn ends or an approval is waiting.

Out of scope for the first version: settings, provider keys, the terminal, MCP management, push and pull requests, editing files by hand. Those stay on the desktop.

The desktop does all the work. Repositories, provider keys, MCP servers, REA and the agent loop stay where they are; a remote client is only a view and a remote control. The desktop must be on and awake.

## 2. How T3 Code does it (reference)

T3 Code runs a server on the machine that holds the repositories and credentials; web, desktop and phone clients are views. Clients talk to it over WebSockets. It offers several routes at once: LAN or Tailscale (no relay), a managed Cloudflare tunnel ("T3 Connect", the Mac connects outward, so no port forwarding), and SSH from its desktop app. Pairing makes a one-time link or QR code that expires after five minutes; the token sits in the URL hash so servers do not log it. Paired devices can be revoked, renew their session while in use, expire after 30 days unused, and can be given explicit scopes. Saved secrets never go back to clients. Their own docs warn that permission modes are not a security boundary on their own.

KingAgent follows the same shape, in smaller steps.

## 3. Architecture

```
 phone / browser ──WSS──▶ KingAgent desktop (main process)
                           ├─ Remote server (new, off by default)
                           │   ├─ pairing + device tokens + scopes
                           │   ├─ allowlisted RPC  ──▶ the same handlers as IPC
                           │   └─ event fan-out    ◀── agent:event, approval:*, sessions
                           └─ existing: AgentManager, ApprovalBroker, SessionStore, Git …
```

### 3.1 One dispatcher for IPC and remote

Today `ipc.ts` registers about 70 `handle(channel, fn)` handlers, each guarded by `isTrustedSender`. The plan refactors this into a table:

```ts
defineHandler("sessions:send", { remote: "chat:send" }, async (ctx, id, payload) => { … });
defineHandler("settings:update", { remote: null }, …);          // desktop only
```

- IPC keeps calling every handler, as today.
- The remote server can call **only** handlers that name a remote scope, and only when the device has that scope. Everything else does not exist for it.
- Handlers get a `ctx` (`{ via: "ipc" | "remote", deviceId? }`) for the audit log and for the few checks that differ.
- Input validation stays in one place (`validatePayload` and friends), so a remote message is checked exactly like a desktop one.

### 3.2 Events

`send(channel, …)` in `index.ts` also hands events to the remote server, which forwards them to connected devices that may see them:

| Event | Needed scope |
|---|---|
| `agent:event` (status, transcript, delta, usage, done, title) | `sessions:read` |
| `approval:request`, `approval:resolved` | `approvals:read` |
| sessions list changes | `sessions:read` |
| `log:entry`, `mcp:status`, `terminal:*`, `agents:changed` | never in v1 |

A client that reconnects asks for the current state (`sessions:load`, pending approvals) instead of relying on missed events.

### 3.3 Transport

- WebSocket with JSON-RPC-style messages: `{id, method, params}` → `{id, result | error}`, and `{event, data}` pushes.
- The device token goes in the first message (`hello`), never in the URL query (logs) and never in a cookie (no CSRF surface).
- Message size limit (20 MB, for images), per-device rate limits, ping/pong with a 30 s timeout.

## 4. Routes to the desktop — **(D1)**

| Route | Works from | HTTPS | Cost / setup | Proposal |
|---|---|---|---|---|
| **A. Tailscale** | anywhere the phone is on the user's tailnet | yes, real certificate via `tailscale serve` | free for personal use; install Tailscale on both | **v1** |
| **B. Same Wi-Fi (LAN)** | home / office network only | self-signed; the browser warns once, the user compares the fingerprint shown on the desktop | none | v1 (decided), Tailscale recommended |
| **C. Hosted relay / tunnel** (like T3 Connect) | anywhere, no setup | yes | needs a server or Cloudflare account and an account system; it is a service to run | later, separate decision |

Default for all routes: the server listens on `127.0.0.1` only. LAN means the user picks one network interface; Tailscale means binding to the tailnet interface (100.x / fd7a:…) only.

## 5. Client — **(D2)**

| Option | Pros | Cons |
|---|---|---|
| **Web app (PWA) served by the desktop** | nothing to install; reuses the React renderer (chat, transcript, composer, approval dialog) | needs real HTTPS (route A); push notifications on iPhone only for installed PWAs |
| **Native app (Expo / React Native)** | works with route B through certificate pinning; proper push notifications; app-store presence | store review, a second code base for the UI, signing accounts |

Proposal: start with the **PWA** (it shares most code and ships fastest), keep the protocol ready for an Expo app later.

## 6. Pairing and devices

1. Desktop: Settings → Remote → *Turn on* (off by default) → *Pair a device*. KingAgent shows a QR code and a link: `https://<host>/#pair=<one-time token>&fp=<certificate fingerprint>`.
2. The token is 32 random bytes, valid for **5 minutes and one use**, kept in the URL **hash** (never sent to a server log).
3. The phone redeems it and receives a **device token** (32 random bytes). The desktop stores only its SHA-256 hash, plus name, scopes, created and last-seen dates.
4. The desktop shows a confirmation: *"Allow iPhone (Safari) to control KingAgent?"* with a 4-digit code that the phone also shows. Nothing works until the desktop user confirms.
5. Devices are listed in Settings → Remote, each with *Revoke*. A device unused for **30 days** expires. Turning Remote off disconnects all devices.

## 7. Scopes — **(D3)**

| Scope | Allows | Default for a new device |
|---|---|---|
| `sessions:read` | list conversations, read transcripts, follow live turns, see diffs of changed files | on |
| `chat:send` | send messages (with images, commands, files, skills), start a new conversation, stop a turn, change the mode down to Plan/Manual | on |
| `approvals:respond` | answer approval requests | **off**; the user turns it on per device |
| `mode:auto` | switch a conversation to Accept Edits or Auto | off |
| — | settings, keys, terminal, MCP, Git push, deleting conversations | not available remotely in v1 |

Approvals from the phone show the same details as on the desktop (command, file, diff). When the desktop is in use, the dialog appears on both and the first answer wins (the broker already settles a request once).

## 8. Security requirements

- **Off by default**, opt-in per route; a visible indicator on the desktop while a device is connected, and a one-click *Disconnect all*.
- **DNS rebinding / CSRF:** check the `Host` header against the configured names and the `Origin` of the WebSocket upgrade; no wildcard CORS; tokens never in cookies or URLs.
- **Secrets never leave the desktop:** provider keys, MCP tokens and OAuth tokens are not reachable through any remote method. Settings are not readable remotely.
- **Brute force:** pairing and hello attempts are rate-limited per IP (e.g. 5 per minute); constant-time token comparison.
- **Audit:** every remote call (device, method, time, result) goes into the logs; the desktop's activity panel marks actions that came from a device.
- **Same checks as the desktop:** permission policy, approvals, path guards, attachment validation and Plan-mode limits apply unchanged. A device cannot widen a mode beyond its `mode:auto` scope.
- **Power:** optional "keep the computer awake while a device is connected" (Electron `powerSaveBlocker`), off by default.
- **Review:** the remote server gets its own section in `SECURITY_REVIEW.md` and a dedicated review before release.

## 9. Notifications — **(D4)**

- In the PWA while open: in-page alerts (no setup).
- Push to a closed app needs a push service: Web Push (VAPID, works without our own server only through the browser vendors' push services) or, with an Expo app, Expo/APNs/FCM. Messages would carry no content, only "Approval waiting in *conversation title*".
- Proposal: v1 without background push; decide after v1 is in use.

## 10. Phases

| Phase | Content | Size |
|---|---|---|
| ✅ **R1a** | Handler table refactor (no behavior change) + remote server skeleton on `127.0.0.1`, token store, pairing, scopes, audit, tests | 1 PR |
| ✅ **R1b** | PWA client: conversation list, live transcript, composer, approval dialog, stop; mobile layout (RTL) | 1 PR |
| ✅ **R1c** | Tailscale route (bind to tailnet interface + `tailscale serve` instructions), Settings → Remote UI (devices, revoke, scopes), docs, security review | 1 PR |
| ✅ R2a | Home Wi-Fi route: HTTPS with a self-signed certificate made on the computer, fingerprint shown to compare, private-network peers only (done in the web app, not only a native app) | merged with R1 |
| R2b | Push notifications | later |
| R3 | Hosted relay / tunnel | separate decision |

## 11. Tests

- Unit: token store (hashing, expiry, revoke), pairing (one use, 5-minute expiry, code confirmation), scope checks for every remote method, Host/Origin checks, rate limits.
- Integration: a real WebSocket client against the server inside the test (no Electron): pair, send a message to a fake model, receive transcript events, answer an approval, be refused without the scope, be cut off after revoke.
- End to end: the built app with Playwright, with the PWA opened in a mobile viewport (Arabic, RTL).

## 12. Decisions (all answered — see the table at the top)

- **D1 Route:** Tailscale first (proposal), LAN, or a hosted relay?
- **D2 Client:** PWA served by the desktop (proposal) or an Expo app?
- **D3 Approvals from the phone:** allowed per device after the user turns it on (proposal), never, or always?
- **D4 Push notifications:** later (proposal) or in v1?
