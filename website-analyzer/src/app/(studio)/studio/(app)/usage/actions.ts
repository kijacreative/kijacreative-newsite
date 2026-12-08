"use server";

import { revalidatePath } from "next/cache";
import { getEngineDb } from "@/engine/db/runtime";
import { KILL_SWITCHES, saveBudgetSettings, saveKillSwitchChanges, SettingsError } from "@/engine/jobs/budget-admin";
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
  // Only what this person changed is applied. The form says what each switch looked like when it was drawn (was_*); a
  // switch another administrator has since turned on is left alone rather than quietly turned back off by a stale form.
  const changes: Record<string, boolean> = {};
  for (const s of KILL_SWITCHES) {
    const was = formData.get(`was_${s.key}`);
    if (was !== "on" && was !== "off") continue;
    const now = formData.get(`sw_${s.key}`) === "on";
    if (now !== (was === "on")) changes[s.key] = now;
  }
  if (Object.keys(changes).length === 0) return { ok: "Nothing was changed." };
  try {
    const db = await getEngineDb();
    // Both organizations or neither: the studio's and the public scan's.
    const after = await saveKillSwitchChanges(db, { organizationIds: [who.staff.organizationId, await ensurePublicOrg(db)], actor: who.staff.id, changes });
    refresh();
    const on = Object.values(after.killSwitches).filter(Boolean).length;
    return { ok: on ? `Saved. ${on} ${on === 1 ? "switch is" : "switches are"} on. It takes effect on the next request.` : "Saved. Every switch is off." };
  } catch (e) {
    return fail(e);
  }
}
