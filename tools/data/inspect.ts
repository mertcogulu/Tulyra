/**
 * CSV missing values and column profiles, CSV ↔ HTML tables and JSON flattening (unit-tested; no DOM).
 */
import { dateReader, isoDay } from "./dates";
import { largest, smallest, widestRow } from "@/lib/lists";
import { decodeHtmlEntities, plainTags } from "@/tools/text/html-entities";
import { uniqueHeaders, type JsonValue } from "./csv";
import { columnNumbers, numberStyle, toNumber } from "./numbers";

/** Cell texts treated as missing besides empty cells (compared trimmed, case-insensitive). */
export const MISSING_MARKERS = ["na", "n/a", "nan", "null", "none", "-", "?", "#n/a"];

export interface MissingColumn {
  name: string;
  empty: number;
  markers: number;
  missing: number;
  percent: number;
}

export interface MissingReport {
  rows: number;
  columns: MissingColumn[];
  /** 1-based data row numbers that have at least one missing cell (first 1000). */
  incompleteRows: number[];
  incompleteCount: number;
  totalMissing: number;
}

export function missingReport(header: string[], body: string[][], useMarkers: boolean): MissingReport {
  const width = widestRow(body, header.length);
  const names = uniqueHeaders(Array.from({ length: width }, (_, i) => header[i] ?? ""));
  const markers = new Set(MISSING_MARKERS);
  const cols = names.map((name) => ({ name, empty: 0, markers: 0, missing: 0, percent: 0 }));
  const incomplete: number[] = [];
  let incompleteCount = 0;
  body.forEach((r, ri) => {
    let bad = false;
    for (let i = 0; i < width; i++) {
      const v = (r[i] ?? "").trim();
      if (!v) cols[i]!.empty++;
      else if (useMarkers && markers.has(v.toLowerCase())) cols[i]!.markers++;
      else continue;
      bad = true;
    }
    if (bad) {
      incompleteCount++;
      if (incomplete.length < 1000) incomplete.push(ri + 1);
    }
  });
  let total = 0;
  for (const c of cols) {
    c.missing = c.empty + c.markers;
    c.percent = body.length ? (c.missing / body.length) * 100 : 0;
    total += c.missing;
  }
  return { rows: body.length, columns: cols, incompleteRows: incomplete, incompleteCount, totalMissing: total };
}

export type ColumnType = "empty" | "integer" | "number" | "boolean" | "date" | "text";

export interface ColumnProfile {
  name: string;
  type: ColumnType;
  filled: number;
  empty: number;
  distinct: number;
  /** Most frequent values with counts (up to 5). */
  top: [string, number][];
  minLength: number;
  maxLength: number;
  numeric?: { min: number; max: number; mean: number; median: number; sum: number };
  /** For dates: earliest and latest as ISO yyyy-mm-dd. */
  dates?: { min: string; max: string };
}

const BOOL = new Set(["true", "false", "yes", "no", "evet", "hayır", "hayir", "да", "нет"]);
const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})(?:[T ][\d:.]+(?:Z|[+-]\d{2}:?\d{2})?)?$/;

function isoDate(s: string): string | null {
  const m = ISO_DATE.exec(s);
  if (!m) return null;
  const d = new Date(Date.UTC(+m[1]!, +m[2]! - 1, +m[3]!));
  return d.getUTCMonth() === +m[2]! - 1 && d.getUTCDate() === +m[3]! ? `${m[1]}-${m[2]}-${m[3]}` : null;
}

