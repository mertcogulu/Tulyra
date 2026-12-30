/**
 * Defined names in the formulas of opened spreadsheets (XLSX and ODS). Own code.
 */
import type { EditBook } from "./model";
import { mapReferences, MAX_FORMULA, parseFormula, replaceNames, shiftFormula, spanText, unknownFunctions, usesNames } from "./formula";

/** A name for cells, a value or a calculation, for the whole workbook. Its references name their sheet and don't move. */
export interface DefinedName {
  name: string;
  /** With "=". */
  formula: string;
}
/** The most names the editor lists; others are replaced by what they stand for. */
const MAX_KEPT = 2000;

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

/** Whether a text can be a name: letters, digits, _ and . without spaces, and not what reads as a cell or a value. */
export const goodName = (s: string) => s.length <= 255 && /^[\p{L}_\\][\p{L}\p{N}_.\\]*$/u.test(s) && !/^(TRUE|FALSE|[A-Z]{1,3}\d{1,7}|R|C|R\d*C\d*)$/i.test(s);

function readable(formula: string): boolean {
  if (formula.length > MAX_FORMULA) return false;
  try {
    const node = parseFormula(formula);
    return !usesNames(node) && !unknownFunctions(node).length;
  } catch {
    return false;
  }
}

/**
 * Takes the names the editor can keep out of a file's (as for `inlineNames`, with the names as written in `labels`):
 * those for the whole workbook that no sheet has its own of, and that mean the same in every cell.
 */
export function keptNames(texts: Map<string, string>, labels: Map<string, string>, sheets: string[]): DefinedName[] {
  const known = new Set(sheets.map((x) => x.toLowerCase()));
  const local = new Set([...texts.keys()].filter((k) => !k.startsWith("|")).map((k) => k.slice(k.indexOf("|") + 1)));
  const out: DefinedName[] = [];
  for (const [key, text] of texts) {
    const name = labels.get(key) ?? "";
    if (out.length >= MAX_KEPT) break;
    if (!key.startsWith("|") || local.has(key.slice(1)) || !goodName(name) || text.includes("#REF!") || !readable(`=${text}`)) continue;
    let fixed = true;
    mapReferences(text, ({ sheet, from, to }) => {
      if (sheet === undefined || !known.has(sheet.toLowerCase()) || [from, to ?? from].some((r) => !r.absRow || !r.absCol)) fixed = false;
      return null;
    });
    if (!fixed) continue;
    out.push({ name, formula: `=${text}` });
    texts.delete(key);
  }
  return out;
}

/** What is typed for a name as its formula: references get $ and the sheet they were typed on; null when it can't be read. */
export function nameFormula(text: string, sheet: string): string | null {
  const src = text.trim().replace(/^=?/, "=");
  if (src === "=" || !readable(src)) return null;
  const fixed = mapReferences(src, (span) => {
    const still = <T extends { absRow: boolean; absCol: boolean }>(r: T): T => ({ ...r, absRow: true, absCol: true });
    return spanText({ ...span, sheet: span.sheet ?? sheet, from: still(span.from), ...(span.to ? { to: still(span.to) } : {}) });
  });
  return readable(fixed) ? fixed : null;
}

const byName = (a: DefinedName, b: DefinedName) => (a.name.toLowerCase() < b.name.toLowerCase() ? -1 : 1);

/** The book with a name added, or changed when it has it already in any case. */
export function setName(book: EditBook, next: DefinedName): EditBook {
  return { ...book, names: [...(book.names ?? []).filter((x) => x.name.toLowerCase() !== next.name.toLowerCase()), next].sort(byName) };
}

export function removeName(book: EditBook, name: string): EditBook {
  const names = book.names?.filter((x) => x.name !== name);
  const next = { ...book };
  if (names?.length) next.names = names;
  else delete next.names;
  return next;
}
