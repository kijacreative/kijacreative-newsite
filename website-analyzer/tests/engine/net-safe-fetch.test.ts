import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import http, { type IncomingHttpHeaders, type IncomingMessage, type ServerResponse } from "node:http";
import https from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import zlib from "node:zlib";
import { createSafeFetcher, type SafeFetcherTestOptions } from "@/engine/net/safe-fetch";
import { createConcurrencyLimiter, createHostRateLimiter } from "@/engine/net/rate-limit";
import { DEFAULT_POLICY, type FetchPolicy, type SafeFetchResult } from "@/engine/net/types";
import type { ResolveFn } from "@/engine/net/guard";

const MB = 1024 * 1024;
const BOT_UA = DEFAULT_POLICY.userAgent;

// ---------------------------------------------------------------------------
// Harness

type Handler = (req: IncomingMessage, res: ServerResponse) => void;
type Seen = { method: string; url: string; headers: IncomingHttpHeaders };
type TestServer = { port: number; origin: string; seen: Seen[]; hits(path: string): number };

const open: Array<http.Server | https.Server> = [];

async function listen(server: http.Server | https.Server, host: string, port: number): Promise<number> {
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, resolve);
  });
  open.push(server);
  const address = server.address();
  if (typeof address !== "object" || address === null) throw new Error("no address");
  return address.port;
}

async function serve(handler: Handler, opts: { host?: string; port?: number } = {}): Promise<TestServer> {
  const seen: Seen[] = [];
  const server = http.createServer((req, res) => {
    seen.push({ method: req.method ?? "", url: req.url ?? "", headers: req.headers });
    handler(req, res);
  });
  const host = opts.host ?? "127.0.0.1";
  const port = await listen(server, host, opts.port ?? 0);
  return { port, origin: `http://${host}:${port}`, seen, hits: (path) => seen.filter((s) => s.url.split("?")[0] === path).length };
}

afterEach(async () => {
  const servers = open.splice(0);
  await Promise.all(
    servers.map(
      (server) =>
        new Promise<void>((resolve) => {
          server.closeAllConnections();
          server.close(() => resolve());
        }),
    ),
  );
});

const reply =
  (status: number, headers: Record<string, string> = {}, body: string | Buffer = ""): Handler =>
  (_req, res) => {
    res.writeHead(status, headers);
    res.end(body);
  };
const html = (body: string, status = 200): Handler => reply(status, { "content-type": "text/html; charset=utf-8" }, body);
const text = (body: string, status = 200): Handler => reply(status, { "content-type": "text/plain; charset=utf-8" }, body);
const redirect = (status: number, location: string): Handler => reply(status, { location, "content-type": "text/html" }, "moved");
const route =
  (routes: Record<string, Handler>): Handler =>
  (req, res) => {
    const url = req.url ?? "";
    const handler = routes[url] ?? routes[url.split("?")[0]] ?? routes["*"];
    (handler ?? text("not found", 404))(req, res);
  };

function fakeClock(advance = true) {
  let t = 1_000_000;
  const sleeps: number[] = [];
  return {
    now: () => t,
    sleep: async (ms: number) => {
      sleeps.push(ms);
      if (advance) t += ms;
    },
    sleeps,
  };
}

function fetcher(options: SafeFetcherTestOptions = {}) {
  return createSafeFetcher({ testOnlyAllowAddresses: ["127.0.0.1"], ...options });
}

/** Policy for local tests: only the test ports, no robots, no spacing, short timeout. */
const policy = (ports: number | number[], extra: Partial<FetchPolicy> = {}): Partial<FetchPolicy> => ({
  allowedPorts: Array.isArray(ports) ? ports : [ports],
  respectRobots: false,
  minDelayMs: 0,
  timeoutMs: 5000,
  ...extra,
});

function expectFailure(result: SafeFetchResult, reason: string) {
  if (result.ok) throw new Error(`expected ${reason} but the fetch succeeded with HTTP ${result.status}`);
  expect(result.reason).toBe(reason);
  return result;
}
function expectOk(result: SafeFetchResult) {
  if (!result.ok) throw new Error(`expected success but got ${result.reason}: ${result.message}`);
  return result;
}

// ---------------------------------------------------------------------------

describe("happy path", () => {
  it("fetches a page and reports everything about it", async () => {
    const s = await serve(html("<html><title>Hello</title></html>"));
    const result = expectOk(await fetcher().fetch(`${s.origin}/page?a=1#frag`, policy(s.port)));
    expect(result.status).toBe(200);
    expect(result.body).toBe("<html><title>Hello</title></html>");
    expect(result.bytes).toBe(Buffer.byteLength(result.body));
    expect(result.truncated).toBe(false);
    expect(result.redirects).toEqual([]);
    expect(result.url).toBe(`${s.origin}/page?a=1#frag`);
    expect(result.finalUrl).toBe(`${s.origin}/page?a=1`);
    expect(result.remoteIp).toBe("127.0.0.1");
    expect(result.headers["content-type"]).toBe("text/html; charset=utf-8");
    expect(result.ttfbMs).toBeGreaterThanOrEqual(0);
    expect(result.totalMs).toBeGreaterThanOrEqual(result.ttfbMs);
  });

  it("sends the honest bot identity and asks for compressed responses", async () => {
    const s = await serve(html("ok"));
    expectOk(await fetcher().fetch(`${s.origin}/`, policy(s.port)));
    const headers = s.seen[0].headers;
    expect(headers["user-agent"]).toBe(BOT_UA);
    expect(headers["user-agent"]).toContain("KijaSignalTestBot");
    expect(headers["accept-encoding"]).toBe("gzip, deflate, br");
    expect(headers.host).toBe(`127.0.0.1:${s.port}`);
    expect(s.seen[0].method).toBe("GET");
  });

  it("supports HEAD without reading a body or applying the content-type filter", async () => {
    const s = await serve(reply(200, { "content-type": "image/png", "content-length": "5" }, "12345"));
    const result = expectOk(await fetcher().fetch(`${s.origin}/x.png`, policy(s.port, { method: "HEAD" })));
    expect(result.status).toBe(200);
    expect(result.body).toBe("");
    expect(result.bytes).toBe(0);
    expect(s.seen[0].method).toBe("HEAD");
  });

  it("decodes the body using the declared charset", async () => {
    const latin1 = Buffer.from("café", "latin1");
    const s = await serve(reply(200, { "content-type": "text/html; charset=iso-8859-1" }, latin1));
    expect(expectOk(await fetcher().fetch(`${s.origin}/`, policy(s.port))).body).toBe("café");
  });

  it("hands a gzip file over byte for byte, one latin1 character per byte, instead of UTF-8 decoding it", async () => {
    const file = zlib.gzipSync(Buffer.from('<urlset><url><loc>https://shop.test/caf\u00e9</loc></url></urlset>', "utf8"));
    const plain = await serve(reply(200, { "content-type": "application/gzip" }, file));
    const a = expectOk(await fetcher().fetch(`${plain.origin}/sitemap.xml.gz`, policy(plain.port, { acceptContentTypes: [/./] })));
    expect(Buffer.from(a.body, "latin1").equals(file)).toBe(true);
    // The same file also sent with Content-Encoding: gzip is still gzip after the HTTP layer decodes it once.
    const doubled = await serve(reply(200, { "content-type": "application/xml", "content-encoding": "gzip" }, zlib.gzipSync(file)));
    const b = expectOk(await fetcher().fetch(`${doubled.origin}/sitemap.xml.gz`, policy(doubled.port, { acceptContentTypes: [/./] })));
    expect(Buffer.from(b.body, "latin1").equals(file)).toBe(true);
  });

  it("falls back to a meta charset when the header has none", async () => {
    const body = Buffer.concat([Buffer.from('<meta charset="windows-1252">caf'), Buffer.from([0xe9])]);
    const s = await serve(reply(200, { "content-type": "text/html" }, body));
    expect(expectOk(await fetcher().fetch(`${s.origin}/`, policy(s.port))).body).toContain("café");
  });

  it("returns an empty body for 204 and 304 without a content-type", async () => {
    const s = await serve(route({ "/204": reply(204), "/304": reply(304) }));
    expect(expectOk(await fetcher().fetch(`${s.origin}/204`, policy(s.port))).status).toBe(204);
    expect(expectOk(await fetcher().fetch(`${s.origin}/304`, policy(s.port))).status).toBe(304);
  });

  it("keeps the failure url equal to the requested url", async () => {
    const f = expectFailure(await fetcher().fetch("http://10.0.0.1/x", policy(80)), "blocked_by_policy");
    expect(f.url).toBe("http://10.0.0.1/x");
    expect(f.redirects).toEqual([]);
  });
});

