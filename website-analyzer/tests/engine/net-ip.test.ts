import { describe, expect, it } from "vitest";
import { canonicalizeIp, isBlockedIp } from "@/engine/net/ip";

const PUBLIC: Array<[string, string]> = [
  ["8.8.8.8", "Google DNS"],
  ["1.1.1.1", "Cloudflare DNS"],
  ["93.184.216.34", "example.com"],
  ["2606:4700:4700::1111", "Cloudflare IPv6"],
  ["2a00:1450:4001:81b::200e", "Google IPv6"],
  ["2001:4860:4860::8888", "Google DNS IPv6"],
  ["2620:fe::fe", "Quad9 IPv6"],
  ["172.15.255.255", "just below 172.16/12"],
  ["172.32.0.1", "just above 172.16/12"],
  ["100.63.255.255", "just below CGNAT"],
  ["100.128.0.1", "just above CGNAT"],
  ["169.253.1.1", "just below link-local"],
  ["169.255.0.1", "just above link-local"],
  ["168.63.129.15", "next to the Azure WireServer address"],
  ["168.63.129.17", "next to the Azure WireServer address, other side"],
  ["192.169.0.1", "just above 192.168/16"],
  ["192.167.255.255", "just below 192.168/16"],
  ["198.17.255.255", "just below benchmarking"],
  ["198.20.0.1", "just above benchmarking"],
  ["9.255.255.255", "just below 10/8"],
  ["11.0.0.1", "just above 10/8"],
  ["126.255.255.255", "just below loopback"],
  ["128.0.0.1", "just above loopback"],
  ["223.255.255.255", "just below multicast"],
  ["192.0.1.1", "just above 192.0.0/24 and 192.0.2/24 gap"],
  ["192.0.3.1", "just above TEST-NET-1"],
  ["192.88.98.1", "just below 6to4 relay"],
  ["192.88.100.1", "just above 6to4 relay"],
  ["198.51.99.255", "just below TEST-NET-2"],
  ["198.51.101.1", "just above TEST-NET-2"],
  ["203.0.112.255", "just below TEST-NET-3"],
  ["203.0.114.1", "just above TEST-NET-3"],
  ["::ffff:8.8.8.8", "IPv4-mapped public address"],
  ["::ffff:808:808", "IPv4-mapped public address in hex form"],
  ["64:ff9b::808:808", "NAT64 of a public address"],
  ["2002:808:808::1", "6to4 of a public address"],
  ["2001:200::1", "just above 2001::/23"],
];

const BLOCKED_V4: Array<[string, string]> = [
  ["0.0.0.0", "unspecified"],
  ["0.1.2.3", "this network"],
  ["0.255.255.255", "end of 0/8"],
  ["10.0.0.1", "10/8"],
  ["10.255.255.255", "end of 10/8"],
  ["100.64.0.0", "CGNAT start"],
  ["100.127.255.255", "CGNAT end"],
  ["127.0.0.1", "loopback"],
  ["127.255.255.254", "end of loopback"],
  ["169.254.169.254", "cloud metadata"],
  ["169.254.170.2", "ECS task metadata"],
  ["169.254.0.1", "link-local start"],
  ["168.63.129.16", "Azure WireServer"],
  ["100.100.100.200", "Alibaba Cloud metadata (inside CGNAT)"],
  ["192.0.0.192", "Oracle Cloud metadata (inside 192.0.0.0/24)"],
  ["172.16.0.0", "172.16/12 start"],
  ["172.31.255.255", "172.16/12 end"],
  ["192.0.0.1", "IETF protocol assignments"],
  ["192.0.0.255", "end of 192.0.0/24"],
  ["192.0.2.1", "TEST-NET-1"],
  ["192.88.99.1", "6to4 relay"],
  ["192.168.0.1", "192.168/16"],
  ["192.168.255.255", "end of 192.168/16"],
  ["198.18.0.0", "benchmarking start"],
  ["198.19.255.255", "benchmarking end"],
  ["198.51.100.5", "TEST-NET-2"],
  ["203.0.113.9", "TEST-NET-3"],
  ["224.0.0.1", "multicast"],
  ["239.255.255.255", "end of multicast"],
  ["240.0.0.1", "reserved"],
  ["255.255.255.254", "end of reserved"],
  ["255.255.255.255", "broadcast"],
  ["192.31.196.1", "AS112-v4"],
  ["192.52.193.1", "AMT"],
  ["192.175.48.1", "AS112 direct delegation"],
];

