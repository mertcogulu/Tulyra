import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { pasteLook } from "../../tools/office/sheet/copy";
import { bookFromSheets, Calculator, insertDelete, renameSheet, xlsxSheets, type EditBook } from "../../tools/office/sheet/model";
import { allows, entryDraft, entryRule, listItems, setValidation, validationAt, type EntryDraft } from "../../tools/office/sheet/validate";
import type { Validation } from "../../tools/office/validation";
import { readXlsx, writeXlsx } from "../../tools/office/xlsx";

const box = (top: number, left: number, bottom = top, right = left) => ({ top, left, bottom, right });
const draft = (d: Partial<EntryDraft>): EntryDraft => ({ type: "list", operator: "between", a: "", b: "", lenient: false, error: "", prompt: "", ...d });
const book = (v: Partial<Validation>, cells: string[][] = []): EditBook => ({ sheets: [{ name: "S", cells, validations: [{ ranges: [box(0, 0, 9, 0)], type: "list", formulas: [], ...v }] }, { name: "L", cells: [["Red"], ["green"], [""], ["=1+1"]] }] });
const ok = (b: EditBook, raw: string, row = 0) => allows(b, 0, row, 0, raw);

describe("rules for entries in XLSX files", () => {
  const all: Validation[] = [
    { ranges: [box(0, 0, 4, 0), box(0, 2)], type: "list", formulas: ['="a,b & ""c"""'], noArrow: true, error: "No\nway", errorTitle: "Stop", prompt: "Pick <one>", promptTitle: "Hint" },
    { ranges: [box(0, 1)], type: "whole", operator: "between", formulas: ["=1", "=B9+1"], lenient: "warning", noBlank: true },
    { ranges: [box(1, 1)], type: "date", operator: "greaterThan", formulas: ["=45000"], lenient: "off" },
    { ranges: [box(2, 1)], type: "custom", formulas: ["=B3>L!$A$1"], prompt: "x", noPrompt: true },
    { ranges: [box(3, 1)], type: "none", formulas: [], prompt: "Anything" },
  ];
  const save = (validations: Validation[]) => writeXlsx([{ name: "S", rows: [["1"]], validations, merges: [box(6, 0, 6, 1)], conditional: [{ ranges: [box(0, 0)], type: "expression", attrs: {}, formulas: ["=A1"], look: { bold: true } }] }, { name: "L", rows: [["1"]] }], { numbers: true, header: false });

  it("are the same after saving and reading", () => {
    const data = save(all);
    expect(readXlsx(data, { validations: true }).sheets[0]!.validations).toEqual(all);
    expect(readXlsx(data).sheets[0]).not.toHaveProperty("validations");
    // The parts of a sheet have a fixed order in the file.
    const xml = strFromU8(unzipSync(data)["xl/worksheets/sheet1.xml"]!);
    const at = ["<mergeCells", "<conditionalFormatting", "<dataValidations"].map((t) => xml.indexOf(t));
    expect(at).toEqual([...at].sort((a, b) => a - b));
    expect(at[0]).toBeGreaterThan(0);
  });

  it("are read from the part Excel 2010 added, and damaged ones left out", () => {
    const files = unzipSync(save([]));
    const path = "xl/worksheets/sheet1.xml";
    const extra = `<dataValidations><dataValidation type="list" sqref="nonsense"><formula1>1</formula1></dataValidation><dataValidation type="whole" sqref="A1"><formula1>1</formula1></dataValidation><dataValidation type="odd" sqref="A1"/></dataValidations><extLst><ext><x14:dataValidations xmlns:x14="a" xmlns:xm="b"><x14:dataValidation type="list" allowBlank="1" showErrorMessage="1"><x14:formula1><xm:f>L!$A$1:$A$4</xm:f></x14:formula1><xm:sqref>D1:D5</xm:sqref></x14:dataValidation></x14:dataValidations></ext></extLst>`;
    files[path] = strToU8(strFromU8(files[path]!).replace("</worksheet>", `${extra}</worksheet>`));
    expect(readXlsx(zipSync(files), { validations: true }).sheets[0]!.validations).toEqual([{ ranges: [box(0, 3, 4, 3)], type: "list", formulas: ["=L!$A$1:$A$4"] }]);
  });

  it("go through the editor's book, without those it can't read", () => {
    const b = bookFromSheets([{ name: "S", rows: [["1"]], validations: [...all, { ranges: [box(0, 5)], type: "list", formulas: ["=[1]Sheet!A1"] }] }, { name: "L", rows: [["1"]] }]);
    expect(b.sheets[0]!.validations).toEqual(all);
    expect(xlsxSheets(b, new Calculator(b)).sheets[0]!.validations).toEqual(all);
    expect(renameSheet(b, 1, "New").sheets[0]!.validations![3]!.formulas).toEqual(["=B3>New!$A$1"]);
    const moved = insertDelete(b, 0, "row", 0, 2).sheets[0]!.validations!;
    expect(moved[0]!.ranges).toEqual([box(2, 0, 6, 0), box(2, 2)]);
    expect(moved[1]!.formulas).toEqual(["=1", "=B11+1"]);
  });
});

