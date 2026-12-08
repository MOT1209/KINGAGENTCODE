// 0.3.3: remote (HTTP) MCP servers, OAuth sign-in, and the review fixes that came with them.
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { z } from "zod";
import { McpManager, isAuthError } from "../src/main/mcp/manager";
import { KingOAuthProvider, hasStoredTokens, startLoopback, type OAuthStore, type StoredOAuth } from "../src/main/mcp/oauth";
import { cliCommand } from "../src/main/agent/providers/claudeCli";
import { isSecretName, scrubbedEnv } from "../src/main/childEnv";
import { SettingsStore, defaultSettings, isSafeCliPath, normalizeMcpServer, normalizeSettings, type SecretCipher } from "../src/main/settings";
import { REDACTED, ToolLog, redactText, summarizeInput } from "../src/main/toolLog";
import { checkMcpUrl, cleanHeaders, parseHeaderLines } from "../src/shared/mcpRemote";
import type { McpServerConfig, McpServerStatus, Settings } from "../src/shared/types";

let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "kingagent-remote-"));
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const fakeCipher: SecretCipher = {
  available: () => true,
  encrypt: (s) => Buffer.from(`enc:${s}`, "utf8"),
  decrypt: (b) => b.toString("utf8").replace(/^enc:/, ""),
};

