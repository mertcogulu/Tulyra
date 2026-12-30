/**
 * Formulas written into Excel 97–2003 files (BIFF8), as tokens in reverse Polish order. Each token that stands
 * for cells says whether a reference, a value or an array is wanted, which Excel relies on. Own code; how many
 * arguments functions take and of which kind was compared with Apache POI's list.
 */
import { table } from "@/lib/table";
import type { CellRef, Matrix, Node, Scalar } from "./sheet/formula";
import { MAX_COLS, MAX_ROWS } from "./sheet/formula";
import { FUNCTIONS, XLS_ERRORS, type XlsTokens } from "./xls-formula";

type Kind = "R" | "V" | "A";
const KIND: Record<Kind, number> = { R: 0x20, V: 0x40, A: 0x60 };

/** Functions by name: number, fewest and most arguments, and the kind of each (the last goes on). */
interface Known {
  id: number;
  min: number;
  max: number;
  kinds: string;
  fixed: boolean;
}
/** Functions with a changing number of arguments, and the kinds of those that take more than values. */
const COUNTS = `COUNT 0 30,IF 2 3,SUM 0 30,AVERAGE 1 30,MIN 1 30,MAX 1 30,ROW 0 1,COLUMN 0 1,NPV 2 30,STDEV 1 30,DOLLAR 1 2,FIXED 1 3,LOOKUP 2 3,INDEX 2 4,AND 1 30,OR 1 30,VAR 1 30,
LINEST 1 4,TREND 1 4,LOGEST 1 4,GROWTH 1 4,PV 3 5,FV 3 5,NPER 3 5,PMT 3 5,RATE 3 6,IRR 1 2,MATCH 2 3,WEEKDAY 1 2,OFFSET 3 5,SEARCH 2 3,CHOOSE 2 30,HLOOKUP 3 4,VLOOKUP 3 4,LOG 1 2,LEFT 1 2,
RIGHT 1 2,SUBSTITUTE 3 4,FIND 2 3,CELL 1 2,DDB 4 5,INDIRECT 1 2,IPMT 4 6,PPMT 4 6,COUNTA 0 30,PRODUCT 0 30,STDEVP 1 30,VARP 1 30,TRUNC 1 2,RANK 2 3,ADDRESS 2 5,DAYS360 2 3,VDB 5 7,MEDIAN 1 30,
SUMPRODUCT 1 30,DB 4 5,AVEDEV 1 30,BETADIST 3 5,BETAINV 3 5,PROB 3 4,DEVSQ 1 30,GEOMEAN 1 30,HARMEAN 1 30,SUMSQ 0 30,KURT 1 30,SKEW 1 30,ZTEST 2 3,PERCENTRANK 2 3,MODE 1 30,CONCATENATE 0 30,
SUBTOTAL 2 30,SUMIF 2 3,ROMAN 1 2,HYPERLINK 1 2,AVERAGEA 1 30,MAXA 1 30,MINA 1 30,STDEVPA 1 30,VARPA 1 30,STDEVA 1 30,VARA 1 30`;
const KINDS = `COUNT R,IF VRR,SUM R,AVERAGE R,MIN R,MAX R,ROW R,COLUMN R,NPV VR,STDEV R,LOOKUP VRR,INDEX RVVV,AND R,OR R,DCOUNT R,DSUM R,DAVERAGE R,DMIN R,DMAX R,DSTDEV R,VAR R,DVAR R,LINEST RRVV,
TREND RRRV,LOGEST RRVV,GROWTH RRRV,MIRR AVV,IRR AV,MATCH VRR,AREAS R,ROWS A,COLUMNS A,OFFSET RVVVV,TRANSPOSE A,CHOOSE VR,HLOOKUP VRRV,VLOOKUP VRRV,ISREF R,CELL VR,T R,N R,MDETERM A,MINVERSE A,
MMULT AA,COUNTA R,PRODUCT R,DPRODUCT R,STDEVP R,VARP R,DSTDEVP R,DVARP R,DCOUNTA R,RANK VRV,MEDIAN R,SUMPRODUCT A,DGET R,FREQUENCY RR,AVEDEV R,SUMXMY2 AA,SUMX2MY2 AA,SUMX2PY2 AA,CHITEST AA,
CORREL AA,COVAR AA,FORECAST VAA,FTEST AA,INTERCEPT AA,PEARSON AA,RSQ AA,STEYX AA,SLOPE AA,TTEST AAVV,PROB AAVV,DEVSQ R,GEOMEAN R,HARMEAN R,SUMSQ R,KURT R,SKEW R,ZTEST RVV,LARGE RV,SMALL RV,
QUARTILE RV,PERCENTILE RV,PERCENTRANK RVV,MODE A,TRIMMEAN RV,SUBTOTAL VR,SUMIF RVR,COUNTIF RV,COUNTBLANK R,AVERAGEA R,MAXA R,MINA R,STDEVPA R,VARPA R,STDEVA R,VARA R`;
const list = (s: string) => new Map(s.split(",").map((x) => [x.trim().split(" ")[0]!, x.trim().split(" ").slice(1)]));
const KNOWN = (() => {
  const [counts, kinds] = [list(COUNTS), list(KINDS)];
  const out = new Map<string, Known>();
  for (const [id, entry] of Object.entries(FUNCTIONS)) {
    const [name, count] = entry.split(" ") as [string, string?];
    const range = counts.get(name);
    // One whose arguments aren't known here is written as its result.
    if (count === undefined && !range) continue;
    out.set(name, { id: Number(id), min: Number(count ?? range![0]), max: Number(count ?? range![1]), kinds: kinds.get(name)?.[0] ?? "V", fixed: count !== undefined });
  }
  return out;
})();
/** Functions that give references or arrays; others give values. */
const GIVES: Record<string, Kind> = table({ IF: "R", INDEX: "R", OFFSET: "R", CHOOSE: "R", INDIRECT: "R", LINEST: "A", TREND: "A", LOGEST: "A", GROWTH: "A", TRANSPOSE: "A", MINVERSE: "A", MMULT: "A", FREQUENCY: "A" });
/** Functions that are worked out again whenever anything changes. */
const VOLATILE = new Set(["RAND", "NOW", "OFFSET", "CELL", "INDIRECT", "TODAY"]);

