/**
 * Spreadsheet formulas: a parser for Excel's formula syntax (A1 references, ranges, other
 * sheets, operators with Excel's precedence, function calls) and an evaluator for the common
 * functions, with Excel's coercion rules and error values. Cells are fetched through a
 * callback, so the caller decides how values are cached and how cycles are reported.
 */

import { callMore } from "./functions";

/** Excel's error values, plus #CIRC! (a circular reference) and #ERROR! (a formula with a syntax mistake). */
export type ErrorCode = "#DIV/0!" | "#N/A" | "#NAME?" | "#NULL!" | "#NUM!" | "#REF!" | "#VALUE!" | "#CIRC!" | "#ERROR!";
export interface FormulaError {
  error: ErrorCode;
}
export type Scalar = number | string | boolean | FormulaError | null;
/** A range's values, row by row. */
export type Matrix = Scalar[][] & {
  /** The size as written, when the empty end of a range is left out of the values. */
  size?: { rows: number; cols: number };
};
type Value = Scalar | Matrix;

export const err = (error: ErrorCode): FormulaError => ({ error });
export const isError = (v: unknown): v is FormulaError => typeof v === "object" && v !== null && !Array.isArray(v) && "error" in v;
const isMatrix = (v: Value): v is Matrix => Array.isArray(v);

export interface CellRef {
  sheet?: string;
  col: number;
  row: number;
  absCol: boolean;
  absRow: boolean;
}

export type Node =
  | { t: "num"; v: number }
  | { t: "str"; v: string }
  | { t: "bool"; v: boolean }
  | { t: "err"; v: ErrorCode }
  | { t: "missing" }
  /** A defined name, which the editor doesn't have. */
  | { t: "name"; v: string }
  /** An array typed in a formula ({1,2;3,4}), or a value already worked out. */
  | { t: "val"; v: Scalar | Matrix }
  | { t: "ref"; ref: CellRef }
  | { t: "range"; from: CellRef; to: CellRef }
  | { t: "neg"; a: Node }
  | { t: "pct"; a: Node }
  | { t: "bin"; op: string; a: Node; b: Node }
  | { t: "call"; name: string; args: Node[] };

/* ---------- references ---------- */

export function colIndex(letters: string): number {
  let n = 0;
  for (const ch of letters.toUpperCase()) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}
export function colName(index: number): string {
  let s = "";
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
}
export const cellName = (row: number, col: number) => `${colName(col)}${row + 1}`;

export const MAX_ROWS = 1_048_576;
export const MAX_COLS = 16_384;

