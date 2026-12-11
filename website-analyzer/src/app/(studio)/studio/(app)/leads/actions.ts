"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { getEngineDb } from "@/engine/db/runtime";
import { PROSPECT_STATUSES, type ProspectStatus } from "@/engine/db/schema";
import { addNote, addSuppression, importLeads, LeadWorkflowError, transitionProspect } from "@/engine/leads/store";
import { parseCsvLeads, parseJsonLeads, parseUrlList, type ParsedImport } from "@/engine/leads/parse";
import { getProspect } from "@/engine/studio/queries";
import type { FormState } from "../../../_lib/form-state";
import { withNotice } from "../../../_lib/notices";
import { actorFor } from "../../../_server/staff";

const ID = /^[A-Za-z0-9_-]{1,80}$/;
const idOf = (formData: FormData) => {
  const v = formData.get("id");
  return typeof v === "string" && ID.test(v) ? v : null;
};
const refresh = (id?: string) => {
  revalidatePath("/studio/leads");
  revalidatePath("/studio");
  if (id) revalidatePath(`/studio/leads/${id}`);
};
const fail = (e: unknown): FormState => (e instanceof LeadWorkflowError ? { error: e.message } : { error: "Something went wrong. Nothing was changed." });

// Server actions accept about 1 MB by default. A file at the limit holds a few thousand rows.
const MAX_IMPORT_BYTES = 1_000_000;
const FORMATS = ["csv", "json", "urls"] as const;
type Format = (typeof FORMATS)[number];

function parseTags(raw: unknown): string[] {
  if (typeof raw !== "string") return [];
  return [...new Set(raw.split(",").map((t) => t.trim().toLowerCase().replace(/[^a-z0-9 _-]/g, "").slice(0, 40)).filter(Boolean))].slice(0, 10);
}

export async function importLeadsAction(_p: FormState, formData: FormData): Promise<FormState> {
  const who = await actorFor("lead.import");
  if (!who.ok) return { error: who.error };

  const format = String(formData.get("format") ?? "");
  if (!(FORMATS as readonly string[]).includes(format)) return { error: "Choose a format: CSV, JSON or a list of website addresses." };
  const file = formData.get("file");
  let text = "";
  let filename: string | undefined;
  if (file instanceof File && file.size > 0) {
    if (file.size > MAX_IMPORT_BYTES) return { error: "That file is over 1 MB. Split it into smaller files." };
    text = await file.text();
    filename = file.name.slice(0, 200);
  } else {
    text = String(formData.get("text") ?? "");
    if (Buffer.byteLength(text, "utf8") > MAX_IMPORT_BYTES) return { error: "That is over 1 MB. Split it into smaller imports." };
  }
  if (!text.trim()) return { error: "Choose a file or paste the list." };

  const parsed: ParsedImport = format === "csv" ? parseCsvLeads(text) : format === "json" ? parseJsonLeads(text) : parseUrlList(text);
  if (!parsed.rows.length) return { error: "No usable rows were found.", details: parsed.errors.slice(0, 5).map((e) => `Row ${e.row}: ${e.message}`) };

  try {
    const db = await getEngineDb();
    const summary = await importLeads(db, parsed, { organizationId: who.staff.organizationId, actor: who.staff.id, format: format as Format, source: format as Format, filename, tags: parseTags(formData.get("tags")) });
    refresh();
    return {
      ok: `Imported ${summary.created} new, skipped ${summary.duplicates} duplicates, rejected ${summary.rejected}, held back ${summary.suppressed} on the suppression list${summary.truncated ? ". The file was cut at the row limit" : ""}. No one has been contacted.`,
      details: summary.errors.slice(0, 5).map((e) => `Row ${e.row}: ${e.message}`),
    };
  } catch {
    return { error: "The import failed. Nothing was partly saved that you need to clean up; try again." };
  }
}

export async function decideLeadAction(_p: FormState, formData: FormData): Promise<FormState> {
  const who = await actorFor("lead.decide");
  if (!who.ok) return { error: who.error };
  const id = idOf(formData);
  const to = String(formData.get("to") ?? "") as ProspectStatus;
  // The CRM-synced state is set by the hand-off itself, never by a person clicking.
  if (!id || !(PROSPECT_STATUSES as readonly string[]).includes(to) || to === "in_crm" || to === "suppressed") return { error: "That is not a choice you can make here." };
  try {
    await transitionProspect(await getEngineDb(), { organizationId: who.staff.organizationId, prospectId: id, to, actor: who.staff.id, actorRole: who.staff.role, note: String(formData.get("note") ?? "").slice(0, 1000) || undefined });
    refresh(id);
  } catch (e) {
    return fail(e);
  }
  // The form that was clicked is not offered again after the move, so the page shows the confirmation.
  redirect(withNotice(`/studio/leads/${id}`, to === "approved" ? "lead_approved" : "lead_updated"));
}

export async function addLeadNoteAction(_p: FormState, formData: FormData): Promise<FormState> {
  const who = await actorFor("lead.note");
  if (!who.ok) return { error: who.error };
  const id = idOf(formData);
  if (!id) return { error: "That lead does not exist." };
  try {
    await addNote(await getEngineDb(), { organizationId: who.staff.organizationId, prospectId: id, actor: who.staff.id, text: String(formData.get("text") ?? "") });
    refresh(id);
    return { ok: "Note added." };
  } catch (e) {
    return fail(e);
  }
}

export async function suppressLeadAction(_p: FormState, formData: FormData): Promise<FormState> {
  const who = await actorFor("lead.suppress");
  if (!who.ok) return { error: who.error };
  const id = idOf(formData);
  if (!id) return { error: "That lead does not exist." };
  const db = await getEngineDb();
  const lead = await getProspect(db, who.staff.organizationId, id);
  if (!lead) return { error: "That lead does not exist." };
  const reason = String(formData.get("reason") ?? "").trim().slice(0, 300) || "Suppressed by staff";
  try {
    if (lead.domain) {
      // The whole website, so the same business cannot come back through another import.
      await addSuppression(db, { organizationId: who.staff.organizationId, target: { kind: "domain", value: lead.domain }, reason, source: "staff", actor: who.staff.id });
    } else {
      await transitionProspect(db, { organizationId: who.staff.organizationId, prospectId: id, to: "suppressed", actor: who.staff.id, actorRole: who.staff.role, note: reason });
    }
    refresh(id);
  } catch (e) {
    return fail(e);
  }
  redirect(withNotice(`/studio/leads/${id}`, "lead_suppressed"));
}
