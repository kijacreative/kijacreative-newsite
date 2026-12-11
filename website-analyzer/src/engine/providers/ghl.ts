import { createPublicKey, verify as cryptoVerify } from "node:crypto";
import { ok, unavailable, type ProviderResult } from "../core/provenance";
import type { CrmClient, CrmContactInput, CrmUpsertResult } from "../integrations/types";
import { classifyHttpFailure, networkFailure, providerFetch, type ProviderHttpRequest } from "./http";

/**
 * GoHighLevel (HighLevel) adapter: contact upsert and webhook signature verification.
 *
 * VERIFICATION STATUS: the endpoint path, the Version header and the webhook header names below follow HighLevel's
 * public API v2 documentation as recalled and as confirmed by search results (X-GHL-Signature is Ed25519, the legacy
 * X-WH-Signature is RSA). The documentation host was not reachable from the build sandbox, so none of this has been
 * checked against the live reference or a real account. The integration ships disabled and is tested against a mock
 * server only. Verify the points marked UNVERIFIED in docs/GOHIGHLEVEL.md before enabling it.
 *
 * Credentials: the access token is resolved by the caller from an environment variable and passed in. Public keys
 * for webhook verification are configuration, never hardcoded.
 */

export const GHL_DEFAULT_API_BASE = "https://services.leadconnectorhq.com"; // UNVERIFIED in sandbox
export const GHL_DEFAULT_API_VERSION = "2021-07-28"; // UNVERIFIED in sandbox

export type GhlConfig = {
  locationId: string;
  apiBase?: string;
  apiVersion?: string;
  /** Logical field key -> HighLevel custom field id. Unmapped keys are dropped, never guessed. */
  customFieldIds: Record<string, string>;
};

export type GhlClientDeps = { token: string; config: GhlConfig; fetchImpl?: typeof fetch; timeoutMs?: number };

export class GhlClient implements CrmClient {
  readonly provider = "gohighlevel";
  constructor(private readonly d: GhlClientDeps) {}

  async upsertContact(input: CrmContactInput, signal?: AbortSignal): Promise<ProviderResult<CrmUpsertResult>> {
    const { token, config } = this.d;
    if (!token) return unavailable(this.provider, "no_credentials", "No HighLevel access token is configured.");
    if (!config.locationId) return unavailable(this.provider, "no_credentials", "No HighLevel location id is configured.");
    const customFields = Object.entries(input.customFields)
      .filter(([k]) => config.customFieldIds[k])
      .map(([k, v]) => ({ id: config.customFieldIds[k], field_value: String(v) }));
    const body: Record<string, unknown> = {
      locationId: config.locationId,
      name: input.name,
      companyName: input.companyName,
      tags: input.tags,
      source: input.source,
      ...(input.website ? { website: input.website } : {}),
      ...(input.email ? { email: input.email } : {}),
      ...(input.phone ? { phone: input.phone } : {}),
      ...(customFields.length ? { customFields } : {}),
    };
    const req: ProviderHttpRequest = {
      url: `${(config.apiBase ?? GHL_DEFAULT_API_BASE).replace(/\/+$/, "")}/contacts/upsert`,
      method: "POST",
      headers: { authorization: `Bearer ${token}`, version: config.apiVersion ?? GHL_DEFAULT_API_VERSION },
      body,
      timeoutMs: this.d.timeoutMs ?? 20_000,
      signal,
      secrets: [token],
      fetchImpl: this.d.fetchImpl,
    };
    try {
      const res = await providerFetch(req);
      if (!res.ok) return classifyHttpFailure(this.provider, res, [token]);
      const j = res.json as { contact?: { id?: unknown }; new?: unknown } | null;
      const id = j?.contact?.id;
      if (typeof id !== "string" || !id) return { status: "error", provider: this.provider, message: "HighLevel answered without a contact id.", retryable: false };
      return ok({ contactId: id, created: j?.new === true }, { mode: "live", provider: this.provider, collectedAt: new Date().toISOString() });
    } catch (e) {
      return networkFailure(this.provider, e, [token]);
    }
  }
}

/* --------------------------------- webhook signatures --------------------------------- */

export type GhlSignatureArgs = {
  /** The exact bytes received. Never a re-serialised object. */
  rawBody: string;
  headers: Record<string, string | string[] | undefined>;
  ed25519PublicKeyPem?: string;
  /** Legacy scheme. Off unless a key is configured AND allowLegacy is true. */
  rsaPublicKeyPem?: string;
  allowLegacy?: boolean;
};
export type GhlSignatureResult = { valid: boolean; scheme: "ed25519" | "rsa-sha256" | null; reason?: string };

const header = (h: GhlSignatureArgs["headers"], name: string): string | undefined => {
  const v = h[name] ?? h[name.toLowerCase()];
  return Array.isArray(v) ? v[0] : v;
};

export function verifyGhlSignature(a: GhlSignatureArgs): GhlSignatureResult {
  const ed = header(a.headers, "x-ghl-signature");
  const rsa = header(a.headers, "x-wh-signature");
  const body = Buffer.from(a.rawBody, "utf8");
  // A request carrying the current header is judged by it alone. A bad Ed25519 signature is never rescued by the legacy header.
  if (ed) {
    if (!a.ed25519PublicKeyPem) return { valid: false, scheme: null, reason: "No Ed25519 public key is configured." };
    try {
      const valid = cryptoVerify(null, body, createPublicKey(a.ed25519PublicKeyPem), Buffer.from(ed, "base64"));
      return valid ? { valid: true, scheme: "ed25519" } : { valid: false, scheme: "ed25519", reason: "Signature does not match." };
    } catch {
      return { valid: false, scheme: "ed25519", reason: "Signature or key could not be read." };
    }
  }
  if (rsa) {
    if (!a.allowLegacy || !a.rsaPublicKeyPem) return { valid: false, scheme: null, reason: "Legacy signatures are not accepted." };
    try {
      const valid = cryptoVerify("sha256", body, createPublicKey(a.rsaPublicKeyPem), Buffer.from(rsa, "base64"));
      return valid ? { valid: true, scheme: "rsa-sha256" } : { valid: false, scheme: "rsa-sha256", reason: "Signature does not match." };
    } catch {
      return { valid: false, scheme: "rsa-sha256", reason: "Signature or key could not be read." };
    }
  }
  return { valid: false, scheme: null, reason: "No signature header." };
}
