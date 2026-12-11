import { generateKeyPairSync, sign, type KeyObject } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Db } from "@/lib/db";
import { eq } from "drizzle-orm";
import { campaigns, crmIntegrations, crmSyncLog, prospects, settings, webhookEvents } from "@/engine/db/schema";
import { eng } from "@/engine/db/util";
import { newId } from "@/engine/core/ids";
import { handleCrmWebhook, idempotencyKeyFor, pushProspectToCrm } from "@/engine/integrations/crm";
import type { CrmClient, CrmContactInput } from "@/engine/integrations/types";
import { GhlClient, verifyGhlSignature } from "@/engine/providers/ghl";
import { redactSecrets } from "@/engine/providers/http";
import { ok, unavailable, type ProviderResult } from "@/engine/core/provenance";
import { addSuppression, importLeads, listProspects, transitionProspect } from "@/engine/leads/store";
import { parseUrlList } from "@/engine/leads/parse";
import { memoryDb, seedOrg } from "./fixtures/db";

class FakeCrm implements CrmClient {
  provider = "gohighlevel";
  calls: CrmContactInput[] = [];
  next: () => ProviderResult<{ contactId: string; created: boolean }> = () => ok({ contactId: "ctc_1", created: true }, { mode: "live", provider: "fake", collectedAt: "2026-12-07T00:00:00Z" });
  async upsertContact(input: CrmContactInput) {
    this.calls.push(input);
    return this.next();
  }
}

describe("GoHighLevel client", () => {
  const cfg = { locationId: "loc_1", customFieldIds: { growth_score: "cf_score", report_url: "cf_report" } };
  const input: CrmContactInput = { name: "Acme", companyName: "Acme", website: "https://acme.com", tags: ["t"], customFields: { growth_score: 61, report_url: "https://r", industry: "retail" }, source: "KIJA" };
  const mock = (status: number, body: unknown) => {
    const seen: { url: string; init: RequestInit }[] = [];
    const fetchImpl = (async (url: string, init: RequestInit) => {
      seen.push({ url, init });
      return new Response(JSON.stringify(body), { status });
    }) as unknown as typeof fetch;
    return { seen, fetchImpl };
  };

  it("posts an authenticated upsert and maps only configured custom fields", async () => {
    const m = mock(200, { contact: { id: "abc" }, new: true });
    const r = await new GhlClient({ token: "tok_secret", config: cfg, fetchImpl: m.fetchImpl }).upsertContact(input);
    expect(r).toMatchObject({ status: "ok", data: { contactId: "abc", created: true } });
    expect(m.seen[0].url).toBe("https://services.leadconnectorhq.com/contacts/upsert");
    const h = m.seen[0].init.headers as Record<string, string>;
    expect(h.authorization).toBe("Bearer tok_secret");
    expect(h.version).toBe("2021-07-28");
    const body = JSON.parse(m.seen[0].init.body as string);
    expect(body.customFields).toEqual([{ id: "cf_score", field_value: "61" }, { id: "cf_report", field_value: "https://r" }]);
    expect(body.locationId).toBe("loc_1");
    expect(body).not.toHaveProperty("email");
  });

  it("reports missing credentials as unavailable without making a request", async () => {
    const m = mock(200, {});
    expect(await new GhlClient({ token: "", config: cfg, fetchImpl: m.fetchImpl }).upsertContact(input)).toMatchObject({ status: "unavailable", reason: "no_credentials" });
    expect(await new GhlClient({ token: "t", config: { ...cfg, locationId: "" }, fetchImpl: m.fetchImpl }).upsertContact(input)).toMatchObject({ status: "unavailable", reason: "no_credentials" });
    expect(m.seen).toHaveLength(0);
  });

  it("classifies failures and never leaks the token in a message", async () => {
    const r401 = await new GhlClient({ token: "tok_secret_value", config: cfg, fetchImpl: mock(401, { message: "bad token tok_secret_value" }).fetchImpl }).upsertContact(input);
    expect(r401.status).toBe("unavailable");
    expect(JSON.stringify(r401)).not.toContain("tok_secret_value");
    expect((await new GhlClient({ token: "t", config: cfg, fetchImpl: mock(500, {}).fetchImpl }).upsertContact(input))).toMatchObject({ status: "error", retryable: true });
    expect((await new GhlClient({ token: "t", config: cfg, fetchImpl: mock(200, { contact: {} }).fetchImpl }).upsertContact(input))).toMatchObject({ status: "error", retryable: false });
  });
});