const OPERATORS: Record<string, [token: number, rank: number]> = table({ "=": [0x0b, 1], "<": [0x09, 1], ">": [0x0d, 1], "<=": [0x0a, 1], ">=": [0x0c, 1], "<>": [0x0e, 1], "&": [0x08, 2], "+": [0x03, 3], "-": [0x04, 3], "*": [0x05, 4], "/": [0x06, 4], "^": [0x07, 5] });
const rank = (n: Node) => (n.t === "bin" ? (OPERATORS[n.op]?.[1] ?? 0) : n.t === "pct" ? 6 : n.t === "neg" || (n.t === "num" && n.v < 0) ? 7 : 8);
const ERRORS = new Map(Object.entries(XLS_ERRORS).map(([code, text]) => [text, Number(code)]));
export const xlsErrorCode = (text: string) => ERRORS.get(text);

/** Excel 97–2003 take at most this many bytes of tokens, and functions inside each other. */
const MAX_TOKENS = 1800;
const MAX_NESTED = 8;
const LAST_ROW = 0xffff;
const LAST_COL = 0xff;

class DoesNotFit extends Error {}
const w16 = (n: number) => [n & 0xff, (n >> 8) & 0xff];
const f64 = (n: number) => [...new Uint8Array(new Float64Array([n]).buffer)];
const chars = (s: string) => [1, ...Array.from({ length: s.length }, (_, i) => w16(s.charCodeAt(i))).flat()];

/**
 * A formula as tokens; null when the format can't hold it: a newer function, cells past its last row or column, or too
 * much of it. `place` gives the number by which the file refers to a sheet; `array` is for array formulas. `rule` is for
 * rules, which stand for many cells: references are stored as distances from the first of them, and none leads to other
 * sheets; with `cells` the formula gives cells rather than a value, as those of names do ("cells"). `name` gives the
 * number of a defined name.
 */
