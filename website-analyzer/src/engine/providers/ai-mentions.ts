/**
 * Deterministic mention extraction for AI answers, plus the small text-safety helpers that the AI
 * modules share (this file has no dependencies on provider code, so it is a safe leaf).
 *
 * `extractMentions` is PURE: no network, no model, no randomness. It never reads the answer as
 * instructions; the answer text is only searched. Heuristics, all of them:
 *
 * 1. Folding. Text and names are folded the same way before matching: NFKD, combining marks removed,
 *    lower-cased, apostrophes and curly quotes deleted ("Joe's" => "joes"), "&" => " and ". Punctuation
 *    is otherwise kept so that sentence boundaries survive. Offsets are mapped back to the original text.
 * 2. Name match. A name matches when its alphanumeric tokens appear in order, separated by punctuation
 *    or spaces only (never a newline or a sentence end), with a letter/digit boundary on both ends
 *    ("Nike" does not match "Nikelodeon"; "Coca-Cola", "Coca Cola" and "CocaCola" all match). One
 *    trailing "s" is allowed because apostrophes are folded away, so "Nike's Pegasus" and "two Nikes"
 *    both count as Nike.
 * 3. Domain match. The entity's registrable domain (tldts) matches in the answer text, also inside URLs
 *    and subdomains ("www.example.com/x"), but not as part of a longer label ("notexample.com").
 * 4. Citations alone never create a mention. A domain that appears only in `citations` is a SOURCE,
 *    not a mention, and stays visible in the citation list. Citations are used for one thing: they
 *    corroborate that a common-word brand name really refers to the brand (see 5).
 * 5. Common-word brands. A single-token name that is a very short word, or is on a seed list of
 *    everyday words that are also brands (apple, target, square, gap, ...), counts only when it is
 *    capitalised AND (not the first word of its sentence, or emphasised/quoted, or leading a list
 *    item), unless the entity's domain also appears in the text or in the citations. "an apple a day"
 *    is not Apple; "I prefer Apple laptops" is.
 * 6. Position. 1-based order of first appearance among the entities that were mentioned.
 * 7. Recommended. An entity is `recommended` when at least one occurrence sits in the first three
 *    items of a list (bulleted or numbered), or within 120 characters of a positive cue in the same
 *    sentence ("recommend", "best", "top pick/choice", "go-to", "worth", "great/excellent/solid choice",
 *    "consider", "our pick"), AND no negative cue is attributed to it. Negative cues: "avoid", "not
 *    recommended" and its negations, "not worth", "worse than", "steer clear", "stay away", "poor/bad
 *    choice", "not a good", "not the best". Any negative attribution makes `recommended` false
 *    (conservative: we do not claim a recommendation when there is a sign of the opposite).
 * 8. Cue attribution. A cue belongs to the NEAREST entity occurrence in its sentence within 120
 *    characters ("Brooks is the best but avoid Hoka" gives Brooks the cue "best" and Hoka "avoid").
 *    "worse than" belongs to the entity BEFORE it ("Hoka is worse than Brooks" is negative for Hoka).
 *    A positive cue that overlaps a negative cue ("not recommended") is discarded, and a cue inside an
 *    entity's own name ("Best Buy") is ignored.
 * 9. `accurate` is always null. Verifying a claim is a separate human or evidence step; it is never guessed.
 *
 * Limits: sentence splitting is simple (a full stop followed by a space ends a sentence, so "Dr. Smith"
 * splits), the cue lists are English only, and recommendation context is a signal, not a judgement.
 */
import { getDomain, getHostname } from "tldts";
import type { AiAnswer } from "../core/evidence-kinds";
import { sanitizeText } from "../crawl/sanitize";

export const ANSWER_TEXT_MAX_CHARS = 6000;

/* ------------------------------ text safety helpers ------------------------------ */

