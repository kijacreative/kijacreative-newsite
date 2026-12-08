import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq, like } from "drizzle-orm";
import type { Db } from "@/lib/db";
import { eng } from "@/engine/db/util";
import { auditLog, rateLimits, sessions, users, ROLES } from "@/engine/db/schema";
import { touchAuditChain, verifyAuditChain } from "@/engine/db/audit-log";
import { ACTIONS, atLeast, can, isRole, roleNeeded, type Action } from "@/engine/auth/permissions";
import { dummyHash, hashPassword, needsRehash, passwordProblem, verifyPassword, DEFAULT_PARAMS, MAX_PASSWORD_BYTES } from "@/engine/auth/password";
import { createSession, purgeExpiredSessions, resolveSession, revokeSession, revokeUserSessions, SESSION_TTL_MS } from "@/engine/auth/sessions";
import { authenticate, LOGIN_LIMIT_PER_ACCOUNT, LOGIN_LIMIT_PER_ADDRESS, LOGIN_REFUSED_MESSAGE } from "@/engine/auth/login";
import { safeNextPath } from "@/engine/auth/next-path";
import { createStaffUser, disableStaffUser, ensureStaffOrg, setStaffPassword, StaffError } from "@/engine/auth/staff";
import { memoryDb } from "./fixtures/db";

// Cheap scrypt settings so the suite stays fast. Production uses DEFAULT_PARAMS.
const FAST = { N: 1024, r: 8, p: 1 };
const T0 = new Date("2026-12-08T09:00:00Z");
const later = (ms: number) => new Date(T0.getTime() + ms);
const PASSWORD = "correct horse battery staple";

let db: Db;
let close: () => Promise<void>;
let organizationId: string;

beforeAll(async () => {
  ({ db, close } = await memoryDb());
  organizationId = await ensureStaffOrg(db);
});
afterAll(async () => close());

let counter = 0;
const makeUser = async (role: (typeof ROLES)[number] = "sales", password = PASSWORD) => {
  const email = `person${++counter}@kija.test`;
  const { id } = await createStaffUser(db, { email, name: `Person ${counter}`, role, password, now: T0, params: FAST });
  return { id, email };
};
const login = (over: Partial<Parameters<typeof authenticate>[1]> & { email: string }) =>
  authenticate(db, { password: PASSWORD, addressHash: `addr-${counter}-${over.email}`, now: T0, params: FAST, ...over });

describe("passwords", () => {
  it("verifies the right password and nothing else", async () => {
    const stored = await hashPassword(PASSWORD, FAST);
    expect(await verifyPassword(stored, PASSWORD)).toBe(true);
    expect(await verifyPassword(stored, PASSWORD + " ")).toBe(false);
    expect(await verifyPassword(stored, "")).toBe(false);
  });

  it("never stores the password and salts every hash", async () => {
    const a = await hashPassword(PASSWORD, FAST);
    const b = await hashPassword(PASSWORD, FAST);
    expect(a).not.toBe(b);
    expect(a).not.toContain(PASSWORD);
    expect(a.startsWith("scrypt$1024$8$1$")).toBe(true);
  });

  it("treats visually identical Unicode spellings as one password", async () => {
    const stored = await hashPassword("café au lait 2026", FAST);
    expect(await verifyPassword(stored, "café au lait 2026")).toBe(true);
  });

  it("answers false, quickly, for a missing, malformed or hostile stored hash", async () => {
    for (const bad of [null, undefined, "", "plaintext", "scrypt$1$1$1$a$b", "bcrypt$10$x$y$z$w", "scrypt$1024$8$1$AAAA$AAAA", "scrypt$abc$8$1$AAAAAAAAAAAAAAAAAAAAAA$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"]) {
      expect(await verifyPassword(bad, PASSWORD)).toBe(false);
    }
    // A damaged row asking for a gigabyte of memory is refused rather than run.
    const huge = `scrypt$${2 ** 30}$8$1$AAAAAAAAAAAAAAAAAAAAAA$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA`;
    const t = Date.now();
    expect(await verifyPassword(huge, PASSWORD)).toBe(false);
    expect(Date.now() - t).toBeLessThan(500);
  });

  it("refuses to hash or check a password long enough to be a denial of service", async () => {
    const long = "x".repeat(MAX_PASSWORD_BYTES + 1);
    await expect(hashPassword(long, FAST)).rejects.toThrow();
    expect(await verifyPassword(await hashPassword(PASSWORD, FAST), long)).toBe(false);
  });

  it("flags a hash weaker than the current setting for upgrade", async () => {
    expect(needsRehash(await hashPassword(PASSWORD, FAST))).toBe(true);
    expect(needsRehash(await hashPassword(PASSWORD, FAST), FAST)).toBe(false);
    expect(needsRehash("garbage")).toBe(true);
    expect(DEFAULT_PARAMS.N).toBeGreaterThanOrEqual(1 << 16);
  });

  it("states what is wrong with a weak password", () => {
    expect(passwordProblem("short")).toMatch(/at least 12/);
    expect(passwordProblem("aaaaaaaaaaaaaaaa")).toMatch(/variety/);
    expect(passwordProblem("x".repeat(300))).toMatch(/at most/);
    expect(passwordProblem("jamesk-and-more-123", { email: "jamesk@kija.test" })).toMatch(/email/);
    expect(passwordProblem("jamesk@kija.test", { email: "jamesk@kija.test" })).toMatch(/email/);
    expect(passwordProblem(PASSWORD, { email: "a@kija.test" })).toBeNull();
  });

  it("gives the unknown-account check the same cost as a real one", async () => {
    const d = await dummyHash(FAST);
    expect(await verifyPassword(d, PASSWORD)).toBe(false);
    expect(await dummyHash(FAST)).toBe(d);
  });
});

