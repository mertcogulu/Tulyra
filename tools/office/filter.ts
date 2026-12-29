/** A sheet's filter (Excel's AutoFilter): which rows of a table are shown, by what their cells hold. Read from a sheet's XML and written back. Own code. */
import { parseSqref } from "./conditional";
import { shiftBox, type MergedRange } from "./merges";
import { elements, localName, type XNode } from "./xml";

export const TESTS = ["equal", "notEqual", "greaterThan", "greaterThanOrEqual", "lessThan", "lessThanOrEqual"] as const;

/** A comparison; for (not) equal, text may have wildcards ("*a*" contains, "a*" begins with). */
export interface FilterTest {
  operator: (typeof TESTS)[number];
  value: string;
}

/** What one column's cells must be: among the values, dates and empty cells listed, or as one or two comparisons say. */
export interface FilterColumn {
  /** The column on the sheet. */
  col: number;
  /** Texts as shown, with English number formats. */
  values?: string[];
  /** Dates or their starts: "2026", "2026-03", "2026-03-05", "2026-03-05T10:30:00". */
  dates?: string[];
  blanks?: boolean;
  tests?: FilterTest[];
  /** Both comparisons must hold, not just one. */
  both?: boolean;
  /** Among the highest (or lowest) numbers of the column: so many of them, or so many in a hundred. */
  top?: TopFilter;
  /** Dates of a period, or numbers above or below the column's average. */
  period?: FilterPeriod;
  /** Cells with this fill colour, or text colour. */
  color?: ColorFilter;
}

export interface ColorFilter {
  /** "" for cells without a fill. Text without a colour of its own is black. */
  hex: string;
  font?: true;
}
export const AUTO_TEXT = "000000";
/** A colour filter; `hex` is null for no colour. */
export const colorFilter = (hex: string | null, font: boolean): ColorFilter => (font ? { hex: hex ?? AUTO_TEXT, font: true } : { hex: hex ?? "" });

const AROUND = ["today", "yesterday", "tomorrow", "thisWeek", "lastWeek", "nextWeek", "thisMonth", "lastMonth", "nextMonth", "thisQuarter", "lastQuarter", "nextQuarter", "thisYear", "lastYear", "nextYear", "yearToDate"] as const;
const YEARLY = ["Q1", "Q2", "Q3", "Q4", "M1", "M2", "M3", "M4", "M5", "M6", "M7", "M8", "M9", "M10", "M11", "M12"] as const;
/** Periods around today, and quarters and months of any year. */
export const DATE_PERIODS = [...AROUND, ...YEARLY];
export type DatePeriod = (typeof DATE_PERIODS)[number];
export type FilterPeriod = DatePeriod | "aboveAverage" | "belowAverage";
const PERIODS: readonly FilterPeriod[] = [...DATE_PERIODS, "aboveAverage", "belowAverage"];

export interface TopFilter {
  count: number;
  bottom?: true;
  percent?: true;
}

/** How many Excel takes. */
export const MAX_TOP = 500;
/** The highest or lowest so many, within what Excel takes; null for none. */
export function topFilter(count: number, bottom: boolean, percent: boolean): TopFilter | null {
  const n = Math.min(Math.floor(count), percent ? 100 : MAX_TOP);
  return n >= 1 ? { count: n, ...(bottom ? { bottom: true as const } : {}), ...(percent ? { percent: true as const } : {}) } : null;
}

export interface SheetFilter {
  /** The table with its header row, which is always shown. */
  range: MergedRange;
  /** The columns that hide rows; none: only the buttons are there. */
  columns: FilterColumn[];
}

/** Most values one column lists. */
const MAX_VALUES = 100_000;
const on = (v: string | undefined) => v === "1" || v === "true";
const kids = (n: XNode, name: string) => elements(n).filter((c) => localName(c.name) === name);
const PARTS = ["year", "month", "day", "hour", "minute", "second"] as const;
const LEADS = ["", "-", "-", "T", ":", ":"];

function dateStart(a: Record<string, string>): string | null {
  const last = PARTS.findIndex((p) => p === a.dateTimeGrouping);
  let out = "";
  for (let i = 0; i <= last; i++) {
    const n = Number(a[PARTS[i]!]);
    if (!Number.isInteger(n) || n < 0 || n > 9999) return null;
    out += LEADS[i]! + String(n).padStart(i ? 2 : 4, "0");
  }
  return out || null;
}

