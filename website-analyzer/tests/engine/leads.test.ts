import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Db } from "@/lib/db";
import { csvCell, toCsv } from "@/engine/leads/csv";
import { dedupeKeys, leadKeyFor, normalizeName, normalizeWebsite, phoneDigits, suppressionHash } from "@/engine/leads/normalize";
import { IMPORT_LIMITS, parseCsvLeads, parseCsvText, parseJsonLeads, parseUrlList } from "@/engine/leads/parse";
import { LeadWorkflowError, addNote, addSuppression, assignProspect, exportProspectsCsv, importLeads, isSuppressed, listProspects, prospectHistory, suppressByCampaignRef, transitionProspect } from "@/engine/leads/store";
import { prospects } from "@/engine/db/schema";
import { eq } from "drizzle-orm";
import { memoryDb, seedOrg } from "./fixtures/db";

describe("website normalisation", () => {
  it("accepts bare domains and strips tracking and fragments", () => {
    expect(normalizeWebsite("Punchycowboy.com")).toMatchObject({ ok: true, url: "https://punchycowboy.com", domain: "punchycowboy.com" });
    expect(normalizeWebsite("https://www.Example.com/shop/?utm_source=x&a=1#top")).toMatchObject({ ok: true, url: "https://www.example.com/shop?a=1", domain: "example.com" });
  });
  it("treats shops on shared platforms as different businesses but subdomains of one company as the same", () => {
    const a = normalizeWebsite("https://shop-a.myshopify.com");
    const b = normalizeWebsite("https://shop-b.myshopify.com");
    expect(a.ok && b.ok && a.domain).toBe("shop-a.myshopify.com");
    expect(a.ok && b.ok && b.domain).toBe("shop-b.myshopify.com");
    const x = normalizeWebsite("https://store.acme.com");
    const y = normalizeWebsite("https://www.acme.com");
    expect(x.ok && y.ok && x.domain === y.domain).toBe(true);
    expect(normalizeWebsite("https://myshopify.com").ok).toBe(false);
  });
  it.each([
    ["javascript:alert(1)", /http and https/],
    ["ftp://example.com", /http and https/],
    ["file:///etc/passwd", /http and https/],
    ["https://user:pw@example.com", /credentials/],
    ["http://127.0.0.1", /IP address/],
    ["http://10.0.0.5/admin", /IP address/],
    ["http://[::1]/", /IP address|not a valid/],
    ["http://localhost", /public website/],
    ["http://intranet", /public website/],
    ["https://example.com:8443", /standard web ports/],
    ["", /No website/],
    ["bad url with spaces", /not allowed/],
  ])("rejects %s", (input, reason) => {
    const r = normalizeWebsite(input);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toMatch(reason);
  });
});

describe("identity keys", () => {
  it("normalises phone numbers, including a leading US country code", () => {
    expect(phoneDigits("+1 (512) 555-0100")).toBe("5125550100");
    expect(phoneDigits("512.555.0100")).toBe("5125550100");
    expect(phoneDigits("12")).toBeNull();
  });
  it("ignores legal suffixes, case, accents and punctuation when comparing names", () => {
    expect(normalizeName("The Caf\xe9 Ros\xe9, LLC")).toBe(normalizeName("cafe rose"));
  });
  it("derives a stable lead key from the strongest identity, independent of row order and casing", () => {
    const k1 = dedupeKeys({ name: "Steel & Saddle", region: "TX" }, "steelandsaddle.com");
    const k2 = dedupeKeys({ name: "STEEL AND SADDLE LLC", region: "tx" }, "steelandsaddle.com");
    expect(leadKeyFor("org_a", k1, "x")).toBe(leadKeyFor("org_a", k2, "y"));
    expect(leadKeyFor("org_a", k1, "x")).not.toBe(leadKeyFor("org_b", k1, "x"));
    expect(leadKeyFor("org_a", k1, "x")).toMatch(/^led_[0-9a-f]{20}$/);
  });
  it("hashes suppression values per organisation and normalises them", () => {
    expect(suppressionHash("o", "email_hash", " A@B.com ")).toBe(suppressionHash("o", "email_hash", "a@b.com"));
    expect(suppressionHash("o", "domain", "WWW.Example.com")).toBe(suppressionHash("o", "domain", "example.com"));
    expect(suppressionHash("o1", "domain", "example.com")).not.toBe(suppressionHash("o2", "domain", "example.com"));
    expect(suppressionHash("o", "email_hash", "a@b.com")).not.toContain("a@b.com");
  });
});

