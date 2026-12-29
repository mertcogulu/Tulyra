import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import type { StyleGrid } from "../../tools/office/cell-style";
import { readOds, writeOds } from "../../tools/office/ods";
import { DEFAULT_PAGE } from "../../tools/office/page-setup";
import { fromExcelRotation, fromOdfAngle, rotatedBox, tidyRotation, toExcelRotation } from "../../tools/office/rotation";
import { Calculator, type EditBook } from "../../tools/office/sheet/model";
import { printArea, sheetToPrintHtml } from "../../tools/office/sheet/print";
import { readXls, writeXls } from "../../tools/office/xls";
import { readXlsx, writeXlsx } from "../../tools/office/xlsx";

const rows = [["a", "b", "c"], ["d", "e", "f"]];
const styles: StyleGrid = [[{ rotate: 45 }, { rotate: -90, align: "center" }, { rotate: "stacked", valign: "top" }], [{ rotate: 90, wrap: true }, { rotate: -1 }]];
const o = { types: true, header: false };

describe("rotated text", () => {
  it("is counted as each program does", () => {
    for (const v of [1, 45, 90, -1, -45, -90, "stacked"] as const) expect(fromExcelRotation(toExcelRotation(v))).toBe(v);
    expect([toExcelRotation(-1), toExcelRotation(-90), toExcelRotation(undefined)]).toEqual([91, 180, 0]);
    expect([0, 181, 254].map(fromExcelRotation)).toEqual([undefined, undefined, undefined]);
    expect(["45", "315", "-90", "270deg", "100grad", "1.5707963rad", "450"].map(fromOdfAngle)).toEqual([45, -45, -90, -90, 90, 90, 90]);
    expect(["0", "180", "120", "x", ""].map(fromOdfAngle)).toEqual([undefined, undefined, undefined, undefined, undefined]);
    expect([tidyRotation(NaN), tidyRotation(200), tidyRotation(12.4)]).toEqual([undefined, undefined, 12]);
  });

  it("takes room by its angle", () => {
    expect(rotatedBox("abc", 100, 20, 14, 90)).toEqual({ width: 20, height: 100, w: 100, h: 20 });
    expect(rotatedBox("abc\nd", 100, 20, 14, -90)).toMatchObject({ width: 40, height: 100 });
    expect(rotatedBox("abc", 100, 20, 14, 45)).toMatchObject({ width: 85, height: 85 });
    expect(rotatedBox("abc", 100, 20, 10, "stacked")).toMatchObject({ width: 20, height: 36 });
  });

  it("is the same after saving and reading", () => {
    const xlsx = writeXlsx([{ name: "S", rows, styles }], { numbers: true, header: false });
    expect(strFromU8(unzipSync(xlsx)["xl/styles.xml"]!)).toContain('<alignment horizontal="center" textRotation="180"/>');
    expect(readXlsx(xlsx, { styles: true }).sheets[0]!.styles).toEqual(styles);
    const ods = writeOds([{ name: "S", rows, styles }], o);
    expect(readOds(ods, { styles: true }).sheets[0]!.styles).toEqual(styles);
    expect(readXls(writeXls([{ name: "S", rows, styles }], { ...o, styles: true }), { styles: true }).sheets[0]!.styles).toEqual(styles);
    const files = unzipSync(ods);
    const level = zipSync({ ...files, "content.xml": strToU8(strFromU8(files["content.xml"]!).replace(/style:rotation-angle="\d+"/g, 'style:rotation-angle="0"').replace(/"ttb"/g, '"ltr"')) });
    expect(readOds(level, { styles: true }).sheets[0]!.styles).toEqual([[undefined, { align: "center" }, { valign: "top" }], [{ wrap: true }]]);
  });

  it("is printed turned, and doesn't spill", () => {
    const book: EditBook = { sheets: [{ name: "S", cells: [["<long>"]], styles: [[{ rotate: -90 }]] }] };
    const area = printArea(book, 0, () => 900)!;
    expect(area.right).toBe(0);
    const html = (b: EditBook) => sheetToPrintHtml(b, new Calculator(b), 0, area, { page: DEFAULT_PAGE, locale: "en", gridLines: false, textPx: () => 100 }).join("");
    expect(html(book)).toMatch(/width:20px;height:100px"><div style="[^"]*transform:rotate\(90deg\)">&lt;long&gt;<\/div>/);
    expect(html({ sheets: [{ ...book.sheets[0]!, styles: [[{ rotate: "stacked" }]] }] })).toContain("text-orientation:upright");
  });
});
