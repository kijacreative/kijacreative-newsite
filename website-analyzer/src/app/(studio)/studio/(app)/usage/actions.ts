"use server";

import { revalidatePath } from "next/cache";
import { getEngineDb } from "@/engine/db/runtime";
import { KILL_SWITCHES, saveBudgetSettings, SettingsError } from "@/engine/jobs/budget-admin";
import { ensurePublicOrg } from "@/engine/scan/org";
import type { FormState } from "../../../_lib/form-state";
import { actorFor } from "../../../_server/staff";

const refresh = () => {
  revalidatePath("/studio/usage");
  revalidatePath("/studio");
};
const fail = (e: unknown): FormState => (e instanceof SettingsError ? { error: e.message } : { error: "Something went wrong. Nothing was changed." });

const money = (raw: FormDataEntryValue | null): number => {
  const text = String(raw ?? "").trim().replace(/^\$/, "");
  if (text === "") return 0;
  // Number("") and Number(" ") are 0 and Number("1e3") is 1000: only plain decimals are accepted.
  return /^\d{1,6}(\.\d{1,2})?$/.test(text) ? Number(text) : Number.NaN;
};

/** Caps on paid spending. They apply to staff-run analyses only: the free public scan can never spend money. */
export async function saveBudgetsAction(_p: FormState, formData: FormData): Promise<FormState> {
  const who = await actorFor("settings.change");
  if (!who.ok) return { error: who.error };
  try {
    await saveBudgetSettings(await getEngineDb(), {
      organizationId: who.staff.organizationId,
      actor: who.staff.id,
      patch: { dailyUsdCap: money(formData.get("daily")), perScanUsdCap: { quick: money(formData.get("quick")), competitive: money(formData.get("competitive")), growth: money(formData.get("growth")) } },
    });
    refresh();
    const open = money(formData.get("daily")) > 0;
    return { ok: open ? "Saved. Paid services can now run, within these caps, unless a switch below is on." : "Saved. Paid services stay closed while the daily budget is 0." };
  } catch (e) {
    return fail(e);
  }
}

/**
 * Kill switches. Applied to both the studio and the public scan, because the budget gate reads the settings of the
 * organization a job runs under, and a switch that only stopped one of them would not stop the other.
 */
export async function saveSwitchesAction(_p: FormState, formData: FormData): Promise<FormState> {
  const who = await actorFor("settings.change");
  if (!who.ok) return { error: who.error };
  const killSwitches = Object.fromEntries(KILL_SWITCHES.map((s) => [s.key, formData.get(`sw_${s.key}`) === "on"]));
  try {
    const db = await getEngineDb();
    await saveBudgetSettings(db, { organizationId: who.staff.organizationId, actor: who.staff.id, patch: { killSwitches } });
    await saveBudgetSettings(db, { organizationId: await ensurePublicOrg(db), actor: who.staff.id, patch: { killSwitches } });
    refresh();
    const on = Object.values(killSwitches).filter(Boolean).length;
    return { ok: on ? `Saved. ${on} ${on === 1 ? "switch is" : "switches are"} on. It takes effect on the next request.` : "Saved. Every switch is off." };
  } catch (e) {
    return fail(e);
  }
}
