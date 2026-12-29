import { describe, expect, it } from "vitest";
import { tidyMerges } from "../../tools/office/merges";
import { readXls, writeXls } from "../../tools/office/xls";
import { readLink, XlsNotes } from "../../tools/office/xls-style";
import { makePalette } from "../../tools/office/xls-write";
import { codes, w16, w32, xlsFile, xlsStyledFile } from "./xls-builder";

describe("formatting of XLS files", () => {
  it("is read with links, notes, sizes, hidden lines, frozen panes and merged cells", () => {
    const { sheets, info } = readXls(xlsStyledFile(), { styles: true });
    const [sheet] = sheets;
    expect(sheet!.rows).toEqual([["Title", "", "", ""], ["Hidden", "", "", ""], ["0.5", "", "", ""], ["Link", "", "", "Place"]]);
    const title = { bold: true, italic: true, strike: true, underline: true, color: "123456", size: 14, font: "Georgia", align: "center", valign: "middle", wrap: true, fill: "FFFF99" };
    const box = { borderLeft: "thin 123456", borderRight: "double 123456", borderTop: "medium 123456", borderBottom: "slantDashDot 123456", numFmt: "0.00%" };
    const right = { align: "right", valign: "top", fill: "CCFFCC" };
    expect(sheet!.styles).toEqual([
      [title, title],
      [],
      [{ ...box, note: "Check this" }, box, undefined, right],
      // The row's own formatting reaches cells the file doesn't list.
      [{ link: "https://example.com/" }, right, right, { link: "#Styled!A1" }],
    ]);
    expect(sheet!.widths).toEqual([20, 20, 10]);
    expect(sheet!.heights).toEqual([30]);
    expect(sheet!.hiddenRows).toEqual([1]);
    expect(sheet!.hiddenCols).toEqual([2]);
    expect(sheet!.freeze).toEqual({ rows: 1, cols: 1 });
    expect(sheet!.merges).toEqual([{ top: 0, left: 0, bottom: 0, right: 1 }]);
    expect(info.merged).toBe(1);
  });

  it("is left out unless asked for, and plain cells have none", () => {
    expect(Object.keys(readXls(xlsStyledFile()).sheets[0]!).sort()).toEqual(["name", "rows"]);
    expect(readXls(xlsFile(), { styles: true }).sheets[1]!.styles).toBeUndefined();
  });

  it("damaged links and notes give nothing", () => {
    const head = [...new Array(24).fill(0), ...w32(2)];
    for (const tail of [[], w32(1), [...w32(0x101), ...w32(0xffffff)], [...w32(8), ...w32(3), 65], [...w32(0x109), ...w32(11), ...codes("javascript:").flatMap(w16), ...w32(0)]]) expect(readLink(Uint8Array.from([...head, ...tail]))).toBeUndefined();
    const notes = new XlsNotes();
    notes.add(0x001c, Uint8Array.from([0, 0, 0, 0, 0, 0, 9, 0]));
    notes.add(0x003c, Uint8Array.from([0, 65]));
    expect(notes.list()).toEqual([]);
  });

  it("merged ranges are sorted out quickly", () => {
    const start = performance.now();
    const list = Array.from({ length: 200_000 }, (_, i) => ({ top: i % 60_000, bottom: 65_535, left: i % 200, right: 255 }));
    expect(tidyMerges(list, 65_536, 256)!.length).toBeGreaterThan(0);
    const rows = Array.from({ length: 60_000 }, (_, i) => ({ top: i, bottom: i, left: 0, right: 3 }));
    expect(tidyMerges([...rows, ...rows], 65_536, 256)).toEqual(rows);
    expect(performance.now() - start).toBeLessThan(4000);
  });
});

describe("formatting written to XLS files", () => {
  const save = { types: true, header: false, styles: true };
  it("is read back as it was", () => {
    const [sheet] = readXls(xlsStyledFile(), { styles: true }).sheets;
    const back = readXls(writeXls([sheet!], save), { styles: true }).sheets[0]!;
    // Notes aren't written.
    const plain = sheet!.styles!.map((line) => line.map((st) => (st?.note ? { ...st, note: undefined } : st)));
    expect(back).toEqual({ ...sheet, styles: plain });
  });

  it("keeps dates, own number formats, mail links and cells past the values", () => {
    const styles = [
      [{ numFmt: "d mmmm yyyy" }, { bold: true as const }, { numFmt: "#,##0.00 \u20ba" }, { link: "mailto:a@example.com" }],
      [undefined, undefined, undefined, undefined, { fill: "ABCDEF" }],
    ];
    const rows = [["2024-03-01", "2024-03-01 10:30:00", "1234.5", "Mail"], ["14:30:00", "TRUE", "x", "", ""]];
    const back = readXls(writeXls([{ name: "S", rows, styles }], save), { styles: true }).sheets[0]!;
    expect(back.rows).toEqual([["2024-03-01", "2024-03-01 10:30:00", "1234.5", "Mail"], ["14:30:00", "TRUE", "x", ""]].map((r) => r));
    expect(back.styles![0]).toEqual(styles[0]);
  });

  it("leaves files without it as they were", () => {
    const sheet = { name: "S", rows: [["a", "1"]] };
    expect(writeXls([{ ...sheet, styles: [[{ bold: true }]], widths: [30], merges: [{ top: 0, left: 0, bottom: 1, right: 1 }] }], { types: true, header: false })).toEqual(writeXls([sheet], { types: true, header: false }));
    expect(writeXls([sheet], save)).toEqual(writeXls([sheet], { types: true, header: false }));
  });

  it("fits any number of colours and looks", () => {
    const hex = (i: number) => (i * 4099 + 16).toString(16).padStart(6, "0").toUpperCase();
    const { palette, index } = makePalette(["FF0000", "123456"]);
    expect(palette[index("123456") - 8]).toBe("123456");
    expect(palette[index("FF0000") - 8]).toBe("FF0000");
    expect(makePalette(Array.from({ length: 300 }, (_, i) => hex(i))).palette).toHaveLength(56);
    const rows = Array.from({ length: 5000 }, (_, r) => [String(r)]);
    const back = readXls(writeXls([{ name: "S", rows, styles: rows.map((_, r) => [{ size: 5 + (r % 700) / 2, fill: hex(r % 900) }]) }], save), { styles: true }).sheets[0]!;
    expect(back.rows).toEqual(rows);
    expect(back.styles![0]![0]!.size).toBe(5);
  });
});
