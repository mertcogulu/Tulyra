/**
 * Spreadsheet row heights (unit-tested). They are kept in points, Excel's own unit (<row ht="…">),
 * and drawn at 96 pixels to the inch. A sheet's rows without a height are drawn at the editor's own
 * default height, so only heights a file sets on purpose are read: ones marked as set by hand, and
 * rows grown taller than the editor's rows (Excel and LibreOffice grow rows for large or wrapped
 * text and save the height they grew to).
 */

/** Excel's tallest row. */
export const MAX_ROW_HEIGHT = 409;
/** The editor's default row height in points (28 pixels). */
export const DEFAULT_ROW_HEIGHT = 21;

/** A height kept in range and rounded to a quarter point. */
export const roundHeight = (h: number) => Math.round(Math.min(MAX_ROW_HEIGHT, Math.max(0, h)) * 4) / 4;

export const heightToPx = (h: number) => Math.round((h * 4) / 3);
/** Pixels as a height: 0.75 points each, as Excel stores them. */
export const pxToHeight = (px: number) => roundHeight(px * 0.75);

const PT_PER_UNIT: Record<string, number> = { in: 72, cm: 72 / 2.54, mm: 72 / 25.4, pt: 1, pc: 12, px: 0.75 };

/** An OpenDocument length ("0.178in", "0.452cm", "30pt") in points; null when it can't be read. */
export function lengthToHeight(length: string | undefined): number | null {
  const m = /^\s*(\d+(?:\.\d+)?|\.\d+)\s*(in|cm|mm|pt|pc|px)\s*$/i.exec(length ?? "");
  if (!m) return null;
  const pt = Number(m[1]) * PT_PER_UNIT[m[2]!.toLowerCase()]!;
  return pt > 0 ? roundHeight(pt) : null;
}

/**
 * How many lines text takes wrapped within `width` pixels, `measure` giving a string's width: lines
 * break at spaces, a word wider than the cell breaks where it must, and line breaks in the text stay.
 */
export function wrappedLines(text: string, width: number, measure: (s: string) => number): number {
  let lines = 0;
  for (const paragraph of text.split("\n")) {
    let line = "";
    lines++;
    for (const word of paragraph.split(/(?<= )/)) {
      if (measure(line + word.trimEnd()) <= width || !line) {
        line += word;
      } else {
        lines++;
        line = word;
      }
      // A word wider than the cell on a line of its own breaks across lines.
      while (measure(line.trimEnd()) > width && line.length > 1) {
        let fit = 1;
        while (fit < line.length && measure(line.slice(0, fit + 1)) <= width) fit++;
        line = line.slice(fit);
        lines++;
      }
    }
  }
  return lines;
}

/** A height as an OpenDocument length in inches. */
export const heightToLength = (h: number) => `${(h / 72).toFixed(4)}in`;

/**
 * The height to keep for a row a file gives one: none for the sheet's own default height (some
 * programs write it on every row); a height set by hand; one the program worked out from the row's
 * text only when it is taller than the editor's rows.
 */
export function fileRowHeight(h: number, custom: boolean, sheetDefault: number): number | undefined {
  if (!(h > 0)) return undefined;
  const pt = roundHeight(h);
  if (Math.abs(pt - sheetDefault) <= 1) return undefined;
  return custom || pt > DEFAULT_ROW_HEIGHT ? pt : undefined;
}
