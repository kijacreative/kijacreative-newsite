import http from "node:http";
import net from "node:net";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startGuardedProxy, type GuardedProxy, type GuardedProxyOptions } from "@/engine/browser/guarded-proxy";
import type { UrlGuard, UrlVerdict } from "@/engine/net/types";

/** A guard that allows 127.0.0.1 and blocks everything else, recording every call. */
function stubGuard(over: { handler?: (url: string, call: number) => UrlVerdict | Promise<UrlVerdict> } = {}): UrlGuard & { calls: Array<{ url: string; allowedPorts?: number[] }> } {
  const calls: Array<{ url: string; allowedPorts?: number[] }> = [];
  return {
    calls,
    async check(url, opts) {
      calls.push({ url, allowedPorts: opts?.allowedPorts });
      if (over.handler) return over.handler(url, calls.length);
      const u = new URL(url);
      if (u.hostname === "127.0.0.1") return { ok: true, url: u, addresses: ["127.0.0.1"] };
      return { ok: false, reason: "blocked_by_policy", message: `blocked ${u.hostname}` };
    },
  };
}

const okVerdict = (url: string, addresses: string[]): UrlVerdict => ({ ok: true, url: new URL(url), addresses });

type Cleanup = () => Promise<void> | void;
let cleanups: Cleanup[] = [];
afterEach(async () => {
  for (const c of cleanups.reverse()) await c();
  cleanups = [];
});

function listen(server: net.Server | http.Server): Promise<number> {
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      cleanups.push(async () => {
        if ("closeAllConnections" in server) server.closeAllConnections();
        await new Promise<void>((r) => server.close(() => r()));
      });
      resolve((server.address() as net.AddressInfo).port);
    });
  });
}

/** TCP server that echoes whatever it receives. */
async function echoServer(): Promise<{ port: number; sockets: net.Socket[] }> {
  const sockets: net.Socket[] = [];
  const server = net.createServer((s) => {
    sockets.push(s);
    s.on("error", () => undefined);
    s.pipe(s);
  });
  const port = await listen(server);
  cleanups.push(() => sockets.forEach((s) => s.destroy()));
  return { port, sockets };
}

/** TCP server that sends `bytes` bytes as soon as a client connects. */
async function firehoseServer(bytes: number): Promise<number> {
  const sockets: net.Socket[] = [];
  const server = net.createServer((s) => {
    sockets.push(s);
    s.on("error", () => undefined);
    s.write(Buffer.alloc(bytes, 97));
  });
  const port = await listen(server);
  cleanups.push(() => sockets.forEach((s) => s.destroy()));
  return port;
}

type Seen = { method?: string; url?: string; headers: http.IncomingHttpHeaders; body: string };
async function httpServer(): Promise<{ port: number; seen: Seen[] }> {
  const seen: Seen[] = [];
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      seen.push({ method: req.method, url: req.url, headers: req.headers, body: Buffer.concat(chunks).toString() });
      res.setHeader("content-type", "text/plain");
      res.setHeader("set-cookie", ["a=1", "b=2"]);
      res.end(req.method === "POST" ? `echo:${Buffer.concat(chunks).toString()}` : "hello");
    });
  });
  const port = await listen(server);
  return { port, seen };
}

async function startProxy(opts: Partial<GuardedProxyOptions> & { guard: UrlGuard }): Promise<GuardedProxy> {
  const proxy = await startGuardedProxy(opts);
  cleanups.push(() => proxy.close());
  return proxy;
}

/** Sends a raw CONNECT and resolves with the status line and the live socket. */
function connectVia(proxyPort: number, authority: string): Promise<{ status: number; socket: net.Socket; head: string }> {
  return new Promise((resolve, reject) => {
    const socket = net.connect(proxyPort, "127.0.0.1");
    cleanups.push(() => void socket.destroy());
    let buf = "";
    socket.on("error", reject);
    socket.on("data", function onData(chunk) {
      buf += chunk.toString("latin1");
      const end = buf.indexOf("\r\n\r\n");
      if (end === -1) return;
      socket.off("data", onData);
      resolve({ status: Number(/^HTTP\/1\.1 (\d{3})/.exec(buf)?.[1]), socket, head: buf.slice(end + 4) });
    });
    socket.write(`CONNECT ${authority} HTTP/1.1\r\nHost: ${authority}\r\n\r\n`);
  });
}

