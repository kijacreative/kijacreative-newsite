import http from "node:http";
import net from "node:net";
import type { Duplex } from "node:stream";
import type { UrlGuard, UrlVerdict } from "../net/types";

/**
 * A guarded forward proxy for the isolated browser.
 *
 * The browser is pointed at this proxy and nothing else, so every byte it sends to
 * the network, including redirects, iframes, sub-resources and DNS-rebinding
 * attempts, passes through `guard.check` first. The guard resolves the name and
 * validates the addresses; this proxy then connects with node:net directly to a
 * VALIDATED IP LITERAL. It never resolves the name again, so a hostile DNS server
 * that answers differently the second time cannot redirect the connection to an
 * internal address (the anti-rebinding property).
 *
 *  - `CONNECT host:port` (HTTPS): guard once, then a blind byte tunnel.
 *  - absolute-URI plain HTTP requests: guard once, then a single upstream request.
 *  - anything else (origin-form requests, other schemes, ports outside the
 *    allowlist) is refused. Guard failures and exceptions fail closed.
 */

export type GuardedProxyOptions = {
  guard: UrlGuard;
  /** Destination ports the browser may reach. Defaults to [80, 443]. Also handed to the guard. */
  allowedPorts?: number[];
  /** Simultaneous tunnels and plain requests. Beyond this the proxy answers 503. */
  maxConcurrentTunnels?: number;
  /** A tunnel with no traffic in either direction for this long is closed. */
  idleTimeoutMs?: number;
  /** Total bytes (both directions) one tunnel may carry before it is cut. */
  maxBytesPerTunnel?: number;
  /** How long one connection attempt to a validated address may take. */
  connectTimeoutMs?: number;
};

export type GuardedProxyStats = {
  /** Targets the guard approved. */
  allowed: number;
  /** Targets refused (guard verdict, guard failure, or a port outside the allowlist). */
  blocked: number;
  /** Unique host names (no port) that were refused, capped. */
  blockedHosts: string[];
  /** Unique host:port pairs that were refused, capped. */
  blockedTargets: string[];
};

export type GuardedProxy = {
  port: number;
  close(): Promise<void>;
  stats(): GuardedProxyStats;
};

export const DEFAULT_PROXY_PORTS = [80, 443];
const DEFAULT_MAX_TUNNELS = 128;
const DEFAULT_IDLE_MS = 30_000;
const DEFAULT_MAX_BYTES = 200 * 1024 * 1024;
const DEFAULT_CONNECT_MS = 10_000;
const MAX_ADDRESS_ATTEMPTS = 3;
const MAX_RECORDED_BLOCKS = 100;

const HOP_BY_HOP = new Set(["connection", "proxy-connection", "proxy-authorization", "proxy-authenticate", "keep-alive", "te", "trailer", "upgrade", "transfer-encoding"]);

type ParsedAuthority = { host: string; port: number };

/** Parses the `host:port` of a CONNECT line. Returns null for anything that is not exactly that. */
function parseAuthority(value: string): ParsedAuthority | null {
  const m = /^(\[[0-9a-fA-F:.]+\]|[A-Za-z0-9._~-]+):(\d{1,5})$/.exec(value);
  if (!m) return null;
  const port = Number(m[2]);
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
  const host = m[1].startsWith("[") ? m[1].slice(1, -1) : m[1];
  return { host: host.toLowerCase(), port };
}

const formatHost = (host: string) => (host.includes(":") ? `[${host}]` : host);

/** Set on every response the proxy itself produces, so a caller can tell a refusal from the origin's own answer. */
export const PROXY_REFUSAL_HEADER = "x-guarded-proxy";

function rawResponse(status: number, reason: string, body: string, extra: string[] = []): string {
  return [`HTTP/1.1 ${status} ${reason}`, "Content-Type: text/plain; charset=utf-8", `Content-Length: ${Buffer.byteLength(body)}`, "Connection: close", "X-Guarded-Proxy: refused", ...extra, "", body].join("\r\n");
}

