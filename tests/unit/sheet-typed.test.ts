import { describe, expect, it } from "vitest";
import { literalCell } from "@/tools/office/sheet/model";
import { typedBlock, typedFields, typedText } from "@/tools/office/sheet/typed";

describe("typing into cells in the page's language", () => {
  it("reads numbers", () => {
    const tr = (s: string, before?: string) => typedText(s, "tr", before);
    expect(["12,5", "-0,25", "1.234,50", "1.500", "1.234.567", "12.5", "7"].map((s) => tr(s))).toEqual(["12.5", "-0.25", "1234.50", "1500", "1234567", "12.5", "7"]);
    expect([tr("1.235", "1.234"), tr("1.235", "abc"), tr("1.235", "7")]).toEqual(["1.235", "1235", "1235"]);
    expect([typedText("1.500", "ru"), typedText("1 500,5", "ru"), typedText("12,5", "ru")]).toEqual(["1.500", "1500.5", "12.5"]);
    expect(["1,234.5", "1,234", "12,5", "1.5"].map((s) => typedText(s, "en"))).toEqual(["1234.5", "1234", "12,5", "1.5"]);
  });

  it("reads dates, and leaves what only looks like one", () => {
    expect(["30.12.2026", "1/2/2026", "30.12.2026 09:05", "2026.12.30"].map((s) => typedText(s, "tr"))).toEqual(["2026-12-30", "2026-02-01", "2026-12-30 09:05", "2026-12-30"]);
    expect(["12/30/2026", "1/2/2026", "30/12/2026"].map((s) => typedText(s, "en"))).toEqual(["2026-12-30", "2026-01-02", "2026-12-30"]);
    expect(literalCell(typedText("30.12.2026 12:00", "tr"))).toBe(46386.5);
    for (const s of ["2026-12-30", "31.02.2026", "1.2.3", "10.0.0.1", "30.12.1850", "0532 123 45 67", "007,5", "5 kg", "=SUM(1,5)", "'12,5", "Ankara, 5", ""]) expect(typedText(s, "tr"), s).toBe(s);
  });

  it("reads the fields of rules and filters, but not those left as they were", () => {
    expect(typedFields({ a: " 12,5 ", b: "30.12.2026" }, { a: "", b: "" }, "tr")).toEqual({ a: "12.5", b: "2026-12-30" });
    expect(typedFields({ a: "1.500", b: "1.501" }, { a: "1.500", b: "1.500" }, "tr")).toEqual({ a: "1.500", b: "1.501" });
  });

  it("reads a pasted block by its columns, with or without titles", () => {
    expect(typedBlock([["Tarih", "Tutar", "Not"], ["30.12.2026", "1.500", "1.2.3"], ["1.1.2027", "12,50", ""], ["", "", "x"]], "tr")).toEqual([["Tarih", "Tutar", "Not"], ["2026-12-30", "1500", "1.2.3"], ["2027-01-01", "12.50", ""], ["", "", "x"]]);
    expect(typedBlock([["03/04/2026", "1,500"], ["30/04/2026", "2.5"]], "en")).toEqual([["2026-04-03", "1500"], ["2026-04-30", "2.5"]]);
    expect(typedBlock([["30.12.2026"], ["later"], ["1.1.2027"]], "tr")).toEqual([["30.12.2026"], ["later"], ["1.1.2027"]]);
    expect(typedBlock([], "tr")).toEqual([]);
  });
});