const BLOCKED_V6: Array<[string, string]> = [
  ["::", "unspecified"],
  ["::1", "loopback"],
  ["0:0:0:0:0:0:0:1", "loopback expanded"],
  ["0000:0000:0000:0000:0000:0000:0000:0001", "loopback fully padded"],
  ["fc00::1", "ULA start"],
  ["fd00:ec2::254", "AWS IPv6 metadata"],
  ["fdff:ffff::1", "ULA end"],
  ["fe80::1", "link-local"],
  ["febf::1", "link-local end"],
  ["fec0::1", "site-local"],
  ["ff02::1", "multicast all nodes"],
  ["ff00::", "multicast start"],
  ["2001:db8::1", "documentation"],
  ["2001:0db8:85a3::8a2e:370:7334", "documentation expanded"],
  ["2001::1", "Teredo prefix"],
  ["2001:0:4136:e378:8000:63bf:3fff:fdd2", "Teredo client"],
  ["2001:1::1", "IETF protocol assignments"],
  ["2001:10::1", "ORCHID"],
  ["2002:7f00:1::1", "6to4 embedding 127.0.0.1"],
  ["2002:a00:1::1", "6to4 embedding 10.0.0.1"],
  ["2002:c0a8:101::1", "6to4 embedding 192.168.1.1"],
  ["2002:a9fe:a9fe::1", "6to4 embedding the metadata address"],
  ["2002:c058:6301::1", "6to4 embedding the 6to4 relay anycast"],
  ["::ffff:127.0.0.1", "mapped loopback dotted"],
  ["::ffff:7f00:1", "mapped loopback hex"],
  ["::FFFF:7F00:1", "mapped loopback upper case"],
  ["0:0:0:0:0:ffff:7f00:0001", "mapped loopback expanded"],
  ["::ffff:10.1.2.3", "mapped private"],
  ["::ffff:169.254.169.254", "mapped metadata dotted"],
  ["::ffff:a9fe:a9fe", "mapped metadata hex"],
  ["::ffff:c0a8:1", "mapped 192.168.0.1 hex"],
  ["::ffff:0.0.0.0", "mapped unspecified"],
  ["64:ff9b::7f00:1", "NAT64 of loopback hex"],
  ["64:ff9b::127.0.0.1", "NAT64 of loopback dotted"],
  ["64:ff9b::a9fe:a9fe", "NAT64 of metadata"],
  ["64:ff9b:1::1", "local-use NAT64"],
  ["::127.0.0.1", "IPv4-compatible loopback"],
  ["::7f00:1", "IPv4-compatible loopback hex"],
  ["::8.8.8.8", "IPv4-compatible (deprecated) is blocked outright"],
  ["::ffff:0:127.0.0.1", "IPv4-translated loopback"],
  ["100::1", "discard-only"],
  ["4000::1", "outside global unicast"],
  ["8000::1", "outside global unicast, high"],
  ["3fff::1", "documentation 3fff::/20"],
  ["5f00::1", "SRv6 SIDs"],
  ["fe80::1%eth0", "scoped link-local"],
  ["2606:4700::1%eth0", "scoped global address is refused too"],
  ["[::1]", "bracketed loopback"],
  ["[fe80::1]", "bracketed link-local"],
];

const GARBAGE: Array<[string, string]> = [
  ["", "empty"],
  [" ", "space"],
  ["not-an-ip", "word"],
  ["localhost", "hostname"],
  ["127.0.0.1.5", "five octets"],
  ["256.1.1.1", "octet out of range"],
  ["1.2.3", "three octets"],
  ["127.1", "short form"],
  ["0x7f.0.0.1", "hex octet"],
  ["0x7f000001", "hex integer"],
  ["0177.0.0.1", "octal octet"],
  ["2130706433", "decimal integer"],
  ["::g", "invalid hex digit"],
  ["1::2::3", "two compressions"],
  [":::", "three colons"],
  ["1:2:3:4:5:6:7:8:9", "nine groups"],
  ["12345::1", "group too long"],
  [" 8.8.8.8", "leading space on a public address"],
  ["8.8.8.8 ", "trailing space on a public address"],
  ["8.8.8.8\n", "trailing newline on a public address"],
  ["8.8.8.8\u0000", "trailing NUL on a public address"],
  ["８.８.８.８", "full-width digits"],
  ["1.2.3.4/8", "CIDR"],
  ["http://127.0.0.1", "URL"],
  ["[8.8.8.8]", "bracketed IPv4"],
  ["::1::", "trailing compression"],
  ["1.2.3.04", "leading zero in octet"],
  ["a".repeat(100), "overlong"],
];

