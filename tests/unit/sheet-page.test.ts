import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { parseCols, parseRows, type SheetPage } from "../../tools/office/sheet-page";
import { bookFromSheets, Calculator, insertDelete, setSheetPage, xlsxSheets, type EditBook } from "../../tools/office/sheet/model";
import { columnPages, fitScale, PrintTooLarge, sheetToPrintHtml } from "../../tools/office/sheet/print";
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

  it("read typed columns", () => {
    expect(["", "c", "A:B", "$AB:$A"].map(parseCols)).toEqual([null, [2, 2], [0, 1], [0, 27]]);
    expect(["1", "ABCD", "XFE", "A:"].map(parseCols)).toEqual([undefined, undefined, undefined, undefined]);
  });

  it("print at the size a sheet sets", () => {
    expect(columnPages([400, 400], 600, 1)).toEqual({ scale: 1, pages: [[0, 0], [1, 1]] });
    expect(columnPages([100, 100, 100, 100, 100], 300, 1, 100).pages).toEqual([[0, 2], [3, 4]]);
    const across = (pages: number) => ({ sizes: [300, 300, 300, 300], room: 600, lead: 0, pages });
    const down = (pages: number) => ({ sizes: Array(100).fill(20), room: 500, lead: 20, pages });
    expect([fitScale(across(1), down(0)), fitScale(across(2), down(0)), fitScale(across(0), down(1)), fitScale(across(1), down(1))]).toEqual([0.5, 1, 0.25, 0.25]);
    expect(fitScale(across(0), { ...down(1), sizes: Array(5000).fill(20) })).toBe(0.1);
    const cells = [Array.from({ length: 30 }, (_, i) => `c${i}`)];
    const tables = (page: SheetPage) => {
      const book: EditBook = { sheets: [{ name: "S", cells, page }] };
      return sheetToPrintHtml(book, new Calculator(book), 0, box(0, 0, 0, 29), { page: DEFAULT_PAGE, locale: "en", gridLines: false }).map((x) => [...x.matchAll(/>(c\d+)</g)].map((m) => m[1]!));
    };
    expect(tables({ fit: { wide: 1, tall: 0 } }).map((t) => t.length)).toEqual([30]);
    expect(tables({ scale: 100 }).length).toBeGreaterThan(tables({}).length);
    // Each page starts with the repeated column, and every other column is printed once.
    const all = tables({ titleCols: [0, 0] });
    expect(all.length).toBeGreaterThan(1);
    expect(all.every((t) => t[0] === "c0")).toBe(true);
    expect(["c0", ...all.flatMap((t) => t.slice(1))]).toEqual(cells[0]);
  });

  it("count repeated cells before laying them out", () => {
    // Narrow columns repeated on the page of each of many wide ones.
    const cols = 2000;
    const book: EditBook = { sheets: [{ name: "S", cells: [Array(cols).fill("x")], widths: Array.from({ length: cols }, (_, c) => (c < 60 ? 0.1 : 200)), page: { titleCols: [0, 59] } }] };
    const print = (budget?: { cells: number }) => sheetToPrintHtml(book, new Calculator(book), 0, box(0, 0, 0, cols - 1), { page: DEFAULT_PAGE, locale: "en", gridLines: false, ...(budget ? { budget } : {}) });
    expect(() => print()).toThrow(PrintTooLarge);
    // What one sheet takes is gone for the next.
    const small: EditBook = { sheets: [{ name: "S", cells: [["a", "b"], ["c", "d"]] }] };
    const budget = { cells: 7 };
    const two = () => sheetToPrintHtml(small, new Calculator(small), 0, box(0, 0, 1, 1), { page: DEFAULT_PAGE, locale: "en", gridLines: false, budget });
    expect([two().length, budget.cells]).toEqual([1, 3]);
    expect(two).toThrow(PrintTooLarge);
  });
});
