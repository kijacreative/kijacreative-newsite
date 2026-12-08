import { describe, expect, it } from "vitest";
import { closedBudgetGate } from "@/engine/pipeline/budget";

describe("closedBudgetGate", () => {
  const gate = closedBudgetGate();

  it("allows free capabilities such as the local browser audit", async () => {
    const d = await gate.reserve({ provider: "browser-local", operation: "lighthouse", capability: "lighthouse", estimatedUsd: 0 });
    expect(d.ok).toBe(true);
  });

  it("refuses anything that would cost money, with the reason a person can act on", async () => {
    const d = await gate.reserve({ provider: "dataforseo", operation: "serp", capability: "serp", estimatedUsd: 0.002 });
    expect(d.ok).toBe(false);
    if (!d.ok) {
      expect(d.reason).toBe("disabled");
      expect(d.message).toMatch(/budget/i);
    }
  });

  it("refuses paid calls however small", async () => {
    for (const usd of [0.000001, 0.01, 5]) {
      const d = await gate.reserve({ provider: "x", operation: "y", capability: "llm", estimatedUsd: usd });
      expect(d.ok).toBe(false);
    }
  });

  it("recording a free call does not throw", async () => {
    await expect(gate.record({ provider: "browser-local", operation: "screenshot", costUsd: 0, estimated: false, outcome: "ok" })).resolves.toBeUndefined();
  });
});
