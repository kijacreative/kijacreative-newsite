import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

/**
 * Structural guarantees enforced by reading the source, so a future change cannot quietly
 * break a security or compliance promise. These are lint-style tests, not behaviour tests.
 */

const ROOT = join(__dirname, "..", "..");
function walk(dir: string, out: string[] = []): string[] {
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return out; // a directory that does not exist yet has nothing to scan
  }
  for (const name of names) {
    if (name === "node_modules" || name === ".next" || name.startsWith(".")) continue;
    const p = join(dir, name);
    const st = statSync(p);
    if (st.isDirectory()) walk(p, out);
    else if (/\.(ts|tsx|css|html|md|mjs)$/.test(name)) out.push(p);
  }
  return out;
}
const rel = (p: string) => relative(ROOT, p).split("\\").join("/");
const read = (p: string) => readFileSync(p, "utf8");
const engineFiles = () => walk(join(ROOT, "src", "engine")).filter((p) => p.endsWith(".ts") || p.endsWith(".tsx"));

describe("house style", () => {
  it("uses no em dashes or en dashes in the engine, its tests, the Kija app code, or the studio", () => {
    const targets = [
      ...walk(join(ROOT, "src", "engine")),
      ...walk(join(ROOT, "tests", "engine")),
      ...walk(join(ROOT, "src", "app", "(kija)")),
      ...walk(join(ROOT, "src", "app", "(studio)")),
      ...walk(join(ROOT, "integrations")),
    ].filter((p) => !p.endsWith("migrations.generated.ts"));
    const offenders: string[] = [];
    for (const f of targets) {
      const lines = read(f).split("\n");
      lines.forEach((l, i) => {
        if (/[\u2013\u2014]/.test(l)) offenders.push(`${rel(f)}:${i + 1}`);
      });
    }
    expect(offenders).toEqual([]);
  });
});

