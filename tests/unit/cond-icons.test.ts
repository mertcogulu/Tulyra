import { describe, expect, it } from "vitest";
import type { CondRule } from "../../tools/office/conditional";
import { readOds, writeOds } from "../../tools/office/ods";
import { DEFAULT_PAGE } from "../../tools/office/page-setup";
import { COND_ICONS, draftOf, ruleOf } from "../../tools/office/sheet/cond-edit";
import { Conditional } from "../../tools/office/sheet/conditional";
import { ICON_SETS, iconShapes, iconSvg, knownIcons } from "../../tools/office/sheet/icons";
import { bookFromSheets, Calculator } from "../../tools/office/sheet/model";
import { sheetToPrintHtml } from "../../tools/office/sheet/print";
import { readXlsx, writeXlsx } from "../../tools/office/xlsx";

const ranges = [{ top: 0, left: 0, bottom: 5, right: 0 }];
const icons = (iconSet: string, steps: CondRule["steps"], more: Partial<CondRule> = {}): CondRule => ({ ranges, type: "iconSet", attrs: { iconSet }, formulas: [], steps, colors: [], ...more });
const nums = (...v: number[]): NonNullable<CondRule["steps"]> => v.map((n) => ({ type: "num", val: String(n) }));
const sheet = (rule: CondRule, values = ["0", "33", "67", "100", "text", ""]) => bookFromSheets([{ name: "S", rows: values.map((v) => [v]), conditional: [rule] }]);
const shown = (rule: CondRule) => {
  const book = sheet(rule);
  const c = new Conditional(book, new Calculator(book), 0, () => 0);
  return [0, 1, 2, 3, 4, 5].map((r) => c.at(r, 0)?.icon?.index ?? null);
};
const xlsx = (rule: CondRule) => readXlsx(writeXlsx([{ name: "S", rows: [["1"]], conditional: [rule] }], { numbers: true, header: false }), { styles: true, conditional: true }).sheets[0]!.conditional;

describe("icon sets", () => {
  it("gives the icon of the last step reached", () => {
    const percent = ruleOf({ range: "A1:A6", condition: "icons", a: "", b: "", look: "3Arrows" }) as CondRule;
    expect(shown(percent)).toEqual([0, 1, 2, 2, null, null]);
    expect(shown(icons("4Rating", nums(0, 33, 67, 100)))).toEqual([0, 1, 2, 3, null, null]);
    expect(shown(icons("3Arrows", [...nums(0, 33), { type: "num", val: "67", over: true }]))).toEqual([0, 1, 1, 2, null, null]);
    expect(shown(icons("3Arrows", nums(50, 60, 70)))).toEqual([0, 0, 1, 2, null, null]);
    expect(shown(icons("3Arrows", nums(0, 33, 67), { attrs: { iconSet: "3Arrows", reverse: "1" } }))).toEqual([2, 1, 0, 0, null, null]);
  });

  it("doesn't draw unknown sets or ones with other numbers of steps, nor writes them to XLSX", () => {
    for (const bad of [icons("3Smilies", nums(0, 1, 2)), icons("3Arrows", nums(0, 1, 2, 3)), icons("constructor", nums(0, 1, 2)), icons("5Arrows", [])]) {
      expect(shown(bad)).toEqual([null, null, null, null, null, null]);
      expect(xlsx(bad)).toBeUndefined();
      expect(draftOf(bad)).toBeNull();
    }
    const ods = readOds(writeOds([{ name: "S", rows: [["1"]], conditional: [icons("3Smilies", nums(0, 1, 2))] }], { types: true, header: false }), { conditional: true });
    expect(ods.sheets[0]!.conditional).toHaveLength(1);
  });

  it("keeps sets in XLSX files", () => {
    const rule = icons("5Quarters", [...nums(0, 1, 2, 3), { type: "formula", val: "=$B$1", over: true }], { hideValue: true, attrs: { iconSet: "5Quarters", reverse: "1" } });
    expect(xlsx(rule)).toEqual([rule]);
  });

  it("turns the panel's fields into rules and back", () => {
    for (const look of Object.keys(COND_ICONS)) {
      const draft = { range: "A1:A6", condition: "icons" as const, a: "", b: "", look };
      expect(draftOf(ruleOf(draft) as CondRule)).toEqual(draft);
    }
    const own = icons("3Arrows", nums(1, 2, 3), { attrs: { iconSet: "3Arrows", reverse: "1" }, hideValue: true });
    expect(draftOf(own)!.look).toBe("own");
    expect(ruleOf({ ...draftOf(own)!, range: "B2" }, own)).toEqual({ ...own, ranges: [{ top: 1, left: 1, bottom: 1, right: 1 }] });
  });

  it("draws every icon, each unlike the others of its set", () => {
    for (const [set, count] of Object.entries(ICON_SETS)) {
      expect(knownIcons(set, count)).toBe(true);
      const drawn = Array.from({ length: count }, (_, i) => iconSvg(set, i, ""));
      expect(new Set(drawn).size).toBe(count);
      expect(drawn.join("")).not.toMatch(/undefined|NaN/);
      expect(iconShapes(set, count)).toEqual([]);
    }
    expect(iconShapes("4Arrows", 1)[0]!.turn).toBe(135);
    expect(iconSvg("toString", 0, "")).toBe("");
  });

  it("prints icons", () => {
    const book = sheet(icons("3Arrows", nums(0, 33, 67), { hideValue: true }));
    const html = sheetToPrintHtml(book, new Calculator(book), 0, { top: 0, left: 0, bottom: 5, right: 0 }, { page: DEFAULT_PAGE, locale: "en", gridLines: false }).join("");
    expect(html.match(/<svg/g)).toHaveLength(4);
    expect(html).not.toContain("67");
  });
});
