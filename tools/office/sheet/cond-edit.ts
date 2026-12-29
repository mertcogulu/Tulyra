/** Rules of conditional formatting as the editor's panel shows them: a few fields, turned into rules and back. Own code, unit-tested. */
import { anchorOf, type CondRule, type CondStep } from "../conditional";
import type { CellStyle } from "../cell-style";
import type { MergedRange } from "../merges";
import { isoToSerial, asNumber } from "../xlsx";
import { cellName, parseFormula, usesNames } from "./formula";
import { DEFAULT_ICONS, ICON_SETS, knownIcons } from "./icons";
import type { EditBook, EditSheet } from "./model";

export const CONDITIONS = ["greaterThan", "greaterThanOrEqual", "lessThan", "lessThanOrEqual", "equal", "notEqual", "between", "notBetween", "contains", "notContains", "duplicate", "unique", "top", "bottom", "above", "below", "blank", "notBlank", "formula", "scale", "bar", "icons"] as const;
export type Condition = (typeof CONDITIONS)[number];

/** Looks offered for cells a rule applies to, as Excel offers them. */
export const COND_LOOKS: Record<string, CellStyle> = {
  red: { fill: "FFC7CE", color: "9C0006" },
  yellow: { fill: "FFEB9C", color: "9C5700" },
  green: { fill: "C6EFCE", color: "006100" },
  redText: { color: "C00000", bold: true },
  strike: { color: "595959", strike: true },
};
/** Colour scales offered, from the lowest value to the highest. */
export const COND_SCALES: Record<string, string[]> = {
  redGreen: ["F8696B", "FFEB84", "63BE7B"],
  greenRed: ["63BE7B", "FFEB84", "F8696B"],
  whiteRed: ["FFFFFF", "F8696B"],
  whiteGreen: ["FFFFFF", "63BE7B"],
  whiteBlue: ["FFFFFF", "5A8AC6"],
};
export const COND_BARS: Record<string, string> = { blue: "638EC6", green: "63C384", red: "FF555A", orange: "FFB628", purple: "D6007B" };
/** Icon sets offered; others are kept as they came. */
export const COND_ICONS: Record<string, string> = Object.fromEntries(["3Arrows", "3TrafficLights1", "3Signs", "3Symbols", "3Flags", "5Arrows", "5Rating", "5Quarters"].map((k) => [k, k]));
const ICON_STEPS: Record<number, number[]> = { 3: [0, 33, 67], 4: [0, 25, 50, 75], 5: [0, 20, 40, 60, 80] };

export interface CondDraft {
  range: string;
  condition: Condition;
  a: string;
  b: string;
  /** A key of the looks, scales, bars or icons above, or "own" for the one the rule came with. */
  look: string;
  /** Where it applies, the rules after it don't. */
  stop?: true;
}
export type CondProblem = "range" | "value" | "formula" | "rank";

export const wantsLook = (c: Condition) => (c === "scale" ? COND_SCALES : c === "bar" ? COND_BARS : c === "icons" ? COND_ICONS : COND_LOOKS);
/** Whether a condition can stop the rules after it: it either applies or doesn't. */
export const canStop = (c: Condition) => c !== "scale" && c !== "bar" && c !== "icons";
/** How many values a condition takes. */
export const valuesOf = (c: Condition) => (c === "between" || c === "notBetween" ? 2 : ["duplicate", "unique", "above", "below", "blank", "notBlank", "scale", "bar", "icons"].includes(c) ? 0 : 1);

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const quote = (s: string) => `"${s.replace(/"/g, '""')}"`;

export function rangesText(ranges: MergedRange[]): string {
  return ranges.map((m) => (m.top === m.bottom && m.left === m.right ? cellName(m.top, m.left) : `${cellName(m.top, m.left)}:${cellName(m.bottom, m.right)}`)).join(" ");
}

/** Ranges typed as "A1:B5 D2", with spaces, commas or semicolons between them; null when one can't be read. */
export function parseRanges(text: string): MergedRange[] | null {
  const parts = text.trim().split(/[\s,;]+/).filter(Boolean);
  const out: MergedRange[] = [];
  for (const p of parts) {
    const m = /^\$?([A-Z]{1,3})\$?([1-9]\d{0,6})(?::\$?([A-Z]{1,3})\$?([1-9]\d{0,6}))?$/i.exec(p);
    if (!m) return null;
    const col = (s: string) => [...s.toUpperCase()].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0) - 1;
    const [r0, c0, r1, c1] = [Number(m[2]) - 1, col(m[1]!), Number(m[4] ?? m[2]) - 1, col(m[3] ?? m[1]!)];
    if (Math.max(r0, r1) >= 1_048_576 || Math.max(c0, c1) >= 16_384) return null;
    out.push({ top: Math.min(r0, r1), left: Math.min(c0, c1), bottom: Math.max(r0, r1), right: Math.max(c0, c1) });
  }
  return out.length && out.length <= 1000 ? out : null;
}

