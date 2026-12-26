import { strToU8, unzipSync, zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { readOds, writeOds } from "@/tools/office/ods";
import { fileRowHeight, heightToLength, heightToPx, lengthToHeight, pxToHeight, roundHeight } from "@/tools/office/row-height";
import { insertDelete, setHeights, type EditBook } from "@/tools/office/sheet/model";
import { readXlsx, writeXlsx, type Sheet } from "@/tools/office/xlsx";

const decode = (b: Uint8Array | undefined) => new TextDecoder().decode(b);

describe("row heights", () => {
  it("converts points, pixels and lengths", () => {
    expect(roundHeight(30.1)).toBe(30);
    expect(roundHeight(500)).toBe(409);
    expect(heightToPx(30)).toBe(40);
    expect(pxToHeight(40)).toBe(30);
    expect(lengthToHeight("0.4167in")).toBe(30);
    expect(lengthToHeight("1.058cm")).toBe(30);
    expect(lengthToHeight("auto")).toBeNull();
    expect(lengthToHeight(heightToLength(45))).toBe(45);
  });

  it("keeps heights set by hand and rows grown taller than the editor's, not the sheet's default", () => {
    expect(fileRowHeight(15, true, 15)).toBeUndefined();
    expect(fileRowHeight(15.75, true, 15.75)).toBeUndefined();
    expect(fileRowHeight(6, true, 15)).toBe(6);
    expect(fileRowHeight(18, true, 15)).toBe(18);
    // Worked out by the program from the row's text: only when the editor's rows are too short.
    expect(fileRowHeight(18, false, 15)).toBeUndefined();
    expect(fileRowHeight(40, false, 12.8)).toBe(40);
    expect(fileRowHeight(0, true, 15)).toBeUndefined();
  });

  it("move with inserted and deleted rows, and are set and cleared", () => {
    const book: EditBook = { sheets: [{ name: "S", cells: [["a"], ["b"], ["c"]], heights: [0, 30, 0, 12] }] };
    expect(insertDelete(book, 0, "row", 1, 2).sheets[0]!.heights).toEqual([0, 0, 0, 30, 0, 12]);
    expect(insertDelete(book, 0, "row", 1, -1).sheets[0]!.heights).toEqual([0, 0, 12]);
    expect(insertDelete(book, 0, "col", 0, 1).sheets[0]!.heights).toEqual([0, 30, 0, 12]);
    expect(setHeights(book, 0, 0, 1, 45).sheets[0]!.heights).toEqual([45, 45, 0, 12]);
    expect(setHeights(book, 0, 1, 3, 0).sheets[0]!.heights).toBeUndefined();
  });
});

describe("row heights in files", () => {
  const sheet: Sheet = { name: "S", rows: [["Title"], ["Body"], ["More"]], heights: [36, 0, 0, 10] };

  it("are kept in XLSX, as set by hand, also on rows without cells", () => {
    const bytes = writeXlsx([sheet], { numbers: true, header: false });
    const xml = decode(unzipSync(bytes)["xl/worksheets/sheet1.xml"]);
    expect(xml).toContain('<row r="1" ht="36" customHeight="1">');
    expect(xml).toContain('<row r="4" ht="10" customHeight="1"></row>');
    expect(readXlsx(bytes, { heights: true }).sheets[0]!.heights).toEqual([36, 0, 0, 10]);
    expect(readXlsx(bytes).sheets[0]!.heights).toBeUndefined();
  });

  it("read from XLSX files that give every row a height", () => {
    const files = unzipSync(writeXlsx([{ name: "S", rows: [["a"], ["b"], ["c"]] }], { numbers: true, header: false }));
    // As LibreOffice writes them: the default height on every row, worked out, not set by hand.
    files["xl/worksheets/sheet1.xml"] = strToU8(
      decode(files["xl/worksheets/sheet1.xml"])
        .replace('<sheetFormatPr defaultRowHeight="15"/>', '<sheetFormatPr defaultRowHeight="12.8"/>')
        .replace('<row r="1">', '<row r="1" ht="12.8" customHeight="false">')
        .replace('<row r="2">', '<row r="2" ht="40" customHeight="false">')
        .replace('<row r="3">', '<row r="3" ht="12.8" customHeight="false">'),
    );
    expect(readXlsx(zipSync(files), { heights: true }).sheets[0]!.heights).toEqual([0, 40]);
  });

  it("are kept in ODS, one row style for each height", () => {
    const bytes = writeOds([{ ...sheet, heights: [36, 0, 36, 10] }], { types: true, header: false });
    const content = decode(unzipSync(bytes)["content.xml"]);
    expect(content.match(/style:family="table-row"/g)).toHaveLength(2);
    expect(content).toContain('style:use-optimal-row-height="false"');
    expect(readOds(bytes, { heights: true }).sheets[0]!.heights).toEqual([36, 0, 36, 10]);
  });
});