/** Invisible, zero-width, bidi, Hangul-filler and Unicode tag characters. Written as escapes on purpose. */
const HIDDEN_RE = /[\u00AD\u034F\u061C\u115F\u1160\u17B4\u17B5\u180B-\u180F\u200B-\u200F\u202A-\u202E\u2060-\u206F\u3164\uFEFF\uFFA0\uFFF9-\uFFFB]|[\u{E0000}-\u{E007F}]|[\u{E0100}-\u{E01EF}]/gu;
/** C0 and C1 controls other than tab and newline (line breaks are normalised before this runs). */
const CONTROL_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/g;
/** In unicode mode this matches only LONE surrogates. */
const LONE_SURROGATE_RE = /[\uD800-\uDFFF]/gu;

/** Strips control, zero-width, bidi and tag characters. Newlines and tabs survive. */
export function stripHiddenCharacters(text: string): string {
  return String(text ?? "")
    .replace(/\r\n?/g, "\n")
    .replace(/[\u2028\u2029\u0085]/g, "\n")
    .replace(HIDDEN_RE, "")
    .replace(CONTROL_RE, "")
    .replace(LONE_SURROGATE_RE, "");
}

const TRUNCATION_MARKER = " [truncated]";

/**
 * Sanitiser for third-party answer text: strips hidden characters, keeps list structure (newlines),
 * collapses runs of blank lines and caps the total length (marker included) at `maxChars`.
 * Non-string input yields an empty string, never "[object Object]".
 */
export function sanitizeAnswerText(text: unknown, maxChars: number = ANSWER_TEXT_MAX_CHARS): string {
  if (typeof text !== "string") return "";
  let t = stripHiddenCharacters(text).replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
  if (t.length > maxChars) {
    const keep = Math.max(0, maxChars - TRUNCATION_MARKER.length);
    t = t.slice(0, keep);
    const last = t.charCodeAt(t.length - 1);
    if (last >= 0xd800 && last <= 0xdbff) t = t.slice(0, -1);
    t = t.trimEnd() + TRUNCATION_MARKER;
    if (t.length > maxChars) t = t.slice(0, maxChars);
  }
  return t;
}

/**
 * http(s) URL => { url, domain (registrable, tldts), title? }. Anything else is rejected.
 * Credentials embedded in the URL are removed. The URL is never fetched.
 */
