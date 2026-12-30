import { describe, expect, it } from "vitest";
import { needsArray, parseFormula } from "../../tools/office/sheet/formula";
import { Calculator, type EditBook, type EditSheet } from "../../tools/office/sheet/model";

const CELLS = [["1", "10", "a"], ["2", "20", "b"], ["3", "30", "c"], ["4", "40", "B2"]];
/** The results of formulas from E1 down, beside the cells above. */
function calc(formulas: string[], more: Partial<EditSheet> = {}) {
  const cells = Array.from({ length: Math.max(4, formulas.length) }, (_, r) => [...(CELLS[r] ?? ["", "", ""]), "", formulas[r] ?? ""]);
  const book: EditBook = { sheets: [{ name: "S", cells, ...more }, { name: "My data", cells: [["7", "8"], ["9", ""]] }] };
  const c = new Calculator(book);
  return formulas.map((_, r) => {
    const v = c.value(0, r, 4);
    return v !== null && typeof v === "object" ? v.error : v;
  });
}

describe("functions that give references", () => {
  it("OFFSET moves and resizes", () => {
    expect(calc(["=OFFSET(A1,1,1)", "=SUM(OFFSET(A1,1,0,3,2))", "=SUM(OFFSET(A4,0,0,-2))", "=SUM(OFFSET(A1:B2,2,))", "=OFFSET('My data'!A1,1,0)", "=SUM(OFFSET(OFFSET(A1,1,1),1,0,2,1))"])).toEqual([20, 99, 7, 77, 9, 70]);
    expect(calc(["=OFFSET(A1,-1,0)", "=OFFSET(A1,0,0,0)", "=OFFSET(5,1,1)", "=OFFSET(A1,1/0,0)", "=OFFSET(A1,0,0,2)", "=OFFSET(A1,0,99999)"])).toEqual(["#REF!", "#REF!", "#VALUE!", "#DIV/0!", "#VALUE!", "#REF!"]);
  });

  it("INDIRECT reads references in text", () => {
    expect(calc(['=INDIRECT("B"&2)', "=INDIRECT(C4)", '=SUM(INDIRECT("a1:$A$4"))', '=SUM(INDIRECT("A:A"))', `=INDIRECT("'My data'!B1")`, `=SUM(INDIRECT("$'My data'.A1:B2"))`, '=INDIRECT("s.A3")'])).toEqual([20, 20, 10, 10, 8, 24, 3]);
    expect(calc(['=INDIRECT("R2C1",FALSE)', '=INDIRECT("RC[-3]",0)', `=SUM(INDIRECT("'My data'!R1C1:R2C2",FALSE))`, '=INDIRECT("R[-1]C2",FALSE)', '=INDIRECT("R[-9]C",FALSE)', '=INDIRECT("A1",FALSE)'])).toEqual([2, 20, 24, 30, "#REF!", "#REF!"]);
    expect(calc(['=INDIRECT("")', '=INDIRECT("A1+1")', '=INDIRECT("Nope!A1")', '=INDIRECT("Total")', "=INDIRECT(1/0)", "=INDIRECT()"])).toEqual(["#REF!", "#REF!", "#REF!", "#REF!", "#DIV/0!", expect.stringMatching(/^#/)]);
  });

  it("stand for cells inside other functions", () => {
    expect(calc(['=ROW(INDIRECT("A7"))', "=ROWS(OFFSET(A1,0,0,3,2))", '=COUNTIF(OFFSET(A1,0,0,4),">2")', '=SUBTOTAL(9,INDIRECT("A1:A4"))', '=SUMPRODUCT(ROW(INDIRECT("1:5")))', '=SUM(LEN(OFFSET(B1,0,0,2)))', '=IF(TRUE,5,INDIRECT("E7"))', '=VLOOKUP(3,INDIRECT("A1:B4"),2,FALSE)'])).toEqual([7, 3, 2, 10, 15, 4, 5, 30]);
    expect(calc(['=SUM(IF(TRUE,INDIRECT("A1:A3")))', '=SUM(IF(INDIRECT("A1:A4")>2,INDIRECT("B1:B4")))', '=IF(INDIRECT("A1")=1,"one",1/0)', "=SUM(LEN(No!A1:A3))", "=SUM(CHOOSE(2,A1:A4,B1:B4))", "=SUM(IFERROR(LEN(No!A1:A3),4))"])).toEqual([6, 70, "one", "#REF!", 100, 4]);
    expect(calc(['=INDIRECT("E1")', '=SUM(OFFSET(E1,1,0))'])).toEqual(["#CIRC!", "#CIRC!"]);
    expect(['=SUM(ROW(INDIRECT("1:5")))', "=SUM(LEN(OFFSET(A1,0,0,3)))", "=SUM(OFFSET(A1,0,0,3))", '=INDIRECT("A1")*2'].map((f) => needsArray(parseFormula(f)))).toEqual([false, true, false, false]);
  });

  it("keep a file's value when a name is looked up in text", () => {
    const cached = [["", "", "", "", "42"]];
    const cells = [["", "", "", "", '=SUM(INDIRECT("Total"))+0', "=E1+1"]];
    const make = (more: Partial<EditSheet>) => new Calculator({ sheets: [{ name: "S", cells, ...more }] });
    const c = make({ cached });
    expect([c.display(0, 0, 4), c.note(0, 0, 4), c.value(0, 0, 5)]).toEqual(["42", "kept", 43]);
    expect([make({}).display(0, 0, 4), make({}).note(0, 0, 4)]).toEqual(["#REF!", null]);
  });

  it("ADDRESS and HYPERLINK", () => {
    expect(calc(["=ADDRESS(2,28)", "=ADDRESS(2,3,2)", "=ADDRESS(2,3,3)", "=ADDRESS(2,3,4)", "=ADDRESS(2,3,1,FALSE)", "=ADDRESS(2,3,4,FALSE)", '=ADDRESS(1,1,,,"My data")', "=ADDRESS(0,1)", "=INDIRECT(ADDRESS(3,2))"])).toEqual(["$AB$2", "C$2", "$C2", "C2", "R2C3", "R[2]C[3]", "'My data'!$A$1", "#VALUE!", 30]);
    expect(calc(['=HYPERLINK("https://example.com/","Site")', '=HYPERLINK("https://example.com/")', '=HYPERLINK("https://example.com/",A3)'])).toEqual(["Site", "https://example.com/", 3]);
  });
});