describe("what rules allow", () => {
  it("lists typed and in cells", () => {
    const typed = book({ formulas: ['="Yes, No,,5"'] });
    expect(listItems(typed, new Calculator(typed), 0, 3, 0)).toEqual(["Yes", "No", "5"]);
    expect([ok(typed, "Yes"), ok(typed, "yes"), ok(typed, "5"), ok(typed, "")]).toEqual([true, false, true, true]);
    const cells = book({ formulas: ["=L!$A:$A"] });
    expect(listItems(cells, new Calculator(cells), 0, 0, 0)).toEqual(["Red", "green", "2"]);
    expect([ok(cells, "RED"), ok(cells, "2"), ok(cells, "blue")]).toEqual([true, true, false]);
    // Worked out by a function: not known here, so nothing is refused.
    const other = book({ formulas: ["=UNIQUE(L!A1:A3)"] });
    expect(listItems(other, new Calculator(other), 0, 0, 0)).toBeNull();
    expect(ok(other, "x")).toBe(true);
    const found = book({ formulas: ['=OFFSET(INDIRECT("L!A1"),0,0,COUNTA(L!$A:$A)-1)'] });
    expect(listItems(found, new Calculator(found), 0, 0, 0)).toEqual(["Red", "green"]);
    expect(ok(found, "2")).toBe(false);
  });

  it("limits, dates, lengths and formulas", () => {
    const whole = book({ type: "whole", operator: "between", formulas: ["=1", "=10"] });
    expect(["1", "10", "11", "2.5", "x", "=2+3"].map((x) => ok(whole, x))).toEqual([true, true, false, false, false, true]);
    expect(allows(whole, 0, 0, 1, "x")).toBe(true);
    const day = book({ type: "date", operator: "greaterThanOrEqual", formulas: ["=45292"] });
    expect([ok(day, "2024-01-01"), ok(day, "2023-12-31")]).toEqual([true, false]);
    const short = book({ type: "textLength", operator: "lessThan", formulas: ["=4"] });
    expect([ok(short, "abc"), ok(short, "abcd"), ok(short, "123")]).toEqual([true, false, true]);
    // The formula looks at the cell with its new contents, and moves with the row.
    const once = book({ type: "custom", formulas: ["=COUNTIF($A$1:$A$10,A1)=1"] }, [["a"], ["b"]]);
    expect([ok(once, "c", 2), ok(once, "a", 2), ok(once, "a", 0)]).toEqual([true, false, true]);
    const broken = book({ type: "decimal", operator: "equal", formulas: ["=1/0"] });
    expect(ok(broken, "3")).toBe(true);
  });
});

describe("the entries panel", () => {
  it("makes rules and shows them again", () => {
    const list = entryRule(draft({ a: "a; b ,c", error: " No ", lenient: true })) as Validation;
    expect(list).toEqual({ type: "list", formulas: ['="a,b,c"'], error: "No", lenient: "warning" });
    expect(entryDraft({ ...list, ranges: [box(0, 0)] }, 0, 0)).toEqual(draft({ a: "a, b, c", error: "No", lenient: true }));
    const day = entryRule(draft({ type: "date", a: "2026-01-31", b: "2026-02-28" })) as Validation;
    expect(day.formulas).toEqual(["=46053", "=46081"]);
    expect(entryDraft({ ...day, ranges: [box(0, 0)] }, 0, 0)).toMatchObject({ a: "2026-01-31", b: "2026-02-28" });
    const time = entryRule(draft({ type: "time", operator: "lessThan", a: "18:30:00" })) as Validation;
    expect(entryDraft({ ...time, ranges: [box(0, 0)] }, 0, 0).a).toBe("18:30:00");
    expect(entryRule(draft({ type: "custom", a: "A1>2" }))).toMatchObject({ formulas: ["=A1>2"] });
  });
  it("says what is wrong", () => {
    expect(entryRule(draft({ a: " , " }))).toBe("list");
    expect(entryRule(draft({ a: "x".repeat(256) }))).toBe("long");
    expect(entryRule(draft({ a: "=A1:" }))).toBe("formula");
    expect(entryRule(draft({ type: "whole", a: "1" }))).toBe("value");
    expect(entryRule(draft({ type: "whole", a: "1", b: "x" }))).toBe("value");
    expect(entryRule(draft({ type: "custom" }))).toBe("formula");
  });
  it("sets and removes a rule for some of the cells", () => {
    const b = book({ type: "custom", formulas: ["=A1>1"] });
    const next = setValidation(b, 0, box(0, 0, 1, 0), { type: "whole", operator: "equal", formulas: ["=1"] });
    expect(next.sheets[0]!.validations).toEqual([
      { ranges: [box(2, 0, 9, 0)], type: "custom", formulas: ["=A3>1"] },
      { ranges: [box(0, 0, 1, 0)], type: "whole", operator: "equal", formulas: ["=1"] },
    ]);
    expect(setValidation(b, 0, box(0, 0, 20, 5), null).sheets[0]).not.toHaveProperty("validations");
  });
  it("goes along with copied cells", () => {
    const b = book({ formulas: ['="a"'] });
    const next = pasteLook(b, 0, { sheet: b.sheets[0]!, box: box(0, 0) }, box(0, 3, 1, 3));
    expect(validationAt(next.sheets[0], 1, 3)).toBe(validationAt(next.sheets[0], 0, 0));
    expect(validationAt(pasteLook(b, 0, { sheet: b.sheets[0]!, box: box(0, 5) }, box(0, 0)).sheets[0], 0, 0)).toBeUndefined();
  });
});
