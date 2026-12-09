import { describe, expect, it, vi } from "vitest";
import { createUrlGuard, createUrlGuardInternal, redactUrl, type ResolveFn } from "@/engine/net/guard";
import * as publicApi from "@/engine/net";

const PUBLIC_IP = "93.184.216.34";

function stub(answer: Awaited<ReturnType<ResolveFn>>) {
  const resolve = vi.fn<ResolveFn>(async () => answer);
  return { resolve, guard: createUrlGuard({ resolve }) };
}

async function expectBlocked(url: string, answer: Awaited<ReturnType<ResolveFn>> = [PUBLIC_IP]) {
  const { guard, resolve } = stub(answer);
  const verdict = await guard.check(url);
  expect(verdict.ok, `${url} should be blocked`).toBe(false);
  if (!verdict.ok) expect(verdict.reason).toBe("blocked_by_policy");
  return { verdict, resolve };
}

describe("urls that must never be fetched", () => {
  const LITERAL_TRICKS: Array<[string, string]> = [
    ["http://evil@127.0.0.1/", "userinfo plus loopback"],
    ["http://user:pass@example.com/", "credentials in the URL"],
    ["http://@example.com/", "empty userinfo"],
    ["http://:@example.com/", "empty user and password"],
    ["https://example.com@evil.example/", "userinfo that looks like a host"],
    ["http://127.0.0.1/", "loopback"],
    ["http://127.1/", "short loopback form"],
    ["http://0x7f.1/", "hex loopback form"],
    ["http://2130706433/", "decimal loopback form"],
    ["http://0177.0.0.1/", "octal loopback form"],
    ["http://0x7f000001/", "single hex integer"],
    ["http://017700000001/", "single octal integer"],
    ["http://127.0.0.1./", "loopback with trailing dot"],
    ["http://%31%32%37.0.0.1/", "percent-encoded loopback"],
    ["http://１２７.０.０.１/", "full-width digit loopback"],
    ["http://127。0。0。1/", "ideographic full stop loopback"],
    ["http://[::1]/", "IPv6 loopback"],
    ["http://[::]/", "IPv6 unspecified"],
    ["http://[::ffff:127.0.0.1]/", "mapped loopback dotted"],
    ["http://[::ffff:7f00:1]/", "mapped loopback hex"],
    ["http://[64:ff9b::7f00:1]/", "NAT64 loopback"],
    ["http://[2002:7f00:1::1]/", "6to4 loopback"],
    ["http://[fd00:ec2::254]/latest/meta-data/", "AWS IPv6 metadata"],
    ["http://[fe80::1]/", "link-local IPv6"],
    ["http://169.254.169.254/latest/meta-data/", "cloud metadata"],
    ["http://169.254.170.2/v2/credentials", "ECS credentials endpoint"],
    ["http://0.0.0.0/", "unspecified IPv4"],
    ["http://10.0.0.1/", "private 10/8"],
    ["http://192.168.1.1/", "private 192.168/16"],
    ["http://172.16.0.1/", "private 172.16/12"],
    ["http://100.64.0.1/", "CGNAT"],
    ["http://localhost/", "localhost"],
    ["http://localhost./", "localhost with trailing dot"],
    ["http://LOCALHOST/", "localhost upper case"],
    ["http://a.localhost/", "subdomain of localhost"],
    ["http://a.b.localhost./", "deep subdomain of localhost with trailing dot"],
    ["http://metadata.google.internal/", "GCP metadata name"],
    ["http://instance-data.ec2.internal/", "AWS internal name"],
    ["http://printer.local/", "mDNS name"],
    ["http://router.home.arpa/", "home.arpa"],
    ["http://box.localdomain/", "localdomain"],
    ["http://intranet/", "single label"],
    ["http://metadata/", "single label metadata alias"],
    ["http://example/", "single label example"],
    ["http://a..b/", "empty label"],
    ["http://exa_mple.corp/", ".corp name"],
  ];
  it.each(LITERAL_TRICKS)("%s (%s)", async (url) => {
    const { resolve } = await expectBlocked(url);
    // Name based rejections must not even resolve; literal IPs never resolve.
    expect(resolve).not.toHaveBeenCalled();
  });

  const SCHEMES: Array<[string, string]> = [
    ["file:///etc/passwd", "file"],
    ["gopher://example.com/", "gopher"],
    ["ftp://example.com/", "ftp"],
    ["data:text/html,<script>alert(1)</script>", "data"],
    ["javascript:alert(1)", "javascript"],
    ["ws://example.com/", "websocket"],
    ["dict://example.com:11211/", "dict"],
    ["ldap://example.com/", "ldap"],
    ["mailto:a@example.com", "mailto"],
    ["blob:https://example.com/x", "blob"],
  ];
  it.each(SCHEMES)("%s (%s scheme)", async (url) => {
    const { verdict } = await expectBlocked(url);
    if (!verdict.ok) expect(verdict.message).toMatch(/scheme|parsed/);
  });

  const PORTS = [22, 25, 53, 3306, 5432, 6379, 8080, 9200, 11211, 27017, 65535];
  it.each(PORTS)("port %i is refused by default", async (port) => {
    const { verdict, resolve } = await expectBlocked(`http://example.com:${port}/`);
    if (!verdict.ok) expect(verdict.message).toContain(String(port));
    expect(resolve).not.toHaveBeenCalled();
  });

  it("refuses a port even on https", async () => {
    await expectBlocked("https://example.com:8443/");
  });

  it("refuses empty, garbage and unparseable input", async () => {
    for (const bad of ["", "   ", "not a url", "http://", "http:///", "//example.com/", "example.com", "http://exa mple.com/", "http://[::1/", "http://example.com:99999/"]) {
      await expectBlocked(bad);
    }
    const { guard } = stub([PUBLIC_IP]);
    expect((await guard.check(undefined as unknown as string)).ok).toBe(false);
    expect((await guard.check(null as unknown as string)).ok).toBe(false);
    expect((await guard.check(42 as unknown as string)).ok).toBe(false);
  });

  it("refuses control characters in the URL", async () => {
    await expectBlocked("http://example.com/\r\nHost: evil");
    await expectBlocked("http://exam\tple.com/");
    await expectBlocked("http://example.com/\u0000");
  });

  it("refuses an overlong hostname and an overlong label", async () => {
    await expectBlocked(`http://${"a".repeat(64)}.com/`);
    await expectBlocked(`http://${Array.from({ length: 30 }, () => "abcdefghij").join(".")}.com/`);
  });

  it("refuses an overlong URL", async () => {
    await expectBlocked(`http://example.com/${"a".repeat(9000)}`);
  });

  it("does not let a backslash smuggle a second host past the parser", async () => {
    const { guard } = stub([PUBLIC_IP]);
    const verdict = await guard.check("http://evil.example\\@127.0.0.1/");
    // WHATWG treats the backslash as a path separator: the host is evil.example, never 127.0.0.1.
    if (verdict.ok) {
      expect(verdict.url.hostname).toBe("evil.example");
      expect(verdict.addresses).toEqual([PUBLIC_IP]);
    } else {
      expect(verdict.reason).toBe("blocked_by_policy");
    }
  });
});

