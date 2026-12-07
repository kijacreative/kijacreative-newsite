import type { Evidence, EvidenceKind, EvidencePayloads, PageSignals, PageType, Device, LabPerf, A11yEvidence } from "./evidence-kinds";
import { EK } from "./evidence-kinds";

/**
 * Read model over the evidence of ONE site in ONE snapshot. Rules receive this
 * and nothing else, so a rule cannot reach into another site, a provider or the
 * network. That is what keeps scoring deterministic and replayable.
 */
export class EvidenceBundle {
  readonly records: ReadonlyArray<Evidence>;
  private byKind = new Map<EvidenceKind, Evidence[]>();

  constructor(records: ReadonlyArray<Evidence>) {
    this.records = records;
    for (const r of records) {
      const list = this.byKind.get(r.kind);
      if (list) list.push(r);
      else this.byKind.set(r.kind, [r]);
    }
  }

  all<K extends EvidenceKind>(kind: K): Evidence<K>[] {
    return (this.byKind.get(kind) ?? []) as Evidence<K>[];
  }
  first<K extends EvidenceKind>(kind: K): Evidence<K> | undefined {
    return this.all(kind)[0];
  }
  payload<K extends EvidenceKind>(kind: K): EvidencePayloads[K] | undefined {
    return this.first(kind)?.payload;
  }
  has(kind: EvidenceKind): boolean {
    return (this.byKind.get(kind)?.length ?? 0) > 0;
  }

  /** Successfully fetched HTML pages only. */
  pages(): Evidence<typeof EK.PAGE>[] {
    return this.all(EK.PAGE).filter((p) => p.payload.status >= 200 && p.payload.status < 300);
  }
  pagesOfType(type: PageType): Evidence<typeof EK.PAGE>[] {
    return this.pages().filter((p) => p.payload.pageType === type);
  }
  home(): Evidence<typeof EK.PAGE> | undefined {
    return this.pagesOfType("home")[0] ?? this.pages()[0];
  }
  labPerf(device: Device): Evidence<typeof EK.LAB_PERF>[] {
    return this.all(EK.LAB_PERF).filter((p) => p.payload.device === device);
  }
  a11y(device: Device): Evidence<typeof EK.A11Y>[] {
    return this.all(EK.A11Y).filter((p) => p.payload.device === device);
  }
}

export type { PageSignals, LabPerf, A11yEvidence };

/** Median of a list, ignoring nulls. Returns null when nothing is measurable. */
export function median(values: Array<number | null | undefined>): number | null {
  const v = values.filter((x): x is number => typeof x === "number" && Number.isFinite(x)).sort((a, b) => a - b);
  if (!v.length) return null;
  const mid = Math.floor(v.length / 2);
  return v.length % 2 ? v[mid] : (v[mid - 1] + v[mid]) / 2;
}
export function share(part: number, whole: number): number | null {
  return whole > 0 ? part / whole : null;
}
