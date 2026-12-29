import { describe, expect, it } from "vitest";
import { bookFromSheets, Calculator, odsSheets } from "../../tools/office/sheet/model";
import { readXls } from "../../tools/office/xls";
import { sharedAt, tokensAt, xlsFormulas, type XlsLinks } from "../../tools/office/xls-formula";
import { formatNumber } from "../../tools/office/num-format";
import { readOds, writeOds } from "../../tools/office/ods";
import { area, f64, func, funcVar, int, name, ref, REL, str, w16, w32, xlsFile } from "./xls-builder";
import { readXlsx, writeXlsx } from "../../tools/office/xlsx";

const links: XlsLinks = {
  sheet: (i) => ["Data", "My sheet", null, undefined][i],
  names: [
    { name: "Units", tokens: { rgce: Uint8Array.from([0x3b, ...w16(0), ...w16(0), ...w16(2), ...w16(1), ...w16(1)]), extra: new Uint8Array() } },
    { name: "Above", tokens: { rgce: Uint8Array.from([0x3a, ...w16(0), ...w16(0xffff), ...w16(REL)]), extra: new Uint8Array() } },
    { name: "Loop", tokens: { rgce: Uint8Array.from([...name(3), ...name(3), 0x03]), extra: new Uint8Array() } },
    { name: "_xlfn.IFERROR", tokens: null },
    { name: "Rate", tokens: { rgce: Uint8Array.from([...int(1), ...int(2), 0x03]), extra: new Uint8Array() } },
  ],
  outer: (_, i) => (i === 1 ? { name: "EDATE", addIn: true } : i === 2 ? { name: "Cost", addIn: false } : null),
};
const text = (tokens: number[], extra: number[] = [], row = 4, col = 2, shared = false) => xlsFormulas(links)({ rgce: Uint8Array.from(tokens), extra: Uint8Array.from(extra) }, row, col, shared);

describe("formula tokens of XLS files", () => {
  it.each<[string, number[], number[]?]>([
    ["=A1+$B$2*3", [...ref(0, 0), ...ref(1, 1, 0), ...int(3), 0x05, 0x03]],
    ["=(A1+1)%", [...ref(0, 0), ...int(1), 0x03, 0x15, 0x14]],
    ["=-A1^2<=1.5", [...ref(0, 0), 0x13, ...int(2), 0x07, 0x1f, ...f64(1.5), 0x0a]],
    ['="say ""x"""&A1', [...str('say "x"'), ...ref(0, 0), 0x08]],
    ["=SUM(A1:B3)", [...area(0, 2, 0, 1), 0x19, 0x10, 0, 0]],
    ["=SUM(A:B,$1:$2)", [...area(0, 0xffff, 0, 1), ...area(0, 1, 0, 255, 0), ...funcVar(2, 4)]],
    ['=IF(A1>1,"y",)', [...ref(0, 0), ...int(1), 0x0d, 0x19, 0x02, 7, 0, ...str("y"), 0x19, 0x08, 3, 0, 0x16, 0x19, 0x08, 3, 0, ...funcVar(3, 1)]],
    ["=CHOOSE(2,1,TRUE)", [...int(2), 0x19, 0x04, 2, 0, 0, 0, 0, 0, 0, 0, ...int(1), 0x1d, 1, ...funcVar(3, 100)]],
    ["=ROUND(PI(),2)", [...func(19), ...int(2), ...func(27)]],
    ["='My sheet'!A1+Data!A1:B2", [0x5a, ...w16(1), ...w16(0), ...w16(REL), 0x3b, ...w16(0), ...w16(0), ...w16(1), ...w16(REL), ...w16(1 | REL), 0x03]],
    ['={1,"a";TRUE,#N/A}', [0x60, 0, 0, 0, 0, 0, 0, 0], [1, 1, 0, 1, ...f64(1), 2, 1, 0, 0, 97, 4, 1, 0, 0, 0, 0, 0, 0, 0, 0x10, 0x2a, 0, 0, 0, 0, 0, 0, 0]],
    ["=SUM(Data!$B$1:$B$3)+(1+2)", [...name(1), ...funcVar(1, 4), ...name(5), 0x03]],
    ["=_xlfn.IFERROR(A1,0)", [...name(4), ...ref(0, 0), ...int(0), ...funcVar(3, 255)]],
    ["=EDATE(A1,1)", [0x39, ...w16(0), ...w32(1), ...ref(0, 0), ...int(1), ...funcVar(3, 255)]],
    ["=#REF!+#DIV/0!", [0x2a, 0, 0, 0, 0, 0x1c, 7, 0x03]],
    ["=#REF!", [0x3a, ...w16(3), ...w16(0), ...w16(0)]],
    ["=[3]!$A$1", [0x3a, ...w16(2), ...w16(0), ...w16(0)]],
  ])("%s", (typed, tokens, extra) => {
    expect(text(tokens, extra)).toBe(typed);
  });

  it("counts shared formulas and names from the cell they are in, going round at the sheet's edge", () => {
    // One to the left, one up.
    const tokens = [0x4c, ...w16(0xffff), ...w16(0xff | REL)];
    expect(text(tokens, [], 4, 2, true)).toBe("=B4");
    expect(text(tokens, [], 0, 0, true)).toBe("=IV65536");
    expect(text(name(2), [], 4, 2)).toBe("=Data!C4");
  });

  it("gives nothing for damaged formulas, and doesn't go on for ever", () => {
    const start = performance.now();
    for (const t of [[], [0x03], [...int(1), ...int(2)], [0x24, 1], funcVar(3, 4), funcVar(1, 9999), [0x02, 0, 0, 0, 0], [0x17, 9, 0, 65], name(99), name(3), [0x60, 0, 0, 0, 0, 0, 0, 0], func(4)]) expect(text(t)).toBeNull();
    const big: XlsLinks = { ...links, names: Array.from({ length: 9 }, (_, i) => ({ name: `N${i}`, tokens: { rgce: Uint8Array.from(Array.from({ length: 5000 }, () => name(i + 2)).flat()), extra: new Uint8Array() } })) };
    // Long texts in damaged formulas count too: later formulas aren't read once the limit is reached.
    const read = xlsFormulas(links);
    const long = { rgce: Uint8Array.from([...Array.from({ length: 200 }, () => str("x".repeat(255))).flat()]), extra: new Uint8Array() };
    for (let i = 0; i < 2100; i++) expect(read(long, 0, 0)).toBeNull();
    expect(read({ rgce: Uint8Array.from(int(1)), extra: new Uint8Array() }, 0, 0)).toBeNull();
    expect(xlsFormulas(big)({ rgce: Uint8Array.from(name(1)), extra: new Uint8Array() }, 0, 0)).toBeNull();
    expect(performance.now() - start).toBeLessThan(5000);
    expect(tokensAt(Uint8Array.from([5, 0, 1]), 0)).toBeNull();
    expect(sharedAt({ rgce: Uint8Array.from([1, 2, 0, 3, 0]), extra: new Uint8Array() })).toEqual({ row: 2, col: 3 });
  });
});

