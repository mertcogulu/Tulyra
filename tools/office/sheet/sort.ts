/**
 * Sorting rows of a range, and removing repeated ones, in the spreadsheet editor (unit-tested), as Excel and LibreOffice do:
 * by the calculated values of one or more columns, numbers before text before TRUE/FALSE before errors,
 * text compared without regard to case, equal rows kept in their order, and empty cells last
 * whichever way the sort goes. Formulas in moved cells are moved as if copied there, so a formula
 * that refers to its own row keeps doing so; references from elsewhere into the range keep
 * pointing at the same cells, as in Excel.
 */
import { tidyStyles } from "../cell-style";
import { shiftFormula, type Scalar } from "./formula";
import { isFormula, type EditBook, type EditSheet } from "./model";

export interface Range {
  top: number;
  bottom: number;
  left: number;
  right: number;
}

/** Excel's order of value types when sorting ascending. */
const rank = (v: Scalar): number => (typeof v === "number" ? 0 : typeof v === "string" ? 1 : typeof v === "boolean" ? 2 : 3);

/**
 * The block of filled cells around (row, col), as Excel's "current region": the smallest
 * rectangle holding the cell with no filled cell touching it from outside, diagonals included.
 */
export function currentRegion(cells: string[][], row: number, col: number): Range {
  const filled = (r: number, c: number) => r >= 0 && c >= 0 && (cells[r]?.[c] ?? "") !== "";
  const out: Range = { top: row, bottom: row, left: col, right: col };
  for (let grown = true; grown; ) {
    grown = false;
    for (let c = out.left - 1; c <= out.right + 1; c++) {
      if (out.top > 0 && filled(out.top - 1, c)) {
        out.top--;
        grown = true;
      }
      if (filled(out.bottom + 1, c)) {
        out.bottom++;
        grown = true;
      }
    }
    for (let r = out.top - 1; r <= out.bottom + 1; r++) {
      if (out.left > 0 && filled(r, out.left - 1)) {
        out.left--;
        grown = true;
      }
      if (filled(r, out.right + 1)) {
        out.right++;
        grown = true;
      }
    }
  }
  return out;
}

/** Whether the range's first row looks like column titles: two or more rows, and only text in its first row. */
export function looksLikeHeader(cells: string[][], range: Range, value: (row: number, col: number) => Scalar): boolean {
  if (range.bottom <= range.top) return false;
  for (let c = range.left; c <= range.right; c++) {
    const v = value(range.top, c);
    if (typeof v !== "string" || v === "") return false;
    if (isFormula(cells[range.top]?.[c] ?? "")) return false;
  }
  return true;
}

/** A column to sort by; the next one decides between rows equal in it. */
export interface SortKey {
  col: number;
  descending?: boolean;
}

/** Most columns one sort goes by. */
export const MAX_SORT_KEYS = 8;

/**
 * The book with rows `range.top`..`range.bottom` of the range's columns reordered by the values of
 * column `key`, or of several columns with an order each (`value` gives a cell's calculated value). Returns the same book when the order
 * doesn't change.
 */
export function sortRange(book: EditBook, sheet: number, range: Range, key: number | SortKey[], descending: boolean, value: (row: number, col: number) => Scalar, locale?: string): EditBook {
  const collator = new Intl.Collator(locale, { sensitivity: "accent" });
  const keys: SortKey[] = typeof key === "number" ? [{ col: key, descending }] : key;
  const rows: { src: number; v: Scalar[] }[] = [];
  for (let r = range.top; r <= range.bottom; r++) rows.push({ src: r, v: keys.map((k) => value(r, k.col)) });
  const compare = (a: Scalar, b: Scalar, dir: 1 | -1): number => {
    const blankA = a === null;
    const blankB = b === null;
    if (blankA || blankB) return blankA === blankB ? 0 : blankA ? 1 : -1;
    const ra = rank(a);
    const rb = rank(b);
    if (ra !== rb) return (ra - rb) * dir;
    if (typeof a === "number" && typeof b === "number") return (a - b) * dir;
    if (typeof a === "string" && typeof b === "string") return collator.compare(a, b) * dir;
    if (typeof a === "boolean" && typeof b === "boolean") return (Number(a) - Number(b)) * dir;
    return 0;
  };
  const order = rows.slice().sort((x, y) => {
    for (let i = 0; i < keys.length; i++) {
      const by = compare(x.v[i]!, y.v[i]!, keys[i]!.descending ? -1 : 1);
      if (by) return by;
    }
    return 0;
  });
  return arrange(book, sheet, range, order.map((x) => x.src));
}

