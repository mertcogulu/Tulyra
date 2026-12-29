/**
 * A sheet's filter in Excel 97–2003 files (BIFF8): a hidden name with its table, and a record for each column that
 * hides rows, which holds at most two comparisons. Own code; the layout was compared with LibreOffice's source and
 * Spreadsheet::WriteExcel. The arrows in the header are drawn objects (see xls-note-write.ts).
 */
import { topFilter, type FilterColumn, type FilterTest, type SheetFilter } from "./filter";
import { fixedFilter } from "./filter-period";
import type { MergedRange } from "./merges";
import { numberText } from "./sheet/formula";
import { pack } from "./xls-write";
import { asNumber, isoToSerial } from "./xlsx";

/** Comparisons by their number in the file. */
const SIGNS: Record<number, FilterTest["operator"]> = { 1: "lessThan", 2: "equal", 3: "lessThanOrEqual", 4: "greaterThan", 5: "notEqual", 6: "greaterThanOrEqual" };
const OR = 1;
const SIMPLE = [4, 8];
/** The highest or lowest so many: which end, in a hundred, and from the seventh bit on how many. */
const TOP = 0x10;
const HIGHEST = 0x20;
const PERCENT = 0x40;
const WILD = /[*?~]/;

/** Collects a sheet's filter from its records; its table comes from a name. */
export class XlsFilter {
  private shown = false;
  private readonly columns: FilterColumn[] = [];

  constructor(private readonly rk: (v: number) => number) {}

  add(type: number, d: Uint8Array) {
    if (type === 0x009d) this.shown = true;
    else if (type === 0x009e && this.columns.length < 256) {
      const c = this.column(d);
      if (c && !this.columns.some((x) => x.col === c.col)) this.columns.push(c);
    }
  }

  /** The filter over the table named in the file; columns are counted from its first. */
  list(range: MergedRange | undefined): SheetFilter | undefined {
    if (!this.shown || !range) return undefined;
    return { range, columns: this.columns.map((c) => ({ ...c, col: c.col + range.left })).filter((c) => c.col <= range.right) };
  }

  /** What a column asks for; null for nothing, and for what can't be read. */
  private column(d: Uint8Array): FilterColumn | null {
    if (d.length < 24) return null;
    const v = new DataView(d.buffer, d.byteOffset, d.length);
    const [col, flags] = [v.getUint16(0, true), v.getUint16(2, true)];
    if (flags & TOP) {
      const top = topFilter(flags >> 7, !(flags & HIGHEST), !!(flags & PERCENT));
      return top && { col, top };
    }
    let at = 24;
    const found: (FilterTest & { listed: boolean })[] = [];
    for (let i = 0; i < 2; i++) {
      const o = 4 + i * 10;
      const type = d[o]!;
      if (type === 0x0c || type === 0x0e) {
        found.push(type === 0x0c ? { operator: "equal", value: "", listed: true } : { operator: "notEqual", value: " ", listed: false });
        continue;
      }
      let value: string;
      if (type === 0x02) value = numberText(this.rk(v.getInt32(o + 2, true)));
      else if (type === 0x04) {
        const n = v.getFloat64(o + 2, true);
        if (!Number.isFinite(n)) return null;
        value = numberText(n);
      } else if (type === 0x06) {
        const size = d[o + 6]!;
        const wide = (d[at] ?? 0) & 1;
        if (at + 1 + size * (wide + 1) > d.length) return null;
        value = Array.from({ length: size }, (_, k) => String.fromCharCode(wide ? v.getUint16(at + 1 + k * 2, true) : d[at + 1 + k]!)).join("");
        at += 1 + size * (wide + 1);
      } else if (type === 0x08 && !d[o + 2]) value = d[o + 3] ? "TRUE" : "FALSE";
      else continue;
      const operator = SIGNS[d[o + 1]!];
      if (!operator) return null;
      found.push({ operator, value, listed: operator === "equal" && !!(flags & SIMPLE[i]!) && !WILD.test(value) });
    }
    if (!found.length) return null;
    // Values ticked in the list, rather than comparisons.
    if (found.every((t) => t.listed) && (found.length === 1 || flags & OR)) {
      const values = found.flatMap((t) => (t.value === "" ? [] : t.value));
      return { col, ...(values.length ? { values } : {}), ...(values.length < found.length ? { blanks: true } : {}) };
    }
    return { col, tests: found.map(({ operator, value }) => ({ operator, value })), ...(found.length > 1 && !(flags & OR) ? { both: true } : {}) };
  }
}