const waitFor = async (cond: () => boolean, what: string, timeoutMs = 15_000) => {
  const start = Date.now();
  while (!cond()) {
    if (Date.now() - start > timeoutMs) throw new Error(`Timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 25));
  }
};

/* ---------- a small remote MCP server, optionally behind OAuth ---------- */

interface FakeRemote {
  url: string;
  base: string;
  close: () => Promise<void>;
  /** Header values the MCP endpoint received. */
  seenHeaders: string[];
  registered: number;
}

async function startRemote(opts: { oauth?: boolean; requiredHeader?: [string, string]; staticClient?: { id: string; secret: string } } = {}): Promise<FakeRemote> {
  const state = { seenHeaders: [] as string[], registered: 0, codes: new Map<string, string>() };
  let base = "";
  const json = (res: http.ServerResponse, status: number, body: unknown) => {
    res.writeHead(status, { "Content-Type": "application/json" });
    res.end(JSON.stringify(body));
  };
  const readBody = (req: http.IncomingMessage) =>
    new Promise<string>((resolve) => {
      let b = "";
      req.on("data", (c) => (b += c));
      req.on("end", () => resolve(b));
    });
  // eslint-disable-next-line @typescript-eslint/no-misused-promises -- test server; Node ignores the returned promise
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", base);
    if (url.pathname === "/.well-known/oauth-protected-resource/mcp" || url.pathname === "/.well-known/oauth-protected-resource") {
      return json(res, 200, { resource: `${base}/mcp`, authorization_servers: [base] });
    }
    if (url.pathname === "/.well-known/oauth-authorization-server") {
      return json(res, 200, {
        issuer: base,
        authorization_endpoint: `${base}/authorize`,
        token_endpoint: `${base}/token`,
        ...(opts.staticClient ? {} : { registration_endpoint: `${base}/register` }),
        response_types_supported: ["code"],
        grant_types_supported: ["authorization_code", "refresh_token"],
        code_challenge_methods_supported: ["S256"],
        token_endpoint_auth_methods_supported: opts.staticClient ? ["client_secret_basic", "client_secret_post"] : ["none"],
      });
    }
    if (url.pathname === "/register" && req.method === "POST") {
      state.registered++;
      const meta = JSON.parse(await readBody(req));
      return json(res, 201, { ...meta, client_id: `client-${state.registered}` });
    }
    if (url.pathname === "/token" && req.method === "POST") {
      const form = new URLSearchParams(await readBody(req));
      if (opts.staticClient) {
        const basic = req.headers.authorization?.startsWith("Basic ")
          ? Buffer.from(req.headers.authorization.slice(6), "base64").toString().split(":").map(decodeURIComponent)
          : [form.get("client_id"), form.get("client_secret")];
        if (basic[0] !== opts.staticClient.id || basic[1] !== opts.staticClient.secret) return json(res, 401, { error: "invalid_client" });
      }
      if (form.get("grant_type") === "authorization_code" && form.get("code") === "good-code") {
        return json(res, 200, { access_token: "access-123", token_type: "Bearer", refresh_token: "refresh-1", expires_in: 3600 });
      }
      return json(res, 400, { error: "invalid_grant" });
    }
    if (url.pathname === "/mcp") {
      const auth = req.headers.authorization ?? "";
      if (opts.requiredHeader) state.seenHeaders.push(String(req.headers[opts.requiredHeader[0].toLowerCase()] ?? ""));
      if (opts.oauth && auth !== "Bearer access-123") {
        res.writeHead(401, { "WWW-Authenticate": `Bearer resource_metadata="${base}/.well-known/oauth-protected-resource/mcp"` });
        return res.end();
      }
      if (opts.requiredHeader && req.headers[opts.requiredHeader[0].toLowerCase()] !== opts.requiredHeader[1]) {
        res.writeHead(401);
        return res.end();
      }
      const mcp = new McpServer({ name: "remote-fake", version: "1.0.0" });
      mcp.registerTool("echo", { description: "Echo text", inputSchema: { text: z.string() } }, async ({ text }) => ({
        content: [{ type: "text", text: `echo: ${text}` }],
      }));
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
      res.on("close", () => void transport.close());
      await mcp.connect(transport);
      const body = req.method === "POST" ? JSON.parse((await readBody(req)) || "null") : undefined;
      await transport.handleRequest(req, res, body);
      return;
    }
    res.writeHead(404).end();
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    url: `${base}/mcp`,
    base,
    seenHeaders: state.seenHeaders,
    get registered() {
      return state.registered;
    },
    close: () =>
      new Promise<void>((r) => {
        server.closeAllConnections();
        server.close(() => r());
      }),
  };
}

function remoteServer(url: string, extra: Partial<McpServerConfig> = {}): McpServerConfig {
  return {
    id: "remote",
    name: "Remote",
    transport: "http",
    command: "",
    args: [],
    url,
    enabled: true,
    disabledTools: [],
    toolPermissions: {},
    startupTimeoutMs: 10_000,
    ...extra,
  };
}

function settingsWith(server: McpServerConfig): Settings {
  return { ...defaultSettings(), mcpServers: [server] };
}

function memoryStore(): OAuthStore & { data: Map<string, StoredOAuth> } {
  const data = new Map<string, StoredOAuth>();
  return { data, load: (id) => data.get(id), save: (id, d) => (d ? data.set(id, d) : data.delete(id)) };
}

const noLaunch = () => {
  throw new Error("stdio not used here");
};

describe("remote MCP servers (Streamable HTTP)", () => {
  it("connects, lists tools and calls one", async () => {
    const remote = await startRemote();
    let status: McpServerStatus[] = [];
    const mcp = new McpManager((s) => (status = s), "0.3.3-test", noLaunch);
    try {
      await mcp.reconcile(settingsWith(remoteServer(remote.url)));
      await waitFor(() => status[0]?.state === "connected", "connected");
      expect(status[0]!.transport).toBe("http");
      expect(status[0]!.tools.map((t) => t.name)).toEqual(["echo"]);
      expect(mcp.agentTools().map((t) => t.qualifiedName)).toEqual(["mcp__remote__echo"]);
      const r = await mcp.callTool("remote", "echo", { text: "مرحبا" });
      expect(r).toEqual({ text: "echo: مرحبا", isError: false });
    } finally {
      await mcp.closeAll();
      await remote.close();
    }
  });

  it("sends configured headers (token-based servers such as GitHub)", async () => {
    const remote = await startRemote({ requiredHeader: ["Authorization", "Bearer ghp_example"] });
    let status: McpServerStatus[] = [];
    const mcp = new McpManager((s) => (status = s), "0.3.3-test", noLaunch);
    try {
      await mcp.reconcile(settingsWith(remoteServer(remote.url, { headers: { Authorization: "Bearer ghp_example" }, oauth: false })));
      await waitFor(() => status[0]?.state === "connected", "connected with header");
      expect(remote.seenHeaders).toContain("Bearer ghp_example");
    } finally {
      await mcp.closeAll();
      await remote.close();
    }
  });

  it("a wrong token is an error, not a sign-in prompt, when OAuth is off", async () => {
    const remote = await startRemote({ requiredHeader: ["Authorization", "Bearer right"] });
    let status: McpServerStatus[] = [];
    const mcp = new McpManager((s) => (status = s), "0.3.3-test", noLaunch, { oauthStore: memoryStore() });
    try {
      await mcp.reconcile(settingsWith(remoteServer(remote.url, { headers: { Authorization: "Bearer wrong" }, oauth: false })));
      await waitFor(() => status[0]?.state === "error", "error");
    } finally {
      await mcp.closeAll();
      await remote.close();
    }
  });

  it("refuses non-https URLs to other machines without connecting", async () => {
    let status: McpServerStatus[] = [];
    const mcp = new McpManager((s) => (status = s), "0.3.3-test", noLaunch);
    await mcp.reconcile(settingsWith(remoteServer("http://example.com/mcp")));
    expect(status[0]!.state).toBe("error");
    await mcp.closeAll();
  });

  it("an unreachable server ends in error", async () => {
    let status: McpServerStatus[] = [];
    const mcp = new McpManager((s) => (status = s), "0.3.3-test", noLaunch);
    await mcp.reconcile(settingsWith(remoteServer("http://127.0.0.1:9/mcp", { startupTimeoutMs: 5_000 })));
    await waitFor(() => status[0]?.state === "error", "error");
    await mcp.closeAll();
  });
});

describe("OAuth sign-in", () => {
  it("marks a server that needs sign-in without opening a browser, then signs in through the loopback", async () => {
    const remote = await startRemote({ oauth: true });
    const store = memoryStore();
    const opened: string[] = [];
    let status: McpServerStatus[] = [];
    const mcp = new McpManager((s) => (status = s), "0.3.3-test", noLaunch, {
      oauthStore: store,
      openExternal: async (url) => {
        opened.push(url);
        // Play the browser: the authorization server sends the user back with a code and the state.
        const u = new URL(url);
        const back = new URL(u.searchParams.get("redirect_uri")!);
        back.searchParams.set("code", "good-code");
        back.searchParams.set("state", u.searchParams.get("state")!);
        const res = await fetch(back);
        expect(res.status).toBe(200);
      },
    });
    try {
      await mcp.reconcile(settingsWith(remoteServer(remote.url)));
      await waitFor(() => status[0]?.state === "needs-auth", "needs-auth");
      expect(opened).toEqual([]); // background connects never open the browser
      expect(remote.registered).toBe(0); // nor register a client

      await mcp.signIn("remote");
      expect(opened).toHaveLength(1);
      expect(opened[0]).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/authorize\?/);
      expect(new URL(opened[0]!).searchParams.get("code_challenge_method")).toBe("S256");
      await waitFor(() => status[0]?.state === "connected", "connected after sign-in");
      expect(status[0]!.signedIn).toBe(true);
      expect(store.data.get("remote")?.tokens?.access_token).toBe("access-123");

      // A restart reuses the stored tokens without a browser.
      await mcp.restart("remote");
      await waitFor(() => status[0]?.state === "connected", "reconnected");
      expect(opened).toHaveLength(1);

      await mcp.signOut("remote");
      expect(store.data.has("remote")).toBe(false);
      await waitFor(() => status[0]?.state === "needs-auth", "needs-auth after sign-out");
    } finally {
      await mcp.closeAll();
      await remote.close();
    }
  });

  it("signs in with the user's own OAuth client when the server has no dynamic registration (Google, Slack)", async () => {
    const remote = await startRemote({ oauth: true, staticClient: { id: "my-client.apps", secret: "s3cr3t" } });
    const store = memoryStore();
    let status: McpServerStatus[] = [];
    const seen: URL[] = [];
    const port = 31000 + Math.floor(Math.random() * 2000);
    const mcp = new McpManager((s) => (status = s), "0.3.3-test", noLaunch, {
      oauthStore: store,
      openExternal: async (url) => {
        const u = new URL(url);
        seen.push(u);
        const back = new URL(u.searchParams.get("redirect_uri")!);
        back.searchParams.set("code", "good-code");
        back.searchParams.set("state", u.searchParams.get("state")!);
        await fetch(back);
      },
    });
    try {
      await mcp.reconcile(
        settingsWith(remoteServer(remote.url, { oauthClientId: "my-client.apps", oauthClientSecret: "s3cr3t", oauthScope: "scope.a scope.b", oauthCallbackPort: port })),
      );
      await waitFor(() => status[0]?.state === "needs-auth", "needs-auth");
      await mcp.signIn("remote");
      await waitFor(() => status[0]?.state === "connected", "connected");
      expect(remote.registered).toBe(0);
      expect(seen[0]!.searchParams.get("client_id")).toBe("my-client.apps");
      expect(seen[0]!.searchParams.get("scope")).toBe("scope.a scope.b");
      expect(seen[0]!.searchParams.get("redirect_uri")).toBe(`http://127.0.0.1:${port}/callback`);
      expect(store.data.get("remote")?.client).toBeUndefined(); // the user's client is never stored as a registration
    } finally {
      await mcp.closeAll();
      await remote.close();
    }
  });

  it("a fixed callback port that is busy fails clearly instead of using another port", async () => {
    const blocker = http.createServer();
    await new Promise<void>((r) => blocker.listen(0, "127.0.0.1", r));
    const port = (blocker.address() as AddressInfo).port;
    try {
      await expect(startLoopback(() => "s", port, 1000, true)).rejects.toThrow(new RegExp(`Port ${port}`));
    } finally {
      blocker.close();
    }
  });

  it("the loopback accepts only the expected state, once", async () => {
    const listener = await startLoopback(() => "s3cret");
    const base = `http://127.0.0.1:${listener.port}/callback`;
    expect((await fetch(`${base}?code=x&state=wrong`)).status).toBe(400);
    expect((await fetch(`http://127.0.0.1:${listener.port}/other`)).status).toBe(404);
    expect((await fetch(`${base}?code=abc&state=s3cret`)).status).toBe(200);
    await expect(listener.code).resolves.toBe("abc");
  });

  it("the loopback reports an authorization error and times out", async () => {
    const denied = await startLoopback(() => "st");
    await fetch(`http://127.0.0.1:${denied.port}/callback?error=access_denied&state=st`);
    await expect(denied.code).rejects.toThrow(/access_denied/);
    const slow = await startLoopback(() => "st", 0, 50);
    await expect(slow.code).rejects.toThrow(/timed out/);
  });

  it("stored tokens belong to one URL", () => {
    const store = memoryStore();
    const p = new KingOAuthProvider("s", "https://a.example/mcp", store, "KingAgent");
    p.saveTokens({ access_token: "t", token_type: "Bearer" });
    expect(hasStoredTokens(store, "s", "https://a.example/mcp")).toBe(true);
    expect(hasStoredTokens(store, "s", "https://b.example/mcp")).toBe(false);
    expect(new KingOAuthProvider("s", "https://b.example/mcp", store, "KingAgent").tokens()).toBeUndefined();
  });

  it("refuses to open a non-https authorization page", async () => {
    const p = new KingOAuthProvider("s", "https://a.example/mcp", memoryStore(), "KingAgent", 1234, () => {});
    await expect(p.redirectToAuthorization(new URL("http://evil.example/authorize"))).rejects.toThrow(/non-https/);
    await expect(p.redirectToAuthorization(new URL("javascript:alert(1)"))).rejects.toThrow();
  });

  it("isAuthError recognizes 401s", () => {
    expect(isAuthError(Object.assign(new Error("x"), { code: 401 }))).toBe(true);
    expect(isAuthError(new Error("HTTP 500"))).toBe(false);
  });
});

