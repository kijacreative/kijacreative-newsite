import type { Device, PageSignals, RenderParity } from "../core/evidence-kinds";

/**
 * Compares what a crawler sees in the initial HTML with what a browser sees after
 * JavaScript has run. Pure: it takes two PageSignals (initial and rendered) and
 * counts. Content that exists only after JS is content a non-rendering crawler or
 * AI fetcher may never see.
 */

const normalise = (value: string | undefined): string => (value ?? "").replace(/\s+/g, " ").trim();
const changed = (a: string | undefined, b: string | undefined): boolean => normalise(a) !== normalise(b);

/** Share of the rendered words that are missing from the initial HTML, 0..1. Unusable counts give 0. */
export function contentOnlyAfterJs(initialWords: number, renderedWords: number): number {
  if (!(renderedWords > 0) || !Number.isFinite(initialWords)) return 0;
  return Math.min(1, Math.max(0, (renderedWords - Math.max(0, initialWords)) / renderedWords));
}

function structuredDataAdded(initial: PageSignals["structuredData"], rendered: PageSignals["structuredData"]): boolean {
  return rendered.blocks > initial.blocks || rendered.items.length > initial.items.length || (rendered.microdata && !initial.microdata) || (rendered.rdfa && !initial.rdfa);
}

export function compareRender(initial: PageSignals, rendered: PageSignals, device: Device): RenderParity {
  return {
    url: initial.url,
    device,
    initialWordCount: initial.wordCount,
    renderedWordCount: rendered.wordCount,
    initialH1: initial.h1s.length,
    renderedH1: rendered.h1s.length,
    initialInternalLinks: initial.links.internalCount,
    renderedInternalLinks: rendered.links.internalCount,
    initialProductGrid: initial.commerce.productGridItems,
    renderedProductGrid: rendered.commerce.productGridItems,
    contentOnlyAfterJs: contentOnlyAfterJs(initial.wordCount, rendered.wordCount),
    titleChangedByJs: changed(initial.title, rendered.title),
    metaChangedByJs: changed(initial.metaDescription, rendered.metaDescription),
    canonicalChangedByJs: changed(initial.canonical, rendered.canonical),
    structuredDataAddedByJs: structuredDataAdded(initial.structuredData, rendered.structuredData),
  };
}
