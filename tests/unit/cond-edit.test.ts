import { describe, expect, it } from "vitest";
import type { CondRule } from "../../tools/office/conditional";
import { COND_LOOKS, CONDITIONS, draftOf, parseRanges, rangesText, ruleOf, setRules, valueFormula, valuesOf, wantsLook, type CondDraft, moveRule } from "../../tools/office/sheet/cond-edit";
import { Conditional } from "../../tools/office/sheet/conditional";
import { bookFromSheets, Calculator } from "../../tools/office/sheet/model";

const draft = (d: Partial<CondDraft>): CondDraft => ({ range: "A1:A9", condition: "greaterThan", a: "5", b: "", look: "red", ...d });

describe("conditional formatting rules in the panel", () => {
  it("reads ranges and values", () => {
    expect(rangesText(parseRanges("b5:a1, $C$3;D4")!)).toBe("A1:B5 C3 D4");
    for (const bad of ["", "A", "A0", "A1:B2:C3", "XFE1", "A1048577"]) expect(parseRanges(bad)).toBeNull();
    expect(["5", "2,5", "2024-03-01", "true", 'say "hi"', "=A1*2"].map(valueFormula)).toEqual(["=5", "=2.5", "=45352", "=TRUE", '="say ""hi"""', "=A1*2"]);
    for (const bad of [" ", "=", "=1+", "=some_name"]) expect(valueFormula(bad)).toBeNull();
  });

  it("gives every condition a rule that comes back to the same fields", () => {
    for (const condition of CONDITIONS) {
      const n = valuesOf(condition);
      const d = draft({ condition, a: condition === "formula" ? "=A1>B1" : n ? "3" : "", b: n === 2 ? "7" : "", look: Object.keys(wantsLook(condition))[1]! });
      const rule = ruleOf(d);
      expect(typeof rule, condition).toBe("object");
      expect(draftOf(rule as CondRule), condition).toEqual(d);
    }
  });

  it("gives rules that apply", () => {
    const rows = ["1", "5", "9", "apple", "", "5"].map((x) => [x]);
    const hits = (d: Partial<CondDraft>) => {
      const book = setRules(bookFromSheets([{ name: "S", rows }]), 0, [ruleOf(draft({ range: "A1:A6", ...d })) as CondRule]);
      const c = new Conditional(book, new Calculator(book), 0, () => 0);
      return rows.flatMap((_, r) => (c.at(r, 0) ? [r + 1] : []));
    };
    expect(hits({ condition: "between", a: "2", b: "8" })).toEqual([2, 6]);
    expect(hits({ condition: "contains", a: "PP" })).toEqual([4]);
    expect(hits({ condition: "notContains", a: "pp" })).toEqual([1, 2, 3, 5, 6]);
    expect(hits({ condition: "blank" })).toEqual([5]);
    expect(hits({ condition: "notBlank" })).toEqual([1, 2, 3, 4, 6]);
    expect(hits({ condition: "bottom", a: "1" })).toEqual([1]);
    expect(hits({ condition: "below" })).toEqual([1]);
    expect(hits({ condition: "formula", a: "ROW()=2" })).toEqual([2]);
    expect(hits({ condition: "scale", look: "redGreen" })).toEqual([1, 2, 3, 6]);
  });

  it("says what is wrong", () => {
    expect(ruleOf(draft({ range: "here" }))).toBe("range");
    expect(ruleOf(draft({ a: "" }))).toBe("value");
    expect(ruleOf(draft({ a: "=1+" }))).toBe("formula");
    expect(ruleOf(draft({ condition: "formula", a: "(" }))).toBe("formula");
    for (const a of ["0", "1.5", "x", "1001"]) expect(ruleOf(draft({ condition: "top", a }))).toBe("rank");
  });

  it("keeps a file's own look and settings until another look is chosen", () => {
    const ranges = [{ top: 0, left: 0, bottom: 8, right: 0 }];
    const rule: CondRule = { ranges, type: "cellIs", attrs: { operator: "lessThan" }, formulas: ["=0"], stop: true, look: { fill: "123456", italic: true } };
    const d = draftOf(rule)!;
    expect(d.look).toBe("own");
    expect(ruleOf({ ...d, a: "1" }, rule)).toEqual({ ...rule, formulas: ["=1"] });
    expect(ruleOf({ ...d, look: "green" }, rule)).toEqual({ ...rule, look: COND_LOOKS.green });
    // Same colours as one of the list, with other steps.
    const scale: CondRule = { ranges, type: "colorScale", attrs: {}, formulas: [], steps: [{ type: "num", val: "0" }, { type: "max" }], colors: ["FFFFFF", "F8696B"] };
    expect(ruleOf(draftOf(scale)!, scale)).toEqual(scale);
    expect(draftOf({ ranges, type: "iconSet", attrs: { iconSet: "3Arrows" }, formulas: [], steps: [] })).toBeNull();
  });

  it("changes the order of rules and whether they stop the next ones", () => {
    const [a, b, c] = ["1", "2", "3"].map((x) => ruleOf({ range: "A1", condition: "equal", a: x, b: "", look: "red" }) as CondRule);
    expect(moveRule([a!, b!, c!], 2, -1)).toEqual([a, c, b]);
    expect(moveRule([a!, b!, c!], 0, 1)).toEqual([b, a, c]);
    expect(moveRule([a!, b!], 0, -1)).toEqual([a, b]);
    expect(moveRule([a!, b!], 1, 1)).toEqual([a, b]);
    const stops = ruleOf({ ...draftOf(a!)!, stop: true }, a) as CondRule;
    expect(stops).toEqual({ ...a, stop: true });
    expect(draftOf(stops)!.stop).toBe(true);
    expect(ruleOf({ ...draftOf(stops)!, stop: undefined }, stops)).toEqual(a);
    // A scale has no field for it, and keeps what its file says.
    const bar = { ...(ruleOf({ range: "A1", condition: "bar", a: "", b: "", look: "blue", stop: true }) as CondRule) };
    expect(bar.stop).toBeUndefined();
    expect(ruleOf(draftOf({ ...bar, stop: true })!, { ...bar, stop: true })).toEqual({ ...bar, stop: true });
  });
});