describe("remote URL and header rules", () => {
  it("accepts https and loopback http only", () => {
    expect(checkMcpUrl("https://mcp.notion.com/mcp").ok).toBe(true);
    expect(checkMcpUrl("http://localhost:3000/mcp").ok).toBe(true);
    expect(checkMcpUrl("http://127.0.0.1:3000/mcp").ok).toBe(true);
    expect(checkMcpUrl("http://example.com/mcp")).toEqual({ ok: false, reason: "scheme" });
    expect(checkMcpUrl("file:///etc/passwd")).toEqual({ ok: false, reason: "invalid" });
    expect(checkMcpUrl("https://user:pw@example.com/mcp")).toEqual({ ok: false, reason: "credentials" });
    expect(checkMcpUrl("")).toEqual({ ok: false, reason: "empty" });
  });

  it("parses and cleans headers", () => {
    expect(parseHeaderLines("Authorization: Bearer abc\nX-Api-Key:k:1\nbad line\nHost: evil")).toEqual({
      Authorization: "Bearer abc",
      "X-Api-Key": "k:1",
    });
    expect(cleanHeaders({ "X-A": "ok", "X-B": "a\r\nInjected: 1", "bad name": "v", n: 3 })).toEqual({ "X-A": "ok" });
  });
});

describe("settings validation (review fix A2)", () => {
  it("invalid permission values fall back to the safe defaults", () => {
    const s = normalizeSettings({ permissions: { writeFiles: "yes", runCommands: "allow", mcpTools: 1 } });
    expect(s.permissions).toEqual({ ...defaultSettings().permissions, runCommands: "allow" });
  });

  it("the Claude CLI permission mode and path are checked", () => {
    const base = defaultSettings();
    const cli = { id: "cli", kind: "claude-cli", label: "CLI", model: "", maxTokens: 1, contextLimit: 1 };
    const s = normalizeSettings({
      ...base,
      providers: [
        { ...cli, cliPermissionMode: "bypassPermissions", cliPath: "claude & calc" },
        { ...cli, id: "cli2", cliPath: "C:\\Program Files (x86)\\Claude\\claude.cmd", cliPermissionMode: "plan" },
      ],
    });
    expect(s.providers[0]!.cliPermissionMode).toBe("default");
    expect(s.providers[0]!.cliPath).toBeUndefined();
    expect(s.providers[1]!.cliPath).toBe("C:\\Program Files (x86)\\Claude\\claude.cmd");
    expect(s.providers[1]!.cliPermissionMode).toBe("plan");
    expect(isSafeCliPath("claude")).toBe(true);
    expect(isSafeCliPath('claude" & calc & "')).toBe(false);
    expect(isSafeCliPath("%COMSPEC%")).toBe(false);
  });

  it("quotes a CLI path with spaces on Windows only", () => {
    expect(cliCommand("C:\\Program Files\\claude.cmd", true)).toBe('"C:\\Program Files\\claude.cmd"');
    expect(cliCommand("claude", true)).toBe("claude");
    expect(cliCommand("/opt/my apps/claude", false)).toBe("/opt/my apps/claude");
  });

  it("MCP entries are checked field by field; only REA is built in", () => {
    expect(normalizeMcpServer({ id: "../x", name: "bad" })).toBeNull();
    const s = normalizeMcpServer({
      id: "gh",
      name: "GitHub",
      transport: "http",
      url: " https://api.githubcopilot.com/mcp/ ",
      headers: { Authorization: "Bearer x", "bad name": "y" },
      builtin: true,
      enabled: "yes",
      args: ["a", 1],
      toolPermissions: { t1: "allow", t2: "maybe" },
      startupTimeoutMs: 1,
    })!;
    expect(s.builtin).toBeUndefined();
    expect(s.enabled).toBe(false);
    expect(s.url).toBe("https://api.githubcopilot.com/mcp/");
    expect(s.headers).toEqual({ Authorization: "Bearer x" });
    expect(s.args).toEqual(["a"]);
    expect(s.toolPermissions).toEqual({ t1: "allow" });
    expect(s.startupTimeoutMs).toBe(5_000);
    expect(s.oauth).toBe(true);
    // REA cannot be turned into a remote server.
    expect(normalizeMcpServer({ id: "rea", transport: "http", command: "kingagent:bundled-rea" })!.transport).toBeUndefined();
  });

  it("duplicate server ids keep the first", () => {
    const s = normalizeSettings({ mcpServers: [remoteServer("https://a.example/mcp"), { ...remoteServer("https://b.example/mcp") }] });
    expect(s.mcpServers.filter((m) => m.id === "remote")).toHaveLength(1);
    expect(s.mcpServers.find((m) => m.id === "remote")!.url).toBe("https://a.example/mcp");
  });
});

