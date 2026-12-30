import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { Conditional } from "../../tools/office/sheet/conditional";
import { bookFromSheets, Calculator, insertDelete, renameSheet, setCells, xlsxSheets, type EditBook } from "../../tools/office/sheet/model";
import { readXlsx, writeXlsx } from "../../tools/office/xlsx";

const ALL = { formulas: true, styles: true, conditional: true };
const DXFS = `<dxfs count="3"><dxf><font><b/><color rgb="FF9C0006"/></font><fill><patternFill><bgColor rgb="FFFFC7CE"/></patternFill></fill></dxf><dxf><fill><patternFill patternType="solid"><fgColor rgb="FF111111"/><bgColor rgb="FFC6EFCE"/></patternFill></fill></dxf><dxf><font><color rgb="FF000000"/><i val="0"/></font><border><bottom style="thin"><color rgb="FF00FF00"/></bottom></border></dxf></dxfs>`;

/** A workbook whose first sheet has the given rules, as Excel writes them. */
function withRules(rows: string[][], rules: string, dxfs = DXFS): Uint8Array {
  const files = unzipSync(writeXlsx([{ name: "S", rows }, { name: "Other", rows: [["5"]] }], { numbers: true, dates: true, booleans: true, header: false }));
  const edit = (path: string, from: string, to: string) => (files[path] = strToU8(strFromU8(files[path]!).replace(from, to)));
  edit("xl/worksheets/sheet1.xml", "</sheetData>", `</sheetData>${rules}`);
  edit("xl/styles.xml", "</styleSheet>", `${dxfs}</styleSheet>`);
  return zipSync(files);
}
const block = (sqref: string, rule: string) => `<conditionalFormatting sqref="${sqref}">${rule}</conditionalFormatting>`;
const open = (data: Uint8Array) => bookFromSheets(readXlsx(data, ALL).sheets);
const save = (book: EditBook) => {
  const { sheets, cell } = xlsxSheets(book, new Calculator(book));
  return writeXlsx(sheets, { numbers: true, dates: true, booleans: true, header: false, cell });
};
const looks = (book: EditBook) => new Conditional(book, new Calculator(book), 0, () => 0);
/** The rows (from 1) of column A whose look has a fill. */
const filled = (book: EditBook) => {
  const c = looks(book);
  return Array.from({ length: 12 }, (_, r) => (c.at(r, 0)?.style?.fill ? r + 1 : 0)).filter(Boolean);
};
const column = (...v: (string | number)[]) => v.map((x) => [String(x)]);
const rule = (attrs: string, body = "") => `<cfRule dxfId="0" priority="1" ${attrs}>${body}</cfRule>`;
const f = (s: string) => `<formula>${s}</formula>`;

