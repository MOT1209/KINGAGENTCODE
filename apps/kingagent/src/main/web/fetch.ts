/**
 * Reads one public web page for the agent. Nothing on this computer or the local network can
 * be reached: the address is checked when the connection is made (so a name cannot resolve to
 * a public address for a check and to a local one for the request), and on every redirect.
 * Cookies are never sent or stored. Node's own HTTP is used; a system proxy is not.
 */
import dns from "node:dns";
import http from "node:http";
import https from "node:https";
import { BlockList, isIP } from "node:net";
import zlib from "node:zlib";

export const MAX_BODY_BYTES = 2_000_000;
const MAX_REDIRECTS = 5;
const TIMEOUT_MS = 20_000;

const v4 = new BlockList();
for (const [net, bits] of [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.0.0.0", 24],
  ["192.0.2.0", 24], ["192.88.99.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["198.51.100.0", 24], ["203.0.113.0", 24], ["224.0.0.0", 3],
] as const) v4.addSubnet(net, bits, "ipv4");
// Separate lists: an IPv4-mapped rule in the same list would match every IPv4 address.
const v6 = new BlockList();
for (const [net, bits] of [
  ["::", 96], ["::ffff:0:0", 96], ["64:ff9b::", 96], ["64:ff9b:1::", 48], ["100::", 64], ["2001::", 23], ["2001:db8::", 32], ["2002::", 16],
  ["fc00::", 7], ["fe80::", 10], ["fec0::", 10], ["ff00::", 8],
] as const) v6.addSubnet(net, bits, "ipv6");

export function isPublicAddress(ip: string): boolean {
  const family = isIP(ip);
  if (family === 4) return !v4.check(ip, "ipv4");
  return family === 6 && !v6.check(ip, "ipv6");
}

export interface FetchOptions {
  signal?: AbortSignal;
  /** Tests only. */
  isPublic?: (ip: string) => boolean;
  lookup?: (host: string) => Promise<Array<{ address: string; family: number }>>;
}
export interface FetchedPage {
  url: string;
  contentType: string;
  body: string;
  truncated: boolean;
}

const refused = (host: string) => new Error(`Access to ${host} is not allowed: it is on this computer or the local network.`);

export function checkUrl(raw: string): URL {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    throw new Error(`Only http and https addresses can be read: ${raw.slice(0, 200)}`);
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") throw new Error(`Only http and https addresses can be read, not ${u.protocol}`);
  if (u.username || u.password) throw new Error("Addresses with a user name or password are not allowed.");
  return u;
}

function request(u: URL, opts: FetchOptions, signal: AbortSignal): Promise<http.IncomingMessage> {
  const isPublic = opts.isPublic ?? isPublicAddress;
  const host = u.hostname.replace(/^\[|\]$/g, "");
  // Node does not look up literal addresses, so they are checked here.
  if (isIP(host) && !isPublic(host)) throw refused(host);
  const lookup = (name: string, options: dns.LookupOptions, cb: (...args: unknown[]) => void) => {
    const resolve = opts.lookup ?? ((h: string) => dns.promises.lookup(h, { all: true }));
    resolve(name).then((addresses) => {
      if (!addresses.length || addresses.some((a) => !isPublic(a.address))) return cb(refused(name));
      if (options.all) cb(null, addresses);
      else cb(null, addresses[0]!.address, addresses[0]!.family);
    }, cb);
  };
  return new Promise((resolve, reject) => {
    const req = (u.protocol === "https:" ? https : http).request(
      u,
      {
        signal,
        lookup: lookup as never,
        agent: false, // no reused connection, so every request is checked
        headers: { accept: "text/html,text/plain,application/json,application/xml;q=0.9,*/*;q=0.5", "accept-encoding": "gzip, deflate, br", "user-agent": "KingAgent/1.0" },
      },
      resolve,
    );
    req.on("error", reject);
    req.end();
  });
}

async function readBody(res: http.IncomingMessage): Promise<{ data: Buffer; truncated: boolean }> {
  const encoding = String(res.headers["content-encoding"] ?? "").toLowerCase();
  const unzip = encoding === "gzip" ? zlib.createGunzip() : encoding === "deflate" ? zlib.createInflate() : encoding === "br" ? zlib.createBrotliDecompress() : null;
  const stream = unzip ? res.pipe(unzip) : res;
  if (unzip) res.on("error", (e) => unzip.destroy(e));
  const parts: Buffer[] = [];
  let size = 0;
  for await (const chunk of stream) {
    parts.push(chunk as Buffer);
    size += (chunk as Buffer).length;
    if (size > MAX_BODY_BYTES) return { data: Buffer.concat(parts).subarray(0, MAX_BODY_BYTES), truncated: true };
  }
  return { data: Buffer.concat(parts), truncated: false };
}

export async function fetchPage(raw: string, opts: FetchOptions = {}): Promise<FetchedPage> {
  const timeout = AbortSignal.timeout(TIMEOUT_MS);
  const signal = opts.signal ? AbortSignal.any([opts.signal, timeout]) : timeout;
  let u = checkUrl(raw);
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const res = await request(u, opts, signal);
    try {
      const status = res.statusCode ?? 0;
      if (status >= 300 && status < 400 && res.headers.location) {
        u = checkUrl(new URL(res.headers.location, u).toString());
        continue;
      }
      if (status < 200 || status >= 300) throw new Error(`The server answered HTTP ${status}.`);
      const contentType = String(res.headers["content-type"] ?? "text/plain").toLowerCase();
      if (!/^(?:text\/|application\/(?:[\w.+-]*\+)?(?:json|xml)|application\/(?:x-)?(?:javascript|yaml))/.test(contentType)) throw new Error(`Not a text page (${contentType.split(";")[0]}).`);
      const { data, truncated } = await readBody(res);
      const charset = /charset=["']?([\w-]+)/.exec(contentType)?.[1] ?? /<meta[^>]+charset=["']?([\w-]+)/i.exec(data.subarray(0, 4000).toString("latin1"))?.[1];
      let decoder: InstanceType<typeof TextDecoder>;
      try {
        decoder = new TextDecoder(charset ?? "utf-8");
      } catch {
        decoder = new TextDecoder("utf-8");
      }
      return { url: u.toString(), contentType, body: decoder.decode(data), truncated };
    } finally {
      res.destroy();
    }
  }
  throw new Error("Too many redirects.");
}
