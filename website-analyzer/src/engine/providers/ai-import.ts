/**
 * Manual and analyst observation import. This is the path for answers that no API can produce:
 * Copilot, consumer-observed ChatGPT or Gemini sessions, an analyst's own test log, and the pilot.
 *
 * Input is a JSON array (or a JSON string of one) or CSV text. CSV columns (header row required,
 * names case-insensitive, comma or tab separated):
 *   platform, mode, prompt, promptIntent, geo, timestamp, answerText, citations, provider, repeatIndex
 * `citations` is a ';'-separated list of http(s) URLs. In JSON it may also be an array of URL strings
 * or of { url, title } objects.
 *
 * Rules, all enforced here:
 *  - `mode` must be consumer_observed, manual_import or web_search_analyst. 'api_simulated' is REJECTED
 *    so that a person cannot label a paste as an API measurement.
 *  - `timestamp` must be a valid ISO 8601 date or date-time and must not be in the future (a 5 minute
 *    allowance covers clock skew). A date-only value is read as UTC midnight and stored as a full ISO
 *    string. Values with no zone are read as UTC.
 *  - `answerText` is sanitised (control, zero-width, bidi and tag characters removed) and capped at
 *    6,000 characters. It is untrusted text: stored, never interpreted.
 *  - Citation URLs must be http(s). They are never fetched. Embedded credentials are removed.
 *  - Required: platform, mode, prompt, promptIntent, timestamp, answerText and provider (the stated
 *    source is what makes a manual observation usable as evidence). Optional: geo, citations, and
 *    repeatIndex (defaults to 0, the neutral first-run value). Nothing else is invented.
 *  - A row with any error is REPORTED in `errors`, never silently dropped and never repaired.
 *    `index` is the 0-based position among data rows (the CSV header is not counted). Whole-input
 *    problems (unreadable JSON, missing CSV columns, too many rows) are reported with index -1.
 *  - There is no `model` column and no mentions: mentions are derived later by extractMentions.
 */
import { z } from "zod";
import type { AiAnswer } from "../core/evidence-kinds";
import { ANSWER_TEXT_MAX_CHARS, citationFromUrl, sanitizeAnswerText } from "./ai-mentions";

export type ImportedAnswer = Omit<AiAnswer, "mentions">;
export type ImportError = { index: number; message: string };
export type ImportResult = { answers: ImportedAnswer[]; errors: ImportError[] };

export const IMPORT_MODES = ["consumer_observed", "manual_import", "web_search_analyst"] as const;
const PLATFORMS = ["google_ai_overview", "google_ai_mode", "chatgpt", "perplexity", "copilot", "gemini", "claude", "other"] as const;
const INTENTS = ["discovery", "comparison", "brand", "product", "local"] as const;

export const MAX_IMPORT_ROWS = 500;
export const MAX_IMPORT_CHARS = 2_000_000;
const MAX_CITATIONS_PER_ROW = 50;
const CLOCK_SKEW_MS = 5 * 60 * 1000;

const CSV_COLUMNS = ["platform", "mode", "prompt", "promptIntent", "geo", "timestamp", "answerText", "citations", "provider", "repeatIndex"] as const;
const REQUIRED_COLUMNS = ["platform", "mode", "prompt", "promptIntent", "timestamp", "answerText", "provider"] as const;

/* -------------------------------- timestamps -------------------------------- */

const ISO_RE = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,9})?)?(Z|[+-]\d{2}:?\d{2})?)?$/i;

/** Returns the normalised ISO string, or an error message. */
export function parseImportTimestamp(value: string, now: Date): { ok: true; iso: string } | { ok: false; message: string } {
  const m = ISO_RE.exec(value.trim());
  if (!m) return { ok: false, message: "timestamp must be an ISO 8601 date or date-time such as 2026-12-01 or 2026-12-01T14:30:00Z" };
  const [, y, mo, d, h, mi, s] = m;
  const probe = new Date(Date.UTC(Number(y), Number(mo) - 1, Number(d)));
  if (probe.getUTCFullYear() !== Number(y) || probe.getUTCMonth() !== Number(mo) - 1 || probe.getUTCDate() !== Number(d)) return { ok: false, message: "timestamp is not a real calendar date" };
  if ((h !== undefined && Number(h) > 23) || (mi !== undefined && Number(mi) > 59) || (s !== undefined && Number(s) > 59)) return { ok: false, message: "timestamp has an invalid time of day" };
  let text = value.trim().replace(" ", "T");
  if (h === undefined) text += "T00:00:00Z";
  else if (!/(Z|[+-]\d{2}:?\d{2})$/i.test(text)) text += "Z";
  const t = new Date(text);
  if (Number.isNaN(t.getTime())) return { ok: false, message: "timestamp could not be read as a date" };
  if (t.getTime() > now.getTime() + CLOCK_SKEW_MS) return { ok: false, message: "timestamp is in the future" };
  return { ok: true, iso: t.toISOString() };
}

