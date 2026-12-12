"use server";

import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { startQuickScan } from "@/engine/scan/service";
import { engineDbOrNull, kickWorker, visitorHash } from "./_server/runtime";

export type ScanFormState = { error?: string };

/** The form on the home page and in the embed. Works with JavaScript off: it is a plain form post. */
export async function startScanAction(_previous: ScanFormState, formData: FormData): Promise<ScanFormState> {
  // A field real visitors never see. A bot that fills every field is turned away without a clue why.
  if (String(formData.get("company") ?? "").length > 0) return { error: "Something went wrong. Please try again." };

  const db = await engineDbOrNull();
  if (!db) return { error: "The analyzer is temporarily unavailable. Please try again in a few minutes." };
  const result = await startQuickScan(db, { url: formData.get("url"), visitorHash: visitorHash(await headers()), now: new Date() });
  if (!result.ok) return { error: result.message };
  if (!result.cached) kickWorker();
  redirect(`/scan/${result.token}`);
}