describe("encrypted headers and OAuth storage", () => {
  it("headers and tokens stay out of settings.json and go with a removed server", () => {
    const store = new SettingsStore(dir, fakeCipher);
    const server = remoteServer("https://mcp.example/mcp", { headers: { Authorization: "Bearer topsecret" }, oauthClientId: "cid", oauthClientSecret: "client-secret-zz" });
    store.update({ ...store.get(), mcpServers: [...store.get().mcpServers, server] });
    store.saveMcpOAuth("remote", { serverUrl: "https://mcp.example/mcp", tokens: { access_token: "tok-xyz", token_type: "Bearer" } });
    const onDisk = fs.readFileSync(path.join(dir, "settings.json"), "utf8");
    expect(onDisk).not.toContain("topsecret");
    expect(onDisk).not.toContain("client-secret-zz");
    expect(onDisk).toContain('"oauthClientId": "cid"');
    expect(onDisk).toContain("https://mcp.example/mcp");

    const reopened = new SettingsStore(dir, fakeCipher);
    expect(reopened.get().mcpServers.find((s) => s.id === "remote")!.headers).toEqual({ Authorization: "Bearer topsecret" });
    expect(reopened.get().mcpServers.find((s) => s.id === "remote")!.oauthClientSecret).toBe("client-secret-zz");
    expect(reopened.loadMcpOAuth("remote")?.tokens?.access_token).toBe("tok-xyz");

    reopened.update({ ...reopened.get(), mcpServers: reopened.get().mcpServers.filter((s) => s.id !== "remote") });
    const secrets = fs.readFileSync(path.join(dir, "secrets.json"), "utf8");
    expect(secrets).not.toContain("mcp-headers:remote");
    expect(secrets).not.toContain("mcp-oauth:remote");
  });

  it("OAuth tokens are never stored without OS encryption", () => {
    const store = new SettingsStore(dir, { ...fakeCipher, available: () => false });
    expect(() => store.saveMcpOAuth("x", { serverUrl: "https://a/mcp" })).toThrow();
  });
});

