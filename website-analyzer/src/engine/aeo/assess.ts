import type { AeoQuestion, PageType } from "../core/evidence-kinds";
import type { QuestionSpec } from "./questions";
import type { PageText, Section } from "./sections";

/**
 * Deterministic answer assessment. For each question it finds the best place on the site where the topic is
 * addressed and grades how directly:
 *   direct   a heading names the topic and a short answer that covers it follows
 *   partial  the topic is addressed, but under a heading that does not name it or in too few words to answer
 *   buried   the topic is only mentioned in passing in the page body, with no heading or section of its own
 *   none     the topic is not addressed on the pages crawled
 * It measures whether the site addresses the question, not whether the answer is correct. The assessor never reads
 * instructions in page text: it only counts words.
 */

/** The answer text (heading plus body) must touch this share of the topic groups. */
export const COVERAGE_THRESHOLD = 0.6;
/** A heading "names the topic" when it touches this share of the groups. The answer beneath completes the rest. */
export const HEADING_THRESHOLD = 0.5;
export const MIN_ANSWER_WORDS = 6;

const QUALITY_RANK: Record<AeoQuestion["answerQuality"], number> = { none: 0, buried: 1, partial: 2, direct: 3 };
export const rankOf = (q: AeoQuestion["answerQuality"]) => QUALITY_RANK[q];

const WORD = /[a-z0-9][a-z0-9'-]*/g;

/** Share of topic groups touched by `text`. Single terms match by prefix, phrases as text. */
export function coverage(text: string, groups: string[][]): number {
  if (!groups.length) return 0;
  const lower = text.toLowerCase();
  const words = lower.match(WORD) ?? [];
  const hit = groups.filter((g) =>
    g.some((term) => (term.includes(" ") || term.includes("-") ? lower.includes(term) : words.some((w) => w === term || (term.length >= 3 && w.startsWith(term))))),
  ).length;
  return hit / groups.length;
}

type Found = { quality: AeoQuestion["answerQuality"]; url?: string; pageType?: string; section?: Section; expected: boolean };

function bestInPage(spec: QuestionSpec, page: PageText): Found {
  const expected = (spec.expects as string[]).includes(page.pageType);
  let best: Found = { quality: "none", expected };
  const consider = (f: Found) => {
    if (QUALITY_RANK[f.quality] > QUALITY_RANK[best.quality]) best = f;
  };
  for (const s of page.sections) {
    if (!s.visible) continue;
    const headingCov = coverage(s.heading, spec.topics);
    const bodyCov = coverage(`${s.heading} ${s.text}`, spec.topics);
    if (headingCov >= HEADING_THRESHOLD && bodyCov >= COVERAGE_THRESHOLD && s.words >= MIN_ANSWER_WORDS) consider({ quality: "direct", url: page.url, pageType: page.pageType, section: s, expected });
    else if (bodyCov >= COVERAGE_THRESHOLD) consider({ quality: "partial", url: page.url, pageType: page.pageType, section: s, expected });
  }
  if (best.quality === "none" && coverage(page.text, spec.topics) >= COVERAGE_THRESHOLD) best = { quality: "buried", url: page.url, pageType: page.pageType, expected };
  return best;
}

function bestOnSite(spec: QuestionSpec, pages: PageText[]): Found {
  let best: Found = { quality: "none", expected: false };
  for (const p of pages) {
    const f = bestInPage(spec, p);
    const better =
      QUALITY_RANK[f.quality] > QUALITY_RANK[best.quality] ||
      (QUALITY_RANK[f.quality] === QUALITY_RANK[best.quality] && f.quality !== "none" && f.expected && !best.expected) ||
      (QUALITY_RANK[f.quality] === QUALITY_RANK[best.quality] && f.quality !== "none" && f.expected === best.expected && (f.url ?? "").length < (best.url ?? "").length);
    if (better) best = f;
  }
  return best;
}

const EXPECT_LABEL: Partial<Record<PageType, string>> = { policy: "policy page", faq: "FAQ", about: "About page", contact: "contact page", product: "product page", collection: "collection page", article: "guide or article", home: "home page" };

function missingFor(spec: QuestionSpec, f: Found, anyPages: boolean): string[] {
  if (f.quality === "direct") return [];
  if (!anyPages) return ["No pages could be read, so this could not be assessed."];
  const where = spec.expects.map((e) => EXPECT_LABEL[e]).filter(Boolean)[0];
  if (f.quality === "none") return [`No page addresses this question.`, ...(where ? [`There is no ${where} that covers it.`] : [])];
  if (f.quality === "buried") return ["The topic is only mentioned in passing in the page body, with no heading or section of its own."];
  const s = f.section;
  if (s && s.words < MIN_ANSWER_WORDS) return ["The section exists but is too short to answer the question."];
  return ["The answer sits under a heading that does not name the question, so it is hard to find or quote."];
}

export type Assessed = AeoQuestion & { intent: QuestionSpec["intent"] };

export function assessQuestion(spec: QuestionSpec, pages: PageText[]): Assessed {
  const f = bestOnSite(spec, pages);
  return {
    question: spec.question,
    intent: spec.intent,
    basis: spec.basis,
    answeredOnSite: f.quality === "direct" || f.quality === "partial",
    ...(f.url && f.quality !== "none" ? { answerUrl: f.url } : {}),
    answerQuality: f.quality,
    competitorAnswersBetter: null,
    missing: missingFor(spec, f, pages.length > 0),
    improvement: f.quality === "direct" ? "Keep this answer current and check it against what customers ask." : spec.improve,
  };
}

export type PeerPages = { domain: string; pages: PageText[] };

/** Marks the question when a comparable peer answers it more directly than the subject does. */
export function assessAgainstPeers(spec: QuestionSpec, subject: Assessed, peers: PeerPages[]): Assessed {
  let best: { domain: string; url?: string; rank: number } | null = null;
  for (const p of peers) {
    if (!p.pages.length) continue;
    const f = bestOnSite(spec, p.pages);
    const rank = QUALITY_RANK[f.quality];
    if (rank > QUALITY_RANK[subject.answerQuality] && (!best || rank > best.rank)) best = { domain: p.domain, url: f.url, rank };
  }
  return { ...subject, competitorAnswersBetter: best ? { domain: best.domain, ...(best.url ? { url: best.url } : {}) } : null };
}

export function assessAll(specs: QuestionSpec[], pages: PageText[], peers: PeerPages[] = []): Assessed[] {
  return specs.map((s) => assessAgainstPeers(s, assessQuestion(s, pages), peers));
}

/** Shape stored as evidence: the intent is internal, the rest is the AeoQuestion payload. */
export const toEvidencePayload = ({ intent: _intent, ...q }: Assessed): AeoQuestion => (void _intent, q);
