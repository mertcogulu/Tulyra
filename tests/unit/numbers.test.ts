import { describe, expect, it } from "vitest";
import { filterRows, sortRows } from "@/tools/data/csv-ops";
import { profileTable } from "@/tools/data/inspect";
import { detectDelimiter } from "@/tools/data/csv";
import { columnNumbers, commaNumbers, numberStyle, plainNumbers, toNumber } from "@/tools/data/numbers";
import { pivot } from "@/tools/data/pivot";

const TR = [
  ["İzmir", "1.500", "2.000"],
  ["Ankara", "1.234,56", "3.500"],
  ["İzmir", "250,00", "750"],
];

describe("numbers in tables", () => {
  it("tells the decimal mark from numbers with one reading", () => {
    const style = (...cells: string[]) => numberStyle(cells);
    for (const s of ["1,5", "250,00", "1.234,56", "1.234.567", "0,125", "1500,125", ",5", "₺12,50", "3,14159"]) expect(style("1.500", s), s).toBe("comma");
    for (const s of ["1.5", "250.00", "1,234.56", "1,234,567", "0.125", "1500.125", ".5", "$12.50", "3.14159"]) expect(style("1,500", s), s).toBe("dot");
    expect(style("1.500", "1,500", "7", "", "abc", "30.12.2026", "10.0.0.1", "1,2,3", "12.30-14.00")).toBe("unknown");
    expect(style("1.5", "2,5")).toBe("mixed");
  });

  it("reads a column in its own style, and an unclear one in the table's", () => {
    const read = columnNumbers(TR);
    expect(TR.map((r) => read(1)(r[1]!))).toEqual([1500, 1234.56, 250]);
    expect(TR.map((r) => read(2)(r[2]!))).toEqual([2000, 3500, 750]);
    const en = columnNumbers([["1,500", "2,000"], ["12.5", "3,500"]]);
    expect([en(0)("1,500"), en(0)("12.5"), en(1)("2,000")]).toEqual([1500, 12.5, 2000]);
    expect([toNumber("1.500"), toNumber("1,500"), toNumber("1.500", "comma"), toNumber("1,500", "comma"), toNumber("1,500", "dot")]).toEqual([1.5, 1500, 1500, 1.5, 1500]);
  });

  it("reads money, minus signs and percentages, but not other text", () => {
    expect(["₺1.250,50", "1.250,50 TL", "-₺5", "\u22125", "12 %", "€ 3"].map((s) => toNumber(s))).toEqual([1250.5, 1250.5, -5, -5, 12, 3]);
    expect(["TL", "5 kg", "A5", "1.2.3", "12:30", "TRY5TRY5"].map((s) => toNumber(s))).toEqual([null, null, null, null, null, null]);
  });

  it("sums, filters and sorts Turkish amounts", () => {
    const p = pivot(TR, { rows: [0], column: null, value: 1, aggregate: "sum" });
    expect([p.rowKeys.flat(), p.rowTotals]).toEqual([["Ankara", "İzmir"], [1234.56, 1750]]);
    const f = filterRows({ header: null, body: TR }, { column: 1, op: "gt", value: "1.300", caseSensitive: false });
    expect(f.ok && f.table.body.map((r) => r[1])).toEqual(["1.500"]);
    expect(sortRows({ header: null, body: TR }, [{ column: 1, order: "asc", type: "auto" }], "tr").body.map((r) => r[1])).toEqual(["250,00", "1.234,56", "1.500"]);
    expect(profileTable(["Şehir", "Tutar", "Adet"], TR).map((c) => c.numeric?.sum)).toEqual([undefined, 2984.56, 6250]);
  });

  it("writes plain numbers for a workbook, and leaves codes, dates and other styles", () => {
    expect(plainNumbers([["Tutar", "Tarih", "Kod"], ["1.234,50", "30.12.2026", "007,5"], ["-1.500", "31.12.2026", "8,5 cm"]])).toEqual([["Tutar", "Tarih", "Kod"], ["1234.50", "30.12.2026", "007,5"], ["-1500", "31.12.2026", "8,5 cm"]]);
    expect(plainNumbers([["1,234.50", "1.5"], ["1,500", "2"], ["0,500", "x"]])).toEqual([["1,234.50", "1.5"], ["1,500", "2"], ["0,500", "x"]]);
    expect(plainNumbers([["1,234.50", "1.5"], ["1,500", "2"]])).toEqual([["1234.50", "1.5"], ["1500", "2"]]);
    expect(plainNumbers([["1.5", "x"], ["2,5", "y"]])).toEqual([["1.5", "x"], ["2,5", "y"]]);
  });

  it("writes decimal commas back, and tells them from commas between columns", () => {
    expect(commaNumbers([["1234.50", "-0.5", "1.5e3", "7", "1.2.3", "007.5", "2026-12-30", "a.b"]])).toEqual([["1234,50", "-0,5", "1,5e3", "7", "1.2.3", "007.5", "2026-12-30", "a.b"]]);
    expect(["1,5;2,5\n3,5;4", "1,5;2,5;3,5\n1,0;2,0;3,0", "1,2\n3,4", "a;1,5\nb;2,5", "a,1;5\nb,2;5", "1,5\t2,5"].map(detectDelimiter)).toEqual([";", ";", ",", ";", ",", "\t"]);
  });

  it("stays fast in a long table with many columns", () => {
    const rows = Array.from({ length: 20000 }, (_, i) => Array.from({ length: 20 }, (_, c) => (c ? "1.500" : `x${i}`)));
    const start = performance.now();
    const read = columnNumbers(rows);
    for (let c = 0; c < 20; c++) read(c)("1.500");
    expect(performance.now() - start).toBeLessThan(2000);
  });
});