describe("DNS answers decide the verdict", () => {
  it("blocks a public-looking name that resolves to a private address", async () => {
    const { verdict } = await expectBlocked("https://totally-public.example.com/", ["10.0.0.5"]);
    if (!verdict.ok) expect(verdict.message).toContain("10.0.0.5");
  });

  it("blocks a name that resolves to the metadata address", async () => {
    await expectBlocked("http://rebind.example.com/", ["169.254.169.254"]);
  });

  it("blocks a mixed public and private answer, whichever comes first", async () => {
    await expectBlocked("http://mixed.example.com/", [PUBLIC_IP, "10.0.0.5"]);
    await expectBlocked("http://mixed.example.com/", ["10.0.0.5", PUBLIC_IP]);
    await expectBlocked("http://mixed.example.com/", [PUBLIC_IP, "fd00::1"]);
    await expectBlocked("http://mixed.example.com/", ["2606:4700:4700::1111", "127.0.0.1"]);
  });

  it("blocks an answer that maps a private IPv4 into IPv6", async () => {
    await expectBlocked("http://mapped.example.com/", ["::ffff:7f00:1"]);
  });

  it("blocks answers that are not IP addresses", async () => {
    await expectBlocked("http://weird.example.com/", ["not-an-ip"]);
    await expectBlocked("http://weird.example.com/", [""]);
    await expectBlocked("http://weird.example.com/", [{ address: "localhost", family: 4 }]);
  });

  it("reports an empty answer as dns_error", async () => {
    const { guard } = stub([]);
    const verdict = await guard.check("http://nothing.example.com/");
    expect(verdict).toMatchObject({ ok: false, reason: "dns_error" });
  });

  it("reports a failing resolver as dns_error", async () => {
    const resolve: ResolveFn = async () => {
      throw Object.assign(new Error("queryA ENOTFOUND nope.example.com"), { code: "ENOTFOUND" });
    };
    const verdict = await createUrlGuard({ resolve }).check("http://nope.example.com/");
    expect(verdict).toMatchObject({ ok: false, reason: "dns_error" });
    if (!verdict.ok) expect(verdict.message).toContain("ENOTFOUND");
  });

  it("returns every validated address, de-duplicated, for both address families", async () => {
    const { guard } = stub([PUBLIC_IP, "2606:4700:4700::1111", PUBLIC_IP]);
    const verdict = await guard.check("https://dual.example.com/path?q=1#frag");
    expect(verdict.ok).toBe(true);
    if (verdict.ok) {
      expect(verdict.addresses).toEqual([PUBLIC_IP, "2606:4700:4700::1111"]);
      expect(verdict.url.href).toBe("https://dual.example.com/path?q=1");
    }
  });

  it("accepts the object answer shape of dns.lookup", async () => {
    const { guard } = stub([{ address: PUBLIC_IP, family: 4 }]);
    const verdict = await guard.check("http://shape.example.com/");
    expect(verdict.ok && verdict.addresses).toEqual([PUBLIC_IP]);
  });

  it("resolves exactly once per check, with the normalised hostname", async () => {
    const { guard, resolve } = stub([PUBLIC_IP]);
    await guard.check("http://München.Example.COM./x");
    expect(resolve).toHaveBeenCalledTimes(1);
    expect(resolve).toHaveBeenCalledWith("xn--mnchen-3ya.example.com");
  });

  it("never resolves literal public IPs", async () => {
    const { guard, resolve } = stub([PUBLIC_IP]);
    const v4 = await guard.check("http://8.8.8.8/");
    const v6 = await guard.check("http://[2606:4700:4700::1111]/");
    expect(v4.ok && v4.addresses).toEqual(["8.8.8.8"]);
    expect(v6.ok && v6.addresses).toEqual(["2606:4700:4700::1111"]);
    expect(resolve).not.toHaveBeenCalled();
  });

  it("the real default resolver blocks localhost style names without a network", async () => {
    const verdict = await createUrlGuard().check("http://localhost:80/");
    expect(verdict.ok).toBe(false);
  });
});