export function citationFromUrl(url: unknown, title?: unknown): { url: string; domain: string; title?: string } | null {
  if (typeof url !== "string" || url.length === 0 || url.length > 2000) return null;
  let u: URL;
  try {
    u = new URL(url.trim());
  } catch {
    return null;
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") return null;
  u.username = "";
  u.password = "";
  const host = u.hostname.toLowerCase();
  if (!host) return null;
  const domain = getDomain(host) ?? host.replace(/^www\./, "");
  const out: { url: string; domain: string; title?: string } = { url: u.toString(), domain };
  if (typeof title === "string") {
    const clean = sanitizeText(title, 300);
    if (clean) out.title = clean;
  }
  return out;
}

/* ------------------------------- mention extraction ------------------------------- */

export type MentionEntity = { name: string; domain?: string | null; isSubject: boolean };
export type MentionCitation = { url: string; domain: string; title?: string };
export type Mention = AiAnswer["mentions"][number];

const WINDOW = 120;
const WORD = "\\p{L}\\p{N}";

type Folded = { text: string; map: number[] };

function fold(original: string): Folded {
  let text = "";
  const map: number[] = [];
  let index = 0;
  for (const ch of original) {
    const at = index;
    index += ch.length;
    let f: string;
    if (ch === "'" || ch === "\u2019" || ch === "\u2018" || ch === "`" || ch === "\u00B4") f = "";
    else if (ch === "&") f = " and ";
    else f = ch.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase();
    for (let k = 0; k < f.length; k++) {
      text += f[k];
      map.push(at);
    }
  }
  return { text, map };
}

const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const AMBIGUOUS_NAME_TOKENS = new Set(
  [
    "apple", "target", "square", "gap", "orange", "shell", "mint", "oracle", "sage", "slack", "ring", "zoom", "stripe", "notion", "indeed", "box", "monday", "wise", "compass",
    "best", "fast", "top", "one", "first", "good", "prime", "edge", "point", "bold", "bright", "simple", "smart", "next", "open", "base", "core", "fresh", "green", "blue",
    "red", "gold", "north", "summit", "anchor", "bridge", "harbor", "spark", "pivot", "signal", "beacon", "atlas", "nova", "apex", "main", "local", "total", "express",
  ].map((w) => w.toLowerCase()),
);

type Prepared = {
  entity: MentionEntity;
  name: string;
  domain: string | null;
  nameRe: RegExp | null;
  domainRe: RegExp | null;
  ambiguous: boolean;
};

function registrable(domain: string | null | undefined): string | null {
  if (!domain) return null;
  const d = getDomain(domain);
  if (d) return d.toLowerCase();
  const host = getHostname(domain);
  return host ? host.toLowerCase().replace(/^www\./, "") : null;
}

function prepare(entity: MentionEntity): Prepared | null {
  const name = String(entity.name ?? "").trim().slice(0, 80);
  const domain = registrable(entity.domain);
  const tokens = fold(name).text.split(new RegExp(`[^${WORD}]+`, "u")).filter(Boolean).slice(0, 8);
  let nameRe: RegExp | null = null;
  if (tokens.length > 0 && tokens.join("").length >= 2) {
    const sep = `(?:\\.?[^${WORD}\\n.!?;]*)`;
    const spaced = tokens.map(escapeRe).join(sep);
    const variants = [spaced];
    const compact = tokens.join("");
    if (tokens.length > 1 && compact.length >= 4) variants.push(escapeRe(compact));
    nameRe = new RegExp(`(?<![${WORD}])(?:${variants.join("|")})s?(?![${WORD}])`, "gu");
  }
  let domainRe: RegExp | null = null;
  if (domain) {
    const labels = fold(domain).text.split(".").filter(Boolean).map(escapeRe);
    if (labels.length >= 2) domainRe = new RegExp(`(?<![${WORD}-])(?:[${WORD}-]+\\.)*${labels.join("\\.")}(?![${WORD}-]|\\.[${WORD}])`, "gu");
  }
  if (!nameRe && !domainRe) return null;
  const single = tokens.length === 1 ? tokens[0]! : null;
  const ambiguous = single !== null && (AMBIGUOUS_NAME_TOKENS.has(single) || single.length <= 3);
  return { entity, name, domain, nameRe, domainRe, ambiguous };
}

type Occurrence = { entity: number; start: number; end: number };
type Cue = { start: number; end: number; direction: "nearest" | "before" };

const POSITIVE_CUES: RegExp[] = [
  /\brecommend(?:s|ed|ing|ation|ations)?\b/g,
  /\bbest\b/g,
  /\btop[- ](?:pick|picks|choice|choices|rated)\b/g,
  /\bgo-to\b/g,
  /\bworth\b/g,
  /\b(?:great|excellent|solid|good|smart) choice\b/g,
  /\bconsider(?:ing)?\b/g,
  /\bour pick\b/g,
];

const NEGATION = "(?:not|never|wouldnt|dont|doesnt|isnt|arent|wasnt|cant|cannot|wont)";
const NEGATIVE_CUES: Array<{ re: RegExp; direction: Cue["direction"] }> = [
  { re: /\bavoid(?:s|ed|ing)?\b/g, direction: "nearest" },
  { re: new RegExp(`\\b${NEGATION}\\s+(?:\\w+\\s+){0,2}recommend(?:ed|ing)?\\b`, "g"), direction: "nearest" },
  { re: new RegExp(`\\b${NEGATION}\\s+(?:\\w+\\s+)?worth\\b`, "g"), direction: "nearest" },
  { re: /\bworse\s+than\b/g, direction: "before" },
  { re: /\bsteer\s+clear\b/g, direction: "nearest" },
  { re: /\bstay\s+away\b/g, direction: "nearest" },
  { re: /\b(?:poor|bad|terrible|worst)\s+(?:choice|option|pick)\b/g, direction: "nearest" },
  { re: /\bnot\s+a\s+(?:good|great)\b/g, direction: "nearest" },
  { re: /\bnot\s+the\s+best\b/g, direction: "nearest" },
];

function allMatches(re: RegExp, text: string): Array<{ start: number; end: number }> {
  const out: Array<{ start: number; end: number }> = [];
  const r = new RegExp(re.source, re.flags);
  let m: RegExpExecArray | null;
  while ((m = r.exec(text)) !== null) {
    if (m[0].length === 0) {
      r.lastIndex += 1;
      continue;
    }
    out.push({ start: m.index, end: m.index + m[0].length });
  }
  return out;
}

function sentenceBounds(text: string): Array<{ s: number; e: number }> {
  const segs: Array<{ s: number; e: number }> = [];
  let s = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (ch === "\n") {
      segs.push({ s, e: i });
      s = i + 1;
    } else if ((ch === "." || ch === "!" || ch === "?" || ch === ";") && (i + 1 === text.length || /\s/.test(text[i + 1]!))) {
      segs.push({ s, e: i + 1 });
      s = i + 1;
    }
  }
  segs.push({ s, e: text.length });
  return segs;
}

