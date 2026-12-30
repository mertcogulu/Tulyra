/** What a sheet's conditional formatting shows: which rules apply to a cell, and their look. Own code, unit-tested. */
import { anchorOf, type CondRule, type CondStep } from "../conditional";
import type { CellStyle } from "../cell-style";
import type { MergedRange } from "../merges";
import { DEFAULT_ICONS, knownIcons } from "./icons";
import { compare, isError, MAX_COLS, shiftFormula, toBool, type Scalar } from "./formula";
import type { Calculator, EditBook } from "./model";

export interface CondLook {
  /** Formatting over the cell's own. */
  style?: CellStyle;
  /** A data bar from the cell's left edge: its colour and share of the cell's width (0–1). */
  bar?: { color: string; share: number };
  hideValue?: true;
  /** An icon of a set (icons.ts), counted from 0. */
  icon?: { set: string; index: number };
}

/** How long the rules may take for one state of a sheet, in milliseconds, and how many cells they may go through. */
const MAX_TIME = 4000;
const MAX_CELLS = 20_000_000;

interface Facts {
  sorted: number[];
  mean: number;
  deviation: number;
  counts: Map<string, number>;
}
const valueKey = (v: Scalar) => (typeof v === "string" ? `s${v.toLowerCase()}` : typeof v === "number" ? `n${v}` : typeof v === "boolean" ? `b${v}` : isError(v) ? `e${v.error}` : "");
const mix = (a: string, b: string, t: number) => [0, 2, 4].map((i) => Math.round(parseInt(a.slice(i, i + 2), 16) * (1 - t) + parseInt(b.slice(i, i + 2), 16) * t).toString(16).padStart(2, "0")).join("").toUpperCase();

const merge = (first: CondLook | null, then: CondLook): CondLook => ({ ...then, ...first, ...(then.style || first?.style ? { style: { ...then.style, ...first?.style } } : {}) });

/** Looks of one sheet's cells, worked out when asked for; made again when the book changes. */
export class Conditional {
  private memo = new Map<number, CondLook | null>();
  private blocks = new Map<number, { rule: CondRule; box: MergedRange }[]>();
  private known = new Map<CondRule, Facts | null>();
  private anchors = new Map<CondRule, { row: number; col: number }>();
  private spent = 0;
  /** When the work on the current cell began. */
  private start = 0;
  private cells = MAX_CELLS;
  private rules: CondRule[];

  constructor(
    private book: EditBook,
    private calc: Calculator,
    private sheet: number,
    private clock: () => number = () => performance.now(),
  ) {
    this.rules = book.sheets[sheet]?.conditional ?? [];
  }

  at(row: number, col: number): CondLook | null {
    if (!this.rules.length) return null;
    const key = row * MAX_COLS + col;
    const memo = this.memo.get(key);
    if (memo !== undefined) return memo;
    if (this.spent > MAX_TIME) return null;
    this.start = this.clock();
    const look = this.work(row, col);
    this.spent += this.clock() - this.start;
    this.memo.set(key, look);
    return look;
  }

  /** The cell's own formatting with the rules' over it. */
  over(own: CellStyle | undefined, row: number, col: number): CellStyle | undefined {
    const st = this.at(row, col)?.style;
    return st ? { ...own, ...st } : own;
  }

  private late() {
    return this.spent + this.clock() - this.start > MAX_TIME;
  }

  private work(row: number, col: number): CondLook | null {
    const block = row >> 6;
    let near = this.blocks.get(block);
    if (!near) {
      near = this.rules.flatMap((rule) => rule.ranges.filter((m) => m.top >> 6 <= block && m.bottom >> 6 >= block).map((box) => ({ rule, box })));
      this.blocks.set(block, near);
    }
    let out: CondLook | null = null;
    let last: CondRule | null = null;
    for (const { rule, box } of near) {
      if (rule === last || row < box.top || row > box.bottom || col < box.left || col > box.right) continue;
      if (this.late()) return null;
      last = rule;
      const look = this.apply(rule, row, col);
      if (!look) continue;
      // Rules that come first win where two set the same thing.
      out = merge(out, look);
      if (rule.stop) break;
    }
    return out;
  }