describe("isBlockedIp: public addresses are not blocked", () => {
  it.each(PUBLIC)("%s (%s)", (ip) => {
    expect(isBlockedIp(ip)).toEqual({ blocked: false });
  });
});

describe("isBlockedIp: IPv4 special-purpose ranges are blocked", () => {
  it.each(BLOCKED_V4)("%s (%s)", (ip) => {
    const verdict = isBlockedIp(ip);
    expect(verdict.blocked).toBe(true);
    expect(verdict.reason).toBeTruthy();
  });
});

describe("isBlockedIp: IPv6 special-purpose and embedded forms are blocked", () => {
  it.each(BLOCKED_V6)("%s (%s)", (ip) => {
    const verdict = isBlockedIp(ip);
    expect(verdict.blocked).toBe(true);
    expect(verdict.reason).toBeTruthy();
  });
});

describe("isBlockedIp: anything unparseable fails closed", () => {
  it.each(GARBAGE)("%j (%s)", (ip) => {
    expect(isBlockedIp(ip).blocked).toBe(true);
  });

  it("blocks non-string input", () => {
    for (const bad of [undefined, null, 127, {}, [], true]) {
      expect(isBlockedIp(bad as unknown as string).blocked).toBe(true);
    }
  });
});

describe("isBlockedIp: reasons name the embedded address", () => {
  it("explains a mapped address", () => {
    expect(isBlockedIp("::ffff:7f00:1").reason).toContain("127.0.0.1");
  });
  it("explains a 6to4 address", () => {
    expect(isBlockedIp("2002:a9fe:a9fe::1").reason).toContain("169.254.169.254");
  });
  it("explains a NAT64 address", () => {
    expect(isBlockedIp("64:ff9b::a00:1").reason).toContain("10.0.0.1");
  });
});

describe("isBlockedIp: every address of the cloud metadata ranges", () => {
  it("blocks the whole 169.254.0.0/16 edge to edge", () => {
    for (const ip of ["169.254.0.0", "169.254.1.1", "169.254.169.253", "169.254.255.255"]) expect(isBlockedIp(ip).blocked).toBe(true);
  });
  it("blocks every 10.x.x.x sampled across the range", () => {
    for (let b = 0; b < 256; b += 51) for (let c = 0; c < 256; c += 85) expect(isBlockedIp(`10.${b}.${c}.7`).blocked).toBe(true);
  });
  it("does not block the first and last public address around every IPv4 block boundary", () => {
    const outside = ["9.255.255.255", "11.0.0.0", "100.63.255.255", "100.128.0.0", "126.255.255.255", "128.0.0.0", "169.253.255.255", "169.255.0.0", "172.15.255.255", "172.32.0.0"];
    for (const ip of outside) expect(isBlockedIp(ip).blocked).toBe(false);
  });
});

describe("canonicalizeIp", () => {
  it("normalises equivalent IPv6 spellings to one form", () => {
    expect(canonicalizeIp("::1")).toBe(canonicalizeIp("0:0:0:0:0:0:0:1"));
    expect(canonicalizeIp("::FFFF:7F00:1")).toBe(canonicalizeIp("::ffff:127.0.0.1"));
  });
  it("returns dotted quads unchanged and null for garbage", () => {
    expect(canonicalizeIp("127.0.0.1")).toBe("127.0.0.1");
    expect(canonicalizeIp("nope")).toBeNull();
    expect(canonicalizeIp("127.1")).toBeNull();
  });
  it("accepts bracketed IPv6", () => {
    expect(canonicalizeIp("[::1]")).toBe(canonicalizeIp("::1"));
  });
});
