import { describe, expect, it } from "vitest";
import { formatMoney, roundCents } from "@/tools/finance/finance";
import { solveQuadratic } from "@/tools/math/quadratic";
import { decimalExpansion, fraction } from "@/tools/math/rational";
import { roundTo } from "@/tools/office/sheet/formula";

describe("numbers that binary can't hold exactly", () => {
  it("round half a cent up at any size", () => {
    expect([1.005, 1099119.255, 311788543.405, 8843769.995, -1099119.255].map(roundCents)).toEqual([1.01, 1099119.26, 311788543.41, 8843770, -1099119.26]);
    expect([1.0049, 1099119.2549, 311788543.4049, 0].map(roundCents)).toEqual([1, 1099119.25, 311788543.4, 0]);
    expect(formatMoney(634505.75 * 1.18, "en")).toBe("748,716.79");
  });

  it("give a double root where there is one", () => {
    expect(solveQuadratic(1, -2.6, 1.69)).toEqual({ kind: "double", x: 1.3, discriminant: 0 });
    expect(solveQuadratic(9, 41.4, 47.61).kind).toBe("double");
    expect(solveQuadratic(1e-7, 2e-7, 1e-7)).toMatchObject({ kind: "double", x: -1 });
    expect(solveQuadratic(1, -2.6, 1.68).discriminant).toBe(0.04);
    expect(solveQuadratic(1, 1e200, 1).kind).toBe("two");
    expect(solveQuadratic(1e-300, 1, 1e300).kind).toBe("complex");
  });

  it("show a repeating part of exactly sixty digits", () => {
    expect(decimalExpansion(fraction(BigInt(1), BigInt(61))).repeat).toHaveLength(60);
    expect(decimalExpansion(fraction(BigInt(1), BigInt(97)))).toMatchObject({ repeat: "", truncated: true });
  });
});

describe("ROUND in spreadsheets", () => {
  it("gives whole numbers for places left of the point", () => {
    for (let d = 1; d < 8; d++) for (let n = 1; n < 3000; n++) expect(roundTo(n * 10 ** d + 1, -d, "round")).toBe(n * 10 ** d);
    expect([roundTo(1250, -2, "round"), roundTo(-1201, -2, "up"), roundTo(1099119.255, 2, "round"), roundTo(5, 400, "round")]).toEqual([1300, -1300, 1099119.26, 5]);
  });
});
