/**
 * The home-network route: a self-signed HTTPS certificate for this computer's LAN addresses,
 * and which addresses count as "the home network".
 *
 * The certificate is written with node:crypto only (ECDSA P-256, SHA-256), so no certificate
 * library sits in the security path. It is kept in userData (mode 0600) and made again when
 * it nears its end or this computer's addresses change. Browsers warn about it once; the
 * user compares its SHA-256 fingerprint (shown in Settings) with the one the phone shows.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";

export const CERT_VALID_DAYS = 397;
/** Made again this long before it ends. */
export const CERT_RENEW_BEFORE_MS = 30 * 24 * 3600 * 1000;

export interface LanCertificate {
  cert: string;
  key: string;
  ips: string[];
  notAfter: string;
  /** SHA-256 fingerprint, AA:BB:… as browsers show it. */
  fingerprint: string;
}

/* ---------- which addresses are the home network ---------- */

/** RFC 1918 IPv4, IPv6 unique-local (fc00::/7) and link-local, and loopback. */
export function isPrivateAddress(addr: string): boolean {
  let a = addr.toLowerCase();
  if (a.startsWith("::ffff:")) a = a.slice(7);
  if (net.isIPv4(a)) {
    const [p, q] = a.split(".").map(Number);
    return p === 10 || p === 127 || (p === 172 && q >= 16 && q <= 31) || (p === 192 && q === 168) || (p === 169 && q === 254);
  }
  if (net.isIPv6(a)) return a === "::1" || /^f[cd]/.test(a) || /^fe[89ab]/.test(a);
  return false;
}

/** This computer's private IPv4 addresses (what a phone on the same Wi-Fi uses). */
export function lanAddresses(): string[] {
  const out: string[] = [];
  for (const list of Object.values(os.networkInterfaces())) {
    for (const i of list ?? []) {
      if (i.family === "IPv4" && !i.internal && isPrivateAddress(i.address) && !i.address.startsWith("169.254.")) out.push(i.address);
    }
  }
  return [...new Set(out)].sort();
}

/* ---------- a minimal DER writer ---------- */

const len = (n: number): Buffer => {
  if (n < 0x80) return Buffer.from([n]);
  const b: number[] = [];
  for (let v = n; v > 0; v >>= 8) b.unshift(v & 0xff);
  return Buffer.from([0x80 | b.length, ...b]);
};
const tlv = (tag: number, ...body: Buffer[]): Buffer => {
  const b = Buffer.concat(body);
  return Buffer.concat([Buffer.from([tag]), len(b.length), b]);
};
const seq = (...b: Buffer[]) => tlv(0x30, ...b);
const set = (...b: Buffer[]) => tlv(0x31, ...b);
const int = (v: Buffer | number): Buffer => {
  let b = typeof v === "number" ? Buffer.from([v]) : v;
  while (b.length > 1 && b[0] === 0 && !(b[1] & 0x80)) b = b.subarray(1);
  if (b[0] & 0x80) b = Buffer.concat([Buffer.from([0]), b]);
  return tlv(0x02, b);
};
const oid = (s: string): Buffer => {
  const p = s.split(".").map(Number);
  const out = [40 * p[0] + p[1]];
  for (const n of p.slice(2)) {
    const b = [n & 0x7f];
    for (let v = n >> 7; v > 0; v >>= 7) b.unshift(0x80 | (v & 0x7f));
    out.push(...b);
  }
  return tlv(0x06, Buffer.from(out));
};
const utf8 = (s: string) => tlv(0x0c, Buffer.from(s, "utf8"));
const time = (d: Date): Buffer => {
  const iso = d.toISOString().replace(/[-:T]/g, "").slice(0, 14); // YYYYMMDDHHMMSS
  return d.getUTCFullYear() < 2050 ? tlv(0x17, Buffer.from(`${iso.slice(2)}Z`)) : tlv(0x18, Buffer.from(`${iso}Z`));
};
const bits = (b: Buffer, unused = 0) => tlv(0x03, Buffer.from([unused]), b);
const octets = (b: Buffer) => tlv(0x04, b);
const ipBytes = (ip: string): Buffer => {
  if (net.isIPv4(ip)) return Buffer.from(ip.split(".").map(Number));
  const s = new URL(`http://[${ip}]/`).hostname.slice(1, -1); // normalized
  const [head, tail = ""] = s.split("::");
  const h = head ? head.split(":") : [];
  const t = tail ? tail.split(":") : [];
  const groups = s.includes("::") ? [...h, ...Array(8 - h.length - t.length).fill("0"), ...t] : h;
  return Buffer.concat(groups.map((g) => Buffer.from(g.padStart(4, "0"), "hex")));
};

