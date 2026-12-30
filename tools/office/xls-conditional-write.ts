/**
 * Conditional formatting written into Excel 97–2003 files (BIFF8), as such Excels have it: up to three
 * conditions for the same cells, each a comparison with a value or one of a few formulas. Own code, from
 * the published format (MS-XLS).
 */
import { EDGES, parseBorder } from "./cell-border";
import type { CellStyle } from "./cell-style";
import { anchorOf, type CondRule } from "./conditional";
import type { MergedRange } from "./merges";
import { cellName } from "./sheet/formula";
import { asNumber } from "./xlsx";
import { LINES } from "./xls-style";
import { pack } from "./xls-write";

const OPERATORS = ["", "between", "notBetween", "equal", "notEqual", "greaterThan", "lessThan", "greaterThanOrEqual", "lessThanOrEqual"];
/** The most ranges of one block, and conditions for the same cells. */
const RANGES = 1026;
const CONDITIONS = 3;

const bytes = (...b: number[]) => Uint8Array.from(b);
const text = (s: string) => pack([1, 0x17], [1, s.length], [1, 1], ...Array.from({ length: s.length }, (_, i): [2, number] => [2, s.charCodeAt(i)]));
/** The cell the rule is worked out for: a reference no rows and columns away from it. */
const SELF = bytes(0x4c, 0, 0, 0, 0xc0);
/** Functions by their number, with a set number of arguments and with two. */
const call = (id: number) => bytes(0x41, id, 0);
const call2 = (id: number) => bytes(0x42, 2, id, 0);
const [ISERROR, LEN, NOT, TRIM, SEARCH, LEFT, RIGHT] = [call(3), call(32), call(38), call(118), call2(82), call2(115), call2(116)];
const [EQUAL, OVER, ZERO] = [bytes(0x0b), bytes(0x0d), bytes(0x1e, 0, 0)];

/** A constant such as =5, ="a" or =TRUE; null for other formulas. */
function constant(f: string | undefined): Uint8Array | null {
  const src = f?.slice(1) ?? "";
  const s = /^"((?:[^"]|"")*)"$/.exec(src);
  if (s) {
    const t = s[1]!.replace(/""/g, '"');
    return t.length <= 255 ? text(t) : null;
  }
  if (src === "TRUE" || src === "FALSE") return bytes(0x1d, src === "TRUE" ? 1 : 0);
  const n = asNumber(src);
  if (n === null) return null;
  return Number.isInteger(n) && n >= 0 && n <= 0xffff && !Object.is(n, -0) ? pack([1, 0x1e], [2, n]) : pack([1, 0x1f], new Uint8Array(new Float64Array([n]).buffer));
}

/** A rule's kind, comparison and two formulas; null for one the format of Excel 97–2003 can't say, or not surely. */
function condition(rule: CondRule): { ct: 1 | 2; cp: number; one: Uint8Array; two: Uint8Array } | null {
  const none = new Uint8Array();
  const made = (...tokens: Uint8Array[]) => ({ ct: 2 as const, cp: 0, one: pack(...tokens), two: none });
  if (rule.type === "cellIs") {
    const cp = OPERATORS.indexOf(rule.attrs.operator ?? "equal");
    const [one, two] = [constant(rule.formulas[0]), cp <= 2 ? constant(rule.formulas[1]) : none];
    return cp > 0 && one && two ? { ct: 1, cp, one, two } : null;
  }
  const t = rule.attrs.text;
  if (t !== undefined && t !== "" && t.length <= 255) {
    if (rule.type === "containsText") return made(text(t), SELF, SEARCH, ISERROR, NOT);
    if (rule.type === "notContainsText") return made(text(t), SELF, SEARCH, ISERROR);
    if (rule.type === "beginsWith" || rule.type === "endsWith") return made(SELF, text(t), LEN, rule.type === "beginsWith" ? LEFT : RIGHT, text(t), EQUAL);
  }
  if (rule.type === "containsBlanks") return made(SELF, TRIM, LEN, ZERO, EQUAL);
  if (rule.type === "notContainsBlanks") return made(SELF, TRIM, LEN, ZERO, OVER);
  if (rule.type === "containsErrors") return made(SELF, ISERROR);
  if (rule.type === "notContainsErrors") return made(SELF, ISERROR, NOT);
  return null;
}

/** The kind of a rule given as a formula, from the forms written above and by Excel itself. */
export function knownFormula(formula: string, row: number, col: number): Pick<CondRule, "type" | "attrs"> | null {
  const cell = cellName(row, col);
  const plain: Record<string, CondRule["type"]> = { [`=LEN(TRIM(${cell}))=0`]: "containsBlanks", [`=LEN(TRIM(${cell}))>0`]: "notContainsBlanks", [`=ISERROR(${cell})`]: "containsErrors", [`=NOT(ISERROR(${cell}))`]: "notContainsErrors" };
  if (Object.hasOwn(plain, formula)) return { type: plain[formula]!, attrs: {} };
  const quoted = /"((?:[^"]|"")*)"/.exec(formula);
  if (!quoted) return null;
  const attrs = (operator: string) => ({ operator, text: quoted[1]!.replace(/""/g, '"') });
  const find = `ISERROR(SEARCH(${quoted[0]},${cell}))`;
  if (formula === `=NOT(${find})`) return { type: "containsText", attrs: attrs("containsText") };
  if (formula === `=${find}`) return { type: "notContainsText", attrs: attrs("notContains") };
  if (formula === `=LEFT(${cell},LEN(${quoted[0]}))=${quoted[0]}`) return { type: "beginsWith", attrs: attrs("beginsWith") };
  if (formula === `=RIGHT(${cell},LEN(${quoted[0]}))=${quoted[0]}`) return { type: "endsWith", attrs: attrs("endsWith") };
  return null;
}

