/**
 * More spreadsheet functions, beside the basic ones in formula.ts: several conditions (COUNTIFS,
 * SUMIFS, IFS, SWITCH), newer lookups (XLOOKUP, XMATCH), statistics, maths, text, dates and loans,
 * with Excel's results and errors. Also the names Excel saves with a prefix because they are newer
 * than the file format. Own code.
 */
import { formatNumber } from "../num-format";
import { arg, colName, compare, criterion, dateSerial, err, evaluate, isError, matrixArg, num, numbers, numberText, roundTo, serialDate, sheetPrefix, sizeOf, text, toBool, toNumber, wildTest, type EvalContext, type FormulaError, type Matrix, type Node, type Scalar } from "./formula";

type Value = Scalar | Matrix;
type Fn = (args: Node[], ctx: EvalContext) => Value;

/** Thrown inside a function to give an error value; caught in `callMore`. */
class Fail extends Error {
  constructor(readonly value: FormulaError) {
    super(value.error);
  }
}
const fail = (code: FormulaError["error"]): never => {
  throw new Fail(err(code));
};
function ok<T>(v: T | FormulaError): T {
  if (isError(v)) throw new Fail(v);
  return v as T;
}
const given = (args: Node[], i: number) => i < args.length && args[i]!.t !== "missing";
const n = (args: Node[], i: number, ctx: EvalContext, fallback?: number): number => ok(num(args, i, ctx, fallback));
const s = (args: Node[], i: number, ctx: EvalContext): string => (i < args.length ? ok(text(args, i, ctx)) : fail("#VALUE!"));
const finite = (x: number): number => (Number.isFinite(x) ? x : fail("#NUM!"));

/** An argument's values with its size as written: a range's empty end is not in `m`. */
function area(args: Node[], i: number, ctx: EvalContext): { m: Matrix; rows: number; cols: number } {
  const m = ok(matrixArg(args, i, ctx));
  return { m, ...sizeOf(m) };
}

/** The cells that meet every condition (range, criterion pairs from `first` on), and how many past the used cells do. */
function matching(args: Node[], first: number, ctx: EvalContext, valuesSize?: { rows: number; cols: number }): { at: [number, number][]; past: number } {
  if (args.length < first + 2 || (args.length - first) % 2) fail("#VALUE!");
  const tests: { m: Matrix; test: (v: Scalar) => boolean }[] = [];
  let size = valuesSize;
  let [rows, cols] = [0, 0];
  for (let i = first; i < args.length; i += 2) {
    const a = area(args, i, ctx);
    if (size && (size.rows !== a.rows || size.cols !== a.cols)) fail("#VALUE!");
    size = a;
    rows = Math.max(rows, a.m.length);
    cols = Math.max(cols, a.m[0]?.length ?? 0);
    tests.push({ m: a.m, test: criterion(arg(args, i + 1, ctx)) });
  }
  const at: [number, number][] = [];
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) if (tests.every(({ m, test }) => test(m[r]?.[c] ?? null))) at.push([r, c]);
  return { at, past: tests.every(({ test }) => test(null)) ? size!.rows * size!.cols - rows * cols : 0 };
}

/** The numbers of the first argument whose cells meet the conditions after it. */
function matchingNumbers(args: Node[], ctx: EvalContext): number[] {
  const values = area(args, 0, ctx);
  const out: number[] = [];
  for (const [r, c] of matching(args, 1, ctx, values).at) {
    const v = ok(values.m[r]?.[c] ?? null) as Scalar;
    if (typeof v === "number") out.push(v);
  }
  return out;
}

const sum = (ns: number[]) => ns.reduce((a, b) => a + b, 0);
const mean = (ns: number[]) => (ns.length ? sum(ns) / ns.length : fail("#DIV/0!"));
const max = (ns: number[]) => ns.reduce((a, b) => (b > a ? b : a), -Infinity);
const min = (ns: number[]) => ns.reduce((a, b) => (b < a ? b : a), Infinity);

const variance =
  (sample: boolean, root: boolean): Fn =>
  (args, ctx) => {
    const ns = ok(numbers(args, ctx));
    if (ns.length < (sample ? 2 : 1)) return err("#DIV/0!");
    const m = mean(ns);
    const v = ns.reduce((a, x) => a + (x - m) ** 2, 0) / (ns.length - (sample ? 1 : 0));
    return root ? Math.sqrt(v) : v;
  };

function percentile(ns: number[], p: number): number {
  if (!ns.length || !(p >= 0 && p <= 1)) fail("#NUM!");
  const sorted = [...ns].sort((a, b) => a - b);
  const at = Number((p * (sorted.length - 1)).toPrecision(15));
  const low = Math.floor(at);
  return sorted[low]! + (at - low) * ((sorted[low + 1] ?? sorted[low]!) - sorted[low]!);
}

