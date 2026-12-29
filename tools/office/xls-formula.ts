/**
 * Formulas of Excel 97–2003 files (BIFF8), which store them as tokens in reverse Polish order,
 * turned into the text they are typed as. Own code, from the published format (MS-XLS).
 */
import { MAX_FORMULA, numberText, spanText, type CellRef } from "./sheet/formula";

const u16 = (d: Uint8Array, o: number) => d[o]! | (d[o + 1]! << 8);
const u32 = (d: Uint8Array, o: number) => (u16(d, o) | (u16(d, o + 2) << 16)) >>> 0;

export const XLS_ERRORS: Record<number, string> = { 0x00: "#NULL!", 0x07: "#DIV/0!", 0x0f: "#VALUE!", 0x17: "#REF!", 0x1d: "#NAME?", 0x24: "#NUM!", 0x2a: "#N/A" };

/** Functions by number; a digit after the name is how many arguments the short token (tFunc) takes. */
export const FUNCTIONS: Record<number, string> = Object.fromEntries(
  `0 COUNT,1 IF,2 ISNA 1,3 ISERROR 1,4 SUM,5 AVERAGE,6 MIN,7 MAX,8 ROW,9 COLUMN,10 NA 0,11 NPV,12 STDEV,13 DOLLAR,14 FIXED,15 SIN 1,16 COS 1,17 TAN 1,18 ATAN 1,19 PI 0,
20 SQRT 1,21 EXP 1,22 LN 1,23 LOG10 1,24 ABS 1,25 INT 1,26 SIGN 1,27 ROUND 2,28 LOOKUP,29 INDEX,30 REPT 2,31 MID 3,32 LEN 1,33 VALUE 1,34 TRUE 0,35 FALSE 0,36 AND,37 OR,38 NOT 1,39 MOD 2,
40 DCOUNT 3,41 DSUM 3,42 DAVERAGE 3,43 DMIN 3,44 DMAX 3,45 DSTDEV 3,46 VAR,47 DVAR 3,48 TEXT 2,49 LINEST,50 TREND,51 LOGEST,52 GROWTH,56 PV,57 FV,58 NPER,59 PMT,60 RATE,61 MIRR 3,62 IRR,63 RAND 0,
64 MATCH,65 DATE 3,66 TIME 3,67 DAY 1,68 MONTH 1,69 YEAR 1,70 WEEKDAY,71 HOUR 1,72 MINUTE 1,73 SECOND 1,74 NOW 0,75 AREAS 1,76 ROWS 1,77 COLUMNS 1,78 OFFSET,82 SEARCH,83 TRANSPOSE 1,86 TYPE 1,
97 ATAN2 2,98 ASIN 1,99 ACOS 1,100 CHOOSE,101 HLOOKUP,102 VLOOKUP,105 ISREF 1,109 LOG,111 CHAR 1,112 LOWER 1,113 UPPER 1,114 PROPER 1,115 LEFT,116 RIGHT,117 EXACT 2,118 TRIM 1,119 REPLACE 4,
120 SUBSTITUTE,121 CODE 1,124 FIND,125 CELL,126 ISERR 1,127 ISTEXT 1,128 ISNUMBER 1,129 ISBLANK 1,130 T 1,131 N 1,140 DATEVALUE 1,141 TIMEVALUE 1,142 SLN 3,143 SYD 4,144 DDB,148 INDIRECT,
162 CLEAN 1,163 MDETERM 1,164 MINVERSE 1,165 MMULT 2,167 IPMT,168 PPMT,169 COUNTA,183 PRODUCT,184 FACT 1,189 DPRODUCT 3,190 ISNONTEXT 1,193 STDEVP,194 VARP,195 DSTDEVP 3,196 DVARP 3,197 TRUNC,
198 ISLOGICAL 1,199 DCOUNTA 3,204 USDOLLAR,205 FINDB,206 SEARCHB,207 REPLACEB 4,208 LEFTB,209 RIGHTB,210 MIDB 3,211 LENB 1,212 ROUNDUP 2,213 ROUNDDOWN 2,216 RANK,219 ADDRESS,220 DAYS360,221 TODAY 0,
222 VDB,227 MEDIAN,228 SUMPRODUCT,229 SINH 1,230 COSH 1,231 TANH 1,232 ASINH 1,233 ACOSH 1,234 ATANH 1,235 DGET 3,244 INFO 1,247 DB,252 FREQUENCY 2,261 ERROR.TYPE 1,269 AVEDEV,270 BETADIST,
271 GAMMALN 1,272 BETAINV,273 BINOMDIST 4,274 CHIDIST 2,275 CHIINV 2,276 COMBIN 2,277 CONFIDENCE 3,278 CRITBINOM 3,279 EVEN 1,280 EXPONDIST 3,281 FDIST 3,282 FINV 3,283 FISHER 1,284 FISHERINV 1,
285 FLOOR 2,286 GAMMADIST 4,287 GAMMAINV 3,288 CEILING 2,289 HYPGEOMDIST 4,290 LOGNORMDIST 3,291 LOGINV 3,292 NEGBINOMDIST 3,293 NORMDIST 4,294 NORMSDIST 1,295 NORMINV 3,296 NORMSINV 1,
297 STANDARDIZE 3,298 ODD 1,299 PERMUT 2,300 POISSON 3,301 TDIST 3,302 WEIBULL 4,303 SUMXMY2 2,304 SUMX2MY2 2,305 SUMX2PY2 2,306 CHITEST 2,307 CORREL 2,308 COVAR 2,309 FORECAST 3,310 FTEST 2,
311 INTERCEPT 2,312 PEARSON 2,313 RSQ 2,314 STEYX 2,315 SLOPE 2,316 TTEST 4,317 PROB,318 DEVSQ,319 GEOMEAN,320 HARMEAN,321 SUMSQ,322 KURT,323 SKEW,324 ZTEST,325 LARGE 2,326 SMALL 2,327 QUARTILE 2,
328 PERCENTILE 2,329 PERCENTRANK,330 MODE,331 TRIMMEAN 2,332 TINV 2,336 CONCATENATE,337 POWER 2,342 RADIANS 1,343 DEGREES 1,344 SUBTOTAL,345 SUMIF,346 COUNTIF 2,347 COUNTBLANK 1,350 ISPMT 4,
351 DATEDIF 3,354 ROMAN,358 GETPIVOTDATA,359 HYPERLINK,360 PHONETIC 1,361 AVERAGEA,362 MAXA,363 MINA,364 STDEVPA,365 VARPA,366 STDEVA,367 VARA`
    .split(",")
    .map((f) => {
      const [id, ...rest] = f.trim().split(" ");
      return [Number(id), rest.join(" ")];
    }),
);

