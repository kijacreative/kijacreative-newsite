/**
 * Staff and report administration from the command line, for someone with access to the server.
 *
 *   npm run studio -- create-staff --email you@kijacreative.com --name "Your Name" --role owner
 *   npm run studio -- set-password --email you@kijacreative.com
 *   npm run studio -- disable --email you@kijacreative.com
 *   npm run studio -- import-report path/to/report.internal.json   (from rebuild-pilot.ts: the studio keeps the internal brief, so
 *                                                                    give it the .internal.json file, never the client copy)
 *   npm run studio -- verify-audit
 *
 * Passwords are read from a hidden prompt, or from standard input with --password-stdin. They are never taken from an
 * argument, because arguments end up in shell history and process lists. It uses the same database as the app
 * (DATABASE_URL, or the embedded PGlite directory). The npm script passes --conditions=react-server, which makes the
 * app's `server-only` guard a no-op outside Next; running this file with plain tsx fails on that guard.
 */
import { createInterface } from "node:readline";
import { Writable } from "node:stream";
import { ROLES, type Role } from "../src/engine/db/schema";
import { createStaffUser, disableStaffUser, ensureStaffOrg, setStaffPassword, StaffError } from "../src/engine/auth/staff";
import { appendAudit, verifyAuditChain } from "../src/engine/db/audit-log";
import { getEngineDb } from "../src/engine/db/runtime";
import { saveReport } from "../src/engine/reports/store";
import { reportProblem } from "../src/engine/reports/validate";
import type { ReportDocument } from "../src/engine/reports/types";
import { readJson } from "./read-json";

const args = process.argv.slice(2);
const command = args[0];
const flag = (name: string) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const c of process.stdin) chunks.push(c as Buffer);
  return Buffer.concat(chunks).toString("utf8").replace(/\r?\n$/, "");
}

function promptHidden(question: string): Promise<string> {
  return new Promise((resolve) => {
    let muted = false;
    const out = new Writable({ write: (chunk, _enc, cb) => (muted ? cb() : (process.stderr.write(chunk), cb())) });
    const rl = createInterface({ input: process.stdin, output: out, terminal: true });
    rl.question(question, (answer) => {
      rl.close();
      process.stderr.write("\n");
      resolve(answer);
    });
    muted = true;
  });
}

async function readPassword(): Promise<string> {
  if (args.includes("--password-stdin")) return readStdin();
  if (!process.stdin.isTTY) throw new StaffError("No terminal to ask for a password. Use --password-stdin and pipe it in.");
  process.stderr.write("Password: ");
  const first = await promptHidden("");
  process.stderr.write("Repeat it: ");
  const second = await promptHidden("");
  if (first !== second) throw new StaffError("The two passwords do not match.");
  return first;
}

const need = (name: string) => {
  const v = flag(name);
  if (!v) throw new StaffError(`Missing --${name}.`);
  return v;
};

async function main() {
  const db = await getEngineDb();
  switch (command) {
    case "create-staff": {
      const role = (flag("role") ?? "viewer") as Role;
      if (!(ROLES as readonly string[]).includes(role)) throw new StaffError(`Role must be one of: ${ROLES.join(", ")}.`);
      const { id } = await createStaffUser(db, { email: need("email"), name: need("name"), role, password: await readPassword() });
      console.log(`Created ${role} ${id}.`);
      return;
    }
    case "set-password":
      await setStaffPassword(db, { email: need("email"), password: await readPassword() });
      console.log("Password changed. That person has been signed out everywhere.");
      return;
    case "disable":
      await disableStaffUser(db, { email: need("email") });
      console.log("Disabled. Their sessions have ended.");
      return;
    case "import-report": {
      const path = args[1];
      if (!path) throw new StaffError("Give the path to a report file.");
      const doc = readJson<unknown>(path);
      const problem = reportProblem(doc);
      if (problem) throw new StaffError(problem);
      const organizationId = await ensureStaffOrg(db);
      const { id } = await saveReport(db, { organizationId, doc: doc as ReportDocument, createdBy: "cli" });
      await appendAudit(db, { organizationId, actor: "cli", action: "report.import", targetType: "report", targetId: id, data: { file: path.split("/").pop() } });
      console.log(`Stored as a draft. Review it at /studio/reports/${id}`);
      return;
    }
    case "verify-audit": {
      const organizationId = await ensureStaffOrg(db);
      const res = await verifyAuditChain(db, organizationId);
      console.log(res.ok ? `Audit log intact: ${res.checked} entries.` : `Audit log BROKEN at entry ${res.brokenAtSeq} of ${res.checked}.`);
      if (!res.ok) process.exitCode = 1;
      return;
    }
    default:
      console.error("Commands: create-staff, set-password, disable, import-report, verify-audit. See the comment at the top of scripts/studio.ts.");
      process.exitCode = 2;
  }
}

main()
  .catch((err) => {
    console.error(err instanceof StaffError ? `Error: ${err.message}` : `Failed: ${err instanceof Error ? err.message : "unknown error"}`);
    process.exitCode = 1;
  })
  .finally(() => setTimeout(() => process.exit(process.exitCode ?? 0), 50));
