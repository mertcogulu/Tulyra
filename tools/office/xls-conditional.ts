/**
 * Conditional formatting in Excel 97–2003 files (BIFF8): the rules such Excels have (CONDFMT, CF) and the
 * ones newer Excels add to the format (CONDFMT12, CF12, CFEX). Own code, from the published format (MS-XLS).
 */
import { borderValue } from "./cell-border";
import { ooxmlColor, tidyStyle, type CellStyle } from "./cell-style";
import { anchorOf, MAX_RANGES, MAX_RULES, type CondRule, type CondStep } from "./conditional";
import type { MergedRange } from "./merges";
import { numberText } from "./sheet/formula";
import { asNumber } from "./xlsx";
import type { XlsTokens } from "./xls-formula";
import { knownFormula } from "./xls-conditional-write";
import { LINES } from "./xls-style";

export const XLS_CONDITIONAL = new Set([0x01b0, 0x01b1, 0x0879, 0x087a, 0x087b]);

const OPERATORS = ["", "between", "notBetween", "equal", "notEqual", "greaterThan", "lessThan", "greaterThanOrEqual", "lessThanOrEqual"];
const PERIODS: Record<number, string> = { 0x0f: "today", 0x10: "tomorrow", 0x11: "yesterday", 0x12: "last7Days", 0x13: "lastMonth", 0x14: "nextMonth", 0x15: "thisWeek", 0x16: "nextWeek", 0x17: "lastWeek", 0x18: "thisMonth" };
const TEXTS: [CondRule["type"], string][] = [["containsText", "containsText"], ["notContainsText", "notContains"], ["beginsWith", "beginsWith"], ["endsWith", "endsWith"]];
const ICONS = ["3Arrows", "3ArrowsGray", "3Flags", "3TrafficLights1", "3Signs", "3TrafficLights2", "3Symbols", "3Symbols2", "4Arrows", "4ArrowsGray", "4RedToBlack", "4Rating", "4TrafficLights", "5Arrows", "5ArrowsGray", "5Rating", "5Quarters"];
const STEPS: Record<number, CondStep["type"]> = { 1: "num", 2: "min", 3: "max", 4: "percent", 5: "percentile", 7: "formula" };
/** Office's own theme from 2007 on, for colours named by their place in it. */
const THEME = ["000000", "FFFFFF", "1F497D", "EEECE1", "4F81BD", "C0504D", "9BBB59", "8064A2", "4BACC6", "F79646", "0000FF", "800080"];

class Damaged extends Error {}
/** Bytes read in order; one past the end ends the reading of the rule. */
class Bytes {
  constructor(
    readonly d: Uint8Array,
    public at = 0,
  ) {}
  skip(n: number) {
    const from = this.at;
    if (n < 0 || from + n > this.d.length) throw new Damaged();
    this.at += n;
    return from;
  }
  u8 = () => this.d[this.skip(1)]!;
  u16 = () => this.u8() | (this.u8() << 8);
  u32 = () => (this.u16() | (this.u16() << 16)) >>> 0;
  f64 = () => {
    const at = this.skip(8);
    const v = new DataView(this.d.buffer, this.d.byteOffset + at, 8).getFloat64(0, true);
    if (!Number.isFinite(v)) throw new Damaged();
    return v;
  };
  part = (n: number) => {
    const at = this.skip(n);
    return this.d.subarray(at, at + n);
  };
}

interface Block {
  ranges: MergedRange[];
  /** The place of each of the block's CF records among the rules found; null for ones left out. */
  rules: (Found | null)[];
}
interface Found {
  rule: CondRule;
  /** Where Excel 2007 and later put it; the others come after, in the file's order. */
  priority: number;
  /** The last record of a block has no later ones to stop. */
  block: Block;
  extended?: true;
  off?: true;
}

export interface XlsConditionalSource {
  palette: string[];
  /** A number format's code, by its number. */
  code: (id: number) => string | undefined;
  /** A formula's text for a cell. */
  formula: (tokens: XlsTokens, row: number, col: number) => string | null;
}

/** Collects a sheet's rules from its records. */
export class XlsConditional {
  private readonly found: Found[] = [];
  private readonly blocks = new Map<number, Block>();
  private block: Block | null = null;
  private block12: Block | null = null;
  private room = MAX_RANGES;

  constructor(private readonly from: XlsConditionalSource) {}