describe("roles", () => {
  it("only names roles that exist, and each action's minimum is a real role", () => {
    for (const [action, role] of Object.entries(ACTIONS)) expect(isRole(role), action).toBe(true);
    expect(isRole("superuser")).toBe(false);
    expect(isRole(undefined)).toBe(false);
  });

  it("gives every role at least the power of the roles below it", () => {
    for (const action of Object.keys(ACTIONS) as Action[]) {
      let allowed = false;
      for (const role of ROLES) {
        if (can(role, action)) allowed = true;
        else expect(allowed, `${role} lost ${action}`).toBe(false);
      }
    }
  });

  it("keeps the decisions that matter with the people who should make them", () => {
    expect(can("viewer", "report.view")).toBe(true);
    expect(can("viewer", "report.view_internal")).toBe(false);
    expect(can("viewer", "lead.decide")).toBe(false);
    expect(can("sales", "lead.import")).toBe(true);
    expect(can("sales", "report.approve")).toBe(false);
    expect(can("sales", "report.share")).toBe(true);
    expect(can("analyst", "report.approve")).toBe(true);
    expect(can("analyst", "settings.change")).toBe(false);
    expect(can("creative_director", "settings.change")).toBe(false);
    expect(can("admin", "settings.change")).toBe(true);
    expect(can("admin", "staff.manage")).toBe(false);
    expect(can("owner", "staff.manage")).toBe(true);
    expect(atLeast("owner", "viewer")).toBe(true);
    expect(roleNeeded("settings.change")).toBe("admin");
  });
});