/** The rows of a range that hold the same in the given columns as one above them. Texts are the same whatever their case, as in Excel. */
export function duplicateRows(range: Range, cols: number[], value: (row: number, col: number) => Scalar): number[] {
  const seen = new Set<string>();
  const out: number[] = [];
  if (!cols.length) return out;
  for (let r = range.top; r <= range.bottom; r++) {
    const key = JSON.stringify(
      cols.map((c) => {
        const v = value(r, c);
        return typeof v === "string" ? v.toLowerCase() : v === null ? "" : [v];
      }),
    );
    if (seen.has(key)) out.push(r);
    else seen.add(key);
  }
  return out;
}

/** The book without some rows of a range: the ones below them in it move up, and cells outside it stay, as in Excel. */
export function removeRows(book: EditBook, sheet: number, range: Range, rows: number[]): EditBook {
  const gone = new Set(rows);
  const kept = Array.from({ length: range.bottom - range.top + 1 }, (_, i) => range.top + i).filter((r) => !gone.has(r));
  return arrange(book, sheet, range, [...kept, ...rows.map(() => null)]);
}

/** The book with a range's rows taken from others of it, from the top; null: an empty one. The same book when nothing moves. */
function arrange(book: EditBook, sheet: number, range: Range, order: (number | null)[]): EditBook {
  if (order.every((src, i) => src === range.top + i)) return book;

  const s = book.sheets[sheet]!;
  const cells = s.cells.slice();
  const cached = s.cached?.slice();
  const width = range.right - range.left + 1;
  const take = (grid: string[][] | undefined, r: number | null) => Array.from({ length: width }, (_, i) => (r === null ? "" : (grid?.[r]?.[range.left + i] ?? "")));
  const oldCells = order.map((src) => take(s.cells, src));
  const oldCached = order.map((src) => take(s.cached, src));
  order.forEach((src, i) => {
    const r = range.top + i;
    const line = (cells[r] ?? []).slice();
    while (line.length < range.right + 1) line.push("");
    oldCells[i]!.forEach((raw, k) => (line[range.left + k] = isFormula(raw) ? shiftFormula(raw, r - src!, 0) : raw));
    cells[r] = line;
    if (cached && oldCached[i]!.some((v) => v !== "")) {
      const c = (cached[r] ?? []).slice();
      while (c.length < range.right + 1) c.push("");
      oldCached[i]!.forEach((v, k) => (c[range.left + k] = v));
      cached[r] = c;
    } else if (cached?.[r]) {
      const c = cached[r]!.slice();
      for (let k = 0; k < width && range.left + k < c.length; k++) c[range.left + k] = "";
      cached[r] = c;
    }
  });
  while (cells.length < range.bottom + 1) cells.push([]);
  // Formatting moves with its rows, as in Excel.
  let styles = s.styles;
  if (s.styles) {
    const old = order.map((src) => Array.from({ length: width }, (_, i) => (src === null ? undefined : s.styles![src]?.[range.left + i])));
    const grid = s.styles.slice();
    old.forEach((line, i) => {
      const r = range.top + i;
      if (!line.some(Boolean) && !grid[r]?.slice(range.left, range.right + 1).some(Boolean)) return;
      const next = (grid[r] ?? []).slice();
      while (next.length < range.right + 1) next.push(undefined);
      line.forEach((st, k) => (next[range.left + k] = st));
      while (grid.length <= r) grid.push([]);
      grid[r] = next;
    });
    styles = tidyStyles(grid);
  }
  return {
    ...book,
    sheets: book.sheets.map((x, i) => {
      if (i !== sheet) return x;
      const next: EditSheet = { ...x, cells, ...(cached ? { cached } : {}) };
      if (styles) next.styles = styles;
      else delete next.styles;
      return next;
    }),
  };
}
