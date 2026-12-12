/**
 * How to connect node-postgres to the database named by DATABASE_URL.
 *
 * Hosted Postgres providers (Neon, Supabase, Vercel Postgres) hand out URLs that end in `?sslmode=require`. node-postgres
 * reads that setting from the URL and lets it OVERRIDE the `ssl` option passed next to it, and since pg 8.16 it reads
 * `require` as "verify the certificate and the host name". So an `ssl: { rejectUnauthorized: false }` option set in code
 * was silently ignored for exactly the URLs this app is given, and the first query failed on any provider whose
 * certificate chain or pooler address does not verify.
 *
 * This module removes every SSL setting from the URL and decides it in one place, using the meaning libpq and every
 * hosted-provider guide give the words:
 *
 *   disable                       no encryption
 *   require, prefer, allow,       encrypted, certificate not verified (what the providers' own guides use)
 *   no-verify
 *   verify-ca, verify-full        encrypted and verified against the system's trusted authorities
 *   (nothing)                     encrypted, not verified, unless the host is this machine, which gets no encryption
 *
 * Not verifying the certificate keeps the connection private from passive listeners but not from someone who can
 * intercept it. docs/security-model.md says to switch to `sslmode=verify-full` before storing anything sensitive.
 *
 * Pure and free of imports so it can be tested without a database.
 */

export type PgSsl = false | { rejectUnauthorized: boolean } | undefined;

export type PgConnection = {
  /** The URL with its SSL settings removed. The user, password, host, port, database and other settings are untouched. */
  connectionString: string;
  ssl: PgSsl;
};

const SSL_PARAMS = ["sslmode", "ssl", "sslcert", "sslkey", "sslrootcert", "sslcompat", "uselibpqcompat"];
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);

export function resolvePgConnection(raw: string): PgConnection {
  const trimmed = raw.trim().replace(/^(["'])(.*)\1$/, "$2").trim(); // a value pasted with quotes around it
  const queryAt = trimmed.indexOf("?");
  const base = queryAt === -1 ? trimmed : trimmed.slice(0, queryAt);
  const params = new URLSearchParams(queryAt === -1 ? "" : trimmed.slice(queryAt + 1));

  let mode = (params.get("sslmode") ?? "").toLowerCase();
  if (!mode) {
    const legacy = (params.get("ssl") ?? "").toLowerCase();
    if (legacy === "true" || legacy === "1") mode = "require";
    else if (legacy === "false" || legacy === "0") mode = "disable";
  }
  for (const key of SSL_PARAMS) params.delete(key);

  const socketHost = params.get("host") ?? "";
  const local = hostOf(base) === "" ? socketHost === "" || socketHost.startsWith("/") : LOCAL_HOSTS.has(hostOf(base));

  let ssl: PgSsl;
  if (mode === "disable") ssl = false;
  else if (mode === "verify-ca" || mode === "verify-full") ssl = { rejectUnauthorized: true };
  else if (local && (mode === "" || mode === "prefer" || mode === "allow")) ssl = undefined;
  else ssl = { rejectUnauthorized: false };

  const query = params.toString();
  return { connectionString: query ? `${base}?${query}` : base, ssl };
}

/** The host named in a postgres URL, lowercased, or "" when there is none (a socket path) or it cannot be read. */
function hostOf(base: string): string {
  const match = /^[a-z][a-z0-9+.-]*:\/\/(?:[^/@]*@)?(\[[^\]]*\]|[^/:?#]*)/i.exec(base);
  return match ? match[1].toLowerCase() : "";
}