/** As above, for shares strictly between those of the lowest and highest number. */
function percentileExc(ns: number[], p: number): number {
  const sorted = [...ns].sort((a, b) => a - b);
  const at = Number((p * (sorted.length + 1)).toPrecision(15));
  if (!(p > 0 && p < 1) || at < 1 || at > sorted.length) fail("#NUM!");
  const low = Math.floor(at);
  return sorted[low - 1]! + (at - low) * ((sorted[low] ?? 0) - sorted[low - 1]!) * (at > low ? 1 : 0);
}

/** What SUBTOTAL and AGGREGATE count with, by number from 1; from the 14th on with a second value. */
const TOTALS = ["AVERAGE", "COUNT", "COUNTA", "MAX", "MIN", "PRODUCT", "STDEV", "STDEVP", "SUM", "VAR", "VARP", "MEDIAN", "MODE", "LARGE", "SMALL", "PERCENTILE", "QUARTILE", "PERCENTILE.EXC", "QUARTILE.EXC"];

/** The filled cells of a reference, without the rows and the subtotals to leave out. */
function cellsOf(node: Node, ctx: EvalContext, skip: { filter: boolean; hand: boolean; totals: boolean }): Scalar[] {
  if (node.t !== "ref" && node.t !== "range") return fail("#VALUE!");
  const [from, to] = node.t === "ref" ? [node.ref, node.ref] : [node.from, node.to];
  const sheet = from.sheet ?? ctx.sheet;
  const used = ctx.extent(sheet) ?? fail("#REF!");
  const [top, bottom] = [Math.min(from.row, to.row), Math.min(Math.max(from.row, to.row), used.rows - 1)];
  const [left, right] = [Math.min(from.col, to.col), Math.min(Math.max(from.col, to.col), used.cols - 1)];
  if ((bottom - top + 1) * (right - left + 1) > 5_000_000) fail("#NUM!");
  const out: Scalar[] = [];
  for (let r = top; r <= bottom; r++) {
    const hidden = skip.filter || skip.hand ? ctx.hidden?.(sheet, r) : null;
    if (hidden && skip[hidden]) continue;
    for (let c = left; c <= right; c++) if (!(skip.totals && ctx.subtotal?.(sheet, r, c))) out.push(ctx.cell(sheet, r, c));
  }
  return out;
}

const total = (kind: number, values: Scalar[], ctx: EvalContext, k?: Scalar): Scalar =>
  evaluate({ t: "call", name: TOTALS[kind - 1]!, args: [{ t: "val", v: [values] }, ...(k === undefined ? [] : [{ t: "val" as const, v: k }])] }, ctx);

const subtotal: Fn = (args, ctx) => {
  const code = Math.trunc(n(args, 0, ctx));
  const kind = code > 100 ? code - 100 : code;
  if (kind < 1 || kind > 11 || args.length < 2) fail("#VALUE!");
  // Rows a filter hides never count, ones hidden by hand do unless the number is over 100.
  return total(kind, args.slice(1).flatMap((a) => cellsOf(a, ctx, { filter: true, hand: code > 100, totals: true })), ctx);
};

const aggregate: Fn = (args, ctx) => {
  const kind = Math.trunc(n(args, 0, ctx));
  const option = Math.trunc(n(args, 1, ctx, 0));
  if (kind < 1 || kind > 19 || option < 0 || option > 7 || args.length < (kind > 13 ? 4 : 3)) fail("#VALUE!");
  const rows = option % 2 === 1;
  const skip = { filter: rows, hand: rows, totals: option < 4 };
  const from = args[2]!;
  // The last ones also take values worked out in the formula.
  const values = kind > 13 && from.t !== "ref" && from.t !== "range" ? ok(matrixArg(args, 2, ctx)).flat() : (kind > 13 ? [from] : args.slice(2)).flatMap((a) => cellsOf(a, ctx, skip));
  const errors = option % 4 > 1;
  return total(kind, errors ? values.filter((v) => !isError(v)) : values, ctx, kind > 13 ? n(args, 3, ctx) : undefined);
};

const rank =
  (average: boolean): Fn =>
  (args, ctx) => {
    const x = n(args, 0, ctx);
    const ns = ok(numbers(args.slice(1, 2), ctx));
    const same = ns.filter((v) => v === x).length;
    if (!same) return err("#N/A");
    const up = n(args, 2, ctx, 0) !== 0;
    return 1 + ns.filter((v) => (up ? v < x : v > x)).length + (average ? (same - 1) / 2 : 0);
  };

const mode: Fn = (args, ctx) => {
  const counts = new Map<number, number>();
  for (const x of ok(numbers(args, ctx))) counts.set(x, (counts.get(x) ?? 0) + 1);
  let best: number | null = null;
  let most = 1;
  for (const [x, count] of counts) if (count > most) [best, most] = [x, count];
  return best ?? err("#N/A");
};

