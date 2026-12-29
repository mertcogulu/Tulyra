/**
 * Conditional formatting as Excel files store it: rules read from a sheet's XML and written back.
 * Own code; sheet/conditional.ts works out what the rules show.
 */
import { knownIcons } from "./sheet/icons";
import { elements, localName, type XNode } from "./xml";
import type { CellStyle } from "./cell-style";
import { shiftBox, type MergedRange } from "./merges";

/** Where a colour scale's, data bar's or icon set's steps are: a number, or a formula with "=". */
export interface CondStep {
  type: "min" | "max" | "num" | "percent" | "percentile" | "formula";
  val?: string;
  /** An icon only for values over this one, not for the value itself. */
  over?: true;
}
export interface CondRule {
  /** The cells it applies to; may be single cells. */
  ranges: MergedRange[];
  type: (typeof TYPES)[number];
  /** The rule's own settings, by their names in the file. */
  attrs: Partial<Record<(typeof ATTRS)[number], string>>;
  /** Formulas ("=A1>5") as they stand for the first cell (see anchorOf); references move for the others. */
  formulas: string[];
  /** Rules after it don't apply to the cells it does. */
  stop?: true;
  look?: CellStyle;
  steps?: CondStep[];
  /** A colour scale's colours, or a data bar's one. */
  colors?: string[];
  /** Icons or bars without the cells' values. */
  hideValue?: true;
}

const TYPES = ["cellIs", "expression", "containsText", "notContainsText", "beginsWith", "endsWith", "containsBlanks", "notContainsBlanks", "containsErrors", "notContainsErrors", "timePeriod", "top10", "aboveAverage", "duplicateValues", "uniqueValues", "colorScale", "dataBar", "iconSet"] as const;
const ATTRS = ["operator", "text", "timePeriod", "rank", "percent", "bottom", "aboveAverage", "equalAverage", "stdDev", "iconSet", "reverse"] as const;
const STEPS = ["min", "max", "num", "percent", "percentile", "formula"] as const;
/** The most rules and ranges kept for a sheet; a damaged file could give any number. */
export const MAX_RULES = 2000;
export const MAX_RANGES = 10_000;

/** The cell a rule's formulas are written for: the top left of all its ranges. */
export function anchorOf(ranges: MergedRange[]): { row: number; col: number } {
  let [row, col] = [Infinity, Infinity];
  for (const m of ranges) {
    row = Math.min(row, m.top);
    col = Math.min(col, m.left);
  }
  return { row, col };
}

/** What rules of any kind have: the cells they are for, and formulas for the first of them. */
type CellRule = Pick<CondRule, "ranges" | "formulas" | "steps">;

/** The rule with every formula in it changed by `f`. */
export function mapRule<T extends Omit<CellRule, "ranges">>(rule: T, f: (src: string) => string): T {
  return { ...rule, formulas: rule.formulas.map(f), ...(rule.steps ? { steps: rule.steps.map((s) => (s.val?.startsWith("=") ? { ...s, val: f(s.val) } : s)) } : {}) };
}

/** Rules after rows or columns are inserted (count above 0) or deleted: `move` changes a formula for them, `shift` moves it to another cell. */
export function shiftRules<T extends CellRule>(rules: T[] | undefined, axis: "row" | "col", at: number, count: number, max: number, move: (src: string) => string, shift: (src: string, dr: number, dc: number) => string): T[] | undefined {
  const out = (rules ?? []).flatMap((rule) => {
    const ranges = rule.ranges.flatMap((m) => {
      const s = shiftBox(m, axis, at, count);
      if (!s) return [];
      const [from, to] = axis === "row" ? (["top", "bottom"] as const) : (["left", "right"] as const);
      return s[from] >= max ? [] : [{ ...s, [to]: Math.min(s[to], max - 1) }];
    });
    if (!ranges.length) return [];
    // The formulas are for the first cell: when it goes, for the first one left.
    const old = anchorOf(rule.ranges)[axis];
    const now = anchorOf(ranges)[axis];
    const was = now < at ? now : now - count;
    const by = was - old;
    return [{ ...mapRule(rule, (src) => move(by ? shift(src, axis === "row" ? by : 0, axis === "row" ? 0 : by) : src)), ranges }];
  });
  return out.length ? out : undefined;
}

const kids = (n: XNode, name: string) => elements(n).filter((c) => localName(c.name) === name);
const on = (v: string | undefined) => v === "1" || v === "true";

/** Ranges as "A1:B5 D2"; what can't be read is left out. */
export function parseSqref(sqref: string): MergedRange[] {
  const cell = (s: string) => {
    const m = /^\$?([A-Z]{1,3})\$?([1-9]\d{0,6})$/i.exec(s);
    if (!m) return null;
    const at = { row: Number(m[2]) - 1, col: [...m[1]!.toUpperCase()].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0) - 1 };
    return at.row < 1_048_576 && at.col < 16_384 ? at : null;
  };
  return sqref.trim().split(/\s+/).slice(0, MAX_RANGES).flatMap((part) => {
    const [a, b, more] = part.split(":");
    const from = cell(a ?? "");
    const to = b === undefined ? from : cell(b);
    return !from || !to || more !== undefined ? [] : [{ top: Math.min(from.row, to.row), left: Math.min(from.col, to.col), bottom: Math.max(from.row, to.row), right: Math.max(from.col, to.col) }];
  });
}

