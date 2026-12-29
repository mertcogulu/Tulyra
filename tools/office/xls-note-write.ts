/**
 * What is drawn on the sheets of an Excel 97–2003 file: notes, and the arrows of a filter's header. A note is a text box drawn beside its cell (Office's drawing records,
 * MS-ODRAW, in MSODRAWING), an object with its text (OBJ, TXO) and a NOTE that ties it to the cell. Own code; the
 * layout and values were compared with those of Apache POI and Spreadsheet::WriteExcel.
 */
import type { StyleGrid } from "./cell-style";
import type { MergedRange } from "./merges";
import { pack } from "./xls-write";

/** Objects have numbers of two bytes. */
const MAX_NOTES = 65_000;
/** Shapes are numbered in blocks of this many; a sheet's start a block of their own. */
const BLOCK = 1024;
/** The bytes of one note's shape, its text box among them. */
const SHAPE = 128;
/** Those of an arrow. */
const ARROW = 96;
const TIP = 0x08000050;
/** Characters of a text in one record, which holds up to 8,224 bytes. */
const PART = 4000;

/** A drawing record: version, instance, type and length. `size` counts what follows in later records. */
const draw = (version: number, instance: number, type: number, body: Uint8Array, size = body.length) => pack([2, version | (instance << 4)], [2, type], [4, size], body);
const options = (...list: [id: number, value: number][]) => draw(3, list.length, 0xf00b, pack(...list.flatMap(([id, v]): [2 | 4, number][] => [[2, id], [4, v]])));

/** Numbers the shapes of a workbook's sheets. */
export class XlsDrawings {
  /** For each drawing, how many shapes it has. */
  private readonly drawings: number[] = [];
  private block = 1;

  /** The records of a sheet's notes and its filter's arrows, as [type, contents], which go before WINDOW2. `active` columns hide rows. */
  sheet(styles: StyleGrid, filter?: { range: MergedRange; active: number[] }): [number, Uint8Array][] {
    const notes = styles.slice(0, 0x10000).flatMap((line, row) => (line ?? []).slice(0, 0x100).flatMap((st, col) => (st?.note ? [{ row, col, text: st.note.slice(0, 32_767) }] : []))).slice(0, MAX_NOTES);
    const arrows = filter ? Array.from({ length: filter.range.right - filter.range.left + 1 }, (_, i) => filter.range.left + i) : [];
    if (!notes.length && !arrows.length) return [];
    const count = arrows.length + notes.length + 1;
    const first = this.block * BLOCK;
    this.drawings.push(count);
    this.block += Math.ceil(count / BLOCK);

    const group = pack(draw(1, 0, 0xf009, new Uint8Array(16)), draw(2, 0, 0xf00a, pack([4, first], [4, 0x05])));
    const shapes = 8 + group.length + SHAPE * notes.length + ARROW * arrows.length;
    const start = pack(
      draw(15, 0, 0xf002, draw(0, this.drawings.length, 0xf008, pack([4, count], [4, first + count - 1])), 16 + 8 + shapes),
      draw(15, 0, 0xf003, draw(15, 0, 0xf004, group), shapes),
    );
    const drops = arrows.flatMap((col, i): [number, Uint8Array][] => {
      const row = filter!.range.top;
      // Over the header's cell, which moves and sizes with it.
      const shape = pack(
        draw(2, 201, 0xf00a, pack([4, first + 1 + i], [4, 0x0a00])),
        options([0x7f, 0x01040104], [0xbf, 0x00080008], [0x1bf, 0x00010000], [0x1ff, 0x00080000], [0x3bf, 0x000a0000]),
        draw(0, 0, 0xf010, pack([2, 1], [2, col], [2, 0], [2, row], [2, 0], ...(col < 0xff ? [[2, col + 1] as [2, number], [2, 0] as [2, number]] : [[2, col] as [2, number], [2, 1023] as [2, number]]), ...(row < 0xffff ? [[2, row + 1] as [2, number], [2, 0] as [2, number]] : [[2, row] as [2, number], [2, 255] as [2, number]]))),
        draw(0, 0, 0xf011, new Uint8Array()),
      );
      const list = Uint8Array.from([0, 0, 0, 0, 1, 0, 1, 3, 0, 0, filter!.active.includes(col) ? 0x0a : 0x02, 0, 8, 0, 0x57, 0]);
      return [
        [0x00ec, pack(i ? new Uint8Array() : start, draw(15, 0, 0xf004, shape))],
        [0x005d, pack([2, 0x15], [2, 18], [2, 20], [2, i + 1], [2, 0x2101], new Uint8Array(12), [2, 0x0c], [2, 20], Uint8Array.from([0, 0, 0, 0, 0, 0, 0, 0, 0x64, 0, 1, 0, 0x0a, 0, 0, 0, 0x10, 0, 1, 0]), [2, 0x13], [2, 0x1fee], list, [4, 0])],
      ];
    });
    const out = notes.flatMap(({ row, col, text }, k): [number, Uint8Array][] => {
      const i = arrows.length + k;
      const shape = pack(
        draw(2, 202, 0xf00a, pack([4, first + 1 + i], [4, 0x0a00])),
        // A box as wide as its text needs, in the colours of a tip, hidden until its cell is pointed at.
        options([0x80, 0], [0xbf, 0x00080008], [0x158, 0], [0x181, TIP], [0x183, TIP], [0x1bf, 0x00110010], [0x201, 0], [0x23f, 0x00030003], [0x3bf, 0x000a0002]),
        draw(0, 0, 0xf010, anchor(row, col, text)),
        draw(0, 0, 0xf011, new Uint8Array()),
      );
      const id = i + 1;
      return [
        // The shape's last part, its text box, comes in a record after the object.
        [0x00ec, pack(i ? new Uint8Array() : start, draw(15, 0, 0xf004, shape, SHAPE - 8))],
        [0x005d, pack([2, 0x15], [2, 18], [2, 25], [2, id], [2, 0x4011], new Uint8Array(12), [2, 0x0d], [2, 22], new Uint8Array(22), [4, 0])],
        [0x00ec, draw(0, 0, 0xf00d, new Uint8Array())],
        [0x01b6, pack([2, 0x0212], [2, 0], [4, 0], [2, 0], [2, text.length], [2, 16], [4, 0])],
        ...Array.from({ length: Math.ceil(text.length / PART) }, (_, n): [number, Uint8Array] => {
          const part = text.slice(n * PART, (n + 1) * PART);
          return [0x003c, pack([1, 1], ...Array.from({ length: part.length }, (_, j): [2, number] => [2, part.charCodeAt(j)]))];
        }),
        // The whole text in the workbook's first font.
        [0x003c, pack([4, 0], [4, 0], [2, text.length], [2, 0], [4, 0])],
      ];
    });
    // The author can't be left empty.
    return [...drops, ...out, ...notes.map(({ row, col }, i): [number, Uint8Array] => [0x001c, pack([2, row], [2, col], [2, 0], [2, arrows.length + i + 1], [2, 1], [1, 0], [1, 0x20], [1, 0])])];
  }

