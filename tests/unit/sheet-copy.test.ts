import { describe, expect, it } from "vitest";
import type { CondRule } from "../../tools/office/conditional";
import { clearLook, joinRanges, outside, pasteLook } from "../../tools/office/sheet/copy";
import type { EditBook, EditSheet } from "../../tools/office/sheet/model";

const box = (top: number, left: number, bottom: number, right: number) => ({ top, left, bottom, right });
const rule = (ranges: CondRule["ranges"], f = "=A1>1"): CondRule => ({ type: "expression", attrs: {}, ranges, formulas: [f], look: { bold: true } });
const book = (...sheets: Partial<EditSheet>[]): EditBook => ({ sheets: sheets.map((s, i) => ({ name: `S${i}`, cells: [], ...s })) });
const put = (b: EditBook, from: ReturnType<typeof box>, to: ReturnType<typeof box>, sheet = 0, keep = false) => pasteLook(b, sheet, { sheet: b.sheets[0]!, box: from }, to, keep);

describe("the look of copied cells", () => {
  it("cuts boxes out of ranges and joins ranges", () => {
    expect(outside(box(0, 0, 4, 4), box(1, 1, 2, 2))).toEqual([box(0, 0, 0, 4), box(3, 0, 4, 4), box(1, 0, 2, 0), box(1, 3, 2, 4)]);
    expect(outside(box(0, 0, 1, 1), box(5, 5, 6, 6))).toEqual([box(0, 0, 1, 1)]);
    expect(outside(box(1, 1, 1, 1), box(0, 0, 3, 3))).toEqual([]);
    expect(joinRanges([box(0, 0, 0, 0), box(2, 0, 2, 0), box(1, 0, 1, 0), box(0, 1, 2, 1)])).toEqual([box(0, 0, 2, 1)]);
    expect(joinRanges([box(0, 0, 0, 0), box(1, 1, 1, 1)])).toHaveLength(2);
  });

  it("replaces formatting, also with none, and repeats one cell's", () => {
    const b = book({ styles: [[{ bold: true }, undefined], [{ italic: true }, { italic: true }]] });
    expect(put(b, box(0, 0, 0, 1), box(1, 0, 1, 1)).sheets[0]!.styles).toEqual([[{ bold: true }], [{ bold: true }]]);
    const filled = put(b, box(0, 0, 0, 0), box(1, 0, 2, 1)).sheets[0]!.styles!;
    expect(filled.slice(1)).toEqual([[{ bold: true }, { bold: true }], [{ bold: true }, { bold: true }]]);
  });

  it("copies whole merged cells, in place of those pasted over", () => {
    const b = book({ merges: [box(0, 0, 0, 1), box(0, 2, 5, 2), box(3, 0, 4, 0)] });
    expect(put(b, box(0, 0, 1, 1), box(3, 0, 4, 1)).sheets[0]!.merges).toEqual([box(0, 0, 0, 1), box(0, 2, 5, 2), box(3, 0, 3, 1)]);
    // A single cell pasted, or a fill, leaves them.
    expect(put(b, box(9, 9, 9, 9), box(3, 0, 4, 0), 0, true).sheets[0]!.merges).toEqual(b.sheets[0]!.merges);
  });

  it("gives a rule on the same sheet more cells, however often it is pasted", () => {
    const b = book({ conditional: [rule([box(0, 0, 1, 0)])] });
    const copied = { sheet: b.sheets[0]!, box: box(0, 0, 1, 0) };
    let next = pasteLook(b, 0, copied, box(2, 0, 3, 0));
    next = pasteLook(next, 0, copied, box(8, 0, 9, 0));
    expect(next.sheets[0]!.conditional).toEqual([rule([box(0, 0, 3, 0), box(8, 0, 9, 0)])]);
  });

  it("moves a rule's formulas when its first cell changes", () => {
    const b = book({ conditional: [rule([box(2, 1, 2, 1)], "=B3>$A$1")] }, {});
    expect(put(b, box(2, 1, 2, 1), box(0, 0, 0, 0)).sheets[0]!.conditional).toEqual([rule([box(2, 1, 2, 1), box(0, 0, 0, 0)], "=A1>$A$1")]);
    expect(put(b, box(2, 1, 2, 1), box(5, 2, 5, 2), 1).sheets[1]!.conditional).toEqual([rule([box(5, 2, 5, 2)], "=C6>$A$1")]);
  });

  it("takes cells pasted over out of their rules", () => {
    const b = book({ conditional: [rule([box(0, 0, 3, 0)])] });
    expect(put(b, box(0, 5, 0, 5), box(0, 0, 0, 0)).sheets[0]!.conditional).toEqual([rule([box(1, 0, 3, 0)], "=A2>1")]);
    expect(put(b, box(0, 5, 0, 5), box(0, 0, 3, 0)).sheets[0]!).not.toHaveProperty("conditional");
  });

  it("repeats a look of several rows, from where it starts", () => {
    const b = book({ styles: [[], [], [{ bold: true }], [{ italic: true }]], merges: [box(3, 0, 3, 1)], conditional: [rule([box(2, 0, 2, 0)], "=A3>1"), rule([box(2, 1, 3, 1)], "=B3>2")] });
    const src = { sheet: b.sheets[0]!, box: box(2, 0, 3, 1) };
    // Upwards, one row and a half of it: the row nearest to it is its last.
    const up = pasteLook(b, 0, src, box(0, 0, 1, 1), false, { row: 2, col: 0 }).sheets[0]!;
    expect(up.styles!.slice(0, 2)).toEqual([[{ bold: true }], [{ italic: true }]]);
    const down = pasteLook(b, 0, src, box(4, 0, 8, 1), false, { row: 2, col: 0 }).sheets[0]!;
    expect(down.styles!.slice(4)).toEqual([[{ bold: true }], [{ italic: true }], [{ bold: true }], [{ italic: true }], [{ bold: true }]]);
    expect(down.merges).toEqual([box(3, 0, 3, 1), box(5, 0, 5, 1), box(7, 0, 7, 1)]);
    expect(down.conditional![0]!.ranges).toEqual([box(2, 0, 2, 0), box(4, 0, 4, 0), box(6, 0, 6, 0), box(8, 0, 8, 0)]);
    expect(down.conditional![1]!.ranges).toEqual([box(2, 1, 8, 1)]);
  });

  it("clears the look of cut cells, and leaves a plain book alone", () => {
    const b = book({ styles: [[{ bold: true }, { bold: true }]], merges: [box(0, 0, 0, 1)], conditional: [rule([box(0, 0, 0, 1)])] });
    expect(clearLook(b, 0, box(0, 0, 0, 1)).sheets[0]).toEqual({ name: "S0", cells: [] });
    const plain = book({});
    expect(clearLook(plain, 0, box(0, 0, 5, 5))).toBe(plain);
    expect(put(plain, box(0, 0, 0, 0), box(1, 1, 1, 1))).toBe(plain);
  });
});