  /** Takes a sheet's next record of the types above. */
  add(type: number, d: Uint8Array) {
    try {
      const b = new Bytes(d);
      if (type === 0x01b0) this.block = this.open(b);
      else if (type === 0x0879) {
        b.skip(12);
        this.block12 = this.open(b);
      } else if (type === 0x01b1) this.classic(b);
      else if (type === 0x087a) this.newer(b);
      else this.extend(b);
    } catch (e) {
      if (!(e instanceof Damaged)) throw e;
    }
  }

  /** The rules in the order they apply. */
  list(): CondRule[] | undefined {
    for (const f of this.found) {
      // Before Excel 2007 only the first condition that holds counts.
      const later = f.block.rules.slice(f.block.rules.indexOf(f) + 1).some((x) => x && !x.off);
      if (!f.extended && later) f.rule.stop = true;
    }
    const rules = this.found.filter((f) => !f.off).sort((a, b) => a.priority - b.priority).map((f) => f.rule);
    return rules.length ? rules : undefined;
  }

  private open(b: Bytes): Block {
    b.skip(2);
    const id = b.u16() >> 1;
    b.skip(8);
    const block: Block = { ranges: [], rules: [] };
    const count = b.u16();
    this.blocks.set(id, block);
    for (let i = 0; i < count && b.at + 8 <= b.d.length; i++) {
      const [top, bottom, left, right] = [b.u16(), b.u16(), b.u16(), b.u16()];
      if (top <= bottom && left <= right && right <= 255) block.ranges.push({ top, left, bottom, right });
    }
    return block;
  }

  private put(block: Block, rule: CondRule | null, priority = Number.MAX_SAFE_INTEGER): Found | null {
    const fits = rule && block.ranges.length && this.found.length < MAX_RULES && (this.room -= block.ranges.length) >= 0;
    const f = fits ? { rule, priority, block } : null;
    if (f) this.found.push(f);
    block.rules.push(f);
    return f;
  }

  private text(rgce: Uint8Array, ranges: MergedRange[]): string {
    const { row, col } = anchorOf(ranges);
    const f = rgce.length ? this.from.formula({ rgce, extra: new Uint8Array() }, row, col) : null;
    if (f === null) throw new Damaged();
    return f;
  }

  /** What a comparison (1) or a formula (2) asks for. */
  private asks(ct: number, cp: number, one: Uint8Array, two: Uint8Array, ranges: MergedRange[]): Pick<CondRule, "type" | "attrs" | "formulas"> {
    if (ct === 2) {
      const f = this.text(one, ranges);
      const { row, col } = anchorOf(ranges);
      return { ...(knownFormula(f, row, col) ?? { type: "expression", attrs: {} }), formulas: [f] };
    }
    const operator = OPERATORS[cp];
    if (ct !== 1 || !operator) throw new Damaged();
    return { type: "cellIs", attrs: { operator }, formulas: [this.text(one, ranges), ...(cp <= 2 ? [this.text(two, ranges)] : [])] };
  }

  private classic(b: Bytes) {
    const block = this.block;
    if (!block || block.rules.length >= MAX_RULES) return;
    let rule: CondRule | null = null;
    try {
      if (block.ranges.length) {
        const [ct, cp, one, two] = [b.u8(), b.u8(), b.u16(), b.u16()];
        const look = this.look(b);
        // The formulas are the last bytes, whatever the look has before them.
        b.at = Math.max(b.at, b.d.length - one - two);
        rule = { ranges: block.ranges, ...this.asks(ct, cp, b.part(one), b.part(two), block.ranges), ...(look ? { look } : {}) };
      }
    } catch (e) {
      if (!(e instanceof Damaged)) throw e;
    }
    // One that can't be read keeps its place, which CFEX records count.
    this.put(block, rule);
  }

  /** CFEX: what a newer Excel says about a rule of the old kind, or whose cells the next CF12 is for. */
  private extend(b: Bytes) {
    b.skip(12);
    const newer = b.u32() !== 0;
    const block = this.blocks.get(b.u16());
    if (newer) {
      this.block12 = block ?? null;
      return;
    }
    const f = block?.rules[b.u16()];
    if (!f) return;
    b.skip(1);
    const template = b.u8();
    const priority = b.u16();
    const flags = b.u8();
    f.priority = priority;
    f.extended = true;
    if (flags & 2) f.rule.stop = true;
    if (!(flags & 1)) f.off = true;
    if (b.u8()) {
      const size = b.u32();
      b.skip(size || 2);
    }
    b.skip(1);
    Object.assign(f.rule, this.named(f.rule, template, b.part(16)));
  }