describe("redirects", () => {
  it("follows a chain by hand and records every hop", async () => {
    const s = await serve(
      route({
        "/a": (q, r) => redirect(301, `${s.origin}/b`)(q, r),
        "/b": (q, r) => redirect(302, `${s.origin}/c`)(q, r),
        "/c": (q, r) => redirect(307, `${s.origin}/d`)(q, r),
        "/d": html("arrived"),
      }),
    );
    const result = expectOk(await fetcher().fetch(`${s.origin}/a`, policy(s.port)));
    expect(result.body).toBe("arrived");
    expect(result.finalUrl).toBe(`${s.origin}/d`);
    expect(result.url).toBe(`${s.origin}/a`);
    expect(result.redirects).toEqual([
      { url: `${s.origin}/a`, status: 301 },
      { url: `${s.origin}/b`, status: 302 },
      { url: `${s.origin}/c`, status: 307 },
    ]);
  });

  it("follows 303 and 308 too", async () => {
    const s = await serve(route({ "/a": (q, r) => redirect(303, `${s.origin}/b`)(q, r), "/b": (q, r) => redirect(308, `${s.origin}/c`)(q, r), "/c": html("end") }));
    const result = expectOk(await fetcher().fetch(`${s.origin}/a`, policy(s.port)));
    expect(result.redirects.map((h) => h.status)).toEqual([303, 308]);
  });

  it("resolves relative Location headers against the current URL", async () => {
    const s = await serve(
      route({
        "/dir/start": redirect(302, "next"),
        "/dir/next": redirect(302, "../up/final?x=1"),
        "/up/final": redirect(302, "/root"),
        "/root": redirect(302, "?q=2"),
        "/root?q=2": (q, r) => redirect(302, `//127.0.0.1:${s.port}/scheme-relative`)(q, r),
        "/scheme-relative": html("done"),
      }),
    );
    const result = expectOk(await fetcher().fetch(`${s.origin}/dir/start`, policy(s.port)));
    expect(result.body).toBe("done");
    expect(result.redirects.map((h) => new URL(h.url).pathname + new URL(h.url).search)).toEqual(["/dir/start", "/dir/next", "/up/final?x=1", "/root", "/root?q=2"]);
    expect(result.finalUrl).toBe(`${s.origin}/scheme-relative`);
  });

  it("re-validates every hop, so a redirect to the cloud metadata address is blocked", async () => {
    const s = await serve(route({ "/start": redirect(302, "http://169.254.169.254/latest/meta-data/") }));
    const f = expectFailure(await fetcher().fetch(`${s.origin}/start`, policy(s.port)), "blocked_by_policy");
    expect(f.message).toContain("169.254.169.254");
    expect(f.message).toContain("redirect target");
    expect(f.redirects).toEqual([{ url: `${s.origin}/start`, status: 302 }]);
    expect(s.seen).toHaveLength(1);
  });

  const BAD_TARGETS: Array<[string, string]> = [
    ["http://10.0.0.1/", "a private address"],
    ["http://127.0.0.2/", "a loopback address that was not allowed"],
    ["http://[::1]/", "IPv6 loopback"],
    ["http://[::ffff:7f00:1]/", "mapped loopback"],
    ["http://localhost/", "localhost"],
    ["http://localhost./", "localhost with a trailing dot"],
    ["http://metadata.google.internal/computeMetadata/v1/", "the GCP metadata name"],
    ["http://2130706433/", "decimal loopback"],
    ["http://0x7f.1/", "hex loopback"],
    ["http://[fd00:ec2::254]/", "AWS IPv6 metadata"],
    ["file:///etc/passwd", "a file URL"],
    ["gopher://127.0.0.1:6379/_FLUSHALL", "a gopher URL"],
    ["ftp://example.com/x", "an ftp URL"],
    ["javascript:alert(1)", "a javascript URL"],
    ["data:text/html,hi", "a data URL"],
    ["http://user:pass@127.0.0.1/", "a URL with credentials"],
  ];
  it.each(BAD_TARGETS)("blocks a redirect to %s (%s)", async (target) => {
    const s = await serve(route({ "/start": redirect(302, target) }));
    const f = expectFailure(await fetcher().fetch(`${s.origin}/start`, policy(s.port)), "blocked_by_policy");
    expect(f.redirects).toHaveLength(1);
    expect(s.seen).toHaveLength(1);
  });

  it("blocks a redirect to a port that is not allowed", async () => {
    const other = await serve(html("other port"));
    const s = await serve(route({ "/start": redirect(302, `${other.origin}/`) }));
    const f = expectFailure(await fetcher().fetch(`${s.origin}/start`, policy(s.port)), "blocked_by_policy");
    expect(f.message).toContain(String(other.port));
    expect(other.seen).toHaveLength(0);
  });

  it("blocks a redirect to a name that resolves to a private address and never connects", async () => {
    const resolve: ResolveFn = async (host) => (host === "rebind.example.com" ? ["10.0.0.1"] : ["127.0.0.1"]);
    const s = await serve(route({ "/start": (q, r) => redirect(302, `http://rebind.example.com:${s.port}/x`)(q, r) }));
    const f = expectFailure(await fetcher({ resolve }).fetch(`http://start.example.com:${s.port}/start`, policy(s.port)), "blocked_by_policy");
    expect(f.message).toContain("10.0.0.1");
    expect(f.redirects).toHaveLength(1);
    expect(s.seen.map((x) => x.url)).toEqual(["/start"]);
  });

  it("detects a redirect loop between two URLs", async () => {
    const s = await serve(route({ "/a": (q, r) => redirect(302, `${s.origin}/b`)(q, r), "/b": (q, r) => redirect(302, `${s.origin}/a`)(q, r) }));
    const f = expectFailure(await fetcher().fetch(`${s.origin}/a`, policy(s.port)), "too_many_redirects");
    expect(f.message).toMatch(/loop/);
    expect(s.seen.length).toBeLessThanOrEqual(3);
  });

  it("detects a URL that redirects to itself", async () => {
    const s = await serve(route({ "/self": (q, r) => redirect(301, `${s.origin}/self`)(q, r) }));
    expectFailure(await fetcher().fetch(`${s.origin}/self`, policy(s.port)), "too_many_redirects");
    expect(s.seen).toHaveLength(1);
  });

  it("stops after maxRedirects on a long chain of distinct URLs", async () => {
    const s = await serve((req, res) => {
      const n = Number((req.url ?? "").replace("/hop", "") || 0);
      redirect(302, `${s.origin}/hop${n + 1}`)(req, res);
    });
    const f = expectFailure(await fetcher().fetch(`${s.origin}/hop0`, policy(s.port, { maxRedirects: 3 })), "too_many_redirects");
    expect(f.redirects).toHaveLength(3);
    expect(f.status).toBe(302);
    expect(f.headers?.location).toBe(`${s.origin}/hop4`);
    expect(s.seen).toHaveLength(4);
  });

  it("with maxRedirects 0 the redirect is reported but not followed, and its Location stays readable", async () => {
    const s = await serve(route({ "/a": (q, r) => redirect(301, `${s.origin}/b`)(q, r), "/b": html("b") }));
    const f = expectFailure(await fetcher().fetch(`${s.origin}/a`, policy(s.port, { maxRedirects: 0 })), "too_many_redirects");
    expect(f.status).toBe(301);
    expect(f.headers?.location).toBe(`${s.origin}/b`);
    expect(f.redirects).toEqual([]);
    expect(s.hits("/b")).toBe(0);
  });

  it("returns a 3xx without a Location header as an ordinary response", async () => {
    const s = await serve(reply(302, { "content-type": "text/html" }, "no location"));
    const result = expectOk(await fetcher().fetch(`${s.origin}/x`, policy(s.port)));
    expect(result.status).toBe(302);
    expect(result.redirects).toEqual([]);
  });

  it("fails with network_error when Location is not a valid URL", async () => {
    const s = await serve(reply(302, { location: "http://[bad" }));
    expectFailure(await fetcher().fetch(`${s.origin}/x`, policy(s.port)), "network_error");
  });

  it("drops credentials when a redirect leaves the origin", async () => {
    const other = await serve(html("other"));
    const s = await serve(route({ "/start": (q, r) => redirect(302, `${other.origin}/landed`)(q, r), "/same": html("same") }));
    const headers = { authorization: "Bearer secret", cookie: "sid=1", "x-custom": "keep" };
    expectOk(await fetcher().fetch(`${s.origin}/start`, policy([s.port, other.port], { headers })));
    expect(s.seen[0].headers.authorization).toBe("Bearer secret");
    expect(other.seen[0].headers.authorization).toBeUndefined();
    expect(other.seen[0].headers.cookie).toBeUndefined();
    expect(other.seen[0].headers["x-custom"]).toBe("keep");
  });
});

