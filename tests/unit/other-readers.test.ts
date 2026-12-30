import { strFromU8, unzipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { readCfb } from "@/tools/office/cfb";
import { writeDocx } from "@/tools/office/docx-writer";
import { NO_FILE } from "@/tools/office/sheet-pictures";
import type { SheetChart } from "@/tools/office/sheet-charts";
import { readXls, writeXls } from "@/tools/office/xls";
import { writeXlsx, type Sheet } from "@/tools/office/xlsx";

/** The ROW records of the first sheet: each row's number, height in twentieths of a point, and whether it was set by hand. */
function rowRecords(file: Uint8Array): [number, number, boolean][] {
  const book = readCfb(file).read("Workbook")!;
  const view = new DataView(book.buffer, book.byteOffset, book.byteLength);
  const out: [number, number, boolean][] = [];
  let starts = 0;
  for (let at = 0; at + 4 <= book.length; at += 4 + view.getUint16(at + 2, true)) {
    const type = view.getUint16(at, true);
    if (type === 0x0809) starts++;
    if (type === 0x0208 && starts === 2) out.push([view.getUint16(at + 4, true), view.getUint16(at + 10, true), !!(view.getUint16(at + 16, true) & 0x40)]);
  }
  return out;
}

describe("what other programs need in written files (found with macOS Quick Look)", () => {
  it("XLS files have a record for every row with cells, high enough for its text", () => {
    const sheet: Sheet = { name: "S", rows: [["a"], ["b"], [""], ["big"], ["x\ny"]], heights: [24], styles: [[], [], [], [{ size: 20 }], [{ wrap: true }]] };
    const file = writeXls([sheet], { types: true, header: false, styles: true });
    expect(rowRecords(file)).toEqual([
      [0, 480, true],
      [1, 255, false],
      [3, 510, false],
      [4, 510, false],
    ]);
    // Read as from Excel's files: rows made higher for their text keep that height.
    expect(readXls(file, { heights: true, styles: true } as Parameters<typeof readXls>[1]).sheets[0]!.heights).toEqual([24, 0, 0, 25.5, 25.5]);
  });

  it("XLSX charts have their frame's size and a copy of their cells' values", () => {
    const chart: SheetChart = { type: "column", series: [{ values: "=Data!$B$2:$B$4", name: "=Data!$B$1", cats: "=Data!$A$2:$A$4" }, { values: "=Gone!$B$2:$B$4" }, { values: "=Data!$A$1:$Z$90000" }] };
    const sheet: Sheet = { name: "Data", rows: [["Day", "Cups"], ["2024-03-01", "5"], ["2024-03-02", ""], ["2024-03-03", "6.5"]], pictures: [{ row: 5, col: 0, dx: 0, dy: 0, width: 300, height: 200, bytes: NO_FILE, chart }] };
    const parts = unzipSync(writeXlsx([sheet], { numbers: true, header: false, dates: true }));
    expect(strFromU8(parts["xl/drawings/drawing1.xml"]!)).toContain('<xdr:xfrm><a:off x="0" y="0"/><a:ext cx="2857500" cy="1905000"/></xdr:xfrm>');
    const xml = strFromU8(parts["xl/charts/chart1.xml"]!);
    expect(xml).toContain('<c:strCache><c:ptCount val="1"/><c:pt idx="0"><c:v>Cups</c:v></c:pt></c:strCache>');
    expect(xml).toContain('<c:pt idx="2"><c:v>2024-03-03</c:v></c:pt></c:strCache>');
    expect(xml).toContain('<c:numCache><c:formatCode>General</c:formatCode><c:ptCount val="3"/><c:pt idx="0"><c:v>5</c:v></c:pt><c:pt idx="2"><c:v>6.5</c:v></c:pt></c:numCache>');
    // Sheets that are gone and very large ranges have none.
    expect(xml.match(/Cache>/g)).toHaveLength(6);
  });

  it("DOCX files give the body font in the Normal style too", () => {
    const styles = strFromU8(unzipSync(writeDocx([{ type: "p", heading: 0, runs: [{ text: "x" }] }], new Map(), { font: "Georgia", size: 12 }))["word/styles.xml"]!);
    expect(styles).toMatch(/<w:name w:val="Normal"\/><w:qFormat\/><w:rPr><w:rFonts w:ascii="Georgia"[^>]*\/><w:sz w:val="24"\/>/);
  });
});