  private newer(b: Bytes) {
    const block = this.block12;
    if (!block?.ranges.length || block.rules.length >= MAX_RULES) return;
    const { ranges } = block;
    b.skip(12);
    const [ct, cp, one, two] = [b.u8(), b.u8(), b.u16(), b.u16()];
    const size = b.u32();
    const look = size ? this.look(new Bytes(b.part(size))) : (b.skip(2), undefined);
    const [f1, f2] = [b.part(one), b.part(two)];
    b.skip(b.u16());
    const flags = b.u8();
    const priority = b.u16();
    const template = b.u16();
    b.skip(1);
    const params = b.part(16);
    const base = { ranges, attrs: {}, formulas: [], ...(look ? { look } : {}), ...(flags & 2 ? { stop: true as const } : {}) };
    let rule: CondRule;
    if (ct === 3) {
      b.skip(3);
      const count = b.u8();
      b.skip(2);
      if (count !== 2 && count !== 3) return;
      const steps = Array.from({ length: count }, () => {
        const s = this.step(b, ranges);
        b.skip(8);
        return s;
      });
      rule = { ...base, type: "colorScale", steps, colors: steps.map(() => (b.skip(8), this.color(b))) };
    } else if (ct === 4) {
      b.skip(3);
      const show = (b.u8() & 2) !== 0;
      b.skip(2);
      const colors = [this.color(b)];
      rule = { ...base, type: "dataBar", steps: [this.step(b, ranges), this.step(b, ranges)], colors, ...(show ? {} : { hideValue: true }) };
    } else if (ct === 5) {
      b.skip(3);
      const kind = b.u8();
      rule = { ...base, type: "top10", attrs: rank(kind, b.u16()) };
    } else if (ct === 6) {
      b.skip(3);
      const count = b.u8();
      const set = ICONS[b.u8()];
      const look6 = b.u8();
      if (!set || Number(set[0]) !== count) return;
      const steps = Array.from({ length: count }, (_, i) => {
        const s = this.step(b, ranges);
        const equal = b.u8() !== 0;
        b.skip(4);
        return i && !equal ? { ...s, over: true as const } : s;
      });
      rule = { ...base, type: "iconSet", attrs: { iconSet: set, ...(look6 & 4 ? { reverse: "1" } : {}) }, steps, colors: [], ...(look6 & 1 ? { hideValue: true } : {}) };
    } else {
      rule = { ...base, ...this.asks(ct, cp, f1, f2, ranges) };
      Object.assign(rule, this.named(rule, template, params));
    }
    this.put(block, rule, priority);
    const f = block.rules.at(-1);
    if (f) f.extended = true;
  }