const ECDSA_SHA256 = seq(oid("1.2.840.10045.4.3.2"));

/** A self-signed server certificate for these addresses (plus localhost). */
export function createCertificate(ips: string[], now = new Date()): LanCertificate {
  const { privateKey, publicKey } = crypto.generateKeyPairSync("ec", { namedCurve: "P-256" });
  const name = seq(set(seq(oid("2.5.4.3"), utf8("KingAgent remote control"))));
  const notBefore = new Date(now.getTime() - 24 * 3600 * 1000);
  const notAfter = new Date(now.getTime() + CERT_VALID_DAYS * 24 * 3600 * 1000);
  const serial = crypto.randomBytes(16);
  serial[0] &= 0x7f;
  const san = seq(...ips.map((ip) => tlv(0x87, ipBytes(ip))), tlv(0x82, Buffer.from("localhost")));
  const extensions = seq(
    seq(oid("2.5.29.19"), tlv(0x01, Buffer.from([0xff])), octets(seq())), // basicConstraints: not a CA (critical)
    seq(oid("2.5.29.15"), tlv(0x01, Buffer.from([0xff])), octets(bits(Buffer.from([0x80]), 7))), // keyUsage: digitalSignature (critical)
    seq(oid("2.5.29.37"), octets(seq(oid("1.3.6.1.5.5.7.3.1")))), // extKeyUsage: serverAuth
    seq(oid("2.5.29.17"), octets(san)), // subjectAltName
  );
  const tbs = seq(
    tlv(0xa0, int(2)), // v3
    int(serial),
    ECDSA_SHA256,
    name,
    seq(time(notBefore), time(notAfter)),
    name,
    publicKey.export({ type: "spki", format: "der" }),
    tlv(0xa3, extensions),
  );
  const signature = crypto.sign("sha256", tbs, privateKey);
  const der = seq(tbs, ECDSA_SHA256, bits(signature));
  const cert = `-----BEGIN CERTIFICATE-----\n${der.toString("base64").replace(/.{64}/g, "$&\n").replace(/\n?$/, "\n")}-----END CERTIFICATE-----\n`;
  return {
    cert,
    key: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
    ips: [...ips],
    notAfter: notAfter.toISOString(),
    fingerprint: new crypto.X509Certificate(cert).fingerprint256,
  };
}

/** The stored certificate when it still covers these addresses; otherwise a new one, stored. */
export function ensureCertificate(file: string, ips: string[], now = new Date()): LanCertificate {
  try {
    const c = JSON.parse(fs.readFileSync(file, "utf8")) as LanCertificate;
    const x = new crypto.X509Certificate(c.cert);
    const fresh = new Date(x.validTo).getTime() - now.getTime() > CERT_RENEW_BEFORE_MS;
    const covers = ips.every((ip) => c.ips.includes(ip));
    const pairs = crypto.createPrivateKey(c.key) && x.checkPrivateKey(crypto.createPrivateKey(c.key));
    if (fresh && covers && pairs) return { ...c, fingerprint: x.fingerprint256 };
  } catch {
    /* missing or damaged: make a new one */
  }
  const c = createCertificate(ips, now);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(c, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, file);
  return c;
}
