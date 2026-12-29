import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import type { FilterColumn } from "../../tools/office/filter";
import { readOds, writeOds } from "../../tools/office/ods";
import { convertSheets } from "../../tools/office/sheet/convert";
import { readXlsx, writeXlsx, type Sheet } from "../../tools/office/xlsx";

const range = { top: 1, left: 1, bottom: 5, right: 4 };
const rows = [[], ["", "Name", "Qty", "Day", "x"], ["", "a", "1", "2026-03-05", ""], ["", "b", "2", "2026-03-20", ""], ["", "", "3", "2026-04-01", ""], ["", "c", "4", "", ""]];
const save = (columns: FilterColumn[], more: Partial<Sheet> = {}) => writeOds([{ name: "One", rows: [["1"]] }, { name: "It's 2", rows, filter: { range, columns }, ...more }], { types: true, header: false });
const xmlOf = (bytes: Uint8Array) => strFromU8(unzipSync(bytes)["content.xml"]!);
const back = (columns: FilterColumn[], more: Partial<Sheet> = {}) => readOds(save(columns, more), { filter: true, hidden: true }).sheets[1]!;
/** What the reader makes of a filter another program wrote. */
const read = (filter: string) => {
  const files = unzipSync(save([]));
  files["content.xml"] = strToU8(strFromU8(files["content.xml"]!).replace('table:display-filter-buttons="true"/>', `table:display-filter-buttons="true"><table:filter>${filter}</table:filter></table:database-range>`));
  return readOds(zipSync(files), { filter: true }).sheets[1]!.filter!.columns;
};
const cond = (field: number, operator: string, value: string) => `<table:filter-condition table:field-number="${field}" table:operator="${operator.replace(/</g, "&lt;")}" table:value="${value}"/>`;

