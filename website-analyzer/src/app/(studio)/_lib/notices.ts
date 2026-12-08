/**
 * Confirmations shown after an action that changes the page it was started from.
 *
 * Why not show them inside the form: the form often disappears once the action succeeds (an approved report no longer
 * offers Approve), taking its message with it. The action redirects with one of these codes and the page shows the text.
 * The code is looked up here and nothing from the URL is ever printed, so a crafted link cannot put words on a staff screen.
 */
export const NOTICES = {
  report_approved: "Approved. A link can now be created. Nothing has been sent to anyone.",
  report_published: "Published. It is still private: only people with a link can open it.",
  report_retired: "Retired. Every link to this report has stopped working.",
  link_revoked: "Revoked. That link no longer opens the report.",
  lead_approved: "Approved. This records your decision. Nothing has been sent to the business.",
  lead_updated: "Updated.",
  lead_suppressed: "Suppressed. This business will not be exported, pushed to the CRM or contacted, and a re-import will skip it.",
} as const;

export type NoticeCode = keyof typeof NOTICES;

export function noticeFor(code: unknown): string | null {
  const key = Array.isArray(code) ? code[0] : code;
  return typeof key === "string" && Object.hasOwn(NOTICES, key) ? NOTICES[key as NoticeCode] : null;
}

export const withNotice = (path: string, code: NoticeCode) => `${path}?done=${code}`;