/* ---------- lookups ---------- */

const equal = (a: Scalar, b: Scalar) => !isError(a) && (a === null || b === null ? a === b : typeof a === typeof b && compare(a, b) === 0);

/** Where XLOOKUP and XMATCH find the key: its place in a row or column, or -1. */
function xfind(key: Scalar, line: Scalar[], how: number, backwards: boolean): number {
  if (![0, -1, 1, 2].includes(how)) fail("#VALUE!");
  const pattern = how === 2 && typeof key === "string" ? wildTest(key) : null;
  let best = -1;
  for (let k = 0; k < line.length; k++) {
    const i = backwards ? line.length - 1 - k : k;
    const v = line[i]!;
    if (pattern ? typeof v === "string" && pattern(v) : equal(v, key)) return i;
    if (Math.abs(how) !== 1 || v === null || typeof v !== typeof key || isError(v)) continue;
    // The next smaller (-1) or larger (1) value, when the key itself isn't there.
    if (Math.sign(compare(v, key)) === how && (best < 0 || Math.sign(compare(line[best]!, v)) === how)) best = i;
  }
  return best;
}

/** A one-row or one-column argument as a list. */
function lineArg(args: Node[], i: number, ctx: EvalContext): { line: Scalar[]; across: boolean; size: number } {
  const a = area(args, i, ctx);
  if (a.rows > 1 && a.cols > 1) fail("#VALUE!");
  const across = a.cols > 1;
  return { line: across ? a.m[0]! : a.m.map((r) => r[0] ?? null), across, size: across ? a.cols : a.rows };
}

const xlookup: Fn = (args, ctx) => {
  if (args.length < 3) return err("#VALUE!");
  const key = ok(arg(args, 0, ctx)) as Scalar;
  const { line, across, size } = lineArg(args, 1, ctx);
  const result = area(args, 2, ctx);
  if ((across ? result.cols : result.rows) !== size) return err("#VALUE!");
  const i = xfind(key, line, n(args, 4, ctx, 0), n(args, 5, ctx, 1) < 0);
  if (i < 0) return given(args, 3) ? arg(args, 3, ctx) : err("#N/A");
  const found: Matrix = across ? result.m.map((r) => [r[i] ?? null]) : [result.m[i] ?? [null]];
  return found.length === 1 && found[0]!.length === 1 ? found[0]![0]! : found;
};

/** LOOKUP: the last value not after the key in a sorted row or column, and what stands beside it. */
const lookup: Fn = (args, ctx) => {
  const key = ok(arg(args, 0, ctx)) as Scalar;
  const a = area(args, 1, ctx);
  const across = a.cols > a.rows;
  const line = across ? a.m[0]! : a.m.map((r) => r[0] ?? null);
  let found = -1;
  for (let i = 0; i < line.length; i++) {
    const v = line[i]!;
    if (v === null || isError(v) || typeof v !== typeof (key ?? 0)) continue;
    if (compare(v, key) <= 0) found = i;
    else break;
  }
  if (found < 0) return err("#N/A");
  if (args.length > 2) return lineArg(args, 2, ctx).line[found] ?? null;
  return (across ? a.m[a.rows - 1]?.[found] : a.m[found]?.[a.cols - 1]) ?? null;
};

const place =
  (axis: "row" | "col"): Fn =>
  (args, ctx) => {
    const node = args[0];
    if (!node) return ctx.at ? ctx.at[axis] + 1 : err("#VALUE!");
    if (node.t === "ref") return node.ref[axis] + 1;
    if (node.t === "range") {
      const [from, to] = [Math.min(node.from[axis], node.to[axis]), Math.max(node.from[axis], node.to[axis])];
      const used = ctx.extent(node.from.sheet ?? ctx.sheet);
      if (!used) return err("#REF!");
      // Each row's or column's number; of a long range (whole columns), only as far as the sheet goes.
      const size = to - from + 1;
      const length = size > 100_000 ? Math.max(1, Math.min(size, used[axis === "row" ? "rows" : "cols"] - from)) : size;
      if (size === 1) return from + 1;
      const numbers = Array.from({ length }, (_, i) => from + i + 1);
      const m: Matrix = axis === "row" ? numbers.map((x) => [x]) : [numbers];
      if (length < size) m.size = axis === "row" ? { rows: size, cols: 1 } : { rows: 1, cols: size };
      return m;
    }
    return node.t === "err" ? err(node.v) : err("#VALUE!");
  };

/* ---------- dates ---------- */