describe("sessions", () => {
  it("resolves a token to its person and stores only a hash of it", async () => {
    const u = await makeUser("analyst");
    const { token, expiresAt } = await createSession(db, { userId: u.id, organizationId, now: T0 });
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(expiresAt.getTime()).toBe(T0.getTime() + SESSION_TTL_MS);
    const resolved = await resolveSession(db, token, later(60_000));
    expect(resolved?.user).toMatchObject({ id: u.id, email: u.email, role: "analyst", organizationId });
    const rows = await eng(db).select().from(sessions).where(eq(sessions.userId, u.id));
    expect(rows).toHaveLength(1);
    expect(rows[0].id).not.toBe(token);
    expect(JSON.stringify(rows)).not.toContain(token);
  });

  it("returns null for every kind of wrong token, without saying which", async () => {
    expect(await resolveSession(db, undefined, T0)).toBeNull();
    expect(await resolveSession(db, "", T0)).toBeNull();
    expect(await resolveSession(db, "short", T0)).toBeNull();
    expect(await resolveSession(db, "A".repeat(43), T0)).toBeNull();
    expect(await resolveSession(db, "a b".padEnd(43, "c"), T0)).toBeNull();
  });

  it("ends at the expiry time, exactly", async () => {
    const u = await makeUser();
    const { token } = await createSession(db, { userId: u.id, organizationId, now: T0 });
    expect(await resolveSession(db, token, later(SESSION_TTL_MS - 1))).not.toBeNull();
    expect(await resolveSession(db, token, later(SESSION_TTL_MS))).toBeNull();
  });

  it("stops working when the person is disabled, without waiting for expiry", async () => {
    const u = await makeUser();
    const { token } = await createSession(db, { userId: u.id, organizationId, now: T0 });
    await eng(db).update(users).set({ disabled: true }).where(eq(users.id, u.id));
    expect(await resolveSession(db, token, later(1000))).toBeNull();
  });

  it("revokes one session, all of a person's sessions, and purges expired ones", async () => {
    const u = await makeUser();
    const a = await createSession(db, { userId: u.id, organizationId, now: T0 });
    const b = await createSession(db, { userId: u.id, organizationId, now: T0 });
    await revokeSession(db, a.token);
    expect(await resolveSession(db, a.token, T0)).toBeNull();
    expect(await resolveSession(db, b.token, T0)).not.toBeNull();
    expect(await revokeUserSessions(db, u.id)).toBe(1);
    expect(await resolveSession(db, b.token, T0)).toBeNull();

    const old = await createSession(db, { userId: u.id, organizationId, now: new Date(T0.getTime() - 2 * SESSION_TTL_MS) });
    const fresh = await createSession(db, { userId: u.id, organizationId, now: T0 });
    expect(await purgeExpiredSessions(db, T0)).toBeGreaterThanOrEqual(1);
    expect(await resolveSession(db, old.token, T0)).toBeNull();
    expect(await resolveSession(db, fresh.token, T0)).not.toBeNull();
  });
});

