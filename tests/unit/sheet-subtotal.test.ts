import { describe, expect, it } from "vitest";
import { setFilter } from "../../tools/office/sheet/filter";
import { fileFormula, typedFormula } from "../../tools/office/sheet/functions";
import { Calculator, type EditBook, type EditSheet } from "../../tools/office/sheet/model";
import { fromOdf, toOdf } from "../../tools/office/sheet/odf-formula";

const COLUMN = ["Qty", "1", "2", "x", "4", "8", "=SUBTOTAL(9,A2:A6)", ""];
/** The results of formulas in a sheet whose first column is the one above. */
function calc(formulas: string[], more: Partial<EditSheet> = {}, column = COLUMN) {
  const cells = column.map((v, r) => [v, "", formulas[r] ?? ""]);
  const book: EditBook = { sheets: [{ name: "S", cells, ...more }] };
  const c = new Calculator(book);
  return formulas.map((_, r) => {
    const v = c.value(0, r, 2);
    return v !== null && typeof v === "object" ? v.error : v;
  });
}

describe("SUBTOTAL and AGGREGATE", () => {
  it("calculate without other subtotals", () => {
    expect(calc(["=SUBTOTAL(9,A1:A7)", "=SUBTOTAL(1,A:A)", "=SUBTOTAL(2,A1:A7)", "=SUBTOTAL(3,A1:A8)", "=SUBTOTAL(4,A1:A7)", "=SUBTOTAL(5,A1:A7)", "=SUBTOTAL(6,A1:A7)", "=SUM(A1:A7)"])).toEqual([15, 3.75, 4, 6, 8, 1, 64, 30]);
    expect(calc(["=SUBTOTAL(9,A2:A3,A5)", "=ROUND(SUBTOTAL(7,A2:A6),4)", "=SUBTOTAL(1,B1:B3)", "=SUBTOTAL(2,B1:B3)", "=SUBTOTAL(12,A1:A7)", "=SUBTOTAL(9,5)", "=SUBTOTAL(9)", "=SUBTOTAL(9,No!A1:A2)"])).toEqual([7, 3.0957, "#DIV/0!", 0, "#VALUE!", "#VALUE!", "#VALUE!", "#REF!"]);
  });

  it("leave out hidden rows as asked", () => {
    const formulas = ["=SUBTOTAL(9,A1:A7)", "=SUBTOTAL(109,A1:A7)", "=AGGREGATE(9,0,A1:A7)", "=AGGREGATE(9,1,A1:A7)", "=AGGREGATE(9,4,A1:A7)"];
    expect(calc(formulas, { hiddenRows: [1, 5] })).toEqual([15, 6, 15, 6, 30]);
    // Hidden by a filter; the row hidden outside its table was hidden by hand.
    const filter = { range: { top: 0, left: 0, bottom: 4, right: 0 }, columns: [{ col: 0, values: ["4"] }] };
    expect(calc(formulas.slice(0, 2), { filter, hiddenRows: [1, 2, 3, 5] })).toEqual([12, 4]);
  });

  it("follow the filter as it changes", () => {
    const book: EditBook = { sheets: [{ name: "S", cells: [["N", "Q"], ["a", "1"], ["b", "2"], ["a", "4"], [], ["", "=SUBTOTAL(9,B2:B4)"]] }] };
    const total = (bk: EditBook) => new Calculator(bk).value(0, 5, 1);
    const range = { top: 0, left: 0, bottom: 3, right: 1 };
    const filtered = setFilter(book, 0, { range, columns: [{ col: 0, values: ["a"] }] }, new Calculator(book));
    expect([total(book), total(filtered), total(setFilter(filtered, 0, null, new Calculator(filtered)))]).toEqual([7, 5, 7]);
  });

  it("leave out errors, and take values worked out in the formula", () => {
    const column = ["3", "=1/0", "5", "10"];
    expect(calc(["=AGGREGATE(9,6,A1:A4)", "=AGGREGATE(9,4,A1:A4)", "=AGGREGATE(14,6,A1:A4,2)", "=AGGREGATE(15,6,A1:A4/(A1:A4>3),1)"], {}, column)).toEqual([18, "#DIV/0!", 5, 5]);
    expect(calc(["=AGGREGATE(12,7,A1:A4)", "=AGGREGATE(14,6,A1:A4)", "=AGGREGATE(20,6,A1:A4,1)", "=AGGREGATE(9,8,A1:A4)"], { hiddenRows: [3] }, column)).toEqual([4, "#VALUE!", "#VALUE!", "#VALUE!"]);
  });

  it("have their exclusive percentiles", () => {
    const column = ["1", "2", "3", "4"];
    expect(calc(["=PERCENTILE.EXC(A1:A4,0.5)", "=QUARTILE.EXC(A1:A4,1)", "=PERCENTILE.EXC(A1:A4,0.8)", "=PERCENTILE.EXC(A1:A4,0.1)"], {}, column)).toEqual([2.5, 1.25, 4, "#NUM!"]);
    expect(calc(["=AGGREGATE(18,6,A1:A4,0.5)", "=AGGREGATE(19,6,A1:A4,3)", "=PERCENTILE.EXC(A1:A4,1)"], {}, column)).toEqual([2.5, 3.75, "#NUM!"]);
  });

  it("are named in files as their programs do", () => {
    expect(fileFormula("SUBTOTAL(9,A1)+AGGREGATE(9,6,A1)")).toBe("SUBTOTAL(9,A1)+_xlfn.AGGREGATE(9,6,A1)");
    expect(typedFormula("_xlfn.AGGREGATE(9,6,A1)")).toBe("AGGREGATE(9,6,A1)");
    expect(fromOdf(toOdf("=AGGREGATE(9,6,A1:A2)"))).toBe("=AGGREGATE(9,6,A1:A2)");
  });
});
