// OAuth sign-in for remote MCP servers (MCP authorization: OAuth 2.1 + PKCE,
// dynamic client registration), using the SDK's OAuthClientProvider.
//
// The browser comes back to a one-shot loopback server on 127.0.0.1 (RFC 8252).
// Tokens and the client registration are stored encrypted by SettingsStore.
import http from "node:http";
import { randomBytes } from "node:crypto";
import type { AddressInfo } from "node:net";
import type { OAuthClientProvider } from "@modelcontextprotocol/sdk/client/auth.js";
import type { OAuthClientInformationMixed, OAuthClientMetadata, OAuthTokens } from "@modelcontextprotocol/sdk/shared/auth.js";

/** What is kept (encrypted) for one server. */
export interface StoredOAuth {
  /** The MCP URL these credentials belong to; a different URL starts over. */
  serverUrl: string;
  tokens?: OAuthTokens;
  client?: OAuthClientInformationMixed;
  /** Loopback port registered as redirect URI with `client`. */
  port?: number;
}

export interface OAuthStore {
  load(serverId: string): StoredOAuth | undefined;
  save(serverId: string, data: StoredOAuth | undefined): void;
}

export const OAUTH_CALLBACK_PATH = "/callback";

/** A client the user registered with the provider (no dynamic registration). */
export interface StaticOAuthClient {
  clientId: string;
  clientSecret?: string;
  scope?: string;
}
export const OAUTH_TIMEOUT_MS = 5 * 60_000;

/**
 * Provider for one server. Outside an interactive sign-in it never opens a
 * browser: `redirectToAuthorization` only records that sign-in is needed, so a
 * background reconnect can never pop a login page on its own.
 */
export class KingOAuthProvider implements OAuthClientProvider {
  private verifier = "";
  private readonly stateValue = randomBytes(24).toString("base64url");
  /** Set when the SDK wanted to send the user to the authorization page. */
  authorizationUrl: URL | null = null;

  constructor(
    private readonly serverId: string,
    private readonly serverUrl: string,
    private readonly store: OAuthStore,
    private readonly clientName: string,
    /** Loopback port of the running sign-in; undefined outside a sign-in. */
    private readonly port: number | undefined = undefined,
    /** Called with the authorization URL during an interactive sign-in. */
    private readonly openBrowser: ((url: URL) => void | Promise<void>) | undefined = undefined,
    /** Use this client instead of registering one. */
    private readonly staticClient: StaticOAuthClient | undefined = undefined,
  ) {}

  private data(): StoredOAuth {
    const d = this.store.load(this.serverId);
    return d && d.serverUrl === this.serverUrl ? d : { serverUrl: this.serverUrl };
  }

  private update(patch: Partial<StoredOAuth>): void {
    this.store.save(this.serverId, { ...this.data(), ...patch, serverUrl: this.serverUrl });
  }

  get redirectUrl(): string {
    const port = this.port ?? this.data().port ?? 0;
    return `http://127.0.0.1:${port}${OAUTH_CALLBACK_PATH}`;
  }

  get clientMetadata(): OAuthClientMetadata {
    return {
      client_name: this.clientName,
      redirect_uris: [this.redirectUrl],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: this.staticClient?.clientSecret ? "client_secret_post" : "none",
      ...(this.staticClient?.scope ? { scope: this.staticClient.scope } : {}),
    };
  }

  state(): string {
    return this.stateValue;
  }

  expectedState(): string {
    return this.stateValue;
  }

  clientInformation(): OAuthClientInformationMixed | undefined {
    if (this.staticClient) {
      return {
        client_id: this.staticClient.clientId,
        ...(this.staticClient.clientSecret ? { client_secret: this.staticClient.clientSecret } : {}),
      };
    }
    return this.data().client;
  }

  saveClientInformation(client: OAuthClientInformationMixed): void {
    if (this.staticClient) return; // never replaced by a registration
    this.update({ client, port: this.port ?? this.data().port });
  }

  tokens(): OAuthTokens | undefined {
    return this.data().tokens;
  }

  saveTokens(tokens: OAuthTokens): void {
    this.update({ tokens });
  }