/* ---------------------------------- schema ---------------------------------- */

const lower = (v: unknown): unknown => (typeof v === "string" ? v.trim().toLowerCase() : v);
const blankToUndefined = (v: unknown): unknown => (typeof v === "string" && v.trim() === "" ? undefined : v);

function buildRowSchema(now: Date) {
  return z.object({
    platform: z.preprocess(lower, z.enum(PLATFORMS, { error: () => `platform must be one of ${PLATFORMS.join(", ")}` })),
    mode: z.preprocess(
      lower,
      z.string({ error: () => "mode is required" }).superRefine((value, ctx) => {
        if (value === "api_simulated") {
          ctx.addIssue({ code: "custom", message: "mode 'api_simulated' cannot be imported: imported answers must be consumer_observed, manual_import or web_search_analyst so they cannot be mistaken for an API measurement" });
        } else if (!(IMPORT_MODES as readonly string[]).includes(value)) {
          ctx.addIssue({ code: "custom", message: `mode must be one of ${IMPORT_MODES.join(", ")}` });
        }
      }),
    ),
    prompt: z.string({ error: () => "prompt is required" }).trim().min(1, "prompt is required").max(2000, "prompt is longer than 2000 characters"),
    promptIntent: z.preprocess(lower, z.enum(INTENTS, { error: () => `promptIntent must be one of ${INTENTS.join(", ")}` })),
    geo: z.preprocess(blankToUndefined, z.string().trim().max(200, "geo is longer than 200 characters").optional()),
    timestamp: z.string({ error: () => "timestamp is required" }).superRefine((value, ctx) => {
      const r = parseImportTimestamp(value, now);
      if (!r.ok) ctx.addIssue({ code: "custom", message: r.message });
    }),
    answerText: z.string({ error: () => "answerText is required" }).refine((v) => sanitizeAnswerText(v, ANSWER_TEXT_MAX_CHARS).length > 0, "answerText is empty after sanitising"),
    citations: z.preprocess(blankToUndefined, z.union([z.string(), z.array(z.union([z.string(), z.object({ url: z.string(), title: z.string().optional() })]))]).optional()),
    provider: z.string({ error: () => "provider is required (state where the observation came from)" }).trim().min(1, "provider is required (state where the observation came from)").max(100, "provider is longer than 100 characters"),
    repeatIndex: z.preprocess(
      (v) => (typeof v === "string" ? (v.trim() === "" ? undefined : /^\d+$/.test(v.trim()) ? Number(v.trim()) : v) : v),
      z.number({ error: () => "repeatIndex must be a whole number" }).int("repeatIndex must be a whole number").min(0, "repeatIndex cannot be negative").max(10_000, "repeatIndex is too large").optional(),
    ),
  });
}

type CitationInput = string | Array<string | { url: string; title?: string }> | undefined;

function readCitations(input: CitationInput): { ok: true; citations: ImportedAnswer["citations"] } | { ok: false; message: string } {
  if (input === undefined) return { ok: true, citations: [] };
  const entries: Array<{ url: string; title?: string }> =
    typeof input === "string"
      ? input.split(";").map((u) => u.trim()).filter(Boolean).map((url) => ({ url }))
      : input.map((c) => (typeof c === "string" ? { url: c.trim() } : { url: c.url.trim(), title: c.title }));
  if (entries.length > MAX_CITATIONS_PER_ROW) return { ok: false, message: `citations has more than ${MAX_CITATIONS_PER_ROW} entries` };
  const seen = new Set<string>();
  const out: ImportedAnswer["citations"] = [];
  for (let i = 0; i < entries.length; i++) {
    const c = citationFromUrl(entries[i]!.url, entries[i]!.title);
    if (!c) return { ok: false, message: `citation ${i + 1} is not a valid http(s) URL` };
    if (seen.has(c.url)) continue;
    seen.add(c.url);
    out.push(c);
  }
  return { ok: true, citations: out };
}

/* ----------------------------------- CSV ----------------------------------- */

function parseCsv(text: string, delimiter: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i += 1;
        } else inQuotes = false;
      } else cell += ch;
    } else if (ch === '"' && cell === "") inQuotes = true;
    else if (ch === delimiter) {
      row.push(cell);
      cell = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i += 1;
      row.push(cell);
      cell = "";
      rows.push(row);
      row = [];
    } else cell += ch;
  }
  if (inQuotes) throw new Error("a quoted field is not closed");
  if (cell !== "" || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }
  return rows.filter((r) => !(r.length === 1 && r[0]!.trim() === ""));
}

