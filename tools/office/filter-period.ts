/** Filters for periods around today, months, quarters and averages (Excel's dynamic filters), and what they stand for in formats without them. Own code. */
import type { FilterColumn, FilterPeriod, SheetFilter } from "./filter";
import { numberText } from "./sheet/formula";
import { asNumber, isoToSerial } from "./xlsx";

/** Today as a serial number, by the clock of this computer. */
export const today = () => Math.floor((Date.now() - new Date().getTimezoneOffset() * 60_000) / 86_400_000) + 25_569;

/** The months ("01" to "12") of a month or quarter of any year; null for other periods. */
export function periodMonths(p: FilterPeriod): string[] | null {
  const m = /^([MQ])(\d+)$/.exec(p);
  if (!m) return null;
  const n = Number(m[2]);
  return (m[1] === "M" ? [n] : [n * 3 - 2, n * 3 - 1, n * 3]).map((x) => String(x).padStart(2, "0"));
}

/** The first day of a period around `now` and the day after its last; null for periods of any year and averages. Weeks start on Sunday, as in Excel. */
export function periodDays(p: FilterPeriod, now: number): [number, number] | null {
  const day = new Date((now - 25_569) * 86_400_000);
  const [year, month] = [day.getUTCFullYear(), day.getUTCMonth()];
  const start = (y: number, m: number) => Date.UTC(y, m, 1) / 86_400_000 + 25_569;
  if (p === "yearToDate") return [start(year, 0), now + 1];
  const single = { yesterday: -1, today: 0, tomorrow: 1 }[p as string];
  if (single !== undefined) return [now + single, now + single + 1];
  const m = /^(last|this|next)(Week|Month|Quarter|Year)$/.exec(p);
  if (!m) return null;
  const step = m[1] === "last" ? -1 : m[1] === "next" ? 1 : 0;
  if (m[2] === "Week") {
    const sunday = now - ((now - 1) % 7) + step * 7;
    return [sunday, sunday + 7];
  }
  const months = m[2] === "Month" ? 1 : m[2] === "Quarter" ? 3 : 12;
  const first = Math.floor(month / months) * months + step * months;
  return [start(year, first), start(year, first + months)];
}

export const average = (numbers: number[]) => (numbers.length ? numbers.reduce((a, b) => a + b, 0) / numbers.length : null);

/** A column's period as comparisons or dates that hold for the cells as they are today. */
function fixed(c: FilterColumn, range: SheetFilter["range"], rows: string[][], now: number): FilterColumn {
  const p = c.period!;
  const cells = rows.slice(range.top + 1, range.bottom + 1).map((r) => r[c.col] ?? "");
  const months = periodMonths(p);
  if (months) {
    const found = new Set(cells.flatMap((x) => (/^\d{4}-\d\d-/.test(x) && months.includes(x.slice(5, 7)) ? x.slice(0, 7) : [])));
    // With no such date, one that no cell has: nothing is shown then either.
    return { col: c.col, dates: found.size ? [...found].sort() : [`1900-${months[0]}`] };
  }
  const days = periodDays(p, now);
  if (days) return { col: c.col, tests: [{ operator: "greaterThanOrEqual", value: String(days[0]) }, { operator: "lessThan", value: String(days[1]) }], both: true };
  const mean = average(cells.flatMap((x) => asNumber(x) ?? isoToSerial(x)?.serial ?? []));
  return { col: c.col, tests: [{ operator: p === "belowAverage" ? "lessThan" : "greaterThan", value: numberText(mean ?? 0) }] };
}

/** A filter without periods and averages, for formats that only know values and comparisons. */
export function fixedFilter(f: SheetFilter, rows: string[][], now = today()): SheetFilter {
  return f.columns.some((c) => c.period) ? { ...f, columns: f.columns.map((c) => (c.period ? fixed(c, f.range, rows, now) : c)) } : f;
}
