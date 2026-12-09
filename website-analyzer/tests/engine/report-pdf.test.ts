import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { findChromium } from "@/engine/browser/launch";
import { writeReportPdf } from "@/engine/reports/pdf";

const chromium = findChromium();
const dir = mkdtempSync(path.join(tmpdir(), "report-pdf-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe.skipIf(!chromium)("report PDF", () => {
  it("renders a PDF from the page alone: no request leaves the browser and no script runs", async () => {
    const seen: string[] = [];
    const server = http.createServer((req, res) => {
      seen.push(req.url ?? "");
      res.end("x");
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = (server.address() as AddressInfo).port;
    const html = `<!doctype html><html><body><h1>Subject</h1>
      <img src="http://127.0.0.1:${port}/pixel.png"><link rel="stylesheet" href="http://127.0.0.1:${port}/x.css">
      <script src="http://127.0.0.1:${port}/x.js"></script><script>fetch("http://127.0.0.1:${port}/beacon")</script>
      <details><summary>Fold</summary><table><tr><td>inside the fold</td></tr></table></details></body></html>`;
    const file = path.join(dir, "out.pdf");
    try {
      await writeReportPdf({ html, file, subject: "Subject", productName: "Test" });
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
    expect(readFileSync(file).subarray(0, 5).toString("latin1")).toBe("%PDF-");
    expect(statSync(file).size).toBeGreaterThan(1000);
    expect(seen).toEqual([]);
  }, 60_000);
});