const LAST_DAY = 2_958_465;
const day = (args: Node[], i: number, ctx: EvalContext): number => {
  const v = Math.floor(n(args, i, ctx));
  return v < 0 || v > LAST_DAY ? fail("#NUM!") : v;
};
function ymd(serial: number): [number, number, number] {
  if (serial === 0) return [1900, 1, 0];
  if (serial === 60) return [1900, 2, 29];
  const d = serialDate(serial);
  return [d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate()];
}
const checked = (serial: number): number => (serial >= 0 && serial <= LAST_DAY ? serial : fail("#NUM!"));
/** 0 for Sunday to 6 for Saturday, as Excel counts days (1 January 1900 as a Sunday). */
const weekday = (serial: number) => (((serial - 1) % 7) + 7) % 7;
/** The first day of a week type (1, 2, 11–17), 0 for Sunday. */
const weekStart = (type: number): number => (type === 1 ? 0 : type === 2 ? 1 : type >= 11 && type <= 17 ? (type - 10) % 7 : fail("#NUM!"));

function isoWeek(serial: number): number {
  const thursday = serial - ((weekday(serial) + 6) % 7) + 3;
  return Math.floor((thursday - dateSerial(ymd(Math.max(0, thursday))[0], 1, 1)) / 7) + 1;
}

/** The weekdays given as holidays, each once. */
function holidays(args: Node[], ctx: EvalContext): Set<number> {
  const days = given(args, 2) ? ok(numbers(args.slice(2, 3), ctx)).map(Math.floor) : [];
  return new Set(days.filter((d) => weekday(d) % 6 !== 0));
}

const networkdays: Fn = (args, ctx) => {
  const a = day(args, 0, ctx);
  const b = day(args, 1, ctx);
  const [from, to] = a <= b ? [a, b] : [b, a];
  const weeks = Math.floor((to - from + 1) / 7);
  let count = weeks * 5;
  for (let d = from + weeks * 7; d <= to; d++) if (weekday(d) % 6 !== 0) count++;
  for (const d of holidays(args, ctx)) if (d >= from && d <= to) count--;
  return a <= b ? count : -count;
};

const workday: Fn = (args, ctx) => {
  let d = day(args, 0, ctx);
  let left = Math.trunc(n(args, 1, ctx));
  const step = Math.sign(left);
  const off = holidays(args, ctx);
  while (left !== 0) {
    d = checked(d + step);
    if (weekday(d) % 6 !== 0 && !off.has(d)) left -= step;
  }
  return d;
};

const datedif: Fn = (args, ctx) => {
  const a = day(args, 0, ctx);
  const b = day(args, 1, ctx);
  if (a > b) return err("#NUM!");
  const [y1, m1, d1] = ymd(a);
  const [y2, m2, d2] = ymd(b);
  const months = (y2 - y1) * 12 + (m2 - m1) - (d2 < d1 ? 1 : 0);
  switch (s(args, 2, ctx).toUpperCase()) {
    case "Y":
      return Math.floor(months / 12);
    case "M":
      return months;
    case "D":
      return b - a;
    case "YM":
      return months % 12;
    case "MD":
      return d2 >= d1 ? d2 - d1 : b - dateSerial(y2, m2 - 1, d1);
    case "YD":
      return b - dateSerial(m2 < m1 || (m2 === m1 && d2 < d1) ? y2 - 1 : y2, m1, d1);
    default:
      return err("#NUM!");
  }
};

const timePart =
  (unit: number, limit: number): Fn =>
  (args, ctx) => {
    const v = n(args, 0, ctx);
    if (v < 0) return err("#NUM!");
    return Math.floor((Math.round((v % 1) * 86400) % 86400) / unit) % limit;
  };

/* ---------- loans and savings ---------- */

/** What is left after `count` payments, as FV counts it with the signs turned: 0 when all is paid. */
function balance(rate: number, count: number, pmt: number, pv: number, fv: number, due: number): number {
  if (rate === 0) return pv + pmt * count + fv;
  const growth = (1 + rate) ** count;
  return pv * growth + (pmt * (1 + rate * due) * (growth - 1)) / rate + fv;
}

/** Where `f` is 0, by the secant method from a first guess. */
function solve(f: (x: number) => number, guess: number): number {
  let [x0, x1] = [guess, guess + 0.001];
  let [y0, y1] = [f(x0), f(x1)];
  for (let i = 0; i < 100; i++) {
    if (y1 === 0 || Math.abs(x1 - x0) < 1e-14) return x1;
    const next = x1 - (y1 * (x1 - x0)) / (y1 - y0);
    if (!Number.isFinite(next) || next <= -1) break;
    [x0, y0, x1] = [x1, y1, next];
    y1 = f(x1);
    if (Math.abs(x1 - x0) < 1e-12) return x1;
  }
  return fail("#NUM!");
}

