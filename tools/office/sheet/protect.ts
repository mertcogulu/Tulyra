/** What a protected sheet keeps from being changed in the editor. Own code. */
import { styleKey } from "../cell-style";
import { permits } from "../protection";
import type { EditBook, EditSheet } from "./model";

/** Changes that protection leaves alone: how the sheet is seen, printed and named. */
const FREE = new Set<keyof EditSheet>(["name", "cells", "cached", "styles", "page", "state", "tabColor", "freeze"]);

/** Whether a cell of a sheet can't be changed. */
export const isLocked = (s: EditSheet | undefined, row: number, col: number) => !!s?.protection && !s.styles?.[row]?.[col]?.unlocked;

/** Whether an edit changes what its sheet's protection keeps: locked cells, or the sheet's lines, rules and layout. */
export function isBlocked(before: EditSheet | undefined, after: EditSheet | undefined): boolean {
  const p = before?.protection;
  // A renamed sheet's own formulas follow its name.
  if (!p || !after || before === after || before.name !== after.name) return false;
  const free = new Set(FREE);
  if (permits(p, "formatColumns")) for (const k of ["widths", "hiddenCols"] as const) free.add(k);
  if (permits(p, "formatRows")) for (const k of ["heights", "hiddenRows"] as const) free.add(k);
  if (permits(p, "autoFilter")) for (const k of ["filter", "hiddenRows"] as const) free.add(k);
  // Pictures hold whole files, so they are compared as objects only.
  if (permits(p, "objects")) free.add("pictures");
  else if (before.pictures !== after.pictures) return true;
  for (const k of new Set([...Object.keys(before), ...Object.keys(after)]) as Set<keyof EditSheet>)
    if (k !== "pictures" && !free.has(k) && before[k] !== after[k] && JSON.stringify(before[k]) !== JSON.stringify(after[k])) return true;
  const looks = permits(p, "formatCells");
  const rows = Math.max(before.cells.length, after.cells.length, before.styles?.length ?? 0, after.styles?.length ?? 0);
  for (let r = 0; r < rows; r++) {
    const [a, b, x, y] = [before.cells[r], after.cells[r], before.styles?.[r], after.styles?.[r]];
    if (a === b && x === y) continue;
    const cols = Math.max(a?.length ?? 0, b?.length ?? 0, x?.length ?? 0, y?.length ?? 0);
    for (let c = 0; c < cols; c++) {
      if (x?.[c]?.unlocked) continue;
      if ((a?.[c] ?? "") !== (b?.[c] ?? "")) return true;
      if (x?.[c] !== y?.[c] && styleKey(x?.[c]) !== styleKey(y?.[c]) && !(looks && !y?.[c]?.unlocked)) return true;
    }
  }
  return false;
}

/** A sheet protected, without a password, or not protected any more. */
export function setProtected(book: EditBook, sheet: number, on: boolean): EditBook {
  const s = { ...book.sheets[sheet]! };
  if (on === !!s.protection) return book;
  if (on) s.protection = {};
  else delete s.protection;
  return { ...book, sheets: book.sheets.map((x, i) => (i === sheet ? s : x)) };
}
