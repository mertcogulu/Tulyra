import { strFromU8, unzipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { readFilter, type FilterColumn, type SheetFilter } from "../../tools/office/filter";
import { columnTest, draftColumn, filterCell, filterDraft, filterItems, filterRange, refilter, setFilter, shownRuns, withColumn, withoutFiltered, type FilterCell } from "../../tools/office/sheet/filter";
import { Calculator, insertDelete, type EditBook } from "../../tools/office/sheet/model";
import { readOds, writeOds } from "../../tools/office/ods";
import { readXls, writeXls } from "../../tools/office/xls";
import { parseXml } from "../../tools/office/xml";
import { readXlsx, writeXlsx } from "../../tools/office/xlsx";

const box = (top: number, left: number, bottom = top, right = left) => ({ top, left, bottom, right });
const CELLS = [
  ["Name", "Qty", "Day"],
  ["apple", "5", "2026-03-05"],
  ["Pear", "12", "2026-03-20"],
  ["apple", "=B2*4", "2026-04-01"],
  ["", "7", ""],
  ["fig", "12", "2025-12-31"],
];
const book = (cells = CELLS): EditBook => ({ sheets: [{ name: "S", cells }] });
const range = box(0, 0, 5, 2);
const filter = (bk: EditBook, columns: FilterColumn[], r = range) => setFilter(bk, 0, { range: r, columns }, new Calculator(bk));
const hidden = (bk: EditBook) => bk.sheets[0]!.hiddenRows;
const cell = (value: FilterCell["value"], text = String(value ?? "")): FilterCell => ({ value, text });

describe("filtering rows", () => {
  it("hides the rows whose cells don't pass, and shows them again", () => {
    const names = filter(book(), [{ col: 0, values: ["APPLE"] }]);
    expect(hidden(names)).toEqual([2, 4, 5]);
    expect(hidden(filter(names, [{ col: 0, values: ["apple"], blanks: true }]))).toEqual([2, 5]);
    // Values worked out by formulas; both columns count.
    expect(hidden(filter(names, [{ col: 0, values: ["apple"] }, { col: 1, tests: [{ operator: "greaterThan", value: "12" }] }]))).toEqual([1, 2, 4, 5]);
    expect(hidden(filter(book(), [{ col: 2, dates: ["2026-03"] }]))).toEqual([3, 4, 5]);
    expect(filter(names, []).sheets[0]).not.toHaveProperty("hiddenRows");
    const gone = setFilter(names, 0, null, new Calculator(names)).sheets[0]!;
    expect(gone).not.toHaveProperty("filter");
    expect(gone).not.toHaveProperty("hiddenRows");
  });

  it("leaves rows hidden by hand outside the table alone, and takes in rows added below", () => {
    const start: EditBook = { sheets: [{ name: "S", cells: [...CELLS, ["kiwi", "1", ""], [], ["note"]], hiddenRows: [2, 7] }] };
    expect(hidden(filter(start, []))).toEqual([2, 7]);
    const f = filter(start, [{ col: 0, values: ["fig"] }]);
    expect(hidden(f)).toEqual([1, 2, 3, 4, 6, 7]);
    expect(f.sheets[0]!.filter!.range.bottom).toBe(6);
    expect(refilter(f, 0, new Calculator(f)).sheets[0]).toEqual(f.sheets[0]);
  });

  it("compares as Excel does", () => {
    const passes = (column: Omit<FilterColumn, "col">, c: FilterCell) => columnTest({ col: 0, ...column })(c);
    const test = (operator: "equal" | "notEqual" | "lessThan" | "greaterThanOrEqual", value: string, c: FilterCell) => passes({ tests: [{ operator, value }] }, c);
    expect(test("equal", "*PP*", cell("apple"))).toBe(true);
    expect(test("equal", "a~*", cell("apple"))).toBe(false);
    expect(test("equal", "5", cell(5, "5.00"))).toBe(true);
    expect(test("notEqual", "*pp*", cell(null))).toBe(true);
    expect(test("notEqual", " ", cell(null))).toBe(false);
    expect(test("notEqual", " ", cell("x"))).toBe(true);
    expect(test("lessThan", "5", cell("3"))).toBe(false);
    expect(test("lessThan", "5", cell(null))).toBe(false);
    expect(test("greaterThanOrEqual", "b", cell("B"))).toBe(true);
    const two = [{ operator: "greaterThan" as const, value: "1" }, { operator: "lessThan" as const, value: "3" }];
    expect([passes({ tests: two, both: true }, cell(5)), passes({ tests: two }, cell(5))]).toEqual([false, true]);
    // Numbers as the file shows them, or plain.
    expect([passes({ values: ["1,234.50"] }, cell(1234.5, "1,234.50")), passes({ values: ["1234.5"] }, cell(1234.5, "1,234.50"))]).toEqual([true, true]);
  });

  it("shows the highest and lowest numbers, those equal to the last too", () => {
    const top = (count: number, more: { bottom?: true; percent?: true } = {}) => hidden(filter(book(), [{ col: 1, top: { count, ...more } }]));
    // 5, 12, 20, 7, 12
    expect([top(1), top(2), top(3), top(500)]).toEqual([[1, 2, 4, 5], [1, 4], [1, 4], undefined]);
    expect([top(1, { bottom: true }), top(2, { bottom: true })]).toEqual([[2, 3, 4, 5], [2, 3, 5]]);
    expect([top(1, { percent: true }), top(59, { percent: true }), top(20, { percent: true, bottom: true }), top(100, { percent: true })]).toEqual([[1, 2, 4, 5], [1, 4], [2, 3, 4, 5], undefined]);
    // Among the whole column, whatever another one hides; texts and empty cells aren't numbers.
    expect(hidden(filter(book(), [{ col: 0, values: ["fig"] }, { col: 1, top: { count: 1 } }]))).toEqual([1, 2, 3, 4, 5]);
    expect(hidden(filter(book(), [{ col: 0, top: { count: 3 } }]))).toEqual([1, 2, 3, 4, 5]);
    const f = filter(book(), [{ col: 1, top: { count: 1 } }]);
    expect(filterItems(f, new Calculator(f), 0, 0, (r, c) => CELLS[r]![c]!, "en").map((x) => x.key)).toEqual(["apple"]);
  });

  it("sees dates, formats and values kept from files", () => {
    const bk: EditBook = { sheets: [{ name: "S", cells: [["46086", "1234.5", "0.5", "=NOSUCH(1)", "=\"\""]], cached: [["", "", "", "7", ""]], styles: [[{ numFmt: "dd.mm.yyyy" }, { numFmt: "#,##0.00" }, { numFmt: "h:mm" }]] }] };
    const at = (c: number) => filterCell(bk, new Calculator(bk), 0, 0, c);
    expect(at(0)).toMatchObject({ value: 46086, date: "2026-03-05" });
    expect(at(1)).toEqual({ value: 1234.5, text: "1,234.50" });
    expect(at(2)).not.toHaveProperty("date");
    expect(at(3)).toEqual({ value: 7, text: "7" });
    expect(at(4).text).toBe("");
  });

  it("finds its table", () => {
    expect(filterRange(CELLS, box(1, 1))).toEqual(range);
    expect(filterRange(CELLS, box(0, 1, 1_000_000, 1))).toEqual(box(0, 1, 5, 1));
    expect(filterRange([["x"]], box(0, 0))).toBeNull();
    expect(filterRange([], box(3, 3))).toBeNull();
  });

  it("moves with inserted and deleted rows and columns", () => {
    const f = filter(book(), [{ col: 1, values: ["12"] }]);
    expect(hidden(f)).toEqual([1, 3, 4]);
    const down = insertDelete(f, 0, "row", 0, 2).sheets[0]!;
    expect([down.filter!.range, down.hiddenRows]).toEqual([box(2, 0, 7, 2), [3, 5, 6]]);
    const right = insertDelete(f, 0, "col", 0, 1).sheets[0]!;
    expect([right.filter!.range, right.filter!.columns[0]!.col]).toEqual([box(0, 1, 5, 3), 2]);
    // Without the column that hid rows, or without the header, all rows are shown.
    const noColumn = insertDelete(f, 0, "col", 1, -1).sheets[0]!;
    expect([noColumn.filter, noColumn.hiddenRows]).toEqual([{ range: box(0, 0, 5, 1), columns: [] }, undefined]);
    for (const gone of [insertDelete(f, 0, "row", 0, -1), insertDelete(f, 0, "col", 0, -3)]) {
      expect(gone.sheets[0]).not.toHaveProperty("filter");
      expect(gone.sheets[0]).not.toHaveProperty("hiddenRows");
    }
    // Hidden rows below a deleted table stay hidden.
    const manual = insertDelete({ sheets: [{ ...f.sheets[0]!, hiddenRows: [1, 3, 4, 8] }] }, 0, "row", 0, -6).sheets[0]!;
    expect([manual.filter, manual.hiddenRows]).toEqual([undefined, [2]]);
  });

  it("gives the shown rows as runs, and their look without the others", () => {
    const f = filter(book(), [{ col: 0, values: ["apple", "fig"] }]).sheets[0]!;
    expect(f.hiddenRows).toEqual([2, 4]);
    expect(shownRuns(f, 0, 9)).toEqual([[0, 1], [3, 3], [5, 9]]);
    expect(shownRuns(f, 2, 2)).toEqual([]);
    expect(shownRuns({ ...f, filter: { range, columns: [] } }, 0, 9)).toEqual([[0, 9]]);
    const { sheet, box: b } = withoutFiltered(
      { ...f, styles: [[], [{ bold: true }], [{ italic: true }], [{ strike: true }]], merges: [box(1, 0, 2, 0), box(3, 1, 3, 2)], conditional: [{ ranges: [box(2, 0, 3, 0)], type: "expression", attrs: {}, formulas: ["=B3>1"] }] },
      box(1, 0, 5, 2),
      shownRuns(f, 1, 5),
    );
    expect(b).toEqual(box(1, 0, 3, 2));
    expect(sheet.styles).toEqual([[], [{ bold: true }], [{ strike: true }], []]);
    expect(sheet.merges).toEqual([box(2, 1, 2, 2)]);
    expect(sheet.conditional).toEqual([{ ranges: [box(2, 0)], type: "expression", attrs: {}, formulas: ["=B3>1"] }]);
  });

  it("offers a column's values and turns the panel's fields into a filter", () => {
    const f = filter(book(), [{ col: 1, tests: [{ operator: "lessThan", value: "13" }] }]);
    const items = (bk: EditBook, col: number) => filterItems(bk, new Calculator(bk), 0, col, (r, c) => bk.sheets[0]!.cells[r]![c]!, "en");
    // The other column's filter counts, the column's own doesn't.
    expect(items(f, 0).map((x) => [x.label, x.count])).toEqual([["apple", 1], ["fig", 1], ["Pear", 1], ["", 1]]);
    expect(items(f, 1).map((x) => x.key)).toEqual(["5", "7", "12", "20"]);
    const days = items(book() && filter(book(), []), 2);
    expect(days.map((x) => x.key)).toEqual(["2025-12-31", "2026-03-05", "2026-03-20", "2026-04-01", ""]);
    expect([...filterDraft({ col: 2, dates: ["2026-03"], blanks: true }, days).off]).toEqual(["d2025-12-31", "d2026-04-01"]);
    const draft = filterDraft(undefined, days);
    expect(draftColumn(draft, 2, days)).toBeNull();
    expect(draftColumn({ ...draft, off: new Set(days.map((x) => x.id)) }, 2, days)).toBe("tick");
    expect(draftColumn({ ...draft, off: new Set(days.slice(1, 4).map((x) => x.id)) }, 2, days)).toEqual({ col: 2, dates: ["2025-12-31"], blanks: true });
    expect(draftColumn({ ...draft, kind: "contains", a: " " }, 2, days)).toBe("value");
    // Conditions come back to the panel as they were typed.
    for (const [kind, a] of [["contains", "x"], ["notContains", "x"], ["beginsWith", "x"], ["endsWith", "x"], ["equal", "x"], ["greaterThan", "2026-03-10"]] as const) {
      const column = draftColumn({ ...draft, kind, a, join: "or", kind2: "lessThanOrEqual", b: "3" }, 2, days) as FilterColumn;
      expect(filterDraft(column, days)).toMatchObject({ kind, a, join: "or", kind2: "lessThanOrEqual", b: "3" });
    }
    for (const [kind, top] of [["topValues", { count: 10 }], ["bottomValues", { count: 10, bottom: true }], ["topPercent", { count: 10, percent: true }], ["bottomPercent", { count: 10, bottom: true, percent: true }]] as const) {
      expect(draftColumn({ ...draft, kind, a: " 10 " }, 2, days)).toEqual({ col: 2, top });
      expect(filterDraft({ col: 2, top }, days)).toMatchObject({ kind, a: "10", join: "" });
    }
    for (const a of ["", "0", "-1", "1.5", "501", "x"]) expect(draftColumn({ ...draft, kind: "topValues", a }, 2, days)).toBe("count");
    expect([draftColumn({ ...draft, kind: "topPercent", a: "101" }, 2, days), draftColumn({ ...draft, kind: "topValues", a: "500" }, 2, days)]).toEqual(["count", { col: 2, top: { count: 500 } }]);
    expect(withColumn({ range, columns: [{ col: 2 }] }, 1, { col: 1 }).columns.map((c) => c.col)).toEqual([1, 2]);
  });

  it("is the same after saving in XLSX and reading", () => {
    const f: SheetFilter = {
      range,
      columns: [
        { col: 0, values: ["a & <b>", "5"], blanks: true },
        { col: 1, tests: [{ operator: "greaterThan", value: "1" }, { operator: "notEqual", value: "*x*" }], both: true },
        { col: 2, dates: ["2026", "2026-03-05", "2026-03-05T10:30:00"] },
      ],
    };
    const bytes = writeXlsx([{ name: "It's", rows: CELLS, filter: f, hiddenRows: [2], merges: [box(7, 0, 7, 1)] }, { name: "Two", rows: [["a"], ["b"]], filter: { range: box(0, 0, 1, 0), columns: [] } }], { numbers: true, header: false });
    const sheets = readXlsx(bytes, { filter: true, hidden: true }).sheets;
    expect([sheets[0]!.filter, sheets[0]!.hiddenRows, sheets[1]!.filter]).toEqual([f, [2], { range: box(0, 0, 1, 0), columns: [] }]);
    const files = unzipSync(bytes);
    expect(strFromU8(files["xl/worksheets/sheet1.xml"]!)).toMatch(/<worksheet [^>]*><sheetPr filterMode="1"\/><sheetViews>[\s\S]*<\/sheetData><autoFilter ref="A1:C6">.*<\/autoFilter><mergeCells/);
    expect(strFromU8(files["xl/workbook.xml"]!)).toContain(`<definedName name="_xlnm._FilterDatabase" localSheetId="0" hidden="1">'It&apos;s'!`.replace("It&apos;s", strFromU8(files["xl/workbook.xml"]!).includes("&apos;") ? "It&apos;&apos;s" : "It''s") + "$A$1:$C$6</definedName>");
  });

  it("reads damaged and unknown filters without failing", () => {
    const read = (xml: string) => readFilter(parseXml(`<worksheet>${xml}</worksheet>`).children[0] as never);
    expect(read('<autoFilter ref="nonsense"/>')).toBeUndefined();
    expect(read("")).toBeUndefined();
    expect(read('<autoFilter ref="B2:C9"><filterColumn colId="0"><top10 val="0"/></filterColumn><filterColumn colId="7"><filters><filter val="x"/></filters></filterColumn><filterColumn colId="1"><filters><dateGroupItem year="x" dateTimeGrouping="year"/></filters></filterColumn></autoFilter>')).toEqual({ range: box(1, 1, 8, 2), columns: [] });
    const ten = (attrs: string) => read(`<autoFilter ref="A1:A9"><filterColumn colId="0"><top10 ${attrs}/></filterColumn></autoFilter>`)!.columns[0]?.top;
    expect([ten('val="3"'), ten('top="0" percent="1" val="900" filterVal="4"'), ten('top="true" val="900"'), ten('val="x"'), ten("")]).toEqual([{ count: 3 }, { count: 100, bottom: true, percent: true }, { count: 500 }, undefined, undefined]);
  });

  it("keeps the highest and lowest in XLSX, ODS and XLS files", () => {
    const f: SheetFilter = { range: box(0, 0, 5, 3), columns: [{ col: 0, top: { count: 500 } }, { col: 1, top: { count: 3, bottom: true } }, { col: 2, top: { count: 100, percent: true } }, { col: 3, top: { count: 1, bottom: true, percent: true } }] };
    const sheets = [{ name: "S", rows: CELLS, filter: f }];
    expect(readXlsx(writeXlsx(sheets, { numbers: true, header: false }), { filter: true }).sheets[0]!.filter).toEqual(f);
    expect(readOds(writeOds(sheets, { types: true, header: false }), { filter: true }).sheets[0]!.filter).toEqual(f);
    expect(readXls(writeXls(sheets, { types: true, header: false, styles: true }), { filter: true }).sheets[0]!.filter).toEqual(f);
  });
});