function readSome(socket: net.Socket, timeoutMs = 1500): Promise<string> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(""), timeoutMs);
    socket.once("data", (d) => {
      clearTimeout(timer);
      resolve(d.toString());
    });
  });
}

function rawExchange(proxyPort: number, payload: string | Buffer): Promise<string> {
  return new Promise((resolve) => {
    const socket = net.connect(proxyPort, "127.0.0.1");
    cleanups.push(() => void socket.destroy());
    let buf = "";
    socket.on("data", (d) => (buf += d.toString("latin1")));
    socket.on("close", () => resolve(buf));
    socket.on("error", () => resolve(buf));
    socket.write(payload);
    setTimeout(() => socket.end(), 300);
    setTimeout(() => socket.destroy(), 1500);
  });
}

function proxiedRequest(proxyPort: number, target: string, init: { method?: string; body?: string; headers?: http.OutgoingHttpHeaders } = {}): Promise<{ status: number; body: string; headers: http.IncomingHttpHeaders }> {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port: proxyPort, method: init.method ?? "GET", path: target, headers: { host: new URL(target).host, "proxy-connection": "keep-alive", ...init.headers } }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (c: Buffer) => chunks.push(c));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString(), headers: res.headers }));
    });
    req.on("error", reject);
    if (init.body !== undefined) req.write(init.body);
    req.end();
  });
}

const waitClosed = (socket: net.Socket, ms: number) =>
  new Promise<boolean>((resolve) => {
    if (socket.destroyed) return resolve(true);
    const timer = setTimeout(() => resolve(false), ms);
    socket.once("close", () => {
      clearTimeout(timer);
      resolve(true);
    });
  });

describe("guarded proxy: allowed flows", () => {
  it("tunnels CONNECT to an allowed target, asks the guard once and hands it the allowed ports", async () => {
    const echo = await echoServer();
    const guard = stubGuard();
    const proxy = await startProxy({ guard, allowedPorts: [echo.port] });
    const { status, socket } = await connectVia(proxy.port, `127.0.0.1:${echo.port}`);
    expect(status).toBe(200);
    socket.write("ping");
    expect(await readSome(socket)).toBe("ping");
    socket.write("pong");
    expect(await readSome(socket)).toBe("pong");
    expect(guard.calls).toHaveLength(1);
    expect(guard.calls[0].allowedPorts).toEqual([echo.port]);
    expect(guard.calls[0].url).toContain(`127.0.0.1:${echo.port}`);
    expect(proxy.stats()).toMatchObject({ allowed: 1, blocked: 0, blockedHosts: [] });
  });

  it("forwards absolute-URI HTTP requests, strips proxy hop-by-hop headers and rewrites Host to the validated authority", async () => {
    const origin = await httpServer();
    const guard = stubGuard();
    const proxy = await startProxy({ guard, allowedPorts: [origin.port] });
    const res = await proxiedRequest(proxy.port, `http://127.0.0.1:${origin.port}/hello?x=1`, { headers: { "proxy-authorization": "Basic c2VjcmV0", "x-custom": "kept" } });
    expect(res.status).toBe(200);
    expect(res.body).toBe("hello");
    expect(res.headers["set-cookie"]).toEqual(["a=1", "b=2"]);
    const seen = origin.seen[0];
    expect(seen.url).toBe("/hello?x=1");
    expect(seen.headers["x-custom"]).toBe("kept");
    expect(seen.headers["proxy-authorization"]).toBeUndefined();
    expect(seen.headers["proxy-connection"]).toBeUndefined();
    expect(seen.headers.host).toBe(`127.0.0.1:${origin.port}`);
    expect(guard.calls).toHaveLength(1);
    expect(proxy.stats().allowed).toBe(1);
  });

  it("forwards a request body", async () => {
    const origin = await httpServer();
    const proxy = await startProxy({ guard: stubGuard(), allowedPorts: [origin.port] });
    const res = await proxiedRequest(proxy.port, `http://127.0.0.1:${origin.port}/submit`, { method: "POST", body: "payload=1", headers: { "content-length": "9" } });
    expect(res.body).toBe("echo:payload=1");
    expect(origin.seen[0].body).toBe("payload=1");
  });
});

