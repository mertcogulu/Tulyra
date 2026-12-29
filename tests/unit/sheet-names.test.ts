import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { readOds, writeOds } from "../../tools/office/ods";
import { addSheet, bookFromSheets, Calculator, deleteSheet, insertDelete, nameSet, odsSheets, renameSheet, ruledSheets, setCells, xlsxSheets, type EditBook } from "../../tools/office/sheet/model";
import { goodName, nameFormula, removeName, setName, type DefinedName } from "../../tools/office/sheet/names";
import { ruleOf } from "../../tools/office/sheet/cond-edit";
import { entryDraft, entryRule, listItems } from "../../tools/office/sheet/validate";
import { readXlsx, writeXlsx } from "../../tools/office/xlsx";

const names: DefinedName[] = [
  { name: "Cities", formula: "='My data'!$A$1:$A$3" },
  { name: "Rate", formula: "=0.2" },
  { name: "Sales", formula: "=S!$A$1:$A$3" },
  { name: "Ürün", formula: "=SUM(S!$A:$A)" },
];
const make = (formulas: string[] = [], more: Partial<EditBook> = {}): EditBook => ({
  names,
  sheets: [
    { name: "S", cells: ["1", "2", "4"].map((v, r) => [v, formulas[r] ?? ""]) },
    { name: "My data", cells: [["Rome"], ["Oslo"], ["Izmir"]] },
  ],
  ...more,
});
const results = (book: EditBook) => [0, 1, 2].map((r) => new Calculator(book).display(0, r, 1));
const read = { names: true, formulas: true, conditional: true, styles: true, validations: true };
const saveXlsx = (b: EditBook) => {
  const { sheets, cell, names: kept } = xlsxSheets(b, new Calculator(b));
  return writeXlsx(sheets, { numbers: true, header: false, cell, names: kept });
};
const saveOds = (b: EditBook) => {
  const { sheets, formula, names: kept } = odsSheets(b, new Calculator(b));
  return writeOds(sheets, { types: true, header: false, formula, names: kept });
};