describe("DNS pinning", () => {
  it("resolves exactly once per hop and connects to the first validated IP, not a later answer", async () => {
    // The same port on two loopback IPs: if the connection did its own second lookup it would land on 127.0.0.2.
    const first = await serve(html("from the validated address"));
    const second = await serve(html("from the rebound address"), { host: "127.0.0.2", port: first.port });
    const calls: string[] = [];
    const resolve: ResolveFn = async (host) => {
      calls.push(host);
      return calls.length === 1 ? ["127.0.0.1"] : ["127.0.0.2"];
    };
    const result = expectOk(await fetcher({ testOnlyAllowAddresses: ["127.0.0.1", "127.0.0.2"], resolve }).fetch(`http://pin.example.com:${first.port}/`, policy(first.port)));
    expect(result.body).toBe("from the validated address");
    expect(result.remoteIp).toBe("127.0.0.1");
    expect(calls).toEqual(["pin.example.com"]);
    expect(first.seen).toHaveLength(1);
    expect(second.seen).toHaveLength(0);
    // The original hostname is kept for the Host header.
    expect(first.seen[0].headers.host).toBe(`pin.example.com:${first.port}`);
  });

  it("does not use a later answer even when that answer would be blocked", async () => {
    const s = await serve(html("pinned"));
    let calls = 0;
    const resolve = vi.fn<ResolveFn>(async () => (++calls === 1 ? ["127.0.0.1"] : ["10.0.0.1"]));
    const result = expectOk(await fetcher({ resolve }).fetch(`http://later.example.com:${s.port}/`, policy(s.port)));
    expect(result.body).toBe("pinned");
    expect(resolve).toHaveBeenCalledTimes(1);
  });

  it("resolves once for every hop of a redirect chain", async () => {
    const s = await serve(
      route({
        "/a": (q, r) => redirect(302, `http://two.example.com:${s.port}/b`)(q, r),
        "/b": (q, r) => redirect(302, `http://three.example.com:${s.port}/c`)(q, r),
        "/c": html("end"),
      }),
    );
    const calls: string[] = [];
    const resolve: ResolveFn = async (host) => {
      calls.push(host);
      return ["127.0.0.1"];
    };
    expectOk(await fetcher({ resolve }).fetch(`http://one.example.com:${s.port}/a`, policy(s.port)));
    expect(calls).toEqual(["one.example.com", "two.example.com", "three.example.com"]);
  });

  it("resolves a repeated host once per hop, never from a cache", async () => {
    const s = await serve(route({ "/a": (q, r) => redirect(302, `http://same.example.com:${s.port}/b`)(q, r), "/b": html("end") }));
    const resolve = vi.fn<ResolveFn>(async () => ["127.0.0.1"]);
    expectOk(await fetcher({ resolve }).fetch(`http://same.example.com:${s.port}/a`, policy(s.port)));
    expect(resolve).toHaveBeenCalledTimes(2);
  });

  it("resolves once per hop even with robots.txt enabled", async () => {
    const s = await serve(route({ "/robots.txt": text("User-agent: *\nAllow: /\n"), "/page": html("page") }));
    const resolve = vi.fn<ResolveFn>(async () => ["127.0.0.1"]);
    const result = expectOk(await fetcher({ resolve }).fetch(`http://robo.example.com:${s.port}/page`, policy(s.port, { respectRobots: true })));
    expect(result.body).toBe("page");
    expect(resolve).toHaveBeenCalledTimes(1);
    expect(s.seen.map((x) => x.url)).toEqual(["/robots.txt", "/page"]);
  });

  it("tries the next validated address only when the connection itself fails", async () => {
    const s = await serve(html("second address works"));
    const resolve: ResolveFn = async () => ["127.0.0.2", "127.0.0.1"]; // nothing listens on 127.0.0.2:port
    const result = expectOk(await fetcher({ testOnlyAllowAddresses: ["127.0.0.1", "127.0.0.2"], resolve }).fetch(`http://fallback.example.com:${s.port}/`, policy(s.port)));
    expect(result.remoteIp).toBe("127.0.0.1");
    expect(s.seen).toHaveLength(1);
  });

  it("blocks a name whose answer mixes an allowed and a blocked address", async () => {
    const s = await serve(html("never"));
    const resolve: ResolveFn = async () => ["127.0.0.1", "10.0.0.1"];
    expectFailure(await fetcher({ resolve }).fetch(`http://mixed.example.com:${s.port}/`, policy(s.port)), "blocked_by_policy");
    expect(s.seen).toHaveLength(0);
  });

  it("reports DNS failures and empty answers as dns_error", async () => {
    const down: ResolveFn = async () => {
      throw Object.assign(new Error("ENOTFOUND"), { code: "ENOTFOUND" });
    };
    expectFailure(await fetcher({ resolve: down }).fetch("http://nope.example.com/", policy(80)), "dns_error");
    expectFailure(await fetcher({ resolve: async () => [] }).fetch("http://empty.example.com/", policy(80)), "dns_error");
  });
});