/** A column's record; null when the format can't hold it: more than two values, dates by their parts, colours, or long text. */
function record(c: FilterColumn, first: number): Uint8Array | null {
  if (c.top) {
    const flags = TOP | (c.top.bottom ? 0 : HIGHEST) | (c.top.percent ? PERCENT : 0) | (c.top.count << 7);
    // The value the last of them has is worked out again.
    return pack([2, c.col - first], [2, flags], [1, 0x04], [1, c.top.bottom ? 3 : 6], new Uint8Array(18));
  }
  if (c.dates?.length || c.color) return null;
  const list = c.tests ?? [...(c.values ?? []).map((value): FilterTest => ({ operator: "equal", value })), ...(c.blanks ? [{ operator: "equal", value: "" } as const] : [])];
  if (!list.length || list.length > 2) return null;
  if (!c.tests && list.some((t) => WILD.test(t.value))) return null;
  let flags = list.length > 1 && !c.both ? OR : 0;
  const parts: Uint8Array[] = [];
  const texts: Uint8Array[] = [];
  for (const [i, { operator, value }] of list.entries()) {
    const sign = Number(Object.keys(SIGNS).find((k) => SIGNS[Number(k)] === operator));
    const empty = value.trim() === "";
    if (empty && operator !== "equal" && operator !== "notEqual") return null;
    if (empty || !c.tests) flags |= SIMPLE[i]!;
    // Equal goes by the text shown; the others compare numbers as numbers.
    const n = operator === "equal" ? null : (asNumber(value) ?? isoToSerial(value)?.serial ?? null);
    if (empty) parts.push(pack([1, operator === "equal" ? 0x0c : 0x0e], [1, sign], new Uint8Array(8)));
    else if (n !== null) parts.push(pack([1, 0x04], [1, sign], new Uint8Array(new Float64Array([n]).buffer)));
    else {
      if (value.length > 255) return null;
      parts.push(pack([1, 0x06], [1, sign], [4, 0], [1, value.length], [1, 0], [2, 0]));
      texts.push(pack([1, 1], ...Array.from({ length: value.length }, (_, k): [2, number] => [2, value.charCodeAt(k)])));
    }
  }
  while (parts.length < 2) parts.push(new Uint8Array(10));
  return pack([2, c.col - first], [2, flags], ...parts, ...texts);
}

/** A filter's table within the sheet of an XLS file. */
export function xlsFilterRange(f: SheetFilter | undefined): MergedRange | undefined {
  return f && f.range.right <= 0xff && f.range.top <= 0xffff ? { ...f.range, bottom: Math.min(f.range.bottom, 0xffff) } : undefined;
}

/** How many columns' conditions an XLS file leaves out; the rows they hid stay hidden. */
export function xlsFilterLeft(f: SheetFilter | undefined): number {
  if (!f) return 0;
  return xlsFilterRange(f) ? fixedFilter(f, []).columns.filter((c) => !record(c, f.range.left)).length : Math.max(1, f.columns.length);
}

/** The records of a sheet's filter, as [type, contents], which go before DIMENSIONS. */
export function filterRecords(f: SheetFilter | undefined): [number, Uint8Array][] {
  const range = xlsFilterRange(f);
  if (!f || !range) return [];
  const columns = [...f.columns].sort((a, b) => a.col - b.col).flatMap((c): [number, Uint8Array][] => {
    const body = record(c, range.left);
    return body ? [[0x009e, body]] : [];
  });
  return [...(columns.length ? [[0x009b, new Uint8Array()] as [number, Uint8Array]] : []), [0x009d, pack([2, range.right - range.left + 1])], ...columns];
}