export function profileColumn(name: string, values: string[], read?: (s: string) => number | null): ColumnProfile {
  const filled = values.map((v) => v.trim()).filter(Boolean);
  const counts = new Map<string, number>();
  for (const v of filled) counts.set(v, (counts.get(v) ?? 0) + 1);
  const top = [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 5);
  const lengths = filled.map((v) => [...v].length);
  const base = {
    name,
    filled: filled.length,
    empty: values.length - filled.length,
    distinct: counts.size,
    top,
    minLength: lengths.length ? smallest(lengths) : 0,
    maxLength: lengths.length ? largest(lengths) : 0,
  };
  if (!filled.length) return { ...base, type: "empty" };
  const style = read ? "unknown" : numberStyle(filled);
  const nums = filled.map(read ?? ((v) => toNumber(v, style)));
  // Whole numbers this long are numbers of orders, accounts or cards: they have no sum, and would be rounded.
  if (nums.every((n) => n !== null) && !filled.some((v) => /^-?\d{16,}$/.test(v))) {
    const xs = (nums as number[]).slice().sort((a, b) => a - b);
    const sum = xs.reduce((s, x) => s + x, 0);
    const mid = xs.length >> 1;
    return {
      ...base,
      type: xs.every(Number.isInteger) ? "integer" : "number",
      numeric: { min: xs[0]!, max: xs[xs.length - 1]!, mean: sum / xs.length, median: xs.length % 2 ? xs[mid]! : (xs[mid - 1]! + xs[mid]!) / 2, sum },
    };
  }
  if (filled.every((v) => BOOL.has(v.toLowerCase()))) return { ...base, type: "boolean" };
  const time = dateReader(filled);
  // With a time zone, the day as written.
  const dates = time ? filled.map((v) => isoDay(time(v)!)) : filled.map(isoDate);
  if (dates.every((d) => d !== null)) {
    const s = dates.slice().sort();
    return { ...base, type: "date", dates: { min: s[0]!, max: s[s.length - 1]! } };
  }
  return { ...base, type: "text" };
}

export function profileTable(header: string[], body: string[][]): ColumnProfile[] {
  const width = widestRow(body, header.length);
  const names = uniqueHeaders(Array.from({ length: width }, (_, i) => header[i] ?? ""));
  const numbers = columnNumbers(body);
  return names.map((n, i) => profileColumn(n, body.map((r) => r[i] ?? ""), numbers(i)));
}

/* ---------- CSV → HTML ---------- */

export const escapeHtml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

export interface HtmlTableOptions {
  header: boolean;
  caption: string;
  className: string;
  /** Add a small <style> block so the table looks tidy when opened on its own. */
  styled: boolean;
  /** Whole HTML document instead of a fragment. */
  document: boolean;
}

const STYLE = `<style>
  table { border-collapse: collapse; font: 14px/1.4 system-ui, sans-serif; }
  th, td { border: 1px solid #ccc; padding: 6px 10px; text-align: left; vertical-align: top; }
  thead th { background: #f3f4f6; }
  tbody tr:nth-child(even) { background: #fafafa; }
</style>`;

export function csvToHtml(rows: string[][], o: HtmlTableOptions): string {
  const width = widestRow(rows);
  const cells = (r: string[], tag: string) => Array.from({ length: width }, (_, i) => `<${tag}>${escapeHtml(r[i] ?? "")}</${tag}>`).join("");
  const head = o.header && rows.length ? rows[0]! : null;
  const body = head ? rows.slice(1) : rows;
  const cls = o.className.trim().replace(/[^\w -]/g, "");
  const lines = [`<table${cls ? ` class="${cls}"` : ""}>`];
  if (o.caption.trim()) lines.push(`  <caption>${escapeHtml(o.caption.trim())}</caption>`);
  if (head) lines.push("  <thead>", `    <tr>${cells(head, 'th scope="col"').replace(/<\/th scope="col">/g, "</th>")}</tr>`, "  </thead>");
  lines.push("  <tbody>");
  for (const r of body) lines.push(`    <tr>${cells(r, "td")}</tr>`);
  lines.push("  </tbody>", "</table>");
  const table = (o.styled ? STYLE + "\n" : "") + lines.join("\n");
  if (!o.document) return table;
  const title = escapeHtml(o.caption.trim() || "Table");
  return `<!DOCTYPE html>\n<html>\n<head>\n<meta charset="utf-8">\n<title>${title}</title>\n</head>\n<body>\n${table}\n</body>\n</html>\n`;
}

/* ---------- HTML → CSV (small tokenizer, no DOM) ---------- */

/** Character references as text; a non-breaking space becomes a plain one, as cells are compared and trimmed. */
export const decodeEntities = (s: string): string => decodeHtmlEntities(s).replace(/\u00a0/g, " ");

export interface HtmlTable {
  caption: string;
  rows: string[][];
}

