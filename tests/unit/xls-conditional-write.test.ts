import { describe, expect, it } from "vitest";
import type { CondRule } from "../../tools/office/conditional";
import { convertSheets } from "../../tools/office/sheet/convert";
import { ruleOf, type CondDraft } from "../../tools/office/sheet/cond-edit";
import { readXls, writeXls } from "../../tools/office/xls";
import { conditionalRecords, fitsXls } from "../../tools/office/xls-conditional-write";

const draft = (d: Partial<CondDraft>) => ruleOf({ range: "B2:B9 D4", condition: "greaterThan", a: "5", b: "9", look: "red", ...d }) as CondRule;
const save = (rules: CondRule[], more = {}) => readXls(writeXls([{ name: "S", rows: [["1"]], conditional: rules, ...more }], { types: true, header: false, styles: true }), { styles: true, conditional: true }).sheets[0]!;

describe("conditional formatting written to XLS files", () => {
  it.each<[string, Partial<CondDraft>]>([
    ["whole numbers", { a: "65535" }],
    ["other numbers", { condition: "lessThanOrEqual", a: "-1.25" }],
    ["text with quotes", { condition: "notEqual", a: 'şeker "x"' }],
    ["TRUE", { condition: "equal", a: "true" }],
    ["between", { condition: "notBetween", a: "0", b: "70000" }],
    ["containing text", { condition: "contains", a: 'a "b", c' }],
    ["not containing text", { condition: "notContains", a: "Ж" }],
    ["empty", { condition: "blank" }],
    ["not empty", { condition: "notBlank" }],
  ])("keeps rules on %s", (_, d) => {
    const rule = draft(d);
    expect(fitsXls(rule)).toBe(true);
    expect(save([rule]).conditional).toEqual([rule]);
  });

  it("keeps the other kinds with their formulas", () => {
    const ranges = [{ top: 1, left: 1, bottom: 8, right: 1 }];
    const rules: CondRule[] = [
      { ranges, type: "beginsWith", attrs: { operator: "beginsWith", text: "x" }, formulas: ['=LEFT(B2,LEN("x"))="x"'], stop: true },
      { ranges, type: "endsWith", attrs: { operator: "endsWith", text: "x" }, formulas: ['=RIGHT(B2,LEN("x"))="x"'], stop: true },
      { ranges, type: "containsErrors", attrs: {}, formulas: ["=ISERROR(B2)"] },
      { ranges, type: "notContainsErrors", attrs: {}, formulas: ["=NOT(ISERROR(B2))"] },
    ];
    // Three conditions to a block; the fourth starts another.
    expect(save(rules).conditional).toEqual(rules);
    expect(conditionalRecords(rules, () => 8).map(([type]) => type)).toEqual([0x01b0, 0x01b1, 0x01b1, 0x01b1, 0x01b0, 0x01b1]);
  });

  it("keeps looks, with colours of their own beside the cells'", () => {
    const look: CondRule["look"] = { bold: true, italic: true, underline: true, strike: true, color: "000000", fill: "123456", borderLeft: "thin ABCDEF", borderBottom: "double" };
    const back = save([{ ...draft({}), look }], { styles: [[{ fill: "654321" }]] });
    expect(back.conditional![0]!.look).toEqual(look);
    expect(back.styles![0]![0]).toEqual({ fill: "654321" });
    // Fonts, sizes and number formats aren't among what Excel 97 takes.
    expect(save([{ ...draft({}), look: { fill: "123456", numFmt: "0.00" } }]).conditional![0]!.look).toEqual({ fill: "123456" });
    expect(save([{ ...draft({}), look: undefined }]).conditional).toHaveLength(1);
  });

  it("leaves out what doesn't fit, alone", () => {
    const others = [{ a: "=A1" }, { condition: "formula", a: "=B2>1" }, { condition: "top", a: "3" }, { condition: "duplicate" }, { condition: "above" }, { condition: "scale" }, { condition: "bar" }, { condition: "icons" }, { range: "A70000" }, { range: "IW1" }] as Partial<CondDraft>[];
    expect(others.map((d) => fitsXls(draft(d)))).toEqual(others.map(() => false));
    expect(save([...others.map(draft), draft({})]).conditional).toEqual([draft({})]);
    expect(save([draft({ range: "A1:XFD1048576" })]).conditional![0]!.ranges).toEqual([{ top: 0, left: 0, bottom: 65_535, right: 255 }]);
    const many = { ...draft({}), ranges: Array.from({ length: 1027 }, (_, i) => ({ top: i * 2, left: 0, bottom: i * 2, right: 0 })) };
    expect(fitsXls(many)).toBe(false);
    expect(save([{ ...many, ranges: many.ranges.slice(1) }]).conditional![0]!.ranges).toHaveLength(1026);
  });

  it("is carried over by XLSX to XLS", () => {
    const made = convertSheets([{ name: "S", rows: [["1"]], conditional: [draft({}), draft({ condition: "bar" })] }], "xls", { formulas: false, formatting: true, header: false, freeze: false });
    expect(made.sheets[0]!.conditional).toEqual([draft({})]);
  });
});