/* --------------------------------- public API --------------------------------- */

const inputError = (message: string): ImportResult => ({ answers: [], errors: [{ index: -1, message }] });

/** A JSON array of rows, an object with an `answers` array, or a single row object. */
function parseJsonRows(value: unknown, now: Date): ImportResult {
  let list: unknown[];
  if (Array.isArray(value)) list = value;
  else if (typeof value === "object" && value !== null && Array.isArray((value as { answers?: unknown }).answers)) list = (value as { answers: unknown[] }).answers;
  else if (typeof value === "object" && value !== null) list = [value];
  else return inputError("The input must be a JSON array of observations or CSV text.");
  if (list.length > MAX_IMPORT_ROWS) return inputError(`The input has more than ${MAX_IMPORT_ROWS} rows.`);
  const rows = list.map((r) => (typeof r === "object" && r !== null && !Array.isArray(r) ? (r as Record<string, unknown>) : ({ __error: "row is not an object" } as Record<string, unknown>)));
  return finish(rows, now, { answers: [], errors: [] });
}

export function parseObservationImport(input: unknown | string, options: { now?: Date | string } = {}): ImportResult {
  const now = options.now === undefined ? new Date() : new Date(options.now);
  if (Number.isNaN(now.getTime())) return inputError("The reference time for the future-date check is not a valid date.");

  if (typeof input === "string") {
    const text = input.replace(/^\uFEFF/, "");
    if (text.length > MAX_IMPORT_CHARS) return inputError(`The input is larger than ${MAX_IMPORT_CHARS} characters.`);
    const trimmed = text.trim();
    if (!trimmed) return inputError("The input is empty.");
    if (trimmed.startsWith("[") || trimmed.startsWith("{")) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(trimmed);
      } catch {
        return inputError("The input looks like JSON but could not be parsed.");
      }
      return parseJsonRows(parsed, now);
    }
    const firstLine = trimmed.split(/\r?\n/, 1)[0]!;
    const delimiter = firstLine.includes("\t") && !firstLine.includes(",") ? "\t" : ",";
    let table: string[][];
    try {
      table = parseCsv(trimmed, delimiter);
    } catch (e) {
      return inputError(`The CSV could not be read: ${(e as Error).message}.`);
    }
    const header = (table[0] ?? []).map((h) => h.trim());
    const byName = new Map<string, number>();
    header.forEach((h, i) => {
      const canonical = CSV_COLUMNS.find((c) => c.toLowerCase() === h.toLowerCase());
      if (canonical && !byName.has(canonical)) byName.set(canonical, i);
    });
    const missing = REQUIRED_COLUMNS.filter((c) => !byName.has(c));
    if (missing.length) return inputError(`The CSV header is missing required column(s): ${missing.join(", ")}.`);
    const dataRows = table.slice(1);
    if (dataRows.length > MAX_IMPORT_ROWS) return inputError(`The input has more than ${MAX_IMPORT_ROWS} rows.`);
    return finish(
      dataRows.map((cells) => {
        if (cells.length !== header.length) return { __error: `expected ${header.length} cells but found ${cells.length}` } as Record<string, unknown>;
        const o: Record<string, unknown> = {};
        for (const [name, i] of byName) o[name] = cells[i];
        return o;
      }),
      now,
      { answers: [], errors: [] },
    );
  }

  return parseJsonRows(input, now);
}

function finish(rows: Array<Record<string, unknown>>, now: Date, out: ImportResult): ImportResult {
  const schema = buildRowSchema(now);
  rows.forEach((row, index) => {
    if (typeof row.__error === "string") {
      out.errors.push({ index, message: row.__error });
      return;
    }
    const parsed = schema.safeParse(row);
    if (!parsed.success) {
      const message = parsed.error.issues
        .slice(0, 6)
        .map((i) => i.message)
        .join("; ");
      out.errors.push({ index, message });
      return;
    }
    const v = parsed.data;
    const citations = readCitations(v.citations as CitationInput);
    if (!citations.ok) {
      out.errors.push({ index, message: citations.message });
      return;
    }
    const ts = parseImportTimestamp(v.timestamp, now);
    if (!ts.ok) {
      out.errors.push({ index, message: ts.message });
      return;
    }
    const answer: ImportedAnswer = {
      platform: v.platform,
      mode: v.mode as ImportedAnswer["mode"],
      provider: v.provider,
      prompt: v.prompt,
      promptIntent: v.promptIntent,
      ...(v.geo ? { geo: v.geo } : {}),
      timestamp: ts.iso,
      repeatIndex: v.repeatIndex ?? 0,
      answerText: sanitizeAnswerText(v.answerText, ANSWER_TEXT_MAX_CHARS),
      citations: citations.citations,
    };
    out.answers.push(answer);
  });
  return out;
}