const BINARY: Record<number, string> = { 0x03: "+", 0x04: "-", 0x05: "*", 0x06: "/", 0x07: "^", 0x08: "&", 0x09: "<", 0x0a: "<=", 0x0b: "=", 0x0c: ">=", 0x0d: ">", 0x0e: "<>", 0x0f: " ", 0x10: ",", 0x11: ":" };

/** The tokens of one formula, with the data of its arrays after them. */
export interface XlsTokens {
  rgce: Uint8Array;
  extra: Uint8Array;
}

/** The parts of a workbook that formulas point to. */
export interface XlsLinks {
  /** The sheet a reference's number stands for; "" for the whole workbook, null for another file or several sheets, undefined for a deleted one. */
  sheet: (ixti: number) => string | null | undefined;
  /** Defined names, by their number from 1. */
  names: { name: string; tokens: XlsTokens | null; /** Stays in formulas. */ keep?: boolean }[];
  /** A name of an add-in or another file. */
  outer: (ixti: number, index: number) => { name: string; addIn: boolean } | null;
}

/** Tokens at `o`: their length (two bytes there), then the tokens at `from`. */
export function tokensAt(d: Uint8Array, o: number, from = o + 2): XlsTokens | null {
  if (o + 2 > d.length) return null;
  const end = from + u16(d, o);
  return end > d.length ? null : { rgce: d.subarray(from, end), extra: d.subarray(end) };
}

/** The cell whose shared or array formula these tokens stand for, if they do. */
export function sharedAt({ rgce }: XlsTokens): { row: number; col: number } | null {
  return rgce[0] === 0x01 && rgce.length >= 5 ? { row: u16(rgce, 1), col: u16(rgce, 3) } : null;
}

class Unreadable extends Error {}
const MAX_DEPTH = 8;

