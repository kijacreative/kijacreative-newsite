/**
 * IP address classification for SSRF protection.
 *
 * Fail closed: anything that is not a well formed IPv4 or IPv6 address is
 * blocked. IPv6 addresses that embed an IPv4 address (mapped, translated,
 * NAT64, 6to4) are blocked when the embedded address is blocked. IPv6 outside
 * 2000::/3 (global unicast) is blocked, because no website lives there.
 *
 * Parsing is done on numbers, never with regexes over the textual form, so
 * alternative spellings (hex groups, dotted tails, mixed case, compression)
 * cannot slip past a pattern.
 */
import { isIP } from "node:net";

export type IpVerdict = { blocked: boolean; reason?: string };

type V4Rule = { base: number; prefix: number; reason: string };

const v4Number = (a: number, b: number, c: number, d: number): number => ((a * 256 + b) * 256 + c) * 256 + d;

const v4Rule = (a: number, b: number, c: number, d: number, prefix: number, reason: string): V4Rule => ({
  base: v4Number(a, b, c, d),
  prefix,
  reason,
});

const V4_BLOCKED: readonly V4Rule[] = Object.freeze([
  v4Rule(0, 0, 0, 0, 8, "this-network address (0.0.0.0/8)"),
  v4Rule(10, 0, 0, 0, 8, "private network (10.0.0.0/8)"),
  v4Rule(100, 64, 0, 0, 10, "carrier-grade NAT (100.64.0.0/10)"),
  v4Rule(127, 0, 0, 0, 8, "loopback (127.0.0.0/8)"),
  v4Rule(168, 63, 129, 16, 32, "Azure WireServer (168.63.129.16)"),
  v4Rule(169, 254, 0, 0, 16, "link-local and cloud metadata (169.254.0.0/16)"),
  v4Rule(172, 16, 0, 0, 12, "private network (172.16.0.0/12)"),
  v4Rule(192, 0, 0, 0, 24, "IETF protocol assignments (192.0.0.0/24)"),
  v4Rule(192, 0, 2, 0, 24, "documentation TEST-NET-1 (192.0.2.0/24)"),
  v4Rule(192, 31, 196, 0, 24, "AS112-v4 (192.31.196.0/24)"),
  v4Rule(192, 52, 193, 0, 24, "AMT (192.52.193.0/24)"),
  v4Rule(192, 88, 99, 0, 24, "6to4 relay anycast (192.88.99.0/24)"),
  v4Rule(192, 168, 0, 0, 16, "private network (192.168.0.0/16)"),
  v4Rule(192, 175, 48, 0, 24, "AS112 direct delegation (192.175.48.0/24)"),
  v4Rule(198, 18, 0, 0, 15, "benchmarking (198.18.0.0/15)"),
  v4Rule(198, 51, 100, 0, 24, "documentation TEST-NET-2 (198.51.100.0/24)"),
  v4Rule(203, 0, 113, 0, 24, "documentation TEST-NET-3 (203.0.113.0/24)"),
  v4Rule(224, 0, 0, 0, 4, "multicast (224.0.0.0/4)"),
  v4Rule(240, 0, 0, 0, 4, "reserved (240.0.0.0/4)"),
  v4Rule(255, 255, 255, 255, 32, "limited broadcast (255.255.255.255)"),
]);

/** Parse a strict dotted-quad IPv4 address (as accepted by node:net) to an unsigned 32-bit number. */
function parseIPv4(text: string): number | null {
  if (isIP(text) !== 4) return null;
  const parts = text.split(".");
  if (parts.length !== 4) return null;
  const octets: number[] = [];
  for (const part of parts) {
    if (!/^[0-9]{1,3}$/.test(part)) return null;
    const n = Number(part);
    if (n > 255) return null;
    octets.push(n);
  }
  return v4Number(octets[0], octets[1], octets[2], octets[3]);
}

function inV4Range(n: number, rule: V4Rule): boolean {
  const span = 2 ** (32 - rule.prefix);
  return Math.floor(n / span) === Math.floor(rule.base / span);
}

function classifyV4(n: number): IpVerdict {
  for (const rule of V4_BLOCKED) {
    if (inV4Range(n, rule)) return { blocked: true, reason: rule.reason };
  }
  return { blocked: false };
}

function formatV4(n: number): string {
  return [Math.floor(n / 16777216) % 256, Math.floor(n / 65536) % 256, Math.floor(n / 256) % 256, n % 256].join(".");
}

/** Parse an IPv6 address into eight 16-bit groups. Returns null on anything malformed. */
function parseIPv6(text: string): number[] | null {
  if (isIP(text) !== 6) return null;
  if (text.includes("%")) return null;

  const parseSide = (side: string, allowDottedTail: boolean): number[] | null => {
    if (side === "") return [];
    const out: number[] = [];
    const parts = side.split(":");
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i];
      if (part.includes(".")) {
        if (!allowDottedTail || i !== parts.length - 1) return null;
        const v4 = parseIPv4(part);
        if (v4 === null) return null;
        out.push(Math.floor(v4 / 65536), v4 % 65536);
      } else {
        if (!/^[0-9a-fA-F]{1,4}$/.test(part)) return null;
        out.push(parseInt(part, 16));
      }
    }
    return out;
  };

  const doubleColon = text.indexOf("::");
  if (doubleColon === -1) {
    const groups = parseSide(text, true);
    return groups !== null && groups.length === 8 ? groups : null;
  }
  if (text.indexOf("::", doubleColon + 1) !== -1) return null;
  const left = parseSide(text.slice(0, doubleColon), false);
  const right = parseSide(text.slice(doubleColon + 2), true);
  if (left === null || right === null) return null;
  const missing = 8 - left.length - right.length;
  if (missing < 1) return null;
  return [...left, ...new Array<number>(missing).fill(0), ...right];
}

