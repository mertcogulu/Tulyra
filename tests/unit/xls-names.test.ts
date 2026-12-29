import { describe, expect, it } from "vitest";
import { bookFromSheets, Calculator, xlsSave, type EditBook } from "../../tools/office/sheet/model";
import { readXls, writeXls } from "../../tools/office/xls";
import { namesForXls, namesToKeep } from "../../tools/office/xls-names";

const all = { formulas: true, names: true, styles: true, validations: true, page: true, filter: true };
const save = (book: EditBook) => {
  const { sheets, names, formula } = xlsSave(book, new Calculator(book));
  return writeXls(sheets, { types: true, header: false, styles: true, names, formula });
};
const at = (top: number, left: number, bottom = top, right = left) => ({ top, left, bottom, right });

const book: EditBook = {
  sheets: [
    {
      name: "S",
      cells: [["1", "=SUM(Satışlar)*Rate"], ["2", "=Satışlar*Rate"], ["", "=IF(OnOff,Label,0)"], ["", "=IFERROR(A1,Rate)"], ["", "=New"]],
      validations: [{ ranges: [at(0, 3)], type: "list", formulas: ["=Cities"] }, { ranges: [at(1, 3)], type: "list", formulas: ["=New"] }],
      page: { areas: [at(0, 0, 4, 1)] },
      filter: { range: at(0, 0, 2, 1), columns: [] },
      tabColor: "0070C0",
    },
    { name: "Başka", cells: [["x"], ["y"]] },
  ],
  names: [
    { name: "Cities", formula: "='Başka'!$A$1:$A$2" },
    { name: "Label", formula: '="yes"' },
    { name: "New", formula: "=IFERROR(S!$A$1,2)" },
    { name: "OnOff", formula: "=TRUE" },
    { name: "Rate", formula: "=0.5" },
    { name: "Satışlar", formula: "=S!$A$1:$A$2" },
  ],
};

describe("names in XLS files", () => {
  it("are kept with the formulas and lists that use them", () => {
    const calc = new Calculator(book);
    expect(xlsSave(book, calc).left).toEqual({ formulas: 2, entries: 1, names: 1 });
    const back = readXls(save(book), all);
    expect(back.names).toEqual(book.names!.filter((x) => x.name !== "New"));
    const s = back.sheets[0]!;
    expect(s.formulas!.map((line) => line[1])).toEqual(["=SUM(Satışlar)*Rate", "=Satışlar*Rate", "=IF(OnOff,Label,0)"]);
    expect(s.validations).toEqual([book.sheets[0]!.validations![0]]);
    expect([s.page, s.filter, s.tabColor, back.sheets[1]!.tabColor]).toEqual([book.sheets[0]!.page, book.sheets[0]!.filter, "0070C0", undefined]);
    // Worked out again they give the same.
    const again = new Calculator(bookFromSheets(back.sheets, back.names));
    expect([0, 1, 2, 3, 4].map((r) => again.display(0, r, 1))).toEqual([0, 1, 2, 3, 4].map((r) => calc.display(0, r, 1)));
  });

  it("are replaced by what they stand for unless asked for", () => {
    const back = readXls(save(book), { formulas: true });
    expect(back.names).toBeUndefined();
    expect(back.sheets[0]!.formulas![0]![1]).toBe("=SUM(S!$A$1:$A$2)*0.5");
  });

  it("must fit the format and mean the same everywhere", () => {
    const names = [{ name: "A", formula: "=S!$A$1" }, { name: "a", formula: "=1" }, { name: "Far", formula: "=S!$A$70000" }, { name: "Gone", formula: "=T!$A$1" }, { name: "A1", formula: "=1" }, { name: "Bad", formula: "=1+" }];
    expect(namesForXls(names, ["S"])).toEqual([names[0]]);
    const read = [
      { name: "Good", sheet: null, text: "=S!$A$1" },
      { name: "Moves", sheet: null, text: "=S!A1" },
      { name: "Own", sheet: null, text: "=1" },
      { name: "OWN", sheet: 0, text: null },
      { name: "Unread", sheet: null, text: null },
      { name: "", sheet: null, text: "=1" },
    ];
    expect(namesToKeep(read, ["S"])).toEqual([{ name: "Good", formula: "=S!$A$1" }]);
  });
});