describe("csv parsing", () => {
  it("handles quotes, embedded commas and newlines, doubled quotes, CRLF and a BOM", () => {
    const text = String.fromCharCode(0xfeff) + 'name,website,city\r\n"Smith, Jones & Co","https://a.example.com","Austin"\r\n"Say ""hi""\nthere",b.example.com,Dallas\r\n';
    const { records } = parseCsvText(text);
    expect(records).toEqual([["name", "website", "city"], ["Smith, Jones & Co", "https://a.example.com", "Austin"], ['Say "hi"\nthere', "b.example.com", "Dallas"]]);
  });
  it("maps common header aliases and keeps the spreadsheet row number", () => {
    const r = parseCsvLeads("Business Name,Web Address,State,Phone Number,Tags\nAcme,acme.com,TX,512-555-0100,a;b\n,,,,\nBeta,,TX,,\n");
    expect(r.rows.map((x) => x.row)).toEqual([2, 4]);
    expect(r.rows[0].lead).toMatchObject({ name: "Acme", website: "acme.com", region: "TX", phone: "512-555-0100", tags: ["a", "b"] });
    expect(r.errors).toEqual([{ row: 3, message: "Row has neither a name nor a website." }]);
  });
  it("explains a file with no usable columns instead of importing nothing silently", () => {
    const r = parseCsvLeads("foo,bar\n1,2\n");
    expect(r.rows).toHaveLength(0);
    expect(r.errors[0].message).toMatch(/No recognisable name or website column/);
  });
  it("reports empty files and oversized files", () => {
    expect(parseCsvLeads("").errors[0].message).toMatch(/empty/);
    expect(parseCsvLeads("a".repeat(IMPORT_LIMITS.maxBytes + 1)).errors[0].message).toMatch(/larger than/);
  });
  it("strips control characters and truncates huge fields", () => {
    const r = parseCsvLeads(`name,website\n"A\u0000\u0007B",${"x".repeat(5000)}.com\n`);
    expect(r.rows[0].lead.name).toBe("A B");
    expect(r.rows[0].lead.website!.length).toBeLessThanOrEqual(IMPORT_LIMITS.maxFieldChars);
  });
  it("caps the number of rows and says so", () => {
    const body = Array.from({ length: IMPORT_LIMITS.maxRows + 50 }, (_, i) => `Biz${i},b${i}-biz.com`).join("\n");
    const r = parseCsvLeads(`name,website\n${body}`);
    expect(r.rows.length).toBeLessThanOrEqual(IMPORT_LIMITS.maxRows);
    expect(r.truncated).toBe(true);
  });
});

describe("json and url list parsing", () => {
  it("accepts an array or an object with a leads array and tolerant key names", () => {
    expect(parseJsonLeads('[{"Company":"A","URL":"a.com"}]').rows[0].lead).toMatchObject({ name: "A", website: "a.com" });
    expect(parseJsonLeads('{"leads":[{"name":"B"}]}').rows).toHaveLength(1);
  });
  it("reports malformed json and wrong shapes without throwing", () => {
    expect(parseJsonLeads("{nope").errors[0].message).toMatch(/not valid JSON/);
    expect(parseJsonLeads('{"x":1}').errors[0].message).toMatch(/Expected an array/);
    const r = parseJsonLeads('[1,{"name":"ok"}]');
    expect(r.rows).toHaveLength(1);
    expect(r.errors).toEqual([{ row: 1, message: "Entry is not an object." }]);
  });
  it("reads one url per line and ignores blanks and comments", () => {
    const r = parseUrlList("# header\n\npunchycowboy.com\r\nhttps://example.com/shop\n");
    expect(r.rows.map((x) => x.lead.website)).toEqual(["punchycowboy.com", "https://example.com/shop"]);
  });
});

