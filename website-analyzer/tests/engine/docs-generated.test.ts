import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { GENERATED_DOCS, TABLE_PURPOSE, renderDatabaseSchema } from "../../scripts/generate-docs";

const ROOT = join(__dirname, "..", "..");

describe("documents generated from the code", () => {
  it.each(GENERATED_DOCS.map((d) => [d.path, d.render] as const))("%s matches the code (run `npx tsx scripts/generate-docs.ts` after changing it)", (path, render) => {
    expect(readFileSync(join(ROOT, path), "utf8")).toBe(render());
  });

  it("every table has a one-line purpose, and no purpose is left for a table that was removed", () => {
    const rendered = renderDatabaseSchema();
    expect(rendered).not.toContain("(undocumented)");
    for (const name of Object.keys(TABLE_PURPOSE)) expect(rendered, name).toContain(`## ${name}`);
  });
});