/** A rule's ranges within the sheet of an XLS file. */
function inside(ranges: MergedRange[]): MergedRange[] {
  return ranges.filter((m) => m.top <= 0xffff && m.left <= 0xff).map((m) => ({ ...m, bottom: Math.min(m.bottom, 0xffff), right: Math.min(m.right, 0xff) }));
}

/** Whether a rule can be kept in an XLS file. */
export const fitsXls = (rule: CondRule) => rule.ranges.length <= RANGES && inside(rule.ranges).length > 0 && condition(rule) !== null;

/** The colours that rules written into an XLS file use. */
export const ruleColors = (rules: CondRule[]) => rules.filter(fitsXls).flatMap(({ look }) => (look ? [look.fill, look.color, ...EDGES.map((e) => parseBorder(look[e])?.color)] : []).filter((c) => c !== undefined));

/** A look as differences from the cell's own (DXFN); sizes, fonts and number formats aren't among what such Excels take. */
function differences(look: CellStyle, color: (c: string) => number): Uint8Array {
  let ignored = 0x3fffff;
  let has = 0;
  const parts: Uint8Array[] = [];
  const { bold, italic, underline, strike } = look;
  if (bold || italic || underline || strike || look.color) {
    has |= 1 << 26;
    parts.push(
      pack(
        new Uint8Array(64),
        [4, 0xffffffff],
        [4, (italic ? 0x02 : 0) | (strike ? 0x80 : 0)],
        [2, bold ? 700 : 400],
        [2, 0],
        [1, underline ? 1 : 0],
        new Uint8Array(3),
        [4, look.color ? color(look.color) : 0xffffffff],
        [4, 0],
        // Which of them don't count.
        [4, (italic ? 0 : 0x02) | (strike ? 0 : 0x80)],
        [4, 1],
        [4, underline ? 0 : 1],
        [4, bold ? 0 : 1],
        [4, 0],
        [4, 0],
        [4, 0x7fffffff],
        [2, 1],
      ),
    );
  }
  const lines = (["borderLeft", "borderRight", "borderTop", "borderBottom"] as const).map((e, i) => {
    const b = parseBorder(look[e]);
    if (b) ignored &= ~(1 << (10 + i));
    return b ? { line: LINES.indexOf(b.style) + 1, color: b.color ? color(b.color) : 64 } : { line: 0, color: 0 };
  });
  if (lines.some((l) => l.line)) {
    has |= 1 << 28;
    const [l, r, t, b] = lines as [(typeof lines)[0], (typeof lines)[0], (typeof lines)[0], (typeof lines)[0]];
    parts.push(pack([4, l.line + r.line * 2 ** 4 + t.line * 2 ** 8 + b.line * 2 ** 12 + l.color * 2 ** 16 + r.color * 2 ** 23], [4, t.color + b.color * 2 ** 7]));
  }
  if (look.fill) {
    ignored &= ~(1 << 18);
    has |= 1 << 29;
    parts.push(pack([4, color(look.fill) * 2 ** 23]));
  }
  return pack([4, (ignored | has) >>> 0], [2, 0x8000], ...parts);
}

/** The records of a sheet's rules, as [type, contents]; ones that don't fit are left out. */
export function conditionalRecords(rules: CondRule[], color: (c: string) => number): [number, Uint8Array][] {
  const blocks: { key: string; ranges: MergedRange[]; rules: CondRule[] }[] = [];
  for (const rule of rules) {
    if (!fitsXls(rule)) continue;
    const ranges = inside(rule.ranges);
    const key = JSON.stringify(ranges.map((m) => [m.top, m.left, m.bottom, m.right]));
    const last = blocks.at(-1);
    if (last?.key === key && last.rules.length < CONDITIONS) last.rules.push(rule);
    else blocks.push({ key, ranges, rules: [rule] });
  }
  const box = (m: MergedRange): [2, number][] => [[2, m.top], [2, m.bottom], [2, m.left], [2, m.right]];
  return blocks.slice(0, 0x7fff).flatMap(({ ranges, rules: conditions }, i): [number, Uint8Array][] => {
    const first = anchorOf(ranges);
    const all = { top: first.row, left: first.col, bottom: ranges.reduce((n, m) => Math.max(n, m.bottom), 0), right: ranges.reduce((n, m) => Math.max(n, m.right), 0) };
    return [
      [0x01b0, pack([2, conditions.length], [2, (i + 1) * 2], ...box(all), [2, ranges.length], ...ranges.flatMap(box))],
      ...conditions.map((rule): [number, Uint8Array] => {
        const { ct, cp, one, two } = condition(rule)!;
        return [0x01b1, pack([1, ct], [1, cp], [2, one.length], [2, two.length], differences(rule.look ?? {}, color), one, two)];
      }),
    ];
  });
}