/** A sheet's filter. Columns filtered in ways not known here (icons) have no say; the rows they hid stay hidden. `colors` are those of the workbook's formats, null for none. */
export function readFilter(worksheet: XNode, colors: (string | null)[] = []): SheetFilter | undefined {
  const node = kids(worksheet, "autoFilter")[0];
  const range = node && parseSqref(node.attrs.ref ?? "")[0];
  if (!range) return undefined;
  const columns: FilterColumn[] = [];
  for (const n of kids(node, "filterColumn")) {
    const col = range.left + Number(n.attrs.colId);
    if (!(col >= range.left && col <= range.right) || columns.some((c) => c.col === col)) continue;
    const list = kids(n, "filters")[0];
    const custom = kids(n, "customFilters")[0];
    const ten = kids(n, "top10")[0];
    const dynamic = kids(n, "dynamicFilter")[0];
    const colored = kids(n, "colorFilter")[0];
    if (list) {
      const values = kids(list, "filter").flatMap((f) => f.attrs.val ?? []).slice(0, MAX_VALUES);
      const dates = kids(list, "dateGroupItem").flatMap((d) => dateStart(d.attrs) ?? []).slice(0, MAX_VALUES);
      if (values.length || dates.length || on(list.attrs.blank)) columns.push({ col, ...(values.length ? { values } : {}), ...(dates.length ? { dates } : {}), ...(on(list.attrs.blank) ? { blanks: true } : {}) });
    } else if (custom) {
      const tests = kids(custom, "customFilter").slice(0, 2).map((t): FilterTest => ({ operator: TESTS.find((o) => o === t.attrs.operator) ?? "equal", value: t.attrs.val ?? "" }));
      if (tests.length) columns.push({ col, tests, ...(on(custom.attrs.and) ? { both: true } : {}) });
    } else if (ten) {
      const top = topFilter(Number(ten.attrs.val), ten.attrs.top !== undefined && !on(ten.attrs.top), on(ten.attrs.percent));
      if (top) columns.push({ col, top });
    } else if (dynamic) {
      const period = PERIODS.find((p) => p === dynamic.attrs.type);
      if (period) columns.push({ col, period });
    } else if (colored) {
      const hex = colors[Number(colored.attrs.dxfId ?? NaN)];
      if (hex !== undefined) columns.push({ col, color: colorFilter(hex, colored.attrs.cellColor !== undefined && !on(colored.attrs.cellColor)) });
    }
  }
  return { range, columns };
}

/** A filter as XML; `esc` makes text safe, and `colorId` gives the number of a format with a colour. */
export function filterXml(f: SheetFilter, ref: (m: MergedRange) => string, esc: (s: string) => string, colorId: (hex: string) => number): string {
  const columns = [...f.columns].sort((a, b) => a.col - b.col).map((c) => {
    let body: string;
    if (c.top) body = `<top10${c.top.bottom ? ' top="0"' : ""}${c.top.percent ? ' percent="1"' : ""} val="${c.top.count}"/>`;
    else if (c.color) body = `<colorFilter dxfId="${colorId(c.color.hex)}"${c.color.font ? ' cellColor="0"' : ""}/>`;
    else if (c.period) body = `<dynamicFilter type="${c.period}"/>`;
    else if (c.tests) body = `<customFilters${c.both ? ' and="1"' : ""}>${c.tests.map((t) => `<customFilter${t.operator === "equal" ? "" : ` operator="${t.operator}"`} val="${esc(t.value)}"/>`).join("")}</customFilters>`;
    else {
      const dates = (c.dates ?? []).map((d) => {
        const parts = d.split(/[-T:]/).slice(0, 6);
        return `<dateGroupItem${parts.map((p, i) => ` ${PARTS[i]}="${Number(p)}"`).join("")} dateTimeGrouping="${PARTS[parts.length - 1]}"/>`;
      });
      body = `<filters${c.blanks ? ' blank="1"' : ""}>${(c.values ?? []).map((v) => `<filter val="${esc(v)}"/>`).join("")}${dates.join("")}</filters>`;
    }
    return `<filterColumn colId="${c.col - f.range.left}">${body}</filterColumn>`;
  });
  return `<autoFilter ref="${ref(f.range)}"${columns.length ? `>${columns.join("")}</autoFilter>` : "/>"}`;
}

interface Filtered {
  filter?: SheetFilter;
  hiddenRows?: number[];
}

/** The rows a sheet's filter hides: the hidden ones of its table, while a column filters. */
export function filteredRows(s: Filtered): number[] {
  const f = s.filter;
  return f?.columns.length ? (s.hiddenRows ?? []).filter((r) => r > f.range.top && r <= f.range.bottom) : [];
}

/** A sheet with other hidden rows; none: without the list. */
export function withHidden<T extends Filtered>(s: T, rows: number[]): T {
  const next = { ...s };
  if (rows.length) next.hiddenRows = rows;
  else delete next.hiddenRows;
  return next;
}

/** A sheet whose filter's table is shown whole again. */
export function showFiltered<T extends Filtered>(s: T): T {
  const hidden = new Set(filteredRows(s));
  return hidden.size ? withHidden(s, s.hiddenRows!.filter((r) => !hidden.has(r))) : s;
}

/**
 * A sheet's filter after rows or columns were inserted at `at` or (count below 0) deleted; `s` has its hidden
 * rows moved already. Without its header row the filter goes, and the rows it hid are shown.
 */
export function shiftFilter<T extends Filtered>(s: T, axis: "row" | "col", at: number, count: number): T {
  const f = s.filter;
  if (!f) return s;
  const range = shiftBox(f.range, axis, at, count);
  const header = axis === "row" && count < 0 && at <= f.range.top && at - count > f.range.top;
  const columns =
    axis === "row" ? f.columns : f.columns.flatMap((c) => (c.col < at ? c : count < 0 && c.col < at - count ? [] : { ...c, col: c.col + count }));
  // The hidden rows are looked up where the table is now.
  const moved = { ...s, filter: { range: range ?? f.range, columns: f.columns } };
  if (!range || header) {
    // Rows that went were hidden ones too; the ones left start where the header was.
    const next = range ? showFiltered({ ...moved, filter: { ...moved.filter, range: { ...range, top: range.top - 1 } } }) : axis === "col" ? showFiltered(moved) : moved;
    delete (next as Filtered).filter;
    return next;
  }
  const next = f.columns.length && !columns.length ? showFiltered(moved) : moved;
  return { ...next, filter: { range, columns } };
}
