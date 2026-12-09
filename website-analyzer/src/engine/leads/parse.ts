import { z } from "zod";
import type { IndustryId } from "../core/evidence-kinds";

/**
 * Lead file parsing: CSV (RFC 4180), JSON and plain URL lists. Pure, bounded and tolerant.
 * Never throws on bad content: bad rows become entries in `errors` so one malformed line cannot sink an import.
 */

export const IMPORT_LIMITS = { maxBytes: 5 * 1024 * 1024, maxRows: 5000, maxFieldChars: 2000, maxColumns: 60 } as const;

export type RawLead = {
  name?: string;
  website?: string;
  city?: string;
  region?: string;
  country?: string;
  phone?: string;
  industry?: string;
  tags?: string[];
  /** Used only to check suppression. Never stored on the prospect. */
  email?: string;
  externalId?: string;
};
export type ParsedImport = { rows: Array<{ row: number; lead: RawLead }>; errors: Array<{ row: number; message: string }>; truncated: boolean };

const ALIASES: Record<keyof RawLead, string[]> = {
  name: ["name", "business", "business name", "company", "company name", "organization", "organisation", "account", "restaurant", "shop", "store"],
  website: ["website", "url", "site", "domain", "web", "web address", "homepage", "website url"],
  city: ["city", "town", "locality"],
  region: ["state", "region", "province", "state province", "state/province", "st"],
  country: ["country", "country code"],
  phone: ["phone", "telephone", "tel", "phone number", "mobile"],
  industry: ["industry", "category", "type", "vertical"],
  tags: ["tags", "labels", "tag"],
  email: ["email", "e-mail", "email address"],
  externalId: ["id", "external id", "lead id", "lcc id", "record id"],
};
const HEADER_LOOKUP = new Map<string, keyof RawLead>();
for (const [field, names] of Object.entries(ALIASES) as Array<[keyof RawLead, string[]]>) for (const n of names) HEADER_LOOKUP.set(n, field);

const stripBom = (s: string) => (s.charCodeAt(0) === 0xfeff ? s.slice(1) : s);
const normHeader = (h: string) => stripBom(h).trim().toLowerCase().replace(/[_\-.]+/g, " ").replace(/\s+/g, " ");

/** RFC 4180 tokenizer: quoted fields, doubled quotes, embedded newlines, CRLF or LF, optional BOM. */
export function parseCsvText(text: string): { records: string[][]; truncated: boolean } {
  const records: string[][] = [];
  let field = "";
  let rec: string[] = [];
  let quoted = false;
  let started = false;
  let truncated = false;
  const t = stripBom(text);
  const pushField = () => {
    rec.push(field.slice(0, IMPORT_LIMITS.maxFieldChars));
    field = "";
  };
  const pushRecord = () => {
    pushField();
    if (!(rec.length === 1 && rec[0] === "")) records.push(rec.slice(0, IMPORT_LIMITS.maxColumns));
    rec = [];
    started = false;
  };
  for (let i = 0; i < t.length; i += 1) {
    const ch = t[i];
    if (quoted) {
      if (ch === '"') {
        if (t[i + 1] === '"') {
          field += '"';
          i += 1;
        } else quoted = false;
      } else field += ch;
      continue;
    }
    if (ch === '"' && !started) {
      quoted = true;
      started = true;
    } else if (ch === ",") {
      pushField();
      started = false;
    } else if (ch === "\r") {
      if (t[i + 1] === "\n") i += 1;
      pushRecord();
    } else if (ch === "\n") pushRecord();
    else {
      field += ch;
      started = true;
    }
    if (records.length > IMPORT_LIMITS.maxRows + 1) {
      truncated = true;
      break;
    }
  }
  if (started || field !== "" || rec.length) pushRecord();
  return { records, truncated };
}

const clean = (v: unknown): string | undefined => {
  if (typeof v !== "string" && typeof v !== "number") return undefined;
  const s = String(v).replace(/[\u0000-\u001f\u007f]+/g, " ").trim();
  return s ? s.slice(0, IMPORT_LIMITS.maxFieldChars) : undefined;
};
const splitTags = (v: string | undefined) => (v ? v.split(/[;|,]/).map((x) => x.trim()).filter(Boolean).slice(0, 20) : undefined);

function toLead(get: (f: keyof RawLead) => unknown): RawLead {
  const lead: RawLead = {};
  for (const f of ["name", "website", "city", "region", "country", "phone", "industry", "email", "externalId"] as const) {
    const v = clean(get(f));
    if (v) lead[f] = v;
  }
  const rawTags = get("tags");
  const tags = Array.isArray(rawTags) ? rawTags.map(clean).filter((x): x is string => !!x).slice(0, 20) : splitTags(clean(rawTags));
  if (tags?.length) lead.tags = tags;
  return lead;
}

