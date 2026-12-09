import { labelRole } from "../_server/staff";

export const fmtDate = (d: Date | string | null | undefined) =>
  d ? new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeStyle: "short", timeZone: "UTC" }).format(new Date(d)) + " UTC" : "None";

export const fmtUsd = (n: number) => `$${n.toFixed(2)}`;

/** A status shown as words with a shape, never as colour alone. */
export function Badge({ tone, children }: { tone: "good" | "warn" | "bad" | "info" | "dim"; children: React.ReactNode }) {
  return <span className={`st-badge st-badge--${tone}`}>{children}</span>;
}

const REPORT_TONE = { draft: "warn", in_review: "warn", approved: "info", published: "good", retired: "dim" } as const;
export const ReportBadge = ({ status }: { status: keyof typeof REPORT_TONE }) => <Badge tone={REPORT_TONE[status]}>{status.replace("_", " ")}</Badge>;

export function NoAccess({ role, needs }: { role: string; needs: string }) {
  return (
    <section className="st-card" aria-labelledby="noaccess">
      <h1 id="noaccess" className="st-h1">Not available to your role</h1>
      <p>You are signed in as {labelRole(role)}. This screen needs {labelRole(needs)} or above. Ask an owner if you need it.</p>
    </section>
  );
}

/** The audit log keeps stable codes; a person reads words. Unknown codes are shown as they are rather than guessed at. */
const ACTION_WORDS: Record<string, string> = {
  "auth.login": "Signed in",
  "auth.logout": "Signed out",
  "auth.login_failed": "Failed sign-in attempt",
  "auth.rate_limited": "Sign-in attempts paused after too many tries",
  "leads.import": "Imported leads",
  "leads.export": "Exported leads",
  "lead.status": "Changed a lead's status",
  "suppression.add": "Added to the suppression list",
  "report.approve": "Approved a report",
  "report.publish": "Published a report",
  "report.retire": "Retired a report",
  "report.share.create": "Created a report link",
  "report.share.revoke": "Revoked a report link",
  "settings.budget": "Changed budgets or switches",
  "staff.create": "Created a staff account",
  "staff.disable": "Disabled a staff account",
  "staff.password_set": "Set a staff password",
  "crm.push": "Sent an approved lead to the CRM",
  "crm.push_failed": "A CRM hand-off failed",
};
export const describeAction = (code: string): string => ACTION_WORDS[code] ?? code;
