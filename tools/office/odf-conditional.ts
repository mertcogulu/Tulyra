/**
 * Conditional formatting in OpenDocument spreadsheets, as LibreOffice stores it (calcext:conditional-formats,
 * an extension of the format): read into the rules of conditional.ts and written from them. Own code.
 */
import { table } from "@/lib/table";
import type { CellStyle } from "./cell-style";
import { anchorOf, MAX_RANGES, MAX_RULES, parseSqref, type CondRule, type CondStep } from "./conditional";
import type { MergedRange } from "./merges";
import { asNumber } from "./xlsx";
import { cellName, colIndex, MAX_FORMULA, shiftFormula } from "./sheet/formula";
import { fromOdf, toOdf } from "./sheet/odf-formula";
import { cssColor } from "./text-color";
import { elements, type XNode } from "./xml";

/** Text split at a character outside quotes and brackets, read once from start to end. */
export function splitOutside(text: string, at: (ch: string) => boolean): string[] {
  const out: string[] = [];
  let quote = "";
  let inside = 0;
  let from = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (quote) {
      if (ch === quote) quote = "";
    } else if (ch === '"' || ch === "'") quote = ch;
    else if (ch === "[" || ch === "(") inside++;
    else if (ch === "]" || ch === ")") inside--;
    else if (inside <= 0 && at(ch)) {
      out.push(text.slice(from, i));
      from = i + 1;
    }
  }
  out.push(text.slice(from));
  return out;
}

/** "Sheet1.A1:Sheet1.B5 Sheet1.D2" as ranges. */
export const targetRanges = (address: string) =>
  parseSqref(
    splitOutside(address, (ch) => /\s/.test(ch))
      .filter(Boolean)
      .slice(0, MAX_RANGES)
      .map((part) => splitOutside(part, (ch) => ch === ":").map((p) => p.slice(p.lastIndexOf(".") + 1)).join(":"))
      .join(" "),
  );

const COMPARE: [string, string][] = [["<=", "lessThanOrEqual"], [">=", "greaterThanOrEqual"], ["!=", "notEqual"], ["<", "lessThan"], [">", "greaterThan"], ["=", "equal"]];
const STEP: Record<string, CondStep["type"]> = table({ minimum: "min", maximum: "max", "auto-minimum": "min", "auto-maximum": "max", number: "num", percent: "percent", percentile: "percentile", formula: "formula" });
const quote = (s: string) => `"${s.replace(/"/g, '""')}"`;

type Parts = Pick<CondRule, "type" | "attrs" | "formulas">;

/** A condition's text ("<=5", "between(1,5)", "formula-is([.A1]>2)") as a rule for a cell; `typed` turns its formulas. */
function condition(value: string, cell: string, typed: (src: string) => string): Parts | null {
  const v = value.trim();
  if (v.length > 2 * MAX_FORMULA) return null;
  for (const [sign, operator] of COMPARE) if (v.startsWith(sign)) return v.length > sign.length ? { type: "cellIs", attrs: { operator }, formulas: [typed(v.slice(sign.length))] } : null;
  const open = v.indexOf("(");
  const name = (open < 0 ? v : v.slice(0, open)).trim();
  const body = open < 0 ? "" : v.slice(open + 1, v.endsWith(")") ? -1 : undefined);
  switch (name) {
    case "between":
    case "not-between": {
      const args = splitOutside(body, (ch) => ch === ",");
      return args.length === 2 ? { type: "cellIs", attrs: { operator: name === "between" ? "between" : "notBetween" }, formulas: args.map(typed) } : null;
    }
    case "duplicate":
      return { type: "duplicateValues", attrs: {}, formulas: [] };
    case "unique":
      return { type: "uniqueValues", attrs: {}, formulas: [] };
    case "formula-is":
      return body.trim() ? { type: "expression", attrs: {}, formulas: [typed(body)] } : null;
    case "top-elements":
    case "bottom-elements":
    case "top-percent":
    case "bottom-percent":
      return Number(body) > 0 ? { type: "top10", attrs: { rank: String(Math.max(1, Math.min(name.endsWith("percent") ? 100 : 1000, Math.floor(Number(body))))), ...(name.endsWith("percent") ? { percent: "1" } : {}), ...(name.startsWith("bottom") ? { bottom: "1" } : {}) }, formulas: [] } : null;
    case "above-average":
    case "below-average":
    case "above-equal-average":
    case "below-equal-average":
      return { type: "aboveAverage", attrs: { ...(name.startsWith("below") ? { aboveAverage: "0" } : {}), ...(name.includes("equal") ? { equalAverage: "1" } : {}) }, formulas: [] };
    case "is-error":
      return { type: "containsErrors", attrs: {}, formulas: [`=ISERROR(${cell})`] };
    case "is-no-error":
      return { type: "notContainsErrors", attrs: {}, formulas: [`=NOT(ISERROR(${cell}))`] };
    case "contains-text":
    case "not-contains-text":
    case "begins-with":
    case "ends-with": {
      const f = typed(body);
      const literal = /^="((?:[^"]|"")*)"$/.exec(f);
      const text = f.slice(1);
      if (!text) return null;
      const find = `ISERROR(SEARCH(${text},${cell}))`;
      const [type, operator, formula] = {
        "contains-text": ["containsText", "containsText", `=NOT(${find})`] as const,
        "not-contains-text": ["notContainsText", "notContains", `=${find}`] as const,
        "begins-with": ["beginsWith", "beginsWith", `=LEFT(${cell},LEN(${text}))=${text}`] as const,
        "ends-with": ["endsWith", "endsWith", `=RIGHT(${cell},LEN(${text}))=${text}`] as const,
      }[name];
      return literal ? { type, attrs: { operator, text: literal[1]!.replace(/""/g, '"') }, formulas: [formula] } : { type: "expression", attrs: {}, formulas: [formula] };
    }
    default:
      return null;
  }
}

