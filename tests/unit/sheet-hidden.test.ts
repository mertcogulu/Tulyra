import { strToU8, unzipSync, zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { readOds, writeOds } from "@/tools/office/ods";
import { bookFromSheets, insertDelete, setHidden } from "@/tools/office/sheet/model";
import { readXlsx, tidyHidden, writeXlsx, type Sheet } from "@/tools/office/xlsx";

const decode = (b: Uint8Array | undefined) => new TextDecoder().decode(b);

describe("hidden rows and columns", () => {
  it("are kept as indexes in order", () => {
    expect(tidyHidden([3, 1, 1, -2, 2.5, 9], 5)).toEqual([1, 3]);
    expect(tidyHidden([], 5)).toBeUndefined();
    expect(tidyHidden(undefined, 5)).toBeUndefined();
  });

  const sheets: Sheet[] = [
    // Row 5 is hidden past the data, and column C keeps its width while hidden.
    { name: "S", rows: [["a", "b", "c"], ["d", "e", "f"], ["g", "h", "i"]], widths: [0, 0, 20], hiddenRows: [1, 4], hiddenCols: [1, 2] },
    { name: "None", rows: [["x"]] },
  ];

  it("are kept in XLSX", () => {
    const bytes = writeXlsx(sheets, { numbers: true, header: false });
    const xml = decode(unzipSync(bytes)["xl/worksheets/sheet1.xml"]);
    expect(xml).toContain('<row r="2" hidden="1">');
    expect(xml).toContain('<row r="5" hidden="1"></row>');
    expect(xml).toContain('<col min="3" max="3" width="20" customWidth="1" hidden="1"/>');
    expect(xml).toMatch(/<col min="2" max="2" width="[\d.]+" customWidth="1" hidden="1"\/>/);
    const book = readXlsx(bytes, { hidden: true, widths: true });
    expect(book.sheets.map((s) => [s.hiddenRows, s.hiddenCols])).toEqual([[[1, 4], [1, 2]], [undefined, undefined]]);
    expect(book.sheets[0]!.widths?.[2]).toBe(20);
    // Without the option, sheets read as before.
    expect(readXlsx(bytes).sheets[0]!.hiddenRows).toBeUndefined();
  });

  it("are read from XLSX column ranges, cut a little past the data", () => {
    const files = unzipSync(writeXlsx([{ name: "S", rows: [["a", "b"]] }], { numbers: true, header: false }));
    const xml = decode(files["xl/worksheets/sheet1.xml"]).replace(/<cols>.*?<\/cols>/, "").replace("<sheetData>", '<cols><col min="3" max="16384" width="9" hidden="true"/></cols><sheetData>');
    const book = readXlsx(zipSync({ ...files, "xl/worksheets/sheet1.xml": strToU8(xml) }), { hidden: true });
    expect(book.sheets[0]!.hiddenCols).toHaveLength(62);
    expect(book.sheets[0]!.hiddenCols?.[0]).toBe(2);
  });

  it("are kept in ODS, and rows LibreOffice filtered out read as hidden", () => {
    const bytes = writeOds(sheets, { types: true, header: false });
    const content = decode(unzipSync(bytes)["content.xml"]);
    expect(content).toContain('table:visibility="collapse"');
    expect(readOds(bytes, { hidden: true }).sheets.map((s) => [s.hiddenRows, s.hiddenCols])).toEqual([[[1, 4], [1, 2]], [undefined, undefined]]);

    const files = unzipSync(writeOds([{ name: "S", rows: [["a"], ["b"], ["c"], ["d"]] }], { types: true, header: false }));
    const edited = decode(files["content.xml"]).replace(/<table:table-row>(<table:table-cell[^]*?<\/table:table-row>)<table:table-row>/, '<table:table-row>$1<table:table-row table:visibility="filter">');
    expect(edited).toContain('table:visibility="filter"');
    expect(readOds(zipSync({ ...files, "content.xml": strToU8(edited) }), { hidden: true }).sheets[0]!.hiddenRows).toEqual([1]);
  });

  it("are hidden and shown, and move with rows and columns inserted or deleted around them", () => {
    let book = bookFromSheets([{ name: "S", rows: [["a", "b", "c"], ["1", "2", "3"], ["4", "5", "6"], ["7", "8", "9"]] }]);
    book = setHidden(book, 0, "row", 1, 2, true);
    book = setHidden(book, 0, "col", 2, 2, true);
    expect([book.sheets[0]!.hiddenRows, book.sheets[0]!.hiddenCols]).toEqual([[1, 2], [2]]);
    expect(setHidden(book, 0, "row", 1, 2, true)).toBe(book);
    expect(insertDelete(book, 0, "row", 0, 2).sheets[0]!.hiddenRows).toEqual([3, 4]);
    expect(insertDelete(book, 0, "row", 2, 1).sheets[0]!.hiddenRows).toEqual([1, 3]);
    // Deleting rows 2 and 3 (one hidden) and row 1: the hidden ones among them go.
    expect(insertDelete(book, 0, "row", 2, -2).sheets[0]!.hiddenRows).toEqual([1]);
    expect(insertDelete(book, 0, "row", 0, -3).sheets[0]!.hiddenRows).toBeUndefined();
    expect(insertDelete(book, 0, "col", 0, -1).sheets[0]!.hiddenCols).toEqual([1]);
    // Rows keep their hidden lines when columns move, and the other way round.
    expect(insertDelete(book, 0, "col", 0, 1).sheets[0]!.hiddenRows).toEqual([1, 2]);
    const shown = setHidden(book, 0, "row", 2, 9, false);
    expect(shown.sheets[0]!.hiddenRows).toEqual([1]);
    expect(setHidden(shown, 0, "row", 0, 9, false).sheets[0]!.hiddenRows).toBeUndefined();
  });
});
