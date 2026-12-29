import { describe, expect, it } from "vitest";
import type { StyleGrid } from "../../tools/office/cell-style";
import { readOds, writeOds } from "../../tools/office/ods";
import { readXls, writeXls } from "../../tools/office/xls";
import { readXlsx, writeXlsx, type Sheet } from "../../tools/office/xlsx";

const line = { borderBottom: "thin" };
const FORMATS: [string, (s: Sheet) => Sheet][] = [
  ["XLSX", (s) => readXlsx(writeXlsx([s], { numbers: true, header: false }), { styles: true }).sheets[0]!],
  ["ODS", (s) => readOds(writeOds([s], { types: true, header: false }), { styles: true }).sheets[0]!],
  ["XLS", (s) => readXls(writeXls([s], { types: true, header: false, styles: true }), { styles: true }).sheets[0]!],
];

describe.each(FORMATS)("formatted empty cells in %s", (_, again) => {
  it("are kept below and right of the data", () => {
    // A form: a label, and lines to fill in.
    const styles: StyleGrid = [[undefined, undefined, line], [], [line, line, { fill: "FFF2CC" }]];
    const back = again({ name: "S", rows: [["Name"]], styles });
    expect(back.rows).toEqual([["Name"]]);
    expect(back.styles).toEqual(styles);
    expect(again({ name: "S", rows: [], styles: [[], [undefined, line]] }).styles).toEqual([[], [undefined, line]]);
  });

  it("are kept no more than a little past it", () => {
    const styles: StyleGrid = Array.from({ length: 1500 }, () => [line]);
    styles[0] = Array.from({ length: 150 }, () => line);
    const back = again({ name: "S", rows: [["a"]], styles }).styles!;
    expect([back.length, back[0]!.length]).toEqual([1001, 101]);
  });
});