  /** The workbook's record of its drawings (MSODRAWINGGROUP), which goes before the shared strings; null without any. */
  group(): Uint8Array | null {
    if (!this.drawings.length) return null;
    // Each block of numbers with the drawing it belongs to and how many of it are taken.
    const blocks = this.drawings.flatMap((count, d) => Array.from({ length: Math.ceil(count / BLOCK) }, (_, i) => [d + 1, Math.min(BLOCK, count - i * BLOCK)] as const));
    const last = blocks.at(-1)!;
    const all = pack([4, blocks.length * BLOCK + last[1]], [4, blocks.length + 1], [4, this.drawings.reduce((n, c) => n + c, 0)], [4, this.drawings.length], ...blocks.flatMap(([d, n]): [4, number][] => [[4, d], [4, n]]));
    return draw(
      15,
      0,
      0xf000,
      pack(
        draw(0, 0, 0xf006, all),
        options([0xbf, 0x00080008], [0x181, 0x08000009], [0x1c0, 0x08000040]),
        draw(0, 4, 0xf11e, pack([4, 0x0800000d], [4, 0x0800000c], [4, 0x08000017], [4, 0x100000f7])),
      ),
    );
  }
}

/** Where a note's box stands: right of its cell and a little above, two columns wide and as high as its text, within the sheet. */
function anchor(row: number, col: number, text: string): Uint8Array {
  const lines = text.split("\n").reduce((n, line) => n + Math.max(1, Math.ceil(line.length / 20)), 0);
  const high = Math.min(30, Math.max(4, lines + 1));
  const left = Math.min(col + 1, 0xff - 3);
  const top = Math.min(Math.max(0, row - 1), 0xffff - high);
  return pack([2, 3], [2, left], [2, 240], [2, top], [2, 100], [2, left + 2], [2, 240], [2, top + high], [2, 100]);
}
