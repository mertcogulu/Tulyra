import { describe, expect, it } from "vitest";
import { convertSheets } from "../../tools/office/sheet/convert";
import type { Validation } from "../../tools/office/validation";
import { readXls, writeXls } from "../../tools/office/xls";
import { validationFitsXls, validationRecords, XlsValidations } from "../../tools/office/xls-validation";
import type { Sheet } from "../../tools/office/xlsx";

const at = (top: number, left: number, bottom = top, right = left) => ({ top, left, bottom, right });
const save = (sheets: Sheet[]) => writeXls(sheets, { types: true, header: false, styles: true });
const through = (validations: Validation[], name = "S") => readXls(save([{ name, rows: [["1", "2"], ["3", "4"]], validations }]), { validations: true }).sheets[0]!.validations;

describe("rules for entries in XLS files", () => {
  it("come back as they were", () => {
    const rules: Validation[] = [
      { ranges: [at(0, 0, 9, 0)], type: "list", formulas: ['="yes,no,çok ""iyi"""'], errorTitle: "Hata", error: "Şu ikisinden biri", promptTitle: "İpucu", prompt: "Seçin\nyes" },
      { ranges: [at(4, 2, 9, 3)], type: "list", formulas: ["=$A$1:$A$3"], noArrow: true, noBlank: true },
      { ranges: [at(4, 4, 9, 4)], type: "list", formulas: ["=A1:B$7"] },
      { ranges: [at(3, 5), at(1, 6, 2, 7)], type: "whole", operator: "between", formulas: ["=1", "=$B2+1"], lenient: "warning" },
      { ranges: [at(5, 5)], type: "decimal", operator: "notBetween", formulas: ["=-1.5", "=70000"], lenient: "information" },
      { ranges: [at(6, 5)], type: "date", operator: "greaterThan", formulas: ["=TODAY()"], lenient: "off" },
      { ranges: [at(7, 5)], type: "time", operator: "lessThanOrEqual", formulas: ["=0.5"] },
      { ranges: [at(8, 5)], type: "textLength", operator: "equal", formulas: ["=LEN(E9)"] },
      { ranges: [at(9, 5, 20, 5)], type: "custom", formulas: ["=COUNTIF(F:F,F10)=1"] },
      { ranges: [at(0, 200, 65535, 200)], type: "none", formulas: [], prompt: "Only a hint", noPrompt: true },
    ];
    expect(through(rules)).toEqual(rules);
  });

  it("keeps every comparison", () => {
    const rules = (["equal", "notEqual", "greaterThan", "lessThan", "greaterThanOrEqual", "lessThanOrEqual"] as const).map((operator, i): Validation => ({ ranges: [at(i, 0)], type: "whole", operator, formulas: ["=3"] }));
    expect(through(rules)).toEqual(rules);
  });

  it("leaves out what the format can't hold, and cuts long texts", () => {
    const list = (formula: string): Validation => ({ ranges: [at(0, 0)], type: "list", formulas: [formula] });
    for (const f of ["=Other!$A$1:$A$3", "=IFERROR(A1,1)", "=A65537", "=1+", "=Rate"]) expect(validationFitsXls(list(f), "S"), f).toBe(false);
    expect(validationFitsXls({ ...list("=$B$1"), ranges: [at(70_000, 0)] }, "S")).toBe(false);
    expect(validationFitsXls({ ...list("=$B$1"), ranges: Array.from({ length: 433 }, (_, i) => at(i * 2, 0)) }, "S")).toBe(false);
    // Its own sheet needs no name.
    expect(through([list("=S!$B$1:$B$2")])![0]!.formulas).toEqual(["=$B$1:$B$2"]);
    const long = through([{ ...list("=$B$1"), ranges: [at(0, 0, 100_000, 300)], errorTitle: "t".repeat(40), error: "e".repeat(255), prompt: "p".repeat(255) }])![0]!;
    expect([long.errorTitle!.length, long.error!.length, long.prompt!.length, long.ranges]).toEqual([32, 225, 255, [at(0, 0, 65_535, 255)]]);
    expect(validationRecords([list("=Other!A1")], "S")).toEqual([]);
  });

  it("follow the first cell when ranges past the sheet's end go", () => {
    const rule: Validation = { ranges: [at(5, 0), at(2, 300)], type: "custom", formulas: ["=A3>0"] };
    expect(through([rule])).toEqual([{ ...rule, ranges: [at(5, 0)], formulas: ["=A6>0"] }]);
  });

  it("are read only when asked for, and kept by the converter within their sheet", () => {
    const sheets: Sheet[] = [
      { name: "A/B", rows: [["1"]], validations: [{ ranges: [at(0, 0)], type: "list", formulas: ["='A/B'!$C$1:$C$2"] }, { ranges: [at(1, 0)], type: "list", formulas: ["=T!$A$1"] }] },
      { name: "T", rows: [["1"]] },
    ];
    const out = convertSheets(sheets, "xls", { formulas: true, formatting: true, header: false, freeze: false });
    const file = save(out.sheets);
    expect(readXls(file).sheets[0]!.validations).toBeUndefined();
    expect(readXls(file, { validations: true }).sheets.map((s) => s.validations)).toEqual([[{ ranges: [at(0, 0)], type: "list", formulas: ["=$C$1:$C$2"] }], undefined]);
  });

  it("skip damaged records", () => {
    const [, [, good]] = validationRecords([{ ranges: [at(0, 0)], type: "list", formulas: ['="a,b"'], error: "x" }], "S") as [unknown, [number, Uint8Array]];
    const read = (d: Uint8Array) => {
      const v = new XlsValidations({
        text: (x, o) => ({ text: "x", end: o + 3 + (x[o]! | (x[o + 1]! << 8)) * 2 }),
        formula: () => '="a\0b"',
        date1904: false,
      });
      v.add(d);
      return v.list();
    };
    expect(read(good)![0]!.formulas).toEqual(['="a,b"']);
    for (let n = 0; n < good.length; n++) expect(read(good.slice(0, n)), String(n)).toBeUndefined();
    for (const [i, b] of [[0, 0x0f], [4, 0xff], [5, 0xff]] as const) {
      const bad = good.slice();
      bad[i] = b;
      expect(read(bad)).toBeUndefined();
    }
  });
});