describe("guarded proxy: refusals", () => {
  it("answers 403 and counts a blocked CONNECT target without connecting", async () => {
    const guard = stubGuard();
    const proxy = await startProxy({ guard });
    const res = await connectVia(proxy.port, "10.0.0.1:443");
    expect(res.status).toBe(403);
    const stats = proxy.stats();
    expect(stats.blocked).toBe(1);
    expect(stats.allowed).toBe(0);
    expect(stats.blockedHosts).toEqual(["10.0.0.1"]);
    expect(stats.blockedTargets).toEqual(["10.0.0.1:443"]);
  });

  it("answers 403 for a blocked plain HTTP target such as the cloud metadata address", async () => {
    const proxy = await startProxy({ guard: stubGuard() });
    const res = await proxiedRequest(proxy.port, "http://169.254.169.254/latest/meta-data/");
    expect(res.status).toBe(403);
    expect(proxy.stats().blockedHosts).toContain("169.254.169.254");
  });

  it("refuses ports outside the allowlist before the guard is consulted", async () => {
    const echo = await echoServer();
    const guard = stubGuard();
    const proxy = await startProxy({ guard }); // default ports 80 and 443
    const res = await connectVia(proxy.port, `127.0.0.1:${echo.port}`);
    expect(res.status).toBe(403);
    const plain = await proxiedRequest(proxy.port, `http://127.0.0.1:${echo.port}/`);
    expect(plain.status).toBe(403);
    expect(guard.calls).toHaveLength(0);
    expect(proxy.stats().blocked).toBe(2);
    expect(proxy.stats().blockedHosts).toEqual(["127.0.0.1"]);
    expect(proxy.stats().blockedTargets).toEqual([`127.0.0.1:${echo.port}`]);
  });

  it("fails closed when the guard throws", async () => {
    const guard = stubGuard({
      handler: () => {
        throw new Error("resolver exploded");
      },
    });
    const proxy = await startProxy({ guard });
    const res = await connectVia(proxy.port, "example.test:443");
    expect(res.status).toBe(403);
    expect(proxy.stats().blocked).toBe(1);
  });

  it("answers 502, not a policy block, when the name does not resolve", async () => {
    const guard = stubGuard({ handler: () => ({ ok: false, reason: "dns_error", message: "ENOTFOUND" }) });
    const proxy = await startProxy({ guard });
    const res = await connectVia(proxy.port, "nope.example.test:443");
    expect(res.status).toBe(502);
    expect(proxy.stats().blocked).toBe(0);
  });

  it("refuses an empty address list", async () => {
    const proxy = await startProxy({ guard: stubGuard({ handler: (u) => okVerdict(u, []) }) });
    expect((await connectVia(proxy.port, "example.test:443")).status).toBe(403);
  });
});

describe("guarded proxy: anti-rebinding", () => {
  it("asks the guard once per tunnel and connects to the first validated IP, never re-resolving the name", async () => {
    const echo = await echoServer();
    // The name does not exist in DNS. If the proxy ever resolved it, the connection would fail.
    const guard = stubGuard({ handler: (url, call) => (call === 1 ? okVerdict(url, ["127.0.0.1"]) : { ok: false, reason: "blocked_by_policy", message: "rebound to 10.0.0.1" }) });
    const proxy = await startProxy({ guard, allowedPorts: [echo.port] });

    const first = await connectVia(proxy.port, `rebind.example.test:${echo.port}`);
    expect(first.status).toBe(200);
    for (const word of ["one", "two", "three"]) {
      first.socket.write(word);
      expect(await readSome(first.socket)).toBe(word);
    }
    expect(guard.calls).toHaveLength(1); // data flowed without a second check

    const second = await connectVia(proxy.port, `rebind.example.test:${echo.port}`);
    expect(second.status).toBe(403); // the rebound answer is refused
    expect(guard.calls).toHaveLength(2);
    expect(echo.sockets).toHaveLength(1); // the blocked tunnel never reached any server
  });

  it("connects only to validated addresses and falls back to the next validated one when the first is unreachable", async () => {
    const echo = await echoServer();
    // 127.0.0.2 is loopback but nothing listens there, so the first attempt is refused.
    const guard = stubGuard({ handler: (url) => okVerdict(url, ["127.0.0.2", "127.0.0.1"]) });
    const proxy = await startProxy({ guard, allowedPorts: [echo.port], connectTimeoutMs: 1000 });
    const { status, socket } = await connectVia(proxy.port, `multi.example.test:${echo.port}`);
    expect(status).toBe(200);
    socket.write("hi");
    expect(await readSome(socket)).toBe("hi");
    expect(guard.calls).toHaveLength(1);
  });

  it("answers 502 when no validated address accepts the connection", async () => {
    const guard = stubGuard({ handler: (url) => okVerdict(url, ["127.0.0.2"]) });
    const proxy = await startProxy({ guard, allowedPorts: [1], connectTimeoutMs: 500 });
    expect((await connectVia(proxy.port, "dead.example.test:1")).status).toBe(502);
  });
});