  async redirectToAuthorization(url: URL): Promise<void> {
    if (url.protocol !== "https:" && !(url.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname))) {
      throw new Error(`Refusing to open a non-https authorization page: ${url.protocol}//${url.host}`);
    }
    this.authorizationUrl = url;
    if (this.openBrowser) await this.openBrowser(url);
  }

  saveCodeVerifier(verifier: string): void {
    this.verifier = verifier;
  }

  codeVerifier(): string {
    if (!this.verifier) throw new Error("No PKCE verifier for this sign-in.");
    return this.verifier;
  }

  invalidateCredentials(scope: "all" | "client" | "tokens" | "verifier" | "discovery"): void {
    if (scope === "verifier") this.verifier = "";
    else if (scope === "tokens") this.update({ tokens: undefined });
    else if (scope === "client") this.update({ client: undefined });
    else if (scope === "all") this.store.save(this.serverId, undefined);
  }
}

/** True when tokens are stored for this server and URL. */
export function hasStoredTokens(store: OAuthStore, serverId: string, serverUrl: string): boolean {
  const d = store.load(serverId);
  return !!d && d.serverUrl === serverUrl && !!d.tokens?.access_token;
}

export interface LoopbackListener {
  port: number;
  /** Resolves with the authorization code once the browser comes back with the right `state`. */
  code: Promise<string>;
  close(): void;
}

const PAGE = (title: string, body: string) =>
  `<!doctype html><html><head><meta charset="utf-8"><title>KingAgent</title>` +
  `<style>body{font-family:system-ui,"Segoe UI",Tahoma,sans-serif;background:#0A0D14;color:#E8E6E1;display:grid;place-items:center;height:100vh;margin:0}` +
  `main{text-align:center;max-width:32rem}h1{color:#F5B83D;font-size:1.4rem}</style></head>` +
  `<body><main><h1>${title}</h1><p>${body}</p></main></body></html>`;

/**
 * One-shot HTTP listener on 127.0.0.1 for the OAuth redirect. Only GET
 * /callback with the expected `state` is accepted; it stops after the first
 * valid answer, an error from the authorization server, or the timeout.
 */
export async function startLoopback(
  expectedState: () => string,
  preferredPort = 0,
  timeoutMs = OAUTH_TIMEOUT_MS,
  /** The provider has exactly this redirect URL registered: fail instead of taking another port. */
  requirePort = false,
): Promise<LoopbackListener> {
  let settle!: { resolve: (code: string) => void; reject: (err: Error) => void };
  const code = new Promise<string>((resolve, reject) => (settle = { resolve, reject }));
  code.catch(() => {}); // a sign-in nobody awaits any more must not crash the process
  let done = false;
  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    if (req.method !== "GET" || url.pathname !== OAUTH_CALLBACK_PATH) {
      res.writeHead(404).end();
      return;
    }
    const send = (status: number, title: string, body: string) => {
      res.writeHead(status, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
      res.end(PAGE(title, body));
    };
    if (done) return send(410, "KingAgent", "This sign-in link was already used. انتهت صلاحية رابط الدخول هذا.");
    if (url.searchParams.get("state") !== expectedState()) {
      return send(400, "Sign-in not accepted · لم يُقبل تسجيل الدخول", "The response did not match this sign-in. Try again from KingAgent.");
    }
    const error = url.searchParams.get("error");
    const authCode = url.searchParams.get("code");
    done = true;
    if (error || !authCode) {
      send(400, "Sign-in cancelled · أُلغي تسجيل الدخول", "You can close this window. يمكنك إغلاق هذه النافذة.");
      finish(new Error(`Sign-in was not completed: ${(url.searchParams.get("error_description") ?? error ?? "no code").slice(0, 300)}`));
      return;
    }
    send(200, "Signed in · تم تسجيل الدخول", "You can close this window and return to KingAgent. يمكنك إغلاق هذه النافذة والعودة إلى KingAgent.");
    finish(null, authCode);
  });
  const timer = setTimeout(() => finish(new Error("Sign-in timed out.")), timeoutMs);
  function finish(err: Error | null, value?: string) {
    done = true;
    clearTimeout(timer);
    setImmediate(() => server.close());
    if (err) settle.reject(err);
    else settle.resolve(value!);
  }
  const listen = (port: number) =>
    new Promise<number>((resolve, reject) => {
      server.once("error", reject);
      server.listen(port, "127.0.0.1", () => {
        server.off("error", reject);
        resolve((server.address() as AddressInfo).port);
      });
    });
  let port: number;
  try {
    port = await listen(preferredPort);
  } catch (err) {
    if (requirePort) {
      clearTimeout(timer);
      throw new Error(`Port ${preferredPort} on 127.0.0.1 is in use; the sign-in needs it (${(err as Error).message}).`, { cause: err });
    }
    port = await listen(0); // the registered port is busy: a new one (and a new registration) is used
  }
  return {
    port,
    code,
    close: () => {
      if (!done) finish(new Error("Sign-in was cancelled."));
    },
  };
}