const embeddedV4 = (hi: number, lo: number): number => hi * 65536 + lo;

function viaEmbedded(label: string, v4: number): IpVerdict {
  const verdict = classifyV4(v4);
  if (!verdict.blocked) return { blocked: false };
  return { blocked: true, reason: `${label} embedding ${formatV4(v4)}: ${verdict.reason}` };
}

function classifyV6(g: number[]): IpVerdict {
  const zeros = (from: number, to: number): boolean => g.slice(from, to).every((x) => x === 0);

  if (zeros(0, 8)) return { blocked: true, reason: "unspecified address (::)" };
  if (zeros(0, 7) && g[7] === 1) return { blocked: true, reason: "loopback (::1)" };

  // ::/96 IPv4-compatible (deprecated, never legitimately routed): blocked outright.
  if (zeros(0, 6)) {
    return { blocked: true, reason: `IPv4-compatible IPv6 address embedding ${formatV4(embeddedV4(g[6], g[7]))} (deprecated, ::/96)` };
  }
  // ::ffff:0:0/96 IPv4-mapped
  if (zeros(0, 5) && g[5] === 0xffff) return viaEmbedded("IPv4-mapped IPv6 address", embeddedV4(g[6], g[7]));
  // ::ffff:0:0:0/96 IPv4-translated (SIIT)
  if (zeros(0, 4) && g[4] === 0xffff && g[5] === 0) return viaEmbedded("IPv4-translated IPv6 address", embeddedV4(g[6], g[7]));

  if (g[0] === 0x64 && g[1] === 0xff9b) {
    // 64:ff9b::/96 well-known NAT64
    if (zeros(2, 6)) return viaEmbedded("NAT64 address", embeddedV4(g[6], g[7]));
    // 64:ff9b:1::/48 local-use NAT64
    if (g[2] === 1) return { blocked: true, reason: "local-use NAT64 (64:ff9b:1::/48)" };
  }
  if (g[0] === 0x0100 && zeros(1, 4)) return { blocked: true, reason: "discard-only (100::/64)" };

  if (g[0] === 0x2001) {
    if (g[1] === 0) return { blocked: true, reason: "Teredo (2001::/32)" };
    if (g[1] < 0x0200) return { blocked: true, reason: "IETF protocol assignments (2001::/23)" };
    if (g[1] === 0x0db8) return { blocked: true, reason: "documentation (2001:db8::/32)" };
  }
  if (g[0] === 0x2002) return viaEmbedded("6to4 address", embeddedV4(g[1], g[2]));
  if (g[0] === 0x3fff && g[1] < 0x1000) return { blocked: true, reason: "documentation (3fff::/20)" };
  if (g[0] === 0x5f00) return { blocked: true, reason: "SRv6 segment identifiers (5f00::/16)" };

  if (Math.floor(g[0] / 512) === 0x7e) return { blocked: true, reason: "unique local address (fc00::/7)" };
  if (Math.floor(g[0] / 64) === 0x3fa) return { blocked: true, reason: "link-local (fe80::/10)" };
  if (Math.floor(g[0] / 64) === 0x3fb) return { blocked: true, reason: "site-local, deprecated (fec0::/10)" };
  if (Math.floor(g[0] / 256) === 0xff) return { blocked: true, reason: "multicast (ff00::/8)" };

  // Only 2000::/3 is global unicast. Everything else is unallocated or special purpose.
  if (Math.floor(g[0] / 8192) !== 1) return { blocked: true, reason: "outside global unicast (not in 2000::/3)" };
  return { blocked: false };
}

/**
 * Decide whether connecting to `ip` is forbidden. `ip` must be a bare address
 * (IPv6 may be wrapped in brackets). Anything unparseable is blocked.
 */
export function isBlockedIp(ip: string): IpVerdict {
  if (typeof ip !== "string" || ip.length === 0 || ip.length > 64) return { blocked: true, reason: "unparseable IP address" };

  let text = ip;
  if (text.startsWith("[") && text.endsWith("]") && isIP(text.slice(1, -1)) === 6) text = text.slice(1, -1);

  const kind = isIP(text);
  if (kind === 4) {
    const n = parseIPv4(text);
    return n === null ? { blocked: true, reason: "unparseable IPv4 address" } : classifyV4(n);
  }
  if (kind === 6) {
    if (text.includes("%")) return { blocked: true, reason: "scoped IPv6 address (zone identifier)" };
    const groups = parseIPv6(text);
    return groups === null ? { blocked: true, reason: "unparseable IPv6 address" } : classifyV6(groups);
  }
  return { blocked: true, reason: "unparseable IP address" };
}

/**
 * A canonical text form used only for equality checks: dotted quad for IPv4,
 * eight unpadded lower-case hex groups for IPv6. Returns null when unparseable.
 */
export function canonicalizeIp(ip: string): string | null {
  if (typeof ip !== "string") return null;
  let text = ip;
  if (text.startsWith("[") && text.endsWith("]")) text = text.slice(1, -1);
  const kind = isIP(text);
  if (kind === 4) {
    const n = parseIPv4(text);
    return n === null ? null : formatV4(n);
  }
  if (kind === 6) {
    const groups = parseIPv6(text);
    return groups === null ? null : groups.map((x) => x.toString(16)).join(":");
  }
  return null;
}
