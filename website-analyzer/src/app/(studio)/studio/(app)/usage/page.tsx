import type { Metadata } from "next";
import { connection } from "next/server";
import { can, roleNeeded } from "@/engine/auth/permissions";
import { getEngineDb } from "@/engine/db/runtime";
import { usageSummary } from "@/engine/jobs/budget";
import { KILL_SWITCHES, paidServicesOpen, settingsView } from "@/engine/jobs/budget-admin";
import { findPublicOrg } from "@/engine/scan/org";
import { ActionForm } from "../../../_components/ActionForm";
import { Badge, fmtDate, fmtUsd, NoAccess } from "../../../_components/bits";
import { requireStaff } from "../../../_server/staff";
import { saveBudgetsAction, saveSwitchesAction } from "./actions";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Usage and limits" };

const DAYS = 30;

export default async function UsagePage() {
  await connection();
  const staff = await requireStaff();
  if (!can(staff.role, "usage.view")) return <NoAccess role={staff.role} needs={roleNeeded("usage.view")} />;
  const db = await getEngineDb();
  const editable = can(staff.role, "settings.change");
  const publicOrg = await findPublicOrg(db);
  const [own, pub, rows] = await Promise.all([
    settingsView(db, staff.organizationId),
    publicOrg ? settingsView(db, publicOrg) : null,
    usageSummary(db, staff.organizationId, new Date(new Date().getTime() - DAYS * 86_400_000)),
  ]);
  const b = own.budget;
  // A switch counts as on if either organization has it on, so a stray hand edit can never read as "off" here.
  const isOn = (key: string) => Boolean(b.killSwitches[key] || pub?.budget.killSwitches[key]);
  const total = rows.reduce((a, r) => a + r.costUsd, 0);

  return (
    <>
      <h1 className="st-h1">Usage and limits</h1>
      <p className="st-dim">Paid services are closed until a budget is set, and every call is checked against it. Free measurements never cost anything. Contacting a business is never automatic and is not controlled here.</p>

      <section className="st-card" aria-labelledby="budgets">
        <h2 id="budgets" className="st-h2">Budgets for staff-run analyses</h2>
        <p>{paidServicesOpen(b) ? <Badge tone="warn">Paid services are open within these caps</Badge> : <Badge tone="dim">Paid services are closed</Badge>}{" "}
          <span className="st-dim">{own.configured ? `Last changed ${fmtDate(own.updatedAt)}` : "Never configured. This is the safe default."}</span></p>
        {editable ? (
          <ActionForm action={saveBudgetsAction} submit="Save budgets" tone="primary">
            <div className="st-inline">
              <Money name="daily" label="Daily total (USD)" value={b.dailyUsdCap} />
              <Money name="quick" label="Per Quick Scan" value={b.perScanUsdCap.quick} />
              <Money name="competitive" label="Per Competitive Analysis" value={b.perScanUsdCap.competitive} />
              <Money name="growth" label="Per Growth Intelligence Report" value={b.perScanUsdCap.growth} />
            </div>
            <p className="st-fine">Zero keeps that level closed. A per-analysis cap cannot be higher than the daily total. The public scan does not use these: it makes no paid calls.</p>
          </ActionForm>
        ) : (
          <dl className="st-facts">
            <div><dt>Daily total</dt><dd>{fmtUsd(b.dailyUsdCap)}</dd></div>
            <div><dt>Quick Scan</dt><dd>{fmtUsd(b.perScanUsdCap.quick)}</dd></div>
            <div><dt>Competitive Analysis</dt><dd>{fmtUsd(b.perScanUsdCap.competitive)}</dd></div>
            <div><dt>Growth Intelligence Report</dt><dd>{fmtUsd(b.perScanUsdCap.growth)}</dd></div>
          </dl>
        )}
        {!editable ? <p className="st-dim">Only an admin or owner can change budgets.</p> : null}
      </section>

      <section className="st-card" aria-labelledby="switches">
        <h2 id="switches" className="st-h2">Kill switches</h2>
        <p className="st-dim">A switch that is on stops that capability at once, for the public scan and for staff. Turning one on is how you stop something quickly.</p>
        {editable ? (
          <ActionForm action={saveSwitchesAction} submit="Save switches" tone="primary">
            <fieldset className="st-fieldset">
              <legend className="st-sr">Switch these off</legend>
              {KILL_SWITCHES.map((s) => (
                <label key={s.key} className="st-check">
                  <input type="hidden" name={`was_${s.key}`} value={isOn(s.key) ? "on" : "off"} />
                  <input type="checkbox" name={`sw_${s.key}`} defaultChecked={isOn(s.key)} />
                  <span><strong>{s.label}</strong> <span className="st-dim">{s.help}</span></span>
                </label>
              ))}
            </fieldset>
          </ActionForm>
        ) : (
          <ul className="st-list">
            {KILL_SWITCHES.map((s) => <li key={s.key}>{s.label}: {isOn(s.key) ? <Badge tone="bad">Switched off</Badge> : <Badge tone="good">Running</Badge>}</li>)}
          </ul>
        )}
      </section>

      <section className="st-card" aria-labelledby="ledger">
        <h2 id="ledger" className="st-h2">What was used, last {DAYS} days</h2>
        {rows.length ? (
          <div className="st-tablewrap">
            <table className="st-table">
              <caption className="st-sr">Provider calls and cost, last {DAYS} days</caption>
              <thead><tr><th scope="col">Provider</th><th scope="col">Result</th><th scope="col">Calls</th><th scope="col">Cost</th></tr></thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={`${r.provider}-${r.outcome}`}>
                    <td>{r.provider}</td>
                    <td>{r.outcome === "blocked_by_budget" ? "Refused by budget" : r.outcome}</td>
                    <td>{r.calls}</td>
                    <td>{fmtUsd(r.costUsd)}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot><tr><th scope="row" colSpan={3}>Total</th><td>{fmtUsd(total)}</td></tr></tfoot>
            </table>
          </div>
        ) : (
          <p className="st-dim">No provider calls recorded yet.</p>
        )}
      </section>
    </>
  );
}

function Money({ name, label, value }: { name: string; label: string; value: number }) {
  return (
    <label className="st-field">
      <span>{label}</span>
      <input name={name} type="text" inputMode="decimal" defaultValue={value.toFixed(2)} pattern="\d{1,6}(\.\d{1,2})?" required />
    </label>
  );
}