/** A sheet's rules; `lookOf` gives the look of a named cell style. */
export function readOdfConditional(table: XNode, lookOf: (style: string) => CellStyle | undefined): CondRule[] | undefined {
  const list = elements(table).find((x) => x.name === "calcext:conditional-formats");
  const out: CondRule[] = [];
  let room = MAX_RANGES;
  for (const block of list ? elements(list) : []) {
    if (block.name !== "calcext:conditional-format") continue;
    const ranges = targetRanges(block.attrs["calcext:target-range-address"] ?? "");
    if (!ranges.length) continue;
    const anchor = anchorOf(ranges);
    const cell = cellName(anchor.row, anchor.col);
    const conditions: CondRule[] = [];
    for (const n of elements(block)) {
      room -= ranges.length;
      if (room < 0 || out.length >= MAX_RULES) return out.length ? out : undefined;
      const a = (name: string) => n.attrs[`calcext:${name}`];
      if (n.name === "calcext:condition") {
        // Formulas are written for the base cell; rules hold them for the first one.
        const at = /\.\$?([A-Za-z]{1,3})\$?(\d{1,7})$/.exec(a("base-cell-address") ?? "");
        const [dr, dc] = at ? [anchor.row + 1 - Number(at[2]), anchor.col - colIndex(at[1]!)] : [0, 0];
        const typed = (src: string) => {
          const f = fromOdf(`of:=${src}`);
          return dr || dc ? shiftFormula(f, dr, dc) : f;
        };
        const parts = condition(a("value") ?? "", cell, typed);
        if (!parts) continue;
        const look = lookOf(a("apply-style-name") ?? "");
        const rule: CondRule = { ranges, ...parts, ...(look ? { look } : {}) };
        conditions.push(rule);
        out.push(rule);
        continue;
      }
      const type = n.name === "calcext:color-scale" ? "colorScale" : n.name === "calcext:data-bar" ? "dataBar" : n.name === "calcext:icon-set" ? "iconSet" : null;
      if (!type) continue;
      const entries = elements(n).filter((x) => x.name === "calcext:color-scale-entry" || x.name === "calcext:formatting-entry").slice(0, 5);
      const steps = entries.map((x): CondStep => {
        const kind = STEP[x.attrs["calcext:type"] ?? ""] ?? "num";
        const v = x.attrs["calcext:value"] ?? "0";
        return kind === "min" || kind === "max" ? { type: kind } : { type: kind, val: asNumber(v) !== null ? v : fromOdf(`of:=${v}`) };
      });
      const colors = type === "colorScale" ? entries.map((x) => cssColor(x.attrs["calcext:color"] ?? "") ?? "FFFFFF") : type === "dataBar" ? [cssColor(a("positive-color") ?? "") ?? "638EC6"] : [];
      if (type === "colorScale" ? steps.length < 2 || steps.length > 3 : type === "dataBar" ? steps.length !== 2 : steps.length < 3) continue;
      out.push({ ranges, type, attrs: type === "iconSet" ? { iconSet: a("icon-set-type") ?? "3Arrows" } : {}, formulas: [], steps, colors, ...(a("show-value") === "false" ? { hideValue: true as const } : {}) });
    }
    // Of the conditions of one block, only the first that holds counts.
    for (const rule of conditions.slice(0, -1)) rule.stop = true;
  }
  return out.length ? out : undefined;
}

