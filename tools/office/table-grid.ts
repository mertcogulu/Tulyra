/** Merged cells of document tables: from the ways files store them to one, and back. Own code. */
import type { Block, Table } from "./docx";

type Cell = Table["rows"][number]["cells"][number];

/** A cell as a file gives it, before the merged ones are joined. */
export interface FileCell {
  blocks: Block[];
  span: number;
  /** Continues the cell above it. */
  below?: boolean;
  /** Where its sides are, in any unit, when the file gives that in place of a number of columns. */
  sides?: [number, number];
}

/** The most columns a cell can take up, as in Word. */
export const MAX_SPAN = 63;
export const tidySpan = (v: unknown) => Math.max(1, Math.min(MAX_SPAN, Math.floor(Number(v)) || 1));

/** Sides this close (in twips) are the same one: programs round them differently from row to row. */
const SAME_SIDE = 30;

/** Columns from the sides of cells, so that a wide cell takes up the columns of the narrower ones above and below it. */
function columnsOfSides(rows: FileCell[][]): FileCell[][] {
  if (!rows.every((row) => row.every((c) => c.sides && c.sides[1] > c.sides[0]))) return rows;
  const all = rows.flatMap((row) => row.flatMap((c) => c.sides!)).sort((a, b) => a - b);
  const column = new Map<number, number>();
  let from = -Infinity;
  let n = -1;
  for (const x of all) {
    if (x - from > SAME_SIDE) {
      from = x;
      n++;
    }
    column.set(x, n);
  }
  if (n > MAX_SPAN) return rows;
  return rows.map((row) => {
    const out: FileCell[] = [];
    let at = 0;
    for (const c of row) {
      const [left, right] = [column.get(c.sides![0])!, column.get(c.sides![1])!];
      // A row that starts further in, or leaves a gap, has an empty cell there.
      if (left > at) out.push({ blocks: [], span: left - at });
      out.push({ ...c, span: Math.max(1, right - Math.max(at, left)) });
      at = Math.max(at + 1, right);
    }
    return out;
  });
}

/** Leaves out rows without cells of their own (all merged with those above), and ends merged cells at the last row. */
export function tidyRows(rows: Table["rows"]): Table["rows"] {
  const before = [0];
  for (const row of rows) before.push(before[before.length - 1]! + (row.cells.length ? 1 : 0));
  rows.forEach((row, r) => {
    for (const c of row.cells) {
      if (c.down === undefined) continue;
      const down = before[Math.min(rows.length, r + Math.max(1, c.down))]! - before[r]!;
      if (down > 1) c.down = down;
      else delete c.down;
    }
  });
  return rows.filter((row) => row.cells.length);
}

/** The rows of a table from cells that say whether they continue the one above. */
export function tableRows(source: FileCell[][]): Table["rows"] {
  const rows = columnsOfSides(source);
  let above = new Map<number, Cell>();
  return tidyRows(
    rows.map((row) => {
      const here = new Map<number, Cell>();
      const cells: Cell[] = [];
      let at = 0;
      for (const c of row) {
        const first = c.below ? above.get(at) : undefined;
        if (first && first.span === c.span) {
          first.down = (first.down ?? 1) + 1;
          here.set(at, first);
        } else {
          const cell: Cell = { blocks: c.blocks, span: c.span };
          cells.push(cell);
          here.set(at, cell);
        }
        at += c.span;
      }
      above = here;
      return { cells };
    }),
  );
}

/** A place in a row: a cell, the part of one that starts further up (`below`), or nothing (no cell). */
export interface Slot {
  cell?: Cell;
  below?: boolean;
  span: number;
}

/** Every row of a table from its first column to its last, as formats that write merged cells row by row need it. */
export function tableGrid(rows: Table["rows"]): { cols: number; rows: Slot[][] } {
  let open = new Map<number, { cell: Cell; span: number; left: number }>();
  const widths: number[] = [];
  const out = rows.map((row) => {
    const slots: Slot[] = [];
    const next: typeof open = new Map();
    let at = 0;
    const passOpen = () => {
      for (let o = open.get(at); o; o = open.get(at)) {
        slots.push({ cell: o.cell, below: true, span: o.span });
        if (o.left > 1) next.set(at, { ...o, left: o.left - 1 });
        open.delete(at);
        at += o.span;
      }
    };
    for (const cell of row.cells) {
      passOpen();
      let span = 1;
      // A cell ends where one from above stands in its way.
      while (span < cell.span && !open.has(at + span)) span++;
      slots.push({ cell, span });
      if ((cell.down ?? 1) > 1) next.set(at, { cell, span, left: cell.down! - 1 });
      at += span;
    }
    for (const start of [...open.keys()].sort((a, b) => a - b)) {
      if (start < at) continue;
      for (; at < start; at++) slots.push({ span: 1 });
      passOpen();
    }
    widths.push(at);
    open = next;
    return slots;
  });
  const cols = widths.reduce((a, b) => Math.max(a, b), 0);
  out.forEach((slots, r) => {
    for (let k = widths[r]!; k < cols; k++) slots.push({ span: 1 });
  });
  return { cols, rows: out };
}

/** The attributes of a cell in HTML. */
export const spanHtml = (c: Cell): string => `${c.span > 1 ? ` colspan="${c.span}"` : ""}${(c.down ?? 1) > 1 ? ` rowspan="${c.down}"` : ""}`;