function refuseSocket(socket: Duplex, status: number, reason: string, body: string, extra: string[] = []) {
  if (socket.destroyed) return;
  socket.end(rawResponse(status, reason, body, extra));
}

export async function startGuardedProxy(options: GuardedProxyOptions): Promise<GuardedProxy> {
  const guard = options.guard;
  const allowedPorts = options.allowedPorts ?? DEFAULT_PROXY_PORTS;
  const maxTunnels = options.maxConcurrentTunnels ?? DEFAULT_MAX_TUNNELS;
  const idleMs = options.idleTimeoutMs ?? DEFAULT_IDLE_MS;
  const maxBytes = options.maxBytesPerTunnel ?? DEFAULT_MAX_BYTES;
  const connectMs = options.connectTimeoutMs ?? DEFAULT_CONNECT_MS;

  let allowed = 0;
  let blocked = 0;
  let active = 0;
  const blockedHosts = new Set<string>();
  const blockedTargets = new Set<string>();
  const sockets = new Set<net.Socket>();

  const recordBlock = (host: string, port: number) => {
    blocked += 1;
    if (blockedHosts.size < MAX_RECORDED_BLOCKS) blockedHosts.add(host);
    if (blockedTargets.size < MAX_RECORDED_BLOCKS) blockedTargets.add(`${formatHost(host)}:${port}`);
  };

  const track = (socket: net.Socket) => {
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
    socket.on("error", () => socket.destroy());
    return socket;
  };

  /** Connects to the first reachable VALIDATED address. Never resolves a name. */
  async function connectValidated(addresses: string[], port: number, isCancelled: () => boolean): Promise<net.Socket> {
    let lastError: Error = new Error("No address to connect to");
    for (const address of addresses.slice(0, MAX_ADDRESS_ATTEMPTS)) {
      if (isCancelled()) break;
      if (net.isIP(address) === 0) {
        lastError = new Error("Validated address is not an IP literal");
        continue;
      }
      try {
        return await new Promise<net.Socket>((resolve, reject) => {
          const upstream = net.connect({ host: address, port, noDelay: true });
          const timer = setTimeout(() => {
            upstream.destroy();
            reject(new Error("Connect timed out"));
          }, connectMs);
          upstream.once("connect", () => {
            clearTimeout(timer);
            resolve(upstream);
          });
          // Stays attached after connect so a later socket error can never be uncaught.
          upstream.on("error", (e) => {
            clearTimeout(timer);
            upstream.destroy();
            reject(e);
          });
        });
      } catch (e) {
        lastError = e as Error;
      }
    }
    throw lastError;
  }

  /**
   * Runs the one guard check for a target. Returns the validated addresses, or the status to
   * refuse with. A policy refusal (or a guard failure) is a counted block; a name that does not
   * resolve is a 502 and is not a policy event.
   */
  async function admit(host: string, port: number, url: string): Promise<{ addresses: string[] } | { refuse: 403 | 502 }> {
    let verdict: UrlVerdict;
    try {
      verdict = await guard.check(url, { allowedPorts });
    } catch {
      recordBlock(host, port); // fail closed: a broken guard must never open the door
      return { refuse: 403 };
    }
    if (!verdict.ok && verdict.reason === "dns_error") return { refuse: 502 };
    if (!verdict.ok || verdict.addresses.length === 0) {
      recordBlock(host, port);
      return { refuse: 403 };
    }
    allowed += 1;
    return { addresses: verdict.addresses };
  }

  /** Common lifecycle for one admitted connection: concurrency slot, byte cap and teardown. */
  function openSlot(): (() => void) | null {
    if (active >= maxTunnels) return null;
    active += 1;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      active -= 1;
    };
  }

  function relay(client: net.Socket, upstream: net.Socket, release: () => void, initial?: Buffer) {
    track(upstream);
    let bytes = 0;
    let closed = false;
    const teardown = () => {
      if (closed) return;
      closed = true;
      release();
      client.destroy();
      upstream.destroy();
    };
    const forward = (from: net.Socket, to: net.Socket) => {
      from.on("data", (chunk: Buffer) => {
        bytes += chunk.length;
        if (bytes > maxBytes) {
          teardown();
          return;
        }
        if (!to.write(chunk)) {
          from.pause();
          to.once("drain", () => from.resume());
        }
      });
      from.on("end", () => to.end());
    };
    client.setTimeout(idleMs);
    upstream.setTimeout(idleMs);
    client.on("timeout", teardown);
    upstream.on("timeout", teardown);
    client.on("close", teardown);
    upstream.on("close", teardown);
    client.on("error", teardown);
    upstream.on("error", teardown);
    forward(client, upstream);
    forward(upstream, client);
    if (initial && initial.length > 0) {
      bytes += initial.length;
      upstream.write(initial);
    }
  }

  async function onConnect(req: http.IncomingMessage, clientSocket: Duplex, head: Buffer) {
    const client = clientSocket as net.Socket;
    track(client);
    const target = parseAuthority(req.url ?? "");
    if (!target) return refuseSocket(client, 400, "Bad Request", "CONNECT requires host:port");
    if (!allowedPorts.includes(target.port)) {
      recordBlock(target.host, target.port);
      return refuseSocket(client, 403, "Forbidden", "Port not allowed by egress policy");
    }
    const release = openSlot();
    if (!release) return refuseSocket(client, 503, "Service Unavailable", "Too many concurrent tunnels", ["Retry-After: 1"]);
    let cancelled = false;
    client.once("close", () => (cancelled = true));
    try {
      const scheme = target.port === 80 ? "http" : "https";
      const admitted = await admit(target.host, target.port, `${scheme}://${formatHost(target.host)}:${target.port}/`);
      if ("refuse" in admitted) {
        release();
        return admitted.refuse === 403 ? refuseSocket(client, 403, "Forbidden", "Blocked by egress policy") : refuseSocket(client, 502, "Bad Gateway", "The host name could not be resolved");
      }
      let upstream: net.Socket;
      try {
        upstream = await connectValidated(admitted.addresses, target.port, () => cancelled);
      } catch {
        release();
        return refuseSocket(client, 502, "Bad Gateway", "Could not reach the destination");
      }
      if (cancelled || client.destroyed) {
        release();
        upstream.destroy();
        return;
      }
      client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      relay(client, upstream, release, head);
    } catch {
      release();
      refuseSocket(client, 500, "Internal Server Error", "Proxy error");
    }
  }

  async function onRequest(req: http.IncomingMessage, res: http.ServerResponse) {
    const refuse = (status: number, reason: string, body: string, extra: Record<string, string> = {}) => {
      if (res.headersSent) return res.destroy();
      res.writeHead(status, reason, { "Content-Type": "text/plain; charset=utf-8", "Content-Length": Buffer.byteLength(body), Connection: "close", "X-Guarded-Proxy": "refused", ...extra });
      res.end(body);
    };
    const raw = req.url ?? "";
    if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(raw)) {
      req.resume();
      return refuse(405, "Method Not Allowed", "This is a forward proxy. Only CONNECT and absolute-URI requests are accepted.", { Allow: "CONNECT" });
    }
    let url: URL;
    try {
      url = new URL(raw);
    } catch {
      req.resume();
      return refuse(400, "Bad Request", "Malformed request target");
    }
    if (url.protocol !== "http:") {
      req.resume();
      return refuse(403, "Forbidden", "Only http absolute-URI requests and CONNECT are accepted");
    }
    if (url.username || url.password) {
      req.resume();
      return refuse(403, "Forbidden", "Credentials in URLs are not accepted");
    }
    const host = url.hostname.replace(/^\[|\]$/g, "").toLowerCase();
    const port = url.port ? Number(url.port) : 80;
    if (!allowedPorts.includes(port)) {
      req.resume();
      recordBlock(host, port);
      return refuse(403, "Forbidden", "Port not allowed by egress policy");
    }
    const release = openSlot();
    if (!release) {
      req.resume();
      return refuse(503, "Service Unavailable", "Too many concurrent requests", { "Retry-After": "1" });
    }
    let cancelled = false;
    req.socket.once("close", () => (cancelled = true));
    try {
      const admitted = await admit(host, port, url.href);
      if ("refuse" in admitted) {
        req.resume();
        release();
        return admitted.refuse === 403 ? refuse(403, "Forbidden", "Blocked by egress policy") : refuse(502, "Bad Gateway", "The host name could not be resolved");
      }
      let upstreamSocket: net.Socket;
      try {
        upstreamSocket = await connectValidated(admitted.addresses, port, () => cancelled);
      } catch {
        req.resume();
        release();
        return refuse(502, "Bad Gateway", "Could not reach the destination");
      }
      if (cancelled) {
        upstreamSocket.destroy();
        release();
        return;
      }
      track(upstreamSocket);
      // Only what the browser sent, minus hop-by-hop headers. Host is rewritten to the validated authority.
      const headers: http.OutgoingHttpHeaders = {};
      for (const [name, value] of Object.entries(req.headers)) {
        if (!HOP_BY_HOP.has(name) && name !== "host" && value !== undefined) headers[name] = value;
      }
      headers.host = url.host;
      let bytes = 0;
      let closed = false;
      const teardown = () => {
        if (closed) return;
        closed = true;
        release();
        upstreamSocket.destroy();
        req.socket.destroy();
      };
      const count = (n: number) => {
        bytes += n;
        if (bytes > maxBytes) teardown();
      };
      const proxied = http.request({
        method: req.method,
        path: `${url.pathname}${url.search}`,
        headers,
        createConnection: () => upstreamSocket,
        timeout: idleMs,
      });
      proxied.on("timeout", teardown);
      proxied.on("error", () => {
        if (!closed && !res.headersSent) refuse(502, "Bad Gateway", "Upstream request failed");
        teardown();
      });
      proxied.on("response", (upstreamRes) => {
        const out: http.OutgoingHttpHeaders = {};
        for (const [name, value] of Object.entries(upstreamRes.headers)) {
          if (!HOP_BY_HOP.has(name) && value !== undefined) out[name] = value;
        }
        out.connection = "close"; // one validated connection per plain request; never reuse it for another target
        res.writeHead(upstreamRes.statusCode ?? 502, upstreamRes.statusMessage, out);
        upstreamRes.on("data", (chunk: Buffer) => {
          count(chunk.length);
          if (closed) return;
          if (!res.write(chunk)) {
            upstreamRes.pause();
            res.once("drain", () => upstreamRes.resume());
          }
        });
        upstreamRes.on("end", () => {
          if (!closed) res.end();
          closed = true;
          release();
          upstreamSocket.destroy();
        });
        upstreamRes.on("error", teardown);
      });
      req.on("data", (chunk: Buffer) => count(chunk.length));
      req.socket.on("close", teardown);
      req.socket.setTimeout(idleMs);
      req.socket.once("timeout", teardown);
      req.pipe(proxied);
    } catch {
      release();
      req.resume();
      refuse(500, "Internal Server Error", "Proxy error");
    }
  }

  const server = http.createServer((req, res) => {
    onRequest(req, res).catch(() => res.destroy());
  });
  server.on("connect", (req, socket, head) => {
    onConnect(req, socket, head).catch(() => socket.destroy());
  });
  server.on("upgrade", (_req, socket) => refuseSocket(socket, 405, "Method Not Allowed", "Upgrade requests are not proxied", ["Allow: CONNECT"]));
  server.on("connection", (socket) => track(socket));
  server.on("clientError", (_err, socket) => {
    if (socket.writable) socket.end("HTTP/1.1 400 Bad Request\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");
    else socket.destroy();
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject);
      resolve();
    });
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Guarded proxy failed to bind");

  return {
    port: address.port,
    stats: () => ({ allowed, blocked, blockedHosts: [...blockedHosts], blockedTargets: [...blockedTargets] }),
    close: async () => {
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
        for (const s of sockets) s.destroy();
      });
    },
  };
}