const attr = (tag: string, name: string) => {
  const m = new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, "i").exec(tag);
  const n = m ? parseInt(m[1] ?? m[2] ?? m[3] ?? "", 10) : 1;
  return Number.isFinite(n) && n > 0 ? Math.min(n, 1000) : 1;
};

/** Cells that merged ones may add in all; without a limit a few tags could fill the memory. */
const MAX_MERGED = 1_000_000;

/** Every <table> in the HTML, with colspan/rowspan expanded; nested tables are read as their own tables. */
export function parseHtmlTables(html: string): HtmlTable[] {
  const src = html.replace(/<!--[\s\S]*?-->/g, "").replace(/<(script|style|template)\b[\s\S]*?<\/\1\s*>/gi, "");
  const tokens = plainTags(src).match(/<\/?[a-z][^>]*>|[^<]+|</gi) ?? [];
  interface Building {
    caption: string;
    inCaption: boolean;
    grid: (string | undefined)[][];
    row: number;
    /** Column after the last cell of this row. */
    next: number;
    cell: { text: string; col: number; span: number; rowspan: number } | null;
  }
  const stack: Building[] = [];
  const done: { order: number; table: HtmlTable }[] = [];
  let opened = 0;
  let merged = 0;
  const orders: number[] = [];
  const finishCell = (t: Building) => {
    const c = t.cell;
    if (!c) return;
    const text = decodeEntities(c.text).replace(/[ \t\r\n ]+/g, " ").trim();
    merged += c.span * c.rowspan - 1;
    const [down, across] = merged > MAX_MERGED ? [1, 1] : [c.rowspan, c.span];
    t.next = c.col + across;
    for (let r = 0; r < down; r++) {
      const row = (t.grid[t.row + r] ??= []);
      for (let k = 0; k < across; k++) row[c.col + k] = r === 0 && k === 0 ? text : "";
    }
    t.cell = null;
  };
  for (const tok of tokens) {
    const m = /^<(\/?)([a-z][a-z0-9]*)/i.exec(tok);
    const t = stack[stack.length - 1];
    if (!m) {
      if (t?.cell) t.cell.text += tok;
      else if (t?.inCaption) t.caption += tok;
      continue;
    }
    const close = m[1] === "/";
    const name = m[2]!.toLowerCase();
    if (name === "table") {
      if (!close) {
        stack.push({ caption: "", inCaption: false, grid: [], row: -1, next: 0, cell: null });
        orders.push(opened++);
      } else if (t) {
        finishCell(t);
        stack.pop();
        const order = orders.pop()!;
        // A cell can't reach below the last row.
        const grid = t.grid.slice(0, t.row + 1).filter(Boolean);
        const widest = grid.reduce((w, r) => Math.max(w, r.length), 0);
        const rows = grid.map((r) => Array.from({ length: widest * grid.length > 5 * MAX_MERGED ? r.length : widest }, (_, i) => r[i] ?? ""));
        done.push({ order, table: { caption: decodeEntities(t.caption).replace(/\s+/g, " ").trim(), rows } });
      }
      continue;
    }
    if (!t) continue;
    if (name === "caption") t.inCaption = !close;
    else if (name === "tr") {
      finishCell(t);
      if (!close) {
        t.row++;
        t.next = 0;
      }
    } else if (name === "td" || name === "th") {
      finishCell(t);
      if (!close) {
        if (t.row < 0) t.row = 0;
        const row = (t.grid[t.row] ??= []);
        let col = t.next;
        while (row[col] !== undefined) col++;
        t.cell = { text: "", col, span: attr(tok, "colspan"), rowspan: attr(tok, "rowspan") };
      }
    } else if (name === "br" && t.cell) t.cell.text += " ";
  }
  return done.sort((a, b) => a.order - b.order).map((d) => d.table);
}

/* ---------- JSON flattening ---------- */

export interface FlattenOptions {
  separator: string;
  /** "dot": a.0.b; "bracket": a[0].b */
  arrays: "dot" | "bracket";
}