describe("urls that are accepted and normalised", () => {
  it("accepts plain http and https on the default ports", async () => {
    const { guard } = stub([PUBLIC_IP]);
    for (const url of ["http://example.com/", "https://example.com/", "http://example.com:80/", "https://example.com:443/a/b?c=d"]) {
      expect((await guard.check(url)).ok, url).toBe(true);
    }
  });

  it("normalises IDN to punycode, lower-cases, and strips the trailing dot and fragment", async () => {
    const { guard } = stub([PUBLIC_IP]);
    const verdict = await guard.check("https://Bücher.Example./Pfad#teil");
    expect(verdict.ok).toBe(true);
    if (verdict.ok) expect(verdict.url.href).toBe("https://xn--bcher-kva.example/Pfad");
  });

  it("honours a per-call port allowlist and the guard-level default", async () => {
    const { guard } = stub([PUBLIC_IP]);
    expect((await guard.check("http://example.com:8080/")).ok).toBe(false);
    expect((await guard.check("http://example.com:8080/", { allowedPorts: [8080] })).ok).toBe(true);
    expect((await guard.check("http://example.com/", { allowedPorts: [8080] })).ok).toBe(false);
    const custom = createUrlGuard({ resolve: async () => [PUBLIC_IP], allowedPorts: [80, 443, 8443] });
    expect((await custom.check("https://example.com:8443/")).ok).toBe(true);
  });
});

