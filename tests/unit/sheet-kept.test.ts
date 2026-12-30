import { strToU8, zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { displayValue, evaluate, moveReferences, parseFormula, renameSheetReferences, shiftFormula } from "../../tools/office/sheet/formula";
import { bookFromSheets, Calculator, insertDelete, literalCell, setCells, valueSheets, xlsxSheets, type EditBook } from "../../tools/office/sheet/model";
import { readXlsx, writeXlsx } from "../../tools/office/xlsx";

const NS = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
/** An XLSX with the given sheets (their sheetData) and defined names. */
const xlsx = (sheets: string[], names = "") =>
  zipSync({
    "[Content_Types].xml": strToU8('<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>'),
    "_rels/.rels": strToU8('<Relationships><Relationship Id="r1" Type="x/officeDocument" Target="xl/workbook.xml"/></Relationships>'),
    "xl/workbook.xml": strToU8(`<workbook ${NS}><sheets>${sheets.map((_, i) => `<sheet name="S${i + 1}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join("")}</sheets><definedNames>${names}</definedNames></workbook>`),
    "xl/_rels/workbook.xml.rels": strToU8(`<Relationships>${sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="x/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join("")}</Relationships>`),
    ...Object.fromEntries(sheets.map((s, i) => [`xl/worksheets/sheet${i + 1}.xml`, strToU8(`<worksheet ${NS}><sheetData>${s}</sheetData></worksheet>`)])),
  });
const open = (data: Uint8Array) => bookFromSheets(readXlsx(data, { formulas: true }).sheets);
const save = (book: EditBook) => {
  const { sheets, cell } = xlsxSheets(book, new Calculator(book));
  return readXlsx(writeXlsx(sheets, { numbers: true, header: false, cell }), { formulas: true }).sheets;
};
const row = (n: number, ...cells: string[]) => `<row r="${n}">${cells.join("")}</row>`;
const v = (ref: string, value: number) => `<c r="${ref}"><v>${value}</v></c>`;
const f = (ref: string, formula: string, value: string | number, t = typeof value === "string" ? ' t="str"' : "") => `<c r="${ref}"${t}><f>${formula}</f><v>${value}</v></c>`;

describe("whole columns and rows in formulas", () => {
  const cells: Record<string, string[][]> = { S: [["1", "2", "x"], ["3", "4"], ["5", "6"]], Лист2: [["7"]] };
  const calc = (src: string) =>
    displayValue(
      evaluate(parseFormula(src), {
        sheet: "S",
        extent: (s) => (cells[s] ? { rows: cells[s]!.length, cols: 3 } : null),
        cell: (s, r, c) => literalCell(cells[s]?.[r]?.[c] ?? ""),
      }),
    );
  it.each([
    ["=SUM(A:A)", "9"],
    ["=SUM($A:$B)", "21"],
    ["=SUM(b:a)", "21"],
    ["=SUM(1:1)", "3"],
    ["=SUM($2:3)+1", "19"],
    ["=ROWS(A:A)&COLUMNS(1:1)", "104857616384"],
    ["=INDEX(B:B,MATCH(3,A:A,0))", "4"],
    ['=COUNTIFS(A:A,">1",B:B,"<6")', "1"],
    ["=COUNTBLANK(A:A)", "1048573"],
    ["=SUM(Лист2!A:A)+Лист2!A1+SUM('Лист2'!1:1)", "21"],
    ["=XLOOKUP(5,A:A,B:B)", "6"],
  ])("%s gives %s", (src, want) => expect(calc(src)).toBe(want));

  it("move as Excel moves them", () => {
    expect(shiftFormula("=SUM(A:A)+SUM($A:B)+SUM(2:$3)", 1, 2)).toBe("=SUM(C:C)+SUM($A:D)+SUM(3:$3)");
    expect(shiftFormula("=SUM(A:A)", 0, -1)).toBe("=SUM(#REF!)");
    const move = (src: string, axis: "row" | "col", at: number, n: number) => moveReferences(src, "S", "S", axis, at, n);
    expect(move("=SUM(B:C)+SUM(2:3)", "row", 0, 1)).toBe("=SUM(B:C)+SUM(3:4)");
    expect(move("=SUM(B:C)+SUM(2:3)", "col", 2, 2)).toBe("=SUM(B:E)+SUM(2:3)");
    expect(move("=SUM(B:C)+SUM(2:3)", "col", 1, -1)).toBe("=SUM(B:B)+SUM(2:3)");
    expect(move("=SUM(B:C)+SUM(2:3)", "row", 1, -2)).toBe("=SUM(B:C)+SUM(#REF!)");
    expect(renameSheetReferences("=SUM(Лист2!A:A,\"A:A\")", "Лист2", "New one")).toBe("=SUM('New one'!A:A,\"A:A\")");
  });

  it("don't take times, text or cells for rows and columns", () => {
    expect(shiftFormula('=A1:B2&"1:2"&\'A:A\'!C3', 1, 0)).toBe('=A2:B3&"1:2"&\'A:A\'!C4');
    for (const bad of ["=A:1", "=A:A:A", "=0:1", "=XFE:XFE"]) expect(() => parseFormula(bad), bad).toThrow();
  });
});

describe("defined names in XLSX files", () => {
  const data = row(1, v("A1", 1), v("B1", 10)) + row(2, v("A2", 2), v("B2", 20));
  it("are replaced by what they stand for", () => {
    const names =
      '<definedName name="Units">S1!$A$1:$A$2</definedName><definedName name="Satış_KDV">0.2</definedName><definedName name="Both">SUM(Units)+1</definedName>' +
      '<definedName name="Left">S1!A1</definedName><definedName name="Rate">5</definedName><definedName name="Rate" localSheetId="1">7</definedName><definedName name="_xlnm.Print_Area" localSheetId="0">S1!$A$1</definedName>';
    const book = open(xlsx([data + row(3, f("C3", "SUM(units)*Satış_KDV", 0), f("D3", "Both*2", 0), f("E3", 'Left&amp;"Units"&amp;Units(1)', ""), f("F3", "Rate", 0)), row(1, f("A1", "Rate", 0))], names));
    expect(book.sheets[0]!.cells[2]!.slice(2)).toEqual(["=SUM('S1'!$A$1:$A$2)*0.2", "=(SUM('S1'!$A$1:$A$2)+1)*2", `='S1'!E3&"Units"&Units(1)`, "=5"]);
    expect(book.sheets[1]!.cells[0]).toEqual(["=7"]);
    const calc = new Calculator(book);
    expect(calc.display(0, 2, 2)).toBe("0.6");
    expect(calc.display(0, 2, 3)).toBe("8");
  });

  it("that go round in circles, or grow without end, keep the file's value", () => {
    const grow = Array.from({ length: 15 }, (_, i) => `<definedName name="n${"x".repeat(i + 1)}">${i ? `n${"x".repeat(i)}+n${"x".repeat(i)}` : "S1!$A$1+S1!$A$2"}</definedName>`).join("");
    const names = `<definedName name="Aa">Bb+1</definedName><definedName name="Bb">Aa+1</definedName><definedName name="Areas">S1!$A$1,S1!$B$1</definedName>${grow}`;
    const book = open(xlsx([row(1, f("A1", "Aa", 5), f("B1", "SUM(Areas)", 6), f("C1", `n${"x".repeat(15)}`, 7), f("D1", "nxx", 0))], names));
    const calc = new Calculator(book);
    expect([0, 1, 2].map((c) => [calc.display(0, 0, c), calc.note(0, 0, c)])).toEqual([["5", "kept"], ["6", "kept"], ["7", "kept"]]);
    expect(calc.display(0, 0, 3)).toBe("10");
  });
});

describe("formulas the editor can't read", () => {
  const book = open(xlsx([row(1, f("A1", "SUM(Table1[Units])", 30), f("B1", "Table1[[#This Row],[Name]]", ""), f("C1", "A1+1", 31), f("D1", "[1]Other!A1", "007"), f("E1", "Gone", "#NAME?", ' t="e"'))]));
  it("show the file's value, count with it, and save it instead of the formula's text", () => {
    const calc = new Calculator(book);
    expect([0, 1, 2, 3].map((c) => calc.display(0, 0, c))).toEqual(["30", "", "31", "007"]);
    expect([0, 1, 2, 3, 4].map((c) => calc.note(0, 0, c))).toEqual(["kept", "kept", null, "kept", "kept"]);
    const [saved] = save(book);
    expect(saved!.rows[0]).toEqual(["30", "", "31", "007", "#NAME?"]);
    expect(saved!.formulas![0]).toEqual(["", "", "=A1+1", "", ""]);
    expect(valueSheets(book, calc)[0]!.rows[0]!.slice(0, 4)).toEqual(["30", "", "31", "007"]);
  });

  it("keep it when rows are inserted, and lose it when the cell is typed again", () => {
    const moved = insertDelete(book, 0, "row", 0, 1);
    expect(new Calculator(moved).display(0, 1, 0)).toBe("30");
    const typed = setCells(book, 0, [{ row: 0, col: 0, raw: "=SUM(Table1[Units])" }]);
    expect(new Calculator(typed).note(0, 0, 0)).toBe("syntax");
    expect(new Calculator(typed).display(0, 0, 0)).toBe("#ERROR!");
  });
});
