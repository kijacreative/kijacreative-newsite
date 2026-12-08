import * as cheerio from "cheerio";
import { sanitizeText } from "../crawl/sanitize";

/**
 * Answer sections: each heading on a page paired with the text that follows it, plus question and answer pairs from
 * FAQ markup. The text is untrusted website content. It is sanitized here and only ever compared and displayed as
 * text, never interpreted as an instruction.
 */

export type Section = {
  heading: string;
  level: 1 | 2 | 3 | 4 | 5 | 6;
  text: string;
  words: number;
  source: "heading" | "details" | "faq_markup";
  /** False for markup whose text never appears on the page. Hidden answers earn no credit. */
  visible: boolean;
};

export type PageText = { url: string; pageType: string; sections: Section[]; /** Lowercased visible text, capped. */ text: string };

const MAX_SECTIONS = 150;
const MAX_ANSWER_CHARS = 900;
const MAX_PAGE_CHARS = 60_000;
const BLOCK_STOP = "h1,h2,h3,h4,h5,h6";
const wordCount = (s: string) => (s.match(/[A-Za-z0-9][A-Za-z0-9'-]*/g) ?? []).length;

type JsonNode = Record<string, unknown>;
const asArray = (v: unknown): unknown[] => (Array.isArray(v) ? v : v === undefined || v === null ? [] : [v]);
const textOf = (v: unknown): string => (typeof v === "string" ? v : v && typeof v === "object" && typeof (v as JsonNode).text === "string" ? ((v as JsonNode).text as string) : "");

function collectFaq(node: unknown, out: Array<{ q: string; a: string }>, depth = 0): void {
  if (!node || typeof node !== "object" || depth > 6) return;
  if (Array.isArray(node)) return node.slice(0, 200).forEach((n) => collectFaq(n, out, depth + 1));
  const o = node as JsonNode;
  const types = asArray(o["@type"]).map((t) => String(t).toLowerCase());
  if (types.includes("question")) {
    const q = textOf(o.name);
    const a = textOf(asArray(o.acceptedAnswer)[0]);
    if (q && a) out.push({ q, a });
  }
  for (const k of ["@graph", "mainEntity", "hasPart"]) collectFaq(o[k], out, depth + 1);
}

const htmlToText = (s: string) => cheerio.load(`<div>${s}</div>`)("div").text();

export function extractSections(html: string): { sections: Section[]; text: string } {
  const $ = cheerio.load(html);
  const faqPairs: Array<{ q: string; a: string }> = [];
  $('script[type="application/ld+json"]').each((_i, el) => {
    try {
      collectFaq(JSON.parse($(el).contents().text()), faqPairs);
    } catch {
      /* invalid JSON-LD is reported by the structured data rule, not here */
    }
  });
  $("script,style,noscript,template,svg,iframe,nav,footer,[aria-hidden='true'],[hidden]").remove();

  const root = $("main,[role='main'],article").first().length ? $("main,[role='main'],article").first() : $("body");
  const fullText = sanitizeText(root.text() || $("body").text(), MAX_PAGE_CHARS);
  const sections: Section[] = [];

  root.find("h1,h2,h3,h4,h5,h6").each((_i, el) => {
    if (sections.length >= MAX_SECTIONS) return false;
    const h = $(el);
    const heading = sanitizeText(h.text(), 200);
    if (!heading) return;
    let body = h.nextUntil(BLOCK_STOP).text();
    // Accordions often wrap the heading in a button or a div, and the answer is the next block after the wrapper.
    for (let up = h.parent(), n = 0; !body.trim() && n < 3 && up.length && !/^(main|body|article|html)$/i.test(up.prop("tagName") ?? ""); up = up.parent(), n += 1) {
      body = up.nextUntil(BLOCK_STOP).first().text();
    }
    const text = sanitizeText(body, MAX_ANSWER_CHARS);
    sections.push({ heading, level: Number(el.tagName.slice(1)) as Section["level"], text, words: wordCount(text), source: "heading", visible: true });
  });

  root.find("details").each((_i, el) => {
    if (sections.length >= MAX_SECTIONS) return false;
    const d = $(el);
    const heading = sanitizeText(d.children("summary").first().text(), 200);
    if (!heading) return;
    const text = sanitizeText(d.clone().children("summary").remove().end().text(), MAX_ANSWER_CHARS);
    sections.push({ heading, level: 4, text, words: wordCount(text), source: "details", visible: true });
  });

  const lower = fullText.toLowerCase();
  for (const { q, a } of faqPairs.slice(0, 60)) {
    const heading = sanitizeText(htmlToText(q), 200);
    const text = sanitizeText(htmlToText(a), MAX_ANSWER_CHARS);
    // A FAQ answer counts only if its words are really on the page for a visitor.
    const probe = text.slice(0, 40).toLowerCase();
    const visible = probe.length >= 12 ? lower.includes(probe) : lower.includes(heading.toLowerCase());
    sections.push({ heading, level: 4, text, words: wordCount(text), source: "faq_markup", visible });
  }
  return { sections, text: lower };
}

export function pageTextFrom(url: string, pageType: string, html: string): PageText {
  const { sections, text } = extractSections(html);
  return { url, pageType, sections, text };
}