/** line index (by original offset) => list item number, 0 when the line is not inside a list. */
function listItemByLine(original: string): { lineStarts: number[]; itemOfLine: number[] } {
  const lines = original.split("\n");
  const lineStarts: number[] = [];
  const itemOfLine: number[] = [];
  let offset = 0;
  let item = 0;
  for (const line of lines) {
    lineStarts.push(offset);
    offset += line.length + 1;
    const bullet = /^\s*(?:[-*\u2022+]|\d{1,3}[.)])\s+/.test(line);
    if (bullet) {
      item += 1;
      itemOfLine.push(item);
    } else if (line.trim() === "") {
      itemOfLine.push(item); // blank lines do not end a list
    } else if (item > 0 && /^(?: {2,}|\t)/.test(line)) {
      itemOfLine.push(item); // indented continuation of the current item
    } else {
      item = 0; // ordinary text ends the list
      itemOfLine.push(0);
    }
  }
  return { lineStarts, itemOfLine };
}

function lineIndexOf(lineStarts: number[], offset: number): number {
  let lo = 0;
  let hi = lineStarts.length - 1;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (lineStarts[mid]! <= offset) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

const isUpper = (ch: string | undefined): boolean => !!ch && ch !== ch.toLowerCase() && ch === ch.toUpperCase();

/** Capitalised, and not just the first word of a sentence, unless emphasised or leading a list item. */
function looksLikeProperNoun(original: string, start: number): boolean {
  if (!isUpper(original[start])) return false;
  const lineStart = original.lastIndexOf("\n", start - 1) + 1;
  const raw = original.slice(lineStart, start);
  const emphasised = /[*_"\u201C\u2018`[]$/.test(raw);
  const prefix = raw.replace(/[\s*_"\u201C\u2018`(\[#>]+$/u, "");
  const sentenceInitial = prefix === "" || /[.!?:]$/.test(prefix);
  const listLead = /^\s*(?:[-*\u2022+]|\d{1,3}[.)]?)$/.test(prefix);
  return !sentenceInitial || emphasised || listLead;
}

export function extractMentions(args: { answerText: string; citations: MentionCitation[]; entities: Array<{ name: string; domain?: string | null; isSubject: boolean }> }): AiAnswer["mentions"] {
  const original = typeof args.answerText === "string" ? args.answerText : "";
  if (!original.trim()) return [];

  // Prepare entities, merging duplicates of the same name and domain.
  const prepared: Prepared[] = [];
  const seen = new Map<string, number>();
  for (const e of args.entities) {
    const p = prepare(e);
    if (!p) continue;
    const key = `${fold(p.name).text}|${p.domain ?? ""}`;
    const existing = seen.get(key);
    if (existing !== undefined) {
      if (e.isSubject) prepared[existing]!.entity = { ...prepared[existing]!.entity, isSubject: true };
      continue;
    }
    seen.set(key, prepared.length);
    prepared.push(p);
  }
  if (prepared.length === 0) return [];

  const folded = fold(original);
  const text = folded.text;
  const citedDomains = new Set((args.citations ?? []).map((c) => (typeof c?.domain === "string" ? c.domain.toLowerCase() : "")).filter(Boolean));

  // 1. Occurrences.
  const occurrences: Occurrence[] = [];
  prepared.forEach((p, entity) => {
    const domainHits = p.domainRe ? allMatches(p.domainRe, text) : [];
    const domainConfirmed = domainHits.length > 0 || (p.domain !== null && citedDomains.has(p.domain));
    for (const hit of domainHits) occurrences.push({ entity, ...hit });
    if (!p.nameRe) return;
    for (const hit of allMatches(p.nameRe, text)) {
      if (p.ambiguous && !domainConfirmed && !looksLikeProperNoun(original, folded.map[hit.start]!)) continue;
      occurrences.push({ entity, ...hit });
    }
  });
  if (occurrences.length === 0) return [];
  occurrences.sort((a, b) => a.start - b.start || a.end - b.end);

  const segments = sentenceBounds(text);
  const segmentOf = (pos: number): number => {
    for (let i = 0; i < segments.length; i++) if (pos >= segments[i]!.s && pos < Math.max(segments[i]!.e, segments[i]!.s + 1)) return i;
    return segments.length - 1;
  };
  const occSegment = occurrences.map((o) => segmentOf(o.start));

  // 2. Cues, with negated positives and cues inside entity names removed.
  const negatives: Cue[] = NEGATIVE_CUES.flatMap(({ re, direction }) => allMatches(re, text).map((m) => ({ ...m, direction })));
  const overlaps = (a: { start: number; end: number }, b: { start: number; end: number }) => a.start < b.end && b.start < a.end;
  const positives: Cue[] = POSITIVE_CUES.flatMap((re) => allMatches(re, text))
    .filter((m) => !negatives.some((n) => overlaps(m, n)))
    .map((m) => ({ ...m, direction: "nearest" as const }));
  const insideEntity = (c: Cue) => occurrences.some((o) => c.start >= o.start && c.end <= o.end);

  const positiveFor = new Set<number>();
  const negativeFor = new Set<number>();
  const attribute = (cue: Cue, into: Set<number>) => {
    if (insideEntity(cue)) return;
    const seg = segmentOf(cue.start);
    let best = Number.POSITIVE_INFINITY;
    let winners: number[] = [];
    occurrences.forEach((o, i) => {
      if (occSegment[i] !== seg) return;
      if (cue.direction === "before" && o.end > cue.start) return;
      const gap = o.end <= cue.start ? cue.start - o.end : o.start >= cue.end ? o.start - cue.end : 0;
      if (gap > WINDOW) return;
      if (gap < best) {
        best = gap;
        winners = [o.entity];
      } else if (gap === best) winners.push(o.entity);
    });
    for (const w of winners) into.add(w);
  };
  positives.forEach((c) => attribute(c, positiveFor));
  negatives.forEach((c) => attribute(c, negativeFor));

  // 3. List position.
  const { lineStarts, itemOfLine } = listItemByLine(original);
  const topListItem = new Set<number>();
  for (const o of occurrences) {
    const item = itemOfLine[lineIndexOf(lineStarts, folded.map[o.start]!)] ?? 0;
    if (item >= 1 && item <= 3) topListItem.add(o.entity);
  }

  // 4. Assemble, ordered by first appearance.
  const firstStart = new Map<number, number>();
  for (const o of occurrences) if (!firstStart.has(o.entity)) firstStart.set(o.entity, o.start);
  const order = [...firstStart.entries()].sort((a, b) => a[1] - b[1]).map(([entity]) => entity);
  return order.map((entity, i): Mention => {
    const p = prepared[entity]!;
    const recommended = (topListItem.has(entity) || positiveFor.has(entity)) && !negativeFor.has(entity);
    const mention: Mention = { entity: p.name, position: i + 1, recommended, accurate: null, isSubject: p.entity.isSubject };
    if (p.domain) mention.domain = p.domain;
    return mention;
  });
}