describe("limits", () => {
  it("caps the body at maxBytes, sets truncated, and stops the server from sending the rest", async () => {
    let written = 0;
    let closed = false;
    const s = await serve((_req, res) => {
      res.writeHead(200, { "content-type": "text/plain" });
      const chunk = Buffer.alloc(64 * 1024, 97);
      res.on("close", () => {
        closed = true;
      });
      const pump = () => {
        while (written < 200 * MB) {
          if (!res.write(chunk)) {
            res.once("drain", pump);
            return;
          }
          written += chunk.length;
        }
        res.end();
      };
      pump();
    });
    const result = expectOk(await fetcher().fetch(`${s.origin}/big`, policy(s.port, { maxBytes: 100_000 })));
    expect(result.truncated).toBe(true);
    expect(result.bytes).toBe(100_000);
    expect(result.body).toHaveLength(100_000);
    await vi.waitFor(() => expect(closed).toBe(true));
    expect(written).toBeLessThan(50 * MB);
  });

  it("does not flag a body that is exactly maxBytes, and flags one byte more", async () => {
    const s = await serve(route({ "/exact": text("0123456789"), "/over": text("0123456789A") }));
    const exact = expectOk(await fetcher().fetch(`${s.origin}/exact`, policy(s.port, { maxBytes: 10 })));
    expect(exact).toMatchObject({ truncated: false, bytes: 10, body: "0123456789" });
    const over = expectOk(await fetcher().fetch(`${s.origin}/over`, policy(s.port, { maxBytes: 10 })));
    expect(over).toMatchObject({ truncated: true, bytes: 10, body: "0123456789" });
  });

  it("caps the body when Content-Length is far larger than maxBytes", async () => {
    const s = await serve((_req, res) => {
      res.writeHead(200, { "content-type": "text/plain", "content-length": String(500 * MB) });
      res.write(Buffer.alloc(300_000, 98));
    });
    const result = expectOk(await fetcher().fetch(`${s.origin}/x`, policy(s.port, { maxBytes: 50_000 })));
    expect(result).toMatchObject({ truncated: true, bytes: 50_000 });
  });

  it("cuts off a gzip bomb at the decompressed cap and keeps memory bounded", async () => {
    const gz = zlib.createGzip({ level: 9 });
    const parts: Buffer[] = [];
    gz.on("data", (c: Buffer) => parts.push(c));
    const finished = new Promise<void>((resolve) => gz.on("end", () => resolve()));
    const zeros = Buffer.alloc(MB);
    for (let i = 0; i < 300; i++) if (!gz.write(zeros)) await new Promise((r) => gz.once("drain", r));
    gz.end();
    await finished;
    const bomb = Buffer.concat(parts);
    expect(bomb.length).toBeLessThan(2 * MB); // 300 MB of zeros once decoded

    const s = await serve(reply(200, { "content-type": "text/html", "content-encoding": "gzip" }, bomb));
    const before = process.memoryUsage().rss;
    const started = performance.now();
    const result = expectOk(await fetcher().fetch(`${s.origin}/bomb`, policy(s.port, { maxBytes: 64 * 1024 })));
    expect(result.truncated).toBe(true);
    expect(result.bytes).toBe(64 * 1024);
    expect(result.body).toHaveLength(64 * 1024);
    expect(performance.now() - started).toBeLessThan(4000);
    expect(process.memoryUsage().rss - before).toBeLessThan(150 * MB);
  });

  it("cuts off a brotli bomb of a few hundred bytes that decodes to hundreds of megabytes", async () => {
    const bomb = zlib.brotliCompressSync(Buffer.alloc(256 * MB), {
      params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 3, [zlib.constants.BROTLI_PARAM_LGWIN]: 24, [zlib.constants.BROTLI_PARAM_SIZE_HINT]: 256 * MB },
    });
    expect(bomb.length).toBeLessThan(4096);
    const s = await serve(reply(200, { "content-type": "text/html", "content-encoding": "br" }, bomb));
    const before = process.memoryUsage().rss;
    const started = performance.now();
    const result = expectOk(await fetcher().fetch(`${s.origin}/bomb`, policy(s.port, { maxBytes: 32 * 1024 })));
    expect(result).toMatchObject({ truncated: true, bytes: 32 * 1024 });
    expect(performance.now() - started).toBeLessThan(4000);
    expect(process.memoryUsage().rss - before).toBeLessThan(150 * MB);
  });

  it("caps the wire bytes of a compressed stream that never produces output", async () => {
    // A gzip header followed by endless empty stored blocks: valid, but decodes to nothing.
    const header = Buffer.from([0x1f, 0x8b, 8, 0, 0, 0, 0, 0, 0, 3]);
    const emptyBlock = Buffer.from([0x00, 0x00, 0x00, 0xff, 0xff]);
    let sent = 0;
    const s = await serve((_req, res) => {
      res.writeHead(200, { "content-type": "text/html", "content-encoding": "gzip" });
      res.write(header);
      const block = Buffer.concat(Array.from({ length: 4096 }, () => emptyBlock));
      const pump = () => {
        while (sent < 500 * MB) {
          if (!res.write(block)) {
            res.once("drain", pump);
            return;
          }
          sent += block.length;
        }
      };
      pump();
    });
    const started = performance.now();
    const result = expectOk(await fetcher().fetch(`${s.origin}/endless`, policy(s.port, { maxBytes: 10_000 })));
    expect(result.truncated).toBe(true);
    expect(result.bytes).toBe(0);
    expect(performance.now() - started).toBeLessThan(4000);
    expect(sent).toBeLessThan(100 * MB);
  });

  const ENCODINGS: Array<[string, string, (b: Buffer) => Buffer]> = [
    ["gzip", "gzip", (b) => zlib.gzipSync(b)],
    ["x-gzip alias", "x-gzip", (b) => zlib.gzipSync(b)],
    ["deflate (zlib wrapped)", "deflate", (b) => zlib.deflateSync(b)],
    ["deflate (raw, as some servers send)", "deflate", (b) => zlib.deflateRawSync(b)],
    ["brotli", "br", (b) => zlib.brotliCompressSync(b)],
    ["gzip with odd case and spacing", "  GZip ", (b) => zlib.gzipSync(b)],
  ];
  it.each(ENCODINGS)("decodes %s responses", async (_label, header, encode) => {
    const original = "<html>".concat("hello world ".repeat(2000), "</html>");
    const s = await serve(reply(200, { "content-type": "text/html", "content-encoding": header }, encode(Buffer.from(original))));
    const result = expectOk(await fetcher().fetch(`${s.origin}/`, policy(s.port)));
    expect(result.body).toBe(original);
    expect(result.truncated).toBe(false);
  });

  it("applies maxBytes to the decoded size of a normal compressed page", async () => {
    const original = "x".repeat(200_000);
    const s = await serve(reply(200, { "content-type": "text/plain", "content-encoding": "gzip" }, zlib.gzipSync(Buffer.from(original))));
    const result = expectOk(await fetcher().fetch(`${s.origin}/`, policy(s.port, { maxBytes: 50_000 })));
    expect(result).toMatchObject({ truncated: true, bytes: 50_000 });
  });

  it("rejects unsupported and stacked content-encodings instead of guessing", async () => {
    const zstd = await serve(reply(200, { "content-type": "text/html", "content-encoding": "zstd" }, "data"));
    expectFailure(await fetcher().fetch(`${zstd.origin}/`, policy(zstd.port)), "network_error");
    const stacked = await serve(reply(200, { "content-type": "text/html", "content-encoding": "gzip, gzip" }, zlib.gzipSync(zlib.gzipSync("x"))));
    const f = expectFailure(await fetcher().fetch(`${stacked.origin}/`, policy(stacked.port)), "network_error");
    expect(f.message).toContain("stacked");
  });

  it("reports a corrupt compressed body as network_error", async () => {
    const s = await serve(reply(200, { "content-type": "text/html", "content-encoding": "gzip" }, Buffer.from("this is definitely not gzip data at all")));
    const f = expectFailure(await fetcher().fetch(`${s.origin}/`, policy(s.port)), "network_error");
    expect(f.message).toMatch(/decode/);
  });

  it("times out when the server never answers", async () => {
    const s = await serve(() => {
      /* never respond */
    });
    const started = performance.now();
    const f = expectFailure(await fetcher().fetch(`${s.origin}/`, policy(s.port, { timeoutMs: 300 })), "timeout");
    expect(f.message).toContain("300");
    expect(performance.now() - started).toBeLessThan(3000);
  });

  it("times out when the body trickles in slower than the overall deadline", async () => {
    const s = await serve((_req, res) => {
      res.writeHead(200, { "content-type": "text/plain" });
      const timer = setInterval(() => res.write("x"), 50);
      res.on("close", () => clearInterval(timer));
    });
    const started = performance.now();
    expectFailure(await fetcher().fetch(`${s.origin}/`, policy(s.port, { timeoutMs: 500 })), "timeout");
    expect(performance.now() - started).toBeLessThan(3000);
  });

  it("applies the timeout to the whole redirect chain, not per hop", async () => {
    const s = await serve((req, res) => {
      const n = Number((req.url ?? "").replace("/h", "") || 0);
      setTimeout(() => redirect(302, `${s.origin}/h${n + 1}`)(req, res), 150);
    });
    const started = performance.now();
    expectFailure(await fetcher().fetch(`${s.origin}/h0`, policy(s.port, { timeoutMs: 500, maxRedirects: 20 })), "timeout");
    expect(performance.now() - started).toBeLessThan(3000);
  });

  it("does not count deliberate waiting (per-host delay) against the timeout", async () => {
    const s = await serve(html("fast"));
    const f = fetcher({ sleep: (ms) => new Promise((r) => setTimeout(r, Math.min(ms, 400))) });
    expectOk(await f.fetch(`${s.origin}/1`, policy(s.port, { minDelayMs: 2000, timeoutMs: 250 })));
    // The second request waits 400 ms in the injected sleep but its own timeout is only 250 ms.
    expectOk(await f.fetch(`${s.origin}/2`, policy(s.port, { minDelayMs: 2000, timeoutMs: 250 })));
  });

  it("times out when DNS never answers", async () => {
    const hang: ResolveFn = () => new Promise(() => {});
    const started = performance.now();
    expectFailure(await fetcher({ resolve: hang }).fetch("http://slow-dns.example.com/", policy(80, { timeoutMs: 250 })), "timeout");
    expect(performance.now() - started).toBeLessThan(3000);
    const report = await fetcher({ resolve: hang }).robots("http://slow-dns.example.com/", policy(80, { timeoutMs: 250 }));
    expect(report.state).toBe("unreachable");
  });

  it("reports a refused connection as network_error", async () => {
    const s = await serve(html("x"));
    const closedPort = s.port;
    await new Promise<void>((resolve) => {
      open[open.length - 1].close(() => resolve());
    });
    const f = expectFailure(await fetcher().fetch(`http://127.0.0.1:${closedPort}/`, policy(closedPort)), "network_error");
    expect(f.message).toMatch(/ECONNREFUSED/);
  });

  it("limits how many fetches run at once", async () => {
    let active = 0;
    let peak = 0;
    const s = await serve((_req, res) => {
      active += 1;
      peak = Math.max(peak, active);
      setTimeout(() => {
        active -= 1;
        html("ok")(_req, res);
      }, 80);
    });
    const f = fetcher({ maxConcurrency: 2 });
    const results = await Promise.all(Array.from({ length: 6 }, (_, i) => f.fetch(`${s.origin}/${i}`, policy(s.port))));
    results.forEach((r) => expectOk(r));
    expect(peak).toBeLessThanOrEqual(2);
  });
});

describe("content-type gating", () => {
  it("refuses to read a body whose content-type is not accepted", async () => {
    let closed = false;
    const s = await serve((_req, res) => {
      res.writeHead(200, { "content-type": "image/png" });
      res.on("close", () => {
        closed = true;
      });
      res.write(Buffer.alloc(64 * 1024));
    });
    const f = expectFailure(await fetcher().fetch(`${s.origin}/logo.png`, policy(s.port)), "bad_content_type");
    expect(f.status).toBe(200);
    expect(f.headers?.["content-type"]).toBe("image/png");
    expect(f.message).toContain("image/png");
    await vi.waitFor(() => expect(closed).toBe(true));
  });

  it("treats a missing content-type as not accepted", async () => {
    const s = await serve((_req, res) => {
      res.writeHead(200);
      res.end("body without a type");
    });
    expectFailure(await fetcher().fetch(`${s.origin}/`, policy(s.port)), "bad_content_type");
  });

  it("accepts every type in the default allowlist, with parameters", async () => {
    for (const type of ["text/html; charset=UTF-8", "application/xhtml+xml", "application/xml", "text/xml", "text/plain", "application/json; charset=utf-8", "TEXT/HTML"]) {
      const s = await serve(reply(200, { "content-type": type }, "x"));
      expectOk(await fetcher().fetch(`${s.origin}/`, policy(s.port)));
    }
  });

  it("honours a custom acceptContentTypes, including stateful regexes", async () => {
    const s = await serve(reply(200, { "content-type": "image/svg+xml" }, "<svg/>"));
    expectFailure(await fetcher().fetch(`${s.origin}/`, policy(s.port)), "bad_content_type");
    const result = expectOk(await fetcher().fetch(`${s.origin}/`, policy(s.port, { acceptContentTypes: [/^image\/svg/g] })));
    expect(result.body).toBe("<svg/>");
    // A /g regex keeps lastIndex between calls; the fetcher must not be fooled by it on the second use.
    const again = expectOk(await fetcher().fetch(`${s.origin}/`, policy(s.port, { acceptContentTypes: [/^image\/svg/g] })));
    expect(again.body).toBe("<svg/>");
  });
});

