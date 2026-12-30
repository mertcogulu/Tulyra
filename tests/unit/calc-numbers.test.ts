import { describe, expect, it } from "vitest";
import { CalcError, evaluate } from "@/tools/math/calc";
import { cite, emptySource, initials, parsePeople, runsToText, type Source } from "@/tools/student/study";

describe("numbers in the scientific calculator", () => {
  const run = (s: string, group?: "." | " ", decimalComma = true) => {
    try {
      return evaluate(s, { angle: "deg", decimalComma, group, ans: 0 });
    } catch (e) {
      return (e as CalcError).code;
    }
  };
  it("may have thousands as the page's language writes them", () => {
    expect([run("1.234,50*2", "."), run("1.500+1", "."), run("1.234.567", "."), run("0.125*8", "."), run("12.5+1", ".")]).toEqual([2469, 1501, 1234567, 1, 13.5]);
    expect([run("1 234,5+1", " "), run("1.500*2", " "), run("1.234,5", " ")]).toEqual([1235.5, 3, 1234.5]);
    expect(run("max(1.500;2)", ".")).toBe(1500);
  });
  it("aren't multiplied when they stand side by side", () => {
    expect([run("1 234", "."), run("2 3", undefined, false), run("1.2.3", undefined, false), run("1,234.5", undefined, false)]).toEqual(["syntax", "syntax", "syntax", "syntax"]);
    expect([run("2(3)", ".", true), run("2pi", undefined, false), run("(2)3", undefined, false)]).toEqual([6, 2 * Math.PI, 6]);
  });
  it("are rounded by the digits they are written with", () => {
    expect([run("round(1.005,2)", undefined, false), run("round(-2.5)", undefined, false), run("round(2.675,2)", undefined, false), run("round(1e21,2)", undefined, false)]).toEqual([1.01, -3, 2.68, 1e21]);
  });
});

describe("citations", () => {
  const book = (over: Partial<Source>): Source => ({ ...emptySource("book"), title: "The Title", publisher: "Press", year: "2020", ...over });
  it("keep all initials", () => {
    expect([initials("J.R.R."), initials("J. R. R."), initials("Jean-Paul"), initials("ö.")]).toEqual(["J. R. R.", "J. R. R.", "J.-P.", "Ö."]);
    expect(runsToText(cite(book({ authors: parsePeople("J.R.R. Tolkien") }), "apa"))).toBe("Tolkien, J. R. R. (2020). The Title. Press.");
  });
  it("put the edition in its place", () => {
    expect(runsToText(cite(book({ edition: "3" }), "apa"))).toBe("The Title (3rd ed.). (2020). Press.");
    expect(runsToText(cite(book({ edition: "2nd ed.", organization: "WHO" }), "apa"))).toBe("WHO. (2020). The Title (2nd ed.). Press.");
    const mla = (edition: string) => runsToText(cite(book({ edition }), "mla"));
    expect([mla("11"), mla("22."), mla("Revised")]).toEqual(["The Title. 11th ed., Press, 2020.", "The Title. 22nd ed., Press, 2020.", "The Title. Revised ed., Press, 2020."]);
  });
});
