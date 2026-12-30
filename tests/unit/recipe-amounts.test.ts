import { describe, expect, it } from "vitest";
import { niceAmount, scaleRecipe } from "@/tools/finance/daily";

describe("small amounts in scaled recipes", () => {
  it("uses a fraction only when it is close to the amount", () => {
    expect([0.1, 0.02, 0.004, 0.125, 0.13, 0.33, 0.35, 1.26, 2.01, 0.99].map((x) => niceAmount(x))).toEqual(["0.1", "0.02", "0.004", "⅛", "⅛", "⅓", "⅓", "1¼", "2", "1"]);
    expect(scaleRecipe("0,2 kg un", 4, 2, ",")).toEqual(["0,1 kg un"]);
  });

  it("never changes an amount by more than a few percent", () => {
    const value = (t: string) => Number(t.replace(/[⅛¼⅓½⅔¾]$/, "") || 0) + ({ "⅛": 1 / 8, "¼": 1 / 4, "⅓": 1 / 3, "½": 1 / 2, "⅔": 2 / 3, "¾": 3 / 4 }[t.slice(-1)] ?? 0);
    for (let x = 0.001; x < 30; x += 0.0037) expect(Math.abs(value(niceAmount(x)) - x) / x).toBeLessThan(0.065);
  });
});