describe("secrets in logs and child processes (review fixes A6, A7)", () => {
  it("masks credential-shaped text", () => {
    expect(redactText("Authorization: Bearer abcdefghijklmnop")).toBe(`Authorization: Bearer ${REDACTED}`);
    expect(redactText("token ghp_abcdefghijklmnopqrstuvwxyz0123")).not.toContain("ghp_abcdefghij");
    expect(redactText("key sk-ant-api03-abcdefghijklmnopqrstu")).toContain(REDACTED);
    expect(redactText("postgres://bob:hunter2@db:5432/app")).toBe(`postgres://bob:${REDACTED}@db:5432/app`);
    expect(redactText("plain text stays")).toBe("plain text stays");
  });

  it("masks values under credential names in tool inputs", () => {
    expect(summarizeInput({ query: "x", api_key: "k123", headers: { Authorization: "Basic Zm9vOmJhcg==" }, password: "" })).toEqual({
      query: "x",
      api_key: REDACTED,
      headers: { Authorization: REDACTED },
      password: "",
    });
  });

  it("the log file never holds the secret", () => {
    const log = new ToolLog(dir);
    log.record({ source: "mcp", tool: "t", input: { token: "zzz-secret" }, ok: true, approved: true, output: "Bearer abcdefghijklmnop", durationMs: 1 });
    const text = fs.readFileSync(log.filePath(), "utf8");
    expect(text).not.toContain("zzz-secret");
    expect(text).not.toContain("abcdefghijklmnop");
  });

  it("connection strings are not passed to commands", () => {
    for (const name of ["DATABASE_URL", "SENTRY_DSN", "AZURE_STORAGE_CONNECTION_STRING", "REDIS_URL", "MONGODB_URI"]) {
      expect(isSecretName(name)).toBe(true);
    }
    for (const name of ["PATH", "HOME", "NODE_ENV", "BASE_URL", "PUBLIC_URL"]) expect(isSecretName(name)).toBe(false);
    expect(scrubbedEnv({ DATABASE_URL: "postgres://u:p@h/d", PATH: "/bin" })).toEqual({ PATH: "/bin" });
  });
});

