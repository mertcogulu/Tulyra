/** Quadratic equations a·x² + b·x + c = 0: numerically stable roots and exact surd form for integers. */
export type Roots =
  | { kind: "two"; x1: number; x2: number }
  | { kind: "double"; x: number }
  | { kind: "complex"; re: number; im: number }
  | { kind: "linear"; x: number }
  | { kind: "none" }
  | { kind: "all" };

/** Mantissa and power of ten of a number as it is written, so that 0.1 is one tenth. */
function decimal(x: number): [bigint, number] {
  const [m, e] = String(x).split("e") as [string, string?];
  const [int, frac = ""] = m.split(".") as [string, string?];
  return [BigInt(int + frac), Number(e ?? 0) - frac.length];
}

/** b² − 4ac, worked out exactly: in binary, x² − 2.6x + 1.69 would have two roots instead of 1.3 twice. */
function discriminantOf(a: number, b: number, c: number): number {
  const binary = b * b - 4 * a * c;
  if (![a, b, c].every(Number.isFinite)) return binary;
  const [[am, ae], [bm, be], [cm, ce]] = [decimal(a), decimal(b), decimal(c)];
  const e = Math.min(2 * be, ae + ce);
  // Far apart, one part is lost beside the other anyway.
  if (Math.abs(2 * be - (ae + ce)) > 400) return binary;
  const ten = BigInt(10);
  const exact = bm * bm * ten ** BigInt(2 * be - e) - BigInt(4) * am * cm * ten ** BigInt(ae + ce - e);
  const value = Number(`${exact}e${e}`);
  return Number.isFinite(value) && (value !== 0 || exact === BigInt(0)) ? value : binary;
}

export function solveQuadratic(a: number, b: number, c: number): Roots & { discriminant: number } {
  if (a === 0) {
    const discriminant = NaN;
    if (b === 0) return c === 0 ? { kind: "all", discriminant } : { kind: "none", discriminant };
    return { kind: "linear", x: -c / b || 0, discriminant };
  }
  const discriminant = discriminantOf(a, b, c);
  if (discriminant === 0) return { kind: "double", x: -b / (2 * a) || 0, discriminant };
  if (discriminant < 0) return { kind: "complex", re: -b / (2 * a) || 0, im: Math.sqrt(-discriminant) / (2 * Math.abs(a)), discriminant };
  // Avoid subtracting nearly equal numbers: compute the larger root first, the other from x1·x2 = c/a.
  const q = -0.5 * (b + Math.sign(b || 1) * Math.sqrt(discriminant));
  const r1 = q / a;
  const r2 = q !== 0 ? c / q : -r1;
  return { kind: "two", x1: Math.min(r1, r2), x2: Math.max(r1, r2), discriminant };
}

export const vertex = (a: number, b: number, c: number) => ({ x: -b / (2 * a), y: c - (b * b) / (4 * a) });

const gcdInt = (x: number, y: number): number => (y === 0 ? Math.abs(x) : gcdInt(y, x % y));

/**
 * Exact roots for integer coefficients, as (p ± q√r) / s with r square-free,
 * or null when the coefficients aren't small integers.
 */
export function exactRoots(a: number, b: number, c: number): { p: number; q: number; r: number; s: number } | null {
  if (![a, b, c].every((v) => Number.isSafeInteger(v) && Math.abs(v) <= 1e6) || a === 0) return null;
  const D = b * b - 4 * a * c;
  const sign = D < 0 ? -1 : 1;
  // Pull square factors out of √|D|: √D = q·√r with r square-free.
  let r = Math.abs(D);
  let q = 1;
  for (let f = 2; f * f <= r; f++)
    while (r % (f * f) === 0) {
      r /= f * f;
      q *= f;
    }
  if (r === 0) q = 0;
  let p = -b || 0;
  let s = 2 * a;
  if (s < 0) [p, s] = [-p || 0, -s];
  const g = gcdInt(gcdInt(Math.abs(p), q), s) || 1;
  return { p: p / g || 0, q: q / g, r: r * sign, s: s / g };
}