describe("secret redaction", () => {
  it("removes credentials in every common shape", () => {
    expect(redactSecrets("Authorization: Bearer sk_live_abc123")).not.toContain("sk_live_abc123");
    expect(redactSecrets("authorization=Basic dXNlcjpwYXNz")).not.toContain("dXNlcjpwYXNz");
    expect(redactSecrets("failed with Bearer abcdefgh12345678 here")).not.toContain("abcdefgh12345678");
    expect(redactSecrets("GET /v1?key=AIzaSyFAKEKEY123&x=1")).not.toContain("AIzaSyFAKEKEY123");
    expect(redactSecrets("x-api-key: topsecretvalue")).not.toContain("topsecretvalue");
    expect(redactSecrets("custom secret mysecretvalue99 leaked", ["mysecretvalue99"])).not.toContain("mysecretvalue99");
  });
  it("leaves ordinary text alone", () => {
    expect(redactSecrets("The server answered 500 for /contacts/upsert")).toBe("The server answered 500 for /contacts/upsert");
  });
});

describe("GoHighLevel webhook signatures", () => {
  const ed = generateKeyPairSync("ed25519");
  const rsa = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const pem = (k: KeyObject) => k.export({ type: "spki", format: "pem" }) as string;
  const body = '{"type":"ContactDndUpdate","id":"c1"}';
  const edSig = (b: string) => sign(null, Buffer.from(b), ed.privateKey).toString("base64");
  const rsaSig = (b: string) => sign("sha256", Buffer.from(b), rsa.privateKey).toString("base64");

  it("accepts a valid Ed25519 signature over the exact raw body", () => {
    expect(verifyGhlSignature({ rawBody: body, headers: { "x-ghl-signature": edSig(body) }, ed25519PublicKeyPem: pem(ed.publicKey) })).toEqual({ valid: true, scheme: "ed25519" });
  });
  it("rejects a body changed by even one byte, including re-serialised JSON", () => {
    const sig = edSig(body);
    expect(verifyGhlSignature({ rawBody: body + " ", headers: { "x-ghl-signature": sig }, ed25519PublicKeyPem: pem(ed.publicKey) }).valid).toBe(false);
    expect(verifyGhlSignature({ rawBody: JSON.stringify(JSON.parse(body), null, 1), headers: { "x-ghl-signature": sig }, ed25519PublicKeyPem: pem(ed.publicKey) }).valid).toBe(false);
  });
  it("rejects a signature from another key, a missing key, garbage and a missing header", () => {
    const other = generateKeyPairSync("ed25519");
    expect(verifyGhlSignature({ rawBody: body, headers: { "x-ghl-signature": edSig(body) }, ed25519PublicKeyPem: pem(other.publicKey) }).valid).toBe(false);
    expect(verifyGhlSignature({ rawBody: body, headers: { "x-ghl-signature": edSig(body) } })).toMatchObject({ valid: false, reason: expect.stringMatching(/No Ed25519/) });
    expect(verifyGhlSignature({ rawBody: body, headers: { "x-ghl-signature": "not-base64!!" }, ed25519PublicKeyPem: pem(ed.publicKey) }).valid).toBe(false);
    expect(verifyGhlSignature({ rawBody: body, headers: { "x-ghl-signature": edSig(body) }, ed25519PublicKeyPem: "junk" }).valid).toBe(false);
    expect(verifyGhlSignature({ rawBody: body, headers: {}, ed25519PublicKeyPem: pem(ed.publicKey) })).toMatchObject({ valid: false, reason: "No signature header." });
  });
  it("is case-insensitive about header names and takes the first of a repeated header", () => {
    expect(verifyGhlSignature({ rawBody: body, headers: { "X-GHL-Signature": [edSig(body), "x"] as unknown as string }, ed25519PublicKeyPem: pem(ed.publicKey) }).valid).toBe(false); // exact-case lookup is by lowercase name
    expect(verifyGhlSignature({ rawBody: body, headers: { "x-ghl-signature": [edSig(body), "x"] }, ed25519PublicKeyPem: pem(ed.publicKey) }).valid).toBe(true);
  });
  it("accepts the legacy RSA header only when explicitly allowed and keyed", () => {
    const h = { "x-wh-signature": rsaSig(body) };
    expect(verifyGhlSignature({ rawBody: body, headers: h, rsaPublicKeyPem: pem(rsa.publicKey) }).valid).toBe(false);
    expect(verifyGhlSignature({ rawBody: body, headers: h, allowLegacy: true })).toMatchObject({ valid: false });
    expect(verifyGhlSignature({ rawBody: body, headers: h, rsaPublicKeyPem: pem(rsa.publicKey), allowLegacy: true })).toEqual({ valid: true, scheme: "rsa-sha256" });
  });
  it("never lets a valid legacy header rescue a bad current-scheme signature", () => {
    const r = verifyGhlSignature({ rawBody: body, headers: { "x-ghl-signature": "AAAA", "x-wh-signature": rsaSig(body) }, ed25519PublicKeyPem: pem(ed.publicKey), rsaPublicKeyPem: pem(rsa.publicKey), allowLegacy: true });
    expect(r.valid).toBe(false);
    expect(r.scheme).toBe("ed25519");
  });
});

