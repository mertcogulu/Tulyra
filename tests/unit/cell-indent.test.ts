import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { MAX_INDENT, styleKey, tidyStyle, type StyleGrid } from "../../tools/office/cell-style";
import { readOds, writeOds } from "../../tools/office/ods";
import { DEFAULT_PAGE } from "../../tools/office/page-setup";
import { Calculator, type EditBook } from "../../tools/office/sheet/model";
import { printArea, sheetToPrintHtml } from "../../tools/office/sheet/print";
import { readXls, writeXls } from "../../tools/office/xls";
import { readXlsx, writeXlsx } from "../../tools/office/xlsx";

const rows = [["a", "b"], ["c", "d"]];
const styles: StyleGrid = [[{ align: "left", indent: 1 }, { align: "right", indent: 3, wrap: true, valign: "top" }], [{ align: "left", indent: 40 }, { align: "left" }]];
const o = { types: true, header: false };

describe("indented cells", () => {
  it("have an indent only when aligned to an edge", () => {
    expect(tidyStyle({ align: "right", indent: 2.4 })).toEqual({ align: "right", indent: 2 });
    expect(tidyStyle({ align: "left", indent: 9999 })).toEqual({ align: "left", indent: MAX_INDENT });
    for (const indent of [0, -3, NaN]) expect(tidyStyle({ align: "left", indent })).toEqual({ align: "left" });
    expect([tidyStyle({ align: "center", indent: 2 }), tidyStyle({ indent: 2 })]).toEqual([{ align: "center" }, undefined]);
    expect(styleKey({ align: "left", indent: 1 })).not.toBe(styleKey({ align: "left", indent: 2 }));
  });

  it("are the same after saving and reading", () => {
    const xlsx = writeXlsx([{ name: "S", rows, styles }], { numbers: true, header: false });
    expect(strFromU8(unzipSync(xlsx)["xl/styles.xml"]!)).toContain('<alignment horizontal="right" indent="3" vertical="top" wrapText="1"/>');
    expect(readXlsx(xlsx, { styles: true }).sheets[0]!.styles).toEqual(styles);
    const ods = writeOds([{ name: "S", rows, styles }], o);
    expect(strFromU8(unzipSync(ods)["content.xml"]!)).toContain('fo:margin-left="30pt"');
    expect(readOds(ods, { styles: true }).sheets[0]!.styles).toEqual(styles);
    // XLS holds 15 steps.
    const xls = readXls(writeXls([{ name: "S", rows, styles }], { ...o, styles: true }), { styles: true }).sheets[0]!.styles!;
    expect(xls).toEqual([styles[0], [{ align: "left", indent: 15 }, { align: "left" }]]);
  });

  it("read margins of other programs", () => {
    const files = unzipSync(writeOds([{ name: "S", rows: [["a"]], styles: [[{ align: "left", indent: 1 }]] }], o));
    const read = (margin: string) => readOds(zipSync({ ...files, "content.xml": strToU8(strFromU8(files["content.xml"]!).replace('fo:margin-left="10pt"', margin)) }), { styles: true }).sheets[0]!.styles;
    expect(read('fo:margin-left="0.706cm"')).toEqual([[{ align: "left", indent: 2 }]]);
    for (const none of ['fo:margin-left="0cm"', 'fo:margin-left="5%"', ""]) expect(read(none)).toEqual([[{ align: "left" }]]);
  });

  it("are printed, and count in how far text spills", () => {
    const book: EditBook = { sheets: [{ name: "S", cells: rows, styles }] };
    const html = sheetToPrintHtml(book, new Calculator(book), 0, { top: 0, left: 0, bottom: 0, right: 1 }, { page: DEFAULT_PAGE, locale: "en", gridLines: false }).join("");
    expect(html).toMatch(/text-align:left;[^"]*padding-left:[\d.]+/);
    expect(html).toMatch(/text-align:right;[^"]*padding-right:[\d.]+/);
    const right = (indent: number) => printArea({ sheets: [{ name: "S", cells: [["x"]], styles: [[{ align: "left", indent }]] }] }, 0, () => 80)!.right;
    expect([right(1), right(4)]).toEqual([0, 1]);
  });
});
