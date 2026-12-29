/** Rotated cell text: degrees up from level (45 rises to the right, -90 reads downwards), or "stacked", letters under each other. Own code. */
export type Rotation = number | "stacked";

export function tidyRotation(v: Rotation | undefined): Rotation | undefined {
  if (v === "stacked") return v;
  const n = Math.round(Number(v ?? 0));
  return n && Math.abs(n) <= 90 ? n : undefined;
}

/** Excel's numbers: 1 to 90 up, 91 to 180 for 1 to 90 down, 255 stacked. */
export const fromExcelRotation = (n: number): Rotation | undefined => (n === 255 ? "stacked" : n > 90 && n <= 180 ? 90 - n : tidyRotation(n));
export const toExcelRotation = (v: Rotation | undefined): number => (v === "stacked" ? 255 : !v ? 0 : v < 0 ? 90 - v : v);

/** An ODF angle, counted all the way round; text turned past upright, which Excel doesn't have, is left level. */
export function fromOdfAngle(v: string): Rotation | undefined {
  const m = /^\s*(-?\d*\.?\d+)\s*(deg|grad|rad)?\s*$/.exec(v);
  if (!m) return undefined;
  const deg = Number(m[1]) * (m[2] === "grad" ? 0.9 : m[2] === "rad" ? 180 / Math.PI : 1);
  const turn = ((deg % 360) + 360) % 360;
  return tidyRotation(turn > 180 ? turn - 360 : turn);
}

/** The room a text takes when rotated, from its longest line's width, the height of a line and the size of its letters. */
export function rotatedBox(text: string, width: number, line: number, size: number, rotation: Rotation): { width: number; height: number; w: number; h: number } {
  const lines = text.split("\n");
  const h = lines.length * line;
  if (rotation === "stacked") {
    const long = lines.reduce((n, l) => Math.max(n, [...l].length), 0) * size * 1.2;
    return { width: h, height: Math.ceil(long), w: h, h: Math.ceil(long) };
  }
  const a = (rotation * Math.PI) / 180;
  const [c, s] = [Math.abs(Math.cos(a)), Math.abs(Math.sin(a))];
  return { width: Math.ceil(width * c + h * s - 1e-6), height: Math.ceil(width * s + h * c - 1e-6), w: width, h };
}