describe("sign-in", () => {
  it("signs in with the right email and password, ignoring case and spaces in the email", async () => {
    const u = await makeUser("admin");
    const res = await login({ email: `  ${u.email.toUpperCase()} ` });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.user).toMatchObject({ id: u.id, role: "admin" });
    expect(await resolveSession(db, res.token, later(1000))).not.toBeNull();
    const [row] = await eng(db).select({ lastLoginAt: users.lastLoginAt }).from(users).where(eq(users.id, u.id));
    expect(row.lastLoginAt?.getTime()).toBe(T0.getTime());
  });

  it("gives one answer for a wrong password, an unknown email, no password and a disabled account", async () => {
    const real = await makeUser();
    const noPassword = await makeUser();
    await eng(db).update(users).set({ passwordHash: null }).where(eq(users.id, noPassword.id));
    const disabled = await makeUser();
    await disableStaffUser(db, { email: disabled.email, now: T0 });

    const results = await Promise.all([
      login({ email: real.email, password: "wrong password entirely" }),
      login({ email: "nobody@kija.test" }),
      login({ email: noPassword.email }),
      login({ email: disabled.email }),
    ]);
    for (const r of results) expect(r).toEqual({ ok: false, reason: "invalid", message: LOGIN_REFUSED_MESSAGE });
  });

  it("refuses non-string and empty input without throwing", async () => {
    expect((await login({ email: "" })).ok).toBe(false);
    expect((await authenticate(db, { email: { $ne: null }, password: ["x"], addressHash: "a-obj", now: T0, params: FAST })).ok).toBe(false);
    expect((await authenticate(db, { email: undefined, password: undefined, addressHash: "a-undef", now: T0, params: FAST })).ok).toBe(false);
  });

  it("stops guessing at one account, even from many addresses, and even if the next guess is right", async () => {
    const u = await makeUser();
    for (let i = 0; i < LOGIN_LIMIT_PER_ACCOUNT; i++) {
      const r = await authenticate(db, { email: u.email, password: `guess number ${i} here`, addressHash: `spread-${u.id}-${i}`, now: T0, params: FAST });
      expect(r.ok).toBe(false);
    }
    const blocked = await authenticate(db, { email: u.email, password: PASSWORD, addressHash: `spread-${u.id}-fresh`, now: T0, params: FAST });
    expect(blocked).toMatchObject({ ok: false, reason: "rate_limited" });
    expect(blocked.ok === false && blocked.retryAfterSec).toBeGreaterThan(0);
    // The window passes and the person can sign in again.
    const ok = await authenticate(db, { email: u.email, password: PASSWORD, addressHash: `spread-${u.id}-later`, now: later(16 * 60_000), params: FAST });
    expect(ok.ok).toBe(true);
  });

  it("stops one address trying many accounts", async () => {
    const address = "one-noisy-address";
    for (let i = 0; i < LOGIN_LIMIT_PER_ADDRESS; i++) {
      await authenticate(db, { email: `target${i}@kija.test`, password: "whatever it is", addressHash: address, now: T0, params: FAST });
    }
    const u = await makeUser();
    const blocked = await authenticate(db, { email: u.email, password: PASSWORD, addressHash: address, now: T0, params: FAST });
    expect(blocked).toMatchObject({ ok: false, reason: "rate_limited" });
  });

  it("stops writing counters once an address is blocked, so made-up emails cannot pile up rows", async () => {
    const address = "flooding-address";
    for (let i = 0; i < LOGIN_LIMIT_PER_ADDRESS; i++) {
      await authenticate(db, { email: `flood${i}@kija.test`, password: "some wrong guess", addressHash: address, now: T0, params: FAST });
    }
    const accountRows = async () => (await eng(db).select({ key: rateLimits.key }).from(rateLimits).where(like(rateLimits.key, "login:acct:%"))).length;
    const before = await accountRows();
    for (let i = 0; i < 25; i++) {
      const r = await authenticate(db, { email: `more${i}@kija.test`, password: "some wrong guess", addressHash: address, now: T0, params: FAST });
      expect(r).toMatchObject({ ok: false, reason: "rate_limited" });
    }
    expect(await accountRows()).toBe(before);
  });

  it("a blocked address cannot push a real account toward its own lockout", async () => {
    const u = await makeUser();
    const address = "blocked-address-for-real-account";
    for (let i = 0; i < LOGIN_LIMIT_PER_ADDRESS; i++) {
      await authenticate(db, { email: `pad${i}-${u.id}@kija.test`, password: "some wrong guess", addressHash: address, now: T0, params: FAST });
    }
    for (let i = 0; i < LOGIN_LIMIT_PER_ACCOUNT + 5; i++) {
      await authenticate(db, { email: u.email, password: "some wrong guess", addressHash: address, now: T0, params: FAST });
    }
    // The real person, from their own address, is not locked out by someone else's blocked attempts.
    const ok = await authenticate(db, { email: u.email, password: PASSWORD, addressHash: `own-${u.id}`, now: T0, params: FAST });
    expect(ok.ok).toBe(true);
  });

  it("touching the audit chain reads it and writes nothing", async () => {
    const count = async () => (await eng(db).select({ seq: auditLog.seq }).from(auditLog).where(eq(auditLog.organizationId, organizationId))).length;
    const before = await count();
    await touchAuditChain(db, organizationId);
    expect(await count()).toBe(before);
    expect((await verifyAuditChain(db, organizationId)).ok).toBe(true);
  });

  it("records sign-ins and refusals on real accounts in an intact audit chain, never a password or a guess", async () => {
    const u = await makeUser();
    await login({ email: u.email, password: "a guess that is wrong" });
    await login({ email: u.email });
    const rows = await eng(db).select().from(auditLog).where(eq(auditLog.targetId, u.id));
    const actions = rows.map((r) => r.action);
    expect(actions).toContain("staff.create");
    expect(actions).toContain("auth.login_failed");
    expect(actions).toContain("auth.login");
    const everything = JSON.stringify(await eng(db).select().from(auditLog));
    expect(everything).not.toContain(PASSWORD);
    expect(everything).not.toContain("a guess that is wrong");
    expect(await verifyAuditChain(db, organizationId)).toMatchObject({ ok: true });
  });

  it("upgrades an older, cheaper hash after a correct sign-in", async () => {
    const u = await makeUser();
    const weaker = await hashPassword(PASSWORD, { N: 512, r: 8, p: 1 });
    await eng(db).update(users).set({ passwordHash: weaker }).where(eq(users.id, u.id));
    expect((await login({ email: u.email })).ok).toBe(true);
    const [row] = await eng(db).select({ h: users.passwordHash }).from(users).where(eq(users.id, u.id));
    expect(row.h).not.toBe(weaker);
    expect(row.h?.startsWith("scrypt$1024$")).toBe(true);
    expect((await login({ email: u.email, addressHash: "after-upgrade" })).ok).toBe(true);
  });
});