/** A sheet's rules in the order they apply. `looks` are the workbook's formats for them (dxfs), `color` reads a colour. */
export function readConditional(worksheet: XNode, looks: (CellStyle | undefined)[], color: (attrs: Record<string, string> | undefined) => string | null): CondRule[] | undefined {
  const found: { priority: number; rule: CondRule }[] = [];
  let room = MAX_RANGES;
  for (const block of kids(worksheet, "conditionalFormatting")) {
    const ranges = parseSqref(block.attrs.sqref ?? "");
    if (!ranges.length) continue;
    for (const node of kids(block, "cfRule")) {
      const type = TYPES.find((t) => t === node.attrs.type);
      room -= ranges.length;
      if (!type || room < 0 || found.length >= MAX_RULES) continue;
      const body = (n: XNode) => n.children.filter((x) => typeof x === "string").join("").trim();
      const rule: CondRule = { ranges, type, attrs: {}, formulas: kids(node, "formula").map((f) => "=" + body(f)).filter((f) => f !== "=") };
      for (const a of ATTRS) if (node.attrs[a] !== undefined) rule.attrs[a] = node.attrs[a];
      if (on(node.attrs.stopIfTrue)) rule.stop = true;
      const look = node.attrs.dxfId !== undefined ? looks[Number(node.attrs.dxfId)] : undefined;
      if (look) rule.look = look;
      const scale = type === "colorScale" || type === "dataBar" || type === "iconSet" ? kids(node, type)[0] : undefined;
      if (scale) {
        rule.steps = kids(scale, "cfvo").slice(0, 5).map((v): CondStep => {
          const val = v.attrs.val;
          return { type: STEPS.find((t) => t === v.attrs.type) ?? "num", ...(val !== undefined ? { val: val === "" || Number.isFinite(Number(val)) ? val || "0" : "=" + val } : {}), ...(type === "iconSet" && (v.attrs.gte === "0" || v.attrs.gte === "false") ? { over: true as const } : {}) };
        });
        rule.colors = kids(scale, "color").slice(0, 3).map((c) => color(c.attrs) ?? "FFFFFF");
        for (const a of ["iconSet", "reverse"] as const) if (scale.attrs[a] !== undefined) rule.attrs[a] = scale.attrs[a];
        if (scale.attrs.showValue === "0" || scale.attrs.showValue === "false") rule.hideValue = true;
      }
      const steps = rule.steps?.length ?? 0;
      const whole = type === "colorScale" ? steps >= 2 && steps <= 3 && rule.colors!.length === steps : type === "dataBar" ? steps === 2 && rule.colors!.length === 1 : type === "iconSet" ? steps >= 3 : type === "cellIs" || type === "expression" ? rule.formulas.length > 0 : true;
      if (whole) found.push({ priority: Number(node.attrs.priority) || 0, rule });
    }
  }
  return found.length ? found.sort((a, b) => a.priority - b.priority).map((f) => f.rule) : undefined;
}

/** The rules as XML; `lookId` files a format and gives its number. */
export function conditionalXml(rules: CondRule[], lookId: (look: CellStyle) => number, esc: (s: string) => string): string {
  const name = (n: number) => {
    let s = "";
    for (let c = n + 1; c > 0; c = Math.floor((c - 1) / 26)) s = String.fromCharCode(65 + ((c - 1) % 26)) + s;
    return s;
  };
  const ref = (m: MergedRange) => {
    const [a, b] = [`${name(m.left)}${m.top + 1}`, `${name(m.right)}${m.bottom + 1}`];
    return a === b ? a : `${a}:${b}`;
  };
  const plain = (f: string) => esc(f.replace(/^=/, ""));
  return rules
    .map((r, i) => {
      // Files from other programs may name icon sets Excel doesn't know, which it would call damaged.
      if (r.type === "iconSet" && !knownIcons(r.attrs.iconSet, r.steps?.length ?? 0)) return "";
      const inScale = r.type === "iconSet" ? (["iconSet", "reverse"] as const) : [];
      const attr = (names: readonly (typeof ATTRS)[number][]) => names.map((a) => (r.attrs[a] === undefined ? "" : ` ${a}="${esc(r.attrs[a]!)}"`)).join("");
      const scale = r.steps
        ? `<${r.type}${attr(inScale)}${r.hideValue ? ' showValue="0"' : ""}>${r.steps.map((s) => `<cfvo type="${s.type}"${s.val === undefined ? "" : ` val="${plain(s.val)}"`}${s.over ? ' gte="0"' : ""}/>`).join("")}${(r.colors ?? []).map((c) => `<color rgb="FF${c}"/>`).join("")}</${r.type}>`
        : "";
      return `<conditionalFormatting sqref="${r.ranges.map(ref).join(" ")}"><cfRule type="${r.type}"${r.look ? ` dxfId="${lookId(r.look)}"` : ""} priority="${i + 1}"${r.stop ? ' stopIfTrue="1"' : ""}${attr(ATTRS.filter((a) => a !== "iconSet" && a !== "reverse"))}>${r.formulas.map((f) => `<formula>${plain(f)}</formula>`).join("")}${scale}</cfRule></conditionalFormatting>`;
    })
    .join("");
}