export function flattenJson(value: JsonValue, o: FlattenOptions): Record<string, JsonValue> {
  // No prototype, so a "__proto__" key from JSON.parse stays an ordinary key.
  const out = Object.create(null) as Record<string, JsonValue>;
  // {"a.b": 1, "a": {"b": 2}} gives one name twice; the second is numbered rather than lost.
  const put = (key: string, v: JsonValue) => {
    let name = key;
    for (let n = 2; name in out; n++) name = `${key}_${n}`;
    out[name] = v;
  };
  const walk = (v: JsonValue, key: string) => {
    if (Array.isArray(v)) {
      if (!v.length) put(key, []);
      v.forEach((x, i) => walk(x, o.arrays === "bracket" ? `${key}[${i}]` : key ? `${key}${o.separator}${i}` : String(i)));
    } else if (v && typeof v === "object") {
      const entries = Object.entries(v);
      if (!entries.length && key) put(key, {});
      for (const [k, x] of entries) walk(x, key ? `${key}${o.separator}${k}` : k);
    } else put(key, v);
  };
  walk(value, "");
  return out;
}

const UNSAFE = new Set(["__proto__", "constructor", "prototype"]);
export type UnflattenResult = { ok: true; value: JsonValue } | { ok: false; error: "clash" | "unsafe_key" };

/** An object or array being built; numbers as keys are places in an array. */
type Branch = Map<string | number, Branch | { leaf: JsonValue }>;

/** A list when its places run from 0 without a gap, so {"sales.2024": 5} doesn't give two thousand empty ones. */
function build(b: Branch): JsonValue | undefined {
  const values = new Map<string | number, JsonValue>();
  for (const [k, x] of b) {
    const v = x instanceof Map ? build(x) : x.leaf;
    if (v === undefined) return undefined;
    values.set(k, v);
  }
  const list: JsonValue[] = [];
  while (values.has(list.length)) list.push(values.get(list.length)!);
  if (list.length === values.size) return list;
  const obj: Record<string, JsonValue> = {};
  for (const [k, v] of values) {
    if (Object.hasOwn(obj, k)) return undefined;
    obj[k] = v;
  }
  return obj;
}

const isEmpty = (v: JsonValue) => !!v && typeof v === "object" && Object.keys(v).length === 0;

/**
 * Undo flattenJson; numeric keys (or [i]) become arrays. Refuses keys that clash (a.b and a.b.c)
 * and path parts that could reach an object prototype (__proto__, constructor, prototype).
 */
export function unflattenJson(flat: Record<string, JsonValue>, o: FlattenOptions): UnflattenResult {
  const parse = (k: string): (string | number)[] => {
    const parts: (string | number)[] = [];
    for (const seg of k.split(o.separator)) {
      const m = /^([^[]*)((?:\[(?:0|[1-9]\d{0,8})\])*)$/.exec(seg);
      if (o.arrays === "bracket" && m) {
        if (m[1] || !m[2]) parts.push(m[1]!);
        for (const i of m[2]!.matchAll(/\[(\d+)\]/g)) parts.push(Number(i[1]));
      } else parts.push(o.arrays === "dot" && /^(?:0|[1-9]\d{0,8})$/.test(seg) ? Number(seg) : seg);
    }
    return parts;
  };
  const entries = Object.entries(flat);
  if (!entries.length) return { ok: true, value: {} };
  const root: Branch = new Map();
  for (const [k, val] of entries) {
    const path = parse(k);
    if (path.some((p) => typeof p === "string" && UNSAFE.has(p))) return { ok: false, error: "unsafe_key" };
    let branch = root;
    const last = path.pop()!;
    for (const p of path) {
      const next = branch.get(p);
      // An empty object or null with keys below it elsewhere only says that something is there.
      if (next instanceof Map) branch = next;
      else if (!next || next.leaf === null || isEmpty(next.leaf)) {
        const made: Branch = new Map();
        branch.set(p, made);
        branch = made;
      } else return { ok: false, error: "clash" };
    }
    const there = branch.get(last);
    if (there && (val === null || isEmpty(val))) continue;
    if (there instanceof Map) return { ok: false, error: "clash" };
    branch.set(last, { leaf: val });
  }
  const value = build(root);
  return value === undefined ? { ok: false, error: "clash" } : { ok: true, value };
}
