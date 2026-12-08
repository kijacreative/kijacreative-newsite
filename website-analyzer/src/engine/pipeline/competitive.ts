import { classifyPeer, selectPeers, type CandidateOrigin, type PeerClass, type RejectedCandidate, type ScoredCandidate } from "../competitors";
import { scoreRelevance } from "../competitors/relevance";
import { newId } from "../core/ids";
import type { SafeFetcher } from "../net";
import type { ProviderContext } from "../providers/types";
import { buildReport, type PeerInput } from "../reports/build";
import { DEFAULT_SERVICE_PACKAGES } from "../reports/packages";
import type { Notice, ReportDocument } from "../reports/types";
import type { ServicePackageConfig } from "../opportunity";
import { analyzeSite, type AnalysisDepth, type ProviderSet, type SiteAnalysis } from "./analyze-site";

/**
 * Subject plus peers, end to end: analyse every site the same way, score how comparable each
 * candidate is, choose three to five, and build the report. Candidates come from an analyst
 * (a person who researched and verified them) or, when a SERP provider is configured, from
 * discovery. Nothing here contacts any business.
 */

export type CandidateInput = {
  url: string;
  label?: string;
  /** Marks a deliberate reference to a stronger brand. Needs a justification of at least 20 characters. */
  requested?: PeerClass;
  justification?: string;
  origin?: CandidateOrigin;
  /**
   * The analyst looked at this business and decided it is not a peer, and says why (for example, it sells
   * to a different customer). It is still measured, listed as considered and not used, and never compared.
   */
  exclude?: string;
  /** Where the candidate was found and verified. At least one source is expected. */
  sources: Array<{ url: string; title?: string; retrievedAt: string; kind: string }>;
};

export type CompetitiveInput = {
  subjectUrl: string;
  subjectLabel?: string;
  candidates: CandidateInput[];
  fetcher: SafeFetcher;
  providers?: ProviderSet;
  providerContext: ProviderContext;
  depth?: AnalysisDepth;
  packages?: ServicePackageConfig[];
  methodologyUrl?: string;
  audience?: ReportDocument["audience"];
  notices?: Notice[];
  /** Called with a short plain-language status as work proceeds. */
  onStatus?: (message: string) => void;
};

export type CompetitiveResult = {
  report: ReportDocument;
  subject: SiteAnalysis;
  peers: PeerInput[];
  rejected: RejectedCandidate[];
  selectionNotes: string[];
  /** Every candidate that was analysed, selected or not, so nothing measured is thrown away. */
  analyses: SiteAnalysis[];
};

/** A candidate together with the measurement taken of it. Saved analyses can be reassembled without recrawling. */
export type AnalysedCandidate = { input: CandidateInput; analysis: SiteAnalysis };

export type AssembleInput = {
  subject: SiteAnalysis;
  candidates: AnalysedCandidate[];
  depth?: AnalysisDepth;
  packages?: ServicePackageConfig[];
  methodologyUrl?: string;
  audience?: ReportDocument["audience"];
  notices?: Notice[];
  now: string;
  onStatus?: (message: string) => void;
};

/**
 * Chooses the peers and builds the report from measurements already taken. Pure and deterministic: the
 * same analyses give the same report, so a stored snapshot can be re-rendered when the report improves.
 */
export function assembleCompetitive(input: AssembleInput): CompetitiveResult {
  const status = input.onStatus ?? (() => undefined);
  const depth = input.depth ?? "competitive";
  const { subject } = input;
  const analyses: SiteAnalysis[] = [];
  const scored: ScoredCandidate[] = [];
  const byDomain = new Map<string, { analysis: SiteAnalysis | null; input: CandidateInput }>();

  for (const { input: c, analysis } of input.candidates) {
    const measurable = !analysis.crawl.blocked && analysis.crawl.pageCount > 0;
    byDomain.set(analysis.businessProfile.domain, { analysis: measurable ? analysis : null, input: c });
    if (!measurable) {
      // Listed as not comparable below; nothing is guessed about a site we could not read.
      scored.push({
        profile: analysis.businessProfile,
        relevance: { total: 0, components: [], coverage: 0, lowConfidence: true, intentMeasured: false },
        classification: { class: "excluded", reason: analysis.crawl.failure?.message ?? "The site could not be read, so it cannot be compared.", needsJustification: false },
        growthScore: null,
        origin: c.origin ?? "operator",
        sources: c.sources,
      });
      continue;
    }
    analyses.push(analysis);
    const relevance = scoreRelevance(subject.businessProfile, analysis.businessProfile);
    const classification = c.exclude
      ? { class: "excluded" as const, reason: `Not used as a peer: ${c.exclude}`, needsJustification: false }
      : classifyPeer({ subject: subject.businessProfile, cand: analysis.businessProfile, relevance, intentOverlap: null, ...(c.requested ? { requested: c.requested } : {}) });
    scored.push({
      profile: analysis.businessProfile,
      relevance,
      classification,
      growthScore: analysis.score.overall,
      origin: c.origin ?? "operator",
      sources: c.sources,
      ...(c.justification ? { justification: c.justification } : {}),
    });
  }

  const selection = selectPeers(subject.businessProfile, scored, { subjectScore: subject.score.overall });
  const peers: PeerInput[] = selection.selected.map((s) => {
    const found = byDomain.get(s.profile.domain);
    return { selected: s, analysis: found?.analysis ?? null };
  });

  status("Building the report");
  const report = buildReport({
    type: "competitive",
    audience: input.audience ?? "client",
    level: depth,
    subject,
    peers,
    packages: input.packages ?? DEFAULT_SERVICE_PACKAGES,
    now: input.now,
    methodologyUrl: input.methodologyUrl ?? "/methodology",
    notices: [
      ...(input.notices ?? []),
      ...selection.notes.map((text): Notice => ({ level: "info", area: "comparison", text })),
      ...(selection.rejected.length ? [{ level: "info", area: "comparison", text: `Considered and not used as peers: ${selection.rejected.map((r) => `${r.name} (${r.reason})`).join("; ")}.` } as Notice] : []),
    ],
  });

  return { report, subject, peers, rejected: selection.rejected, selectionNotes: selection.notes, analyses: [subject, ...analyses] };
}

export async function runCompetitive(input: CompetitiveInput): Promise<CompetitiveResult> {
  const status = input.onStatus ?? (() => undefined);
  const depth = input.depth ?? "competitive";
  const common = { fetcher: input.fetcher, providers: input.providers ?? {}, providerContext: input.providerContext, depth };

  status(`Analysing ${input.subjectUrl}`);
  const subject = await analyzeSite({ ...common, siteKey: "subject", role: "subject", url: input.subjectUrl, ...(input.subjectLabel ? { label: input.subjectLabel } : {}) });

  const candidates: AnalysedCandidate[] = [];
  for (const c of input.candidates) {
    if (input.providerContext.signal.aborted) break;
    status(`Analysing candidate ${c.label ?? c.url}`);
    const analysis = await analyzeSite({ ...common, siteKey: newId("competitor"), role: "peer", url: c.url, ...(c.label ? { label: c.label } : {}) });
    candidates.push({ input: c, analysis });
  }

  return assembleCompetitive({
    subject,
    candidates,
    depth,
    ...(input.packages ? { packages: input.packages } : {}),
    ...(input.methodologyUrl ? { methodologyUrl: input.methodologyUrl } : {}),
    ...(input.audience ? { audience: input.audience } : {}),
    ...(input.notices ? { notices: input.notices } : {}),
    now: input.providerContext.now(),
    ...(input.onStatus ? { onStatus: input.onStatus } : {}),
  });
}