describe("formulas in XLS files", () => {
  const file = xlsFile;
  it("are read, shared and array ones too, and calculated again", () => {
    const { sheets } = readXls(file(), { formulas: true, styles: true });
    expect(sheets[0]!.formulas).toEqual([
      ["", "=A1*10", '=A1&"x"', "=DATE(2024,3,1)"],
      ["", "=A2*10", "=SUM(A1:A3*2)", "=Two!A1"],
      ["", "=A3*10", "", "=DATE(2024,3,1)"],
    ]);
    const book = bookFromSheets(sheets);
    const calc = new Calculator(book);
    expect(book.sheets[0]!.cells.map((row, r) => row.map((_, c) => calc.display(0, r, c)))).toEqual([
      ["2", "20", "2x", "45352"],
      ["3", "30", "18", "0.5"],
      ["4", "40", "7", "45352"],
      ["", "", "7", ""],
    ]);
    expect([0, 1, 2].map((r) => book.sheets[0]!.styles![r]![3]!.numFmt)).toEqual(["yyyy-mm-dd", "0%", "yyyy-mm-dd"]);
    expect(odsSheets(book, calc).formula(0, 1, 2)).toEqual({ formula: "of:=SUM([.A1:.A3]*2)", array: true });
  });

  it("are left out unless asked for", () => {
    const { sheets, info } = readXls(file());
    expect(info.formulas).toBe(10);
    expect(sheets[0]!.formulas).toBeUndefined();
    expect(sheets[0]!.styles).toBeUndefined();
    expect(sheets[0]!.rows[0]).toEqual(["2", "20", "2x", "2024-03-01"]);
  });
});

it("a formula's date stays a date when it is calculated, in every format", () => {
  const files: Uint8Array[] = [
    writeXlsx([{ name: "S", rows: [["2024-03-01"]], styles: [[{ numFmt: "yyyy-mm-dd" }]] }], { numbers: true, dates: true, booleans: true, header: false, cell: () => ({ formula: "DATE(2024,3,1)", value: 45352 }) }),
    writeOds([{ name: "S", rows: [["2024-03-01"]] }], { types: true, header: false, formula: () => ({ formula: "of:=DATE(2024;3;1)" }) }),
  ];
  const sheets = [readXlsx(files[0]!, { formulas: true, styles: true }).sheets, readOds(files[1]!, { formulas: true, styles: true }).sheets, readXls(xlsFile(), { formulas: true, styles: true }).sheets];
  const shown = sheets.map((s, i) => {
    const book = bookFromSheets(s);
    const [r, c] = i === 2 ? [2, 3] : [0, 0];
    expect(book.sheets[0]!.cells[r]![c]).toBe("=DATE(2024,3,1)");
    return formatNumber(new Calculator(book).value(0, r, c) as number, book.sheets[0]!.styles![r]![c]!.numFmt!, "en")?.text;
  });
  expect(shown).toEqual(["2024-03-01", "2024-03-01", "2024-03-01"]);
});
