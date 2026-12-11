/**
 * Renders a saved report to one self-contained HTML file: fonts, styles and (downscaled) screenshots
 * are inlined, so the file can be opened or sent on its own.
 *
 *   npx tsx scripts/export-report.tsx <report.json> [--analyses <analyses.json>] [--shots <dir>]
 *                                     [--out report.html] [--expand] [--audience client|public] [--base-url https://host]
 *                                     [--pdf report.pdf]
 *
 * The page carries a noindex tag. Internal sales material is stripped from the document before rendering, for the
 * client audience as well as the public one.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { readJson } from "./read-json";
import { dirname, join, resolve } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import sharp from "sharp";
import { ReportView, type GalleryItem } from "../src/components/report/ReportView";
import { toClient, toPublic, type ReportDocument } from "../src/engine/reports/types";
import { PRODUCT_NAME } from "../src/engine/brand";
import { writeReportPdf } from "../src/engine/reports/pdf";

const root = resolve(dirname(new URL(import.meta.url).pathname), "..");
const arg = (name: string): string | undefined => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
};
const flag = (name: string) => process.argv.includes(`--${name}`);

const read = (rel: string) => readFileSync(join(root, rel), "utf8");
const fontFile = (name: string) => `data:font/woff2;base64,${readFileSync(join(root, "src/app/(kija)/fonts", name)).toString("base64")}`;

type SlimShot = { file: string; device: "mobile" | "desktop"; fullPage: boolean; evidence: { width: number; height: number } };
type SlimGap = { capability: string; status: string; message: string };
type SlimAnalysis = { label: string; domain: string; role: "subject" | "peer"; screenshots?: SlimShot[]; gaps?: SlimGap[] };

async function buildGallery(doc: ReportDocument, analysesPath: string, shotsDir: string): Promise<{ items: GalleryItem[]; note?: string }> {
  const analyses = readJson<SlimAnalysis[]>(analysesPath);
  const wanted = new Map<string, { role: "subject" | "peer"; order: number }>();
  wanted.set(doc.subject.domain, { role: "subject", order: 0 });
  doc.competitors.filter((c) => !c.notComparableReason).forEach((c, i) => wanted.set(c.domain, { role: "peer", order: i + 1 }));
  const items: Array<GalleryItem & { order: number }> = [];
  for (const a of analyses) {
    const w = wanted.get(a.domain);
    if (!w) continue;
    // The viewport capture of the home page, phone first. A full-page capture is far too tall to compare.
    const shot = a.screenshots?.find((s) => s.device === "mobile" && !s.fullPage) ?? a.screenshots?.find((s) => !s.fullPage);
    if (!shot) continue;
    const buf = await sharp(join(shotsDir, shot.file)).resize({ width: 520, withoutEnlargement: true }).jpeg({ quality: 70, mozjpeg: true }).toBuffer();
    const meta = await sharp(buf).metadata();
    items.push({
      key: `${a.domain}-${shot.device}`,
      siteLabel: a.label,
      role: w.role,
      device: shot.device,
      src: `data:image/jpeg;base64,${buf.toString("base64")}`,
      caption: `Screenshot of the top of the ${a.label} home page on a ${shot.device === "mobile" ? "phone" : "desktop screen"}.`,
      width: meta.width ?? 520,
      height: meta.height ?? 800,
      order: w.order,
    });
  }
  const missing = [...wanted.keys()].filter((d) => !items.some((i) => i.key.startsWith(`${d}-`)));
  const labelOf = (domain: string) => (domain === doc.subject.domain ? doc.subject.name : (doc.competitors.find((c) => c.domain === domain)?.name ?? domain));
  // Say what actually stopped it, in the words the test recorded, not a guess. A site we could not test is not a finding about the site.
  const reasonFor = (domain: string): string => {
    const gaps = analyses.find((a) => a.domain === domain)?.gaps ?? [];
    const failed = gaps.find((g) => g.capability === "screenshot" && (g.status === "unavailable" || g.status === "error")) ?? gaps.find((g) => g.capability === "lighthouse" && (g.status === "unavailable" || g.status === "error"));
    return failed?.message ?? "";
  };
  const note = missing.length
    ? `${missing
        .map((d) => {
          const why = reasonFor(d);
          return `A screenshot could not be taken of ${labelOf(d)} in this run${why ? `: ${why.replace(/\.$/, "")}. That is a limit of our test environment and says nothing about the site itself` : ""}.`;
        })
        .join(" ")} Nothing is shown in its place.`
    : undefined;
  const sorted = items.sort((x, y) => x.order - y.order).map((item): GalleryItem => ({ key: item.key, siteLabel: item.siteLabel, role: item.role, device: item.device, src: item.src, caption: item.caption, width: item.width, height: item.height }));
  return { items: sorted, ...(note ? { note } : {}) };
}

async function main() {
  const reportPath = process.argv[2];
  if (!reportPath || reportPath.startsWith("--")) throw new Error("usage: export-report.tsx <report.json> [--analyses file] [--shots dir] [--out file] [--pdf file] [--base-url https://host] [--expand] [--audience client|public]");
  let doc = JSON.parse(readFileSync(reportPath, "utf8")) as ReportDocument;
  // Internal sales material never goes into a file made to be sent: client reports lose it as well as public ones.
  doc = (arg("audience") ?? "client") === "public" ? toPublic(doc) : toClient(doc);

  // A relative link dies in a file that is opened or sent on its own: make it absolute when a base is given, else drop it.
  if (doc.methodology.url.startsWith("/")) {
    const base = arg("base-url");
    doc = { ...doc, methodology: { ...doc.methodology, url: base ? new URL(doc.methodology.url, base).toString() : "" } };
  }

  const analysesPath = arg("analyses");
  const built = analysesPath ? await buildGallery(doc, analysesPath, arg("shots") ?? dirname(analysesPath)) : { items: [] as GalleryItem[] };
  const gallery = built.items;

  const body = renderToStaticMarkup(<ReportView doc={doc} gallery={gallery} expandAll={flag("expand")} {...(built.note ? { galleryNote: built.note } : {})} />);
  const css = [read("src/styles/kija-tokens.css"), read("src/styles/kija-viz-tokens.css"), read("src/app/(kija)/kija.css"), read("src/components/report/report.css")].join("\n");
  const fonts = `
@font-face{font-family:"League Gothic";font-weight:400;font-display:swap;src:url(${fontFile("league-gothic-latin-400-normal.woff2")}) format("woff2")}
@font-face{font-family:"Lato";font-weight:400;font-style:normal;font-display:swap;src:url(${fontFile("lato-latin-400-normal.woff2")}) format("woff2")}
@font-face{font-family:"Lato";font-weight:400;font-style:italic;font-display:swap;src:url(${fontFile("lato-latin-400-italic.woff2")}) format("woff2")}
@font-face{font-family:"Lato";font-weight:700;font-style:normal;font-display:swap;src:url(${fontFile("lato-latin-700-normal.woff2")}) format("woff2")}
@font-face{font-family:"Lato";font-weight:900;font-style:normal;font-display:swap;src:url(${fontFile("lato-latin-900-normal.woff2")}) format("woff2")}
:root{--font-display:"League Gothic";--font-body:"Lato"}`;

  const title = `${doc.subject.name}: ${doc.scope.levelLabel} | ${PRODUCT_NAME}`.replace(/[<>&"]/g, "");
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex, nofollow, noarchive"><meta name="color-scheme" content="light"><title>${title}</title><style>${fonts}\n${css}</style></head><body class="gi-body"><a class="gi-skip" href="#main">Skip to content</a>${body}</body></html>`;

  const out = arg("out") ?? "report.html";
  writeFileSync(out, html);
  console.error(`wrote ${out} (${(html.length / 1024).toFixed(0)} KB, ${gallery.length} screenshots)`);

  const pdfPath = arg("pdf");
  if (pdfPath) {
    await writeReportPdf({ html, file: pdfPath, subject: doc.subject.name, productName: PRODUCT_NAME });
    console.error(`wrote ${pdfPath}`);
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
