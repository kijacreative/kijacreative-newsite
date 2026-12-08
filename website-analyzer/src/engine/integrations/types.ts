import type { ProviderResult } from "../core/provenance";

/**
 * What the engine needs from a CRM. The engine only ever creates or updates a contact record. It has no way to send
 * a message, and the compliance boundary test keeps it that way.
 */
export type CrmContactInput = {
  name: string;
  companyName: string;
  website?: string;
  /** Tags that identify the lead and, when an approved workflow exists, the tag that triggers it. */
  tags: string[];
  /** Keyed by a logical field name. The client maps keys to the CRM's own field ids and drops unmapped keys. */
  customFields: Record<string, string | number>;
  source: string;
  /** Supplied by an authorised person at push time. Never stored by this engine. */
  email?: string;
  phone?: string;
};

export type CrmUpsertResult = { contactId: string; created: boolean };

export interface CrmClient {
  readonly provider: string;
  upsertContact(input: CrmContactInput, signal?: AbortSignal): Promise<ProviderResult<CrmUpsertResult>>;
}

/** Logical custom field keys the engine fills. A CRM client maps each to its own field id. */
export const CRM_FIELD_KEYS = ["growth_score", "score_band", "industry", "top_weaknesses", "report_url", "campaign_ref", "utm_source", "utm_medium", "utm_campaign", "lead_key", "gap_priority"] as const;
export type CrmFieldKey = (typeof CRM_FIELD_KEYS)[number];