/** Whole columns (A:C) or rows (1:3) at the start of a text, as the range of all their cells. */
function wholeAt(s: string): { from: CellRef; to: CellRef; whole: "cols" | "rows"; len: number } | null {
  const c = /^(\$?)([A-Za-z]{1,3}):(\$?)([A-Za-z]{1,3})(?![\p{L}\p{N}_(.!$[])/u.exec(s);
  if (c) {
    const [a, b] = [colIndex(c[2]!), colIndex(c[4]!)];
    if (a >= MAX_COLS || b >= MAX_COLS) return null;
    return { from: { col: a, row: 0, absCol: c[1] === "$", absRow: true }, to: { col: b, row: MAX_ROWS - 1, absCol: c[3] === "$", absRow: true }, whole: "cols", len: c[0].length };
  }
  const r = /^(\$?)(\d{1,7}):(\$?)(\d{1,7})(?![\p{L}\p{N}_(.!$:])/u.exec(s);
  if (!r) return null;
  const [a, b] = [Number(r[2]) - 1, Number(r[4]) - 1];
  if (a < 0 || b < 0 || a >= MAX_ROWS || b >= MAX_ROWS) return null;
  return { from: { col: 0, row: a, absCol: true, absRow: r[1] === "$" }, to: { col: MAX_COLS - 1, row: b, absCol: true, absRow: r[3] === "$" }, whole: "rows", len: r[0].length };
}

/** A sheet's name before a reference, written without quotes: letters of any language. */
const SHEET_AT = /^([\p{L}_][\p{L}\p{N}_.]*)!/u;

/* ---------- tokens ---------- */

type Tok =
  | { k: "num"; v: number }
  | { k: "str"; v: string }
  | { k: "err"; v: ErrorCode }
  | { k: "ref"; v: CellRef }
  | { k: "whole"; v: string; from: CellRef; to: CellRef }
  | { k: "name"; v: string }
  | { k: "array"; v: string; values: Matrix }
  | { k: "func"; v: string }
  | { k: "op"; v: string }
  | { k: "("; v: "(" }
  | { k: ")"; v: ")" }
  | { k: ","; v: "," };

export class FormulaSyntaxError extends Error {}

const ERRORS: ErrorCode[] = ["#DIV/0!", "#N/A", "#NAME?", "#NULL!", "#NUM!", "#REF!", "#VALUE!"];

/** A value inside a typed array, and the whole array. */
const ITEM = '"(?:[^"]|"")*"|(?:[-+]\\s*)?(?:\\d+(?:\\.\\d*)?|\\.\\d+)(?:e[-+]?\\d+)?|true|false|#(?:div/0!|n/a|name\\?|null!|num!|ref!|value!)';
const ARRAY = new RegExp(`^\\{\\s*(?:${ITEM})\\s*(?:[,;]\\s*(?:${ITEM})\\s*)*\\}`, "i");

function tokenize(src: string): Tok[] {
  const out: Tok[] = [];
  let i = 0;
  const refAt = (s: string): { ref: CellRef; len: number } | null => {
    const m = /^(\$?)([A-Za-z]{1,3})(\$?)(\d{1,7})(?![A-Za-z0-9_(.])/.exec(s);
    if (!m) return null;
    const col = colIndex(m[2]!);
    const row = Number(m[4]) - 1;
    if (col >= MAX_COLS || row < 0 || row >= MAX_ROWS) return null;
    return { ref: { col, row, absCol: m[1] === "$", absRow: m[3] === "$" }, len: m[0].length };
  };
  while (i < src.length) {
    const c = src[i]!;
    if (c === " " || c === "\n" || c === "\r" || c === "\t") {
      i++;
      continue;
    }
    if (c === '"') {
      let s = "";
      i++;
      for (;;) {
        if (i >= src.length) throw new FormulaSyntaxError("unterminated text");
        if (src[i] === '"') {
          if (src[i + 1] === '"') {
            s += '"';
            i += 2;
            continue;
          }
          i++;
          break;
        }
        s += src[i++];
      }
      out.push({ k: "str", v: s });
      continue;
    }
    if (c === "#") {
      const e = ERRORS.find((x) => src.toUpperCase().startsWith(x, i));
      if (!e) throw new FormulaSyntaxError("unknown error value");
      out.push({ k: "err", v: e });
      i += e.length;
      continue;
    }
    const lines = wholeAt(src.slice(i));
    if (lines) {
      out.push({ k: "whole", v: src.slice(i, i + lines.len), from: lines.from, to: lines.to });
      i += lines.len;
      continue;
    }
    const num = /^(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?/.exec(src.slice(i));
    if (num) {
      out.push({ k: "num", v: Number(num[0]) });
      i += num[0].length;
      continue;
    }
    // Sheet-qualified reference: 'My sheet'!A1 or Sheet1!A1.
    let sheet: string | undefined;
    let j = i;
    if (c === "'") {
      let s = "";
      j++;
      for (;;) {
        if (j >= src.length) throw new FormulaSyntaxError("unterminated sheet name");
        if (src[j] === "'") {
          if (src[j + 1] === "'") {
            s += "'";
            j += 2;
            continue;
          }
          j++;
          break;
        }
        s += src[j++];
      }
      if (src[j] !== "!") throw new FormulaSyntaxError("sheet name without !");
      sheet = s;
      j++;
    } else {
      const m = SHEET_AT.exec(src.slice(i));
      if (m) {
        sheet = m[1];
        j = i + m[0].length;
      }
    }
    const r = refAt(src.slice(j));
    if (r) {
      out.push({ k: "ref", v: { ...r.ref, sheet } });
      i = j + r.len;
      continue;
    }
    const there = sheet === undefined ? null : wholeAt(src.slice(j));
    if (there) {
      out.push({ k: "whole", v: src.slice(i, j + there.len), from: { ...there.from, sheet }, to: { ...there.to, sheet } });
      i = j + there.len;
      continue;
    }
    if (sheet !== undefined) throw new FormulaSyntaxError("bad reference after sheet name");
    const name = /^[\p{L}_\\][\p{L}\p{N}_.\\]*/u.exec(src.slice(i));
    if (name) {
      i += name[0].length;
      let k = i;
      while (src[k] === " ") k++;
      if (src[k] === "(") {
        out.push({ k: "func", v: name[0].toUpperCase().replace(/^_XLFN\./, "") });
        i = k;
      } else out.push({ k: "name", v: name[0].toUpperCase() });
      continue;
    }
    const two = src.slice(i, i + 2);
    if (two === "<=" || two === ">=" || two === "<>") {
      out.push({ k: "op", v: two });
      i += 2;
      continue;
    }
    if ("+-*/^&=<>%:".includes(c)) {
      out.push({ k: "op", v: c });
      i++;
      continue;
    }
    if (c === "{") {
      const m = ARRAY.exec(src.slice(i));
      const values: Matrix = [[]];
      if (!m) throw new FormulaSyntaxError("bad array");
      for (const item of m[0].slice(1, -1).matchAll(new RegExp(`(${ITEM})\\s*([,;]?)`, "gi"))) {
        const t = item[1]!;
        const e = ERRORS.find((x) => x === t.toUpperCase());
        values[values.length - 1]!.push(t[0] === '"' ? t.slice(1, -1).replace(/""/g, '"') : e ? err(e) : /^[tf]/i.test(t) ? t.toUpperCase() === "TRUE" : Number(t.replace(/\s/g, "")));
        if (item[2] === ";") values.push([]);
      }
      if (values.some((r) => r.length !== values[0]!.length)) throw new FormulaSyntaxError("rows of an array differ in length");
      out.push({ k: "array", v: m[0], values });
      i += m[0].length;
      continue;
    }
    if (c === "(" || c === ")") {
      out.push({ k: c, v: c } as Tok);
      i++;
      continue;
    }
    if (c === "," || c === ";") {
      out.push({ k: ",", v: "," });
      i++;
      continue;
    }
    throw new FormulaSyntaxError(`unexpected ${c}`);
  }
  return out;
}

/* ---------- parser ---------- */

const COMPARE = ["=", "<>", "<", ">", "<=", ">="];

/** The longest formula Excel takes. */
export const MAX_FORMULA = 8192;

/** Parses a formula (with or without its leading "="). */
export function parseFormula(src: string): Node {
  if (src.length > MAX_FORMULA + 1) throw new FormulaSyntaxError("formula too long");
  const toks = tokenize(src.startsWith("=") ? src.slice(1) : src);
  let p = 0;
  const peek = () => toks[p];
  const isOp = (v: string) => peek()?.k === "op" && peek()!.v === v;

  const primary = (): Node => {
    const t = toks[p++];
    if (!t) throw new FormulaSyntaxError("formula ends early");
    switch (t.k) {
      case "num":
        return { t: "num", v: t.v };
      case "str":
        return { t: "str", v: t.v };
      case "err":
        return { t: "err", v: t.v };
      case "ref": {
        if (isOp(":")) {
          p++;
          const to = toks[p++];
          if (!to || to.k !== "ref") throw new FormulaSyntaxError("range without end");
          return { t: "range", from: t.v, to: { ...to.v, sheet: to.v.sheet ?? t.v.sheet } };
        }
        return { t: "ref", ref: t.v };
      }
      case "name":
        if (t.v === "TRUE" || t.v === "FALSE") return { t: "bool", v: t.v === "TRUE" };
        return { t: "name", v: t.v };
      case "array":
        return { t: "val", v: t.values };
      case "whole":
        return { t: "range", from: t.from, to: t.to };
      case "func": {
        p++; // (
        const args: Node[] = [];
        if (peek()?.k === ")") {
          p++;
          return { t: "call", name: t.v, args };
        }
        for (;;) {
          // An empty argument, as in IF(A1,,2), is a missing value.
          if (peek()?.k === "," || peek()?.k === ")") args.push({ t: "missing" });
          else args.push(comparison());
          const n = toks[p++];
          if (!n) throw new FormulaSyntaxError("missing )");
          if (n.k === ")") break;
          if (n.k !== ",") throw new FormulaSyntaxError("expected , or )");
        }
        return { t: "call", name: t.v, args };
      }
      case "(": {
        const inner = comparison();
        if (toks[p++]?.k !== ")") throw new FormulaSyntaxError("missing )");
        return inner;
      }
      case "op":
        if (t.v === "-") return { t: "neg", a: postfix() };
        if (t.v === "+") return postfix();
        throw new FormulaSyntaxError(`unexpected ${t.v}`);
      default:
        throw new FormulaSyntaxError(`unexpected ${t.v}`);
    }
  };
  const postfix = (): Node => {
    let n = primary();
    while (isOp("%")) {
      p++;
      n = { t: "pct", a: n };
    }
    return n;
  };
  const power = (): Node => {
    let n = postfix();
    while (isOp("^")) {
      p++;
      n = { t: "bin", op: "^", a: n, b: postfix() };
    }
    return n;
  };
  const term = (): Node => {
    let n = power();
    while (isOp("*") || isOp("/")) {
      const op = String(toks[p++]!.v);
      n = { t: "bin", op, a: n, b: power() };
    }
    return n;
  };
  const sum = (): Node => {
    let n = term();
    while (isOp("+") || isOp("-")) {
      const op = String(toks[p++]!.v);
      n = { t: "bin", op, a: n, b: term() };
    }
    return n;
  };
  const concat = (): Node => {
    let n = sum();
    while (isOp("&")) {
      p++;
      n = { t: "bin", op: "&", a: n, b: sum() };
    }
    return n;
  };
  const comparison = (): Node => {
    let n = concat();
    while (peek()?.k === "op" && COMPARE.includes(String(peek()!.v))) {
      const op = String(toks[p++]!.v);
      n = { t: "bin", op, a: n, b: concat() };
    }
    return n;
  };
  const root = comparison();
  if (p < toks.length) throw new FormulaSyntaxError(`unexpected ${toks[p]!.v}`);
  return root;
}

/* ---------- references in formulas: moving and naming ---------- */

/** A reference as written in a formula: one cell or a range, on its own sheet or another. */
export interface RefSpan {
  sheet?: string;
  from: CellRef;
  to?: CellRef;
  /** Whole columns (A:C) or rows (1:3), written without the other half. */
  whole?: "cols" | "rows";
}

const BARE_SHEET = /^[A-Za-z_][A-Za-z0-9_.]*$/;
const REF_AT = /^(\$?)([A-Za-z]{1,3})(\$?)(\d{1,7})(?![A-Za-z0-9_(.!])/;

/** A sheet name as a formula writes it: quoted when it has spaces or other characters, or looks like a cell. */
export function sheetPrefix(name: string): string {
  return BARE_SHEET.test(name) && !/^[A-Za-z]{1,3}\d+$/.test(name) && !/^(TRUE|FALSE)$/i.test(name) ? `${name}!` : `'${name.replace(/'/g, "''")}'!`;
}
const refText = (r: CellRef) => `${r.absCol ? "$" : ""}${colName(r.col)}${r.absRow ? "$" : ""}${r.row + 1}`;
export function spanText(span: RefSpan): string {
  if (span.whole && span.to) {
    const part = (r: CellRef) => (span.whole === "cols" ? `${r.absCol ? "$" : ""}${colName(r.col)}` : `${r.absRow ? "$" : ""}${r.row + 1}`);
    return `${span.sheet !== undefined ? sheetPrefix(span.sheet) : ""}${part(span.from)}:${part(span.to)}`;
  }
  return (span.sheet !== undefined ? sheetPrefix(span.sheet) : "") + refText(span.from) + (span.to ? ":" + refText(span.to) : "");
}

function refFrom(m: RegExpExecArray): CellRef | null {
  const col = colIndex(m[2]!);
  const row = Number(m[4]) - 1;
  if (col >= MAX_COLS || row < 0 || row >= MAX_ROWS) return null;
  return { col, row, absCol: m[1] === "$", absRow: m[3] === "$" };
}

/**
 * Rewrites every reference in a formula: `f` gets each cell or range with its sheet and returns
 * the text to put in its place, or null to keep it. Text in quotes is left alone.
 */
export function mapReferences(src: string, f: (span: RefSpan) => string | null): string {
  const body = src.startsWith("=") ? src.slice(1) : src;
  let out = "";
  let i = 0;
  const refAt = (at: number): { ref: CellRef; len: number } | null => {
    const m = REF_AT.exec(body.slice(at));
    const ref = m && refFrom(m);
    return m && ref ? { ref, len: m[0].length } : null;
  };
  while (i < body.length) {
    const c = body[i]!;
    if (c === '"') {
      let k = i + 1;
      while (k < body.length && !(body[k] === '"' && body[k + 1] !== '"')) k += body[k] === '"' ? 2 : 1;
      out += body.slice(i, k + 1);
      i = k + 1;
      continue;
    }
    const prev = i > 0 ? body[i - 1]! : "";
    if (/[\p{L}\p{N}_.$]/u.test(prev)) {
      out += c;
      i++;
      continue;
    }
    // An optional sheet name, then a cell, then an optional ":cell".
    let sheet: string | undefined;
    let j = i;
    if (c === "'") {
      let k = i + 1;
      let name = "";
      while (k < body.length && !(body[k] === "'" && body[k + 1] !== "'")) {
        name += body[k];
        k += body[k] === "'" ? 2 : 1;
      }
      if (body[k + 1] === "!") {
        sheet = name;
        j = k + 2;
      }
    } else {
      const m = SHEET_AT.exec(body.slice(i));
      if (m) {
        sheet = m[1];
        j = i + m[0].length;
      }
    }
    const lines = wholeAt(body.slice(j));
    if (lines) {
      const end = j + lines.len;
      out += f({ sheet, from: lines.from, to: lines.to, whole: lines.whole }) ?? body.slice(i, end);
      i = end;
      continue;
    }
    const first = refAt(j);
    if (first) {
      let end = j + first.len;
      let to: CellRef | undefined;
      if (body[end] === ":") {
        const second = refAt(end + 1);
        if (second) {
          to = second.ref;
          end += 1 + second.len;
        }
      }
      const span: RefSpan = { sheet, from: first.ref, to };
      out += f(span) ?? body.slice(i, end);
      i = end;
      continue;
    }
    if (c === "'") {
      // A quoted name that isn't a sheet reference: copy it whole.
      let k = i + 1;
      while (k < body.length && !(body[k] === "'" && body[k + 1] !== "'")) k += body[k] === "'" ? 2 : 1;
      out += body.slice(i, k + 1);
      i = k + 1;
      continue;
    }
    const word = /^[\p{L}_][\p{L}\p{N}_.]*/u.exec(body.slice(i));
    if (word) {
      out += word[0];
      i += word[0].length;
      continue;
    }
    out += c;
    i++;
  }
  return "=" + out;
}

const inSheet = (r: CellRef) => r.row >= 0 && r.col >= 0 && r.row < MAX_ROWS && r.col < MAX_COLS;

/** The formula text with relative references moved by (dr, dc), as when copying a cell. Out-of-sheet references become #REF!. */
export function shiftFormula(src: string, dr: number, dc: number): string {
  return mapReferences(src, (span) => {
    const move = (r: CellRef): CellRef => ({ ...r, row: r.absRow ? r.row : r.row + dr, col: r.absCol ? r.col : r.col + dc });
    const from = move(span.from);
    const to = span.to && move(span.to);
    if (!inSheet(from) || (to && !inSheet(to))) return "#REF!";
    return spanText({ ...span, from, to });
  });
}

/**
 * The formula text after rows or columns were inserted (count > 0) or deleted (count < 0) at
 * `at` on sheet `target`, as seen from a formula on sheet `here`. References to deleted cells
 * become #REF!; ranges grow and shrink with their rows or columns.
 */
export function moveReferences(src: string, here: string, target: string, axis: "row" | "col", at: number, count: number): string {
  const same = (s?: string) => (s ?? here).toLowerCase() === target.toLowerCase();
  return mapReferences(src, (span) => {
    if (!same(span.sheet)) return null;
    // Whole columns hold every row, whatever is inserted or deleted, and whole rows every column.
    if (span.whole === (axis === "row" ? "cols" : "rows")) return null;
    const get = (r: CellRef) => (axis === "row" ? r.row : r.col);
    const set = (r: CellRef, v: number): CellRef => (axis === "row" ? { ...r, row: v } : { ...r, col: v });
    const limit = axis === "row" ? MAX_ROWS : MAX_COLS;
    if (count > 0) {
      const move = (r: CellRef) => (get(r) >= at ? set(r, get(r) + count) : r);
      const from = move(span.from);
      const to = span.to && move(span.to);
      if (get(from) >= limit || (to && get(to) >= limit)) return "#REF!";
      return from === span.from && to === span.to ? null : spanText({ ...span, from, to });
    }
    const n = -count;
    const end = at + n;
    if (!span.to) {
      const v = get(span.from);
      if (v < at) return null;
      if (v < end) return "#REF!";
      return spanText({ sheet: span.sheet, from: set(span.from, v - n) });
    }
    const a = get(span.from);
    const b = get(span.to);
    const lo = Math.min(a, b);
    const hi = Math.max(a, b);
    if (lo >= at && hi < end) return "#REF!";
    const newLo = lo < at ? lo : lo >= end ? lo - n : at;
    const newHi = hi < at ? hi : hi >= end ? hi - n : at - 1;
    if (newLo === lo && newHi === hi) return null;
    const [loRef, hiRef] = a <= b ? [span.from, span.to] : [span.to, span.from];
    return spanText({ ...span, from: set(loRef, newLo), to: set(hiRef, newHi) });
  });
}

/** The formula text after a sheet was renamed (newName) or deleted (newName null: its references become #REF!). */
export function renameSheetReferences(src: string, oldName: string, newName: string | null): string {
  return mapReferences(src, (span) => {
    if (span.sheet === undefined || span.sheet.toLowerCase() !== oldName.toLowerCase()) return null;
    return newName === null ? "#REF!" : spanText({ ...span, sheet: newName });
  });
}

/* ---------- values ---------- */

/** Text of a number as Excel's General format shows it: up to 15 significant digits. */
export function numberText(n: number): string {
  if (!Number.isFinite(n)) return "#NUM!";
  if (n === 0) return "0";
  const abs = Math.abs(n);
  if (abs >= 1e15 || abs < 1e-9) {
    const [m, e] = n.toExponential(14).split("e");
    return `${m!.replace(/\.?0+$/, "")}E${e!.startsWith("-") ? "-" : "+"}${e!.replace(/^[-+]/, "").padStart(2, "0")}`;
  }
  return String(Number(n.toPrecision(15)));
}

export function displayValue(v: Scalar): string {
  if (v === null) return "";
  if (typeof v === "number") return numberText(v);
  if (typeof v === "boolean") return v ? "TRUE" : "FALSE";
  if (isError(v)) return v.error;
  return v;
}

const NUMERIC = /^\s*[-+]?(\d+(?:\.\d*)?|\.\d+)([eE][-+]?\d+)?\s*%?\s*$/;

/** A typed-in cell's value: numbers and TRUE/FALSE are recognised; anything else is text. */
export function literalValue(raw: string): Scalar {
  if (raw === "") return null;
  if (NUMERIC.test(raw)) {
    const pct = raw.trim().endsWith("%");
    const n = Number(raw.replace("%", "").trim());
    return pct ? n / 100 : n;
  }
  const up = raw.toUpperCase();
  if (up === "TRUE" || up === "FALSE") return up === "TRUE";
  if (ERRORS.includes(up as ErrorCode)) return err(up as ErrorCode);
  return raw;
}

export function toNumber(v: Scalar): number | FormulaError {
  if (v === null) return 0;
  if (typeof v === "number") return v;
  if (typeof v === "boolean") return v ? 1 : 0;
  if (isError(v)) return v;
  const t = v.trim();
  if (t === "") return err("#VALUE!");
  const lit = literalValue(t);
  return typeof lit === "number" ? lit : err("#VALUE!");
}
function toText(v: Scalar): string | FormulaError {
  if (isError(v)) return v;
  return displayValue(v);
}
export function toBool(v: Scalar): boolean | FormulaError {
  if (v === null) return false;
  if (typeof v === "boolean") return v;
  if (typeof v === "number") return v !== 0;
  if (isError(v)) return v;
  const up = v.toUpperCase();
  if (up === "TRUE") return true;
  if (up === "FALSE") return false;
  return err("#VALUE!");
}

/** Excel's ordering across types: numbers < text < booleans; text compared without case. */
export function compare(a: Scalar, b: Scalar): number {
  const rank = (v: Scalar) => (typeof v === "number" || v === null ? 0 : typeof v === "string" ? 1 : 2);
  if (a === null) a = typeof b === "string" ? "" : typeof b === "boolean" ? false : 0;
  if (b === null) b = typeof a === "string" ? "" : typeof a === "boolean" ? false : 0;
  const ra = rank(a);
  const rb = rank(b);
  if (ra !== rb) return ra - rb;
  if (typeof a === "string" && typeof b === "string") {
    const x = a.toLowerCase();
    const y = b.toLowerCase();
    return x < y ? -1 : x > y ? 1 : 0;
  }
  const x = Number(a);
  const y = Number(b);
  return x < y ? -1 : x > y ? 1 : 0;
}

/* ---------- evaluation ---------- */

export interface EvalContext {
  /** The current sheet's name. */
  sheet: string;
  /** Value of a cell (formulas already evaluated). Unknown sheet → #REF!. */
  cell(sheet: string, row: number, col: number): Scalar;
  /** Last used row and column of a sheet, to bound whole-sheet work. */
  extent(sheet: string): { rows: number; cols: number } | null;
  /** Whether a row is hidden: by a filter, or by hand (for SUBTOTAL and AGGREGATE). */
  hidden?(sheet: string, row: number): "filter" | "hand" | null;
  /** Whether a cell's formula is itself a subtotal, which others leave out. */
  subtotal?(sheet: string, row: number, col: number): boolean;
  /** Today's date as an Excel serial number (for TODAY and NOW). */
  now?: () => number;
  /** The cell being worked out (for ROW and COLUMN without a reference). */
  at?: { row: number; col: number };
  /** What a defined name stands for, for INDIRECT. */
  nameOf?: (name: string) => Node | null;
  /** Called when INDIRECT is given what may be a defined name, which isn't known here. */
  named?: () => void;
  /** What calculating with arrays may still cost, in cells and characters, for all formulas together. */
  budget?: { left: number };
}

function rangeValues(from: CellRef, to: CellRef, ctx: EvalContext): Matrix | FormulaError {
  const sheet = from.sheet ?? ctx.sheet;
  if (!ctx.extent(sheet)) return err("#REF!");
  const r0 = Math.min(from.row, to.row);
  const r1 = Math.max(from.row, to.row);
  const c0 = Math.min(from.col, to.col);
  const c1 = Math.max(from.col, to.col);
  const ext = ctx.extent(sheet)!;
  // Cells past the used area are empty: don't visit them one by one.
  const rEnd = Math.min(r1, Math.max(r0, ext.rows - 1));
  const cEnd = Math.min(c1, Math.max(c0, ext.cols - 1));
  if ((rEnd - r0 + 1) * (cEnd - c0 + 1) > 5_000_000) return err("#NUM!");
  const out: Matrix = [];
  for (let r = r0; r <= rEnd; r++) {
    const row: Scalar[] = [];
    for (let c = c0; c <= cEnd; c++) row.push(ctx.cell(sheet, r, c));
    out.push(row);
  }
  if (rEnd < r1 || cEnd < c1) out.size = { rows: r1 - r0 + 1, cols: c1 - c0 + 1 };
  return out;
}

/** The size of a matrix as written. */
export const sizeOf = (m: Matrix) => m.size ?? { rows: m.length, cols: m[0]?.length ?? 0 };

/** Ranges up to this many cells are worked out with their empty end; longer ones (whole columns) only as far as the sheet goes. */
const PADDED = 100_000;
const MAX_ARRAY = 5_000_000;
const MAX_WORK = 100_000_000;
const MAX_ARRAY_TEXT = 20_000_000;

/** The error of a calculation that is too large, told from one a cell has: functions such as IFERROR and ISNUMBER don't hide it. */
const TOO_LARGE = err("#NUM!");

/** Takes the cost of a step from the budget of the whole calculation; false when it is used up. */
function spend(ctx: EvalContext, cost: number): boolean {
  if (!ctx.budget) return true;
  ctx.budget.left -= cost;
  return ctx.budget.left >= 0;
}
const textLength = (v: Scalar) => (typeof v === "string" ? v.length : 0);

/**
 * Works out `f` for each place of arrays laid over each other, as Excel does: a single row, column
 * or value is repeated, and places that a shorter array doesn't have give #N/A.
 */
function overlay(ctx: EvalContext, values: Value[], f: (xs: Scalar[]) => Scalar): Value {
  const parts = values.map((v) => {
    const m: Matrix = isMatrix(v) ? v : [[v]];
    return { m, ...sizeOf(m) };
  });
  const rows = Math.max(...parts.map((p) => p.rows));
  const cols = Math.max(...parts.map((p) => p.cols));
  let [toRow, toCol] = [rows, cols];
  if (rows * cols > PADDED) {
    toRow = Math.max(...parts.map((p) => (p.rows === 1 ? 1 : p.m.length)));
    toCol = Math.max(...parts.map((p) => (p.cols === 1 ? 1 : (p.m[0]?.length ?? 0))));
  }
  if (toRow * toCol > MAX_ARRAY || !spend(ctx, toRow * toCol)) return TOO_LARGE;
  const out: Matrix = [];
  let chars = 0;
  for (let r = 0; r < toRow; r++) {
    const line: Scalar[] = [];
    for (let c = 0; c < toCol; c++) {
      const v = f(
        parts.map((p) => {
          const [y, x] = [p.rows === 1 ? 0 : r, p.cols === 1 ? 0 : c];
          return y >= p.rows || x >= p.cols ? err("#N/A") : (p.m[y]?.[x] ?? null);
        }),
      );
      if ((chars += textLength(v)) > MAX_ARRAY_TEXT) return TOO_LARGE;
      line.push(v);
    }
    out.push(line);
  }
  if (rows === 1 && cols === 1) return out[0]![0]!;
  if (toRow < rows || toCol < cols) out.size = { rows, cols };
  return out;
}

const all = () => true;
const at =
  (...places: number[]) =>
  (i: number) =>
    places.includes(i);
/** Functions that take one value in some places, and are worked out for each value of an array given there. */
const EACH = new Map<string, (i: number) => boolean>([
  ..."ABS INT SIGN SQRT POWER MOD ROUND ROUNDUP ROUNDDOWN CEILING FLOOR TRUNC EVEN ODD EXP LN LOG LOG10 SIN COS TAN ASIN ACOS ATAN ATAN2 RADIANS DEGREES FACT COMBIN PERMUT NOT IF IFERROR IFNA ISBLANK ISERROR ISERR ISNA ISNUMBER ISTEXT ISNONTEXT ISLOGICAL LEN UPPER LOWER PROPER TRIM CLEAN LEFT RIGHT MID REPT EXACT FIND SEARCH SUBSTITUTE REPLACE VALUE TEXT CHAR CODE UNICHAR UNICODE TEXTBEFORE TEXTAFTER DATE YEAR MONTH DAY TIME HOUR MINUTE SECOND WEEKDAY ISOWEEKNUM DAYS DATEDIF ADDRESS SINH COSH TANH ASINH ACOSH ATANH COMBINA CEILING.MATH FLOOR.MATH BASE DECIMAL ROMAN ARABIC BITAND BITOR BITXOR BITLSHIFT BITRSHIFT STANDARDIZE NORMDIST NORMINV NORMSDIST NORMSINV NORM.DIST NORM.INV NORM.S.DIST NORM.S.INV DAYS360 SLN"
    .split(" ")
    .map((name): [string, (i: number) => boolean] => [name, all]),
  ["COUNTIF", at(1)],
  ["SUMIF", at(1)],
  ["AVERAGEIF", at(1)],
  ["COUNTIFS", (i) => i % 2 === 1],
  ["SUMIFS", (i) => i > 0 && i % 2 === 0],
  ["AVERAGEIFS", (i) => i > 0 && i % 2 === 0],
  ["MATCH", at(0)],
  ["XMATCH", at(0)],
  ["XLOOKUP", at(0)],
  ["VLOOKUP", at(0, 2)],
  ["HLOOKUP", at(0, 2)],
  ["LARGE", at(1)],
  ["SMALL", at(1)],
  ["PERCENTILE", at(1)],
  ["QUARTILE", at(1)],
  ["RANK", at(0)],
]);

/** Functions whose result is a reference, which others can use as one. */
const MOVED = new Set(["OFFSET", "INDIRECT"]);
/** Functions that may not need all their arguments, so they work them out themselves. */
const CHOOSY = new Set(["IF", "IFERROR", "IFNA", "IFS", "SWITCH", "CHOOSE"]);
const spanOf = (n: Node & { t: "range" }) => ({ rows: Math.abs(n.to.row - n.from.row) + 1, cols: Math.abs(n.to.col - n.from.col) + 1 });
/** Whether a part of a formula gives several values; with `cells`, only when they come from a range of cells, and with `sure`, not when only working it out can tell. */
function several(n: Node | undefined, cells = false, sure = false): boolean {
  if (!n) return false;
  switch (n.t) {
    case "range":
      return spanOf(n).rows > 1 || spanOf(n).cols > 1;
    case "val":
      return !cells && Array.isArray(n.v) && (n.v.length > 1 || n.v[0]!.length > 1);
    case "neg":
    case "pct":
      return several(n.a, cells, sure);
    case "bin":
      return several(n.a, cells, sure) || several(n.b, cells, sure);
    case "call": {
      const each = EACH.get(n.name);
      if (each) return n.args.some((a, i) => each(i) && several(a, cells, sure));
      const a = n.args[0];
      if (sure && MOVED.has(n.name)) return false;
      if (n.name === "INDIRECT") return true;
      if (n.name === "OFFSET") return n.args.length > 3 || several(a, cells, sure);
      if (a?.t === "call" && MOVED.has(a.name) && (n.name === "ROW" || n.name === "COLUMN")) return several(a, cells, sure);
      return a?.t === "range" && ((n.name === "ROW" && spanOf(a).rows > 1) || (n.name === "COLUMN" && spanOf(a).cols > 1));
    }
    default:
      return false;
  }
}

/**
 * Whether Excel works a formula out differently unless the file calls it an array formula: when it
 * calculates with every cell of a range outside SUMPRODUCT.
 */
export function needsArray(node: Node): boolean {
  if (several(node, true)) return false;
  const walk = (n: Node, plain: boolean): boolean => {
    const own = (n.t === "bin" || n.t === "neg" || n.t === "pct" || (n.t === "call" && EACH.has(n.name))) && several(n, true);
    // SUMPRODUCT takes arrays anyway, but not those that IF gives it.
    if (own && (!plain || (n.t === "call" && n.name === "IF"))) return true;
    if (n.t === "neg" || n.t === "pct") return walk(n.a, plain);
    if (n.t === "bin") return walk(n.a, plain) || walk(n.b, plain);
    return n.t === "call" && n.args.some((a) => walk(a, plain || n.name === "SUMPRODUCT" || n.name === "AGGREGATE"));
  };
  return walk(node, false);
}

/** Functions that use a reference itself, or only the arguments they need: their references aren't worked out ahead. */
const LAZY = new Set(["ROW", "COLUMN", "ROWS", "COLUMNS", "AREAS", "OFFSET", "INDIRECT", "ISREF", "CELL", "IF", "IFERROR", "IFNA", "IFS", "SWITCH", "CHOOSE"]);

const cellsNode = (sheet: string | undefined, r0: number, c0: number, r1: number, c1: number): Node => {
  if (Math.min(r0, r1, c0, c1) < 0 || Math.max(r0, r1) >= MAX_ROWS || Math.max(c0, c1) >= MAX_COLS) return { t: "err", v: "#REF!" };
  const at = (row: number, col: number): CellRef => ({ ...(sheet === undefined ? {} : { sheet }), row, col, absRow: true, absCol: true });
  return r0 === r1 && c0 === c1 ? { t: "ref", ref: at(r0, c0) } : { t: "range", from: at(r0, c0), to: at(r1, c1) };
};

const SHEET_PART = "(?:('(?:[^']|'')+'|[^'!:]+)!)?";
const R1C1 = new RegExp(`^${SHEET_PART}R(\\d+|\\[-?\\d+\\])?C(\\d+|\\[-?\\d+\\])?(?::R(\\d+|\\[-?\\d+\\])?C(\\d+|\\[-?\\d+\\])?)?$`, "i");
/** A sheet's cell as OpenDocument files write it in text: Sheet2.A1, $'My sheet'.A1:B2. */
const DOTTED = /^\$?('(?:[^']|'')+'|[^'!.:]+)\.(\$?[A-Z]{1,3}\$?\d{1,7}(?::\$?[A-Z]{1,3}\$?\d{1,7})?)$/i;

/** The cells a text names, as INDIRECT reads it. */
function namedCells(src: string, a1: boolean, ctx: EvalContext): Node {
  const none: Node = { t: "err", v: "#REF!" };
  if (!src || src.length > 500) return none;
  if (!a1) {
    const m = R1C1.exec(src);
    if (!m) return none;
    // [2] counts from the formula's cell, and nothing is its own row or column.
    const place = (s: string | undefined, own: number) => (!s ? own : s.startsWith("[") ? own + Number(s.slice(1, -1)) : Number(s) - 1);
    const own = ctx.at ?? { row: 0, col: 0 };
    const [r0, c0] = [place(m[2], own.row), place(m[3], own.col)];
    const two = src.slice(m[1]?.length ?? 0).includes(":");
    return cellsNode(m[1]?.replace(/^'([\s\S]*)'$/, "$1").replace(/''/g, "'"), r0, c0, two ? place(m[4], own.row) : r0, two ? place(m[5], own.col) : c0);
  }
  const dotted = DOTTED.exec(src);
  try {
    const node = parseFormula(`=${dotted ? `${dotted[1]!.startsWith("'") ? dotted[1]! : sheetPrefix(dotted[1]!).slice(0, -1)}!${dotted[2]!}` : src}`);
    if (node.t === "ref" || node.t === "range") return node;
    if (node.t === "name") {
      const known = ctx.nameOf?.(src);
      if (known?.t === "ref" || known?.t === "range") return known;
      if (!known) ctx.named?.();
    }
  } catch {
    // Not a reference.
  }
  return none;
}

/** OFFSET and INDIRECT as the cells they stand for; other parts of a formula as they are. */
export function resolveCells(n: Node, ctx: EvalContext): Node {
  if (n.t !== "call" || !MOVED.has(n.name)) return n;
  const bad = (e: FormulaError): Node => ({ t: "err", v: e.error });
  if (n.name === "INDIRECT") {
    const src = text(n.args, 0, ctx);
    if (isError(src)) return bad(src);
    const a1 = n.args.length > 1 && n.args[1]!.t !== "missing" ? num(n.args, 1, ctx) : 1;
    return isError(a1) ? bad(a1) : namedCells(src.trim(), a1 !== 0, ctx);
  }
  const base = n.args[0] && resolveCells(n.args[0], ctx);
  if (base?.t === "err") return base;
  if (base?.t !== "ref" && base?.t !== "range") return bad(err("#VALUE!"));
  const [from, to] = base.t === "ref" ? [base.ref, base.ref] : [base.from, base.to];
  const size = base.t === "ref" ? { rows: 1, cols: 1 } : spanOf(base);
  const parts: number[] = [];
  for (const [i, fallback] of [[1, 0], [2, 0], [3, size.rows], [4, size.cols]] as const) {
    const x = num(n.args, i, ctx, fallback);
    if (isError(x)) return bad(x);
    parts.push(Math.trunc(x));
  }
  const [down, right, rows, cols] = parts as [number, number, number, number];
  if (!rows || !cols) return bad(err("#REF!"));
  const [r, c] = [Math.min(from.row, to.row) + down, Math.min(from.col, to.col) + right];
  // A negative height or width counts up or to the left.
  const [r1, c1] = [r + rows - Math.sign(rows), c + cols - Math.sign(cols)];
  return cellsNode(from.sheet, Math.min(r, r1), Math.min(c, c1), Math.max(r, r1), Math.max(c, c1));
}

/** A function called for each value of the arrays among its arguments. */
function forEach(name: string, each: (i: number) => boolean, args: Node[], ctx: EvalContext): Value {
  const places: number[] = [];
  const arrays: Value[] = [];
  let size = 1;
  const single: Scalar[] = [];
  const fixed = args.map((a, i): Node => {
    if (a.t === "missing") return a;
    if (a.t === "ref") {
      // The cell's text costs as much as a typed one.
      const v = LAZY.has(name) ? null : scalar(evalNode(a, ctx));
      size += textLength(v);
      if (typeof v === "string") single.push(v);
      return a;
    }
    const v = evalNode(a, ctx);
    if (each(i) && isMatrix(v)) {
      places.push(i);
      arrays.push(v);
    } else if (isMatrix(v)) for (const row of v) for (const x of row) size += 1 + textLength(x);
    else {
      size += textLength(v);
      single.push(v);
    }
    return { t: "val", v };
  });
  // What could have been several values was one, or an error.
  if (!arrays.length) return fixed.some((a) => a.t === "val" && a.v === TOO_LARGE) ? TOO_LARGE : call(name, fixed, ctx);
  const known = places.length === 1 && size > 1 ? new Map<string, Scalar>() : null;
  let work = 0;
  let over = false;
  const out = overlay(ctx, arrays, (xs) => {
    if (over) return null;
    const x = xs[0]!;
    const key = known && `${typeof x}${isError(x) ? x.error : x}`;
    if (key && known.has(key)) return known.get(key)!;
    // Text counts by its length, and once for each character of a text with wildcards looked for in it.
    const texts = [...xs, ...single].filter((v) => typeof v === "string");
    const wild = texts.reduce((n, t) => (/[?*]/.test(t) ? Math.max(n, Math.min(MAX_PATTERN, t.length)) : n), 1);
    const cost = (size + xs.reduce<number>((n, v) => n + textLength(v), 0)) * wild;
    if ((work += cost) > MAX_WORK || !spend(ctx, cost)) {
      over = true;
      return null;
    }
    places.forEach((i, k) => (fixed[i] = { t: "val", v: xs[k]! }));
    const v = scalar(call(name, fixed, ctx));
    if (key) known.set(key, v);
    return v;
  });
  return over ? TOO_LARGE : out;
}

function evalNode(n: Node, ctx: EvalContext): Value {
  switch (n.t) {
    case "num":
      return n.v;
    case "str":
      return n.v;
    case "bool":
      return n.v;
    case "err":
      return err(n.v);
    case "missing":
      return null;
    case "name":
      return err("#NAME?");
    case "val":
      return n.v;
    case "ref": {
      const sheet = n.ref.sheet ?? ctx.sheet;
      if (!ctx.extent(sheet)) return err("#REF!");
      return ctx.cell(sheet, n.ref.row, n.ref.col);
    }
    case "range":
      return rangeValues(n.from, n.to, ctx);
    case "neg": {
      const minus = (x: Scalar) => {
        const v = toNumber(x);
        return isError(v) ? v : -v;
      };
      const v = evalNode(n.a, ctx);
      return isMatrix(v) ? overlay(ctx, [v], ([x]) => minus(x!)) : minus(v);
    }
    case "pct": {
      const hundredth = (x: Scalar) => {
        const v = toNumber(x);
        return isError(v) ? v : v / 100;
      };
      const v = evalNode(n.a, ctx);
      return isMatrix(v) ? overlay(ctx, [v], ([x]) => hundredth(x!)) : hundredth(v);
    }
    case "bin": {
      const [a, b] = [evalNode(n.a, ctx), evalNode(n.b, ctx)];
      return isMatrix(a) || isMatrix(b) ? overlay(ctx, [a, b], ([x, y]) => binary(n.op, x!, y!)) : binary(n.op, a, b);
    }
    case "call":
      return call(n.name, n.args, ctx);
  }
}

/** A range used where one value is expected: a single cell gives its value, more give #VALUE!. */
function scalar(v: Value): Scalar {
  if (!isMatrix(v)) return v;
  if (v.length === 1 && v[0]!.length === 1) return v[0]![0]!;
  return err("#VALUE!");
}

function binary(op: string, a: Scalar, b: Scalar): Scalar {
  if (op === "&") {
    const x = toText(a);
    if (isError(x)) return x;
    const y = toText(b);
    if (isError(y)) return y;
    return x + y;
  }
  if (COMPARE.includes(op)) {
    if (isError(a)) return a;
    if (isError(b)) return b;
    const c = compare(a, b);
    return op === "=" ? c === 0 : op === "<>" ? c !== 0 : op === "<" ? c < 0 : op === ">" ? c > 0 : op === "<=" ? c <= 0 : c >= 0;
  }
  const x = toNumber(a);
  if (isError(x)) return x;
  const y = toNumber(b);
  if (isError(y)) return y;
  let r: number;
  switch (op) {
    case "+":
      r = x + y;
      break;
    case "-":
      r = x - y;
      break;
    case "*":
      r = x * y;
      break;
    case "/":
      if (y === 0) return err("#DIV/0!");
      r = x / y;
      break;
    case "^":
      if (x === 0 && y < 0) return err("#DIV/0!");
      r = Math.pow(x, y);
      break;
    default:
      return err("#VALUE!");
  }
  return Number.isFinite(r) ? r : err("#NUM!");
}

/* ---------- functions ---------- */

type Args = Node[];

/** All values of the arguments, ranges flattened; `fromRange` tells which came from a range. */
function flatten(args: Args, ctx: EvalContext): { v: Scalar; fromRange: boolean }[] {
  const out: { v: Scalar; fromRange: boolean }[] = [];
  for (const a of args) {
    const v = evalNode(a, ctx);
    if (isMatrix(v)) for (const row of v) for (const x of row) out.push({ v: x, fromRange: true });
    else out.push({ v, fromRange: a.t === "ref" });
  }
  return out;
}

/** Numbers for SUM-like functions: from ranges only numbers count; typed-in arguments are converted. */
export function numbers(args: Args, ctx: EvalContext): number[] | FormulaError {
  const out: number[] = [];
  for (const { v, fromRange } of flatten(args, ctx)) {
    if (isError(v)) return v;
    if (fromRange) {
      if (typeof v === "number") out.push(v);
    } else {
      if (v === null) continue;
      const n = toNumber(v);
      if (isError(n)) return n;
      out.push(n);
    }
  }
  return out;
}

export const arg = (args: Args, i: number, ctx: EvalContext): Scalar => (i < args.length ? scalar(evalNode(args[i]!, ctx)) : null);
export function num(args: Args, i: number, ctx: EvalContext, fallback?: number): number | FormulaError {
  if (i >= args.length || (args[i]!.t === "missing" && fallback !== undefined)) {
    return fallback ?? err("#VALUE!");
  }
  return toNumber(arg(args, i, ctx));
}
export function text(args: Args, i: number, ctx: EvalContext): string | FormulaError {
  return toText(arg(args, i, ctx));
}
export function matrixArg(args: Args, i: number, ctx: EvalContext): Matrix | FormulaError {
  if (i >= args.length) return err("#VALUE!");
  const v = evalNode(args[i]!, ctx);
  if (isMatrix(v)) return v;
  if (isError(v)) return v;
  return [[v]];
}

export function roundTo(x: number, digits: number, mode: "round" | "up" | "down"): number {
  const places = Math.trunc(digits);
  // 0.01 isn't exact in binary: whole powers of ten keep the thousands of ROUND(x, -3) whole.
  const f = Math.pow(10, Math.abs(places));
  if (!Number.isFinite(Math.abs(x) * f)) return places < 0 ? 0 : x;
  const scaled = Number((places < 0 ? Math.abs(x) / f : Math.abs(x) * f).toPrecision(15));
  const r = mode === "round" ? Math.round(scaled) : mode === "up" ? Math.ceil(scaled) : Math.floor(scaled);
  return places < 0 ? Math.sign(x) * r * f : (Math.sign(x) * r) / f;
}

/** Lower case letter by letter, so that places in the text stay the same (İ would become two). */
const fold = (s: string) =>
  s.replace(/[^\0-@[-`{-\x7f]/g, (c) => {
    const low = c.toLowerCase();
    return low.length === 1 ? low : c;
  });
const ANY = "\0?";
/** The longest text with wildcards that is looked for, as in Excel's criteria. */
const MAX_PATTERN = 255;

/**
 * Text with Excel's wildcards (? for one character, * for any, ~ before a real one) as the parts
 * between its stars, in lower case. Matched without regular expressions, whose time could grow without
 * end with many stars in a file's formula.
 */
function wildParts(pattern: string): string[][] {
  const parts: string[][] = [[]];
  const src = fold(pattern);
  for (let i = 0; i < src.length; i++) {
    const c = src[i]!;
    const last = parts[parts.length - 1]!;
    if (c === "~" && (src[i + 1] === "*" || src[i + 1] === "?")) last.push(src[++i]!);
    else if (c === "*") {
      if (last.length || parts.length === 1) parts.push([]);
    } else last.push(c === "?" ? ANY : c);
  }
  return parts;
}
function partAt(text: string, part: string[], at: number): boolean {
  if (at < 0 || at + part.length > text.length) return false;
  for (let i = 0; i < part.length; i++) if (part[i] !== ANY && part[i] !== text[at + i]) return false;
  return true;
}
function findPart(text: string, part: string[], from: number): number {
  if (!part.includes(ANY)) return text.indexOf(part.join(""), from);
  for (let at = from; at + part.length <= text.length; at++) if (partAt(text, part, at)) return at;
  return -1;
}

/** A test for whole texts against text with wildcards, in any case. */
export function wildTest(pattern: string): (text: string) => boolean {
  const parts = wildParts(pattern);
  const [head, tail] = [parts[0]!, parts[parts.length - 1]!];
  if (parts.length === 1 && !head.includes(ANY)) {
    const whole = head.join("");
    return (text) => text.length === whole.length && fold(text) === whole;
  }
  if (pattern.length > MAX_PATTERN) return () => false;
  return (raw) => {
    const text = fold(raw);
    if (parts.length === 1) return text.length === head.length && partAt(text, head, 0);
    const end = text.length - tail.length;
    if (end < head.length || !partAt(text, head, 0) || !partAt(text, tail, end)) return false;
    // The parts between, each at its first place after the one before.
    let at = head.length;
    for (const part of parts.slice(1, -1)) {
      const found = findPart(text, part, at);
      if (found < 0) return false;
      at = found + part.length;
    }
    return at <= end;
  };
}

/** A COUNTIF-style criterion as a test. */
export function criterion(c: Scalar): (v: Scalar) => boolean {
  if (typeof c === "number" || typeof c === "boolean") return (v) => v !== null && compare(v, c) === 0 && typeof v === typeof c;
  if (c === null) return (v) => v === null || v === "";
  if (isError(c)) return (v) => isError(v) && v.error === c.error;
  const m = /^(<=|>=|<>|<|>|=)?([\s\S]*)$/.exec(c)!;
  const op = m[1] ?? "=";
  const rest = m[2]!;
  const lit = literalValue(rest);
  if (typeof lit === "number" || typeof lit === "boolean") {
    return (v) => {
      if (v === null || (typeof v !== typeof lit && !(typeof v === "string" && typeof literalValue(v) === typeof lit))) return op === "<>";
      const x = typeof v === "string" ? literalValue(v) : v;
      const k = compare(x, lit);
      return op === "=" ? k === 0 : op === "<>" ? k !== 0 : op === "<" ? k < 0 : op === ">" ? k > 0 : op === "<=" ? k <= 0 : k >= 0;
    };
  }
  if (op === "=" || op === "<>") {
    if (rest === "") return op === "=" ? (v) => v === null || v === "" : (v) => !(v === null || v === "");
    const matches = wildTest(rest);
    return op === "=" ? (v) => typeof v === "string" && matches(v) : (v) => !(typeof v === "string" && matches(v));
  }
  return (v) => {
    if (typeof v !== "string") return false;
    const k = compare(v, rest);
    return op === "<" ? k < 0 : op === ">" ? k > 0 : op === "<=" ? k <= 0 : k >= 0;
  };
}

/** Where a text with wildcards is found, in any case; -1 when it isn't. */
function searchFrom(hay: string, needle: string, start: number): number {
  const parts = wildParts(needle);
  if (needle.length > MAX_PATTERN && (parts.length > 1 || parts[0]!.includes(ANY))) return -1;
  const text = fold(hay);
  let first = -1;
  let at = Math.trunc(start);
  for (const part of parts) {
    const found = findPart(text, part, at);
    if (found < 0) return -1;
    if (first < 0) first = found;
    at = found + part.length;
  }
  return first;
}

function ifs(args: Args, ctx: EvalContext, kind: "sum" | "average"): Scalar {
  const range = matrixArg(args, 0, ctx);
  if (isError(range)) return range;
  const test = criterion(arg(args, 1, ctx));
  const values = args.length > 2 ? matrixArg(args, 2, ctx) : range;
  if (isError(values)) return values;
  let total = 0;
  let count = 0;
  for (let r = 0; r < range.length; r++)
    for (let c = 0; c < range[r]!.length; c++) {
      if (!test(range[r]![c]!)) continue;
      const v = values[r]?.[c] ?? null;
      if (typeof v === "number") {
        total += v;
        count++;
      } else if (isError(v)) return v;
    }
  if (kind === "sum") return total;
  return count ? total / count : err("#DIV/0!");
}

function lookup(args: Args, ctx: EvalContext, horizontal: boolean): Scalar {
  const key = arg(args, 0, ctx);
  if (isError(key)) return key;
  const table = matrixArg(args, 1, ctx);
  if (isError(table)) return table;
  const index = num(args, 2, ctx);
  if (isError(index)) return index;
  const approx = args.length > 3 ? toBool(arg(args, 3, ctx)) : true;
  if (isError(approx)) return approx;
  const lines = horizontal ? table[0] ?? [] : table.map((r) => r[0] ?? null);
  const k = Math.trunc(index) - 1;
  const width = horizontal ? table.length : table[0]?.length ?? 0;
  if (k < 0) return err("#VALUE!");
  if (k >= width) return err("#REF!");
  let found = -1;
  const same = sameAs(key);
  if (!approx) found = lines.findIndex((v) => v !== null && same(v));
  else {
    for (let i = 0; i < lines.length; i++) {
      const v = lines[i]!;
      if (v === null || typeof v !== typeof key) continue;
      if (compare(v, key) <= 0) found = i;
      else break;
    }
  }
  if (found < 0) return err("#N/A");
  return (horizontal ? table[k]?.[found] : table[found]?.[k]) ?? null;
}
/** A test for the value a lookup looks for (with wildcards in text). */
function sameAs(key: Scalar): (v: Scalar) => boolean {
  if (typeof key === "string") return criterion(key.replace(/^([<>=])/, "=$1"));
  return (v) => compare(v, key) === 0 && typeof v === typeof key;
}

/** Serial number of a date (1900 date system, as Excel counts it). */
export function dateSerial(y: number, m: number, d: number): number {
  const ms = Date.UTC(y, m - 1, d);
  const days = ms / 86_400_000 + 25569;
  return days < 61 ? days - 1 : days;
}
export function serialDate(serial: number): Date {
  const days = serial < 61 ? serial + 1 : serial;
  return new Date(Math.round((days - 25569) * 86_400_000));
}

export const FUNCTIONS = [
  "ABS", "ACOS", "ACOSH", "ADDRESS", "AGGREGATE", "AND", "ARABIC", "ASIN", "ASINH", "ATAN", "ATAN2", "ATANH", "AVEDEV", "AVERAGE", "AVERAGEA", "AVERAGEIF",
  "AVERAGEIFS", "BASE", "BIN2DEC", "BIN2HEX", "BIN2OCT", "BITAND", "BITLSHIFT", "BITOR", "BITRSHIFT", "BITXOR", "CEILING", "CEILING.MATH", "CHAR", "CHOOSE", "CLEAN", "CODE",
  "COLUMN", "COLUMNS", "COMBIN", "COMBINA", "CONCAT", "CONCATENATE", "CORREL", "COS", "COSH", "COUNT", "COUNTA", "COUNTBLANK", "COUNTIF", "COUNTIFS", "COVAR", "COVARIANCE.P",
  "COVARIANCE.S", "CUMIPMT", "CUMPRINC", "DATE", "DATEDIF", "DAY", "DAYS", "DAYS360", "DB", "DDB", "DEC2BIN", "DEC2HEX", "DEC2OCT", "DECIMAL", "DEGREES", "DELTA",
  "DEVSQ", "EDATE", "EFFECT", "EOMONTH", "ERROR.TYPE", "EVEN", "EXACT", "EXP", "FACT", "FACTDOUBLE", "FALSE", "FIND", "FLOOR", "FLOOR.MATH", "FORECAST", "FORECAST.LINEAR",
  "FV", "GCD", "GEOMEAN", "GESTEP", "HARMEAN", "HEX2BIN", "HEX2DEC", "HEX2OCT", "HLOOKUP", "HOUR", "HYPERLINK", "IF", "IFERROR", "IFNA", "IFS", "INDEX",
  "INDIRECT", "INT", "INTERCEPT", "IPMT", "IRR", "ISBLANK", "ISERR", "ISERROR", "ISEVEN", "ISLOGICAL", "ISNA", "ISNONTEXT", "ISNUMBER", "ISODD", "ISOWEEKNUM", "ISPMT",
  "ISTEXT", "KURT", "LARGE", "LCM", "LEFT", "LEN", "LN", "LOG", "LOG10", "LOOKUP", "LOWER", "MATCH", "MAX", "MAXA", "MAXIFS", "MEDIAN",
  "MID", "MIN", "MINA", "MINIFS", "MINUTE", "MIRR", "MOD", "MODE", "MODE.SNGL", "MONTH", "MROUND", "MULTINOMIAL", "N", "NA", "NETWORKDAYS", "NETWORKDAYS.INTL",
  "NOMINAL", "NORM.DIST", "NORM.INV", "NORM.S.DIST", "NORM.S.INV", "NORMDIST", "NORMINV", "NORMSDIST", "NORMSINV", "NOT", "NOW", "NPER", "NPV", "OCT2BIN", "OCT2DEC", "OCT2HEX",
  "ODD", "OFFSET", "OR", "PDURATION", "PEARSON", "PERCENTILE", "PERCENTILE.EXC", "PERCENTILE.INC", "PERCENTRANK", "PERCENTRANK.INC", "PERMUT", "PI", "PMT", "POWER", "PPMT", "PRODUCT",
  "PROPER", "PV", "QUARTILE", "QUARTILE.EXC", "QUARTILE.INC", "QUOTIENT", "RADIANS", "RANK", "RANK.AVG", "RANK.EQ", "RATE", "REPLACE", "REPT", "RIGHT", "ROMAN", "ROUND",
  "ROUNDDOWN", "ROUNDUP", "ROW", "ROWS", "RRI", "RSQ", "SEARCH", "SECOND", "SIGN", "SIN", "SINH", "SKEW", "SLN", "SLOPE", "SMALL", "SQRT",
  "SQRTPI", "STANDARDIZE", "STDEV", "STDEV.P", "STDEV.S", "STDEVP", "STEYX", "SUBSTITUTE", "SUBTOTAL", "SUM", "SUMIF", "SUMIFS", "SUMPRODUCT", "SUMSQ", "SUMX2MY2", "SUMX2PY2",
  "SUMXMY2", "SWITCH", "SYD", "T", "TAN", "TANH", "TEXT", "TEXTAFTER", "TEXTBEFORE", "TEXTJOIN", "TIME", "TODAY", "TRIM", "TRIMMEAN", "TRUE", "TRUNC",
  "UNICHAR", "UNICODE", "UPPER", "VALUE", "VAR", "VAR.P", "VAR.S", "VARP", "VLOOKUP", "WEEKDAY", "WEEKNUM", "WORKDAY", "WORKDAY.INTL", "XIRR", "XLOOKUP", "XMATCH",
  "XNPV", "XOR", "YEAR", "YEARFRAC",
] as const;
const KNOWN = new Set<string>(FUNCTIONS);

function call(name: string, given: Args, ctx: EvalContext): Value {
  if (MOVED.has(name)) return evalNode(resolveCells({ t: "call", name, args: given }, ctx), ctx);
  const choosy = CHOOSY.has(name);
  const args = given.some((a) => a.t === "call" && MOVED.has(a.name)) ? given.map((a, i) => (choosy && i ? a : resolveCells(a, ctx))) : given;
  const unary = (f: (x: number) => number | FormulaError): Scalar => {
    const x = num(args, 0, ctx);
    if (isError(x)) return x;
    const r = f(x);
    return isError(r) ? r : Number.isFinite(r) ? r : err("#NUM!");
  };
  const str1 = (f: (s: string) => Scalar): Scalar => {
    const s = text(args, 0, ctx);
    return isError(s) ? s : f(s);
  };
  const agg = (f: (ns: number[]) => Scalar): Scalar => {
    const ns = numbers(args, ctx);
    return isError(ns) ? ns : f(ns);
  };
  const each = EACH.get(name);
  // A branch of IF that may give several cells is only worked out when it is the one taken.
  if (each && args.some((a, i) => each(i) && several(a, false, i > 0 && choosy))) return forEach(name, each, args, ctx);
  switch (name) {
    case "SUM":
      return agg((ns) => ns.reduce((a, b) => a + b, 0));
    case "PRODUCT":
      return agg((ns) => (ns.length ? ns.reduce((a, b) => a * b, 1) : 0));
    case "AVERAGE":
      return agg((ns) => (ns.length ? ns.reduce((a, b) => a + b, 0) / ns.length : err("#DIV/0!")));
    case "MIN":
      return agg((ns) => (ns.reduce((a, b) => (b < a ? b : a), ns[0] ?? 0)));
    case "MAX":
      return agg((ns) => (ns.reduce((a, b) => (b > a ? b : a), ns[0] ?? 0)));
    case "MEDIAN":
      return agg((ns) => {
        if (!ns.length) return err("#NUM!");
        const s = [...ns].sort((a, b) => a - b);
        const m = s.length >> 1;
        return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
      });
    case "LARGE":
    case "SMALL": {
      const k = num(args, 1, ctx);
      if (isError(k)) return k;
      const ns = numbers(args.slice(0, 1), ctx);
      if (isError(ns)) return ns;
      const s = [...ns].sort((a, b) => (name === "LARGE" ? b - a : a - b));
      const i = Math.ceil(k) - 1;
      return i >= 0 && i < s.length ? s[i]! : err("#NUM!");
    }
    case "COUNT":
      return flatten(args, ctx).filter(({ v, fromRange }) => typeof v === "number" || (!fromRange && typeof toNumber(v) === "number" && v !== null)).length;
    case "COUNTA":
      return flatten(args, ctx).filter(({ v, fromRange }) => !fromRange || v !== null).length;
    case "COUNTBLANK": {
      const m = matrixArg(args, 0, ctx);
      if (isError(m)) return m;
      const { rows, cols } = sizeOf(m);
      const total = rows * cols;
      const filled = m.flat().filter((v) => v !== null && v !== "").length;
      return total - filled;
    }
    case "SUMIF":
      return ifs(args, ctx, "sum");
    case "COUNTIF":
      return callMore("COUNTIFS", args.slice(0, 2), ctx)!;
    case "AVERAGEIF":
      return ifs(args, ctx, "average");
    case "SUMPRODUCT": {
      const ms: Matrix[] = [];
      for (let i = 0; i < args.length; i++) {
        const m = matrixArg(args, i, ctx);
        if (isError(m)) return m;
        ms.push(m);
      }
      if (!ms.length) return err("#VALUE!");
      const size = sizeOf(ms[0]!);
      if (ms.some((m) => sizeOf(m).rows !== size.rows || sizeOf(m).cols !== size.cols)) return err("#VALUE!");
      // Past the end of any of them there are only empty cells, which count as 0.
      const rows = ms.reduce((n, m) => Math.min(n, m.length), Infinity);
      const cols = ms.reduce((n, m) => Math.min(n, m[0]?.length ?? 0), Infinity);
      let total = 0;
      for (let r = 0; r < rows; r++)
        for (let c = 0; c < cols; c++) {
          let p = 1;
          for (const m of ms) {
            const v = m[r]![c]!;
            if (isError(v)) return v;
            p *= typeof v === "number" ? v : 0;
          }
          total += p;
        }
      return total;
    }
    case "ABS":
      return unary(Math.abs);
    case "INT":
      return unary(Math.floor);
    case "SIGN":
      return unary(Math.sign);
    case "SQRT":
      return unary((x) => (x < 0 ? err("#NUM!") : Math.sqrt(x)));
    case "PI":
      return Math.PI;
    case "POWER": {
      const x = num(args, 0, ctx);
      const y = num(args, 1, ctx);
      return isError(x) ? x : isError(y) ? y : binary("^", x, y);
    }
    case "MOD": {
      const x = num(args, 0, ctx);
      const y = num(args, 1, ctx);
      if (isError(x)) return x;
      if (isError(y)) return y;
      if (y === 0) return err("#DIV/0!");
      return x - y * Math.floor(x / y);
    }
    case "ROUND":
    case "ROUNDUP":
    case "ROUNDDOWN": {
      const x = num(args, 0, ctx);
      const d = num(args, 1, ctx, 0);
      if (isError(x)) return x;
      if (isError(d)) return d;
      return roundTo(x, d, name === "ROUND" ? "round" : name === "ROUNDUP" ? "up" : "down");
    }
    case "CEILING":
    case "FLOOR": {
      const x = num(args, 0, ctx);
      const s = num(args, 1, ctx, x === 0 || isError(x) ? 1 : Math.sign(x as number));
      if (isError(x)) return x;
      if (isError(s)) return s;
      if (s === 0) return name === "FLOOR" ? err("#DIV/0!") : 0;
      if (x > 0 && s < 0) return err("#NUM!");
      const q = Number((x / s).toPrecision(15));
      return (name === "CEILING" ? Math.ceil(q) : Math.floor(q)) * s;
    }
    case "IF": {
      const c = toBool(arg(args, 0, ctx));
      if (isError(c)) return c;
      if (c) return args.length > 1 ? evalNode(args[1]!, ctx) : true;
      return args.length > 2 ? evalNode(args[2]!, ctx) : false;
    }
    case "IFERROR": {
      const v = scalarOr(evalNode(args[0] ?? { t: "missing" }, ctx));
      return isError(v) ? arg(args, 1, ctx) : v;
    }
    case "CHOOSE": {
      const i = num(args, 0, ctx);
      if (isError(i)) return i;
      const k = Math.trunc(i);
      if (k < 1 || k >= args.length) return err("#VALUE!");
      return evalNode(args[k]!, ctx);
    }
    case "AND":
    case "OR":
    case "XOR": {
      const vals: boolean[] = [];
      for (const { v, fromRange } of flatten(args, ctx)) {
        if (isError(v)) return v;
        if (fromRange && typeof v === "string") continue;
        if (v === null) continue;
        const b = toBool(v);
        if (isError(b)) return b;
        vals.push(b);
      }
      if (!vals.length) return err("#VALUE!");
      if (name === "AND") return vals.every(Boolean);
      if (name === "OR") return vals.some(Boolean);
      return vals.filter(Boolean).length % 2 === 1;
    }
    case "NOT": {
      const b = toBool(arg(args, 0, ctx));
      return isError(b) ? b : !b;
    }
    case "ISBLANK":
      return arg(args, 0, ctx) === null;
    case "ISERROR":
      return isError(arg(args, 0, ctx));
    case "ISNUMBER":
      return typeof arg(args, 0, ctx) === "number";
    case "ISTEXT":
      return typeof arg(args, 0, ctx) === "string";
    case "CONCAT":
    case "CONCATENATE": {
      let s = "";
      for (const { v } of flatten(args, ctx)) {
        const t = toText(v);
        if (isError(t)) return t;
        s += t;
      }
      return s;
    }
    case "TEXTJOIN": {
      const sep = text(args, 0, ctx);
      if (isError(sep)) return sep;
      const skip = toBool(arg(args, 1, ctx));
      if (isError(skip)) return skip;
      const parts: string[] = [];
      for (const { v } of flatten(args.slice(2), ctx)) {
        const t = toText(v);
        if (isError(t)) return t;
        if (skip && t === "") continue;
        parts.push(t);
      }
      return parts.join(sep);
    }
    case "LEN":
      return str1((s) => s.length);
    case "UPPER":
      return str1((s) => s.toUpperCase());
    case "LOWER":
      return str1((s) => s.toLowerCase());
    case "PROPER":
      return str1((s) => s.toLowerCase().replace(/(^|[^\p{L}])(\p{L})/gu, (_, a: string, b: string) => a + b.toUpperCase()));
    case "TRIM":
      return str1((s) => s.trim().replace(/ {2,}/g, " "));
    case "LEFT":
    case "RIGHT": {
      const s = text(args, 0, ctx);
      const n = num(args, 1, ctx, 1);
      if (isError(s)) return s;
      if (isError(n)) return n;
      if (n < 0) return err("#VALUE!");
      const k = Math.trunc(n);
      return name === "LEFT" ? s.slice(0, k) : k ? s.slice(-k) : "";
    }
    case "MID": {
      const s = text(args, 0, ctx);
      const start = num(args, 1, ctx);
      const n = num(args, 2, ctx);
      if (isError(s)) return s;
      if (isError(start)) return start;
      if (isError(n)) return n;
      if (start < 1 || n < 0) return err("#VALUE!");
      return s.substr(Math.trunc(start) - 1, Math.trunc(n));
    }
    case "REPT": {
      const s = text(args, 0, ctx);
      const n = num(args, 1, ctx);
      if (isError(s)) return s;
      if (isError(n)) return n;
      if (n < 0 || s.length * n > 32767) return err("#VALUE!");
      return s.repeat(Math.trunc(n));
    }
    case "EXACT": {
      const a = text(args, 0, ctx);
      const b = text(args, 1, ctx);
      return isError(a) ? a : isError(b) ? b : a === b;
    }
    case "FIND":
    case "SEARCH": {
      const needle = text(args, 0, ctx);
      const hay = text(args, 1, ctx);
      const start = num(args, 2, ctx, 1);
      if (isError(needle)) return needle;
      if (isError(hay)) return hay;
      if (isError(start)) return start;
      if (start < 1 || start > hay.length + 1) return err("#VALUE!");
      const i = name === "FIND" ? hay.indexOf(needle, start - 1) : searchFrom(hay, needle, start - 1);
      return i < 0 ? err("#VALUE!") : i + 1;
    }
    case "SUBSTITUTE": {
      const s = text(args, 0, ctx);
      const from = text(args, 1, ctx);
      const to = text(args, 2, ctx);
      if (isError(s)) return s;
      if (isError(from)) return from;
      if (isError(to)) return to;
      if (!from) return s;
      if (args.length > 3) {
        const which = num(args, 3, ctx);
        if (isError(which)) return which;
        let at = -1;
        for (let k = 0; k < Math.trunc(which); k++) {
          at = s.indexOf(from, at + 1);
          if (at < 0) return s;
        }
        return s.slice(0, at) + to + s.slice(at + from.length);
      }
      return s.split(from).join(to);
    }
    case "REPLACE": {
      const s = text(args, 0, ctx);
      const start = num(args, 1, ctx);
      const n = num(args, 2, ctx);
      const by = text(args, 3, ctx);
      if (isError(s)) return s;
      if (isError(start)) return start;
      if (isError(n)) return n;
      if (isError(by)) return by;
      if (start < 1 || n < 0) return err("#VALUE!");
      return s.slice(0, start - 1) + by + s.slice(start - 1 + n);
    }
    case "VALUE": {
      const v = arg(args, 0, ctx);
      if (typeof v === "number") return v;
      const n = toNumber(v);
      return n;
    }
    case "VLOOKUP":
      return lookup(args, ctx, false);
    case "HLOOKUP":
      return lookup(args, ctx, true);
    case "INDEX": {
      const m = matrixArg(args, 0, ctx);
      if (isError(m)) return m;
      const r = num(args, 1, ctx, 0);
      const c = num(args, 2, ctx, 0);
      if (isError(r)) return r;
      if (isError(c)) return c;
      let row = Math.trunc(r);
      let col = Math.trunc(c);
      const { rows, cols } = sizeOf(m);
      if (rows === 1 && col === 0) [row, col] = [1, row];
      if (row === 0) row = 1;
      if (col === 0) col = 1;
      if (row < 1 || col < 1 || row > rows || col > cols) return err("#REF!");
      return m[row - 1]?.[col - 1] ?? null;
    }
    case "MATCH": {
      const key = arg(args, 0, ctx);
      if (isError(key)) return key;
      const m = matrixArg(args, 1, ctx);
      if (isError(m)) return m;
      const type = num(args, 2, ctx, 1);
      if (isError(type)) return type;
      const line = m.length === 1 ? m[0]! : m.map((r) => r[0] ?? null);
      if (type === 0) {
        const same = sameAs(key);
        const i = line.findIndex((v) => v !== null && same(v));
        return i < 0 ? err("#N/A") : i + 1;
      }
      let found = -1;
      for (let i = 0; i < line.length; i++) {
        const v = line[i]!;
        if (v === null || typeof v !== typeof key) continue;
        const k = compare(v, key);
        if (type > 0 ? k <= 0 : k >= 0) found = i;
        else break;
      }
      return found < 0 ? err("#N/A") : found + 1;
    }
    case "TODAY":
    case "NOW": {
      const now = ctx.now ? ctx.now() : (Date.now() - new Date().getTimezoneOffset() * 60_000) / 86_400_000 + 25569;
      return name === "TODAY" ? Math.floor(now) : now;
    }
    case "DATE": {
      const y = num(args, 0, ctx);
      const m = num(args, 1, ctx);
      const d = num(args, 2, ctx);
      if (isError(y)) return y;
      if (isError(m)) return m;
      if (isError(d)) return d;
      const year = y < 1900 ? y + 1900 : y;
      const s = dateSerial(Math.trunc(year), Math.trunc(m), Math.trunc(d));
      return s < 0 ? err("#NUM!") : s;
    }
    case "YEAR":
    case "MONTH":
    case "DAY": {
      const s = num(args, 0, ctx);
      if (isError(s)) return s;
      if (s < 0) return err("#NUM!");
      if (Math.floor(s) === 60 && s < 61) return name === "YEAR" ? 1900 : name === "MONTH" ? 2 : 29;
      const d = serialDate(Math.floor(s));
      return name === "YEAR" ? d.getUTCFullYear() : name === "MONTH" ? d.getUTCMonth() + 1 : d.getUTCDate();
    }
    default: {
      const more = callMore(name, args, ctx);
      return more === undefined ? err("#NAME?") : more;
    }
  }
}

function scalarOr(v: Value): Scalar {
  return scalar(v);
}

/**
 * Evaluates a parsed formula to one value: several values give #VALUE!, and an empty result is 0, as Excel shows =A1 for an empty A1.
 */
export function evaluate(node: Node, ctx: EvalContext): Scalar {
  const v = evalNode(node, ctx);
  // A row XLOOKUP finds, and the numbers of a range's rows, show their first; other arrays need more cells.
  const first = node.t === "call" && ["XLOOKUP", "ROW", "COLUMN"].includes(node.name);
  const one = isMatrix(v) ? (first ? (v[0]?.[0] ?? null) : scalar(v)) : v;
  return one ?? 0;
}

/** Whether a parsed formula uses a defined name, other than the known ones (in capitals). */
export function usesNames(node: Node, known?: ReadonlySet<string>): boolean {
  if (node.t === "name") return !known?.has(node.v);
  if (node.t === "call") return node.args.some((a) => usesNames(a, known));
  if (node.t === "neg" || node.t === "pct") return usesNames(node.a, known);
  return node.t === "bin" && (usesNames(node.a, known) || usesNames(node.b, known));
}

/** The formula text with defined names replaced: `f` gets each name and returns what stands for it, or null to keep it. */
export function replaceNames(src: string, f: (name: string) => string | null): string {
  return src.replace(/"(?:[^"]|"")*"|'(?:[^']|'')*'|[\p{L}_\\][\p{L}\p{N}_.\\?]*/gu, (word: string, at: number) => {
    if (word[0] === '"' || word[0] === "'") return word;
    const [prev, next] = [src[at - 1] ?? "", src[at + word.length] ?? ""];
    // Not a function, a sheet's name, a name or column of another sheet, a table, a cell or a number's exponent.
    if (/[!$:.\]\p{N}[]/u.test(prev) || /[(!:[]/.test(next) || /^(TRUE|FALSE|[A-Za-z]{1,3}\d{1,7})$/i.test(word)) return word;
    return f(word) ?? word;
  });
}

/** Whether a parsed formula calls a function this evaluator doesn't know. */
export function unknownFunctions(node: Node): string[] {
  const out = new Set<string>();
  const walk = (n: Node) => {
    if (n.t === "call") {
      if (!KNOWN.has(n.name)) out.add(n.name);
      n.args.forEach(walk);
    } else if (n.t === "neg" || n.t === "pct") walk(n.a);
    else if (n.t === "bin") {
      walk(n.a);
      walk(n.b);
    }
  };
  walk(node);
  return [...out];
}