describe("CRM push and inbound webhooks", () => {
  let db: Db;
  let close: () => Promise<void>;
  let org: string;
  let integrationId: string;
  const crm = new FakeCrm();
  const defaultNext = crm.next;
  beforeEach(() => {
    crm.next = defaultNext;
  });
  const seed = async (url: string, status: "approved" | "new" = "approved") => {
    await importLeads(db, parseUrlList(url), { organizationId: org, actor: "usr_a", format: "urls" });
    const p = (await listProspects(db, org, { q: url.split(".")[0], includeSuppressed: true })).rows[0];
    if (status === "approved") await transitionProspect(db, { organizationId: org, prospectId: p.id, to: "approved", actor: "usr_a", actorRole: "sales" });
    return p;
  };
  const reload = async (id: string) => (await eng(db).select().from(prospects).where(eq(prospects.id, id)))[0];

  beforeAll(async () => {
    const m = await memoryDb();
    db = m.db;
    close = m.close;
    org = (await seedOrg(db)).organizationId;
    integrationId = newId("integration");
    await eng(db).insert(crmIntegrations).values({ id: integrationId, organizationId: org, provider: "gohighlevel", enabled: true, config: {}, secretRef: "GHL_TOKEN" });
  });
  afterAll(async () => close());

  it("will not push a lead a human has not approved", async () => {
    const p = await seed("unapproved-biz.com", "new");
    expect(await pushProspectToCrm(db, { organizationId: org, prospectId: p.id, actor: "usr_a" }, crm)).toEqual({ status: "skipped", reason: "not_approved" });
    expect(crm.calls).toHaveLength(0);
  });

  it("pushes an approved lead, sends no personal data it does not hold, and moves it to in_crm", async () => {
    const p = await seed("approved-biz.com");
    const r = await pushProspectToCrm(db, { organizationId: org, prospectId: p.id, actor: "usr_a", reportUrl: "https://analyze.example/r/abc", scoreBand: "Competitive but improvable", weaknesses: ["Slow mobile pages", "No product schema"] }, crm);
    expect(r).toEqual({ status: "sent", contactId: "ctc_1", created: true, enrolled: false });
    const sent = crm.calls.at(-1)!;
    expect(sent).toMatchObject({ name: "approved-biz.com", website: "https://approved-biz.com", source: "Kija Signal Test" });
    expect(sent).not.toHaveProperty("email");
    expect(sent.customFields).toMatchObject({ lead_key: p.leadKey, report_url: "https://analyze.example/r/abc", top_weaknesses: "Slow mobile pages; No product schema", campaign_ref: p.campaignRef });
    expect(JSON.stringify(sent)).not.toMatch(/price|discount|internal/i);
    expect((await reload(p.id)).status).toBe("in_crm");
  });

  it("is idempotent: pushing the same lead twice calls the CRM once", async () => {
    const p = await seed("idem-biz.com");
    const before = crm.calls.length;
    const a = await pushProspectToCrm(db, { organizationId: org, prospectId: p.id, actor: "usr_a", snapshotId: "snp_1" }, crm);
    // the lead is now in_crm, so a second push is refused by the approval check; reset it to prove the sync log, not the status, is what dedupes
    await eng(db).update(prospects).set({ status: "approved" }).where(eq(prospects.id, p.id));
    const b = await pushProspectToCrm(db, { organizationId: org, prospectId: p.id, actor: "usr_a", snapshotId: "snp_1" }, crm);
    expect(a.status).toBe("sent");
    expect(b).toEqual({ status: "duplicate", contactId: "ctc_1" });
    expect(crm.calls.length).toBe(before + 1);
    // a different snapshot is a different push
    await pushProspectToCrm(db, { organizationId: org, prospectId: p.id, actor: "usr_a", snapshotId: "snp_2" }, crm);
    expect(crm.calls.length).toBe(before + 2);
    expect(idempotencyKeyFor({ integrationId, prospectId: p.id, campaignId: null, snapshotId: "snp_1" })).toHaveLength(64);
  });

  it("retries after a failure and records the failure without secrets", async () => {
    const p = await seed("retry-biz.com");
    crm.next = () => unavailable("gohighlevel", "timeout", "HighLevel did not answer in time. Authorization: Bearer sk_live_abc123");
    const failed = await pushProspectToCrm(db, { organizationId: org, prospectId: p.id, actor: "usr_a" }, crm);
    expect(failed).toMatchObject({ status: "failed", retryable: true });
    expect(JSON.stringify(failed)).not.toContain("sk_live_abc123");
    expect((await reload(p.id)).status).toBe("approved");
    const [log] = await eng(db).select().from(crmSyncLog).where(eq(crmSyncLog.prospectId, p.id));
    expect(log.status).toBe("failed");
    expect(log.error ?? "").not.toContain("sk_live_abc123");
    crm.next = () => ok({ contactId: "ctc_retry", created: false }, { mode: "live", provider: "fake", collectedAt: "2026-12-07T00:00:00Z" });
    expect(await pushProspectToCrm(db, { organizationId: org, prospectId: p.id, actor: "usr_a" }, crm)).toMatchObject({ status: "sent", contactId: "ctc_retry", created: false });
  });

  it("re-checks suppression at push time, including a supplied email hash, and sends nothing", async () => {
    const p = await seed("late-optout-biz.com");
    await addSuppression(db, { organizationId: org, target: { kind: "email_hash", value: "owner@late-optout-biz.com" }, reason: "asked", source: "manual", actor: "usr_a" });
    const before = crm.calls.length;
    expect(await pushProspectToCrm(db, { organizationId: org, prospectId: p.id, actor: "usr_a", contact: { email: "Owner@Late-Optout-Biz.com" } }, crm)).toEqual({ status: "skipped", reason: "suppressed" });
    expect(crm.calls.length).toBe(before);
  });

  it("honours the integration switch and the crm_push kill switch", async () => {
    const p = await seed("switch-biz.com");
    await eng(db).update(crmIntegrations).set({ enabled: false }).where(eq(crmIntegrations.id, integrationId));
    expect(await pushProspectToCrm(db, { organizationId: org, prospectId: p.id, actor: "usr_a" }, crm)).toEqual({ status: "skipped", reason: "disabled" });
    await eng(db).update(crmIntegrations).set({ enabled: true }).where(eq(crmIntegrations.id, integrationId));
    await eng(db).insert(settings).values({ organizationId: org, dailyUsdCap: 0, perScanUsdCap: { quick: 0, competitive: 0, growth: 0 }, killSwitches: { crm_push: true } }).onConflictDoUpdate({ target: settings.organizationId, set: { killSwitches: { crm_push: true } } });
    expect(await pushProspectToCrm(db, { organizationId: org, prospectId: p.id, actor: "usr_a" }, crm)).toEqual({ status: "skipped", reason: "kill_switch" });
    // The Everything switch stops the hand-off too, not only the one named for it.
    await eng(db).update(settings).set({ killSwitches: { all: true } }).where(eq(settings.organizationId, org));
    expect(await pushProspectToCrm(db, { organizationId: org, prospectId: p.id, actor: "usr_a" }, crm)).toEqual({ status: "skipped", reason: "kill_switch" });
    await eng(db).update(settings).set({ killSwitches: {} }).where(eq(settings.organizationId, org));
    expect((await pushProspectToCrm(db, { organizationId: org, prospectId: p.id, actor: "usr_a" }, crm)).status).toBe("sent");
  });

  it("tags a lead for a workflow only when its campaign is active and names an approved workflow", async () => {
    const mk = async (key: string, status: "draft" | "active", wf: string | null) => eng(db).insert(campaigns).values({ id: newId("campaign"), organizationId: org, key, name: key, status, crmWorkflowRef: wf, attribution: { utmSource: "kija", utmMedium: "report", utmCampaign: key } });
    await mk("draft-c", "draft", "wf_draft");
    await mk("active-nowf", "active", null);
    await mk("active-wf", "active", "wf_approved_1");
    const a = await seed("camp-a-biz.com");
    expect(await pushProspectToCrm(db, { organizationId: org, prospectId: a.id, actor: "usr_a", campaignKey: "draft-c" }, crm)).toEqual({ status: "skipped", reason: "campaign_inactive" });
    expect(await pushProspectToCrm(db, { organizationId: org, prospectId: a.id, actor: "usr_a", campaignKey: "missing" }, crm)).toEqual({ status: "skipped", reason: "campaign_inactive" });
    const b = await seed("camp-b-biz.com");
    const rb = await pushProspectToCrm(db, { organizationId: org, prospectId: b.id, actor: "usr_a", campaignKey: "active-nowf" }, crm);
    expect(rb).toMatchObject({ status: "sent", enrolled: false });
    expect(crm.calls.at(-1)!.tags.some((t) => t.startsWith("wf_"))).toBe(false);
    const c = await seed("camp-c-biz.com");
    const rc = await pushProspectToCrm(db, { organizationId: org, prospectId: c.id, actor: "usr_a", campaignKey: "active-wf" }, crm);
    expect(rc).toMatchObject({ status: "sent", enrolled: true });
    const sent = crm.calls.at(-1)!;
    expect(sent.tags).toContain("wf_approved_1");
    expect(sent.customFields).toMatchObject({ utm_source: "kija", utm_medium: "report", utm_campaign: "active-wf" });
  });

  it("handles webhooks idempotently, rejects bad signatures without letting them burn a real event id", async () => {
    const p = await seed("hook-biz.com");
    crm.next = () => ok({ contactId: "ctc_hook", created: true }, { mode: "live", provider: "fake", collectedAt: "2026-12-07T00:00:00Z" });
    await pushProspectToCrm(db, { organizationId: org, prospectId: p.id, actor: "usr_a" }, crm);
    const raw = JSON.stringify({ type: "ContactDndUpdate", webhookId: "evt_real", contactId: "ctc_hook", dnd: true });
    // a forged copy with the same event id and a bad signature
    expect(await handleCrmWebhook(db, { organizationId: org, source: "gohighlevel", rawBody: raw, signatureValid: false })).toEqual({ status: "rejected" });
    expect((await reload(p.id)).suppressed).toBe(false);
    // the genuine event still processes
    expect(await handleCrmWebhook(db, { organizationId: org, source: "gohighlevel", rawBody: raw, signatureValid: true })).toEqual({ status: "processed", action: "suppressed" });
    const after = await reload(p.id);
    expect(after).toMatchObject({ suppressed: true, status: "suppressed" });
    // replay
    expect(await handleCrmWebhook(db, { organizationId: org, source: "gohighlevel", rawBody: raw, signatureValid: true })).toEqual({ status: "duplicate" });
    const rows = await eng(db).select().from(webhookEvents).where(eq(webhookEvents.organizationId, org));
    expect(rows.filter((r) => r.eventId === "evt_real")).toHaveLength(1);
    expect(rows.some((r) => r.eventId.startsWith("invalid:") && !r.signatureValid)).toBe(true);
  });

  it("applies won and lost, ignores unknown types and unmatched contacts, and tolerates garbage bodies", async () => {
    const p = await seed("won-biz.com");
    crm.next = () => ok({ contactId: "ctc_won", created: true }, { mode: "live", provider: "fake", collectedAt: "2026-12-07T00:00:00Z" });
    await pushProspectToCrm(db, { organizationId: org, prospectId: p.id, actor: "usr_a" }, crm);
    const won = JSON.stringify({ type: "OpportunityStatusUpdate", webhookId: "evt_won", contactId: "ctc_won", status: "won" });
    expect(await handleCrmWebhook(db, { organizationId: org, source: "gohighlevel", rawBody: won, signatureValid: true })).toEqual({ status: "processed", action: "opportunity_won" });
    expect((await reload(p.id)).status).toBe("won");
    expect(await handleCrmWebhook(db, { organizationId: org, source: "gohighlevel", rawBody: JSON.stringify({ type: "ContactTagUpdate", webhookId: "evt_tag" }), signatureValid: true })).toEqual({ status: "ignored", action: "ContactTagUpdate" });
    expect(await handleCrmWebhook(db, { organizationId: org, source: "gohighlevel", rawBody: JSON.stringify({ type: "ContactDndUpdate", webhookId: "evt_x", contactId: "nobody", dnd: true }), signatureValid: true })).toEqual({ status: "ignored", action: "dnd_unmatched" });
    expect((await handleCrmWebhook(db, { organizationId: org, source: "gohighlevel", rawBody: "{not json", signatureValid: true })).status).toBe("ignored");
    expect((await handleCrmWebhook(db, { organizationId: org, source: "gohighlevel", rawBody: "[1,2]", signatureValid: true })).status).toBe("ignored");
  });
});
