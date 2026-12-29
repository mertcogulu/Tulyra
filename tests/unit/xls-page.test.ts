import { describe, expect, it } from "vitest";
import type { SheetPage } from "../../tools/office/sheet-page";
import { readXls, writeXls } from "../../tools/office/xls";
import { readPrintName } from "../../tools/office/xls-page";

const box = (top: number, left: number, bottom: number, right: number) => ({ top, left, bottom, right });
const full: SheetPage = {
  paper: "a5",
  landscape: true,
  gridLines: true,
  areas: [box(0, 0, 4, 2), box(9, 1, 9, 1), box(20, 0, 30, 3)],
  titleRows: [1, 2],
  titleCols: [0, 1],
  margins: { left: 0.5, right: 0.25, top: 1, bottom: 0.75, header: 0.4, footer: 0.1 },
  fit: { wide: 1, tall: 0 },
  running: { attrs: {}, parts: [["oddHeader", "&LŞirket"], ["oddFooter", "&P"]] },
};
const write = (pages: (SheetPage | undefined)[], styles = true) => writeXls(pages.map((page, i) => ({ name: `S${i}`, rows: [["a", "1"]], ...(page ? { page } : {}) })), { types: true, header: false, styles });
const pages = (file: Uint8Array) => readXls(file, { page: true, formulas: true, styles: true }).sheets.map((s) => s.page);

describe("print settings in XLS files", () => {
  it("are the same after saving and reading", () => {
    const some = [undefined, full, { scale: 80 }, { landscape: false }, { titleRows: [0, 0] as [number, number] }, { titleCols: [2, 3] as [number, number], areas: [box(1, 1, 1, 1)] }, { margins: full.margins! }];
    const file = write(some);
    expect(pages(file)).toEqual(some);
    expect(readXls(file).sheets.every((s) => !s.page && s.rows[0]!.join() === "a,1")).toBe(true);
    expect(pages(write([full], false))).toEqual([undefined]);
  });

  it("leave out what XLS can't hold", () => {
    expect(pages(write([{ areas: [box(70_000, 0, 70_001, 0), box(0, 0, 1_000_000, 300)], titleRows: [70_000, 70_000], running: { attrs: { differentFirst: "1" }, parts: [["firstHeader", "x"]] } }]))).toEqual([{ areas: [box(0, 0, 65_535, 255)] }]);
  });

  it("ignore other and damaged names", () => {
    const name = (key: number, tokens: number[], sheet = 1, flags = 0x20) => Uint8Array.from([flags, 0, 0, 1, tokens.length, 0, 0, 0, sheet, 0, 0, 0, 0, 0, 0, key, ...tokens]);
    const area = [0x3b, 0, 0, 1, 0, 2, 0, 0, 0, 3, 0];
    expect(readPrintName(name(6, area))).toEqual({ sheet: 0, page: { areas: [box(1, 0, 2, 3)] } });
    for (const d of [name(13, area), name(6, area, 0), name(6, area, 1, 0), name(6, area.slice(0, 7)), name(6, [0x1c, 0x17]), name(6, []), new Uint8Array(4)]) expect(readPrintName(d)).toBeNull();
  });
});
