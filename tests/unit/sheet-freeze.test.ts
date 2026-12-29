import { strToU8, unzipSync, zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { readOds, writeOds } from "@/tools/office/ods";
import { bookFromSheets, insertDelete, setFreeze } from "@/tools/office/sheet/model";
import { readXlsx, tidyFreeze, writeXlsx, type Sheet } from "@/tools/office/xlsx";

const decode = (b: Uint8Array | undefined) => new TextDecoder().decode(b);

describe("frozen panes", () => {
  it("are kept in range", () => {
    expect(tidyFreeze({ rows: 0, cols: 0 })).toBeUndefined();
    expect(tidyFreeze(undefined)).toBeUndefined();
    expect(tidyFreeze({ rows: 2.7, cols: -1 })).toEqual({ rows: 2, cols: 0 });
    expect(tidyFreeze({ rows: 5000, cols: 500 })).toEqual({ rows: 1000, cols: 100 });
  });

  const sheets: Sheet[] = [
    { name: "Both", rows: [["a", "b"], ["c", "d"]], freeze: { rows: 2, cols: 1 } },
    { name: "Row", rows: [["a"]], freeze: { rows: 1, cols: 0 } },
    { name: "None", rows: [["a"]] },
  ];

  it("are kept in XLSX", () => {
    const bytes = writeXlsx(sheets, { numbers: true, header: false });
    const files = unzipSync(bytes);
    expect(decode(files["xl/worksheets/sheet1.xml"])).toContain('<pane xSplit="1" ySplit="2" topLeftCell="B3" activePane="bottomRight" state="frozen"/>');
    expect(decode(files["xl/worksheets/sheet2.xml"])).toContain('<pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/>');
    expect(decode(files["xl/worksheets/sheet3.xml"])).not.toContain("<pane");
    expect(readXlsx(bytes, { freeze: true }).sheets.map((s) => s.freeze)).toEqual([{ rows: 2, cols: 1 }, { rows: 1, cols: 0 }, undefined]);
    // Without the option, sheets read as before.
    expect(readXlsx(bytes).sheets[0]!.freeze).toBeUndefined();
    // A header row is still frozen when the sheet says nothing.
    expect(decode(unzipSync(writeXlsx([{ name: "H", rows: [["h"], ["1"]] }], { numbers: true, header: true }))["xl/worksheets/sheet1.xml"])).toContain('ySplit="1"');
  });

  it("are kept in ODS", () => {
    const bytes = writeOds(sheets, { types: true, header: false });
    const files = unzipSync(bytes);
    const settings = decode(files["settings.xml"]);
    expect(settings).toContain('<config:config-item-map-entry config:name="Both">');
    expect(settings).toContain('<config:config-item config:name="VerticalSplitPosition" config:type="int">2</config:config-item>');
    expect(decode(files["META-INF/manifest.xml"])).toContain('manifest:full-path="settings.xml"');
    expect(readOds(bytes, { freeze: true }).sheets.map((s) => s.freeze)).toEqual([{ rows: 2, cols: 1 }, { rows: 1, cols: 0 }, undefined]);
    // No settings are written when nothing is frozen.
    expect(unzipSync(writeOds([sheets[2]!], { types: true, header: false }))["settings.xml"]).toBeUndefined();
  });

  it("are read from LibreOffice's view settings, split (mode 1) panes not counting", () => {
    const original = unzipSync(writeOds([{ name: "A", rows: [["x"]] }, { name: "B", rows: [["y"]] }], { types: true, header: false }));
    const item = (name: string, v: number) => `<config:config-item config:name="${name}" config:type="int">${v}</config:config-item>`;
    const settings = `<?xml version="1.0" encoding="UTF-8"?><office:document-settings xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:config="urn:oasis:names:tc:opendocument:xmlns:config:1.0"><office:settings><config:config-item-set config:name="ooo:view-settings"><config:config-item-map-indexed config:name="Views"><config:config-item-map-entry><config:config-item-map-named config:name="Tables"><config:config-item-map-entry config:name="A">${item("HorizontalSplitMode", 2)}${item("VerticalSplitMode", 2)}${item("HorizontalSplitPosition", 3)}${item("VerticalSplitPosition", 4)}</config:config-item-map-entry><config:config-item-map-entry config:name="B">${item("HorizontalSplitMode", 1)}${item("VerticalSplitMode", 1)}${item("HorizontalSplitPosition", 3000)}${item("VerticalSplitPosition", 900)}</config:config-item-map-entry></config:config-item-map-named></config:config-item-map-entry></config:config-item-map-indexed></config:config-item-set></office:settings></office:document-settings>`;
    const bytes = zipSync({ ...original, "settings.xml": strToU8(settings) });
    expect(readOds(bytes, { freeze: true }).sheets.map((s) => s.freeze)).toEqual([{ rows: 4, cols: 3 }, undefined]);
  });

  it("move with rows and columns inserted or deleted above or left of them", () => {
    let book = bookFromSheets([{ name: "S", rows: [["a", "b", "c"], ["1", "2", "3"], ["4", "5", "6"]] }]);
    book = setFreeze(book, 0, 2, 1);
    expect(book.sheets[0]!.freeze).toEqual({ rows: 2, cols: 1 });
    expect(insertDelete(book, 0, "row", 0, 3).sheets[0]!.freeze).toEqual({ rows: 5, cols: 1 });
    expect(insertDelete(book, 0, "row", 2, 3).sheets[0]!.freeze).toEqual({ rows: 2, cols: 1 });
    expect(insertDelete(book, 0, "row", 1, -4).sheets[0]!.freeze).toEqual({ rows: 1, cols: 1 });
    // Deleting the only frozen column leaves the rows frozen; deleting everything frozen unfreezes.
    expect(insertDelete(book, 0, "col", 0, -1).sheets[0]!.freeze).toEqual({ rows: 2, cols: 0 });
    expect(insertDelete(insertDelete(book, 0, "col", 0, -1), 0, "row", 0, -2).sheets[0]!.freeze).toBeUndefined();
    expect(setFreeze(book, 0, 0, 0).sheets[0]!.freeze).toBeUndefined();
    // Freezing as it already is changes nothing.
    expect(setFreeze(book, 0, 2, 1)).toBe(book);
  });
});