describe("MCP Registry entries", () => {
  const page = {
    servers: [
      {
        server: {
          name: "io.github.example/weather",
          title: "Weather",
          description: "Forecasts",
          version: "1.2.0",
          remotes: [
            { type: "sse", url: "https://weather.example/sse" },
            { type: "streamable-http", url: "https://weather.example/mcp", headers: [{ name: "X-Api-Key", isRequired: true, isSecret: true }] },
          ],
          packages: [
            {
              registryType: "npm",
              identifier: "@example/weather-mcp",
              version: "1.2.0",
              transport: { type: "stdio" },
              environmentVariables: [{ name: "WEATHER_KEY", isRequired: true, isSecret: true }, { name: "UNITS", default: "metric" }, { name: "bad name!" }],
              packageArguments: [{ type: "positional", valueHint: "city", isRequired: true }, { type: "named", name: "--verbose", value: "1" }],
            },
            { registryType: "pypi", identifier: "weather-mcp", version: "1.2.0", transport: { type: "stdio" } },
            { registryType: "oci", identifier: "ghcr.io/example/weather", version: "1.2.0", environmentVariables: [{ name: "WEATHER_KEY", isRequired: true }] },
            { registryType: "npm", identifier: "--package=evil; rm -rf /", version: "1" },
            { registryType: "nuget", identifier: "Weather.Mcp" },
          ],
        },
        _meta: { "io.modelcontextprotocol.registry/official": { status: "active", isLatest: true } },
      },
      { server: { name: "io.github.example/weather", version: "1.1.0" }, _meta: { "io.modelcontextprotocol.registry/official": { isLatest: false } } },
      { server: { name: "io.github.example/gone" }, _meta: { "io.modelcontextprotocol.registry/official": { status: "deleted", isLatest: true } } },
      { server: { name: 42 } },
    ],
    metadata: { nextCursor: "abc", count: 4 },
  };

  it("keeps the latest active entries and maps their install options, best first", async () => {
    const { parseRegistryPage } = await import("../src/shared/mcpRegistry");
    const r = parseRegistryPage(page);
    expect(r.nextCursor).toBe("abc");
    expect(r.entries.map((e) => e.server.name)).toEqual(["io.github.example/weather"]);
    const installs = r.entries[0]!.installs;
    expect(installs.map((i) => i.kind)).toEqual(["remote", "remote", "npm", "pypi", "oci"]);
    expect(installs[0]!.config).toMatchObject({ transport: "http", url: "https://weather.example/mcp", headers: { "X-Api-Key": "" } });
    expect(installs[0]!.needs).toEqual(["X-Api-Key"]);
    expect(installs[0]!.needsSecret).toBe(true);
    expect(installs[2]!.config).toMatchObject({
      command: "npx",
      args: ["-y", "@example/weather-mcp@1.2.0", "<city>", "--verbose", "1"],
      env: { WEATHER_KEY: "", UNITS: "metric" },
    });
    expect(installs[2]!.needs).toEqual(["WEATHER_KEY", "city"]);
    expect(installs[3]!.config).toMatchObject({ command: "uvx", args: ["weather-mcp==1.2.0"] });
    expect(installs[4]!.config).toMatchObject({ command: "docker", args: ["run", "-i", "--rm", "-e", "WEATHER_KEY", "ghcr.io/example/weather:1.2.0"] });
  });

  it("server ids are unique and safe", async () => {
    const { serverIdFor } = await import("../src/shared/mcpRegistry");
    expect(serverIdFor("io.github.example/Weather MCP", [])).toBe("weather-mcp");
    expect(serverIdFor("io.github.example/weather", ["weather", "weather-2"])).toBe("weather-3");
    expect(normalizeMcpServer({ id: serverIdFor("x/../../etc", []), name: "x" })).not.toBeNull();
  });

  it("the registry address must be https", async () => {
    const { registryBase } = await import("../src/main/mcp/registry");
    expect(registryBase(undefined)).toBe("https://registry.modelcontextprotocol.io");
    expect(registryBase("https://reg.example.com/api/")).toBe("https://reg.example.com/api");
    expect(() => registryBase("http://reg.example.com")).toThrow();
    expect(() => registryBase("https://u:p@reg.example.com")).toThrow();
  });

  it("searches a registry over HTTP", async () => {
    const { searchRegistry } = await import("../src/main/mcp/registry");
    let asked = "";
    const server = http.createServer((req, res) => {
      asked = req.url ?? "";
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(page));
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    try {
      const r = await searchRegistry(`http://127.0.0.1:${(server.address() as AddressInfo).port}`, "weather");
      expect(asked).toMatch(/^\/v0\.1\/servers\?limit=30&search=weather$/);
      expect(r.entries).toHaveLength(1);
    } finally {
      server.close();
    }
  });
});

describe("connection cards", () => {
  it("OAuth cards start enabled; token cards put the token in a header", async () => {
    const { CONNECTORS, serverFromConnector } = await import("../src/shared/connectors");
    const notion = serverFromConnector(CONNECTORS.find((c) => c.id === "notion")!, "notion");
    expect(notion).toMatchObject({ transport: "http", url: "https://mcp.notion.com/mcp", oauth: true, enabled: true });
    const gh = serverFromConnector(CONNECTORS.find((c) => c.id === "github")!, "github", { token: " github_pat_x " });
    expect(gh).toMatchObject({ url: "https://api.githubcopilot.com/mcp/", headers: { Authorization: "Bearer github_pat_x" }, oauth: false, enabled: true });
    expect(serverFromConnector(CONNECTORS.find((c) => c.id === "github")!, "github").enabled).toBe(false);
    const composio = serverFromConnector(CONNECTORS.find((c) => c.id === "composio")!, "composio", { url: "https://mcp.composio.dev/abc" });
    expect(composio.url).toBe("https://mcp.composio.dev/abc");
    for (const c of CONNECTORS) if (c.url) expect(checkMcpUrl(c.url).ok).toBe(true);
    // Every card survives settings validation unchanged.
    expect(normalizeMcpServer(gh)).toEqual(gh);
    const gmailCard = CONNECTORS.find((c) => c.id === "gmail")!;
    const { connectorReady } = await import("../src/shared/connectors");
    expect(connectorReady(gmailCard, {})).toBe(false);
    const gmail = serverFromConnector(gmailCard, "gmail", { clientId: "123.apps.googleusercontent.com", clientSecret: "GOCSPX-x" });
    expect(gmail).toMatchObject({ url: "https://gmailmcp.googleapis.com/mcp/v1", oauth: true, enabled: true, oauthClientId: "123.apps.googleusercontent.com", oauthClientSecret: "GOCSPX-x" });
    expect(gmail.oauthScope).toContain("gmail.readonly");
    expect(normalizeMcpServer(gmail)).toEqual(gmail);
    expect(serverFromConnector(CONNECTORS.find((c) => c.id === "slack")!, "slack", { clientId: "1.2" }).oauthCallbackPort).toBe(3118);
    expect(new Set(CONNECTORS.map((c) => c.id)).size).toBe(CONNECTORS.length);
  });
});
