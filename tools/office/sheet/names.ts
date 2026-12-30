/**
 * Defined names in the formulas of opened spreadsheets (XLSX and ODS). Own code.
 */
import { MAX_FORMULA, parseFormula, replaceNames, shiftFormula } from "./formula";

/** The most text that names may add to a workbook's formulas. */
const MAX_NAMES_TEXT = 20_000_000;

/**
 * Puts what a workbook's defined names stand for in the place of the names, in a formula of the cell
 * at (row, col): the editor and the writer have no names. Names for lists of areas, or for something
 * the editor can't read, stay. The names come as "sheet number|name" ("|name" for the whole workbook),
 * in lower case, with references written for cell A1.
 */
export function inlineNames(texts: Map<string, string>): ((formula: string, sheet: number, row: number, col: number) => string) | null {
  if (!texts.size) return null;
  const done = new Map<string, string | null>();
  let budget = MAX_NAMES_TEXT;
  /** What a name stands for on a sheet, names inside it worked out too; null when there is none, or it goes round in a circle. */
  const meaning = (name: string, sheet: number, depth: number): string | null => {
    const local = `${sheet}|${name.toLowerCase()}`;
    const key = texts.has(local) ? local : `|${name.toLowerCase()}`;
    const text = texts.get(key);
    if (text === undefined || depth > 20) return null;
    // A name for the whole workbook can use a sheet's own, so what it means depends on the sheet.
    const memo = `${sheet}:${key}`;
    if (done.has(memo)) return done.get(memo)!;
    done.set(memo, null);
    let size = text.length;
    const full = replaceNames(text, (inner) => {
      const m = size > MAX_FORMULA ? null : meaning(inner, sheet, depth + 1);
      size += m?.length ?? 0;
      return size > MAX_FORMULA ? null : m;
    });
    let out: string | null = null;
    if (size <= MAX_FORMULA)
      try {
        const node = parseFormula(full);
        out = ["ref", "range", "num", "str", "bool"].includes(node.t) ? full : `(${full})`;
      } catch {
        // Something the editor can't read.
      }
    done.set(memo, out);
    return out;
  };
  return (formula, sheet, row, col) => {
    let size = formula.length;
    return replaceNames(formula, (name) => {
      const m = meaning(name, sheet, 0);
      if (m === null || size + m.length > MAX_FORMULA || budget < m.length) return null;
      // References without $ in a name are counted from cell A1.
      // The work counts, whether or not its result can be used.
      budget -= m.length;
      const moved = shiftFormula(m, row, col).slice(1);
      if (moved.includes("#REF!") && !m.includes("#REF!")) return null;
      size += m.length;
      return moved;
    });
  };
}