/** A condition's text for a rule; null for one the format can't say. */
function conditionText(rule: CondRule): string | null {
  const { attrs, type } = rule;
  const yes = (a: string | undefined) => a === "1" || a === "true";
  const f = rule.formulas.map((src) => toOdf(src).replace(/^of:=/, ""));
  const range = type === "cellIs" && (attrs.operator === "between" || attrs.operator === "notBetween");
  if (range) return f.length === 2 ? `${attrs.operator === "between" ? "between" : "not-between"}(${f[0]},${f[1]})` : null;
  switch (type) {
    case "cellIs": {
      const sign = COMPARE.find(([, op]) => op === (attrs.operator ?? "equal"))?.[0];
      return sign && f[0] ? sign + f[0] : null;
    }
    case "duplicateValues":
      return "duplicate";
    case "uniqueValues":
      return "unique";
    case "top10":
      return `${yes(attrs.bottom) ? "bottom" : "top"}-${yes(attrs.percent) ? "percent" : "elements"}(${Number(attrs.rank ?? 10) || 10})`;
    case "aboveAverage":
      return Number(attrs.stdDev) ? null : `${attrs.aboveAverage === undefined || yes(attrs.aboveAverage) ? "above" : "below"}${yes(attrs.equalAverage) ? "-equal" : ""}-average`;
    case "containsErrors":
      return "is-error";
    case "notContainsErrors":
      return "is-no-error";
    case "containsText":
    case "notContainsText":
    case "beginsWith":
    case "endsWith":
      if (attrs.text) return `${{ containsText: "contains-text", notContainsText: "not-contains-text", beginsWith: "begins-with", endsWith: "ends-with" }[type]}(${quote(attrs.text)})`;
  }
  return f[0] ? `formula-is(${f[0]})` : null;
}

/** A sheet's rules as XML, for the end of its table; `styleName` files a look among the named styles. */
export function odfConditionalXml(rules: CondRule[], sheet: string, styleName: (look: CellStyle) => string, esc: (s: string) => string): string {
  const place = /^[A-Za-z_][A-Za-z0-9_]*$/.test(sheet) ? sheet : `'${sheet.replace(/'/g, "''")}'`;
  const at = (row: number, col: number) => `${place}.${cellName(row, col)}`;
  const address = (ranges: MergedRange[]) => ranges.map((m) => (m.top === m.bottom && m.left === m.right ? at(m.top, m.left) : `${at(m.top, m.left)}:${at(m.bottom, m.right)}`)).join(" ");
  const entry = (s: CondStep) => {
    const formula = s.val?.startsWith("=");
    const type = s.type === "min" ? "minimum" : s.type === "max" ? "maximum" : formula || s.type === "formula" ? "formula" : s.type === "num" ? "number" : s.type;
    return ` calcext:value="${esc(formula ? toOdf(s.val!).replace(/^of:=/, "") : (s.val ?? "0"))}" calcext:type="${type}"`;
  };
  const xml = (rule: CondRule): string => {
    const show = rule.hideValue ? ' calcext:show-value="false"' : "";
    const entries = () => rule.steps!.map((s) => `<calcext:formatting-entry${entry(s)}/>`).join("");
    if (rule.type === "colorScale") return `<calcext:color-scale>${rule.steps!.map((s, i) => `<calcext:color-scale-entry${entry(s)} calcext:color="#${rule.colors![i]!.toLowerCase()}"/>`).join("")}</calcext:color-scale>`;
    if (rule.type === "dataBar") return `<calcext:data-bar calcext:min-length="10" calcext:max-length="90" calcext:positive-color="#${rule.colors![0]!.toLowerCase()}" calcext:gradient="false"${show}>${entries()}</calcext:data-bar>`;
    // There is no reversed icon set: the icons would say the opposite.
    if (rule.type === "iconSet") return rule.attrs.reverse === "1" || rule.attrs.reverse === "true" ? "" : `<calcext:icon-set calcext:icon-set-type="${esc(rule.attrs.iconSet ?? "3TrafficLights1")}"${show}>${entries()}</calcext:icon-set>`;
    const text = conditionText(rule);
    const { row, col } = anchorOf(rule.ranges);
    return text === null ? "" : `<calcext:condition calcext:apply-style-name="${styleName(rule.look ?? {})}" calcext:value="${esc(text)}" calcext:base-cell-address="${esc(at(row, col))}"/>`;
  };
  let out = "";
  for (let i = 0; i < rules.length; i++) {
    const rule = rules[i]!;
    let body = xml(rule);
    const ranges = address(rule.ranges);
    // Rules that stop the ones after them on the same cells share a block, where the first that holds counts.
    while (rules[i]!.stop && rules[i + 1] && address(rules[i + 1]!.ranges) === ranges && !rules[i + 1]!.steps) body += xml(rules[++i]!);
    if (body) out += `<calcext:conditional-format calcext:target-range-address="${esc(ranges)}">${body}</calcext:conditional-format>`;
  }
  return out && `<calcext:conditional-formats>${out}</calcext:conditional-formats>`;
}
