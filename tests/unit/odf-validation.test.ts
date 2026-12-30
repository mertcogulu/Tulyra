import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { NamedCells, rowsOfRules } from "../../tools/office/odf-validation";
import { readOds, writeOds } from "../../tools/office/ods";
import { convertSheets } from "../../tools/office/sheet/convert";
import type { Validation } from "../../tools/office/validation";
import { readXlsx, writeXlsx, type Sheet } from "../../tools/office/xlsx";

const box = (top: number, left: number, bottom = top, right = left) => ({ top, left, bottom, right });
const save = (sheet: Partial<Sheet>) => writeOds([{ name: "My sheet", rows: [["1", "", "x"], [], ["a"]], ...sheet }, { name: "L", rows: [["1"]] }], { types: true, header: false });
const back = (sheet: Partial<Sheet>) => readOds(save(sheet), { validations: true, merges: true, styles: true }).sheets[0]!;
const content = (condition: string, more = "", cell = "") => {
  const files = unzipSync(save({}));
  const xml = strFromU8(files["content.xml"]!)
    .replace("<office:spreadsheet>", `<office:spreadsheet><table:content-validations><table:content-validation table:name="v"${condition ? ` table:condition="${condition.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;")}"` : ""}${more}</table:content-validation></table:content-validations>`)
    .replace("<table:table-cell", `<table:table-cell table:content-validation-name="v"${cell}`);
  files["content.xml"] = strToU8(xml);
  return readOds(zipSync(files), { validations: true }).sheets[0]!.validations?.[0];
};

describe("rules for entries in ODS files", () => {
  it("are the same after saving and reading", () => {
    const rules: Validation[] = [
      { ranges: [box(0, 0, 1, 1), box(5, 3)], type: "list", formulas: ['="a,b & ""c"""'], noArrow: true, error: "No\nway", errorTitle: "Stop", prompt: "Pick <one>", promptTitle: "Hint" },
      { ranges: [box(0, 2)], type: "list", formulas: ["=L!$A$1:$A$9"], noBlank: true },
      { ranges: [box(2, 0)], type: "whole", operator: "notBetween", formulas: ["=1", "=SUM(B9,2)"], lenient: "warning" },
      { ranges: [box(3, 0, 1_048_575, 0)], type: "date", operator: "greaterThanOrEqual", formulas: ["=45000"], lenient: "off" },
      { ranges: [box(3, 1)], type: "textLength", operator: "between", formulas: ["=1", "=5"], lenient: "information" },
      { ranges: [box(3, 2)], type: "textLength", operator: "notEqual", formulas: ["=4"] },
      { ranges: [box(4, 1, 4, 16_383)], type: "custom", formulas: ["=AND(B5>1,B5<9)"], prompt: "x", noPrompt: true },
      { ranges: [box(7, 1)], type: "none", formulas: [], prompt: "Anything" },
      { ranges: [box(8, 1)], type: "decimal", operator: "lessThan", formulas: ["=-1.5"] },
      { ranges: [box(8, 2)], type: "time", operator: "equal", formulas: ["=0.5"] },
    ];
    const sheet = back({ validations: rules });
    expect(sheet.validations).toEqual(rules);
    expect(sheet.rows).toEqual([["1", "", "x"], ["", "", ""], ["a", "", ""]]);
    // A rule for a million rows is a few cells in the file.
    expect(strFromU8(unzipSync(save({ validations: rules }))["content.xml"]!).length).toBeLessThan(12_000);
  });

  it("leave formatting and merged cells as they are", () => {
    const sheet = back({ validations: [{ ranges: [box(0, 0, 4, 4)], type: "whole", operator: "equal", formulas: ["=1"] }], merges: [box(0, 0, 1, 1)], styles: [[], [], [undefined, { bold: true }]] });
    expect(sheet.merges).toEqual([box(0, 0, 1, 1)]);
    expect(sheet.styles).toEqual([[], [], [undefined, { bold: true }]]);
    expect(sheet.rows[0]).toEqual(["1", "", "x"]);
    // The cells a merged one covers have none of their own.
    const cells = sheet.validations![0]!.ranges.reduce((n, m) => n + (m.bottom - m.top + 1) * (m.right - m.left + 1), 0);
    expect(cells).toBe(22);
  });

  it("are read as other programs write them", () => {
    const end = ">";
    expect(content('of:cell-content-is-in-list("a";"b")', end)).toEqual({ ranges: [box(0, 0)], type: "list", formulas: ['="a,b"'], lenient: "off" });
    expect(content("of:cell-content-is-decimal-number() and cell-content()>=[.B2]*2", ` table:base-cell-address="L.A2">`)).toMatchObject({ type: "decimal", operator: "greaterThanOrEqual", formulas: ["=B1*2"] });
    expect(content("cell-content-is-between(1,5)", end)).toMatchObject({ type: "decimal", operator: "between", formulas: ["=1", "=5"] });
    expect(content("of:cell-content-is-date() and cell-content-is-not-between(1;5)", end)).toMatchObject({ type: "date", operator: "notBetween" });
    for (const bad of ["of:nonsense", 'of:cell-content-is-in-list("a,b";"c")', "of:cell-content-is-between(1)", "of:cell-content()", "of:cell-content-is-in-list()"]) expect(content(bad, end)).toBeUndefined();
    expect(content("", end)).toBeUndefined();
  });

  it("go between XLSX and ODS, and not into XLS", () => {
    const validations: Validation[] = [{ ranges: [box(0, 0, 3, 0)], type: "list", formulas: ["=L!$A$1:$A$2"] }];
    const options = { formulas: true, formatting: true, header: false, freeze: false };
    const sheets = [{ name: "S", rows: [["1"]], validations }, { name: "L", rows: [["1"], ["2"]] }];
    const ods = convertSheets(readXlsx(writeXlsx(sheets, { numbers: true, header: false }), { validations: true }).sheets, "ods", options);
    const read = readOds(writeOds(ods.sheets, { types: true, header: false }), { validations: true }).sheets;
    expect(convertSheets(read, "xlsx", options).sheets[0]!.validations).toEqual(validations);
    expect(convertSheets(read, "xls", options).sheets[0]).not.toHaveProperty("validations");
    // Too long for Excel.
    const long: Validation = { ranges: [box(0, 0)], type: "list", formulas: [`="${"x".repeat(256)}"`] };
    expect(readXlsx(writeXlsx([{ name: "S", rows: [["1"]], validations: [long] }], { numbers: true, header: false }), { validations: true }).sheets[0]).not.toHaveProperty("validations");
  });

  it("gather cells into ranges and part rows by their rules", () => {
    const cells = new NamedCells();
    cells.add("a", 0, 2, 1, 1);
    cells.add("a", 2, 1, 1, 1);
    cells.add("a", 4, 1, 1, 1);
    expect(cells.ranges("a")).toEqual([box(0, 1, 2, 1), box(4, 1)]);
    expect(rowsOfRules([])).toEqual([{ from: 0, rules: [] }]);
    // The first rule a cell has counts.
    expect(rowsOfRules([{ ranges: [box(1, 2, 1, 3)], name: "a" }, { ranges: [box(0, 0, 2, 5)], name: "b" }])).toEqual([
      { from: 0, rules: [{ left: 0, right: 5, name: "b" }] },
      { from: 1, rules: [{ left: 0, right: 1, name: "b" }, { left: 2, right: 3, name: "a" }, { left: 4, right: 5, name: "b" }] },
      { from: 2, rules: [{ left: 0, right: 5, name: "b" }] },
      { from: 3, rules: [] },
    ]);
  });
});
