import { NextResponse } from "next/server";
import { can } from "@/engine/auth/permissions";
import { appendAudit } from "@/engine/db/audit-log";
import { getEngineDb } from "@/engine/db/runtime";
import { PROSPECT_STATUSES } from "@/engine/db/schema";
import { exportProspectsCsv } from "@/engine/leads/store";
import { getStaff } from "../../../../_server/staff";

export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" } as const;

/**
 * CSV of leads for review or hand-off. The proxy only checks a cookie exists, so the session is verified here.
 * Suppressed leads are never included and no phone number or email is in the file.
 */
export async function GET(request: Request) {
  const staff = await getStaff();
  if (!staff) return NextResponse.json({ error: "unauthorized" }, { status: 401, headers: NO_STORE });
  if (!can(staff.role, "lead.export")) return NextResponse.json({ error: "forbidden" }, { status: 403, headers: NO_STORE });

  const sp = new URL(request.url).searchParams;
  const status = PROSPECT_STATUSES.find((s) => s === sp.get("status"));
  const q = (sp.get("q") ?? "").slice(0, 100);
  const db = await getEngineDb();
  const csv = await exportProspectsCsv(db, staff.organizationId, { status, q: q || undefined, sort: "name" });
  const now = new Date();
  await appendAudit(db, { organizationId: staff.organizationId, actor: staff.id, action: "leads.export", data: { status: status ?? "all", rows: Math.max(0, csv.split("\r\n").length - 2) } }, now);
  return new NextResponse(csv, {
    headers: { ...NO_STORE, "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="kija-leads-${now.toISOString().slice(0, 10)}.csv"` },
  });
}
