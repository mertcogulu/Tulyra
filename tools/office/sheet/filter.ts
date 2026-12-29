/** Filtering rows in the spreadsheet editor (unit-tested), as Excel's AutoFilter does; the filter itself is in ../filter.ts. */
import { LINK_COLOR } from "../cell-style";
import { Conditional } from "./conditional";
import { average, periodDays, periodMonths, today } from "../filter-period";
import { AUTO_TEXT, colorFilter, DATE_PERIODS, MAX_TOP, topFilter, type DatePeriod, filteredRows, showFiltered, withHidden, type FilterColumn, type FilterTest, type SheetFilter } from "../filter";
import { mapRule, anchorOf } from "../conditional";
import type { MergedRange } from "../merges";
import { formatNumber, isDateCode } from "../num-format";
import { isoToSerial, tidyHidden } from "../xlsx";
import { MAX_ROWS, shiftFormula, wildTest, type Scalar } from "./formula";
import { fileText, isFormula, literalCell, sheetSize, type Calculator, type EditBook, type EditSheet } from "./model";
import { currentRegion } from "./sort";

/** What a filter sees of a cell. */
export interface FilterCell {
  value: Scalar;
  /** What the cell shows, with English number formats, as files have it; "" for an empty cell. */
  text: string;
  /** For a date: "2026-03-05", with its time when it has one. */
  date?: string;
}