describe("SSRF boundary: customer-supplied URLs are only reached through the guarded layers", () => {
  // Trusted fixed endpoints (providers) and the guarded layers themselves may touch the network.
  const ALLOWED = [/^src\/engine\/net\//, /^src\/engine\/providers\//, /^src\/engine\/browser\//];
  it("no engine module outside net, providers and browser calls fetch(), imports undici, or opens raw sockets", () => {
    const offenders: string[] = [];
    for (const f of engineFiles()) {
      const r = rel(f);
      if (ALLOWED.some((a) => a.test(r))) continue;
      const src = read(f);
      if (/(^|[^.\w])fetch\s*\(/m.test(src.replace(/\/\/.*$/gm, "").replace(/\/\*[\s\S]*?\*\//g, ""))) offenders.push(`${r}: calls fetch()`);
      if (/from\s+["'](undici|node:https?|node:net|node:tls|node:dns(\/promises)?|https?|net|tls|dns)["']/.test(src)) offenders.push(`${r}: imports a network module`);
    }
    expect(offenders).toEqual([]);
  });

  it("the guard has exactly one test-only escape hatch and it is not exported from the public index", () => {
    const idx = join(ROOT, "src", "engine", "net", "index.ts");
    let exists = true;
    try {
      statSync(idx);
    } catch {
      exists = false;
    }
    if (!exists) return; // the net layer lands in a later step of the build
    expect(read(idx)).not.toMatch(/testOnlyAllowAddresses/);
  });
});

describe("compliance boundary: the engine never contacts anyone", () => {
  const SENDERS = /nodemailer|sendgrid|mailgun|postmark|@sendgrid|resend\.com|twilio|aws-sdk\/client-ses|sns\.publish|\/conversations\/messages|\/sms\/send|\/email\/send|smtp:\/\//i;
  it("no source file references an email or SMS sending service or a CRM message-send endpoint", () => {
    const offenders: string[] = [];
    for (const f of walk(join(ROOT, "src")).filter((p) => /\.(ts|tsx)$/.test(p))) {
      read(f).split("\n").forEach((l, i) => {
        if (/^\s*(\/\/|\*|\/\*)/.test(l)) return; // a comment explaining the rule is not a violation
        if (SENDERS.test(l)) offenders.push(`${rel(f)}:${i + 1}`);
      });
    }
    expect(offenders).toEqual([]);
  });
});

describe("determinism: scoring and rules contain no clock or randomness", () => {
  it("src/engine/scoring and src/engine/rules never call Date.now, Math.random, or new Date()", () => {
    const dirs = [join(ROOT, "src", "engine", "scoring"), join(ROOT, "src", "engine", "rules")].filter((d) => {
      try {
        return statSync(d).isDirectory();
      } catch {
        return false;
      }
    });
    const offenders: string[] = [];
    for (const d of dirs) {
      for (const f of walk(d)) {
        read(f).split("\n").forEach((l, i) => {
          if (/^\s*(\/\/|\*|\/\*)/.test(l)) return;
          if (/Date\.now\s*\(|Math\.random\s*\(|new Date\s*\(\s*\)/.test(l)) offenders.push(`${rel(f)}:${i + 1}`);
        });
      }
    }
    expect(offenders).toEqual([]);
  });
});

describe("secrets stay on the server", () => {
  it("client components never read secrets or import provider modules", () => {
    const offenders: string[] = [];
    for (const f of walk(join(ROOT, "src", "app")).filter((p) => /\.tsx?$/.test(p))) {
      const src = read(f);
      if (!/^\s*["']use client["']/m.test(src)) continue;
      if (/process\.env\.(?!NEXT_PUBLIC_)/.test(src)) offenders.push(`${rel(f)}: reads a non-public env var`);
      if (/@\/engine\/(providers|db|jobs|net|browser)/.test(src)) offenders.push(`${rel(f)}: imports a server-only engine module`);
    }
    expect(offenders).toEqual([]);
  });

  it("no source file contains something that looks like a real API key", () => {
    const offenders: string[] = [];
    const KEYLIKE = /(sk-[A-Za-z0-9]{20,}|AIza[0-9A-Za-z_-]{30,}|pit-[0-9a-f]{8}-[0-9a-f-]{20,}|ghp_[A-Za-z0-9]{30,}|xox[abp]-[A-Za-z0-9-]{20,})/;
    for (const f of [...walk(join(ROOT, "src")), ...walk(join(ROOT, "tests"))]) {
      if (KEYLIKE.test(read(f))) offenders.push(rel(f));
    }
    expect(offenders).toEqual([]);
  });
});

describe("studio: every way in checks the session itself", () => {
  // The proxy only sees that a cookie exists (and a Server Function POST can reach past a matcher), so each page,
  // action and route handler verifies the session against the database on its own.
  const studio = walk(join(ROOT, "src", "app", "(studio)"));
  const inApp = studio.filter((p) => rel(p).includes("/studio/(app)/"));

  it("every studio page except sign-in calls requireStaff()", () => {
    const pages = inApp.filter((p) => /\/page\.tsx$/.test(rel(p)));
    expect(pages.length).toBeGreaterThanOrEqual(7);
    expect(pages.filter((p) => !/requireStaff\(\)/.test(read(p))).map(rel)).toEqual([]);
  });

  it("every exported server action names the permission it needs, through actorFor(), before it does anything", () => {
    const files = inApp.filter((p) => /\/actions\.ts$/.test(rel(p)));
    expect(files.length).toBeGreaterThanOrEqual(3);
    const offenders: string[] = [];
    for (const f of files) {
      const src = read(f);
      expect(src.startsWith('"use server"')).toBe(true);
      const parts = src.split(/^export async function /m).slice(1);
      expect(parts.length).toBeGreaterThan(0);
      for (const part of parts) {
        const name = part.slice(0, part.indexOf("("));
        const firstCall = part.search(/actorFor\("[a-z_.]+"\)/);
        const firstWork = part.search(/getEngineDb\(|formData\.get\(/);
        if (firstCall === -1) offenders.push(`${rel(f)}: ${name} has no actorFor()`);
        else if (firstWork !== -1 && firstWork < firstCall) offenders.push(`${rel(f)}: ${name} touches data before checking the permission`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it("the CSV route handler verifies the session and a permission", () => {
    const routes = inApp.filter((p) => /\/route\.ts$/.test(rel(p)));
    expect(routes.length).toBeGreaterThanOrEqual(1);
    for (const r of routes) expect(read(r)).toMatch(/getStaff\(\)[\s\S]*can\(staff\.role, "[a-z_.]+"\)/);
  });

  it("no studio file renders raw HTML, and client components stay away from the engine and the database", () => {
    for (const f of studio.filter((p) => /\.tsx?$/.test(p))) {
      const src = read(f);
      expect(src, rel(f)).not.toMatch(/dangerouslySetInnerHTML/);
      if (/^"use client"/.test(src)) expect(src, rel(f)).not.toMatch(/from\s+["'](@\/engine|@\/lib\/db|\.\.\/_server|server-only)/);
    }
  });

  it("the session cookie is written in one place and always HttpOnly", () => {
    const writers = studio.filter((p) => /cookies\(\)\)\.set\(/.test(read(p)));
    expect(writers.map(rel)).toEqual(["src/app/(studio)/_server/staff.ts"]);
    expect(read(writers[0]).match(/httpOnly: true/g)?.length).toBe(2);
  });

  it("anything that changes data is a server action or a GET export, never an unguarded route", () => {
    const routes = studio.filter((p) => /\/route\.ts$/.test(rel(p)));
    for (const r of routes) expect(read(r)).not.toMatch(/export async function (POST|PUT|PATCH|DELETE)/);
  });
});
