/**
 * A light structural check on a report document read from a file, before it is stored and shown to staff.
 * It is not a full schema: it makes sure the fields the studio and the public view depend on are present and of the
 * right kind, so a wrong file fails with a plain sentence instead of a blank page later.
 */
export function reportProblem(value: unknown): string | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return "That file is not a report.";
  const d = value as Record<string, unknown>;
  const obj = (v: unknown): v is Record<string, unknown> => Boolean(v) && typeof v === "object" && !Array.isArray(v);
  if (typeof d.type !== "string" || !d.type) return "The report has no type.";
  if (!obj(d.headline) || typeof d.headline.title !== "string" || !d.headline.title.trim()) return "The report has no title.";
  if (!obj(d.methodology) || typeof d.methodology.version !== "string" || !d.methodology.version) return "The report does not say which scoring method version it used.";
  if (typeof d.isLive !== "boolean") return "The report does not say whether its data is live or demonstration. It cannot be stored without that.";
  if (!Array.isArray(d.dataModes)) return "The report does not list its data modes.";
  if (!obj(d.score)) return "The report has no score section.";
  for (const key of ["competitors", "findings", "evidence", "limitations"] as const) {
    if (!Array.isArray(d[key])) return `The report has no ${key} list.`;
  }
  // A report that claims to be live must not carry a demonstration mode, or demo data could pass as measurement.
  if (d.isLive && (d.dataModes as unknown[]).some((m) => m === "demo")) return "The report says it is live but lists demonstration data.";
  return null;
}
