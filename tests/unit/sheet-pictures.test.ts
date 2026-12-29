import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { readOds, writeOds } from "../../tools/office/ods";
import { cellAtPlace, cropBox, movePictures, pictureShelf, tidyPicture, type SheetPicture } from "../../tools/office/sheet-pictures";
import { convertSheets } from "../../tools/office/sheet/convert";
import { bookFromSheets, Calculator, insertDelete, odsSheets, setPictures, xlsxSheets } from "../../tools/office/sheet/model";
import { DEFAULT_PAGE } from "../../tools/office/page-setup";
import { printArea, sheetToPrintHtml } from "../../tools/office/sheet/print";
import { isBlocked } from "../../tools/office/sheet/protect";
import { readXlsx, writeXlsx, type Sheet } from "../../tools/office/xlsx";

const png = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const jpg = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 9, 9]);
const pic = (p: Partial<SheetPicture> = {}): SheetPicture => ({ row: 1, col: 2, dx: 5, dy: 7, width: 120, height: 60, bytes: png, ...p });
const all = { pictures: true, styles: true, merges: true, widths: true, heights: true, formulas: true, hidden: true };

describe("pictures on sheets", () => {
  it("are the same after saving and reading in XLSX and ODS, past the data and with notes too", () => {
    const list = [pic({ alt: 'A "logo" & <more>' }), pic({ row: 9, col: 0, bytes: jpg }), pic({ row: 9, col: 6, dx: 0, dy: 0 })];
    const sheets: Sheet[] = [
      { name: "One", rows: [["a", "", "b"], ["c", "d", "e"]], styles: [[{ note: "hi" }]], pictures: list },
      { name: "Two", rows: [], pictures: [pic()] },
      { name: "Three", rows: [["x"]] },
    ];
    const xlsx = writeXlsx(sheets, { numbers: true, header: false });
    const parts = unzipSync(xlsx);
    // Each file is in there once, and the parts name each other.
    expect(Object.keys(parts).filter((k) => /media|drawing/.test(k)).sort()).toEqual([
      "xl/drawings/_rels/drawing1.xml.rels", "xl/drawings/_rels/drawing2.xml.rels", "xl/drawings/drawing1.xml", "xl/drawings/drawing2.xml", "xl/drawings/vmlDrawing1.vml", "xl/media/image1.png", "xl/media/image2.jpeg",
    ]);
    expect(strFromU8(parts["[Content_Types].xml"]!)).toContain('<Default Extension="png" ContentType="image/png"/><Default Extension="jpeg" ContentType="image/jpeg"/>');
    expect(strFromU8(parts["xl/worksheets/sheet1.xml"]!)).toMatch(/<drawing r:id="rId1"\/><legacyDrawing r:id="rId2"\/><\/worksheet>$/);
    const ods = writeOds(sheets, { types: true, header: false });
    expect(strFromU8(unzipSync(ods)["META-INF/manifest.xml"]!)).toContain('manifest:full-path="Pictures/image2.jpeg" manifest:media-type="image/jpeg"');
    for (const back of [readXlsx(xlsx, all).sheets, readOds(ods, all).sheets]) {
      expect(back.map((s) => s.pictures)).toEqual([expect.arrayContaining(list), [pic()], undefined]);
      expect(back[0]!.pictures).toHaveLength(3);
      expect(back.map((s) => s.rows)).toEqual(sheets.map((s) => s.rows));
      expect(back[0]!.styles).toEqual([[{ note: "hi" }]]);
      expect(back[0]!.pictures!.find((p) => p.row === 1)!.bytes).toBe(back[1]!.pictures![0]!.bytes);
    }
    expect(readXlsx(xlsx).sheets[0]!.pictures).toBeUndefined();
  });

  it("are kept in merged cells, the editor's own files and the converters", () => {
    const sheet: Sheet = { name: "S", rows: [["a", "b"]], merges: [{ top: 2, left: 1, bottom: 4, right: 3 }], pictures: [pic({ row: 3, col: 2 })] };
    expect(readOds(writeOds([sheet], { types: true, header: false }), all).sheets[0]!.pictures).toEqual([pic({ row: 2, col: 1 })]);
    const book = bookFromSheets([sheet]);
    const calc = new Calculator(book);
    const [x, o] = [xlsxSheets(book, calc), odsSheets(book, calc)];
    expect([x.sheets[0]!.pictures, o.sheets[0]!.pictures]).toEqual([sheet.pictures, sheet.pictures]);
    expect(convertSheets([sheet], "ods", { formulas: true, formatting: true, header: false, freeze: false }).sheets[0]!.pictures).toEqual(sheet.pictures);
  });

  it("keep cropping and turning in XLSX, and their scale in ODS", () => {
    const cut = pic({ crop: [0.25, 0, 0.25, 0.5], turn: 90 });
    const sheets: Sheet[] = [{ name: "S", rows: [["a"]], pictures: [cut] }];
    expect(readXlsx(writeXlsx(sheets, { numbers: true, header: false }), all).sheets[0]!.pictures).toEqual([cut]);
    expect(readOds(writeOds(sheets, { types: true, header: false }), all).sheets[0]!.pictures).toEqual([pic({ width: 240, height: 120 })]);
    expect(cropBox(cut)).toEqual({ left: -0.5, top: -0, width: 2, height: 2 });
  });

  it("are read as other programs write them", () => {
    const base = unzipSync(writeXlsx([{ name: "S", rows: [["a"]], widths: [10], pictures: [pic()] }], { numbers: true, header: false }));
    const A = 'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
    const body = (size: string, id = "rId1") => `<pic><nvPicPr><cNvPr id="2" name="x"/><cNvPicPr/></nvPicPr><blipFill><a:blip r:embed="${id}"/></blipFill><spPr>${size}</spPr></pic><clientData/>`;
    const point = (name: string, col: number, row: number) => `<${name}><col>${col}</col><colOff>9525</colOff><row>${row}</row><rowOff>0</rowOff></${name}>`;
    const drawing =
      `<wsDr xmlns="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing" ${A}>` +
      `<twoCellAnchor editAs="oneCell">${point("from", 0, 0)}${point("to", 2, 3)}${body('<a:xfrm><a:ext cx="952500" cy="476250"/></a:xfrm>')}</twoCellAnchor>` +
      `<twoCellAnchor>${point("from", 0, 0)}${point("to", 2, 3)}${body("")}</twoCellAnchor>` +
      `<absoluteAnchor><pos x="952500" y="476250"/><ext cx="95250" cy="95250"/>${body("")}</absoluteAnchor>` +
      `<twoCellAnchor>${point("from", 0, 0)}${point("to", 2, 3)}${body("", "rId9")}</twoCellAnchor>` +
      `<twoCellAnchor>${point("from", 0, 0)}${point("to", 2, 3)}<graphicFrame/></twoCellAnchor></wsDr>`;
    const file = zipSync({ ...base, "xl/drawings/drawing1.xml": strToU8(drawing) });
    const got = readXlsx(file, all).sheets[0]!.pictures!;
    // The first column is 70 pixels wide, others 64, and rows 20 high.
    expect(got.map((p) => [p.row, p.col, p.dx, p.dy, p.width, p.height])).toEqual([
      [0, 0, 1, 0, 100, 50],
      [0, 0, 1, 0, 134, 60],
      [2, 1, 30, 10, 10, 10],
    ]);
    // A picture that can't be shown, or is damaged, is left out and the sheet opens.
    expect(readXlsx(zipSync({ ...base, "xl/media/image1.png": strToU8("<svg/>") }), all).sheets[0]!.pictures).toBeUndefined();
    expect(cellAtPlace(-5, 1e12, () => 0, () => 20).row).toBe(1_048_575);
  });

  it("have limits", () => {
    expect([tidyPicture(pic({ bytes: strToU8("<svg/>") })), tidyPicture(pic({ width: NaN })), tidyPicture(pic({ row: -1 })), tidyPicture(pic({ row: 1.5 }))]).toEqual([null, null, null, null]);
    expect(tidyPicture(pic({ width: 1e9, height: 1, dx: -5, alt: " a\0b ", crop: [0.6, 0, 0.6, 0], turn: 360 }))).toEqual({ row: 1, col: 2, dx: 0, dy: 7, width: 4000, height: 8, bytes: png, alt: "a b" });
    let reads = 0;
    const shelf = pictureShelf((path) => {
      reads++;
      if (path === "bad") throw new Error("damaged");
      return png;
    }, (path) => (path === "huge" ? 1e9 : 100));
    expect([shelf("bad", pic()), shelf("huge", pic())]).toEqual([null, null]);
    expect(Array.from({ length: 600 }, () => shelf("a", pic())).filter(Boolean)).toHaveLength(500);
    expect(reads).toBe(2);
  });

  it("move with their cells, and stay in protected sheets that don't allow changing them", () => {
    const list = [pic({ row: 2 }), pic({ row: 5 })];
    expect(movePictures(list, "row", 3, 2)!.map((p) => p.row)).toEqual([2, 7]);
    expect(movePictures(list, "row", 1, -3)!.map((p) => [p.row, p.dy])).toEqual([[1, 0], [2, 7]]);
    expect(movePictures(undefined, "row", 1, 1)).toBeUndefined();
    const book = bookFromSheets([{ name: "S", rows: [["a"]], pictures: list }]);
    expect(insertDelete(book, 0, "col", 0, 1).sheets[0]!.pictures!.map((p) => p.col)).toEqual([3, 3]);
    const none = setPictures(book, 0, () => []);
    expect("pictures" in none.sheets[0]!).toBe(false);
    const locked = (flags?: Record<string, "0" | "1">) => ({ ...book.sheets[0]!, protection: flags ? { flags } : {} });
    const without = (s: ReturnType<typeof locked>) => ({ ...s, pictures: [list[0]!] });
    expect([isBlocked(locked(), without(locked())), isBlocked(locked({ objects: "1" }), without(locked({ objects: "1" })))]).toEqual([false, true]);
  });

  it("are printed at their cells, and take cells of their own", () => {
    const book = bookFromSheets([{ name: "S", rows: [["a"]], pictures: [pic({ row: 2, col: 1, width: 200, height: 60 })] }]);
    const range = printArea(book, 0)!;
    expect(range).toEqual({ top: 0, left: 0, bottom: 4, right: 2 });
    const o = { page: DEFAULT_PAGE, locale: "en", gridLines: false };
    const html = sheetToPrintHtml(book, new Calculator(book), 0, range, { ...o, pictureUrl: () => "blob:x" }).join("");
    expect(html.match(/<img /g)).toHaveLength(1);
    expect(html).toContain('left:5px;top:7px;width:200px;height:60px;overflow:hidden;"><img alt="" src="blob:x"');
    expect(sheetToPrintHtml(book, new Calculator(book), 0, range, o).join("")).not.toContain("<img");
  });
});
