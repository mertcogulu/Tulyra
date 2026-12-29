import { describe, expect, it } from "vitest";
import { DEFAULT_PAGE, withMargins } from "@/tools/office/page-setup";
import { Calculator, type EditBook, type EditSheet } from "@/tools/office/sheet/model";
import { columnPages, printArea, printedCells, sheetToPrintHtml } from "@/tools/office/sheet/print";

const page = withMargins(DEFAULT_PAGE, "narrow");
const print = (s: Partial<EditSheet>, gridLines = false) => {
  const book: EditBook = { sheets: [{ name: "S", cells: [], ...s }] };
  return sheetToPrintHtml(book, new Calculator(book), 0, printArea(book, 0)!, { page, locale: "en", gridLines });
};
const cells = (html: string) => [...html.matchAll(/<td([^>]*)>(.*?)<\/td>/g)].map((m) => ({ attrs: m[1]!, inner: m[2]!, text: m[2]!.replace(/<[^>]*>/g, "") }));

describe("sheet printing", () => {
  it("prints content, fills, borders and merged ranges, and nothing for an empty sheet", () => {
    const book = (s: Partial<EditSheet>): EditBook => ({ sheets: [{ name: "S", cells: [], ...s }] });
    expect(printArea(book({}), 0)).toBeNull();
    expect(printArea(book({ cells: [["a"]], styles: [[{ bold: true }, { bold: true }], [undefined, undefined, { fill: "FFFF00" }]] }), 0)).toEqual({ top: 0, left: 0, bottom: 1, right: 2 });
    const merged = book({ cells: [["a"]], merges: [{ top: 0, left: 0, bottom: 2, right: 3 }], hiddenRows: [1], hiddenCols: [0, 9] });
    expect(printArea(merged, 0)).toEqual({ top: 0, left: 0, bottom: 2, right: 3 });
    expect(printedCells(merged, 0, { top: 0, left: 0, bottom: 2, right: 3 })).toBe(6);
  });

  it("reaches over the empty columns the last text of a row spills into", () => {
    const area = (s: Partial<EditSheet>, width: number) => printArea({ sheets: [{ name: "S", cells: [["a", "long"], ["b"]], ...s }] }, 0, (r, c) => (r === 0 && c === 1 ? width : 0))!.right;
    expect(area({}, 100)).toBe(1);
    expect(area({}, 101)).toBe(2);
    expect(area({}, 300)).toBe(3);
    expect(area({}, 1e6)).toBe(31);
    expect(area({ hiddenCols: [2] }, 101)).toBe(3);
    expect(area({ styles: [[undefined, { wrap: true }]] }, 300)).toBe(1);
    expect(area({ styles: [[undefined, { align: "right" }]] }, 300)).toBe(1);
  });

  it("fits columns to the paper down to half size, then splits them", () => {
    expect(columnPages([100, 100], 400)).toEqual({ scale: 1, pages: [[0, 1]] });
    expect(columnPages([400, 400], 600)).toEqual({ scale: 0.75, pages: [[0, 1]] });
    expect(columnPages([400, 400, 400, 400], 500)).toEqual({ scale: 0.5, pages: [[0, 1], [2, 3]] });
    // A column wider than the paper has a page of its own.
    expect(columnPages([100, 3000, 100], 500)).toEqual({ scale: 0.5, pages: [[0, 0], [1, 1], [2, 2]] });
  });

  it("writes values as shown, escaped, with their formatting, and leaves out hidden cells", () => {
    const [html] = print({ cells: [["<b>&", "=1+1", "hid"], ["x"], ["1234.5", "TRUE"]], styles: [[{ bold: true, color: "FF0000" }], [], [{ numFmt: "#,##0.00" }]], hiddenRows: [1], hiddenCols: [2] });
    const all = cells(html!);
    expect(all.map((c) => c.text)).toEqual(["&lt;b&gt;&amp;", "2", "1,234.50", "TRUE"]);
    expect(all[0]!.inner).toContain("font-weight:700");
    expect(all[0]!.inner).toContain("color:#FF0000");
    expect(all[1]!.inner).toContain("text-align:right");
    expect(all[3]!.inner).toContain("text-align:center");
  });

  it("spans merged ranges, also across the frozen rows, with the text once", () => {
    const [plain] = print({ cells: [["m", "", "x"], ["", "", "y"]], merges: [{ top: 0, left: 0, bottom: 1, right: 1 }] });
    expect(cells(plain!).map((c) => [c.text, /colspan="2" rowspan="2"/.test(c.attrs)])).toEqual([["m", true], ["x", false], ["y", false]]);
    const [frozen] = print({ cells: [["m", "x"], ["", "y"], ["", "z"]], merges: [{ top: 0, left: 0, bottom: 2, right: 0 }], freeze: { rows: 1, cols: 0 } });
    expect(frozen).toMatch(/<thead><tr[^>]*><td.*<\/thead><tbody>/);
    expect(cells(frozen!).map((c) => c.text)).toEqual(["m", "x", "", "y", "z"]);
    expect(cells(frozen!)[2]!.attrs).toContain('rowspan="2"');
  });

  it("draws a cell's border from either side, over grid lines", () => {
    const s = { cells: [["a", "b"]], styles: [[undefined, { borderLeft: "medium 1F4E79" }]] };
    expect(cells(print(s)[0]!)[0]!.attrs).toContain("border-right:2px solid #1F4E79");
    expect(print(s)[0]).not.toContain("#bfbfbf");
    expect(cells(print(s, true)[0]!)[0]!.attrs).toContain("border-left:1px solid #bfbfbf");
  });

  it("leaves out the grid lines spilled text crosses", () => {
    const book: EditBook = { sheets: [{ name: "S", cells: [["long", "", "", "x"]] }] };
    const [html] = sheetToPrintHtml(book, new Calculator(book), 0, printArea(book, 0)!, { page, locale: "en", gridLines: true, textPx: (r, c) => (c === 0 ? 150 : 5) });
    expect(cells(html!).map((c) => [c.attrs.includes("border-left:"), c.attrs.includes("border-right:")])).toEqual([[true, false], [false, true], [true, true], [true, true]]);
  });

  it("lets text spill over empty neighbours only, and numbers not at all", () => {
    const spill = (row: string[]) => cells(print({ cells: [row] })[0]!)[0]!.inner.includes("margin:0 -112px 0 -0px");
    expect(spill(["long", "", "x"])).toBe(true);
    expect(spill(["long", "x", ""])).toBe(false);
    expect(spill(["12", "", "x"])).toBe(false);
  });
});
