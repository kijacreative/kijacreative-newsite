import type { Provenance, DataMode } from "../core/provenance";

export const clamp01 = (n: number) => (Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : 0);

/** 1 at `good` or better, 0 at `bad` or worse, linear between. Works whether lower or higher is better. */
export function linear(value: number, bad: number, good: number): number {
  if (bad === good) return value === good ? 1 : 0;
  return clamp01((value - bad) / (good - bad));
}

/** Trapezoid: 1 inside [idealMin, idealMax], falling to 0 at hardMin and hardMax. */
export function band(value: number, hardMin: number, idealMin: number, idealMax: number, hardMax: number): number {
  if (value >= idealMin && value <= idealMax) return 1;
  if (value < idealMin) return linear(value, hardMin, idealMin);
  return linear(value, hardMax, idealMax);
}

/** Confidence from how the evidence was obtained. Demo data has zero confidence by design. */
export function confidenceFor(mode: DataMode): number {
  switch (mode) {
    case "live":
      return 1;
    case "cached":
      return 0.9;
    case "manual":
      return 0.75;
    case "estimate":
      return 0.5;
    case "demo":
      return 0;
  }
}

export function confidenceFromProvenance(...p: Array<Provenance | undefined>): number {
  const list = p.filter((x): x is Provenance => !!x);
  if (!list.length) return 0;
  return Math.min(...list.map((x) => confidenceFor(x.mode)));
}

export const pct = (n: number, digits = 0) => `${(n * 100).toFixed(digits)}%`;
export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
export const seconds = (ms: number) => `${(ms / 1000).toFixed(1)} s`;