  /** What a rule gives a cell; null when it doesn't apply. */
  private apply(rule: CondRule, row: number, col: number): CondLook | null {
    const v = this.calc.value(this.sheet, row, col);
    if (rule.type === "colorScale" || rule.type === "dataBar" || rule.type === "iconSet") {
      if (typeof v !== "number" || (rule.type === "iconSet" && !knownIcons(rule.attrs.iconSet, rule.steps?.length ?? 0))) return null;
      const f = this.facts(rule);
      const steps = f && rule.steps!.map((s) => this.step(rule, s, f, row, col));
      if (!steps || !steps.every((s) => s !== null)) return null;
      if (rule.type === "iconSet") {
        // The last step reached; the first one is for every lower value.
        let index = steps.length - 1;
        while (index > 0 && !(rule.steps![index]!.over ? v > steps[index]! : v >= steps[index]!)) index--;
        const back = rule.attrs.reverse === "1" || rule.attrs.reverse === "true";
        return { icon: { set: rule.attrs.iconSet ?? DEFAULT_ICONS, index: back ? steps.length - 1 - index : index }, ...(rule.hideValue ? { hideValue: true } : {}) };
      }
      const share = (lo: number, hi: number) => (hi > lo ? Math.max(0, Math.min(1, (v - lo) / (hi - lo))) : v >= hi ? 1 : 0);
      const colors = rule.colors!;
      // Excel's first data bars: the smallest value gets a tenth of the cell, the largest nine tenths.
      if (rule.type === "dataBar") return { bar: { color: colors[0]!, share: 0.1 + 0.8 * share(steps[0]!, steps[1]!) }, ...(rule.hideValue ? { hideValue: true } : {}) };
      const i = steps.length === 3 && v > steps[1]! ? 1 : 0;
      return { style: { fill: mix(colors[i]!, colors[i + 1]!, share(steps[i]!, steps[i + 1]!)) } };
    }
    return this.holds(rule, v, row, col) ? { style: rule.look ?? {} } : null;
  }

  private holds(rule: CondRule, v: Scalar, row: number, col: number): boolean {
    const { attrs } = rule;
    const yes = (a: string | undefined) => a === "1" || a === "true";
    switch (rule.type) {
      case "cellIs": {
        if (isError(v)) return false;
        const [a, b] = rule.formulas.map((f) => this.formula(rule, f, row, col));
        if (a === undefined || isError(a) || isError(b)) return false;
        const x = compare(v, a);
        switch (attrs.operator) {
          case "lessThan":
            return x < 0;
          case "lessThanOrEqual":
            return x <= 0;
          case "greaterThan":
            return x > 0;
          case "greaterThanOrEqual":
            return x >= 0;
          case "notEqual":
            return x !== 0;
          case "between":
          case "notBetween": {
            if (b === undefined) return false;
            const y = compare(v, b);
            return ((x >= 0 && y <= 0) || (x <= 0 && y >= 0)) === (attrs.operator === "between");
          }
          default:
            return x === 0;
        }
      }
      case "top10": {
        const f = this.facts(rule);
        if (!f?.sorted.length || typeof v !== "number") return false;
        const rank = Number(attrs.rank ?? 10);
        const n = Math.max(1, Math.min(f.sorted.length, yes(attrs.percent) ? Math.floor((f.sorted.length * rank) / 100) : rank)) || 1;
        return yes(attrs.bottom) ? v <= f.sorted[n - 1]! : v >= f.sorted[f.sorted.length - n]!;
      }
      case "aboveAverage": {
        const f = this.facts(rule);
        if (!f?.sorted.length || typeof v !== "number") return false;
        const above = attrs.aboveAverage === undefined || yes(attrs.aboveAverage);
        const edge = f.mean + (above ? 1 : -1) * (Number(attrs.stdDev) || 0) * f.deviation;
        return (yes(attrs.equalAverage) && v === edge) || (above ? v > edge : v < edge);
      }
      case "duplicateValues":
      case "uniqueValues": {
        const n = this.facts(rule)?.counts.get(valueKey(v)) ?? 0;
        return v !== null && v !== "" && (rule.type === "uniqueValues" ? n === 1 : n > 1);
      }
      default: {
        // Rules on text, blanks, errors and dates come with the formula that tells.
        if (rule.formulas.length) {
          const b = toBool(this.formula(rule, rule.formulas[0]!, row, col));
          return b === true;
        }
        const t = isError(v) || v === null ? "" : String(v).toLowerCase();
        const want = (attrs.text ?? "").toLowerCase();
        if (rule.type === "containsBlanks" || rule.type === "notContainsBlanks") return (!isError(v) && t.trim() === "") === (rule.type === "containsBlanks");
        if (rule.type === "containsErrors" || rule.type === "notContainsErrors") return isError(v) === (rule.type === "containsErrors");
        if (!want) return false;
        return rule.type === "containsText" ? t.includes(want) : rule.type === "notContainsText" ? !t.includes(want) : rule.type === "beginsWith" ? t.startsWith(want) : rule.type === "endsWith" && t.endsWith(want);
      }
    }
  }