const npv = (rate: number, flows: number[], first: number) => flows.reduce((a, v, i) => a + v / (1 + rate) ** (i + first), 0);
const due = (args: Node[], i: number, ctx: EvalContext) => (n(args, i, ctx, 0) ? 1 : 0);

/* ---------- maths and text ---------- */

const real =
  (f: (x: number) => number): Fn =>
  (args, ctx) =>
    finite(f(n(args, 0, ctx)));
/** The next multiple of 2 (from 0 or 1 on) away from zero. */
const outward = (odd: number) => (x: number) => {
  const a = Math.abs(x);
  const r = 2 * Math.ceil((a - odd) / 2) + odd;
  return x < 0 ? -r : r;
};
const wholes = (args: Node[], ctx: EvalContext) => ok(numbers(args, ctx)).map((x) => (x < 0 ? fail("#NUM!") : Math.trunc(x)));
const gcd = (a: number, b: number): number => (b ? gcd(b, a % b) : a);
/** n × (n−1) × … over k factors, over k! when `ordered` is false. */
const choose =
  (ordered: boolean): Fn =>
  (args, ctx) => {
    const [total, k] = [Math.trunc(n(args, 0, ctx)), Math.trunc(n(args, 1, ctx))];
    if (total < 0 || k < 0 || k > total) return err("#NUM!");
    let r = 1;
    const steps = ordered ? k : Math.min(k, total - k);
    for (let i = 1; i <= steps && Number.isFinite(r); i++) r = ordered ? r * (total - i + 1) : (r * (total - steps + i)) / i;
    return finite(ordered ? r : Math.round(r));
  };

const cp1252 = () => new TextDecoder("windows-1252").decode(Uint8Array.from({ length: 256 }, (_, i) => i));

/** The part of a text before or after a delimiter, counted from the end when negative. */
const split =
  (after: boolean): Fn =>
  (args, ctx) => {
    const src = s(args, 0, ctx);
    const mark = s(args, 1, ctx);
    const which = Math.trunc(n(args, 2, ctx, 1));
    if (which === 0) return err("#VALUE!");
    if (mark === "") return which > 0 === after ? src : "";
    const at: { from: number; to: number }[] = [];
    for (const m of src.matchAll(new RegExp(mark.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), n(args, 3, ctx, 0) ? "gi" : "g"))) at.push({ from: m.index, to: m.index + m[0].length });
    // The text's end (or its start, counting from the end) can stand for a delimiter.
    if (n(args, 4, ctx, 0)) {
      if (which > 0) at.push({ from: src.length, to: src.length });
      else at.unshift({ from: 0, to: 0 });
    }
    const hit = at[which > 0 ? which - 1 : at.length + which];
    if (!hit) return given(args, 5) ? arg(args, 5, ctx) : err("#N/A");
    return after ? src.slice(hit.to) : src.slice(0, hit.from);
  };

const textFn: Fn = (args, ctx) => {
  const v = arg(args, 0, ctx);
  const code = s(args, 1, ctx);
  if (isError(v)) return v;
  const x = typeof v === "boolean" ? null : toNumber(v);
  if (x === null || isError(x)) return s(args, 0, ctx);
  if (code === "") return "";
  if (/^\s*(general|@)\s*$/i.test(code)) return numberText(x);
  return formatNumber(x, code, "en")?.text ?? err("#VALUE!");
};

