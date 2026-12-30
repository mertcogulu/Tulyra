import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { parseRows, type SheetPage } from "../../tools/office/sheet-page";
import { bookFromSheets, Calculator, insertDelete, setSheetPage, xlsxSheets, type EditBook } from "../../tools/office/sheet/model";
import { sheetToPrintHtml } from "../../tools/office/sheet/print";
import { DEFAULT_PAGE } from "../../tools/office/page-setup";
import { readXlsx, writeXlsx } from "../../tools/office/xlsx";

const box = (top: number, left: number, bottom: number, right: number) => ({ top, left, bottom, right });
const full: SheetPage = {
  paper: "legal",
  landscape: true,
  gridLines: true,
  areas: [box(0, 0, 4, 2), box(9, 1, 9, 1)],
  titleRows: [0, 1],
  titleCols: [0, 27],
  margins: { left: 0.5, right: 0.25, top: 1, bottom: 0.75, header: 0.3, footer: 0 },
  fit: { wide: 1, tall: 0 },
  running: { attrs: { differentFirst: "1" }, parts: [["oddHeader", "&LA & B&R&P"], ["firstFooter", " x "]] },
};
const write = (page: SheetPage, name = "It's") => writeXlsx([{ name: "First", rows: [["1"]] }, { name, rows: [["1", "2"]], page }], { numbers: true, header: false });
const part = (file: Uint8Array, name: string) => strFromU8(unzipSync(file)[name]!);

describe("print settings of sheets", () => {
  it("are the same after saving and reading", () => {
    const file = write(full);
    const [first, second] = readXlsx(file, { page: true }).sheets;
    expect(first!.page).toBeUndefined();
    expect(second!.page).toEqual(full);
    expect(readXlsx(file).sheets[1]!.page).toBeUndefined();
    const book = part(file, "xl/workbook.xml");
    expect(book).toMatch(/<definedName name="_xlnm\.Print_Area" localSheetId="1">'It(''|&apos;&apos;|&#39;&#39;)s'!\$A\$1:\$C\$5,/);
    expect(book).toMatch(/!\$A:\$AB,.*!\$1:\$2<\/definedName>/);
    // The order Excel asks for.
    const xml = part(file, "xl/worksheets/sheet2.xml");
    const order = ["<sheetPr", "<sheetData", "<printOptions", "<pageMargins", "<pageSetup ", "<headerFooter"].map((x) => xml.indexOf(x));
    expect(order.every((n, i) => n >= 0 && (i === 0 || n > order[i - 1]!))).toBe(true);
    for (const page of [{ scale: 80 }, { landscape: false }, { paper: "a4" as const }]) expect(readXlsx(write(page), { page: true }).sheets[1]!.page).toEqual(page);
  });

  it("leave out what a file has wrong", () => {
    const files = unzipSync(write({ areas: [box(0, 0, 1, 1)] }));
    const change = (name: string, from: string | RegExp, to: string) => (files[name] = strToU8(strFromU8(files[name]!).replace(from, to)));
    change("xl/workbook.xml", /(Print_Area" localSheetId="1">)[^<]*/, "$1#REF!");
    change("xl/worksheets/sheet2.xml", "</worksheet>", '<pageMargins left="-1" right="99"/><pageSetup paperSize="999" scale="9000" orientation="odd"/><headerFooter/></worksheet>');
    expect(readXlsx(zipSync(files), { page: true }).sheets[1]!.page).toBeUndefined();
  });

  it("move with inserted and deleted rows, and are kept by the editor", () => {
    const book: EditBook = bookFromSheets(readXlsx(write(full), { page: true }).sheets);
    const page = (b: EditBook) => b.sheets[1]!.page;
    const more = page(insertDelete(book, 1, "row", 1, 2))!;
    expect([more.areas, more.titleRows]).toEqual([[box(0, 0, 6, 2), box(11, 1, 11, 1)], [0, 3]]);
    const less = page(insertDelete(book, 1, "row", 0, -2))!;
    expect([less.areas, less.titleRows]).toEqual([[box(0, 0, 2, 2), box(7, 1, 7, 1)], undefined]);
    expect(page(insertDelete(book, 0, "row", 0, 2))).toEqual(full);
    const out = xlsxSheets(book, new Calculator(book));
    expect(readXlsx(writeXlsx(out.sheets, { numbers: true, header: false, cell: out.cell }), { page: true }).sheets[1]!.page).toEqual(full);
    expect(setSheetPage(setSheetPage(book, 0, { landscape: true }), 0, { landscape: undefined })).toEqual(book);
    expect(setSheetPage(book, 1, { landscape: true })).toBe(book);
  });

  it("repeat rows at the top of what is printed", () => {
    const book: EditBook = { sheets: [{ name: "S", cells: [["note"], ["head"], ["a"], ["b"], ["c"]], page: { titleRows: [1, 1] } }] };
    const html = (top: number, bottom: number) => sheetToPrintHtml(book, new Calculator(book), 0, box(top, 0, bottom, 0), { page: DEFAULT_PAGE, locale: "en", gridLines: false }).join("");
    const split = (s: string) => s.split("<tbody>").map((x) => [...x.matchAll(/>(note|head|a|b|c)</g)].map((m) => m[1]).join());
    expect(split(html(3, 4))).toEqual(["head", "b,c"]);
    expect(split(html(1, 2))).toEqual(["head", "a"]);
    // Printing starts above the rows: they are printed in place.
    expect(split(html(0, 3))).toEqual(["", "note,head,a,b"]);
  });

  it("read typed rows", () => {
    expect(["", "3", "1:2", "$4:$2", " 1 - 2 "].map(parseRows)).toEqual([null, [2, 2], [0, 1], [1, 3], [0, 1]]);
    expect(["a", "0", "1:", "9999999", "1:2:3"].map(parseRows)).toEqual([undefined, undefined, undefined, undefined, undefined]);
  });
});