describe("staff accounts", () => {
  it("validates before creating anything", async () => {
    const base = { name: "X", role: "sales" as const, password: PASSWORD, params: FAST };
    await expect(createStaffUser(db, { ...base, email: "not-an-email" })).rejects.toBeInstanceOf(StaffError);
    await expect(createStaffUser(db, { ...base, email: "ok@kija.test", name: "  " })).rejects.toThrow(/name/);
    await expect(createStaffUser(db, { ...base, email: "ok@kija.test", password: "short" })).rejects.toThrow(/12/);
    await expect(createStaffUser(db, { ...base, email: "ok@kija.test", role: "root" as never })).rejects.toThrow(/role/);
  });

  it("refuses a second account with the same email, in any letter case", async () => {
    const u = await makeUser();
    await expect(createStaffUser(db, { email: u.email.toUpperCase(), name: "Dup", role: "viewer", password: PASSWORD, params: FAST })).rejects.toThrow(/already exists/);
  });

  it("signs a person out everywhere when their password changes", async () => {
    const u = await makeUser();
    const first = await login({ email: u.email, addressHash: "pw-change" });
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    await setStaffPassword(db, { email: u.email, password: "a brand new passphrase", now: later(1000), params: FAST });
    expect(await resolveSession(db, first.token, later(2000))).toBeNull();
    expect((await login({ email: u.email, addressHash: "pw-old" })).ok).toBe(false);
    expect((await login({ email: u.email, password: "a brand new passphrase", addressHash: "pw-new" })).ok).toBe(true);
    await expect(setStaffPassword(db, { email: "ghost@kija.test", password: PASSWORD, params: FAST })).rejects.toThrow(/No user/);
  });

  it("disabling an account ends its sessions and blocks sign-in", async () => {
    const u = await makeUser();
    const s = await login({ email: u.email, addressHash: "dis-1" });
    if (!s.ok) throw new Error("setup");
    await disableStaffUser(db, { email: u.email, now: later(1000) });
    expect(await resolveSession(db, s.token, later(2000))).toBeNull();
    expect((await login({ email: u.email, addressHash: "dis-2" })).ok).toBe(false);
  });
});

describe("where sign-in sends you next", () => {
  it("keeps a path inside the studio", () => {
    for (const ok of ["/studio", "/studio/reports", "/studio/reports/rpt_abc123", "/studio/leads?status=new&q=boots", "/studio/usage"]) expect(safeNextPath(ok)).toBe(ok);
  });

  it("falls back to the studio home for anything that could leave it", () => {
    const hostile = [
      "https://evil.test/studio",
      "//evil.test",
      "/\\evil.test",
      "/studio//evil.test",
      "/studio/../../etc/passwd",
      "/studio/%2f%2fevil.test",
      "/studio%0d%0aSet-Cookie:x=1",
      "/studiox",
      "/studio evil",
      "/studio/\u202eabc",
      "javascript:alert(1)",
      "/api/v1/anything",
      "/studio/login",
      "/studio/login?next=/studio",
      "",
      undefined,
      null,
      ["/studio"],
      "/studio/" + "a".repeat(400),
    ];
    for (const h of hostile) expect(safeNextPath(h), String(h)).toBe("/studio");
  });
});