export const MORE: Record<string, Fn> = {
  TRUE: () => true,
  FALSE: () => false,
  NA: () => err("#N/A"),
  IFS: (args, ctx) => {
    if (args.length % 2) return err("#N/A");
    for (let i = 0; i < args.length; i += 2) if (ok(toBool(arg(args, i, ctx)))) return arg(args, i + 1, ctx);
    return err("#N/A");
  },
  SWITCH: (args, ctx) => {
    const v = ok(arg(args, 0, ctx)) as Scalar;
    let i = 1;
    for (; i + 1 < args.length; i += 2) if (equal(ok(arg(args, i, ctx)) as Scalar, v)) return arg(args, i + 1, ctx);
    return i < args.length ? arg(args, i, ctx) : err("#N/A");
  },
  IFNA: (args, ctx) => {
    const v = arg(args, 0, ctx);
    return isError(v) && v.error === "#N/A" ? arg(args, 1, ctx) : v;
  },
  ISNA: (args, ctx) => {
    const v = arg(args, 0, ctx);
    return isError(v) && v.error === "#N/A";
  },
  ISERR: (args, ctx) => {
    const v = arg(args, 0, ctx);
    return isError(v) && v.error !== "#N/A";
  },
  ISLOGICAL: (args, ctx) => typeof arg(args, 0, ctx) === "boolean",
  ISNONTEXT: (args, ctx) => typeof arg(args, 0, ctx) !== "string",
  ISEVEN: (args, ctx) => Math.trunc(n(args, 0, ctx)) % 2 === 0,
  ISODD: (args, ctx) => Math.trunc(n(args, 0, ctx)) % 2 !== 0,

  COUNTIFS: (args, ctx) => {
    const { at, past } = matching(args, 0, ctx);
    return at.length + past;
  },
  SUMIFS: (args, ctx) => sum(matchingNumbers(args, ctx)),
  AVERAGEIFS: (args, ctx) => mean(matchingNumbers(args, ctx)),
  MAXIFS: (args, ctx) => {
    const ns = matchingNumbers(args, ctx);
    return ns.length ? max(ns) : 0;
  },
  MINIFS: (args, ctx) => {
    const ns = matchingNumbers(args, ctx);
    return ns.length ? min(ns) : 0;
  },
  STDEV: variance(true, true),
  "STDEV.S": variance(true, true),
  STDEVP: variance(false, true),
  "STDEV.P": variance(false, true),
  VAR: variance(true, false),
  "VAR.S": variance(true, false),
  VARP: variance(false, false),
  "VAR.P": variance(false, false),
  MODE: mode,
  "MODE.SNGL": mode,
  RANK: rank(false),
  "RANK.EQ": rank(false),
  "RANK.AVG": rank(true),
  PERCENTILE: (args, ctx) => percentile(ok(numbers(args.slice(0, 1), ctx)), n(args, 1, ctx)),
  "PERCENTILE.INC": (args, ctx) => percentile(ok(numbers(args.slice(0, 1), ctx)), n(args, 1, ctx)),
  QUARTILE: (args, ctx) => percentile(ok(numbers(args.slice(0, 1), ctx)), Math.trunc(n(args, 1, ctx)) / 4),
  "QUARTILE.INC": (args, ctx) => percentile(ok(numbers(args.slice(0, 1), ctx)), Math.trunc(n(args, 1, ctx)) / 4),
  "PERCENTILE.EXC": (args, ctx) => percentileExc(ok(numbers(args.slice(0, 1), ctx)), n(args, 1, ctx)),
  "QUARTILE.EXC": (args, ctx) => percentileExc(ok(numbers(args.slice(0, 1), ctx)), Math.trunc(n(args, 1, ctx)) / 4),
  SUBTOTAL: subtotal,
  AGGREGATE: aggregate,
  GEOMEAN: (args, ctx) => {
    const ns = ok(numbers(args, ctx));
    if (!ns.length || ns.some((x) => x <= 0)) return err("#NUM!");
    return Math.exp(sum(ns.map(Math.log)) / ns.length);
  },
  SUMSQ: (args, ctx) => finite(sum(ok(numbers(args, ctx)).map((x) => x * x))),

  XLOOKUP: xlookup,
  XMATCH: (args, ctx) => {
    const i = xfind(ok(arg(args, 0, ctx)) as Scalar, lineArg(args, 1, ctx).line, n(args, 2, ctx, 0), n(args, 3, ctx, 1) < 0);
    return i < 0 ? err("#N/A") : i + 1;
  },
  LOOKUP: lookup,
  ROW: place("row"),
  COLUMN: place("col"),
  ROWS: (args, ctx) => area(args, 0, ctx).rows,
  ADDRESS: (args, ctx) => {
    const [row, col] = [Math.trunc(n(args, 0, ctx)), Math.trunc(n(args, 1, ctx))];
    const kind = Math.trunc(n(args, 2, ctx, 1));
    const a1 = n(args, 3, ctx, 1) !== 0;
    if (kind < 1 || kind > 4 || row < 1 || col < 1 || row > 1048576 || col > 16384) return err("#VALUE!");
    const [fixedRow, fixedCol] = [kind < 3, kind === 1 || kind === 3];
    const cell = a1 ? `${fixedCol ? "$" : ""}${colName(col - 1)}${fixedRow ? "$" : ""}${row}` : `R${fixedRow ? row : `[${row}]`}C${fixedCol ? col : `[${col}]`}`;
    if (args.length < 5 || args[4]!.t === "missing") return cell;
    const sheet = s(args, 4, ctx);
    return (sheet ? sheetPrefix(sheet) : "!") + cell;
  },
  /** The text of a link; the cell isn't one to click here. */
  HYPERLINK: (args, ctx) => (args.length > 1 && args[1]!.t !== "missing" ? (arg(args, 1, ctx) ?? 0) : s(args, 0, ctx)),
  COLUMNS: (args, ctx) => area(args, 0, ctx).cols,

  TRUNC: (args, ctx) => roundTo(n(args, 0, ctx), n(args, 1, ctx, 0), "down"),
  EVEN: real(outward(0)),
  ODD: real((x) => (x === 0 ? 1 : outward(1)(x))),
  EXP: real(Math.exp),
  LN: real((x) => (x > 0 ? Math.log(x) : NaN)),
  LOG10: real((x) => (x > 0 ? Math.log10(x) : NaN)),
  LOG: (args, ctx) => {
    const [x, base] = [n(args, 0, ctx), n(args, 1, ctx, 10)];
    if (x <= 0 || base <= 0) return err("#NUM!");
    if (base === 1) return err("#DIV/0!");
    return base === 10 ? Math.log10(x) : base === 2 ? Math.log2(x) : Math.log(x) / Math.log(base);
  },
  SIN: real(Math.sin),
  COS: real(Math.cos),
  TAN: real(Math.tan),
  ASIN: real(Math.asin),
  ACOS: real(Math.acos),
  ATAN: real(Math.atan),
  ATAN2: (args, ctx) => {
    const [x, y] = [n(args, 0, ctx), n(args, 1, ctx)];
    return x === 0 && y === 0 ? err("#DIV/0!") : Math.atan2(y, x);
  },
  RADIANS: real((x) => (x * Math.PI) / 180),
  DEGREES: real((x) => (x * 180) / Math.PI),
  FACT: real((x) => {
    if (x < 0 || x >= 171) return NaN;
    let r = 1;
    for (let i = 2; i <= x; i++) r *= i;
    return r;
  }),
  COMBIN: choose(false),
  PERMUT: choose(true),
  GCD: (args, ctx) => wholes(args, ctx).reduce(gcd, 0),
  LCM: (args, ctx) => finite(wholes(args, ctx).reduce((a, b) => (a && b ? (a / gcd(a, b)) * b : 0), 1)),
  QUOTIENT: (args, ctx) => {
    const [x, y] = [n(args, 0, ctx), n(args, 1, ctx)];
    return y === 0 ? err("#DIV/0!") : Math.trunc(x / y);
  },
  MROUND: (args, ctx) => {
    const [x, m] = [n(args, 0, ctx), n(args, 1, ctx)];
    if (x === 0 || m === 0) return 0;
    return x * m < 0 ? err("#NUM!") : Math.round(Number((x / m).toPrecision(15))) * m;
  },

  TEXT: textFn,
  CHAR: (args, ctx) => {
    const code = Math.trunc(n(args, 0, ctx));
    return code >= 1 && code <= 255 ? cp1252()[code]! : err("#VALUE!");
  },
  CODE: (args, ctx) => {
    const first = [...s(args, 0, ctx)][0];
    if (first === undefined) return err("#VALUE!");
    const code = cp1252().indexOf(first);
    return code < 0 ? 63 : code;
  },
  UNICHAR: (args, ctx) => {
    const code = Math.trunc(n(args, 0, ctx));
    if (code < 1 || code > 0x10ffff) return err("#VALUE!");
    return code >= 0xd800 && code <= 0xdfff ? err("#N/A") : String.fromCodePoint(code);
  },
  UNICODE: (args, ctx) => s(args, 0, ctx).codePointAt(0) ?? err("#VALUE!"),
  CLEAN: (args, ctx) => [...s(args, 0, ctx)].filter((c) => c >= " ").join(""),
  TEXTBEFORE: split(false),
  TEXTAFTER: split(true),

  TIME: (args, ctx) => {
    const seconds = Math.trunc(n(args, 0, ctx)) * 3600 + Math.trunc(n(args, 1, ctx)) * 60 + Math.trunc(n(args, 2, ctx));
    return seconds < 0 ? err("#NUM!") : (seconds % 86400) / 86400;
  },
  HOUR: timePart(3600, 24),
  MINUTE: timePart(60, 60),
  SECOND: timePart(1, 60),
  WEEKDAY: (args, ctx) => {
    const d = weekday(day(args, 0, ctx));
    const type = Math.trunc(n(args, 1, ctx, 1));
    return type === 3 ? (d + 6) % 7 : ((d - weekStart(type) + 7) % 7) + 1;
  },
  WEEKNUM: (args, ctx) => {
    const d = day(args, 0, ctx);
    const type = Math.trunc(n(args, 1, ctx, 1));
    if (type === 21) return isoWeek(d);
    const first = dateSerial(ymd(d)[0], 1, 1);
    return Math.floor((d - first + ((weekday(first) - weekStart(type) + 7) % 7)) / 7) + 1;
  },
  ISOWEEKNUM: (args, ctx) => isoWeek(day(args, 0, ctx)),
  EDATE: (args, ctx) => {
    const [y, m, d] = ymd(day(args, 0, ctx));
    const month = m + Math.trunc(n(args, 1, ctx));
    // The same day, or the month's last when it is shorter.
    return checked(Math.min(dateSerial(y, month, d), dateSerial(y, month + 1, 0)));
  },
  EOMONTH: (args, ctx) => {
    const [y, m] = ymd(day(args, 0, ctx));
    return checked(dateSerial(y, m + Math.trunc(n(args, 1, ctx)) + 1, 0));
  },
  DAYS: (args, ctx) => day(args, 0, ctx) - day(args, 1, ctx),
  DATEDIF: datedif,
  NETWORKDAYS: networkdays,
  WORKDAY: workday,

  PMT: (args, ctx) => {
    const [rate, count, pv, fv] = [n(args, 0, ctx), n(args, 1, ctx), n(args, 2, ctx), n(args, 3, ctx, 0)];
    if (count === 0) return err("#NUM!");
    if (rate === 0) return -(pv + fv) / count;
    const growth = (1 + rate) ** count;
    return finite((-(pv * growth + fv) * rate) / ((1 + rate * due(args, 4, ctx)) * (growth - 1)));
  },
  FV: (args, ctx) => finite(-balance(n(args, 0, ctx), n(args, 1, ctx), n(args, 2, ctx, 0), n(args, 3, ctx, 0), 0, due(args, 4, ctx))),
  PV: (args, ctx) => {
    const [rate, count] = [n(args, 0, ctx), n(args, 1, ctx)];
    return finite(-balance(rate, count, n(args, 2, ctx, 0), 0, n(args, 3, ctx, 0), due(args, 4, ctx)) / (1 + rate) ** count);
  },
  NPER: (args, ctx) => {
    const [rate, pmt, pv, fv] = [n(args, 0, ctx), n(args, 1, ctx), n(args, 2, ctx), n(args, 3, ctx, 0)];
    if (rate === 0) return pmt === 0 ? err("#NUM!") : -(pv + fv) / pmt;
    const a = pmt * (1 + rate * due(args, 4, ctx));
    return finite(Math.log((a - fv * rate) / (a + pv * rate)) / Math.log(1 + rate));
  },
  RATE: (args, ctx) => {
    const [count, pmt, pv, fv, at] = [n(args, 0, ctx), n(args, 1, ctx, 0), n(args, 2, ctx), n(args, 3, ctx, 0), due(args, 4, ctx)];
    return count <= 0 ? err("#NUM!") : solve((r) => balance(r, count, pmt, pv, fv, at), n(args, 5, ctx, 0.1));
  },
  NPV: (args, ctx) => {
    const rate = n(args, 0, ctx);
    return rate === -1 ? err("#DIV/0!") : finite(npv(rate, ok(numbers(args.slice(1), ctx)), 1));
  },
  IRR: (args, ctx) => {
    const flows = ok(numbers(args.slice(0, 1), ctx));
    if (!flows.some((x) => x > 0) || !flows.some((x) => x < 0)) return err("#NUM!");
    return solve((r) => npv(r, flows, 0), n(args, 1, ctx, 0.1));
  },
};