  private formula(rule: CondRule, src: string, row: number, col: number): Scalar {
    let a = this.anchors.get(rule);
    if (!a) this.anchors.set(rule, (a = anchorOf(rule.ranges)));
    return this.calc.test(this.sheet, row, col, row === a.row && col === a.col ? src : shiftFormula(src, row - a.row, col - a.col));
  }

  private step(rule: CondRule, s: CondStep, f: Facts, row: number, col: number): number | null {
    const n = f.sorted.length;
    if (!n) return null;
    const [lo, hi] = [f.sorted[0]!, f.sorted[n - 1]!];
    if (s.type === "min") return lo;
    if (s.type === "max") return hi;
    const v = s.val?.startsWith("=") ? this.formula(rule, s.val, row, col) : Number(s.val ?? 0);
    if (typeof v !== "number" || !Number.isFinite(v)) return null;
    if (s.type === "percent") return lo + ((hi - lo) * v) / 100;
    if (s.type !== "percentile") return v;
    const at = ((n - 1) * Math.max(0, Math.min(100, v))) / 100;
    const i = Math.floor(at);
    return f.sorted[i]! + (at - i) * ((f.sorted[i + 1] ?? f.sorted[i]!) - f.sorted[i]!);
  }

  /** The values of a rule's cells together; null when there are too many. */
  private facts(rule: CondRule): Facts | null {
    const known = this.known.get(rule);
    if (known !== undefined) return known;
    const numbers: number[] = [];
    const counts = new Map<string, number>();
    const { cells } = this.book.sheets[this.sheet]!;
    let out: Facts | null = null;
    read: {
      for (const m of rule.ranges)
        for (let r = m.top; r <= Math.min(m.bottom, cells.length - 1); r++) {
          const line = cells[r]!;
          this.cells -= 1 + Math.max(0, Math.min(m.right + 1, line.length) - m.left);
          if (this.cells < 0 || ((r & 1023) === 0 && this.late())) break read;
          for (let c = m.left; c <= Math.min(m.right, line.length - 1); c++) {
            if (line[c] === "") continue;
            const v = this.calc.value(this.sheet, r, c);
            if (typeof v === "number") numbers.push(v);
            const key = valueKey(v);
            counts.set(key, (counts.get(key) ?? 0) + 1);
          }
        }
      const mean = numbers.reduce((a, b) => a + b, 0) / (numbers.length || 1);
      out = { sorted: numbers.sort((a, b) => a - b), mean, deviation: Math.sqrt(numbers.reduce((a, b) => a + (b - mean) ** 2, 0) / (numbers.length || 1)), counts };
    }
    this.known.set(rule, out);
    return out;
  }
}