/** A code for dates, not just times of day. */
const showsDay = (code: string) => isDateCode(code) && /[yd]/i.test(code.replace(/"[^"]*"|\\.|\[[^\]]*\]/g, ""));

const isoDate = (n: number) => {
  const iso = new Date(Math.round((n - 25_569) * 86_400) * 1000).toISOString();
  return Number.isInteger(n) ? iso.slice(0, 10) : iso.slice(0, 19);
};

export function filterCell(book: EditBook, calc: Calculator, sheet: number, row: number, col: number): FilterCell {
  const s = book.sheets[sheet]!;
  const raw = s.cells[row]?.[col] ?? "";
  if (raw === "") return { value: null, text: "" };
  const shown = calc.display(sheet, row, col);
  const note = isFormula(raw) ? calc.note(sheet, row, col) : null;
  // A formula that isn't worked out here has the value its file gave it.
  const value = note === "kept" || (note !== null && typeof note === "object") ? literalCell(fileText(shown)) : calc.value(sheet, row, col);
  if (typeof value !== "number") return { value, text: shown };
  const code = s.styles?.[row]?.[col]?.numFmt;
  const day = code ? showsDay(code) : !!isoToSerial(shown) && value >= 1;
  return { value, text: (code && formatNumber(value, code, "en")?.text) || shown, ...(day && value >= 61 && value < 2_958_466 ? { date: isoDate(value) } : {}) };
}

const collator = new Intl.Collator(undefined, { sensitivity: "accent" });

function tester({ operator, value }: FilterTest): (c: FilterCell) => boolean {
  const limit = literalCell(value);
  if (operator === "equal" || operator === "notEqual") {
    const wild = wildTest(value);
    // Excel says "not empty" as not equal to a space.
    const same = value.trim() === "" ? (c: FilterCell) => c.text === "" : (c: FilterCell) => (typeof limit === "number" && c.value === limit) || (c.text !== "" && wild(c.text));
    return operator === "equal" ? same : (c) => !same(c);
  }
  return (c) => {
    let order: number;
    if (typeof limit === "number" && typeof c.value === "number") order = c.value - limit;
    else if (typeof limit === "string" && typeof c.value === "string" && c.text !== "") order = collator.compare(c.value, limit);
    else return false;
    return operator === "greaterThan" ? order > 0 : operator === "lessThan" ? order < 0 : operator === "greaterThanOrEqual" ? order >= 0 : order <= 0;
  };
}

/** Whether a column lets a cell's row be shown. */
export function columnTest(column: FilterColumn): (c: FilterCell) => boolean {
  if (column.tests) {
    const tests = column.tests.map(tester);
    return column.both ? (c) => tests.every((t) => t(c)) : (c) => tests.some((t) => t(c));
  }
  const values = new Set((column.values ?? []).map((v) => v.toLowerCase()));
  const dates = new Set(column.dates);
  const lengths = [...new Set((column.dates ?? []).map((d) => d.length))];
  return (c) => {
    if (c.text === "") return !!column.blanks;
    if (c.date && lengths.some((n) => dates.has(c.date!.slice(0, n)))) return true;
    return values.has(c.text.toLowerCase()) || (typeof c.value === "number" && values.has(String(c.value)));
  };
}

/** Whether a column of a table lets a cell's row be shown; the highest, lowest and average are looked up among all its numbers, those equal to the last included. */
function passing(book: EditBook, calc: Calculator, sheet: number, range: MergedRange, column: FilterColumn): (c: FilterCell) => boolean {
  const { top, period } = column;
  if (!top && !period) return columnTest(column);
  const months = period && periodMonths(period);
  if (months) return (c) => !!c.date && months.includes(c.date.slice(5, 7));
  const days = period && periodDays(period, today());
  if (days) return (c) => !!c.date && typeof c.value === "number" && c.value >= days[0] && c.value < days[1];
  const numbers: number[] = [];
  for (let r = range.top + 1; r <= Math.min(range.bottom, book.sheets[sheet]!.cells.length - 1); r++) {
    const { value } = filterCell(book, calc, sheet, r, column.col);
    if (typeof value === "number") numbers.push(value);
  }
  if (!top) {
    const mean = average(numbers);
    return (c) => typeof c.value === "number" && mean !== null && (period === "belowAverage" ? c.value < mean : c.value > mean);
  }
  const { count, bottom, percent } = top;
  numbers.sort((a, b) => (bottom ? a - b : b - a));
  const last = numbers[Math.min(numbers.length, percent ? Math.max(1, Math.floor((numbers.length * count) / 100)) : count) - 1];
  return (c) => typeof c.value === "number" && last !== undefined && (bottom ? c.value <= last : c.value >= last);
}

/** The fill or text colour a cell is shown with, conditional formatting included, as in ColorFilter. */
function cellColors(book: EditBook, calc: Calculator, sheet: number): (row: number, col: number, font: boolean) => string {
  const rules = new Conditional(book, calc, sheet);
  const { styles } = book.sheets[sheet]!;
  return (row, col, font) => {
    const st = rules.over(styles?.[row]?.[col], row, col);
    return font ? (st?.color ?? (st?.link ? LINK_COLOR : AUTO_TEXT)) : (st?.fill ?? "");
  };
}

/** For each column that filters, whether it lets a row be shown. */
function columnTests(book: EditBook, calc: Calculator, sheet: number, range: MergedRange, columns: FilterColumn[]): ((row: number) => boolean)[] {
  const colors = columns.some((c) => c.color) ? cellColors(book, calc, sheet) : null;
  return columns.map((c) => {
    const { col, color } = c;
    if (color) return (row) => colors!(row, col, !!color.font) === color.hex;
    const passes = passing(book, calc, sheet, range, c);
    return (row) => passes(filterCell(book, calc, sheet, row, col));
  });
}

/** Most colours offered for one column. */
export const MAX_COLORS = 60;
/** The fill and text colours of a column's cells, in the order they come. */
export function filterColors(book: EditBook, calc: Calculator, sheet: number, col: number): { fill: string[]; font: string[] } {
  const s = book.sheets[sheet]!;
  const { range } = s.filter!;
  const color = cellColors(book, calc, sheet);
  const [fill, font] = [new Set<string>(), new Set<string>()];
  for (let r = range.top + 1; r <= Math.min(range.bottom, s.cells.length - 1); r++) {
    if (fill.size < MAX_COLORS) fill.add(color(r, col, false));
    if (font.size < MAX_COLORS) font.add(color(r, col, true));
  }
  return { fill: [...fill], font: [...font] };
}

const replaced = (book: EditBook, sheet: number, next: EditSheet): EditBook => ({ ...book, sheets: book.sheets.map((x, i) => (i === sheet ? next : x)) });

/** The table a filter is for: the selection, or the block of data around one cell; null when it has no rows below a header. */
export function filterRange(cells: string[][], b: MergedRange): MergedRange | null {
  const range = b.top === b.bottom && b.left === b.right ? currentRegion(cells, b.top, b.left) : { ...b };
  const { rows, cols } = sheetSize({ name: "", cells });
  const out = { top: range.top, left: range.left, bottom: Math.min(range.bottom, rows - 1), right: Math.min(range.right, cols - 1) };
  return out.bottom > out.top && out.right >= out.left ? out : null;
}

/** The sheet's filter applied to what its cells hold now, with rows added right below its table. */
export function refilter(book: EditBook, sheet: number, calc: Calculator): EditBook {
  const s = book.sheets[sheet]!;
  if (!s.filter?.columns.length) return book;
  const range = { ...s.filter.range };
  const filled = (r: number) => {
    for (let c = range.left; c <= range.right; c++) if ((s.cells[r]?.[c] ?? "") !== "") return true;
    return false;
  };
  while (range.bottom < s.cells.length - 1 && filled(range.bottom + 1)) range.bottom++;
  const tests = columnTests(book, calc, sheet, range, s.filter.columns);
  const hidden = (s.hiddenRows ?? []).filter((r) => r <= range.top || r > range.bottom);
  for (let r = range.top + 1; r <= Math.min(range.bottom, s.cells.length - 1); r++) if (!tests.every((t) => t(r))) hidden.push(r);
  return replaced(book, sheet, withHidden({ ...s, filter: { ...s.filter, range } }, tidyHidden(hidden, MAX_ROWS) ?? []));
}

/** Gives a sheet a filter, or takes it away; rows no column hides any more are shown. */
export function setFilter(book: EditBook, sheet: number, filter: SheetFilter | null, calc: Calculator): EditBook {
  const next = { ...showFiltered(book.sheets[sheet]!) };
  if (filter) next.filter = filter;
  else delete next.filter;
  return refilter(replaced(book, sheet, next), sheet, calc);
}

/** A filter with one column's part changed, or without it. */
export function withColumn(filter: SheetFilter, col: number, column: FilterColumn | null): SheetFilter {
  const rest = filter.columns.filter((c) => c.col !== col);
  return { ...filter, columns: column ? [...rest, column].sort((a, b) => a.col - b.col) : rest };
}

/** The rows of `top` to `bottom` a filter doesn't hide, as runs from first to last. */
export function shownRuns(s: EditSheet, top: number, bottom: number): [number, number][] {
  const out: [number, number][] = [];
  let from = top;
  for (const r of filteredRows(s)) {
    if (r < top || r > bottom) continue;
    if (r > from) out.push([from, r - 1]);
    from = r + 1;
  }
  if (from <= bottom) out.push([from, bottom]);
  return out;
}

/** A sheet as if the rows a filter hides in a box were not there, the box's other rows moved up: its look, for copying. */
export function withoutFiltered(s: EditSheet, box: MergedRange, runs: [number, number][]): { sheet: EditSheet; box: MergedRange } {
  const height = runs.reduce((n, [a, z]) => n + z - a + 1, 0);
  // How many of the box's shown rows come before a row.
  const before = (row: number) => {
    let n = 0;
    for (const [a, z] of runs) {
      if (row <= a) break;
      n += Math.min(row, z + 1) - a;
    }
    return n;
  };
  const place = (m: MergedRange): MergedRange[] => {
    const [from, to] = [before(Math.max(m.top, box.top)), before(Math.min(m.bottom, box.bottom) + 1)];
    return m.bottom < box.top || m.top > box.bottom || to <= from ? [] : [{ ...m, top: box.top + from, bottom: box.top + to - 1 }];
  };
  const rules = <T extends NonNullable<EditSheet["conditional"]>[number] | NonNullable<EditSheet["validations"]>[number]>(list: T[] | undefined): T[] =>
    (list ?? []).flatMap((rule) => {
      const ranges = rule.ranges.flatMap(place);
      if (!ranges.length) return [];
      const [old, now] = [anchorOf(rule.ranges), anchorOf(ranges)];
      const [dr, dc] = [now.row - old.row, now.col - old.col];
      return [{ ...(dr || dc ? mapRule(rule, (f) => shiftFormula(f, dr, dc)) : rule), ranges }];
    });
  const next: EditSheet = { name: s.name, cells: s.cells };
  if (s.styles) {
    next.styles = s.styles.slice(0, box.top);
    while (next.styles.length < box.top) next.styles.push([]);
    for (const [a, z] of runs) for (let r = a; r <= z; r++) next.styles.push(s.styles[r] ?? []);
  }
  const [conditional, validations] = [rules(s.conditional), rules(s.validations)];
  if (conditional.length) next.conditional = conditional;
  if (validations.length) next.validations = validations;
  // Merged cells with a hidden row aren't whole.
  const merges = (s.merges ?? []).flatMap((m) => place(m).filter((x) => x.bottom - x.top === m.bottom - m.top));
  if (merges.length) next.merges = merges;
  return { sheet: next, box: { ...box, bottom: box.top + height - 1 } };
}

/* ---------- the panel ---------- */

export interface FilterItem {
  /** Tells the values apart, in any case. */
  id: string;
  /** What the filter keeps: a text, a date, or "" for empty cells. */
  key: string;
  date?: true;
  /** What the first such cell shows, and as files have it. */
  label: string;
  text: string;
  count: number;
  value: Scalar;
}

/** Most values offered for one column. */
export const MAX_ITEMS = 100_000;

/** The different values of a column, among the rows its table's other columns let through, in order. */
export function filterItems(book: EditBook, calc: Calculator, sheet: number, col: number, shown: (row: number, col: number) => string, locale?: string): FilterItem[] {
  const s = book.sheets[sheet]!;
  const f = s.filter!;
  const others = columnTests(book, calc, sheet, f.range, f.columns.filter((c) => c.col !== col));
  const found = new Map<string, FilterItem>();
  for (let r = f.range.top + 1; r <= Math.min(f.range.bottom, s.cells.length - 1); r++) {
    if (!others.every((t) => t(r))) continue;
    const c = filterCell(book, calc, sheet, r, col);
    const key = c.date ?? c.text;
    const id = `${c.date ? "d" : "t"}${key.toLowerCase()}`;
    const item = found.get(id);
    if (item) item.count++;
    else if (found.size < MAX_ITEMS) found.set(id, { id, key, ...(c.date ? { date: true as const } : {}), label: c.text === "" ? "" : shown(r, col), text: c.text, count: 1, value: c.text === "" ? null : c.value });
  }
  const order = new Intl.Collator(locale, { sensitivity: "accent", numeric: true });
  const rank = (v: Scalar) => (v === null ? 3 : typeof v === "number" ? 0 : typeof v === "string" ? 1 : 2);
  return [...found.values()].sort((a, b) => rank(a.value) - rank(b.value) || (typeof a.value === "number" && typeof b.value === "number" ? a.value - b.value : order.compare(a.label, b.label)));
}

export const FILTER_KINDS = ["values", "equal", "notEqual", "contains", "notContains", "beginsWith", "endsWith", "greaterThan", "greaterThanOrEqual", "lessThan", "lessThanOrEqual", "topValues", "bottomValues", "topPercent", "bottomPercent", "aboveAverage", "belowAverage", "period", "fill", "font"] as const;
export type FilterKind = (typeof FILTER_KINDS)[number];
export type TopKind = "topValues" | "bottomValues" | "topPercent" | "bottomPercent";
export type TestKind = Exclude<FilterKind, "values" | "period" | "fill" | "font" | "aboveAverage" | "belowAverage" | TopKind>;
export const isTop = (k: FilterKind): k is TopKind => /^(top|bottom)/.test(k);
export const isColor = (k: FilterKind): k is "fill" | "font" => k === "fill" || k === "font";
const isAverage = (k: FilterKind) => k === "aboveAverage" || k === "belowAverage";
/** The comparisons, which can also be the second condition. */
export const TEST_KINDS = FILTER_KINDS.filter((k): k is TestKind => k !== "values" && k !== "period" && !isColor(k) && !isAverage(k) && !isTop(k));
export const isTest = (k: FilterKind): k is TestKind => (TEST_KINDS as FilterKind[]).includes(k);

/** The panel's fields. */
export interface FilterDraft {
  kind: FilterKind;
  /** A value, a count, the name of a period, or a colour. */
  a: string;
  /** How a second comparison goes with the first; "": there is none. */
  join: "" | "and" | "or";
  kind2: TestKind;
  b: string;
  /** The values that aren't ticked. */
  off: Set<string>;
}

function testParts({ operator, value }: FilterTest, dates: boolean): [TestKind, string] {
  if (operator === "equal" || operator === "notEqual") {
    const [head, tail] = [value.startsWith("*"), value.length > 1 && value.endsWith("*") && !value.endsWith("~*")];
    if (head && tail) return [operator === "equal" ? "contains" : "notContains", value.slice(1, -1)];
    if (operator === "equal" && tail) return ["beginsWith", value.slice(0, -1)];
    if (operator === "equal" && head && value.length > 1) return ["endsWith", value.slice(1)];
  }
  const n = literalCell(value);
  return [operator, dates && typeof n === "number" && n >= 61 && n < 2_958_466 && !isoToSerial(value) ? isoDate(n).replace("T", " ") : value];
}

export function filterDraft(column: FilterColumn | undefined, items: FilterItem[]): FilterDraft {
  const dates = items.some((x) => x.date);
  const none: FilterDraft = { kind: "values", a: "", join: "", kind2: "equal", b: "", off: new Set() };
  if (!column) return none;
  if (column.color) return { ...none, kind: column.color.font ? "font" : "fill", a: column.color.hex };
  if (column.period) return { ...none, ...(column.period === "aboveAverage" || column.period === "belowAverage" ? { kind: column.period } : { kind: "period", a: column.period }) };
  if (column.top) return { ...none, kind: `${column.top.bottom ? "bottom" : "top"}${column.top.percent ? "Percent" : "Values"}`, a: String(column.top.count) };
  if (column.tests) {
    const [kind, a] = testParts(column.tests[0]!, dates);
    if (!column.tests[1]) return { ...none, kind, a };
    const [kind2, b] = testParts(column.tests[1], dates);
    return { ...none, kind, a, join: column.both ? "and" : "or", kind2, b };
  }
  const passes = columnTest(column);
  return { ...none, off: new Set(items.filter((x) => !passes({ value: x.value, text: x.text, ...(x.date ? { date: x.key } : {}) })).map((x) => x.id)) };
}

function fileTest(kind: TestKind, typed: string): FilterTest {
  const text = typed.trim();
  if (kind === "contains") return { operator: "equal", value: `*${text}*` };
  if (kind === "notContains") return { operator: "notEqual", value: `*${text}*` };
  if (kind === "beginsWith") return { operator: "equal", value: `${text}*` };
  if (kind === "endsWith") return { operator: "equal", value: `*${text}` };
  // Files have dates as numbers.
  const serial = isoToSerial(text)?.serial;
  return { operator: kind, value: serial === undefined ? text : String(serial) };
}

/** A column's filter from the panel's fields: null for one that shows everything, or what is missing. */
export function draftColumn(d: FilterDraft, col: number, items: FilterItem[]): FilterColumn | null | "value" | "tick" | "count" {
  if (isColor(d.kind)) return { col, color: colorFilter(d.a || null, d.kind === "font") };
  if (d.kind === "aboveAverage" || d.kind === "belowAverage") return { col, period: d.kind };
  if (d.kind === "period") return { col, period: DATE_PERIODS.find((p): p is DatePeriod => p === d.a) ?? "today" };
  if (isTop(d.kind)) {
    const percent = d.kind.endsWith("Percent");
    const text = d.a.trim();
    const top = /^\d{1,3}$/.test(text) && Number(text) <= (percent ? 100 : MAX_TOP) ? topFilter(Number(text), d.kind.startsWith("bottom"), percent) : null;
    return top ? { col, top } : "count";
  }
  if (d.kind !== "values") {
    if (!d.a.trim() || (d.join && !d.b.trim())) return "value";
    return { col, tests: [fileTest(d.kind, d.a), ...(d.join ? [fileTest(d.kind2, d.b)] : [])], ...(d.join === "and" ? { both: true } : {}) };
  }
  const kept = items.filter((x) => !d.off.has(x.id));
  if (kept.length === items.length) return null;
  if (!kept.length) return "tick";
  const values = kept.filter((x) => !x.date && x.key !== "").map((x) => x.key);
  const dates = kept.filter((x) => x.date).map((x) => x.key);
  return { col, ...(values.length ? { values } : {}), ...(dates.length ? { dates } : {}), ...(kept.some((x) => x.key === "") ? { blanks: true } : {}) };
}
