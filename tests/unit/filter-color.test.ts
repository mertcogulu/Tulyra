import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import type { FilterColumn } from "../../tools/office/filter";
import { readOds, writeOds } from "../../tools/office/ods";
import { convertSheets } from "../../tools/office/sheet/convert";
import { draftColumn, filterColors, filterDraft, filterItems, setFilter } from "../../tools/office/sheet/filter";
import { Calculator, type EditBook } from "../../tools/office/sheet/model";
import { readXls, writeXls } from "../../tools/office/xls";
import { xlsFilterLeft } from "../../tools/office/xls-filter";
import { readXlsx, writeXlsx, type Sheet } from "../../tools/office/xlsx";

const range = { top: 0, left: 0, bottom: 5, right: 1 };
const rows = [["h", "i"], ["a", "1"], ["b", "2"], ["c", "3"], ["d", "4"], ["e", "5"]];
const styles = [[{ bold: true as const }], [{ fill: "FFFF00" }], [{ color: "FF0000" }], [{ fill: "FFFF00", color: "000000" }], [{ link: "https://example.com/" }]];
const rule = { ranges: [{ top: 1, left: 1, bottom: 5, right: 1 }], type: "cellIs" as const, attrs: { operator: "greaterThan" }, formulas: ["=3"], look: { fill: "00B050" } };
const book: EditBook = { sheets: [{ name: "S", cells: rows, styles, conditional: [rule] }] };
const filtered = (...columns: FilterColumn[]) => setFilter(book, 0, { range, columns }, new Calculator(book));
const shown = (...columns: FilterColumn[]) => {
  const hidden = filtered(...columns).sheets[0]!.hiddenRows ?? [];
  return [1, 2, 3, 4, 5].filter((r) => !hidden.includes(r));
};
const columns: FilterColumn[] = [{ col: 0, color: { hex: "FFFF00" } }, { col: 1, color: { hex: "000000", font: true } }];
const more: FilterColumn[] = [{ col: 0, color: { hex: "" } }, { col: 1, color: { hex: "FF0000", font: true } }];
const sheet = (list: FilterColumn[]): Sheet => ({ name: "S", rows, styles, conditional: [rule], filter: { range, columns: list } });
const all = { styles: true, filter: true, conditional: true };

describe("filters by colour", () => {
  it("show the rows whose cells have it, by rules too", () => {
    expect([shown(columns[0]!), shown(more[0]!), shown({ col: 0, color: { hex: "123456" } })]).toEqual([[1, 3], [2, 4, 5], []]);
    expect([shown({ col: 0, color: { hex: "FF0000", font: true } }), shown({ col: 0, color: { hex: "000000", font: true } }), shown({ col: 0, color: { hex: "0563C1", font: true } })]).toEqual([[2], [1, 3, 5], [4]]);
    expect([shown({ col: 1, color: { hex: "00B050" } }), shown({ col: 1, color: { hex: "00B050" } }, more[0]!)]).toEqual([[4, 5], [4, 5]]);
  });

  it("offer the colours of a column and come back to the panel", () => {
    const bk = filtered(columns[0]!);
    const calc = new Calculator(bk);
    expect(filterColors(bk, calc, 0, 0)).toEqual({ fill: ["FFFF00", ""], font: ["000000", "FF0000", "0563C1"] });
    expect(filterColors(bk, calc, 0, 1)).toEqual({ fill: ["", "00B050"], font: ["000000"] });
    expect(filterItems(bk, calc, 0, 1, (r, c) => rows[r]![c]!, "en").map((x) => x.key)).toEqual(["1", "3"]);
    for (const c of [...columns, ...more]) expect(draftColumn(filterDraft(c, []), c.col, [])).toEqual(c);
  });

  it("are the same after saving in XLSX and ODS and between them", () => {
    for (const list of [columns, more]) {
      const x = readXlsx(writeXlsx([sheet(list)], { numbers: true, header: false }), all).sheets[0]!;
      const o = readOds(writeOds([sheet(list)], { types: true, header: false }), all).sheets[0]!;
      expect([x.filter!.columns, o.filter!.columns]).toEqual([list, list]);
      // The rules' formats have numbers of their own.
      expect(x.conditional![0]!.look).toEqual({ fill: "00B050" });
      const again = convertSheets([o], "xlsx", { formulas: true, formatting: true, header: false, freeze: false }).sheets;
      expect(readXlsx(writeXlsx(again, { numbers: true, header: false }), all).sheets[0]!.filter!.columns).toEqual(list);
    }
  });

  it("are left out of XLS files and counted", () => {
    const f = { range, columns: [columns[0]!, { col: 1, values: ["1"] }] };
    expect(xlsFilterLeft(f)).toBe(1);
    expect(readXls(writeXls([{ name: "S", rows, filter: f }], { types: true, header: false, styles: true }), { filter: true }).sheets[0]!.filter!.columns).toEqual([{ col: 1, values: ["1"] }]);
  });

  it("read other ways of writing the colour, and skip what is damaged", () => {
    const files = unzipSync(writeXlsx([sheet([columns[0]!])], { numbers: true, header: false }));
    const read = (dxf: string, attrs = "") => {
      const next = { ...files };
      const styleXml = strFromU8(files["xl/styles.xml"]!);
      next["xl/styles.xml"] = strToU8(styleXml.replace(/<dxfs[\s\S]*<\/dxfs>/, `<dxfs count="1">${dxf}</dxfs>`));
      next["xl/worksheets/sheet1.xml"] = strToU8(strFromU8(files["xl/worksheets/sheet1.xml"]!).replace(/<colorFilter[^>]*>/, `<colorFilter dxfId="0" ${attrs}/>`));
      return readXlsx(zipSync(next), all).sheets[0]!.filter!.columns[0]?.color;
    };
    const fill = (inner: string) => `<dxf><fill><patternFill patternType="solid">${inner}</patternFill></fill></dxf>`;
    expect(read(fill('<fgColor rgb="FF92D050"/><bgColor rgb="FF000000"/>'))).toEqual({ hex: "92D050" });
    expect(read(fill('<bgColor rgb="FF92D050"/>'), 'cellColor="0"')).toEqual({ hex: "92D050", font: true });
    expect(read('<dxf><font><color rgb="FFFF0000"/></font></dxf>', 'cellColor="false"')).toEqual({ hex: "FF0000", font: true });
    expect([read("<dxf/>"), read("<dxf/>", 'cellColor="0"')]).toEqual([{ hex: "" }, { hex: "000000", font: true }]);
    expect(read("")).toBeUndefined();
    const ods = unzipSync(writeOds([sheet([columns[0]!])], { types: true, header: false }));
    const odf = (from: string, to: string) => readOds(zipSync({ ...ods, "content.xml": strToU8(strFromU8(ods["content.xml"]!).replace(from, to)) }), all).sheets[0]!.filter!.columns;
    expect(strFromU8(ods["content.xml"]!)).toContain("xmlns:loext=");
    expect([odf('"#ffff00" table:operator', '"red" table:operator'), odf('"background-color"', '"icon"')]).toEqual([[], []]);
  });
});
