import type { DataMode } from "@/engine/core/provenance";
import type { Severity } from "@/engine/scoring/types";

/** A number is shown only if it was measured. Null is never rendered as zero. */
export const NOT_MEASURED = "Not measured";

export function scoreText(n: number | null | undefined): string {
  return n === null || n === undefined || Number.isNaN(n) ? NOT_MEASURED : String(Math.round(n));
}

export const pct = (n: number): string => `${Math.round(n * 100)}%`;

export function dateText(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return new Intl.DateTimeFormat("en-US", { year: "numeric", month: "long", day: "numeric", timeZone: "UTC" }).format(d);
}

export const MODE_LABELS: Record<DataMode, string> = {
  live: "Measured live",
  cached: "Cached result",
  demo: "Demonstration data",
  manual: "Entered by an analyst",
  estimate: "Estimate",
};

export const SEVERITY_ORDER: Record<Severity, number> = { critical: 4, high: 3, medium: 2, low: 1, info: 0 };
export const SEVERITY_LABELS: Record<Severity, string> = { critical: "Critical", high: "High", medium: "Medium", low: "Low", info: "Note" };

/** Only web links are ever rendered as links. Anything else is shown as text. */
export function safeHref(url: string | undefined): string | undefined {
  if (!url) return undefined;
  try {
    const u = new URL(url);
    return u.protocol === "https:" || u.protocol === "http:" ? u.toString() : undefined;
  } catch {
    return undefined;
  }
}

/** Index 0..8 into the sequential ramp for a 0..1 score. */
export function rampStep(score: number): number {
  const s = Math.min(1, Math.max(0, score));
  return Math.min(8, Math.floor(s * 9));
}

/** Short, spoken-friendly description for a site role in a chart. */
export const initials = (label: string): string =>
  label
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]?.toUpperCase() ?? "")
    .join("");

/** Adds a full stop unless the text already ends with one, so "Sendero Provisions Co." does not become "Co..". */
export function endSentence(text: string): string {
  const t = text.trimEnd();
  return /[.!?]$/.test(t) ? t : `${t}.`;
}
