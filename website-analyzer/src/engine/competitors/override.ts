import { isAggregator, scaleMismatch, type CandidateOrigin, type PeerClass, type ScoredCandidate } from "./peers";
import type { BusinessProfile } from "./profile";

/**
 * Staff can add, remove and replace comparison businesses. Every change is logged with who, when and why.
 * Unusual choices (an aspirational reference, a business of a very different scale, a marketplace) need a
 * written justification, so the report can always explain why a business is in the comparison.
 */

export const MAX_PEERS = 5;
export const MIN_JUSTIFICATION = 20;

export type PeerEntry = { candidate: ScoredCandidate; class: PeerClass; status: "accepted" | "removed" | "replaced"; replacedBy?: string };
export type OverrideEvent = { at: string; by: string; action: "add" | "remove" | "replace"; domain: string; with?: string; reason?: string };
export type PeerSet = { subject: BusinessProfile; peers: PeerEntry[]; log: OverrideEvent[] };

export class OverrideError extends Error {}

const active = (s: PeerSet) => s.peers.filter((p) => p.status === "accepted");

function needsJustification(subject: BusinessProfile, c: ScoredCandidate, cls: PeerClass): string | null {
  if (cls === "aspirational") return "an aspirational reference";
  if (isAggregator(c.profile.domain)) return "a marketplace or directory";
  if (cls === "direct") {
    const sm = scaleMismatch(subject, c.profile);
    if (sm.mismatch) return `a direct peer even though it is ${sm.why}`;
  }
  return null;
}

export function addPeer(set: PeerSet, c: ScoredCandidate, opts: { by: string; at: string; class: PeerClass; justification?: string; origin?: CandidateOrigin }): PeerSet {
  if (c.profile.domain === set.subject.domain) throw new OverrideError("The subject cannot be its own competitor");
  if (active(set).some((p) => p.candidate.profile.domain === c.profile.domain)) throw new OverrideError(`${c.profile.name} is already in the comparison`);
  if (active(set).length >= MAX_PEERS) throw new OverrideError(`The comparison is limited to ${MAX_PEERS} businesses. Remove or replace one first.`);
  const why = needsJustification(set.subject, c, opts.class);
  if (why && (opts.justification ?? "").trim().length < MIN_JUSTIFICATION) throw new OverrideError(`Adding ${c.profile.name} as ${why} needs a written justification of at least ${MIN_JUSTIFICATION} characters`);
  const candidate: ScoredCandidate = { ...c, origin: opts.origin ?? "operator", justification: opts.justification ?? c.justification, classification: { ...c.classification, class: opts.class } };
  return {
    ...set,
    peers: [...set.peers.filter((p) => p.candidate.profile.domain !== c.profile.domain || p.status === "accepted"), { candidate, class: opts.class, status: "accepted" }],
    log: [...set.log, { at: opts.at, by: opts.by, action: "add", domain: c.profile.domain, reason: opts.justification }],
  };
}

export function removePeer(set: PeerSet, domain: string, opts: { by: string; at: string; reason: string }): PeerSet {
  if (!opts.reason.trim()) throw new OverrideError("Removing a competitor needs a reason");
  if (!active(set).some((p) => p.candidate.profile.domain === domain)) throw new OverrideError(`${domain} is not in the comparison`);
  return {
    ...set,
    peers: set.peers.map((p) => (p.candidate.profile.domain === domain && p.status === "accepted" ? { ...p, status: "removed" as const } : p)),
    log: [...set.log, { at: opts.at, by: opts.by, action: "remove", domain, reason: opts.reason }],
  };
}

export function replacePeer(set: PeerSet, oldDomain: string, next: ScoredCandidate, opts: { by: string; at: string; class: PeerClass; reason: string; justification?: string }): PeerSet {
  if (!opts.reason.trim()) throw new OverrideError("Replacing a competitor needs a reason");
  const removed = removePeer(set, oldDomain, { by: opts.by, at: opts.at, reason: opts.reason });
  const marked: PeerSet = { ...removed, peers: removed.peers.map((p) => (p.candidate.profile.domain === oldDomain && p.status === "removed" ? { ...p, status: "replaced" as const, replacedBy: next.profile.domain } : p)) };
  const added = addPeer(marked, next, { by: opts.by, at: opts.at, class: opts.class, justification: opts.justification });
  return { ...added, log: [...added.log.slice(0, -2), { at: opts.at, by: opts.by, action: "replace", domain: oldDomain, with: next.profile.domain, reason: opts.reason }] };
}

export const acceptedPeers = active;