  /** The kind of rule a formula was made for, which newer Excels name beside it. */
  private named(rule: CondRule, template: number, params: Uint8Array): Partial<CondRule> {
    if (rule.type !== "expression") return {};
    const number = params[0]! | (params[1]! << 8);
    if (template === 0x07 || template === 0x1b) return { type: template === 0x07 ? "uniqueValues" : "duplicateValues", formulas: [] };
    if (template === 0x09) return { type: "containsBlanks" };
    if (template === 0x0a) return { type: "notContainsBlanks" };
    if (template === 0x0b) return { type: "containsErrors" };
    if (template === 0x0c) return { type: "notContainsErrors" };
    if (PERIODS[template]) return { type: "timePeriod", attrs: { timePeriod: PERIODS[template] } };
    if (template === 0x05) return { type: "top10", attrs: rank(params[0]!, params[1]! | (params[2]! << 8)), formulas: [] };
    if (template === 0x19 || template === 0x1a || template === 0x1d || template === 0x1e)
      return { type: "aboveAverage", attrs: { ...(template === 0x1a || template === 0x1e ? { aboveAverage: "0" } : {}), ...(template >= 0x1d ? { equalAverage: "1" } : {}), ...(number && number <= 3 ? { stdDev: String(number) } : {}) }, formulas: [] };
    const text = /"((?:[^"]|"")*)"/.exec(rule.formulas[0]!);
    const kind = TEXTS[number];
    return template === 0x08 && kind && text ? { type: kind[0], attrs: { operator: kind[1], text: text[1]!.replace(/""/g, '"') } } : {};
  }

  private step(b: Bytes, ranges: MergedRange[]): CondStep {
    const type = STEPS[b.u8()];
    if (!type) throw new Damaged();
    const f = b.part(b.u16());
    if (type === "min" || type === "max") return { type };
    if (f.length) return { type, val: this.text(f, ranges) };
    const val = numberText(b.f64());
    if (type === "formula" || asNumber(val) === null) throw new Damaged();
    return { type, val };
  }

  private color(b: Bytes): string {
    const kind = b.u32();
    const [r, g, blue] = b.part(4);
    const tint = new DataView(b.d.buffer, b.d.byteOffset + b.skip(8), 8).getFloat64(0, true);
    const hex = [r!, g!, blue!].map((x) => x.toString(16).padStart(2, "0")).join("").toUpperCase();
    const base = kind === 2 ? hex : kind === 1 ? (this.from.palette[r!] ?? "FFFFFF") : kind === 3 ? THEME[r!] : "FFFFFF";
    const tinted = Number.isFinite(tint) && Math.abs(tint) <= 1 ? String(tint) : undefined;
    return ooxmlColor({ rgb: `FF${base ?? "FFFFFF"}`, ...(tinted && tint ? { tint: tinted } : {}) }, []) ?? "FFFFFF";
  }

  /** A rule's formatting (DXFN). */
  private look(b: Bytes): CellStyle | undefined {
    const flags = b.u32();
    const own = b.u16() & 1;
    const has = (bit: number) => (flags & (1 << bit)) !== 0;
    /** Fields count where their bit is not set. */
    const set = (bit: number) => !has(bit);
    const color = (icv: number) => (icv < 64 ? this.from.palette[icv] : undefined);
    const out: CellStyle = {};
    if (has(25)) {
      if (own) {
        b.skip(2);
        const count = b.u16();
        const high = b.u8() & 1;
        const raw = b.part(count * (high ? 2 : 1));
        if (set(19) && count <= 255) out.numFmt = Array.from({ length: count }, (_, i) => String.fromCharCode(high ? raw[i * 2]! | (raw[i * 2 + 1]! << 8) : raw[i]!)).join("");
      } else {
        b.skip(1);
        const id = b.u8();
        if (set(19)) out.numFmt = this.from.code(id);
      }
    }
    if (has(26)) {
      const f = new Bytes(b.part(118), 68);
      const style = f.u32();
      const weight = f.u16();
      f.skip(2);
      const underline = f.u8();
      f.skip(3);
      const ink = f.u32();
      f.skip(4);
      const keep = f.u32();
      f.skip(4);
      const [noUnderline, noWeight] = [f.u32(), f.u32()];
      if (!noWeight && weight !== 0xffff && weight >= 600) out.bold = true;
      if (!(keep & 0x02) && style & 0x02) out.italic = true;
      if (!(keep & 0x80) && style & 0x80) out.strike = true;
      if (!noUnderline && underline && underline !== 0xff) out.underline = true;
      out.color = color(ink);
    }
    if (has(27)) b.skip(8);
    if (has(28)) {
      const [a, z] = [b.u32(), b.u32()];
      const line = (bit: number, style: number, icv: number) => (set(bit) && style >= 1 && style <= 13 ? borderValue(LINES[style - 1]!, color(icv)) : undefined);
      out.borderLeft = line(10, a & 15, (a >>> 16) & 0x7f);
      out.borderRight = line(11, (a >>> 4) & 15, (a >>> 23) & 0x7f);
      out.borderTop = line(12, (a >>> 8) & 15, z & 0x7f);
      out.borderBottom = line(13, (a >>> 12) & 15, (z >>> 7) & 0x7f);
    }
    if (has(29)) {
      const p = b.u32();
      // As in newer files, a solid fill's colour is the background one.
      if (set(18) && (has(16) || ((p >>> 10) & 0x3f) === 1)) out.fill = color((p >>> 23) & 0x7f);
    }
    return tidyStyle(out);
  }
}

function rank(flags: number, count: number): Record<string, string> {
  const percent = (flags & 2) !== 0;
  return { rank: String(Math.max(1, Math.min(percent ? 100 : 1000, count))), ...(percent ? { percent: "1" } : {}), ...(flags & 1 ? {} : { bottom: "1" }) };
}