const works = (f: string, names?: ReadonlySet<string>) => {
  try {
    return !usesNames(parseFormula(f), names);
  } catch {
    return false;
  }
};

/** A typed value as a rule's formula: a number, a date, text, or a formula as it is; null when it can't be used. */
export function valueFormula(text: string): string | null {
  return formulaReader()(text);
}
/** The same, taking formulas with the workbook's names (in capitals). */
export const formulaReader = (names?: ReadonlySet<string>) => (text: string): string | null => {
  const t = text.trim();
  if (t === "") return null;
  if (t.startsWith("=")) return t.length > 1 && works(t, names) ? t : null;
  const n = asNumber(/^-?\d+,\d+$/.test(t) ? t.replace(",", ".") : t);
  if (n !== null) return `=${n}`;
  const d = isoToSerial(t);
  if (d) return `=${d.serial}`;
  if (/^(true|false)$/i.test(t)) return `=${t.toUpperCase()}`;
  return t.length > 255 ? null : `=${quote(t)}`;
};
export function valueText(f: string): string {
  const t = /^="((?:[^"]|"")*)"$/.exec(f);
  if (t) return t[1]!.replace(/""/g, '"');
  return asNumber(f.slice(1)) !== null || /^=(TRUE|FALSE)$/.test(f) ? f.slice(1) : f;
}

/** A rule from the panel's fields; `from` is the rule being changed. */
export function ruleOf(d: CondDraft, from?: CondRule, names?: ReadonlySet<string>): CondRule | CondProblem {
  const ranges = parseRanges(d.range);
  if (!ranges) return "range";
  const c = d.condition;
  // Scales, bars and icons have no such field, as in Excel: one from a file keeps it.
  const base = { ranges, attrs: {}, formulas: [] as string[], ...((canStop(c) ? d.stop : from?.stop) ? { stop: true as const } : {}) };
  if (c === "scale" || c === "bar") {
    const own = d.look === "own" && from?.steps ? { steps: from.steps, colors: from.colors, ...(from.hideValue ? { hideValue: true as const } : {}) } : null;
    if (c === "bar") return { ...base, type: "dataBar", ...(own ?? { steps: [{ type: "min" }, { type: "max" }], colors: [COND_BARS[d.look] ?? COND_BARS.blue!] }) };
    const colors = COND_SCALES[d.look] ?? COND_SCALES.redGreen!;
    const steps: CondStep[] = colors.length === 3 ? [{ type: "min" }, { type: "percentile", val: "50" }, { type: "max" }] : [{ type: "min" }, { type: "max" }];
    return { ...base, type: "colorScale", ...(own ?? { steps, colors }) };
  }
  if (c === "icons") {
    if (d.look === "own" && from?.type === "iconSet") return { ...from, ranges };
    const set = COND_ICONS[d.look] ?? DEFAULT_ICONS;
    return { ...base, type: "iconSet", attrs: { iconSet: set }, steps: ICON_STEPS[ICON_SETS[set]!]!.map((n) => ({ type: "percent", val: String(n) })), colors: [] };
  }
  const look = d.look === "own" ? from?.look : (COND_LOOKS[d.look] ?? COND_LOOKS.red);
  const styled = { ...base, ...(look ? { look } : {}) };
  const { row, col } = anchorOf(ranges);
  const cell = cellName(row, col);
  switch (c) {
    case "duplicate":
      return { ...styled, type: "duplicateValues" };
    case "unique":
      return { ...styled, type: "uniqueValues" };
    case "above":
    case "below":
      return { ...styled, type: "aboveAverage", attrs: c === "below" ? { aboveAverage: "0" } : {} };
    case "blank":
      return { ...styled, type: "containsBlanks", formulas: [`=LEN(TRIM(${cell}))=0`] };
    case "notBlank":
      return { ...styled, type: "notContainsBlanks", formulas: [`=LEN(TRIM(${cell}))>0`] };
    case "top":
    case "bottom": {
      const n = Number(d.a.trim());
      if (!Number.isInteger(n) || n < 1 || n > 1000) return "rank";
      return { ...styled, type: "top10", attrs: { rank: String(n), ...(c === "bottom" ? { bottom: "1" } : {}) } };
    }
    case "contains":
    case "notContains": {
      const t = d.a.trim();
      if (!t || t.length > 255) return "value";
      const find = `ISERROR(SEARCH(${quote(t)},${cell}))`;
      return c === "contains"
        ? { ...styled, type: "containsText", attrs: { operator: "containsText", text: t }, formulas: [`=NOT(${find})`] }
        : { ...styled, type: "notContainsText", attrs: { operator: "notContains", text: t }, formulas: [`=${find}`] };
    }
    case "formula": {
      const f = d.a.trim().replace(/^=?/, "=");
      return f.length > 1 && works(f, names) ? { ...styled, type: "expression", formulas: [f] } : "formula";
    }
    default: {
      const formulas = [d.a, ...(valuesOf(c) === 2 ? [d.b] : [])].map(formulaReader(names));
      if (!formulas.every((f) => f !== null)) return [d.a, d.b].some((x) => x.trim().startsWith("=")) ? "formula" : "value";
      return { ...styled, type: "cellIs", attrs: { operator: c }, formulas };
    }
  }
}