export function parseCsvLeads(text: string): ParsedImport {
  if (text.length > IMPORT_LIMITS.maxBytes) return { rows: [], errors: [{ row: 0, message: `File is larger than ${IMPORT_LIMITS.maxBytes / 1024 / 1024} MB.` }], truncated: false };
  const { records, truncated } = parseCsvText(text);
  if (!records.length) return { rows: [], errors: [{ row: 0, message: "The file is empty." }], truncated: false };
  const header = records[0].map(normHeader);
  const index = new Map<keyof RawLead, number>();
  header.forEach((h, i) => {
    const f = HEADER_LOOKUP.get(h);
    if (f && !index.has(f)) index.set(f, i);
  });
  if (!index.has("name") && !index.has("website")) {
    return { rows: [], errors: [{ row: 1, message: "No recognisable name or website column. Expected a header such as name, business, company, website or url." }], truncated: false };
  }
  const rows: ParsedImport["rows"] = [];
  const errors: ParsedImport["errors"] = [];
  records.slice(1, IMPORT_LIMITS.maxRows + 1).forEach((r, i) => {
    const row = i + 2; // spreadsheet row number: header is row 1
    const lead = toLead((f) => (index.has(f) ? r[index.get(f)!] : undefined));
    if (!lead.name && !lead.website) errors.push({ row, message: "Row has neither a name nor a website." });
    else rows.push({ row, lead });
  });
  return { rows, errors, truncated };
}

const JsonLead = z.record(z.string(), z.unknown());
export function parseJsonLeads(text: string): ParsedImport {
  if (text.length > IMPORT_LIMITS.maxBytes) return { rows: [], errors: [{ row: 0, message: `File is larger than ${IMPORT_LIMITS.maxBytes / 1024 / 1024} MB.` }], truncated: false };
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return { rows: [], errors: [{ row: 0, message: "The file is not valid JSON." }], truncated: false };
  }
  const list = Array.isArray(data) ? data : data && typeof data === "object" && Array.isArray((data as { leads?: unknown }).leads) ? (data as { leads: unknown[] }).leads : null;
  if (!list) return { rows: [], errors: [{ row: 0, message: "Expected an array of leads, or an object with a leads array." }], truncated: false };
  const rows: ParsedImport["rows"] = [];
  const errors: ParsedImport["errors"] = [];
  list.slice(0, IMPORT_LIMITS.maxRows).forEach((item, i) => {
    const row = i + 1;
    const p = JsonLead.safeParse(item);
    if (!p.success) return errors.push({ row, message: "Entry is not an object." });
    const o = p.data;
    const pick = (f: keyof RawLead) => {
      for (const [k, v] of Object.entries(o)) if (HEADER_LOOKUP.get(normHeader(k)) === f) return v;
      return undefined;
    };
    const lead = toLead(pick);
    if (!lead.name && !lead.website) errors.push({ row, message: "Entry has neither a name nor a website." });
    else rows.push({ row, lead });
  });
  return { rows, errors, truncated: list.length > IMPORT_LIMITS.maxRows };
}

/** One URL or domain per line. Blank lines and # comments are ignored. */
export function parseUrlList(text: string): ParsedImport {
  if (text.length > IMPORT_LIMITS.maxBytes) return { rows: [], errors: [{ row: 0, message: "Input is too large." }], truncated: false };
  const rows: ParsedImport["rows"] = [];
  const lines = text.split(/\r?\n/);
  lines.forEach((l, i) => {
    const s = l.trim();
    if (!s || s.startsWith("#")) return;
    if (rows.length < IMPORT_LIMITS.maxRows) rows.push({ row: i + 1, lead: { website: s.slice(0, IMPORT_LIMITS.maxFieldChars) } });
  });
  return { rows, errors: [], truncated: rows.length >= IMPORT_LIMITS.maxRows && lines.filter((x) => x.trim() && !x.trim().startsWith("#")).length > IMPORT_LIMITS.maxRows };
}

/** Maps a free-text industry label to a known industry id, or undefined. Never guesses. */
const INDUSTRY_IDS = ["restaurants_hospitality", "ecommerce_apparel", "fitness_wellness", "professional_services", "home_services", "automotive", "medical_dental", "retail", "manufacturing", "nonprofit", "personal_brand", "b2b", "general"] as const satisfies readonly IndustryId[];

export function industryFromLabel(label: string | undefined): IndustryId | undefined {
  if (!label) return undefined;
  const l = label.toLowerCase().trim().replace(/[\s-]+/g, "_");
  return (INDUSTRY_IDS as readonly string[]).includes(l) ? (l as IndustryId) : undefined;
}
