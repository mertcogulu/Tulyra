import { describe, expect, it } from "vitest";
import { Calculator, type EditBook } from "@/tools/office/sheet/model";
import { currentRegion, duplicateRows, looksLikeHeader, removeRows, sortRange } from "@/tools/office/sheet/sort";

const bookOf = (cells: string[][], cached?: string[][]): EditBook => ({ sheets: [{ name: "Sheet1", cells, ...(cached ? { cached } : {}) }] });
const sorted = (cells: string[][], range: { top: number; bottom: number; left: number; right: number }, key: number, descending = false) => {
  const book = bookOf(cells);
  const calc = new Calculator(book);
  return sortRange(book, 0, range, key, descending, (r, c) => calc.value(0, r, c), "en").sheets[0]!.cells;
};

describe("sorting ranges", () => {
  it("sorts numbers before text before TRUE/FALSE, text without case, empty cells last both ways", () => {
    const col = [["pear"], ["10"], [""], ["Apple"], ["TRUE"], ["2"], ["apple"], ["banana"], ["FALSE"]];
    const range = { top: 0, bottom: 8, left: 0, right: 0 };
    expect(sorted(col, range, 0).map((r) => r[0])).toEqual(["2", "10", "Apple", "apple", "banana", "pear", "FALSE", "TRUE", ""]);
    expect(sorted(col, range, 0, true).map((r) => r[0])).toEqual(["TRUE", "FALSE", "pear", "banana", "Apple", "apple", "10", "2", ""]);
  });

  it("finds rows that repeat others and moves the rest up within the range", () => {
    const cells = [["Ann", "1", "=B1*2", "a"], ["ann", "=1", "=B2*2", "b"], ["Bob", "'1", "=B3*2", "c"], ["Ann", "2", "=B4*2", "d"], ["Bob", "1", "", "e"], ["", "", "", "f"], ["", "", "", "g"], ["x", "", "", "h"]];
    const styles = [[], [], [], [{ bold: true as const }, undefined, undefined, { italic: true as const }], [{ fill: "FF0000" }]];
    const book: EditBook = { sheets: [{ name: "S", cells, styles }], names: [{ name: "Rate", formula: "=0.5" }] };
    const calc = new Calculator(book);
    const range = { top: 0, bottom: 6, left: 0, right: 2 };
    const rows = (...cols: number[]) => duplicateRows(range, cols, (r, c) => calc.value(0, r, c));
    // Text that looks like a number isn't one; empty rows are the same.
    expect([rows(0, 1), rows(0), rows(1), rows(2), rows()]).toEqual([[1, 6], [1, 3, 4, 6], [1, 4, 6], [1, 2, 5, 6], []]);
    const out = removeRows(book, 0, range, [1, 4, 6]);
    expect(out.sheets[0]!.cells).toEqual([["Ann", "1", "=B1*2", "a"], ["Bob", "'1", "=B2*2", "b"], ["Ann", "2", "=B3*2", "c"], ["", "", "", "d"], ["", "", "", "e"], ["", "", "", "f"], ["", "", "", "g"], ["x", "", "", "h"]]);
    expect(out.sheets[0]!.styles!.map((r) => r.map((x) => x ?? null))).toEqual([[], [], [{ bold: true }], [null, null, null, { italic: true }]]);
    expect(out.names).toEqual(book.names);
    expect(removeRows(book, 0, range, [])).toBe(book);
  });

  it("goes by several columns, each in its order, and keeps the workbook's names", () => {
    const cells = [["b", "2", "x"], ["a", "1", "y"], ["B", "10", "z"], ["a", "", "w"], ["a", "1", "v"], ["", "5", "u"]];
    const book: EditBook = { ...bookOf(cells), names: [{ name: "Rate", formula: "=0.5" }] };
    const calc = new Calculator(book);
    const by = (...keys: { col: number; descending?: boolean }[]) => sortRange(book, 0, { top: 0, bottom: 5, left: 0, right: 2 }, keys, false, (r, c) => calc.value(0, r, c), "en");
    const last = (b: EditBook) => b.sheets[0]!.cells.map((r) => r[2]).join("");
    expect(last(by({ col: 0 }, { col: 1 }))).toBe("yvwxzu");
    expect(last(by({ col: 0 }, { col: 1, descending: true }))).toBe("yvwzxu");
    expect(last(by({ col: 0, descending: true }, { col: 1, descending: true }, { col: 2 }))).toBe("zxvywu");
    expect(by({ col: 1 }).names).toEqual(book.names);
  });

  it("moves whole rows of the range only, by a formula's value, with formulas moved as if copied", () => {
    const cells = [
      ["Name", "Qty", "Price", "Total", "keep"],
      ["Pears", "3", "2", "=B2*C2", "x1"],
      ["Apples", "10", "1", "=B3*C3", "x2"],
      ["Figs", "1", "9", "=B4*C4", "x3"],
      ["", "", "", "=SUM(D2:D4)"],
    ];
    const out = sorted(cells, { top: 1, bottom: 3, left: 0, right: 3 }, 3, true);
    expect(out.slice(0, 4)).toEqual([
      ["Name", "Qty", "Price", "Total", "keep"],
      ["Apples", "10", "1", "=B2*C2", "x1"],
      ["Figs", "1", "9", "=B3*C3", "x2"],
      ["Pears", "3", "2", "=B4*C4", "x3"],
    ]);
    // A reference from outside the range still points at the same cells.
    expect(out[4]![3]).toBe("=SUM(D2:D4)");
  });

  it("keeps equal rows in their order, and returns the same book when nothing moves", () => {
    const cells = [["b", "1"], ["a", "2"], ["b", "3"], ["a", "4"]];
    expect(sorted(cells, { top: 0, bottom: 3, left: 0, right: 1 }, 0)).toEqual([["a", "2"], ["a", "4"], ["b", "1"], ["b", "3"]]);
    const book = bookOf([["1"], ["2"], [""]]);
    const calc = new Calculator(book);
    expect(sortRange(book, 0, { top: 0, bottom: 2, left: 0, right: 0 }, 0, false, (r, c) => calc.value(0, r, c))).toBe(book);
  });

  it("moves stored values of formulas with their cells", () => {
    const book = bookOf([["=FOO(1)", "b"], ["=FOO(2)", "a"]], [["9", ""], ["8", ""]]);
    const calc = new Calculator(book);
    const out = sortRange(book, 0, { top: 0, bottom: 1, left: 0, right: 1 }, 1, false, (r, c) => calc.value(0, r, c)).sheets[0]!;
    expect(out.cells).toEqual([["=FOO(2)", "a"], ["=FOO(1)", "b"]]);
    expect(out.cached).toEqual([["8", ""], ["9", ""]]);
  });

  it("moves formatting with its rows, within the sorted columns only", () => {
    const book: EditBook = {
      sheets: [
        {
          name: "Sheet1",
          cells: [
            ["b", "2", "x"],
            ["a", "1", "y"],
          ],
          styles: [[{ fill: "FFFF00" }, undefined, { bold: true }], [undefined, { italic: true }]],
        },
      ],
    };
    const calc = new Calculator(book);
    const out = sortRange(book, 0, { top: 0, bottom: 1, left: 0, right: 1 }, 0, false, (r, c) => calc.value(0, r, c), "en").sheets[0]!;
    expect(out.cells).toEqual([
      ["a", "1", "x"],
      ["b", "2", "y"],
    ]);
    expect(out.styles).toEqual([[undefined, { italic: true }, { bold: true }], [{ fill: "FFFF00" }]]);
  });

  it("finds the block of data around a cell and guesses a header row", () => {
    const cells = [
      ["", "", "", ""],
      ["", "Name", "Qty", ""],
      ["", "Pears", "3", ""],
      ["", "Figs", "", "note"],
      ["", "", "", ""],
      ["x", "", "", ""],
    ];
    const region = currentRegion(cells, 2, 1);
    expect(region).toEqual({ top: 1, bottom: 3, left: 1, right: 3 });
    expect(currentRegion(cells, 5, 0)).toEqual({ top: 5, bottom: 5, left: 0, right: 0 });
    const calc = new Calculator(bookOf(cells));
    const value = (r: number, c: number) => calc.value(0, r, c);
    expect(looksLikeHeader(cells, { top: 1, bottom: 3, left: 1, right: 2 }, value)).toBe(true);
    // "note" column: the first row has an empty cell there, so no header is guessed.
    expect(looksLikeHeader(cells, region, value)).toBe(false);
    expect(looksLikeHeader(cells, { top: 2, bottom: 3, left: 1, right: 2 }, value)).toBe(false);
  });
});