describe("csv output safety", () => {
  it("neutralises spreadsheet formulas in text but leaves numbers alone", () => {
    expect(csvCell("=HYPERLINK(\"http://evil\")")).toBe(`"'=HYPERLINK(""http://evil"")"`);
    expect(csvCell("+1 555")).toBe("'+1 555");
    expect(csvCell("-2+3")).toBe("'-2+3");
    expect(csvCell("@SUM(A1)")).toBe("'@SUM(A1)");
    expect(csvCell(-5)).toBe("-5");
    expect(csvCell(null)).toBe("");
    expect(csvCell(["a", "b"])).toBe("a; b");
    expect(csvCell('say "x", ok')).toBe('"say ""x"", ok"');
  });
  it("writes CRLF rows with a header", () => {
    expect(toCsv(["a", "b"], [[1, "x,y"]])).toBe('a,b\r\n1,"x,y"\r\n');
  });
});

describe("lead store", () => {
  let db: Db;
  let close: () => Promise<void>;
  let org: string;
  beforeAll(async () => {
    const m = await memoryDb();
    db = m.db;
    close = m.close;
    org = (await seedOrg(db)).organizationId;
  });
  afterAll(async () => close());

  it("imports leads, rejects bad rows and reports counts", async () => {
    const parsed = parseCsvLeads("name,website,city,region,industry\nPunchy Cowboy,punchycowboy.com,Dallas,TX,ecommerce_apparel\nBad Row,javascript:alert(1),,,\nNo Site Diner,,Austin,TX,\n");
    const s = await importLeads(db, parsed, { organizationId: org, actor: "usr_a", format: "csv", filename: "t.csv" });
    expect(s).toMatchObject({ created: 2, duplicates: 0, rejected: 1 });
    expect(s.errors[0]).toMatchObject({ row: 3 });
    const { rows } = await listProspects(db, org, { sort: "name" });
    expect(rows.map((r) => r.name)).toEqual(["No Site Diner", "Punchy Cowboy"]);
    expect(rows.find((r) => r.name === "Punchy Cowboy")).toMatchObject({ industry: "ecommerce_apparel", domain: "punchycowboy.com", status: "new", suppressed: false });
  });

  it("detects duplicates by lead key, domain, name+state and phone, in later imports and within one file", async () => {
    const before = (await listProspects(db, org)).total;
    const parsed = parseCsvLeads(
      [
        "name,website,region,phone",
        "Punchy Cowboy Inc,https://www.punchycowboy.com/?utm_source=x,TX,", // same domain
        "No Site Diner LLC,,tx,", // same name+state
        "Totally New Name,,,512 555 0199", // new
        "Different Label,,,(512) 555-0199", // same phone as previous row, within the file
        "Fresh Biz,fresh-biz.com,CA,",
        "Fresh Biz Again,fresh-biz.com,CA,", // same domain within the file
      ].join("\n"),
    );
    const s = await importLeads(db, parsed, { organizationId: org, actor: "usr_a", format: "csv" });
    expect(s).toMatchObject({ created: 2, duplicates: 4 });
    expect((await listProspects(db, org)).total).toBe(before + 2);
  });

  it("keeps lead keys stable across re-import and scopes them per organisation", async () => {
    const a = (await listProspects(db, org, { q: "punchy" })).rows[0];
    const org2 = (await seedOrg(db)).organizationId;
    await importLeads(db, parseUrlList("punchycowboy.com"), { organizationId: org2, actor: "usr_b", format: "urls" });
    const b = (await listProspects(db, org2)).rows[0];
    expect(b.leadKey).not.toBe(a.leadKey);
    expect((await listProspects(db, org2)).total).toBe(1);
    expect((await listProspects(db, org, { q: "punchy" })).rows[0].leadKey).toBe(a.leadKey);
  });

  it("never stores a raw email address", async () => {
    await importLeads(db, parseCsvLeads("name,website,email\nMailer Co,mailer-biz.com,owner@mailer-biz.com\n"), { organizationId: org, actor: "usr_a", format: "csv" });
    const rows = await eng(db).select().from(prospects);
    expect(JSON.stringify(rows)).not.toContain("owner@mailer-biz.com");
  });

  it("suppression by domain blocks matching leads at import, in listings and in exports", async () => {
    await addSuppression(db, { organizationId: org, target: { kind: "domain", value: "optout-biz.com" }, reason: "Asked not to be contacted", source: "manual", actor: "usr_a" });
    expect(await isSuppressed(db, org, { domain: "www.optout-biz.com" })).toBe(true);
    expect(await isSuppressed(db, org, { domain: "other-biz.com" })).toBe(false);
    const s = await importLeads(db, parseUrlList("optout-biz.com"), { organizationId: org, actor: "usr_a", format: "urls" });
    expect(s).toMatchObject({ created: 1, suppressed: 1 });
    expect((await listProspects(db, org, { q: "optout" })).total).toBe(0);
    expect((await listProspects(db, org, { q: "optout", includeSuppressed: true })).rows[0]).toMatchObject({ suppressed: true, status: "suppressed" });
    expect(await exportProspectsCsv(db, org)).not.toContain("optout-biz.com");
  });

  it("suppression by email hash blocks an import row that carries that email", async () => {
    await addSuppression(db, { organizationId: org, target: { kind: "email_hash", value: "No@Thanks-biz.com" }, reason: "unsubscribed", source: "unsubscribe_link", actor: "recipient" });
    const s = await importLeads(db, parseCsvLeads("name,website,email\nThanks Co,thanks-biz.com,no@thanks-biz.com\n"), { organizationId: org, actor: "usr_a", format: "csv" });
    expect(s.suppressed).toBe(1);
  });

  it("suppresses existing leads when a suppression is added later, and an unsubscribe link needs only the opaque reference", async () => {
    await importLeads(db, parseUrlList("later-biz.com\nlink-biz.com"), { organizationId: org, actor: "usr_a", format: "urls" });
    const r = await addSuppression(db, { organizationId: org, target: { kind: "domain", value: "later-biz.com" }, reason: "complaint", source: "manual", actor: "usr_a" });
    expect(r.affected).toBe(1);
    const link = (await listProspects(db, org, { q: "link-biz" })).rows[0];
    expect(await suppressByCampaignRef(db, link.campaignRef!)).toBe(true);
    expect(await suppressByCampaignRef(db, "nonexistent-ref")).toBe(false);
    expect(await suppressByCampaignRef(db, "")).toBe(false);
    expect((await listProspects(db, org, { q: "link-biz", includeSuppressed: true })).rows[0].suppressed).toBe(true);
  });

  it("enforces the review workflow: humans approve, only a CRM sync marks in_crm, suppressed leads never advance", async () => {
    const p = (await listProspects(db, org, { q: "fresh-biz" })).rows[0];
    const base = { organizationId: org, prospectId: p.id };
    await expect(transitionProspect(db, { ...base, to: "queued", actor: "usr_a", actorRole: "sales" })).rejects.toThrow(/cannot move from new to queued/);
    await expect(transitionProspect(db, { ...base, to: "approved", actor: "usr_v", actorRole: "viewer" })).rejects.toThrow(/role cannot/);
    await transitionProspect(db, { ...base, to: "approved", actor: "usr_a", actorRole: "sales", note: "good fit" });
    const approved = (await listProspects(db, org, { q: "fresh-biz" })).rows[0];
    expect(approved).toMatchObject({ status: "approved", approvedBy: "usr_a" });
    expect(approved.approvedAt).toBeTruthy();
    await transitionProspect(db, { ...base, to: "queued", actor: "usr_a", actorRole: "sales" });
    await expect(transitionProspect(db, { ...base, to: "in_crm", actor: "usr_a", actorRole: "admin" })).rejects.toThrow(/Only a completed CRM sync/);
    await transitionProspect(db, { ...base, to: "in_crm", actor: "crm", actorRole: "system" });
    const sup = (await listProspects(db, org, { q: "optout", includeSuppressed: true })).rows[0];
    await expect(transitionProspect(db, { organizationId: org, prospectId: sup.id, to: "reviewing", actor: "usr_a", actorRole: "admin" })).rejects.toThrow(LeadWorkflowError);
  });

  it("clears approval when a lead is sent back to review", async () => {
    const p = (await listProspects(db, org, { q: "No Site Diner" })).rows[0];
    const base = { organizationId: org, prospectId: p.id };
    await transitionProspect(db, { ...base, to: "approved", actor: "usr_a", actorRole: "analyst" });
    await transitionProspect(db, { ...base, to: "reviewing", actor: "usr_a", actorRole: "analyst" });
    const back = (await listProspects(db, org, { q: "No Site Diner" })).rows[0];
    expect(back.approvedBy).toBeNull();
    expect(back.approvedAt).toBeNull();
  });

  it("records assignment, notes and a readable history", async () => {
    const p = (await listProspects(db, org, { q: "punchy" })).rows[0];
    await assignProspect(db, { organizationId: org, prospectId: p.id, assigneeId: null, actor: "usr_a" });
    await addNote(db, { organizationId: org, prospectId: p.id, actor: "usr_a", text: "  Spoke with the owner's designer.  " });
    await expect(addNote(db, { organizationId: org, prospectId: p.id, actor: "usr_a", text: "   " })).rejects.toThrow(/empty/);
    await expect(addNote(db, { organizationId: org, prospectId: "prs_missing", actor: "usr_a", text: "x" })).rejects.toThrow(/not found/);
    const h = await prospectHistory(db, org, p.id);
    expect(h.map((e) => e.type)).toEqual(expect.arrayContaining(["created", "note", "assigned", "import_duplicate"]));
    expect(h.find((e) => e.type === "note")!.data).toEqual({ text: "Spoke with the owner's designer." });
  });

  it("does not let one organisation touch another's leads", async () => {
    const other = (await seedOrg(db)).organizationId;
    const p = (await listProspects(db, org, { q: "punchy" })).rows[0];
    await expect(transitionProspect(db, { organizationId: other, prospectId: p.id, to: "approved", actor: "x", actorRole: "admin" })).rejects.toThrow(/not found/);
    await expect(assignProspect(db, { organizationId: other, prospectId: p.id, assigneeId: null, actor: "x" })).rejects.toThrow(/not found/);
    expect((await listProspects(db, other)).total).toBe(0);
  });

  it("filters by status, tag and minimum gap, escapes search wildcards and orders by gap", async () => {
    const all = (await listProspects(db, org, { limit: 200 })).rows;
    await eng(db).update(prospects).set({ gapScore: 80, tags: ["western"] }).where(eq(prospects.id, all[0].id));
    await eng(db).update(prospects).set({ gapScore: 20 }).where(eq(prospects.id, all[1].id));
    expect((await listProspects(db, org, { minGap: 50 })).rows.map((r) => r.id)).toEqual([all[0].id]);
    expect((await listProspects(db, org, { tag: "western" })).total).toBe(1);
    expect((await listProspects(db, org, { q: "%" })).total).toBe(0);
    expect((await listProspects(db, org, { q: "_" })).total).toBe(0);
    expect((await listProspects(db, org, { sort: "gap" })).rows[0].id).toBe(all[0].id);
    expect((await listProspects(db, org, { status: ["approved", "in_crm"] })).rows.every((r) => ["approved", "in_crm"].includes(r.status))).toBe(true);
  });

  it("exports every page, without phone numbers or emails, and neutralises formulas in names", async () => {
    await importLeads(db, parseCsvLeads('name,website,phone\n"=CMD|\'/c calc\'!A1",formula-biz.com,512-555-0111\n'), { organizationId: org, actor: "usr_a", format: "csv" });
    const csv = await exportProspectsCsv(db, org);
    expect(csv.split("\r\n")[0]).toBe("lead_key,name,website,domain,industry,city,region,country,status,tags,growth_score,business_attractiveness,gap_score,gap_confidence");
    expect(csv).toContain("'=CMD");
    expect(csv).not.toContain("5125550111");
    expect(csv).not.toContain("512-555-0111");
  });

  it("pages through large exports instead of stopping at one page", async () => {
    const org3 = (await seedOrg(db)).organizationId;
    const body = Array.from({ length: 450 }, (_, i) => `b${i}-biz.com`).join("\n");
    const s = await importLeads(db, parseUrlList(body), { organizationId: org3, actor: "usr_a", format: "urls" });
    expect(s.created).toBe(450);
    const csv = await exportProspectsCsv(db, org3);
    expect(csv.trim().split("\r\n")).toHaveLength(451);
  });
});

// engine db handle for direct row inspection
import { eng } from "@/engine/db/util";