describe("defined names", () => {
  it("are calculated in formulas and INDIRECT", () => {
    expect(results(make(["=SUM(sales)*Rate", '=COUNTIF(Cities,"O*")&ROWS(OFFSET(Sales,1,0))', '=SUM(INDIRECT("Sales"))+Ürün']))).toEqual(["1.4", "13", "14"]);
    expect(results(make(["=SUM(Sales*2)", '=INDIRECT("Rate")', "=Nope"]))).toEqual(["14", "#REF!", "#NAME?"]);
    const round = make(['=INDIRECT("Loop")', "=Loop"], { names: [{ name: "Loop", formula: '=INDIRECT("Loop")' }] });
    expect(results(round).slice(0, 2)).toEqual(["#REF!", "#REF!"]);
  });

  it("follow their cells and sheets", () => {
    const at = (b: EditBook, name: string) => b.names!.find((x) => x.name === name)!.formula;
    const b = make(["=SUM(Sales)"]);
    const longer = insertDelete(b, 0, "row", 1, 2);
    expect([at(longer, "Sales"), at(longer, "Cities"), results(longer)[0]]).toEqual(["=S!$A$1:$A$5", "='My data'!$A$1:$A$3", "7"]);
    expect(at(renameSheet(b, 0, "New one"), "Sales")).toBe("='New one'!$A$1:$A$3");
    expect(at(deleteSheet(b, 1), "Cities")).toBe("=#REF!");
    expect([addSheet(b, "Sheet").book.names, setCells(b, 0, [{ row: 0, col: 0, raw: "9" }]).names]).toEqual([names, names]);
  });

  it("are checked, set and removed", () => {
    expect(["Sales", "_x", "satış_2026", "a.b", "Rate%", "A1", "xfd12", "R1C1", "r", "TRUE", "two words", "1st", ""].map(goodName)).toEqual([true, true, true, true, false, false, false, false, false, false, false, false, false]);
    expect(["A1:b2", "=$C3", "'My data'!A1", "A:B", "0.18", '="x"', "=SUM(A1:A3)*2", "Other", "=NOPE(1)", "", "A1:"].map((x) => nameFormula(x, "My s"))).toEqual(["='My s'!$A$1:$B$2", "='My s'!$C$3", "='My data'!$A$1", "='My s'!$A:$B", "=0.18", '="x"', "=SUM('My s'!$A$1:$A$3)*2", null, null, null, null]);
    const b = setName(setName(make(), { name: "Alpha", formula: "=1" }), { name: "RATE", formula: "=0.3" });
    expect(b.names!.map((x) => x.name)).toEqual(["Alpha", "Cities", "RATE", "Sales", "Ürün"]);
    expect(names.reduce((bk, x) => removeName(bk, x.name), make()).names).toBeUndefined();
  });

  it("work in rules", () => {
    const known = nameSet(names);
    const entry = { ...entryDraft(undefined, 0, 0), a: "=Cities" };
    expect(entryRule(entry)).toBe("formula");
    const rule = entryRule(entry, undefined, known);
    const b = make();
    b.sheets[0]!.validations = [{ ...(rule as object), type: "list", formulas: ["=Cities"], ranges: [{ top: 0, left: 1, bottom: 5, right: 1 }] }];
    expect(listItems(b, new Calculator(b), 0, 0, 1)).toEqual(["Rome", "Oslo", "Izmir"]);
    const cond = ruleOf({ range: "A1:A3", condition: "greaterThan", a: "=MAX(Sales)*Rate", b: "", look: "red" }, undefined, known);
    expect(cond).toMatchObject({ formulas: ["=MAX(Sales)*Rate"] });
    if (typeof cond === "string") return;
    b.sheets[0]!.conditional = [cond];
    // XLS files have no names, so their rules get what they stand for.
    expect([ruledSheets(b, new Calculator(b), true), ruledSheets(b, new Calculator(b))].map((s) => s[0]!.conditional![0]!.formulas)).toEqual([["=MAX(S!$A$1:$A$3)*0.2"], ["=MAX(Sales)*Rate"]]);
    for (const [bytes, reader] of [[saveXlsx(b), readXlsx], [saveOds(b), readOds]] as const) {
      const got = reader(bytes, read);
      const again = bookFromSheets(got.sheets, got.names).sheets[0]!;
      expect([again.conditional?.[0]?.formulas, again.validations?.[0]?.formulas]).toEqual([["=MAX(Sales)*Rate"], ["=Cities"]]);
    }
  });

  it("are the same after saving and reading", () => {
    const b = make(["=SUM(Sales)*Rate", "=Ürün"], { names: [...names, { name: "Best", formula: "=MAXIFS(S!$A$1:$A$3,S!$A$1:$A$3,\"<4\")" }, { name: "Gone", formula: "=#REF!" }] });
    for (const [bytes, reader] of [[saveXlsx(b), readXlsx], [saveOds(b), readOds]] as const) {
      const got = reader(bytes, read);
      const again = bookFromSheets(got.sheets, got.names);
      expect(again.names).toEqual(b.names!.slice(0, 5));
      expect(again.sheets[0]!.cells.map((r) => r[1])).toEqual(["=SUM(Sales)*Rate", "=Ürün", ""]);
      expect(results(again)).toEqual(["1.4", "7", ""]);
      // Without the option they are replaced, as for the converters.
      expect(reader(bytes, { formulas: true }).sheets[0]!.formulas![0]![1]).toBe("=SUM(S!$A$1:$A$3)*0.2");
      expect(reader(bytes, { formulas: true }).names).toBeUndefined();
    }
    const parts = unzipSync(saveOds(b));
    expect(strFromU8(parts["content.xml"]!)).toContain('<table:named-range table:name="Sales" table:base-cell-address="$S.$A$1" table:cell-range-address="$S.$A$1:.$A$3"/>');
  });

  it("are replaced as before when they can't be kept", () => {
    const files = unzipSync(saveXlsx(make(["=Sales+Next+Twice+Own+Hid", "=Sales", "=Out"])));
    const more = '<definedName name="Next">S!B1</definedName><definedName name="Twice">Rate*2</definedName><definedName name="Own" localSheetId="0">S!$A$2</definedName><definedName name="Own">S!$A$3</definedName><definedName name="Hid" hidden="1">5</definedName><definedName name="Out">\'[1]Far\'!$A$1</definedName></definedNames>';
    files["xl/workbook.xml"] = strToU8(strFromU8(files["xl/workbook.xml"]!).replace("</definedNames>", more));
    const got = readXlsx(zipSync(files), read);
    expect(got.names).toEqual(names);
    expect(got.sheets[0]!.formulas![0]![1]).toBe("=Sales+S!C1+(Rate*2)+S!$A$2+5");
  });
});