/** The panel's fields for a rule; null for a rule it has no fields for, which can only be removed. */
export function draftOf(rule: CondRule): CondDraft | null {
  const { attrs, type } = rule;
  const yes = (a: string | undefined) => a === "1" || a === "true";
  const looks = type === "colorScale" ? COND_SCALES : type === "dataBar" ? COND_BARS : type === "iconSet" ? COND_ICONS : COND_LOOKS;
  const mine = type === "colorScale" ? rule.colors : type === "dataBar" ? rule.colors?.[0] : type === "iconSet" ? (rule.attrs.iconSet ?? DEFAULT_ICONS) : rule.look;
  const make = (condition: Condition, a = "", b = ""): CondDraft => {
    const d = { range: rangesText(rule.ranges), condition, a, b, look: "own", ...(rule.stop && canStop(condition) ? { stop: true as const } : {}) };
    const key = Object.keys(looks).find((k) => same(looks[k], mine));
    // The rule has a look of the list only when it would come out the same with it.
    if (!key) return d;
    const again = ruleOf({ ...d, look: key }, rule);
    return typeof again !== "string" && same(again.steps, rule.steps) && !rule.hideValue && !yes(attrs.reverse) ? { ...d, look: key } : d;
  };
  switch (type) {
    case "cellIs": {
      const op = CONDITIONS.find((c) => c === (attrs.operator ?? "equal"));
      return op && rule.formulas.length >= valuesOf(op) ? make(op, valueText(rule.formulas[0]!), valuesOf(op) === 2 ? valueText(rule.formulas[1]!) : "") : null;
    }
    case "expression":
      return make("formula", rule.formulas[0]!);
    case "containsText":
    case "notContainsText":
      return attrs.text ? make(type === "containsText" ? "contains" : "notContains", attrs.text) : null;
    case "containsBlanks":
      return make("blank");
    case "notContainsBlanks":
      return make("notBlank");
    case "duplicateValues":
      return make("duplicate");
    case "uniqueValues":
      return make("unique");
    case "top10":
      return yes(attrs.percent) ? null : make(yes(attrs.bottom) ? "bottom" : "top", attrs.rank ?? "10");
    case "aboveAverage":
      return attrs.stdDev || yes(attrs.equalAverage) ? null : make(attrs.aboveAverage === undefined || yes(attrs.aboveAverage) ? "above" : "below");
    case "colorScale":
      return make("scale");
    case "dataBar":
      return make("bar");
    case "iconSet":
      return knownIcons(attrs.iconSet, rule.steps?.length ?? 0) ? make("icons") : null;
    default:
      return null;
  }
}

/** The rules with one moved a place earlier (-1) or later (1); the same list when it can't go there. */
export function moveRule(rules: CondRule[], at: number, by: -1 | 1): CondRule[] {
  const to = at + by;
  if (!rules[at] || !rules[to]) return rules;
  const out = [...rules];
  [out[at], out[to]] = [out[to]!, out[at]!];
  return out;
}

/** The book with a sheet's rules put in place of its present ones. */
export function setRules(book: EditBook, sheet: number, rules: CondRule[]): EditBook {
  const next: EditSheet = { ...book.sheets[sheet]! };
  if (rules.length) next.conditional = rules;
  else delete next.conditional;
  return { ...book, sheets: book.sheets.map((s, i) => (i === sheet ? next : s)) };
}
