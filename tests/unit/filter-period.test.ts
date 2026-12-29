import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DATE_PERIODS, readFilter, type FilterColumn, type FilterPeriod } from "../../tools/office/filter";
import { fixedFilter, periodDays, periodMonths } from "../../tools/office/filter-period";
import { readOds, writeOds } from "../../tools/office/ods";
import { draftColumn, filterDraft, setFilter } from "../../tools/office/sheet/filter";
import { Calculator, type EditBook } from "../../tools/office/sheet/model";
import { readXls, writeXls } from "../../tools/office/xls";
import { xlsFilterLeft } from "../../tools/office/xls-filter";
import { isoToSerial, readXlsx, writeXlsx } from "../../tools/office/xlsx";
import { parseXml } from "../../tools/office/xml";

const day = (iso: string) => isoToSerial(iso)!.serial;
const iso = (n: number) => new Date((n - 25_569) * 86_400_000).toISOString().slice(0, 10);
const days = (p: FilterPeriod, now: string) => periodDays(p, day(now))!.map(iso);

// A Thursday.
beforeEach(() => void vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 2, 5, 12) }));
afterEach(() => void vi.useRealTimers());

const range = { top: 0, left: 0, bottom: 6, right: 1 };
const rows = [["Day", "Qty"], ["2026-03-05", "1"], ["2026-03-01", "2"], ["2026-02-28", "3"], ["2025-03-31 23:30", "4"], ["46086", "100"], ["", "x"]];
const book: EditBook = { sheets: [{ name: "S", cells: rows }] };
const shown = (c: FilterColumn) => {
  const hidden = setFilter(book, 0, { range, columns: [c] }, new Calculator(book)).sheets[0]!.hiddenRows ?? [];
  return [1, 2, 3, 4, 5, 6].filter((r) => !hidden.includes(r));
};

