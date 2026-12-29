import { describe, expect, it } from "vitest";
import { displayValue, evaluate, needsArray, parseFormula, shiftFormula, type EvalContext, type Scalar } from "../../tools/office/sheet/formula";
import { bookFromSheets, Calculator, literalCell, xlsxSheets } from "../../tools/office/sheet/model";
import { readXlsx, writeXlsx } from "../../tools/office/xlsx";

const cells: Record<string, string[][]> = {
  S: [
    ["Region", "Units", "Price", "Date"],
    ["North", "10", "2", "45352"],
    ["South", "20", "3", "45383"],
    ["North", "30", "4", "45366"],
    ["East", "", "5", "x"],
  ],
  Short: [["1"], ["2"]],
};
const ctx = (sheet: string): EvalContext => ({
  sheet,
  extent: (s) => (cells[s] ? { rows: cells[s]!.length, cols: cells[s]![0]!.length } : null),
  cell: (s, r, c): Scalar => literalCell(cells[s]?.[r]?.[c] ?? ""),
});
const calc = (f: string) => displayValue(evaluate(parseFormula(f), ctx("S")));

describe("calculating with whole ranges", () => {
  it.each([
    ['=SUMPRODUCT((A2:A5="North")*(B2:B5)*(C2:C5))', "140"],
    ['=SUMPRODUCT(--(A2:A5="North"),B2:B5)', "40"],
    ['=SUMPRODUCT((A:A="North")*1,C:C)', "6"],
    ["=SUMPRODUCT((MONTH(D2:D4)=3)*B2:B4)", "40"],
    ['=SUMPRODUCT(--(A2:A20=""))', "15"],
    ['=SUMPRODUCT(--ISNUMBER(SEARCH("th",A2:A5)))', "3"],
    ["=SUMPRODUCT(1/COUNTIF(A2:A5,A2:A5))", "3"],
    ["=SUM(B2:B4*C2:C4)", "200"],
    ["=SUM(B2:B4*10%)", "6"],
    ['=MAX(IF(A2:A5="North",B2:B5))', "30"],
    ['=MIN(IF(A2:A5="North",B2:B5))', "10"],
    ['=INDEX(B2:B5,MATCH(1,(A2:A5="North")*(C2:C5>2),0))', "30"],
    ['=TEXTJOIN(",",TRUE,IF(B2:B5>15,A2:A5,""))', "South,North"],
    ["=SUM(LARGE(B2:B5,{1,2}))", "50"],
    ["=SUM(LARGE(B2:B5,ROW(1:2)))", "50"],
    ['=OR(A2={"South","North"})', "TRUE"],
    ['=SUM(COUNTIF(A2:A5,{"North","East"}))', "3"],
    ['=SUM(VLOOKUP("South",A2:C5,{2,3},FALSE))', "23"],
    ["=SUM({1,2;3,4}*{10;100})", "730"],
    ["=SUM(IFERROR(D2:D5+0,0))-45352-45383-45366", "0"],
    ['=AND(LEN(A2:A5)>3)', "TRUE"],
    ["=SUM((A2:A5=TRUE)+(B2:C5>=20))", "2"],
    ["=SUM(-B2:B4)", "-60"],
    ["=IF(TRUE,B2,1/0)", "10"],
    ["=ROW(A4:A9)", "4"],
  ])("%s gives %s", (f, want) => expect(calc(f)).toBe(want));

  it("gives #VALUE! for several values in one cell, and #N/A where an array is too short", () => {
    expect(calc("=B2:B4*2")).toBe("#VALUE!");
    expect(calc("={1,2}")).toBe("#VALUE!");
    expect(calc("=SUM(B2:B4*C2:C3)")).toBe("#N/A");
    expect(calc("=SUMPRODUCT(B2:B4,C2:C3)")).toBe("#VALUE!");
    // A sheet with fewer rows isn't a shorter array.
    expect(calc("=SUM(B1:B5*0+Short!A1:A5)")).toBe("#VALUE!");
    expect(calc("=SUM(C2:C5*Short!A1:A4)")).toBe("8");
    expect(calc("=SUM(ISNUMBER(C:C)*(Short!A:A=2))")).toBe("1");
  });

  it("stops at arrays too large to work out, and takes long columns", () => {
    expect(calc("=SUM((A1:XFD1048576=1)*1)")).toBe("0");
    expect(calc("=SUM(ROW(1:3000)*COLUMN(A:XFD))")).toBe("#NUM!");
    cells.Long = Array.from({ length: 150_000 }, (_, i) => [String(i)]);
    expect(calc("=MAX(Long!A:A)")).toBe("149999");
    expect(calc("=MIN(Long!A:A)")).toBe("0");
    delete cells.Long;
  });

  it("stays within limits a file can't get past with long texts or many formulas", () => {
    const start = performance.now();
    expect(() => parseFormula(`={1${" ".repeat(8000)}x}`)).toThrow();
    expect(() => parseFormula(`=${"1+".repeat(5000)}1`)).toThrow(/too long/);
    expect(calc('=SUM(LEN(REPT("a",32000+ROW(1:5000))))')).toBe("#NUM!");
    expect(calc('=SUM(--(REPT("a",32000)&ROW(1:5000)="b"))')).toBe("#NUM!");
    expect(calc(`=SUM(--ISNUMBER(SEARCH("${"a?".repeat(100)}b"&ROW(1:9000),REPT("a",30000))))`)).toBe("#NUM!");
    expect(performance.now() - start).toBeLessThan(5000);
    // Texts in cells count as typed ones do.
    const cells: EvalContext = { ...ctx("S"), cell: (_, __, col) => (col === 0 ? "a?".repeat(100) + "b" : "a".repeat(30_000)) };
    const spent = { left: 1_000_000 };
    expect(displayValue(evaluate(parseFormula("=SUM(--ISNUMBER(SEARCH(A1,B1&ROW(1:50))))"), { ...cells, budget: spent }))).toBe("#NUM!");
    const budget = { left: 1000 };
    const run = () => displayValue(evaluate(parseFormula("=SUM(ROW(1:400)*1)"), { ...ctx("S"), budget }));
    expect([run(), run(), run()]).toEqual(["80200", "80200", "#NUM!"]);
  });

  it("reads typed arrays, and leaves them alone when formulas move", () => {
    expect(parseFormula('={ 1 , -2.5 ;"a;""b", #N/A }')).toEqual({ t: "val", v: [[1, -2.5], ['a;"b', { error: "#N/A" }]] });
    for (const bad of ["={}", "={1,2;3}", "={A1}", "={1,,2}", "={1", `={${"1".repeat(50_000)}x}`]) expect(() => parseFormula(bad), bad.slice(0, 20)).toThrow();
    expect(shiftFormula('=SUM(A1*{1,2;3,4})&"{A1}"', 1, 0)).toBe('=SUM(A2*{1,2;3,4})&"{A1}"');
  });

  it("knows which formulas a file must call array formulas", () => {
    const needs = (f: string) => needsArray(parseFormula(f));
    for (const f of ["=SUM(A1:A3*B1:B3)", '=MAX(IF(A1:A3="x",B1:B3))', "=SUMPRODUCT(IF(A1:A3>1,1,0))", '=INDEX(B1:B3,MATCH(1,(A1:A3="x")*1,0))']) expect(needs(f), f).toBe(true);
    for (const f of ["=SUM(A1:A3)", '=SUMPRODUCT((A1:A3="x")*B1:B3)', "=SUMPRODUCT(--(MONTH(A1:A3)=3))", "=SUM(LARGE(A1:A9,{1,2}))", "=COUNTIF(A1:A3,B1)", "=A1:A3*2", "=IF(A1>1,SUM(B1:B3),0)"]) expect(needs(f), f).toBe(false);
  });

  it("saves them as array formulas and reads them back; arrays over several cells keep their values", () => {
    const book = bookFromSheets([{ name: "S", rows: [["1", "2"], ["3", "4"]] }]);
    book.sheets[0]!.cells[0]!.push("=SUM(A1:A2*B1:B2)", "=SUM(A1:A2)");
    const { sheets, cell } = xlsxSheets(book, new Calculator(book));
    expect(cell(0, 0, 2)).toEqual({ formula: "SUM(A1:A2*B1:B2)", array: true, value: 14 });
    expect(cell(0, 0, 3)).toEqual({ formula: "SUM(A1:A2)", value: 4 });
    const bytes = writeXlsx(sheets, { numbers: true, header: false, cell });
    expect(readXlsx(bytes, { formulas: true }).sheets[0]!.formulas![0]).toEqual(["", "", "=SUM(A1:A2*B1:B2)", "=SUM(A1:A2)"]);
  });
});