export function xlsTokens(node: Node, place: (sheet: string) => number | null, array: boolean | "cells" = false, rule?: { row: number; col: number; sheet: string; cells: boolean }, name?: (name: string) => number | null): XlsTokens | null {
  const out: number[] = [];
  const extra: number[] = [];
  const put = (...b: number[]) => {
    if (out.length + b.length > MAX_TOKENS) throw new DoesNotFit();
    out.push(...b);
  };
  const kindOf = (want: Kind, own: Kind, force: boolean): Kind => (want === "V" ? (force ? "A" : "V") : want === "A" ? "A" : force ? "R" : own);
  const cell = (row: number, col: number, relRow: boolean, relCol: boolean) => col | (relCol ? 0x4000 : 0) | (relRow ? 0x8000 : 0);
  const row16 = (row: number, rel: boolean) => w16(rule && rel ? (row - rule.row) & 0xffff : row);
  const col16 = (col: number, relRow: boolean, relCol: boolean) => w16(cell(0, rule && relCol ? (col - rule.col) & 0xff : col, relRow, relCol));
  /** The sheet a reference names, unless it is the rule's own. */
  const other = (sheet: string | undefined) => (rule && sheet?.toLowerCase() === rule.sheet.toLowerCase() ? undefined : sheet);
  const sheetPlace = (sheet: string) => {
    if (rule) throw new DoesNotFit();
    const i = place(sheet);
    if (i === null) throw new DoesNotFit();
    return w16(i);
  };
  const value = (v: Scalar): number[] => {
    if (typeof v === "number") return [1, ...f64(v)];
    if (typeof v === "string") {
      if (v.length > 255) throw new DoesNotFit();
      return [2, ...w16(v.length), ...chars(v)];
    }
    if (typeof v === "boolean") return [4, v ? 1 : 0, 0, 0, 0, 0, 0, 0, 0];
    if (v === null) return [0, 0, 0, 0, 0, 0, 0, 0, 0];
    return [0x10, ERRORS.get(v.error) ?? 0x2a, 0, 0, 0, 0, 0, 0, 0];
  };

  const area = (from: CellRef, to: CellRef, kind: number) => {
    const along = (a: number, b: number, absA: boolean, absB: boolean, all: number, last: number) => {
      const [lo, hi, absLo, absHi] = a <= b ? [a, b, absA, absB] : [b, a, absB, absA];
      // Whole columns and rows end where the sheet does.
      const whole = lo === 0 && hi === all - 1;
      const end = whole ? last : hi;
      if (end > last) throw new DoesNotFit();
      return { lo, hi: end, relLo: !absLo && !(rule && whole), relHi: !absHi && !(rule && whole) };
    };
    const r = along(from.row, to.row, from.absRow, to.absRow, MAX_ROWS, LAST_ROW);
    const c = along(from.col, to.col, from.absCol, to.absCol, MAX_COLS, LAST_COL);
    const body = [...row16(r.lo, r.relLo), ...row16(r.hi, r.relHi), ...col16(c.lo, r.relLo, c.relLo), ...col16(c.hi, r.relHi, c.relHi)];
    const sheet = other(from.sheet);
    if (sheet !== undefined) put(kind | 0x1b, ...sheetPlace(sheet), ...body);
    else put(kind | (rule && (r.relLo || r.relHi || c.relLo || c.relHi) ? 0x0d : 0x05), ...body);
  };

  const walk = (n: Node, want: Kind, force: boolean, nested: number): void => {
    /** A part of an operator, in brackets where it would be read differently without them. */
    const part = (x: Node, brackets: boolean) => {
      walk(x, want === "R" ? "V" : want, force, nested);
      if (brackets) put(0x15);
    };
    switch (n.t) {
      case "num":
        if (Number.isInteger(n.v) && n.v >= 0 && n.v <= 0xffff && !Object.is(n.v, -0)) put(0x1e, ...w16(n.v));
        else put(0x1f, ...f64(n.v));
        return;
      case "str":
        if (n.v.length > 255) throw new DoesNotFit();
        put(0x17, n.v.length, ...chars(n.v));
        return;
      case "bool":
        put(0x1d, n.v ? 1 : 0);
        return;
      case "err": {
        const code = ERRORS.get(n.v);
        if (code === undefined) throw new DoesNotFit();
        put(0x1c, code);
        return;
      }
      case "missing":
        put(0x16);
        return;
      case "ref": {
        const { row, col, absRow, absCol } = n.ref;
        const sheet = other(n.ref.sheet);
        if (row > LAST_ROW || col > LAST_COL) throw new DoesNotFit();
        const kind = KIND[kindOf(want, "R", force)];
        const at = [...row16(row, !absRow), ...col16(col, !absRow, !absCol)];
        if (sheet !== undefined) put(kind | 0x1a, ...sheetPlace(sheet), ...at);
        else put(kind | (rule && !(absRow && absCol) ? 0x0c : 0x04), ...at);
        return;
      }
      case "range":
        area(n.from, n.to, KIND[kindOf(want, "R", force)]);
        return;
      case "val": {
        const v = n.v;
        if (!Array.isArray(v)) throw new DoesNotFit();
        const m = v as Matrix;
        const cols = m[0]?.length ?? 0;
        if (m.size || !cols || cols > 256 || m.length > LAST_ROW || m.some((line) => line.length !== cols) || cols * m.length > 1000) throw new DoesNotFit();
        put(KIND[kindOf(want, "A", force)], 0, 0, 0, 0, 0, 0, 0);
        extra.push(cols - 1, ...w16(m.length - 1), ...m.flatMap((line) => line.flatMap(value)));
        return;
      }
      case "neg":
        part(n.a, rank(n.a) < 7);
        put(0x13);
        return;
      case "pct":
        part(n.a, rank(n.a) < 6);
        put(0x14);
        return;
      case "bin": {
        const op = OPERATORS[n.op];
        if (!op) throw new DoesNotFit();
        part(n.a, rank(n.a) < op[1]);
        part(n.b, rank(n.b) <= op[1]);
        put(op[0]);
        return;
      }
      case "name": {
        const i = name?.(n.v);
        if (!i) throw new DoesNotFit();
        put(KIND[kindOf(want, "R", force)] | 0x03, ...w16(i), 0, 0);
        return;
      }
      case "call": {
        const f = KNOWN.get(n.name);
        if (!f || n.args.length < f.min || n.args.length > f.max || nested >= MAX_NESTED) throw new DoesNotFit();
        const gives = GIVES[n.name] ?? "V";
        let kind: Kind;
        let inside = false;
        if (force) {
          kind = gives === "R" && want === "R" ? "R" : "A";
          inside = gives === "V";
        } else if (gives === want) kind = gives;
        else if (want === "V") kind = "V";
        else if (want === "A") {
          kind = gives === "V" ? "A" : "R";
          inside = gives === "V";
        } else kind = gives;
        n.args.forEach((x, i) => walk(x, f.kinds[Math.min(i, f.kinds.length - 1)] as Kind, inside, nested + 1));
        if (f.fixed) put(KIND[kind] | 0x01, ...w16(f.id));
        else put(KIND[kind] | 0x02, n.args.length, ...w16(f.id));
        return;
      }
      default:
        throw new DoesNotFit();
    }
  };

  const changing = (n: Node): boolean => (n.t === "call" ? VOLATILE.has(n.name) || n.args.some(changing) : n.t === "bin" ? changing(n.a) || changing(n.b) : n.t === "neg" || n.t === "pct" ? changing(n.a) : false);
  try {
    if (!rule && array !== "cells" && changing(node)) put(0x19, 1, 0, 0);
    walk(node, array === true ? "A" : array === "cells" || rule?.cells ? "R" : "V", false, 0);
    if (out.length + extra.length > 8000) return null;
    return { rgce: Uint8Array.from(out), extra: Uint8Array.from(extra) };
  } catch (e) {
    if (e instanceof DoesNotFit) return null;
    throw e;
  }
}