/** A reader of a workbook's formulas; it stops giving them when a file asks for too much work. */
export function xlsFormulas(links: XlsLinks): (tokens: XlsTokens, row: number, col: number, shared?: boolean) => string | null {
  let work = 200_000_000;
  let chars = 100_000_000;

  function decode({ rgce: d, extra: x }: XlsTokens, row: number, col: number, relative: boolean, inName: number): string {
    const stack: { text: string; called?: string }[] = [];
    let p = 0;
    let e = 0;
    const need = (n: number) => {
      if (p + n > d.length) throw new Unreadable();
      const at = p;
      p += n;
      return at;
    };
    const more = (n: number) => {
      if (e + n > x.length) throw new Unreadable();
      const at = e;
      e += n;
      return at;
    };
    const push = (text: string, called?: string) => {
      // Text counts as work too, also in formulas that turn out to be damaged.
      if (text.length > MAX_FORMULA || (work -= text.length) < 0) throw new Unreadable();
      stack.push({ text, called });
    };
    const pop = () => {
      const v = stack.pop();
      if (!v) throw new Unreadable();
      return v;
    };
    /** `offsets`: places relative to the cell are stored as distances from it, going round at the sheet's edge. */
    const cell = (r: number, c: number, offsets: boolean): CellRef => {
      const [relCol, relRow] = [(c & 0x4000) !== 0, (c & 0x8000) !== 0];
      const [cc, rr] = [c & 0xff, r];
      return { row: offsets && relRow ? (row + rr) & 0xffff : rr, col: offsets && relCol ? (col + cc) & 0xff : cc, absRow: !relRow, absCol: !relCol };
    };
    const area = (at: number, offsets: boolean, sheet?: string) => {
      const [r1, r2, c1, c2] = [u16(d, at), u16(d, at + 2), u16(d, at + 4), u16(d, at + 6)];
      const [from, to] = [cell(r1, c1, offsets), cell(r2, c2, offsets)];
      const whole = from.row === 0 && to.row === 0xffff ? "cols" : from.col === 0 && to.col === 0xff ? "rows" : undefined;
      return spanText({ sheet, from, to, whole });
    };
    /** Where a reference to another sheet goes: text for ones the editor can't follow, so that it says so. */
    const onSheet = (ixti: number, f: (sheet: string) => string) => {
      const sheet = links.sheet(ixti);
      return sheet === undefined ? "#REF!" : sheet === null || sheet === "" ? `[${ixti + 1}]!${f("A").replace(/^A!/, "")}` : f(sheet);
    };
    const call = (name: string, count: number) => {
      if (count > stack.length) throw new Unreadable();
      const args = count ? stack.splice(-count).map((a) => a.text) : [];
      push(`${name}(${args.join(",")})`);
    };
    const string = (bytes: Uint8Array, take: (n: number) => number, chars16: number) => {
      if (chars16 > MAX_FORMULA || (work -= chars16) < 0) throw new Unreadable();
      const high = bytes[take(1)]! & 1;
      const at = take(chars16 * (high ? 2 : 1));
      let s = "";
      for (let i = 0; i < chars16; i++) s += String.fromCharCode(high ? u16(bytes, at + i * 2) : bytes[at + i]!);
      return `"${s.replace(/"/g, '""')}"`;
    };
    const double = (bytes: Uint8Array, at: number) => {
      const v = new DataView(bytes.buffer, bytes.byteOffset + at, 8).getFloat64(0, true);
      if (!Number.isFinite(v)) throw new Unreadable();
      return numberText(v);
    };
    const errorText = (code: number) => XLS_ERRORS[code] ?? "#N/A";

    while (p < d.length) {
      if (--work < 0) throw new Unreadable();
      const id = d[p++]!;
      const token = id < 0x20 ? id : (id & 0x1f) | 0x20;
      const op = BINARY[token];
      if (op) {
        const b = pop().text;
        push(pop().text + op + b);
        continue;
      }
      switch (token) {
        case 0x12:
          push("+" + pop().text);
          break;
        case 0x13:
          push("-" + pop().text);
          break;
        case 0x14:
          push(pop().text + "%");
          break;
        case 0x15:
          push(`(${pop().text})`);
          break;
        case 0x16:
          push("");
          break;
        case 0x17:
          push(string(d, need, d[need(1)]!));
          break;
        case 0x19: {
          const at = need(3);
          const flags = d[at]!;
          // The jump table of CHOOSE; spaces and other marks are left out.
          if (flags & 0x04) need((u16(d, at + 1) + 1) * 2);
          else if (flags & 0x10) call("SUM", 1);
          break;
        }
        case 0x1c:
          push(errorText(d[need(1)]!));
          break;
        case 0x1d:
          push(d[need(1)] ? "TRUE" : "FALSE");
          break;
        case 0x1e:
          push(String(u16(d, need(2))));
          break;
        case 0x1f:
          push(double(d, need(8)));
          break;
        case 0x20: {
          need(7);
          const at = more(3);
          const [cols, rows] = [x[at]! + 1, u16(x, at + 1) + 1];
          if ((work -= cols * rows) < 0) throw new Unreadable();
          const lines: string[] = [];
          for (let r = 0; r < rows; r++) {
            const line: string[] = [];
            for (let c = 0; c < cols; c++) {
              const type = x[more(1)]!;
              if (type === 2) line.push(string(x, more, u16(x, more(2))));
              else {
                const v = more(8);
                if (type === 1) line.push(double(x, v));
                else if (type === 4) line.push(x[v] ? "TRUE" : "FALSE");
                else if (type === 0x10) line.push(errorText(x[v]!));
                else throw new Unreadable();
              }
            }
            lines.push(line.join(","));
          }
          push(`{${lines.join(";")}}`);
          break;
        }
        case 0x21: {
          const [name, count] = (FUNCTIONS[u16(d, need(2))] ?? "").split(" ");
          if (!name || count === undefined) throw new Unreadable();
          call(name, Number(count));
          break;
        }
        case 0x22: {
          const at = need(3);
          const count = d[at]! & 0x7f;
          const number = u16(d, at + 1);
          if (number === 0xff) {
            // A function of an add-in, a macro or a newer Excel: its name is the first argument.
            const own = count > 0 ? stack[stack.length - count]?.called : undefined;
            if (!own || !/^[\p{L}_][\p{L}\p{N}_.]*$/u.test(own)) throw new Unreadable();
            stack.splice(-count, 1);
            call(own, count - 1);
          } else {
            const name = FUNCTIONS[number]?.split(" ")[0];
            if (!name) throw new Unreadable();
            call(name, count);
          }
          break;
        }
        case 0x23: {
          const n = links.names[u32(d, need(4)) - 1];
          if (!n) throw new Unreadable();
          // A function's name stands for itself; other names for what they mean here.
          const called = n.name;
          if (n.keep || /^_xl/i.test(called) || !n.tokens || !n.tokens.rgce.length) push(called, called);
          else {
            if (inName >= MAX_DEPTH) throw new Unreadable();
            const text = decode(n.tokens, row, col, true, inName + 1);
            push(/^(?:[^-+*/^&<>=%,\s"'{}]+|'(?:[^']|'')*'![^-+*/^&<>=%,\s"'{}]+)$/.test(text) ? text : `(${text})`, called);
          }
          break;
        }
        case 0x24: {
          const at = need(4);
          push(spanText({ from: cell(u16(d, at), u16(d, at + 2), false) }));
          break;
        }
        case 0x25:
          push(area(need(8), false));
          break;
        case 0x26:
        case 0x27:
        case 0x28:
          // Excel's notes for itself; the reference they are about follows.
          need(6);
          if (token === 0x26) {
            const n = u16(x, more(2));
            more(n * 8);
          }
          break;
        case 0x29:
          need(2);
          break;
        case 0x2a:
          need(4);
          push("#REF!");
          break;
        case 0x2b:
          need(8);
          push("#REF!");
          break;
        case 0x2c: {
          const at = need(4);
          push(spanText({ from: cell(u16(d, at), u16(d, at + 2), true) }));
          break;
        }
        case 0x2d:
          push(area(need(8), true));
          break;
        case 0x39: {
          const at = need(6);
          const n = links.outer(u16(d, at), u32(d, at + 2));
          if (!n) throw new Unreadable();
          push(n.addIn ? n.name : `[${u16(d, at) + 1}]!${n.name}`, n.addIn ? n.name : undefined);
          break;
        }
        case 0x3a: {
          const at = need(6);
          push(onSheet(u16(d, at), (sheet) => spanText({ sheet, from: cell(u16(d, at + 2), u16(d, at + 4), relative) })));
          break;
        }
        case 0x3b: {
          const at = need(10);
          push(onSheet(u16(d, at), (sheet) => area(at + 2, relative, sheet)));
          break;
        }
        case 0x3c:
          need(6);
          push("#REF!");
          break;
        case 0x3d:
          need(10);
          push("#REF!");
          break;
        default:
          throw new Unreadable();
      }
    }
    if (stack.length !== 1) throw new Unreadable();
    return stack[0]!.text;
  }

  return (tokens, row, col, shared = false) => {
    try {
      const text = "=" + decode(tokens, row, col, shared, 0);
      if (text === "=" || text.length > MAX_FORMULA || (chars -= text.length) < 0) return null;
      return text;
    } catch (e) {
      if (e instanceof Unreadable) return null;
      throw e;
    }
  };
}
