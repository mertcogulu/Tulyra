import { describe, expect, it } from "vitest";
import type { FilterColumn, SheetFilter } from "../../tools/office/filter";
import { convertSheets } from "../../tools/office/sheet/convert";
import { readXls, writeXls } from "../../tools/office/xls";
import { filterRecords, XlsFilter, xlsFilterLeft } from "../../tools/office/xls-filter";
import type { Sheet } from "../../tools/office/xlsx";

const range = { top: 1, left: 2, bottom: 8, right: 12 };
const save = (sheets: Sheet[]) => writeXls(sheets, { types: true, header: false, styles: true });
const through = (filter: SheetFilter, more: Partial<Sheet> = {}) => readXls(save([{ name: "S", rows: [["1"]], filter, ...more }]), { filter: true, styles: true, page: true }).sheets[0]!;

describe("filters in XLS files", () => {
  it("come back as they were", () => {
    const columns: FilterColumn[] = [
      { col: 2, values: ["Çay"] },
      { col: 3, values: ["5", "kahve"] },
      { col: 4, values: ["x"], blanks: true },
      { col: 5, blanks: true },
      { col: 6, tests: [{ operator: "equal", value: "*a*" }] },
      { col: 7, tests: [{ operator: "greaterThanOrEqual", value: "-1.5" }, { operator: "lessThan", value: "70000" }], both: true },
      { col: 8, tests: [{ operator: "notEqual", value: " " }] },
      { col: 9, tests: [{ operator: "notEqual", value: "a" }, { operator: "greaterThan", value: "m" }] },
      { col: 10, tests: [{ operator: "lessThanOrEqual", value: "3" }] },
      { col: 12, tests: [{ operator: "notEqual", value: "3" }, { operator: "notEqual", value: " " }], both: true },
    ];
    expect(xlsFilterLeft({ range, columns })).toBe(0);
    expect(through({ range, columns }).filter).toEqual({ range, columns });
    expect(through({ range, columns: [] }).filter).toEqual({ range, columns: [] });
  });

  it("stand beside notes, print areas and hidden rows, on their own sheet", () => {
    const filter = { range: { top: 0, left: 0, bottom: 3, right: 1 }, columns: [{ col: 0, values: ["a"] }] };
    const page = { areas: [{ top: 0, left: 0, bottom: 1, right: 1 }] };
    const rows = [["h", "i"], ["a", "1"], ["b", "2"], ["a", "3"]];
    const back = readXls(save([{ name: "One", rows: [["x"]] }, { name: "Two", rows, filter, page, hiddenRows: [2], styles: [[{ note: "Hi" }]] }]), { filter: true, styles: true, page: true, formulas: true }).sheets;
    expect(back[0]!.filter).toBeUndefined();
    expect([back[1]!.filter, back[1]!.page, back[1]!.hiddenRows, back[1]!.styles![0]![0]!.note, back[1]!.rows]).toEqual([filter, page, [2], "Hi", rows]);
    expect(readXls(save([{ name: "S", rows, filter }])).sheets[0]!.filter).toBeUndefined();
  });

  it("leave out columns that ask for more than the format holds", () => {
    const columns: FilterColumn[] = [
      { col: 2, values: ["a", "b", "c"] },
      { col: 3, values: ["a", "b"], blanks: true },
      { col: 4, dates: ["2026-03"] },
      { col: 5, values: ["what?"] },
      { col: 6, values: ["x".repeat(256)] },
      { col: 7, values: ["kept"] },
    ];
    expect(xlsFilterLeft({ range, columns })).toBe(5);
    expect(through({ range, columns }).filter).toEqual({ range, columns: [{ col: 7, values: ["kept"] }] });
    expect(through({ range: { ...range, bottom: 100_000 }, columns: [] }).filter!.range.bottom).toBe(65_535);
    expect(xlsFilterLeft({ range: { ...range, right: 300 }, columns: [] })).toBe(1);
    expect(filterRecords({ range: { ...range, right: 300 }, columns: [] })).toEqual([]);
  });

  it("are kept by the converter", () => {
    const filter = { range: { top: 0, left: 0, bottom: 1, right: 0 }, columns: [{ col: 0, values: ["a"] }] };
    const out = convertSheets([{ name: "S", rows: [["h"], ["a"]], filter }], "xls", { formulas: true, formatting: true, header: false, freeze: false });
    expect(readXls(save(out.sheets), { filter: true }).sheets[0]!.filter).toEqual(filter);
  });

  it("read numbers stored short, true and false, a top ten, and skip what is damaged", () => {
    const read = (d: Uint8Array) => {
      const f = new XlsFilter((v) => v >> 2);
      f.add(0x009d, new Uint8Array(2));
      f.add(0x009e, d);
      return f.list(range)!.columns;
    };
    const body = (flags: number, ...doper: number[]) => Uint8Array.from([0, 0, flags & 0xff, flags >> 8, ...doper, ...new Array<number>(20 - doper.length).fill(0)]);
    expect(read(body(0, 2, 4, 14, 0, 0, 0))).toEqual([{ col: 2, tests: [{ operator: "greaterThan", value: "3" }] }]);
    expect(read(body(4, 8, 2, 0, 1))).toEqual([{ col: 2, values: ["TRUE"] }]);
    expect(read(body(0x0530, 4, 6))).toEqual([{ col: 2, top: { count: 10 } }]);
    expect(read(body(0x0030, 4, 6))).toEqual([]);
    expect(read(body(0))).toEqual([]);
    expect(read(body(0, 6, 2, 0, 0, 0, 0, 9))).toEqual([]);
    const [, , [, good]] = filterRecords({ range, columns: [{ col: 2, values: ["abc"] }] }) as [unknown, unknown, [number, Uint8Array]];
    expect(read(good)).toEqual([{ col: 2, values: ["abc"] }]);
    for (let n = 0; n < good.length; n++) expect(read(good.slice(0, n))).toEqual([]);
    expect(new XlsFilter((v) => v).list(range)).toBeUndefined();
  });
});
