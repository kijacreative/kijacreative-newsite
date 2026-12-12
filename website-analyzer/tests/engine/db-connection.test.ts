import { describe, expect, it } from "vitest";
import { resolvePgConnection } from "@/lib/db/connection";
import { DatabaseUnavailableError, safeDbErrorCode } from "@/lib/db/errors";

const HOSTED = "postgres://app:test-password%40x@db.example.test/neondb";
const UNVERIFIED = { rejectUnauthorized: false };

describe("resolvePgConnection: the SSL setting is decided here, never left to the URL", () => {
  it("a hosted URL with ?sslmode=require is encrypted but not certificate-verified, and the setting leaves the URL", () => {
    const r = resolvePgConnection(`${HOSTED}?sslmode=require`);
    expect(r.ssl).toEqual(UNVERIFIED);
    expect(r.connectionString).toBe(HOSTED);
  });

  it("keeps the user, the encoded password, the port, the database and the other settings untouched", () => {
    const url = "postgres://app.abcd:p%2Fw%3Fd%40x@pooler.example.test:6543/postgres";
    const r = resolvePgConnection(`${url}?sslmode=require&pgbouncer=true&application_name=kija`);
    expect(r.connectionString).toBe(`${url}?pgbouncer=true&application_name=kija`);
    expect(r.ssl).toEqual(UNVERIFIED);
  });

  it("removes every SSL setting a URL can carry", () => {
    const r = resolvePgConnection(`${HOSTED}?sslmode=prefer&sslcert=a&sslkey=b&sslrootcert=c&uselibpqcompat=true&sslcompat=1&ssl=true&connect_timeout=5`);
    expect(r.connectionString).toBe(`${HOSTED}?connect_timeout=5`);
  });

  it("require, prefer, allow and no-verify all mean encrypted and not verified on a hosted host", () => {
    for (const mode of ["require", "prefer", "allow", "no-verify", "REQUIRE"]) expect(resolvePgConnection(`${HOSTED}?sslmode=${mode}`).ssl).toEqual(UNVERIFIED);
  });

  it("verify-ca and verify-full ask for verification, and that is honoured", () => {
    for (const mode of ["verify-ca", "verify-full"]) expect(resolvePgConnection(`${HOSTED}?sslmode=${mode}`).ssl).toEqual({ rejectUnauthorized: true });
  });

  it("disable means no encryption", () => {
    expect(resolvePgConnection(`${HOSTED}?sslmode=disable`).ssl).toBe(false);
    expect(resolvePgConnection(`${HOSTED}?ssl=false`).ssl).toBe(false);
  });

  it("a hosted URL with no SSL setting is still encrypted, as before", () => {
    const r = resolvePgConnection(HOSTED);
    expect(r.ssl).toEqual(UNVERIFIED);
    expect(r.connectionString).toBe(HOSTED);
  });

  it("this machine gets no encryption unless the URL asks for it", () => {
    for (const host of ["localhost", "127.0.0.1", "[::1]"]) {
      expect(resolvePgConnection(`postgres://u:p@${host}:5432/db`).ssl).toBeUndefined();
      expect(resolvePgConnection(`postgres://u:p@${host}:5432/db?sslmode=prefer`).ssl).toBeUndefined();
      expect(resolvePgConnection(`postgres://u:p@${host}:5432/db?sslmode=require`).ssl).toEqual(UNVERIFIED);
    }
    expect(resolvePgConnection("postgres:///db?host=/var/run/postgresql").ssl).toBeUndefined();
  });

  it("a host that only starts with 'localhost' is not this machine", () => {
    expect(resolvePgConnection("postgres://u:p@localhost.example.com/db").ssl).toEqual(UNVERIFIED);
    expect(resolvePgConnection("postgres://localhost:p@db.example.com/db").ssl).toEqual(UNVERIFIED);
  });

  it("a value pasted with quotes or spaces around it still works", () => {
    expect(resolvePgConnection(`  "${HOSTED}?sslmode=require"\n`).connectionString).toBe(HOSTED);
    expect(resolvePgConnection(`'${HOSTED}'`).connectionString).toBe(HOSTED);
  });
});

describe("safeDbErrorCode", () => {
  it("returns a Postgres or Node error code, found on the error or on what caused it", () => {
    expect(safeDbErrorCode(Object.assign(new Error("x"), { code: "28P01" }))).toBe("28P01");
    expect(safeDbErrorCode(Object.assign(new Error("x"), { code: "SELF_SIGNED_CERT_IN_CHAIN" }))).toBe("SELF_SIGNED_CERT_IN_CHAIN");
    expect(safeDbErrorCode(new Error("Failed query", { cause: Object.assign(new Error("inner"), { code: "ECONNREFUSED" }) }))).toBe("ECONNREFUSED");
  });

  it("never returns free text, so a message, host or password cannot travel in it", () => {
    expect(safeDbErrorCode(Object.assign(new Error("x"), { code: "password authentication failed for user app" }))).toBe("UNKNOWN");
    expect(safeDbErrorCode(Object.assign(new Error("x"), { code: "postgres://app:pw@host/db" }))).toBe("UNKNOWN");
    expect(safeDbErrorCode(new Error("getaddrinfo ENOTFOUND db.example.test"))).toBe("UNKNOWN");
    expect(safeDbErrorCode(null)).toBe("UNKNOWN");
    expect(safeDbErrorCode("boom")).toBe("UNKNOWN");
  });

  it("DatabaseUnavailableError carries the code and no cause text in its own message", () => {
    const err = new DatabaseUnavailableError("28P01", { cause: new Error("password authentication failed for user app") });
    expect(err.code).toBe("28P01");
    expect(err.message).toBe("The database is unavailable (28P01).");
  });
});
