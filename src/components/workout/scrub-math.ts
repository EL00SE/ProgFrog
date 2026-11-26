import type { WeightUnit } from "@/lib/training";

/**
 * The numbers behind the weight / reps dial (`scrub-field.tsx`). Pure, so the
 * stepping and the list contents can be tested without a pointer in sight.
 */

export type ScrubKind = "weight" | "reps";

/** One notch of the dial, and the spacing of the list: 0.5 kg, 1 lb, 1 rep. */
export function stepFor(kind: ScrubKind, unit: WeightUnit): number {
  if (kind === "reps") return 1;
  return unit === "KG" ? 0.5 : 1;
}

/** The top of the list (and of the dial). */
export function maxFor(kind: ScrubKind, unit: WeightUnit): number {
  if (kind === "reps") return 100;
  return unit === "KG" ? 300 : 660;
}

const round2 = (n: number) => Math.round(n * 100) / 100;
const EPS = 1e-9;

/**
 * `steps` notches on from `value`, clamped to [0, max]. A value that's off the
 * grid (33.75 kg converted from lb, say) lands on the grid with the first notch
 * in either direction rather than jumping a whole one past it.
 */
export function stepFrom(value: number, steps: number, step: number, max: number) {
  if (steps === 0) return value;
  const q = value / step;
  const onGrid = Math.abs(q - Math.round(q)) < EPS;
  const notch = onGrid
    ? Math.round(q) + steps
    : steps > 0
      ? Math.ceil(q) + steps - 1
      : Math.floor(q) + steps + 1;
  return round2(Math.min(max, Math.max(0, notch * step)));
}

/**
 * How far `value` can be dialled, in notches: down to 0 (as a negative) and
 * up to max. An off-grid value's first notch either way only reaches the grid.
 */
export function notchRange(value: number, step: number, max: number): [number, number] {
  const q = value / step;
  const top = Math.round(max / step);
  if (Math.abs(q - Math.round(q)) < EPS) return [0 - Math.round(q), top - Math.round(q)];
  return [-(Math.floor(q) + 1), top - Math.ceil(q) + 1];
}

/** The value `k` notches from `value` — what the wheel shows around it — or null past an end. */
export function neighbour(
  value: number,
  k: number,
  step: number,
  max: number,
): number | null {
  if (k === 0) return value;
  const [lo, hi] = notchRange(value, step, max);
  return k < lo || k > hi ? null : stepFrom(value, k, step, max);
}

/** Every value in the list: the grid from 0 to max, plus `value` if it's off it. */
export function listValues(value: number, step: number, max: number): number[] {
  const out: number[] = [];
  const n = Math.round(max / step);
  for (let i = 0; i <= n; i++) out.push(round2(i * step));
  const v = round2(value);
  if (v >= 0 && !out.includes(v)) {
    out.push(v);
    out.sort((a, b) => a - b);
  }
  return out;
}

/** "62.5", "60" — no trailing zeros, no float noise. */
export function fmt(n: number): string {
  return String(round2(n));
}

/** The first number in a rep target ("8-12" → 8), to open the list near it. */
export function targetStart(target: string | null | undefined): number | null {
  const m = /\d+(?:\.\d+)?/.exec(target ?? "");
  return m ? Number(m[0]) : null;
}

/**
 * Typeahead in the list: the row that reads exactly `query`, else the first
 * that starts with it ("6" → 6, "62" → 62, "62." → 62.5). -1 if none.
 */
export function matchTypeahead(values: number[], query: string): number {
  if (!query) return -1;
  const exact = values.findIndex((v) => fmt(v) === query);
  if (exact !== -1) return exact;
  return values.findIndex((v) => fmt(v).startsWith(query));
}