describe("guarded proxy: limits", () => {
  it("closes a tunnel that has been idle too long", async () => {
    const echo = await echoServer();
    const proxy = await startProxy({ guard: stubGuard(), allowedPorts: [echo.port], idleTimeoutMs: 150 });
    const { status, socket } = await connectVia(proxy.port, `127.0.0.1:${echo.port}`);
    expect(status).toBe(200);
    expect(await waitClosed(socket, 2000)).toBe(true);
  });

  it("keeps a busy tunnel open past the idle timeout", async () => {
    const echo = await echoServer();
    const proxy = await startProxy({ guard: stubGuard(), allowedPorts: [echo.port], idleTimeoutMs: 400 });
    const { socket } = await connectVia(proxy.port, `127.0.0.1:${echo.port}`);
    for (let i = 0; i < 4; i++) {
      await new Promise((r) => setTimeout(r, 150));
      socket.write("x");
      expect(await readSome(socket)).toBe("x");
    }
    expect(socket.destroyed).toBe(false);
  });

  it("answers 503 beyond the concurrency cap and frees the slot when a tunnel closes", async () => {
    const echo = await echoServer();
    const proxy = await startProxy({ guard: stubGuard(), allowedPorts: [echo.port], maxConcurrentTunnels: 2 });
    const a = await connectVia(proxy.port, `127.0.0.1:${echo.port}`);
    const b = await connectVia(proxy.port, `127.0.0.1:${echo.port}`);
    expect([a.status, b.status]).toEqual([200, 200]);
    const c = await connectVia(proxy.port, `127.0.0.1:${echo.port}`);
    expect(c.status).toBe(503);
    a.socket.destroy();
    await new Promise((r) => setTimeout(r, 200));
    const d = await connectVia(proxy.port, `127.0.0.1:${echo.port}`);
    expect(d.status).toBe(200);
  });

  it("cuts a tunnel that exceeds the byte cap", async () => {
    const port = await firehoseServer(50_000);
    const proxy = await startProxy({ guard: stubGuard(), allowedPorts: [port], maxBytesPerTunnel: 1000 });
    const { status, socket, head } = await connectVia(proxy.port, `127.0.0.1:${port}`);
    expect(status).toBe(200);
    let received = Buffer.byteLength(head, "latin1");
    socket.on("data", (d) => (received += d.length));
    expect(await waitClosed(socket, 2000)).toBe(true);
    expect(received).toBeLessThanOrEqual(1000);
  });

  it("cuts a plain HTTP response that exceeds the byte cap", async () => {
    const big = http.createServer((_req, res) => res.end(Buffer.alloc(200_000, 98)));
    const port = await listen(big);
    const proxy = await startProxy({ guard: stubGuard(), allowedPorts: [port], maxBytesPerTunnel: 5_000 });
    const outcome = await proxiedRequest(proxy.port, `http://127.0.0.1:${port}/`).then(
      (r) => r.body.length,
      () => -1,
    );
    expect(outcome === -1 || outcome < 200_000).toBe(true);
  });
});