describe("filters in ODS files", () => {
  it("are the same after saving and reading", () => {
    const test = (operator: "equal" | "notEqual" | "lessThan" | "greaterThanOrEqual", value: string) => ({ operator, value });
    const cases: FilterColumn[][] = [
      [],
      [{ col: 1, values: ["a", "<b> & \"c\""], blanks: true }],
      [{ col: 1, values: ["a"] }, { col: 2, values: ["1", "2"] }],
      [{ col: 1, blanks: true }],
      [{ col: 2, tests: [test("greaterThanOrEqual", "2"), test("lessThan", "4")], both: true }],
      [{ col: 1, tests: [test("equal", "*a*"), test("notEqual", "b*")] }],
      [{ col: 1, tests: [test("equal", "*~*x"), test("notEqual", " ")] }, { col: 2, tests: [test("lessThan", "3"), test("equal", "a?b*(c)")] }, { col: 4, values: ["x"] }],
      [{ col: 1, tests: [test("notEqual", "b")] }],
    ];
    for (const columns of cases) expect(back(columns).filter).toEqual({ range, columns });
  });

  it("mark the rows they hide and stand after the sheets", () => {
    const sheet = back([{ col: 1, values: ["a"] }], { hiddenRows: [0, 3, 4, 5] });
    expect(sheet.hiddenRows).toEqual([0, 3, 4, 5]);
    const xml = xmlOf(save([{ col: 2, tests: [{ operator: "lessThan", value: "2" }] }], { hiddenRows: [0, 3, 4, 5] }));
    expect(xml.match(/table:visibility="\w+"/g)).toEqual(['table:visibility="collapse"', ...Array(3).fill('table:visibility="filter"')]);
    expect(xml).toMatch(/<\/table:table><table:database-ranges><table:database-range table:name="__Anonymous_Sheet_DB__1" table:target-range-address="(&apos;|&#39;|')It.*\.B2:.*\.E6" table:display-filter-buttons="true"><table:filter><table:filter-condition table:field-number="1" table:value="2" table:operator="&lt;" table:data-type="number"\/><\/table:filter><\/table:database-range><\/table:database-ranges><\/office:spreadsheet>/);
  });

  it("write out at most 16 ways to be shown, without making more", () => {
    const either = (n: number) => Array.from({ length: n }, (_, i): FilterColumn => ({ col: i, tests: [{ operator: "lessThan", value: "1" }, { operator: "greaterThan", value: "5" }] }));
    const wide = { ...range, left: 0, right: 199 };
    const xml = (n: number) => xmlOf(writeOds([{ name: "S", rows, filter: { range: wide, columns: either(n) } }], { types: true, header: false }));
    expect(xml(4).match(/<table:filter-and>/g)).toHaveLength(16);
    for (const n of [5, 200]) expect([xml(n).includes("<table:filter>"), xml(n).includes("table:display-filter-buttons")]).toEqual([false, true]);
  });

  it("have dates as their cells show them", () => {
    const columns: FilterColumn[] = [{ col: 3, dates: ["2026-03"], blanks: true }];
    expect(back(columns).filter!.columns).toEqual([{ col: 3, values: ["2026-03-05", "2026-03-20"], blanks: true }]);
    expect(back(columns, { styles: [[], [], [undefined, undefined, undefined, { numFmt: "dd.mm.yyyy" }]] }).filter!.columns[0]!.values).toEqual(["05.03.2026", "2026-03-20"]);
    expect(back([{ col: 3, dates: ["1999"] }]).filter!.columns).toEqual([{ col: 3, values: ["1999"] }]);
  });

  it("are read as other programs may write them", () => {
    expect(read(`<table:filter-or>${cond(0, "=", "a")}${cond(0, "=", "b")}${cond(0, "=", "c")}</table:filter-or>`)).toEqual([{ col: 1, values: ["a", "b", "c"] }]);
    // One column and a choice of two of another, nested either way.
    const nested = [{ col: 1, values: ["a"] }, { col: 2, tests: [{ operator: "lessThan", value: "1" }, { operator: "greaterThan", value: "5" }] }];
    expect(read(`<table:filter-and>${cond(0, "=", "a")}<table:filter-or>${cond(1, "<", "1")}${cond(1, ">", "5")}</table:filter-or></table:filter-and>`)).toEqual(nested);
    expect(read(cond(0, "match", "a.*"))).toEqual([{ col: 1, tests: [{ operator: "equal", value: "a*" }] }]);
    expect(read(`<table:filter-and>${cond(0, "top values", "3")}${cond(1, "bottom percent", "900")}</table:filter-and>`)).toEqual([{ col: 1, top: { count: 3 } }, { col: 2, top: { count: 100, bottom: true, percent: true } }]);
    // Ones that can't be told as columns, or aren't known.
    for (const odd of [`<table:filter-or>${cond(0, "=", "a")}${cond(1, "=", "b")}</table:filter-or>`, cond(0, "top values", "0"), `<table:filter-or>${cond(0, "top values", "3")}${cond(0, "bottom values", "3")}</table:filter-or>`, `<table:filter-and>${cond(0, "top values", "3")}${cond(0, ">", "3")}</table:filter-and>`, cond(0, "match", "(a|b)"), cond(9, "=", "a"), "<table:filter-and/>"]) expect(read(odd)).toEqual([]);
    const deep = `${"<table:filter-and>".repeat(50)}${cond(0, "=", "a")}${"</table:filter-and>".repeat(50)}`;
    expect(read(deep)).toEqual([]);
    expect(read(`<table:filter-and>${`<table:filter-or>${cond(0, "=", "a")}${cond(1, "=", "b")}</table:filter-or>`.repeat(40)}</table:filter-and>`)).toEqual([]);
  });

  it("go between XLSX and ODS", () => {
    const options = { formulas: true, formatting: true, header: false, freeze: false };
    const filter = { range, columns: [{ col: 1, values: ["a"] }, { col: 3, dates: ["2026-03-05"] }] };
    const sheets = readXlsx(writeXlsx([{ name: "S", rows, filter, hiddenRows: [3, 4, 5] }], { numbers: true, dates: true, header: false }), { filter: true, hidden: true, styles: true }).sheets;
    const ods = readOds(writeOds(convertSheets(sheets, "ods", options).sheets, { types: true, header: false }), { filter: true, hidden: true }).sheets;
    const again = convertSheets(ods, "xlsx", options).sheets[0]!;
    expect([again.filter!.range, again.filter!.columns, again.hiddenRows]).toEqual([range, [{ col: 1, values: ["a"] }, { col: 3, values: ["2026-03-05"] }], [3, 4, 5]]);
  });
});
