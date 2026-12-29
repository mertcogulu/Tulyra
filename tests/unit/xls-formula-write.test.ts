import { describe, expect, it } from "vitest";
import { convertSheets } from "../../tools/office/sheet/convert";
import { needsArray, parseFormula } from "../../tools/office/sheet/formula";
import { bookFromSheets, Calculator, ruledSheets, xlsFormulaCells, type EditBook } from "../../tools/office/sheet/model";
import { readXls, writeXls } from "../../tools/office/xls";
import { xlsTokens } from "../../tools/office/xls-formula-write";

const place = (name: string) => (name === "Data" ? 3 : null);
const tokens = (src: string, array = false) => xlsTokens(parseFormula(src), place, array);
const hex = (src: string, array = false) => {
  const t = tokens(src, array);
  return t && [...t.rgce].map((b) => b.toString(16).padStart(2, "0")).join(" ");
};
const save = (book: EditBook) => {
  const calc = new Calculator(book);
  return writeXls(ruledSheets(book, calc, true), { types: true, header: false, styles: true, formula: xlsFormulaCells(book, calc).formula });
};

describe("formulas written in XLS files", () => {
  it("say which kind each reference is wanted as", () => {
    // Values for operators, references for SUM, arrays for SUMPRODUCT.
    expect(hex("=A1+$B$2")).toBe("44 00 00 00 c0 44 01 00 01 00 03");
    expect(hex("=SUM(A1:B2)")).toBe("25 00 00 01 00 00 c0 01 c0 42 01 04 00");
    expect(hex("=SUMPRODUCT(A1:A2*2)")).toBe("65 00 00 01 00 00 c0 00 c0 1e 02 00 05 42 01 e4 00");
    expect(hex("=SUM(A1:A2*2)", true)).toBe("65 00 00 01 00 00 c0 00 c0 1e 02 00 05 62 01 04 00");
    expect(hex("=ABS(A1)")).toBe("44 00 00 00 c0 41 18 00");
    expect(hex("=IF(A1,B1,2)")).toBe("44 00 00 00 c0 24 00 00 01 c0 1e 02 00 42 03 01 00");
    expect(hex("=Data!A1")).toBe("5a 03 00 00 00 00 c0");
    expect(hex("=NOW()")).toBe("19 01 00 00 41 4a 00");
  });

  it("leave out what the format can't hold", () => {
    for (const src of ["=IFERROR(A1,1)", "=SUMIFS(A1:A2,B1:B2,1)", "=A65537", "=IW1", "=SUM(A1:A70000)", "=Other!A1", "=Rate*2", `="${"x".repeat(256)}"`, "=ROUND(1)", "=PMT(1)", `=${"1+".repeat(1000)}1`, `=${"ABS(".repeat(9)}1${")".repeat(9)}`]) expect(tokens(src), src).toBeNull();
    expect(tokens(`=${"ABS(".repeat(8)}1${")".repeat(8)}`)).not.toBeNull();
  });

  it("read back as they were typed", () => {
    const formulas = [
      "=A1+B1*2", "=(A1+B1)*2", "=A1-(B1-2)", "=A1/(B1*2)", "=2^(1^2)", "=(2^1)^2", "=-A1", "=-(A1+1)", "=(1+A1)%", "=A1%", '=A1&" ""q"" ş"', "=A1<=B1", "=A1<>1.5", "=TRUE", "=#N/A",
      "=SUM(A1:B1,$A$1,Data!A:A)", "=SUM(Data!1:2)", "='My sheet'!$A1", "=IF(A1>1,\"yes\",)", "=VLOOKUP(2,Data!$A$1:$B$2,2,FALSE)", "=SUMIF(A1:B1,\">1\")", "=COUNTIF(A1:B1,2)", "=ROUND(A1/3,2)", "=TODAY()-TODAY()",
      "=SUM({1,2;3,4})", '=INDEX({"a","b"},1,2)', "=DATE(2024,3,1)", "=SUM(B1:A1)", "=A1:B1*2",
    ];
    const book: EditBook = { sheets: [{ name: "Main", cells: [["2", "3"], ...formulas.map((f) => [f])] }, { name: "Data", cells: [["1", "x"], ["2", "y"]] }, { name: "My sheet", cells: [["7"]] }] };
    const calc = new Calculator(book);
    expect(xlsFormulaCells(book, calc).left).toBe(0);
    const { sheets, info } = readXls(save(book), { formulas: true, styles: true });
    expect(info.formulas).toBe(formulas.length);
    const got = sheets[0]!.formulas!.slice(1).map((line) => line[0]);
    expect(got).toEqual(formulas.map((f) => ({ "=SUM(B1:A1)": "=SUM(A1:B1)", "=(2^1)^2": "=2^1^2" })[f] ?? f));
    // The results are in the file, and come out the same when worked out again.
    expect(sheets[0]!.rows.slice(1).map((r) => r[0])).toEqual(formulas.map((_, i) => calc.display(0, i + 1, 0)));
    const again = new Calculator(bookFromSheets(sheets));
    expect(formulas.map((_, i) => again.display(0, i + 1, 0))).toEqual(formulas.map((_, i) => calc.display(0, i + 1, 0)));
  });

  it("keep text, empty, true and wrong results, and names as their cells", () => {
    const cells = [["5", '=""', "=A1=5", "=1/0", "=D9", '="long "&REPT("x",3000)', "=Rate*2", "=IFERROR(A1,0)", "=H9("]];
    const book: EditBook = { sheets: [{ name: "S", cells }], names: [{ name: "Rate", formula: "=S!$A$1" }] };
    const calc = new Calculator(book);
    expect(xlsFormulaCells(book, calc).left).toBe(2);
    const [s] = readXls(save(book), { formulas: true, styles: true }).sheets;
    expect(s!.formulas![0]!.slice(0, 8)).toEqual(["", '=""', "=A1=5", "=1/0", "=D9", '="long "&REPT("x",3000)', "=S!$A$1*2"]);
    expect(s!.rows[0]!.slice(0, 8)).toEqual(["5", "", "TRUE", "#DIV/0!", calc.display(0, 0, 4), `long ${"x".repeat(3000)}`, "10", "5"]);
  });

  it("are kept by the converter, with print areas beside them", () => {
    const sheets = [{ name: "S", rows: [["1", "3", "9"]], formulas: [["", "=T!A1+A1", "=IFERROR(A1,9)"]] }, { name: "T", rows: [["2"]], page: { areas: [{ top: 0, left: 0, bottom: 0, right: 0 }] } }];
    const out = convertSheets(sheets, "xls", { formulas: true, formatting: true, header: false, freeze: false });
    expect([out.kept, out.left]).toEqual([1, 1]);
    const back = readXls(writeXls(out.sheets, { types: true, header: false, styles: true, formula: out.tokens }), { formulas: true, styles: true, page: true }).sheets;
    expect(back[0]!.formulas).toEqual([["", "=T!A1+A1"]]);
    expect(back[0]!.rows).toEqual([["1", "3", "9"]]);
    expect(back[1]!.page).toEqual({ areas: [{ top: 0, left: 0, bottom: 0, right: 0 }] });
    expect(convertSheets(sheets, "xls", { formulas: false, formatting: true, header: false, freeze: false }).kept).toBe(0);
    expect(needsArray(parseFormula("=T!A1+A1"))).toBe(false);
  });
});