describe("conditional formatting", () => {
  it.each([
    ['type="cellIs" operator="greaterThan"', f("5"), [3, 4, 7]],
    ['type="cellIs" operator="between"', f("9") + f("2"), [2, 3]],
    ['type="cellIs" operator="notEqual"', f("3"), [1, 3, 4, 5, 6, 7]],
    ['type="cellIs" operator="equal"', f("Other!$A$1-2"), [2]],
    ['type="expression"', f("MOD(ROW(),2)=0"), [2, 4, 6, 8]],
    ['type="expression"', f("AND(ISNUMBER(A1),A1&gt;$A$2)"), [3, 4]],
    ['type="containsText" operator="containsText" text="pp"', f('NOT(ISERROR(SEARCH("pp",A1)))'), [7]],
    ['type="beginsWith" operator="beginsWith" text="AP"', "", [7]],
    ['type="containsBlanks"', f("LEN(TRIM(A1))=0"), [6]],
    ['type="containsErrors"', f("ISERROR(A1)"), [8]],
    ['type="top10" rank="2"', "", [3, 4]],
    ['type="top10" rank="50" percent="1" bottom="1"', "", [1, 5]],
    ['type="aboveAverage"', "", [3, 4]],
    ['type="aboveAverage" aboveAverage="0"', "", [1, 2, 5]],
    ['type="duplicateValues"', "", [1, 5]],
    ['type="uniqueValues"', "", [2, 3, 4, 7, 8]],
  ])("applies %s", (attrs, body, rows) => {
    const book = setCells(open(withRules(column(1, 3, 8, 20, 1, "", "Apple", "x"), block("A1:A8", rule(attrs, body)))), 0, [{ row: 7, col: 0, raw: "=1/0" }]);
    expect(filled(book)).toEqual(rows);
  });

  it("applies rules in order, with the first winning, and stops where told", () => {
    const rules = block("A1:A3", `<cfRule type="cellIs" dxfId="1" priority="2" stopIfTrue="1" operator="greaterThan">${f("1")}</cfRule>`) + block("A2:A3 C1", `<cfRule type="cellIs" dxfId="0" priority="3" operator="greaterThan">${f("0")}</cfRule>`) + block("A3", `<cfRule type="cellIs" dxfId="2" priority="1" operator="equal">${f("3")}</cfRule>`);
    const book = open(withRules(column(1, 2, 3), rules));
    const c = looks(book);
    expect(c.at(0, 0)).toBeNull();
    expect(c.at(1, 0)!.style).toEqual({ fill: "C6EFCE" });
    expect(c.at(2, 0)!.style).toEqual({ color: "000000", borderBottom: expect.any(String), fill: "C6EFCE" });
    expect(c.over({ italic: true, fill: "FFFFFF" }, 1, 0)).toEqual({ italic: true, fill: "C6EFCE" });
  });

  it("works out colour scales and data bars", () => {
    const scale = (steps: string, colors: string[]) => `<colorScale>${steps}${colors.map((x) => `<color rgb="FF${x}"/>`).join("")}</colorScale>`;
    const v = (type: string, val?: string) => `<cfvo type="${type}"${val ? ` val="${val}"` : ""}/>`;
    const rows = column(0, 5, 10, "text");
    const two = looks(open(withRules(rows, block("A1:A4", `<cfRule type="colorScale" priority="1">${scale(v("min") + v("max"), ["000000", "FFFFFF"])}</cfRule>`))));
    expect([0, 1, 2].map((r) => two.at(r, 0)!.style!.fill)).toEqual(["000000", "808080", "FFFFFF"]);
    expect(two.at(3, 0)).toBeNull();
    const three = looks(open(withRules(rows, block("A1:A4", `<cfRule type="colorScale" priority="1">${scale(v("num", "0") + v("percentile", "50") + v("formula", "$A$3*2"), ["FF0000", "FFFF00", "00FF00"])}</cfRule>`))));
    expect([0, 1, 2].map((r) => three.at(r, 0)!.style!.fill)).toEqual(["FF0000", "FFFF00", "AAFF00"]);
    const bar = looks(open(withRules(rows, block("A1:A4", `<cfRule type="dataBar" priority="1"><dataBar showValue="0">${v("min")}${v("max")}<color rgb="FF638EC6"/></dataBar></cfRule>`))));
    expect(bar.at(1, 0)).toEqual({ bar: { color: "638EC6", share: 0.5 }, hideValue: true });
  });

  it("is saved and read back the same, icon sets too", () => {
    const rules =
      block("A1:A4 C2", rule('type="expression" stopIfTrue="1"', f("IFERROR(A1&gt;2,FALSE)"))) +
      block("B1:B1048576", `<cfRule type="iconSet" priority="2"><iconSet iconSet="3Arrows" reverse="1"><cfvo type="percent" val="0"/><cfvo type="percent" val="33"/><cfvo type="formula" val="$A$1"/></iconSet></cfRule>`) +
      block("A1", `<cfRule type="aboveAverage" dxfId="2" priority="3" stdDev="1" equalAverage="1"/>`);
    const book = open(withRules(column(1, 2, 3, 4), rules));
    expect(book.sheets[0]!.conditional).toHaveLength(3);
    const back = open(save(book));
    expect(back.sheets[0]!.conditional).toEqual(book.sheets[0]!.conditional);
    // After the cells and before anything that must follow it.
    expect(strFromU8(unzipSync(save(book))["xl/worksheets/sheet1.xml"]!)).toMatch(/<\/sheetData><conditionalFormatting sqref="A1:A4 C2">/);
  });

  it("moves with inserted and deleted lines and renamed sheets", () => {
    const start = open(withRules(column(1, 5, 9, 2), block("A1:A4", rule('type="expression"', f("AND(A1&gt;4,Other!$A$1=5)"))) + block("A1:A1048576", rule('type="cellIs" operator="equal"', f("$A$4")))));
    expect(filled(start)).toEqual([2, 3, 4]);
    expect(filled(insertDelete(start, 0, "row", 0, 2))).toEqual([4, 5, 6]);
    // The first cell, which the formula is written for, goes.
    const cut = insertDelete(start, 0, "row", 0, -1);
    expect(filled(cut)).toEqual([1, 2, 3]);
    expect(cut.sheets[0]!.conditional![0]).toMatchObject({ ranges: [{ top: 0, bottom: 2 }], formulas: ["=AND(A1>4,Other!$A$1=5)"] });
    // Whole columns stay within the sheet.
    expect(insertDelete(start, 0, "row", 3, 2).sheets[0]!.conditional![1]!.ranges[0]!.bottom).toBe(1_048_575);
    expect(filled(renameSheet(start, 1, "New name"))).toEqual([2, 3, 4]);
    expect(insertDelete(start, 0, "col", 0, -1).sheets[0]!.conditional).toBeUndefined();
  });

  it("drops rules it can't read and limits what damaged files can ask for", () => {
    const bad = block("A1", rule('type="expression"', f("[1]Book!A1=1"))) + block("A0 ZZZZ1 A1:B2:C3", rule('type="duplicateValues"')) + block("A1", rule('type="nonsense"')) + block("A1", rule('type="colorScale"', "<colorScale/>"));
    expect(open(withRules(column(1), bad)).sheets[0]!.conditional).toBeUndefined();
    const many = Array.from({ length: 3000 }, () => block("A1:XFD1048576", rule('type="duplicateValues"'))).join("");
    const book = open(withRules(column(1, 1), many));
    expect(book.sheets[0]!.conditional).toHaveLength(2000);
    let now = 0;
    const slow = new Conditional(book, new Calculator(book), 0, () => (now += 3000));
    expect(slow.at(0, 0)).toBeNull();
    expect(slow.at(1, 0)).toBeNull();
  });
});
