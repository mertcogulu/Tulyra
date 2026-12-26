/**
 * Page setup of word-processing documents: the paper's size and the margins, in points (1/72 inch).
 * Readers take it from the file (the first section's, in files with several), writers put it in theirs,
 * and the document editor offers common papers and margins.
 */

export interface PageSetup {
  width: number;
  height: number;
  top: number;
  right: number;
  bottom: number;
  left: number;
}

/** Common papers, portrait (width, height). */
export const PAPERS = {
  a4: [595.3, 841.9],
  a5: [419.5, 595.3],
  letter: [612, 792],
  legal: [612, 1008],
} as const satisfies Record<string, readonly [number, number]>;
export type PaperName = keyof typeof PAPERS;

/** Word's margin presets (top, right, bottom, left). */
export const MARGINS = {
  normal: [72, 72, 72, 72],
  narrow: [36, 36, 36, 36],
  moderate: [72, 54, 72, 54],
  wide: [72, 144, 72, 144],
} as const satisfies Record<string, readonly [number, number, number, number]>;
export type MarginName = keyof typeof MARGINS;

/** A4 with Word's normal margins (2.54 cm), for new documents. */
export const DEFAULT_PAGE: PageSetup = { width: 595.3, height: 841.9, top: 72, right: 72, bottom: 72, left: 72 };

const round = (pt: number) => Math.round(pt * 10) / 10;

/**
 * A page setup from lengths a file gives, or undefined when they don't make one: a paper from 1 to 50
 * inches a side, and margins that leave at least an inch of text across and down. A margin a file
 * leaves out is none; a negative one (Word's "don't move the text") counts as its size.
 */
export function tidyPage(p: Partial<PageSetup>): PageSetup | undefined {
  const { width, height } = p;
  if (!width || !height || !Number.isFinite(width) || !Number.isFinite(height)) return undefined;
  if (width < 72 || height < 72 || width > 3600 || height > 3600) return undefined;
  const side = (v: number | undefined) => (v !== undefined && Number.isFinite(v) ? round(Math.abs(v)) : 0);
  const out: PageSetup = { width: round(width), height: round(height), top: side(p.top), right: side(p.right), bottom: side(p.bottom), left: side(p.left) };
  if (out.width - out.left - out.right < 72 || out.height - out.top - out.bottom < 72) return undefined;
  return out;
}

/** Twentieths of a point (DOCX, DOC and RTF lengths) as points. */
export const twips = (v: string | number | undefined): number | undefined => {
  const n = typeof v === "number" ? v : v !== undefined && /^-?\d+(\.\d+)?$/.test(v.trim()) ? Number(v) : NaN;
  return Number.isFinite(n) ? n / 20 : undefined;
};

const UNIT_PT: Record<string, number> = { pt: 1, pc: 12, in: 72, cm: 72 / 2.54, mm: 72 / 25.4 };
/** An ODF or CSS length (pt, pc, in, cm or mm) in points. */
export function lengthPoints(v: string | undefined): number | undefined {
  const m = v && /^\s*(-?\d*\.?\d+)\s*(pt|pc|in|cm|mm)\s*$/i.exec(v);
  return m ? Number(m[1]) * UNIT_PT[m[2]!.toLowerCase()]! : undefined;
}

const near = (a: number, b: number) => Math.abs(a - b) <= 2;

/** The paper and orientation of a page, when its paper is one of PAPERS (to within 2 points). */
export function paperOf(p: PageSetup): { paper: PaperName; landscape: boolean } | null {
  for (const [name, [w, h]] of Object.entries(PAPERS) as [PaperName, readonly [number, number]][]) {
    if (near(p.width, w) && near(p.height, h)) return { paper: name, landscape: false };
    if (near(p.width, h) && near(p.height, w)) return { paper: name, landscape: true };
  }
  return null;
}

/** The margin preset a page has (to within 2 points). Presets apply as listed in either orientation, as in Word. */
export function marginsOf(p: PageSetup): MarginName | null {
  for (const [name, [t, r, b, l]] of Object.entries(MARGINS) as [MarginName, readonly [number, number, number, number]][]) {
    if (near(p.top, t) && near(p.right, r) && near(p.bottom, b) && near(p.left, l)) return name;
  }
  return null;
}

/** A page with a paper (or another page's size) turned as asked, and margins (or another page's). */
export function withPaper(p: PageSetup, paper: PaperName | null, landscape: boolean): PageSetup {
  const [a, b] = paper ? PAPERS[paper] : [Math.min(p.width, p.height), Math.max(p.width, p.height)];
  const wasLandscape = p.width > p.height;
  // Margins turn with the paper, as in Word: to landscape the left margin becomes the top one, and
  // back to portrait it is the left one again.
  const m =
    wasLandscape === landscape
      ? { top: p.top, right: p.right, bottom: p.bottom, left: p.left }
      : landscape
        ? { top: p.left, right: p.top, bottom: p.right, left: p.bottom }
        : { top: p.right, right: p.bottom, bottom: p.left, left: p.top };
  return { width: landscape ? b : a, height: landscape ? a : b, ...m };
}
export function withMargins(p: PageSetup, margins: MarginName): PageSetup {
  const [top, right, bottom, left] = MARGINS[margins];
  return { ...p, top, right, bottom, left };
}

/** The width text has between the margins, in points. */
export const textWidth = (p: PageSetup) => Math.max(72, p.width - p.left - p.right);

/** A length in points as millimetres, to one decimal place where needed ("210", "25.4"). */
export const mm = (pt: number) => String(Math.round((pt * 254) / 72) / 10);