describe("the test-only allowance", () => {
  it("allows exactly the listed IP and nothing else", async () => {
    const guard = createUrlGuardInternal({ testOnlyAllowAddresses: ["127.0.0.1"], resolve: async () => ["127.0.0.2"] });
    expect((await guard.check("http://127.0.0.1/")).ok).toBe(true);
    expect((await guard.check("http://127.0.0.2/")).ok).toBe(false);
    expect((await guard.check("http://10.0.0.1/")).ok).toBe(false);
    expect((await guard.check("http://169.254.169.254/")).ok).toBe(false);
    expect((await guard.check("http://[::1]/")).ok).toBe(false);
    expect((await guard.check("http://named.example.com/")).ok).toBe(false);
  });

  it("applies the allowance to resolved names too, but a mixed answer still blocks", async () => {
    const allowed = createUrlGuardInternal({ testOnlyAllowAddresses: ["127.0.0.1"], resolve: async () => ["127.0.0.1"] });
    expect((await allowed.check("http://named.example.com/")).ok).toBe(true);
    const mixed = createUrlGuardInternal({ testOnlyAllowAddresses: ["127.0.0.1"], resolve: async () => ["127.0.0.1", "10.0.0.1"] });
    expect((await mixed.check("http://named.example.com/")).ok).toBe(false);
  });

  it("matches an allowed IPv6 address in any spelling", async () => {
    const guard = createUrlGuardInternal({ testOnlyAllowAddresses: ["::1"] });
    expect((await guard.check("http://[0:0:0:0:0:0:0:1]/")).ok).toBe(true);
  });

  it("throws on an invalid allowed address", () => {
    expect(() => createUrlGuardInternal({ testOnlyAllowAddresses: ["nonsense"] })).toThrow(/invalid/);
  });

  it("is refused outside vitest and in production", () => {
    const saved = { vitest: process.env.VITEST, nodeEnv: process.env.NODE_ENV };
    try {
      delete process.env.VITEST;
      expect(() => createUrlGuardInternal({ testOnlyAllowAddresses: ["127.0.0.1"] })).toThrow(/vitest/);
      process.env.VITEST = "true";
      (process.env as Record<string, string | undefined>).NODE_ENV = "production";
      expect(() => createUrlGuardInternal({ testOnlyAllowAddresses: ["127.0.0.1"] })).toThrow(/production/);
    } finally {
      if (saved.vitest === undefined) delete process.env.VITEST;
      else process.env.VITEST = saved.vitest;
      (process.env as Record<string, string | undefined>).NODE_ENV = saved.nodeEnv;
    }
  });

  it("cannot be reached through the public createUrlGuard or the public index", async () => {
    const guard = createUrlGuard({ testOnlyAllowAddresses: ["127.0.0.1"] } as never);
    expect((await guard.check("http://127.0.0.1/")).ok).toBe(false);
    expect(Object.keys(publicApi)).not.toContain("createUrlGuardInternal");
    expect(() => publicApi.createSafeFetcher({ testOnlyAllowAddresses: ["127.0.0.1"] } as never)).toThrow(/unsupported option/);
  });
});

describe("redactUrl", () => {
  it("strips userinfo, query values and the fragment", () => {
    const out = redactUrl("https://user:secret@example.com:8443/path/x?token=abc123&a=1&a=2#access_token=zzz");
    expect(out).toBe("https://example.com:8443/path/x?token=[redacted]&a=[redacted]");
    expect(out).not.toMatch(/secret|abc123|zzz|user/);
  });
  it("leaves clean URLs alone", () => {
    expect(redactUrl("https://example.com/a/b")).toBe("https://example.com/a/b");
  });
  it("never throws and still scrubs unparseable input", () => {
    const out = redactUrl("http://user:pw@exa mple.com/p?key=SECRET#frag");
    expect(out).not.toMatch(/SECRET|pw|frag/);
    expect(() => redactUrl(undefined as unknown as string)).not.toThrow();
  });
  it("hides the body of non-http schemes", () => {
    expect(redactUrl("data:text/plain;base64,c2VjcmV0")).toBe("data:[redacted]");
  });
  it("clips very long URLs", () => {
    expect(redactUrl(`https://example.com/${"a".repeat(1000)}`).length).toBeLessThan(400);
  });
});
