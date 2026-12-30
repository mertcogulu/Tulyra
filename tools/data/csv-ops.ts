/**
 * Table operations on parsed CSV rows: pick columns, filter rows, remove
 * duplicates, sort and transpose. The header row (when there is one) is
 * kept in place and never filtered, deduplicated or sorted.
 */
import { dateReader, monthFirst } from "./dates";
import { compareNumbers, columnNumbers, toNumber as readNumber } from "./numbers";
import { anyCase, lowerCaseFor } from "@/lib/letter-case";
import { rectangular } from "./csv";

export interface Table {
  header: string[] | null;
  body: string[][];
}

export const toTable = (rows: string[][], header: boolean): Table => (header && rows.length ? { header: rows[0], body: rows.slice(1) } : { header: null, body: rows });
export const fromTable = (t: Table): string[][] => (t.header ? [t.header, ...t.body] : t.body);

/** Column names for pickers: the header text, or "Column 3" style labels. */
export function columnNames(rows: string[][], header: boolean, label: (n: number) => string): string[] {
  const width = Math.max(0, ...rows.slice(0, 200).map((r) => r.length));
  return Array.from({ length: width }, (_, i) => (header && rows[0]?.[i]?.trim() ? rows[0][i] : label(i + 1)));
}

/** Keeps the chosen columns, in the chosen order. Missing cells become empty. */
export function selectColumns(rows: string[][], columns: number[]): string[][] {
  return rows.map((r) => columns.map((c) => r[c] ?? ""));
}

/** One number without a column around it. */
export const toNumber = (s: string): number | null => readNumber(s);

export type FilterOp = "contains" | "not_contains" | "equals" | "not_equals" | "starts" | "ends" | "empty" | "not_empty" | "gt" | "lt" | "regex";

export interface FilterRule {
  column: number;
  op: FilterOp;
  value: string;
  caseSensitive: boolean;
}

export type FilterResult = { ok: true; table: Table; removed: number } | { ok: false; error: "bad_regex" | "not_number" };

/** `monthLeads` tells how to read dates like 03/04/2026 when no other date of the column does. */
export function filterRows(t: Table, rule: FilterRule, monthLeads?: boolean): FilterResult {
  const v = rule.value;
  const body = rule.caseSensitive ? v.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&") : anyCase(v);
  const whole = rule.caseSensitive ? v.trim().replace(/[.*+?^${}()|[\]\\/]/g, "\\$&") : anyCase(v.trim());
  const like = (source: string) => {
    const re = new RegExp(source, "u");
    return (c: string) => re.test(c);
  };
  const not = (f: (c: string) => boolean) => (c: string) => !f(c);
  let test: (cell: string) => boolean;
  switch (rule.op) {
    case "contains":
      test = like(body);
      break;
    case "not_contains":
      test = not(like(body));
      break;
    case "equals":
      test = like(`^\\s*${whole}\\s*$`);
      break;
    case "not_equals":
      test = not(like(`^\\s*${whole}\\s*$`));
      break;
    case "starts":
      test = like(`^${body}`);
      break;
    case "ends":
      test = like(`${body}$`);
      break;
    case "empty":
      test = (c) => c.trim() === "";
      break;
    case "not_empty":
      test = (c) => c.trim() !== "";
      break;
    case "gt":
    case "lt": {
      const column = t.body.map((r) => r[rule.column] ?? "");
      const dates = dateReader(column, monthLeads);
      const read = dates ?? columnNumbers(t.body)(rule.column);
      const limit = read(rule.value);
      if (limit === null) return { ok: false, error: "not_number" };
      test = (c) => {
        const n = read(c);
        if (n === null) return false;
        const cmp = compareNumbers(n, limit, c, rule.value);
        return rule.op === "gt" ? cmp > 0 : cmp < 0;
      };
      break;
    }
    case "regex": {
      let re: RegExp;
      try {
        re = new RegExp(rule.value, rule.caseSensitive ? "u" : "iu");
      } catch {
        return { ok: false, error: "bad_regex" };
      }
      test = (c) => re.test(c);
      break;
    }
  }
  const kept = t.body.filter((r) => test(r[rule.column] ?? ""));
  return { ok: true, table: { header: t.header, body: kept }, removed: t.body.length - kept.length };
}

export interface DedupeOptions {
  /** Columns that make a row a duplicate; empty means all columns. */
  columns: number[];
  keep: "first" | "last";
  ignoreCase: boolean;
  trim: boolean;
}

function* cells(rows: string[][]): Generator<string> {
  for (const r of rows) yield* r;
}

export function dedupe(t: Table, o: DedupeOptions): { table: Table; removed: number } {
  const lower = o.ignoreCase ? lowerCaseFor(cells(t.body)) : (s: string) => s;
  const key = (r: string[]) =>
    JSON.stringify(
      (o.columns.length ? o.columns.map((c) => r[c] ?? "") : r).map((c) => {
        const x = o.trim ? c.trim() : c;
        return lower(x);
      }),
    );
  const seen = new Map<string, number>();
  t.body.forEach((r, i) => {
    const k = key(r);
    if (o.keep === "last" || !seen.has(k)) seen.set(k, i);
  });
  const keepIdx = new Set(seen.values());
  const body = t.body.filter((_, i) => keepIdx.has(i));
  return { table: { header: t.header, body }, removed: t.body.length - body.length };
}

export interface SortKey {
  column: number;
  order: "asc" | "desc";
  type: "auto" | "text" | "number";
}

/**
 * Stable sort. "auto" sorts numerically when every non-empty cell is a number, by time when each
 * is a date, otherwise as text with natural ordering ("item 2" before "item 10"). Empty cells always go last.
 */
export function sortRows(t: Table, keys: SortKey[], locale: string): Table {
  const collator = new Intl.Collator(locale, { numeric: true, sensitivity: "base" });
  const numbers = columnNumbers(t.body);
  const resolved = keys.map((k) => {
    const dates = k.type === "auto" ? dateReader(t.body.map((r) => r[k.column] ?? ""), monthFirst(locale)) : null;
    if (dates) return { ...k, numeric: true, read: dates };
    const read = numbers(k.column);
    const numeric = k.type === "number" || (k.type === "auto" && t.body.every((r) => (r[k.column] ?? "").trim() === "" || read(r[k.column]) !== null));
    return { ...k, numeric, read };
  });
  const body = t.body
    .map((r, i) => ({ r, i }))
    .sort((a, b) => {
      for (const k of resolved) {
        const x = (a.r[k.column] ?? "").trim();
        const y = (b.r[k.column] ?? "").trim();
        if (!x || !y) {
          if (x !== y) return x ? -1 : 1; // empties last, whatever the order
          continue;
        }
        let cmp: number;
        if (k.numeric) {
          const nx = k.read(x);
          const ny = k.read(y);
          // In a number sort, text that isn't a number goes after the numbers, like empties.
          if ((nx === null) !== (ny === null)) return nx === null ? 1 : -1;
          cmp = nx === null || ny === null ? collator.compare(x, y) : compareNumbers(nx, ny, x, y);
        } else cmp = collator.compare(x, y);
        if (cmp) return k.order === "asc" ? cmp : -cmp;
      }
      return a.i - b.i;
    })
    .map((x) => x.r);
  return { header: t.header, body };
}

/** Rows become columns. Short rows are padded first so nothing shifts. */
export function transpose(rows: string[][]): string[][] {
  const r = rectangular(rows);
  if (!r.length) return [];
  return r[0].map((_, c) => r.map((row) => row[c]));
}
