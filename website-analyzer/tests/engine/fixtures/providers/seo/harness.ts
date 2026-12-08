import { readFileSync } from "node:fs";
import { createServer, type IncomingHttpHeaders, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { BudgetDecision, BudgetGate, ProviderContext } from "@/engine/providers/types";

/**
 * Test harness shared by the SEO, LLM and AI-visibility provider tests: a local mock HTTP server
 * (node:http on 127.0.0.1) that records every request, a fake budget gate, and fixture loading.
 * No test here ever reaches a real vendor.
 */

const here = path.dirname(fileURLToPath(import.meta.url));

export function fixture<T = unknown>(name: string): T {
  return JSON.parse(readFileSync(path.join(here, name), "utf8")) as T;
}

export type RecordedRequest = { method: string; path: string; headers: IncomingHttpHeaders; bodyText: string; json: unknown };
export type MockHandler = (req: RecordedRequest, res: ServerResponse) => void | Promise<void>;
export type MockServer = { baseUrl: string; requests: RecordedRequest[]; setHandler: (h: MockHandler) => void; close: () => Promise<void> };

export async function startMockServer(initial: MockHandler): Promise<MockServer> {
  let handler = initial;
  const requests: RecordedRequest[] = [];
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      const bodyText = Buffer.concat(chunks).toString("utf8");
      let json: unknown = null;
      try {
        json = bodyText ? JSON.parse(bodyText) : null;
      } catch {
        json = null;
      }
      const recorded: RecordedRequest = { method: req.method ?? "", path: req.url ?? "", headers: req.headers, bodyText, json };
      requests.push(recorded);
      Promise.resolve(handler(recorded, res)).catch(() => {
        if (!res.headersSent) res.writeHead(500);
        res.end();
      });
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    requests,
    setHandler: (h) => {
      handler = h;
    },
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

export function reply(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
  const text = typeof body === "string" ? body : JSON.stringify(body);
  res.writeHead(status, { "content-type": "application/json", ...headers });
  res.end(text);
}

export const delay = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

type Refusal = Extract<BudgetDecision, { ok: false }>;

export class FakeBudget implements BudgetGate {
  reserved: Array<Parameters<BudgetGate["reserve"]>[0]> = [];
  recorded: Array<Parameters<BudgetGate["record"]>[0]> = [];
  released = 0;
  constructor(public refusal?: Refusal) {}
  async reserve(args: Parameters<BudgetGate["reserve"]>[0]): Promise<BudgetDecision> {
    this.reserved.push(args);
    if (this.refusal) return this.refusal;
    return {
      ok: true,
      release: () => {
        this.released += 1;
      },
    };
  }
  async record(args: Parameters<BudgetGate["record"]>[0]): Promise<void> {
    this.recorded.push(args);
  }
}

export const NOW = "2026-12-07T12:00:00.000Z";

export function makeCtx(budget: FakeBudget = new FakeBudget(), signal: AbortSignal = new AbortController().signal): { ctx: ProviderContext; budget: FakeBudget } {
  return { ctx: { signal, budget, now: () => NOW }, budget };
}

export const DAILY_CAP_REFUSAL: Refusal = { ok: false, reason: "daily_cap", message: "Daily spend cap reached." };
export const KILL_SWITCH_REFUSAL: Refusal = { ok: false, reason: "kill_switch", message: "This capability is switched off." };

/** Credentials used across the tests. They must never appear in any result. */
export const DFS_ENV = { DATAFORSEO_LOGIN: "owner@example.test", DATAFORSEO_PASSWORD: "dfs-pass-0123456789" };
export const DFS_BASIC = Buffer.from(`${DFS_ENV.DATAFORSEO_LOGIN}:${DFS_ENV.DATAFORSEO_PASSWORD}`).toString("base64");

/** Every string value anywhere in a result, joined: used to prove no credential leaked. */
export function allText(value: unknown): string {
  return JSON.stringify(value);
}
