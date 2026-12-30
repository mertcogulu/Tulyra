import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { readOds, writeOds } from "../../tools/office/ods";
import { convertSheets } from "../../tools/office/sheet/convert";
import type { SheetPage } from "../../tools/office/sheet-page";
import { readXlsx, writeXlsx, type Sheet } from "../../tools/office/xlsx";

const box = (top: number, left: number, bottom: number, right: number) => ({ top, left, bottom, right });
const margins = { left: 0.5, right: 0.25, top: 1, bottom: 0.75, header: 0.3, footer: 0.3 };
const full: SheetPage = { paper: "legal", landscape: true, gridLines: true, areas: [box(0, 0, 4, 2), box(9, 1, 9, 1)], titleRows: [1, 2], titleCols: [0, 1], margins, fit: { wide: 1, tall: 0 } };
const rows = [["a", "b"], ["c", "d"], ["e", "f"], ["g", "h"]];
const write = (...sheets: Partial<Sheet>[]) => writeOds(sheets.map((s, i) => ({ name: `It's ${i}`, rows, ...s })), { types: true, header: false });
const pages = (file: Uint8Array) => readOds(file, { page: true }).sheets.map((s) => s.page);

describe("print settings in ODS files", () => {
  it("are the same after saving and reading", () => {
    const some: SheetPage[] = [full, { paper: "a4", landscape: false, scale: 80 }, { areas: [box(0, 0, 0, 0)] }, { titleRows: [0, 0] }];
    const file = write(...some.map((page) => ({ page })), {}, { page: full, state: "hidden", tabColor: "FF0000" });
    expect(pages(file)).toEqual([...some, undefined, full]);
    const back = readOds(file, { page: true, hidden: true, styles: true }).sheets;
    expect(back.map((s) => s.rows)).toEqual(back.map(() => rows));
    expect([back[5]!.state, back[5]!.tabColor]).toEqual(["hidden", "FF0000"]);
    expect(readOds(file).sheets[0]!.page).toBeUndefined();
    const xml = strFromU8(unzipSync(file)["content.xml"]!);
    expect(xml).toContain("table:print-ranges=\"'It''s 0'.A1:'It''s 0'.C5 'It''s 0'.B10:'It''s 0'.B10\"");
    // Two sheets with the same page share its style, and a file without any has none.
    expect(strFromU8(unzipSync(file)["styles.xml"]!).match(/<style:master-page /g)).toHaveLength(2);
    expect(strFromU8(unzipSync(write({}))["styles.xml"]!)).not.toContain("master");
  });

  it("repeat rows with no cells, but not far past the data", () => {
    expect(pages(write({ page: { titleRows: [5, 6], titleCols: [3, 3] } }))).toEqual([{ titleRows: [5, 6], titleCols: [3, 3] }]);
    expect(pages(write({ page: { titleRows: [5000, 5000] } }))).toEqual([undefined]);
  });

  it("count shown headers as margin, and leave out what is wrong", () => {
    const files = unzipSync(write({ page: { paper: "a4", margins } }));
    const set = (from: string | RegExp, to: string) => zipSync({ ...files, "styles.xml": strToU8(strFromU8(files["styles.xml"]!).replace(from, to)) });
    const header = set("</style:page-layout>", '<style:header-style><style:header-footer-properties fo:min-height="0.5in" fo:margin-bottom="0.25in"/></style:header-style></style:page-layout>');
    expect(pages(header)[0]!.margins).toEqual(margins);
    const shown = zipSync({ ...unzipSync(header), "styles.xml": strToU8(strFromU8(unzipSync(header)["styles.xml"]!).replace('<style:header style:display="false"/>', "<style:header/>")) });
    expect(pages(shown)[0]!.margins).toEqual({ ...margins, top: 1.75, header: 1 });
    expect(pages(set(/<style:page-layout-properties[^>]*>/, '<style:page-layout-properties fo:margin="99in" style:scale-to="abc" style:scale-to-X="-3"/>'))).toEqual([undefined]);
  });

  it("are kept between XLSX and ODS", () => {
    const o = { formulas: true, formatting: true, header: false, freeze: false };
    const xlsx = writeXlsx([{ name: "S", rows, page: full }], { numbers: true, header: false });
    const ods = writeOds(convertSheets(readXlsx(xlsx, { page: true }).sheets, "ods", o).sheets, { types: true, header: false });
    const again = writeXlsx(convertSheets(readOds(ods, { page: true }).sheets, "xlsx", o).sheets, { numbers: true, header: false });
    expect(readXlsx(again, { page: true }).sheets[0]!.page).toEqual(full);
  });
});
