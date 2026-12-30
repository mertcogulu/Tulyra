import { strFromU8, unzipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { readOds, writeOds } from "../../tools/office/ods";
import { bookFromSheets, Calculator, copySheet, hideSheet, moveSheet, odsSheets, ruledSheets, setTabColor, xlsxSheets, type EditBook } from "../../tools/office/sheet/model";
import { convertSheets } from "../../tools/office/sheet/convert";
import { readXls, writeXls } from "../../tools/office/xls";
import { readXlsx, writeXlsx, type Sheet } from "../../tools/office/xlsx";

const book = (): EditBook => ({ sheets: [{ name: "A", cells: [["1", "=A!A1+B!A1"]] }, { name: "B", cells: [["2", "=A!A1"]] }, { name: "C", cells: [["3"]] }] });
const names = (b: { sheets: { name: string }[] }) => b.sheets.map((s) => s.name).join();
const tabs = (sheets: Sheet[]) => sheets.map((s) => [s.name, s.state, s.tabColor]);
const read = { hidden: true, styles: true, formulas: true };

describe("sheet tabs", () => {
  it("move and are copied, formulas with them", () => {
    const b = book();
    expect([moveSheet(b, 0, 2), moveSheet(b, 2, 0), moveSheet(b, 1, 1), moveSheet(b, 0, 3)].map(names)).toEqual(["B,C,A", "C,A,B", "A,B,C", "A,B,C"]);
    expect(new Calculator(moveSheet(b, 0, 2)).display(2, 0, 1)).toBe("3");
    const two = copySheet(hideSheet(b, 0, true), 0);
    expect([names(two), two.sheets[1]!.state, two.sheets[1]!.cells[0]![1], two.sheets[2]!.cells[0]![1]]).toEqual(["A,A (2),B,C", undefined, "='A (2)'!A1+B!A1", "=A!A1"]);
    expect([copySheet(two, 0), copySheet(two, 1)].map(names)).toEqual(["A,A (3),A (2),B,C", "A,A (2),A (3),B,C"]);
    const long = copySheet({ sheets: [{ name: "x".repeat(31), cells: [] }] }, 0);
    expect(long.sheets[1]!.name).toBe(`${"x".repeat(27)} (2)`);
  });

  it("are hidden but for one, and coloured", () => {
    const all = hideSheet(hideSheet(hideSheet(book(), 0, true), 1, true), 2, true);
    expect(all.sheets.map((s) => s.state)).toEqual(["hidden", "hidden", undefined]);
    expect(hideSheet(all, 0, false).sheets[0]).toEqual(book().sheets[0]);
    expect(setTabColor(setTabColor(book(), 1, "FF0000"), 1, null)).toEqual(book());
  });

  it("are the same after saving and reading", () => {
    const b = setTabColor(setTabColor(hideSheet(book(), 0, true), 0, "0070C0"), 2, "FF0000");
    b.sheets[1]!.state = "veryHidden";
    const calc = new Calculator(b);
    const x = xlsxSheets(b, calc);
    const xlsx = writeXlsx(x.sheets, { numbers: true, header: false, cell: x.cell });
    expect(tabs(readXlsx(xlsx, read).sheets)).toEqual([["A", "hidden", "0070C0"], ["B", "veryHidden", undefined], ["C", undefined, "FF0000"]]);
    expect(strFromU8(unzipSync(xlsx)["xl/workbook.xml"]!)).toContain('activeTab="2"');
    const d = odsSheets(b, calc);
    const ods = writeOds(d.sheets, { types: true, header: false, formula: d.formula });
    expect(tabs(readOds(ods, read).sheets)).toEqual([["A", "hidden", "0070C0"], ["B", "hidden", undefined], ["C", undefined, "FF0000"]]);
    expect(strFromU8(unzipSync(ods)["settings.xml"]!)).toContain('config:name="ActiveTable" config:type="string">C<');
    const xls = writeXls(ruledSheets(b, calc, true), { types: true, header: false, styles: true });
    expect(tabs(readXls(xls, { styles: true }).sheets)).toEqual([["A", "hidden", undefined], ["B", "veryHidden", undefined], ["C", undefined, undefined]]);
    // The editor and the converters keep them.
    expect(bookFromSheets(readXlsx(xlsx, read).sheets).sheets.map((s) => [s.state, s.tabColor])).toEqual(b.sheets.map((s) => [s.state, s.tabColor]));
    const kept = convertSheets(readXlsx(xlsx, read).sheets, "ods", { formulas: true, formatting: true, header: false, freeze: false }).sheets;
    expect(kept.map((s) => s.state)).toEqual(["hidden", "veryHidden", undefined]);
    // Without the options nothing is said, and nothing is needed in the files.
    expect(tabs(readXlsx(xlsx).sheets)[0]).toEqual(["A", undefined, undefined]);
    const same = writeOds([{ name: "S", rows: [["1"]] }], { types: true, header: false });
    expect([unzipSync(same)["settings.xml"], strFromU8(unzipSync(same)["content.xml"]!).includes('style:family="table"')]).toEqual([undefined, false]);
  });

  it("are all shown when a file hides every one", () => {
    const hidden = [{ name: "S", rows: [["1"]], state: "hidden" as const }];
    for (const got of [readXlsx(writeXlsx(hidden, { numbers: true, header: false }), read), readOds(writeOds(hidden, { types: true, header: false }), read), readXls(writeXls(hidden, { types: true, header: false, styles: true }), { styles: true })]) expect(got.sheets[0]!.state).toBeUndefined();
  });
});