describe("robots.txt", () => {
  const UA_TOKEN = "KijaSignalTestBot";
  const robotsOn = (port: number, extra: Partial<FetchPolicy> = {}) => policy(port, { respectRobots: true, ...extra });

  it("blocks a disallowed path without requesting the page", async () => {
    const s = await serve(route({ "/robots.txt": text("User-agent: *\nDisallow: /private\n"), "/private/x": html("secret"), "/open": html("open") }));
    const f = expectFailure(await fetcher().fetch(`${s.origin}/private/x`, robotsOn(s.port)), "blocked_by_robots");
    expect(f.message).toContain("disallows");
    expect(f.message).toContain(UA_TOKEN);
    expect(s.seen.map((x) => x.url)).toEqual(["/robots.txt"]);
    expect(expectOk(await fetcher().fetch(`${s.origin}/open`, robotsOn(s.port))).body).toBe("open");
  });

  it("fetches robots.txt once per origin for the fetcher's lifetime", async () => {
    const s = await serve(route({ "/robots.txt": text("User-agent: *\nDisallow: /no\n"), "*": html("page") }));
    const f = fetcher();
    await f.fetch(`${s.origin}/a`, robotsOn(s.port));
    await f.fetch(`${s.origin}/b`, robotsOn(s.port));
    await f.fetch(`${s.origin}/no`, robotsOn(s.port));
    expect(s.hits("/robots.txt")).toBe(1);
    // A different fetcher has its own cache.
    await fetcher().fetch(`${s.origin}/a`, robotsOn(s.port));
    expect(s.hits("/robots.txt")).toBe(2);
  });

  it("shares one robots request between concurrent first fetches", async () => {
    const s = await serve(route({ "/robots.txt": (q, r) => setTimeout(() => text("User-agent: *\nAllow: /\n")(q, r), 100), "*": html("page") }));
    const f = fetcher();
    await Promise.all([1, 2, 3, 4].map((i) => f.fetch(`${s.origin}/p${i}`, robotsOn(s.port))));
    expect(s.hits("/robots.txt")).toBe(1);
  });

  it("prefers the group for our own product token", async () => {
    const s = await serve(route({ "/robots.txt": text(`User-agent: *\nDisallow: /\n\nUser-agent: ${UA_TOKEN}\nDisallow: /private\n`), "*": html("page") }));
    const f = fetcher();
    expectOk(await f.fetch(`${s.origin}/anything`, robotsOn(s.port)));
    expectFailure(await f.fetch(`${s.origin}/private/x`, robotsOn(s.port)), "blocked_by_robots");
  });

  it("applies robots rules to HEAD requests too", async () => {
    const s = await serve(route({ "/robots.txt": text("User-agent: *\nDisallow: /\n"), "*": html("page") }));
    expectFailure(await fetcher().fetch(`${s.origin}/`, robotsOn(s.port, { method: "HEAD" })), "blocked_by_robots");
  });

  it("always allows fetching /robots.txt itself", async () => {
    const s = await serve(route({ "/robots.txt": text("User-agent: *\nDisallow: /\n") }));
    const result = expectOk(await fetcher().fetch(`${s.origin}/robots.txt`, robotsOn(s.port)));
    expect(result.body).toContain("Disallow");
    expect(s.hits("/robots.txt")).toBe(1);
  });

  it("checks robots.txt again for every redirect hop", async () => {
    const s = await serve(route({ "/robots.txt": text("User-agent: *\nDisallow: /private\n"), "/start": (q, r) => redirect(302, `${s.origin}/private/doc`)(q, r), "/private/doc": html("secret") }));
    const f = expectFailure(await fetcher().fetch(`${s.origin}/start`, robotsOn(s.port)), "blocked_by_robots");
    expect(f.redirects).toEqual([{ url: `${s.origin}/start`, status: 302 }]);
    expect(s.hits("/private/doc")).toBe(0);
  });

  it("allows everything when robots.txt is 404 or 410", async () => {
    for (const status of [404, 410]) {
      const s = await serve(route({ "/robots.txt": text("gone", status), "*": html("page") }));
      expect(expectOk(await fetcher().fetch(`${s.origin}/x`, robotsOn(s.port))).body).toBe("page");
    }
  });

  it("allows everything when robots.txt is a plain 403 (unavailable per RFC 9309)", async () => {
    const s = await serve(route({ "/robots.txt": text("Forbidden", 403), "*": html("page") }));
    expect(expectOk(await fetcher().fetch(`${s.origin}/x`, robotsOn(s.port))).body).toBe("page");
  });

  it("treats an HTML page served at /robots.txt as no rules", async () => {
    const s = await serve(route({ "/robots.txt": html("<html><body>Disallow: / (just a sentence)</body></html>"), "*": html("page") }));
    expect(expectOk(await fetcher().fetch(`${s.origin}/x`, robotsOn(s.port))).body).toBe("page");
  });

  it("treats a 5xx robots.txt as disallow-all for the run and says so", async () => {
    const s = await serve(route({ "/robots.txt": text("oops", 503), "*": html("page") }));
    const f = fetcher();
    const first = expectFailure(await f.fetch(`${s.origin}/a`, robotsOn(s.port)), "blocked_by_robots");
    expect(first.message).toContain("503");
    expect(first.message).toMatch(/treating the whole site as disallowed/);
    expectFailure(await f.fetch(`${s.origin}/b`, robotsOn(s.port)), "blocked_by_robots");
    expect(s.hits("/a") + s.hits("/b")).toBe(0);
    expect(s.hits("/robots.txt")).toBe(1);
  });

  it("treats a network error fetching robots.txt as disallow-all", async () => {
    const s = await serve((req, res) => {
      if (req.url === "/robots.txt") req.socket.destroy();
      else html("page")(req, res);
    });
    const f = expectFailure(await fetcher().fetch(`${s.origin}/a`, robotsOn(s.port)), "blocked_by_robots");
    expect(f.message).toMatch(/could not be retrieved/);
    expect(s.hits("/a")).toBe(0);
  });

  it("treats a robots.txt timeout as disallow-all", async () => {
    const s = await serve((req, res) => {
      if (req.url !== "/robots.txt") html("page")(req, res);
    });
    expectFailure(await fetcher().fetch(`${s.origin}/a`, robotsOn(s.port, { timeoutMs: 300 })), "blocked_by_robots");
    expect(s.hits("/a")).toBe(0);
  });

  it("fails closed when robots.txt redirects somewhere forbidden", async () => {
    const s = await serve(route({ "/robots.txt": redirect(302, "http://169.254.169.254/robots.txt"), "*": html("page") }));
    const f = expectFailure(await fetcher().fetch(`${s.origin}/a`, robotsOn(s.port)), "blocked_by_robots");
    expect(f.message).toContain("169.254.169.254");
    expect(s.hits("/a")).toBe(0);
  });

  it("follows a robots.txt redirect on the same host", async () => {
    const s = await serve(route({ "/robots.txt": (q, r) => redirect(301, `${s.origin}/real-robots`)(q, r), "/real-robots": text("User-agent: *\nDisallow: /no\n"), "*": html("page") }));
    expectFailure(await fetcher().fetch(`${s.origin}/no`, robotsOn(s.port)), "blocked_by_robots");
  });

  it("reports a bot challenge on robots.txt as blocked_by_site and does not request the page", async () => {
    const s = await serve(route({ "/robots.txt": reply(403, { "content-type": "text/html", "cf-mitigated": "challenge" }, "<title>Just a moment...</title>"), "*": html("page") }));
    const f = expectFailure(await fetcher().fetch(`${s.origin}/a`, robotsOn(s.port)), "blocked_by_site");
    expect(f.message).toContain("robots.txt");
    expect(s.hits("/a")).toBe(0);
  });

  it("reports a 429 on robots.txt as blocked_by_site", async () => {
    const s = await serve(route({ "/robots.txt": text("slow down", 429), "*": html("page") }));
    expectFailure(await fetcher().fetch(`${s.origin}/a`, robotsOn(s.port)), "blocked_by_site");
    expect(s.hits("/a")).toBe(0);
  });

  it("parses only the first 500 KiB of a huge robots.txt", async () => {
    const head = "User-agent: *\nDisallow: /early\n";
    const filler = `#${"x".repeat(500 * 1024 - head.length - 2)}\n`;
    const s = await serve(route({ "/robots.txt": text(`${head}${filler}Disallow: /late\n`), "*": html("page") }));
    const f = fetcher();
    expectFailure(await f.fetch(`${s.origin}/early`, robotsOn(s.port)), "blocked_by_robots");
    expect(expectOk(await f.fetch(`${s.origin}/late`, robotsOn(s.port))).body).toBe("page");
    const report = await f.robots(`${s.origin}/`, robotsOn(s.port));
    expect(report.evidence.rawBytes).toBeLessThanOrEqual(500 * 1024);
  });

  it("exposes the cached robots facts for RobotsEvidence", async () => {
    const body = ["User-agent: GPTBot", "Disallow: /", "", "User-agent: *", "Disallow: /admin", "Crawl-delay: 2", `Sitemap: https://example.com/sitemap.xml`].join("\n");
    const s = await serve(route({ "/robots.txt": text(body), "*": html("page") }));
    const f = fetcher();
    const report = await f.robots(`${s.origin}/anything`, robotsOn(s.port));
    expect(report.state).toBe("rules");
    expect(report.evidence).toMatchObject({
      url: `${s.origin}/robots.txt`,
      status: 200,
      present: true,
      blocksOurBot: false,
      disallowedAllForStar: false,
      allowsAllCrawlersOnHome: false,
      sitemapUrls: ["https://example.com/sitemap.xml"],
      crawlDelaySeconds: 2,
      rawBytes: Buffer.byteLength(body),
    });
    expect(report.evidence.aiCrawlerRules).toContainEqual({ agent: "GPTBot", blocked: true });
    expect(report.evidence.aiCrawlerRules).toContainEqual({ agent: "ClaudeBot", blocked: false });
    expect(s.hits("/robots.txt")).toBe(1);
  });

  it("reports absent, unreachable and refused robots states", async () => {
    const absent = await serve(route({ "/robots.txt": text("nope", 404) }));
    expect((await fetcher().robots(`${absent.origin}/`, robotsOn(absent.port))).state).toBe("absent");
    const down = await serve(route({ "/robots.txt": text("err", 500) }));
    const unreachable = await fetcher().robots(`${down.origin}/`, robotsOn(down.port));
    expect(unreachable).toMatchObject({ state: "unreachable", evidence: { present: false, status: 500 } });
    const refused = await fetcher().robots("http://10.0.0.1/", robotsOn(80));
    expect(refused.state).toBe("refused");
  });
});