describe("filters by periods and averages", () => {
  it("know the days of a period, across years", () => {
    expect(days("today", "2026-03-05")).toEqual(["2026-03-05", "2026-03-06"]);
    expect(days("yesterday", "2026-01-01")).toEqual(["2025-12-31", "2026-01-01"]);
    expect(days("tomorrow", "2026-12-31")).toEqual(["2027-01-01", "2027-01-02"]);
    expect(days("thisWeek", "2026-03-05")).toEqual(["2026-03-01", "2026-03-08"]);
    expect([days("thisWeek", "2026-03-01"), days("thisWeek", "2026-03-07")]).toEqual(Array(2).fill(["2026-03-01", "2026-03-08"]));
    expect([days("lastWeek", "2026-03-05"), days("nextWeek", "2026-03-05")]).toEqual([["2026-02-22", "2026-03-01"], ["2026-03-08", "2026-03-15"]]);
    expect([days("lastMonth", "2026-01-31"), days("nextMonth", "2026-12-31"), days("thisMonth", "2028-02-29")]).toEqual([["2025-12-01", "2026-01-01"], ["2027-01-01", "2027-02-01"], ["2028-02-01", "2028-03-01"]]);
    expect([days("lastQuarter", "2026-03-05"), days("thisQuarter", "2026-06-30"), days("nextQuarter", "2026-10-01")]).toEqual([["2025-10-01", "2026-01-01"], ["2026-04-01", "2026-07-01"], ["2027-01-01", "2027-04-01"]]);
    expect([days("lastYear", "2026-03-05"), days("thisYear", "2026-03-05"), days("nextYear", "2026-03-05"), days("yearToDate", "2026-03-05")]).toEqual([["2025-01-01", "2026-01-01"], ["2026-01-01", "2027-01-01"], ["2027-01-01", "2028-01-01"], ["2026-01-01", "2026-03-06"]]);
    expect([periodMonths("Q4"), periodMonths("M2"), periodMonths("today")]).toEqual([["10", "11", "12"], ["02"], null]);
    for (const p of DATE_PERIODS) expect(!periodMonths(p)).toBe(!!periodDays(p, 46_086));
  });

  it("show the rows of their period, or above and below the average", () => {
    expect([shown({ col: 0, period: "today" }), shown({ col: 0, period: "thisMonth" }), shown({ col: 0, period: "lastMonth" }), shown({ col: 0, period: "nextYear" })]).toEqual([[1], [1, 2], [3], []]);
    // A month of any year, up to its last minute; numbers that aren't shown as dates don't count.
    expect([shown({ col: 0, period: "M3" }), shown({ col: 0, period: "Q1" }), shown({ col: 0, period: "yearToDate" })]).toEqual([[1, 2, 4], [1, 2, 3, 4], [1, 2, 3]]);
    // The average is 22.
    expect([shown({ col: 1, period: "aboveAverage" }), shown({ col: 1, period: "belowAverage" })]).toEqual([[5], [1, 2, 3, 4]]);
    const empty: EditBook = { sheets: [{ name: "S", cells: [["h"], ["x"]] }] };
    expect(setFilter(empty, 0, { range: { top: 0, left: 0, bottom: 1, right: 0 }, columns: [{ col: 0, period: "aboveAverage" }] }, new Calculator(empty)).sheets[0]!.hiddenRows).toEqual([1]);
  });

  it("go through the panel and XLSX files", () => {
    for (const period of [...DATE_PERIODS, "aboveAverage", "belowAverage"] as const) {
      expect(draftColumn(filterDraft({ col: 0, period }, []), 0, [])).toEqual({ col: 0, period });
      const bytes = writeXlsx([{ name: "S", rows, filter: { range, columns: [{ col: 0, period }] } }], { numbers: true, header: false });
      expect(readXlsx(bytes, { filter: true }).sheets[0]!.filter!.columns).toEqual([{ col: 0, period }]);
    }
    const read = (type: string) => readFilter(parseXml(`<worksheet><autoFilter ref="A1:A9"><filterColumn colId="0"><dynamicFilter type="${type}" val="46054" maxVal="46082"/></filterColumn></autoFilter></worksheet>`).children[0] as never)!.columns;
    expect([read("lastMonth"), read("null"), read("M13")]).toEqual([[{ col: 0, period: "lastMonth" }], [], []]);
  });

  it("become dates and numbers in ODS and XLS files", () => {
    const between = (a: string, b: string) => ({ tests: [{ operator: "greaterThanOrEqual", value: String(day(a)) }, { operator: "lessThan", value: String(day(b)) }], both: true });
    const filter = { range, columns: [{ col: 0, period: "lastMonth" as const }, { col: 1, period: "aboveAverage" as const }] };
    const settled = [{ col: 0, ...between("2026-02-01", "2026-03-01") }, { col: 1, tests: [{ operator: "greaterThan", value: "22" }] }];
    expect(fixedFilter(filter, rows).columns).toEqual(settled);
    const sheets = [{ name: "S", rows, filter }];
    expect(readOds(writeOds(sheets, { types: true, header: false }), { filter: true }).sheets[0]!.filter!.columns).toEqual(settled);
    expect(readXls(writeXls(sheets, { types: true, header: false, styles: true }), { filter: true }).sheets[0]!.filter!.columns).toEqual(settled);
    expect(xlsFilterLeft(filter)).toBe(0);
    // Months of any year are the ones the cells have.
    const months = (period: FilterPeriod) => ({ range, columns: [{ col: 0, period }] });
    expect(fixedFilter(months("Q1"), rows).columns).toEqual([{ col: 0, dates: ["2025-03", "2026-02", "2026-03"] }]);
    expect(fixedFilter(months("M7"), rows).columns).toEqual([{ col: 0, dates: ["1900-07"] }]);
    expect(xlsFilterLeft(months("Q1"))).toBe(1);
    const other = { range, columns: [{ col: 1, values: ["1"] }] };
    expect(fixedFilter(other, rows)).toBe(other);
  });
});
