import { createRequire } from "node:module";
import { findChromium, shouldDisableSandbox } from "../browser/launch";

/**
 * A print copy of a self-contained report page. The page already carries its fonts, styles and screenshots, so the
 * browser is given no network and no script: it lays out what is there, with every fold opened as for print. The PDF
 * is a rendering of the HTML, never a second source of numbers.
 */
export async function writeReportPdf(opts: { html: string; file: string; subject: string; productName: string }): Promise<void> {
  const executablePath = findChromium();
  if (!executablePath) throw new Error("No Chromium binary found for the PDF. Set CHROME_PATH or install one; the HTML file was still written.");
  // Loaded by name, so no bundler pulls Playwright into app code.
  const { chromium } = createRequire(import.meta.url)("playwright-core") as typeof import("playwright-core");
  const browser = await chromium.launch({ executablePath, headless: true, args: shouldDisableSandbox() ? ["--no-sandbox"] : [] });
  try {
    const context = await browser.newContext({ javaScriptEnabled: false, viewport: { width: 1100, height: 1400 } });
    await context.route("**/*", (route) => (route.request().url().startsWith("data:") ? route.continue() : route.abort()));
    const page = await context.newPage();
    // A closed <details> would hide the tables the PDF is meant to carry.
    await page.setContent(opts.html.replace(/<details(?![^>]*\bopen\b)/g, "<details open"), { waitUntil: "load" });
    await page.emulateMedia({ media: "print" });
    const label = `${opts.subject} \u00b7 ${opts.productName}`.replace(/[<>&"]/g, "");
    await page.pdf({
      path: opts.file,
      format: "Letter",
      printBackground: true,
      margin: { top: "16mm", bottom: "18mm", left: "14mm", right: "14mm" },
      displayHeaderFooter: true,
      headerTemplate: "<span></span>",
      footerTemplate: `<div style="font:9px Lato,Arial,sans-serif;color:#555;width:100%;padding:0 14mm;display:flex;justify-content:space-between"><span>${label}</span><span>Page <span class="pageNumber"></span> of <span class="totalPages"></span></span></div>`,
    });
  } finally {
    await browser.close();
  }
}
