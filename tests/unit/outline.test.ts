import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { readOds, writeOds } from "../../tools/office/ods";
import { closedAt, groupedLines, groupsByLine, lineGroups, moveOutline, shiftLevels, tidyOutline } from "../../tools/office/outline";
import { convertSheets } from "../../tools/office/sheet/convert";
import { bookFromSheets, groupLines, insertDelete, showLevels, type EditBook } from "../../tools/office/sheet/model";
import { readXls, writeXls } from "../../tools/office/xls";
import { readXlsx, writeXlsx, type Sheet } from "../../tools/office/xlsx";

const levels = [0, 1, 2, 2, 1, 0, 1];
const rows = Array.from({ length: 8 }, (_, r) => [`${r}`, "b", "c", "d"]);
const outline = { rows: levels, cols: [0, 1, 1] };
const o = { types: true, header: false };

describe("grouped lines", () => {
  it("are found from their levels", () => {
    expect(lineGroups(levels)).toEqual([{ from: 1, to: 4, level: 1 }, { from: 6, to: 6, level: 1 }, { from: 2, to: 3, level: 2 }]);
    // Levels that skip one, or have the same lines, are one group.
    expect(lineGroups([3, 3])).toEqual([{ from: 0, to: 1, level: 1 }]);
    expect(lineGroups(undefined)).toEqual([]);
    expect([...groupsByLine({ rows: levels }, "row")].map(([at, g]) => [at, g.from])).toEqual([[5, 1], [7, 6], [4, 2]]);
    expect([...groupsByLine({ rows: levels, above: true }, "row").keys()]).toEqual([0, 5, 1]);
    expect([...closedAt({ rows: levels }, "row", new Set([2, 3, 6]))]).toEqual([7, 4]);
  });

  it("are tidied, changed and moved", () => {
    expect(tidyOutline({ rows: [1, 9, -2, 0], cols: [0], left: true, above: true }, 10, 10)).toEqual({ rows: [1, 7], above: true });
    const holes: number[] = [];
    holes[2] = 1;
    expect(tidyOutline({ rows: holes }, 10, 10)).toEqual({ rows: [0, 0, 1] });
    expect([tidyOutline({ rows: [0, 0, 1] }, 2, 2), tidyOutline(undefined, 2, 2)]).toEqual([undefined, undefined]);
    expect(shiftLevels(undefined, "col", 1, 2, 1)).toEqual({ cols: [0, 1, 1] });
    expect(shiftLevels({ rows: [1, 7] }, "row", 0, 2, 1).rows).toEqual([2, 7, 1]);
    const move = (at: number, count: number) => moveOutline({ rows: [0, 1, 2, 2] }, "row", at, count)!.rows;
    expect([move(2, 1), move(1, 2), move(0, 1), move(1, -2), move(9, 1)]).toEqual([[0, 1, 1, 2, 2], [0, 0, 0, 1, 2, 2], [0, 0, 1, 2, 2], [0, 2], [0, 1, 2, 2]]);
  });

  it("are made, closed and opened in the editor", () => {
    const start: EditBook = { sheets: [{ name: "S", cells: rows, hiddenRows: [7] }] };
    const made = groupLines(groupLines(start, 0, "row", 1, 3, 1), 0, "row", 2, 2, 1);
    expect(made.sheets[0]!.outline).toEqual({ rows: [0, 1, 2, 1] });
    const closed = showLevels(made, 0, "row", 1);
    expect(closed.sheets[0]!.hiddenRows).toEqual([1, 2, 3, 7]);
    expect(showLevels(closed, 0, "row", 2).sheets[0]!.hiddenRows).toEqual([2, 7]);
    // What was hidden outside the groups stays so.
    expect(showLevels(closed, 0, "row", 8).sheets[0]!.hiddenRows).toEqual([7]);
    expect(groupLines(start, 0, "row", 0, 3, -1)).toBe(start);
    expect(insertDelete(made, 0, "row", 2, 1).sheets[0]!.outline).toEqual({ rows: [0, 1, 1, 2, 1] });
    expect(insertDelete(made, 0, "row", 1, -3).sheets[0]!.outline).toBeUndefined();
    const filtered: EditBook = { sheets: [{ name: "S", cells: rows, outline: { rows: [0, 1, 1] }, hiddenRows: [1, 2], filter: { range: { top: 0, left: 0, bottom: 7, right: 3 }, columns: [{ col: 0, values: ["2"] }] } } as EditBook["sheets"][number]] };
    expect(showLevels(filtered, 0, "row", 8).sheets[0]!.hiddenRows).toEqual([1, 2]);
  });

  it("are the same after saving and reading", () => {
    const sheets: Sheet[] = [
      { name: "S", rows, outline, hiddenRows: [2, 3], hiddenCols: [1, 2] },
      { name: "T", rows, outline: { rows: [0, 1, 1] , above: true }, page: { gridLines: true, fit: { wide: 1, tall: 0 } } },
      { name: "U", rows: [["a"]], outline: { rows: [0, 0, 1, 1], cols: [0, 0, 1], left: true } },
      { name: "V", rows },
    ];
    const seen = (list: Sheet[]) => list.map((s) => [s.outline, s.hiddenRows, s.hiddenCols]);
    const xlsx = writeXlsx(sheets, { numbers: true, header: false });
    expect(seen(readXlsx(xlsx, { hidden: true }).sheets)).toEqual(seen(sheets));
    const xml = strFromU8(unzipSync(xlsx)["xl/worksheets/sheet1.xml"]!);
    expect(xml).toMatch(/<row r="5" outlineLevel="1" collapsed="1">/);
    expect(xml).toMatch(/<col min="4" max="4" [^>]*collapsed="1"\/>/);
    expect(xml).toContain('outlineLevelRow="2" outlineLevelCol="1"/>');
    expect(strFromU8(unzipSync(xlsx)["xl/worksheets/sheet2.xml"]!)).toContain('<outlinePr summaryBelow="0"/><pageSetUpPr');
    const xls = readXls(writeXls(sheets, { ...o, styles: true }), { styles: true, page: true }).sheets;
    expect(seen(xls)).toEqual(seen(sheets));
    expect(xls[1]!.page).toEqual(sheets[1]!.page);
    // ODF doesn't say which side the button is on.
    const plain = sheets.map((s) => (s.outline ? { ...s, outline: { ...(s.outline.rows ? { rows: s.outline.rows } : {}), ...(s.outline.cols ? { cols: s.outline.cols } : {}) } } : s));
    const ods = writeOds(sheets, o);
    expect(seen(readOds(ods, { hidden: true }).sheets)).toEqual(seen(plain));
    expect(readOds(ods).sheets.map((s) => s.rows)).toEqual(sheets.map((s) => s.rows));
    expect(bookFromSheets(sheets).sheets[0]!.outline).toEqual(outline);
    const kept = (formatting: boolean) => convertSheets(sheets, "ods", { formulas: false, formatting, header: false, freeze: false }).sheets[0]!.outline;
    expect([kept(true), kept(false)]).toEqual([outline, undefined]);
  });

  it("are nested around repeated rows in ODS", () => {
    const xml = groupedLines(["a", "b", "c", "d"], [0, 2], [0, 1, 2, 1], new Set([2]), "row").replace(/table:table-/g, "");
    expect(xml).toBe('<header-rows>a</header-rows><row-group><header-rows>b</header-rows><row-group table:display="false"><header-rows>c</header-rows></row-group>d</row-group>');
    expect(groupedLines(["a", "b"], [0, 0], undefined, new Set(), "column")).toBe("<table:table-header-columns>a</table:table-header-columns>b");
    const page = { titleRows: [0, 3] as [number, number], titleCols: [0, 1] as [number, number] };
    const back = readOds(writeOds([{ name: "S", rows, outline, page }], o), { hidden: true, page: true }).sheets[0]!;
    expect([back.page, back.outline]).toEqual([page, outline]);
  });

  it("closed in other programs' files without hidden rows are hidden", () => {
    const files = unzipSync(writeOds([{ name: "S", rows, outline, hiddenRows: [2, 3] }], o));
    const file = zipSync({ ...files, "content.xml": strToU8(strFromU8(files["content.xml"]!).replace(/ table:visibility="collapse"/g, "")) });
    expect(readOds(file, { hidden: true }).sheets[0]!.hiddenRows).toEqual([2, 3]);
  });
});