describe("guarded proxy: malformed and unsupported requests", () => {
  it("rejects origin-form requests with 405", async () => {
    const proxy = await startProxy({ guard: stubGuard() });
    const out = await rawExchange(proxy.port, "GET /admin HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n");
    expect(out).toMatch(/^HTTP\/1\.1 405/);
  });

  it("rejects a CONNECT without a valid host:port with 400", async () => {
    const proxy = await startProxy({ guard: stubGuard() });
    for (const bad of ["nothing", "host:99999", "host:0", "ho st:443", ":443", "http://x:443"]) {
      const out = await rawExchange(proxy.port, `CONNECT ${bad} HTTP/1.1\r\nHost: x\r\n\r\n`);
      expect(out, bad).toMatch(/^HTTP\/1\.1 400/);
    }
  });

  it("refuses non-http absolute URIs and credentials in URLs", async () => {
    const guard = stubGuard();
    const proxy = await startProxy({ guard });
    expect(await rawExchange(proxy.port, "GET ftp://127.0.0.1/file HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n")).toMatch(/^HTTP\/1\.1 403/);
    expect(await rawExchange(proxy.port, "GET https://127.0.0.1/ HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n")).toMatch(/^HTTP\/1\.1 403/);
    expect(await rawExchange(proxy.port, "GET http://user:pw@127.0.0.1/ HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n")).toMatch(/^HTTP\/1\.1 403/);
    expect(guard.calls).toHaveLength(0);
  });

  it("refuses protocol upgrades", async () => {
    const proxy = await startProxy({ guard: stubGuard() });
    const out = await rawExchange(proxy.port, "GET http://127.0.0.1/ws HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n");
    expect(out).toMatch(/^HTTP\/1\.1 405/);
  });

  it("survives garbage, truncated input and abrupt disconnects and keeps serving", async () => {
    const echo = await echoServer();
    const proxy = await startProxy({ guard: stubGuard(), allowedPorts: [echo.port] });
    await rawExchange(proxy.port, Buffer.from([0, 1, 2, 3, 255, 254, 13, 10, 13, 10]));
    await rawExchange(proxy.port, "CONNECT 127.0.0.1");
    await rawExchange(proxy.port, "\r\n\r\n\r\n");
    await rawExchange(proxy.port, `GET http://127.0.0.1:${echo.port}/ HTTP/1.1\r\nContent-Length: 99999999\r\n\r\nshort`);
    const abrupt = net.connect(proxy.port, "127.0.0.1");
    abrupt.on("error", () => undefined);
    abrupt.write(`CONNECT 127.0.0.1:${echo.port} HTTP/1.1\r\n\r\n`);
    abrupt.destroy();
    await new Promise((r) => setTimeout(r, 100));
    const { status, socket } = await connectVia(proxy.port, `127.0.0.1:${echo.port}`);
    expect(status).toBe(200);
    socket.write("still alive");
    expect(await readSome(socket)).toBe("still alive");
  });
});

describe("guarded proxy: lifecycle", () => {
  it("binds to loopback only on an ephemeral port and stops listening after close", async () => {
    const proxy = await startGuardedProxy({ guard: stubGuard() });
    expect(proxy.port).toBeGreaterThan(0);
    await proxy.close();
    await expect(
      new Promise((resolve, reject) => {
        const s = net.connect(proxy.port, "127.0.0.1");
        s.on("connect", () => {
          s.destroy();
          resolve(true);
        });
        s.on("error", reject);
      }),
    ).rejects.toBeDefined();
  });

  it("close() tears down open tunnels", async () => {
    const echo = await echoServer();
    const proxy = await startGuardedProxy({ guard: stubGuard(), allowedPorts: [echo.port] });
    const { socket } = await connectVia(proxy.port, `127.0.0.1:${echo.port}`);
    await proxy.close();
    expect(await waitClosed(socket, 1500)).toBe(true);
  });
});

describe("guarded proxy: stats", () => {
  beforeEach(() => undefined);
  it("de-duplicates blocked hosts and keeps counting", async () => {
    const proxy = await startProxy({ guard: stubGuard() });
    await connectVia(proxy.port, "10.0.0.1:443");
    await connectVia(proxy.port, "10.0.0.1:443");
    await connectVia(proxy.port, "10.0.0.2:443");
    const s = proxy.stats();
    expect(s.blocked).toBe(3);
    expect(s.blockedHosts.sort()).toEqual(["10.0.0.1", "10.0.0.2"]);
  });
});