describe("politeness: Crawl-delay and per-host spacing", () => {
  const robotsOn = (port: number, extra: Partial<FetchPolicy> = {}) => policy(port, { respectRobots: true, ...extra });

  it("honours Crawl-delay through the injected clock", async () => {
    const clock = fakeClock();
    const s = await serve(route({ "/robots.txt": text("User-agent: *\nCrawl-delay: 3\n"), "*": html("page") }));
    const f = fetcher({ now: clock.now, sleep: clock.sleep });
    expectOk(await f.fetch(`${s.origin}/one`, robotsOn(s.port, { minDelayMs: 100 })));
    expectOk(await f.fetch(`${s.origin}/two`, robotsOn(s.port, { minDelayMs: 100 })));
    expect(clock.sleeps).toEqual([3000, 3000]);
  });

  it("caps Crawl-delay at 10 seconds", async () => {
    const clock = fakeClock();
    const s = await serve(route({ "/robots.txt": text("User-agent: *\nCrawl-delay: 120\n"), "*": html("page") }));
    const f = fetcher({ now: clock.now, sleep: clock.sleep });
    expectOk(await f.fetch(`${s.origin}/one`, robotsOn(s.port, { minDelayMs: 100 })));
    expect(clock.sleeps).toEqual([10_000]);
  });

  it("never lowers the delay below minDelayMs", async () => {
    const clock = fakeClock();
    const s = await serve(route({ "/robots.txt": text("User-agent: *\nCrawl-delay: 1\n"), "*": html("page") }));
    const f = fetcher({ now: clock.now, sleep: clock.sleep });
    expectOk(await f.fetch(`${s.origin}/one`, robotsOn(s.port, { minDelayMs: 2000 })));
    expect(clock.sleeps).toEqual([2000]);
  });

  it("uses the Crawl-delay of our own group in preference to *", async () => {
    const clock = fakeClock();
    const s = await serve(route({ "/robots.txt": text("User-agent: *\nCrawl-delay: 9\n\nUser-agent: KijaSignalTestBot\nCrawl-delay: 4\n"), "*": html("page") }));
    const f = fetcher({ now: clock.now, sleep: clock.sleep });
    expectOk(await f.fetch(`${s.origin}/one`, robotsOn(s.port, { minDelayMs: 100 })));
    expect(clock.sleeps).toEqual([4000]);
  });

  it("spaces requests to the same host by minDelayMs and not requests to different hosts", async () => {
    const clock = fakeClock();
    const s = await serve(html("page"));
    const resolve: ResolveFn = async () => ["127.0.0.1"];
    const f = fetcher({ now: clock.now, sleep: clock.sleep, resolve });
    const opts = policy(s.port, { minDelayMs: 750 });
    expectOk(await f.fetch(`http://a.example.com:${s.port}/1`, opts));
    expectOk(await f.fetch(`http://b.example.com:${s.port}/1`, opts));
    expect(clock.sleeps).toEqual([]);
    expectOk(await f.fetch(`http://a.example.com:${s.port}/2`, opts));
    expectOk(await f.fetch(`http://a.example.com:${s.port}/3`, opts));
    expect(clock.sleeps).toEqual([750, 750]);
  });

  it("spaces concurrent requests to one host in sequence", async () => {
    const clock = fakeClock(false);
    const s = await serve(html("page"));
    const f = fetcher({ now: clock.now, sleep: clock.sleep });
    const opts = policy(s.port, { minDelayMs: 750 });
    const results = await Promise.all([1, 2, 3].map((i) => f.fetch(`${s.origin}/${i}`, opts)));
    results.forEach((r) => expectOk(r));
    expect([...clock.sleeps].sort((a, b) => a - b)).toEqual([750, 1500]);
  });

  it("waits before the robots-checked page request, not before the first robots.txt request", async () => {
    const clock = fakeClock();
    const s = await serve(route({ "/robots.txt": text("User-agent: *\nAllow: /\n"), "*": html("page") }));
    const f = fetcher({ now: clock.now, sleep: clock.sleep });
    expectOk(await f.fetch(`${s.origin}/p`, robotsOn(s.port, { minDelayMs: 500 })));
    expect(s.seen.map((x) => x.url)).toEqual(["/robots.txt", "/p"]);
    expect(clock.sleeps).toEqual([500]);
  });
});

describe("blocked by the site: never retried, never bypassed", () => {
  const CF_BODY = "<!DOCTYPE html><html><head><title>Just a moment...</title></head><body><script>window._cf_chl_opt={}</script></body></html>";

  it("reports a Cloudflare challenge as blocked_by_site after exactly one request", async () => {
    const s = await serve(reply(403, { "content-type": "text/html", "cf-mitigated": "challenge", server: "cloudflare" }, CF_BODY));
    const f = expectFailure(await fetcher().fetch(`${s.origin}/`, policy(s.port, { maxRedirects: 5 })), "blocked_by_site");
    expect(f.status).toBe(403);
    expect(f.headers?.["cf-mitigated"]).toBe("challenge");
    expect(f.message).toContain("Cloudflare");
    expect(f.message).toMatch(/Not retried and not bypassed/);
    expect(s.seen).toHaveLength(1);
  });

  it("never changes its user agent or retries, even after being blocked repeatedly", async () => {
    const s = await serve(reply(403, { "content-type": "text/html" }, CF_BODY));
    const f = fetcher();
    for (let i = 0; i < 3; i++) expectFailure(await f.fetch(`${s.origin}/`, policy(s.port)), "blocked_by_site");
    expect(s.seen).toHaveLength(3);
    expect(new Set(s.seen.map((x) => x.headers["user-agent"]))).toEqual(new Set([BOT_UA]));
  });

  it("reports 429 as blocked_by_site, with Retry-After in the message, after one request", async () => {
    const s = await serve(reply(429, { "content-type": "text/plain", "retry-after": "120" }, "slow down"));
    const f = expectFailure(await fetcher().fetch(`${s.origin}/`, policy(s.port)), "blocked_by_site");
    expect(f.status).toBe(429);
    expect(f.message).toContain("Retry-After: 120");
    expect(s.seen).toHaveLength(1);
  });

  it("reports 403 and 401 as blocked_by_site even without a recognisable vendor", async () => {
    for (const status of [401, 403]) {
      const s = await serve(html("<h1>Forbidden</h1>", status));
      const f = expectFailure(await fetcher().fetch(`${s.origin}/`, policy(s.port)), "blocked_by_site");
      expect(f.status).toBe(status);
      expect(s.seen).toHaveLength(1);
    }
  });

  it("reports a 403 whose body type is not accepted as blocked_by_site too", async () => {
    const s = await serve(reply(403, { "content-type": "application/octet-stream" }, "nope"));
    expectFailure(await fetcher().fetch(`${s.origin}/`, policy(s.port)), "blocked_by_site");
  });

  it("reports a 503 challenge page as blocked_by_site", async () => {
    const s = await serve(html(CF_BODY, 503));
    expectFailure(await fetcher().fetch(`${s.origin}/`, policy(s.port)), "blocked_by_site");
  });

  it("recognises other vendors on 403", async () => {
    const bodies: Array<[string, string]> = [
      ["Akamai", "<title>Access Denied</title> Reference&#32;&#35;18&#46;1 https://errors.edgesuite.net/18.1"],
      ["PerimeterX", '<div id="px-captcha"></div>'],
      ["DataDome", "<script src='https://geo.captcha-delivery.com/captcha/'></script>"],
      ["Imperva", "Request unsuccessful. Incapsula incident ID: 1-2"],
      ["Sucuri", "<title>Sucuri WebSite Firewall - Access Denied</title>"],
      ["hCaptcha", '<div class="h-captcha"></div>'],
      ["reCAPTCHA", '<div class="g-recaptcha"></div>'],
    ];
    for (const [vendor, body] of bodies) {
      const s = await serve(html(body, 403));
      const f = expectFailure(await fetcher().fetch(`${s.origin}/`, policy(s.port)), "blocked_by_site");
      expect(f.message, vendor).toContain(vendor);
    }
  });

  it("reports a challenge interstitial served with 200 as blocked_by_site", async () => {
    const s = await serve(html(CF_BODY, 200));
    const f = expectFailure(await fetcher().fetch(`${s.origin}/`, policy(s.port)), "blocked_by_site");
    expect(f.status).toBe(200);
  });

  it("does not mistake a normal page with a captcha widget for a challenge", async () => {
    const s = await serve(html('<html><title>Contact us</title><form><div class="g-recaptcha"></div></form></html>'));
    expect(expectOk(await fetcher().fetch(`${s.origin}/contact`, policy(s.port))).status).toBe(200);
  });

  it("returns 404, 410, 500 and a plain 503 as ordinary results for the crawler to judge", async () => {
    for (const status of [404, 410, 500, 502, 503]) {
      const s = await serve(html(`<h1>status ${status}</h1>`, status));
      const result = expectOk(await fetcher().fetch(`${s.origin}/x`, policy(s.port)));
      expect(result.status).toBe(status);
      expect(result.body).toContain(`status ${status}`);
      expect(s.seen).toHaveLength(1);
    }
  });

  it("refuses to run with a spoofed user agent and makes no request", async () => {
    const s = await serve(html("x"));
    const f = expectFailure(await fetcher().fetch(`${s.origin}/`, policy(s.port, { userAgent: "Mozilla/5.0 (Windows NT 10.0) Chrome/120" })), "blocked_by_policy");
    expect(f.message).toContain("KijaSignalTestBot");
    expect(s.seen).toHaveLength(0);
    // A version bump that still identifies the bot is fine.
    expectOk(await fetcher().fetch(`${s.origin}/`, policy(s.port, { userAgent: "KijaSignalTestBot/2.0 (+https://example.com/bot)" })));
    expect(s.seen[0].headers["user-agent"]).toBe("KijaSignalTestBot/2.0 (+https://example.com/bot)");
  });

  it("does not let caller headers override identity or routing headers", async () => {
    const s = await serve(html("x"));
    expectOk(await fetcher().fetch(`${s.origin}/`, policy(s.port, { headers: { Host: "evil.example", "User-Agent": "Mozilla/5.0", "Accept-Encoding": "identity", "X-Trace": "1" } })));
    const headers = s.seen[0].headers;
    expect(headers.host).toBe(`127.0.0.1:${s.port}`);
    expect(headers["user-agent"]).toBe(BOT_UA);
    expect(headers["accept-encoding"]).toBe("gzip, deflate, br");
    expect(headers["x-trace"]).toBe("1");
  });
});

