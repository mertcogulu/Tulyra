/** Defined names in Excel 97–2003 files (BIFF8): read for the editor to keep, and written with the formulas that use them. Own code, from the published format (MS-XLS). */
import { parseFormula } from "./sheet/formula";
import { goodName, keptNames, type DefinedName } from "./sheet/names";
import { xlsTokens } from "./xls-formula-write";
import { pack } from "./xls-write";

/** A name as its record gives it. */
export interface XlsName {
  name: string;
  /** The place of the sheet it is for, from 0; null for the whole workbook. */
  sheet: number | null;
  /** What it stands for, for cell A1; null when it can't be read. */
  text: string | null;
}

/** The names the editor can keep; formulas have what others stand for in their place. */
export function namesToKeep(names: XlsName[], sheets: string[]): DefinedName[] {
  const texts = new Map<string, string>();
  const labels = new Map<string, string>();
  for (const { name, sheet, text } of names) {
    const key = `${sheet ?? ""}|${name.toLowerCase()}`;
    // One that can't be read still stands in the way of the workbook's of the same name.
    if (!name || (text === null && sheet === null)) continue;
    texts.set(key, (text ?? "=").slice(1));
    labels.set(key, name);
  }
  return keptNames(texts, labels, sheets);
}

/** The names an XLS file can hold, each once, with their formulas as tokens; `place` gives a sheet's number in the file. */
function written(names: DefinedName[], place: (sheet: string) => number | null) {
  const seen = new Set<string>();
  return names.flatMap((x) => {
    const key = x.name.toUpperCase();
    if (seen.has(key) || !goodName(x.name)) return [];
    let tokens: ReturnType<typeof xlsTokens>;
    try {
      tokens = xlsTokens(parseFormula(x.formula), place, "cells");
    } catch {
      return [];
    }
    if (!tokens) return [];
    seen.add(key);
    return [{ ...x, tokens }];
  });
}

/** The names among these that an XLS file can hold. */
export function namesForXls(names: DefinedName[] | undefined, sheets: string[]): DefinedName[] {
  const known = new Set(sheets.map((s) => s.toLowerCase()));
  return written(names ?? [], (s) => (known.has(s.toLowerCase()) ? 0 : null)).map(({ name, formula }) => ({ name, formula }));
}

/** The records of the names, which come before all others so that their numbers start from 1, and those numbers. */
export function nameRecords(names: DefinedName[], place: (sheet: string) => number | null): { records: [number, Uint8Array][]; number: (name: string) => number | null } {
  const list = written(names, place);
  const numbers = new Map(list.map((x, i) => [x.name.toUpperCase(), i + 1]));
  return {
    records: list.map(({ name, tokens }) => [0x18, pack([2, 0], [1, 0], [1, name.length], [2, tokens.rgce.length], [2, 0], [2, 0], [4, 0], [1, 1], ...Array.from({ length: name.length }, (_, i): [2, number] => [2, name.charCodeAt(i)]), tokens.rgce, tokens.extra)]),
    number: (name) => numbers.get(name.toUpperCase()) ?? null,
  };
}