/** The result of one of these functions, or undefined when it isn't one. */
export function callMore(name: string, args: Node[], ctx: EvalContext): Value | undefined {
  if (!Object.hasOwn(MORE, name)) return undefined;
  try {
    return MORE[name]!(args, ctx);
  } catch (e) {
    if (e instanceof Fail) return e.value;
    throw e;
  }
}

/* ---------- names in files ---------- */

/** Functions newer than the XLSX format: files name them with "_xlfn." before, or Excel shows #NAME?. */
const NEWER = new Set([
  "AGGREGATE", "CONCAT", "DAYS", "IFNA", "IFS", "ISOWEEKNUM", "MAXIFS", "MINIFS", "MODE.SNGL", "PERCENTILE.EXC", "PERCENTILE.INC", "QUARTILE.EXC", "QUARTILE.INC", "RANK.AVG", "RANK.EQ",
  "STDEV.P", "STDEV.S", "SWITCH", "TEXTAFTER", "TEXTBEFORE", "TEXTJOIN", "UNICHAR", "UNICODE", "VAR.P", "VAR.S", "XLOOKUP", "XMATCH", "XOR",
]);

/** A formula with each function name rewritten; text and quoted sheet names are left alone. */
const mapNames = (src: string, f: (name: string) => string) =>
  src.replace(/"(?:[^"]|"")*"|'(?:[^']|'')*'|([A-Za-z_][A-Za-z0-9_.]*)(?=\s*\()/g, (all: string, name?: string) => (name ? f(name) : all));

/** A formula as an XLSX file stores it. */
export const fileFormula = (src: string) => mapNames(src, (name) => (NEWER.has(name.toUpperCase()) ? `_xlfn.${name.toUpperCase()}` : name));
/** A file's formula as it is typed: without the prefix of the functions known here. */
export const typedFormula = (src: string) => mapNames(src, (name) => (/^_xlfn\./i.test(name) && NEWER.has(name.slice(6).toUpperCase()) ? name.slice(6) : name));