describe("policy defaults and validation", () => {
  it("applies fetcher-level defaults under per-call overrides", async () => {
    const s = await serve(text("0123456789"));
    const f = fetcher({ defaultPolicy: { maxBytes: 4 } });
    expect(expectOk(await f.fetch(`${s.origin}/`, policy(s.port))).body).toBe("0123");
    expect(expectOk(await f.fetch(`${s.origin}/`, policy(s.port, { maxBytes: 6 }))).body).toBe("012345");
  });

  it("ignores undefined overrides instead of letting them erase defaults", async () => {
    const s = await serve(text("hello"));
    const result = expectOk(await fetcher().fetch(`${s.origin}/`, { ...policy(s.port), maxBytes: undefined, timeoutMs: undefined, userAgent: undefined }));
    expect(result.status).toBe(200);
    expect(s.seen[0].headers["user-agent"]).toBe(BOT_UA);
  });

  it("falls back to safe values for nonsense numbers", async () => {
    const s = await serve(text("hello"));
    const result = expectOk(await fetcher().fetch(`${s.origin}/`, policy(s.port, { maxBytes: -5, timeoutMs: Number.NaN, maxRedirects: -1, minDelayMs: Number.NaN })));
    expect(result.body).toBe("hello");
  });

  it("uses the default port allowlist when none is given", async () => {
    const f = expectFailure(await fetcher().fetch("http://example.com:8080/", { respectRobots: false }), "blocked_by_policy");
    expect(f.message).toContain("8080");
  });

  it("respects robots by default", async () => {
    const s = await serve(route({ "/robots.txt": text("User-agent: *\nDisallow: /\n"), "*": html("page") }));
    expectFailure(await fetcher().fetch(`${s.origin}/`, { allowedPorts: [s.port], minDelayMs: 0 }), "blocked_by_robots");
  });
});

describe("TLS", () => {
  function makeCert(san: string): { key: string; cert: string } | null {
    try {
      const dir = mkdtempSync(join(tmpdir(), "kija-tls-"));
      execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", join(dir, "k.pem"), "-out", join(dir, "c.pem"), "-days", "1", "-subj", "/CN=kija-test", "-addext", `subjectAltName=${san}`], {
        stdio: "ignore",
      });
      return { key: readFileSync(join(dir, "k.pem"), "utf8"), cert: readFileSync(join(dir, "c.pem"), "utf8") };
    } catch {
      return null;
    }
  }

  let selfSigned: { key: string; cert: string } | null = null;
  let forPinHost: { key: string; cert: string } | null = null;
  let forOtherHost: { key: string; cert: string } | null = null;
  beforeAll(() => {
    selfSigned = makeCert("IP:127.0.0.1");
    forPinHost = makeCert("DNS:pin.example.com");
    forOtherHost = makeCert("DNS:other.example.com");
  });

  async function serveTls(material: { key: string; cert: string }, servernames: Array<string | undefined> = []): Promise<number> {
    const server = https.createServer({ key: material.key, cert: material.cert }, (_req, res) => {
      res.writeHead(200, { "content-type": "text/html" });
      res.end("secure");
    });
    server.on("secureConnection", (socket) => servernames.push((socket as unknown as { servername?: string }).servername));
    return listen(server, "127.0.0.1", 0);
  }

  /** Trust `cert` for the duration of `run`, using the process-wide default CA store. */
  async function withTrusted<T>(cert: string, run: () => Promise<T>): Promise<T> {
    const tlsModule = await import("node:tls");
    const saved = tlsModule.getCACertificates("default");
    tlsModule.setDefaultCACertificates([...saved, cert]);
    try {
      return await run();
    } finally {
      tlsModule.setDefaultCACertificates(saved);
    }
  }

  it("verifies certificates and rejects a self-signed one", async () => {
    if (!selfSigned) return; // openssl is not available in this environment
    const port = await serveTls(selfSigned);
    const f = expectFailure(await fetcher().fetch(`https://127.0.0.1:${port}/`, policy(port)), "network_error");
    expect(f.message).toMatch(/TLS certificate verification failed/);
  });

  it("cannot be weakened through NODE_TLS_REJECT_UNAUTHORIZED", async () => {
    if (!selfSigned) return;
    const port = await serveTls(selfSigned);
    const saved = process.env.NODE_TLS_REJECT_UNAUTHORIZED;
    process.env.NODE_TLS_REJECT_UNAUTHORIZED = "0";
    try {
      expectFailure(await fetcher().fetch(`https://127.0.0.1:${port}/`, policy(port)), "network_error");
    } finally {
      if (saved === undefined) delete process.env.NODE_TLS_REJECT_UNAUTHORIZED;
      else process.env.NODE_TLS_REJECT_UNAUTHORIZED = saved;
    }
  });

  it("sends the hostname as SNI and checks the certificate against it while the socket goes to the pinned IP", async () => {
    if (!forPinHost) return;
    const servernames: Array<string | undefined> = [];
    const port = await serveTls(forPinHost, servernames);
    const resolve: ResolveFn = async () => ["127.0.0.1"];
    const result = await withTrusted(forPinHost.cert, () => fetcher({ resolve }).fetch(`https://pin.example.com:${port}/`, policy(port)));
    expect(expectOk(result).body).toBe("secure");
    expect(result.ok && result.remoteIp).toBe("127.0.0.1");
    expect(servernames).toEqual(["pin.example.com"]);
  });

  it("rejects a trusted certificate that is valid for a different hostname", async () => {
    if (!forOtherHost) return;
    const port = await serveTls(forOtherHost);
    const resolve: ResolveFn = async () => ["127.0.0.1"];
    const f = await withTrusted(forOtherHost.cert, () => fetcher({ resolve }).fetch(`https://pin.example.com:${port}/`, policy(port)));
    expect(expectFailure(f, "network_error").message).toMatch(/TLS certificate verification failed/);
  });
});

