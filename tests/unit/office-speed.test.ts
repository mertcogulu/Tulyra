import { describe, expect, it } from "vitest";
import { find, parseXml, textOf } from "@/tools/office/xml";
import { numberText } from "@/tools/office/xlsx";

describe("reading large office files", () => {
  it("writes numbers as before, without a locale", () => {
    const before = (n: number) => {
      const r = Number(n.toPrecision(15));
      return Math.abs(r) >= 1e-6 && Math.abs(r) < 1e21 ? r.toLocaleString("en-US", { useGrouping: false, maximumSignificantDigits: 15 }) : String(r);
    };
    let seed = 11;
    const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
    for (let i = 0; i < 4000; i++) {
      const n = (random() - 0.5) * 10 ** Math.floor(random() * 32 - 9);
      expect(numberText(String(n))).toBe(before(n));
    }
    expect(["0", "-0", "0.1", "1e-6", "1E+20", "0.30000000000000004", "123456789012345678", "x"].map(numberText)).toEqual(["0", "0", "0.1", "0.000001", "100000000000000000000", "0.3", "123456789012346000", "x"]);
  });

  it("finds the end of a style after Turkish capitals", () => {
    const root = parseXml(`<html><p>${"İ".repeat(30)}</p><STYLE>p{color:red}</Style><p>son</p></html>`, true);
    expect(textOf(find(root, "style")!)).toBe("p{color:red}");
    expect(root.children.map(textOf).join("")).toMatch(/son$/);
    const t = performance.now();
    parseXml("<style>a</style>".repeat(20000), true);
    expect(performance.now() - t).toBeLessThan(1500);
  });
});