describe("construction guard for the test-only allowance", () => {
  it("throws unless VITEST is set", () => {
    const saved = process.env.VITEST;
    delete process.env.VITEST;
    try {
      expect(() => createSafeFetcher({ testOnlyAllowAddresses: ["127.0.0.1"] })).toThrow(/vitest/);
      expect(() => createSafeFetcher({ testOnlyAllowAddresses: [] })).toThrow(/vitest/);
      // The ordinary configuration needs no test hooks and must keep working outside vitest.
      expect(() => createSafeFetcher()).not.toThrow();
      expect(() => createSafeFetcher({ testOnlyAllowAddresses: undefined })).not.toThrow();
    } finally {
      if (saved === undefined) delete process.env.VITEST;
      else process.env.VITEST = saved;
    }
    expect(() => createSafeFetcher({ testOnlyAllowAddresses: ["127.0.0.1"] })).not.toThrow();
  });

  it("is refused in production even when VITEST is set", () => {
    const saved = process.env.NODE_ENV;
    (process.env as Record<string, string | undefined>).NODE_ENV = "production";
    try {
      expect(() => createSafeFetcher({ testOnlyAllowAddresses: ["127.0.0.1"] })).toThrow(/production/);
    } finally {
      (process.env as Record<string, string | undefined>).NODE_ENV = saved;
    }
  });

  it("allows only the listed address: every other private target stays blocked", async () => {
    const f = createSafeFetcher({ testOnlyAllowAddresses: ["127.0.0.1"] });
    for (const url of ["http://127.0.0.2/", "http://10.0.0.1/", "http://169.254.169.254/latest/meta-data/", "http://[::1]/", "http://192.168.0.1/", "file:///etc/passwd"]) {
      expectFailure(await f.fetch(url, policy(80)), "blocked_by_policy");
    }
  });

  it("does not leak the allowance to other fetchers", async () => {
    const s = await serve(html("x"));
    createSafeFetcher({ testOnlyAllowAddresses: ["127.0.0.1"] });
    expectFailure(await createSafeFetcher().fetch(`${s.origin}/`, policy(s.port)), "blocked_by_policy");
    expect(s.seen).toHaveLength(0);
  });
});

describe("hostile and broken servers", () => {
  it("detects a redirect loop before resolving the repeated URL again", async () => {
    const s = await serve(route({ "/a": (q, r) => redirect(302, `http://loop.example.com:${s.port}/b`)(q, r), "/b": (q, r) => redirect(302, `http://loop.example.com:${s.port}/a`)(q, r) }));
    const resolve = vi.fn<ResolveFn>(async () => ["127.0.0.1"]);
    const f = expectFailure(await fetcher({ resolve }).fetch(`http://loop.example.com:${s.port}/a`, policy(s.port)), "too_many_redirects");
    expect(f.message).toMatch(/loop/);
    expect(resolve).toHaveBeenCalledTimes(2);
  });

  it("moves to the next validated address only for connection failures, never after a request was sent", async () => {
    const first = await serve((req) => req.socket.destroy());
    const second = await serve(html("must not be reached"), { host: "127.0.0.2", port: first.port });
    const resolve: ResolveFn = async () => ["127.0.0.1", "127.0.0.2"];
    expectFailure(await fetcher({ testOnlyAllowAddresses: ["127.0.0.1", "127.0.0.2"], resolve }).fetch(`http://reset.example.com:${first.port}/`, policy(first.port)), "network_error");
    expect(first.seen).toHaveLength(1);
    expect(second.seen).toHaveLength(0);
  });

  it("fails cleanly on an IPv6 literal that cannot be reached", async () => {
    const f = await fetcher({ testOnlyAllowAddresses: ["::1"] }).fetch("http://[::1]:9/", policy(9, { timeoutMs: 2000 }));
    expect(f.ok).toBe(false);
    if (!f.ok) expect(["network_error", "timeout"]).toContain(f.reason);
  });

  it("does not let a User-Agent or header value inject extra headers", async () => {
    const s = await serve(html("x"));
    const spoofed = await fetcher().fetch(`${s.origin}/`, policy(s.port, { userAgent: "KijaSignalTestBot/1.0\r\nX-Injected: yes" }));
    expect(spoofed.ok).toBe(false);
    const viaHeader = await fetcher().fetch(`${s.origin}/`, policy(s.port, { headers: { "x-a": "b\r\nX-Injected: yes" } }));
    expect(viaHeader.ok).toBe(false);
    expect(s.seen.every((r) => r.headers["x-injected"] === undefined)).toBe(true);
  });

  it("rejects an oversized response header block", async () => {
    const s = await serve((_req, res) => {
      res.writeHead(200, { "content-type": "text/html", "x-big": "a".repeat(200_000) });
      res.end("x");
    });
    const f = expectFailure(await fetcher().fetch(`${s.origin}/`, policy(s.port)), "network_error");
    expect(f.message).toMatch(/header|overflow/i);
  });

  it("reports a connection that closes before the declared body length as network_error", async () => {
    const s = await serve((_req, res) => {
      res.writeHead(200, { "content-type": "text/plain", "content-length": "1000" });
      res.write("only a little");
      setTimeout(() => res.destroy(), 20);
    });
    expectFailure(await fetcher().fetch(`${s.origin}/`, policy(s.port)), "network_error");
  });

  it("survives a server that sends garbage instead of HTTP", async () => {
    const net = await import("node:net");
    const server = net.createServer((socket) => {
      socket.resume(); // consume the peer's EOF so the connection can fully close
      socket.end("this is not http\r\n\r\n");
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (typeof address !== "object" || address === null) throw new Error("no address");
    try {
      expectFailure(await fetcher().fetch(`http://127.0.0.1:${address.port}/`, policy(address.port)), "network_error");
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("never reuses a connection across fetches, so a pinned address cannot be carried over", async () => {
    const s = await serve(html("x"));
    const f = fetcher();
    await f.fetch(`${s.origin}/1`, policy(s.port));
    await f.fetch(`${s.origin}/2`, policy(s.port));
    const ports = new Set<number | undefined>();
    const probe = await serve((req, res) => {
      ports.add(req.socket.remotePort);
      html("x")(req, res);
    });
    await f.fetch(`${probe.origin}/1`, policy(probe.port));
    await f.fetch(`${probe.origin}/2`, policy(probe.port));
    expect(ports.size).toBe(2);
  });
});

describe("never throws for expected conditions", () => {
  it("returns a typed failure for non-string and malformed URLs", async () => {
    const f = fetcher();
    for (const bad of [undefined, null, 42, "", "not a url", "http://"]) {
      const result = await f.fetch(bad as unknown as string, policy(80));
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.reason).toBe("blocked_by_policy");
    }
  });
});

describe("rate limiters", () => {
  it("spaces requests per host with an injected clock and sleep", async () => {
    const clock = fakeClock();
    const limiter = createHostRateLimiter({ now: clock.now, sleep: clock.sleep });
    await limiter.acquire("a.example.com", 500);
    await limiter.acquire("b.example.com", 500);
    await limiter.acquire("a.example.com", 500);
    await limiter.acquire("A.EXAMPLE.COM", 500);
    expect(clock.sleeps).toEqual([500, 500]);
  });

  it("does not wait once enough time has passed", async () => {
    let t = 0;
    const sleeps: number[] = [];
    const limiter = createHostRateLimiter({ now: () => t, sleep: async (ms) => void sleeps.push(ms) });
    await limiter.acquire("h", 1000);
    t = 400;
    await limiter.acquire("h", 1000);
    t = 5000;
    await limiter.acquire("h", 1000);
    expect(sleeps).toEqual([600]);
  });

  it("raises a host delay floor, never lowers it, and caps absurd values", async () => {
    const clock = fakeClock();
    const limiter = createHostRateLimiter({ now: clock.now, sleep: clock.sleep });
    limiter.raiseDelay("h", 3000);
    limiter.raiseDelay("h", 1000);
    expect(limiter.delayFor("h", 100)).toBe(3000);
    expect(limiter.delayFor("h", 5000)).toBe(5000);
    expect(limiter.delayFor("other", 100)).toBe(100);
    limiter.raiseDelay("h", 10 ** 9);
    expect(limiter.delayFor("h", 0)).toBe(60_000);
    expect(limiter.delayFor("x", Number.NaN)).toBe(0);
    expect(limiter.delayFor("x", -10)).toBe(0);
  });

  it("limits concurrency, runs waiters in order, and releases the slot on errors", async () => {
    const limiter = createConcurrencyLimiter(2);
    let active = 0;
    let peak = 0;
    const order: number[] = [];
    const task = (id: number, fail = false) => async () => {
      active += 1;
      peak = Math.max(peak, active);
      order.push(id);
      await new Promise((r) => setTimeout(r, 20));
      active -= 1;
      if (fail) throw new Error(`task ${id} failed`);
      return id;
    };
    const results = await Promise.allSettled([limiter.run(task(1)), limiter.run(task(2, true)), limiter.run(task(3)), limiter.run(task(4)), limiter.run(task(5))]);
    expect(peak).toBe(2);
    expect(order).toEqual([1, 2, 3, 4, 5]);
    expect(results.map((r) => r.status)).toEqual(["fulfilled", "rejected", "fulfilled", "fulfilled", "fulfilled"]);
    expect(limiter.active).toBe(0);
    expect(limiter.pending).toBe(0);
  });

  it("treats a nonsense limit as 1", async () => {
    const limiter = createConcurrencyLimiter(0);
    let peak = 0;
    let active = 0;
    await Promise.all(
      [1, 2, 3].map(() =>
        limiter.run(async () => {
          active += 1;
          peak = Math.max(peak, active);
          await new Promise((r) => setTimeout(r, 5));
          active -= 1;
        }),
      ),
    );
    expect(peak).toBe(1);
  });
});
