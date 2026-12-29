/** Rules for what may be entered in cells (Excel's data validation), read from a sheet's XML and written back. Own code. */
import { MAX_RANGES, MAX_RULES, parseSqref } from "./conditional";
import type { MergedRange } from "./merges";
import { elements, localName, type XNode } from "./xml";

const TYPES = ["none", "list", "whole", "decimal", "date", "time", "textLength", "custom"] as const;
export const OPERATORS = ["between", "notBetween", "equal", "notEqual", "greaterThan", "lessThan", "greaterThanOrEqual", "lessThanOrEqual"] as const;
const TEXTS = ["errorTitle", "error", "promptTitle", "prompt"] as const;

export interface Validation {
  ranges: MergedRange[];
  /** "none" allows anything: only its hint counts. */
  type: (typeof TYPES)[number];
  operator?: (typeof OPERATORS)[number];
  /** A list's items (="a,b") or cells (=A1:A9), the limits, or the formula that must be true, as they stand for the first cell. */
  formulas: string[];
  /** What happens to other values: they are refused, or (these two) kept with a message; "off": nothing. */
  lenient?: "warning" | "information" | "off";
  /** A list without its arrow in the cell. */
  noArrow?: true;
  /** Empty cells count as wrong (only when Excel is asked to mark wrong ones). */
  noBlank?: true;
  /** The hint isn't shown. */
  noPrompt?: true;
  errorTitle?: string;
  error?: string;
  promptTitle?: string;
  prompt?: string;
}

const on = (v: string | undefined) => v === "1" || v === "true";
const kids = (n: XNode, name: string) => elements(n).filter((c) => localName(c.name) === name);
const text = (n: XNode | undefined): string => (n ? n.children.map((c) => (typeof c === "string" ? c : text(c))).join("") : "");

/** A sheet's rules. Those that point to other sheets may be in the part Excel 2010 added. */
export function readValidations(worksheet: XNode, date1904 = false): Validation[] | undefined {
  const later = kids(worksheet, "extLst").flatMap((x) => kids(x, "ext")).flatMap((x) => kids(x, "dataValidations"));
  const out: Validation[] = [];
  let room = MAX_RANGES;
  for (const n of [...kids(worksheet, "dataValidations"), ...later].flatMap((x) => kids(x, "dataValidation"))) {
    const ranges = parseSqref(n.attrs.sqref ?? text(kids(n, "sqref")[0]));
    const type = TYPES.find((t) => t === (n.attrs.type ?? "none"));
    room -= ranges.length;
    if (!type || !ranges.length || room < 0 || out.length >= MAX_RULES) continue;
    const formulas = (["formula1", "formula2"] as const).flatMap((k) => {
      const f = text(kids(n, k)[0]).trim();
      if (!f) return [];
      return ["=" + (type === "date" && date1904 && /^\d+(\.\d+)?$/.test(f) ? String(Number(f) + 1462) : f)];
    });
    const operator = OPERATORS.find((o) => o === n.attrs.operator);
    const v: Validation = { ranges, type, formulas };
    if (type !== "none" && type !== "list" && type !== "custom") v.operator = operator ?? "between";
    const needed = type === "none" ? 0 : v.operator === "between" || v.operator === "notBetween" ? 2 : 1;
    if (formulas.length < needed) continue;
    v.formulas = formulas.slice(0, needed);
    if (!on(n.attrs.showErrorMessage)) v.lenient = "off";
    else if (n.attrs.errorStyle === "warning" || n.attrs.errorStyle === "information") v.lenient = n.attrs.errorStyle;
    // Named the other way round in the file.
    if (type === "list" && on(n.attrs.showDropDown)) v.noArrow = true;
    if (!on(n.attrs.allowBlank)) v.noBlank = true;
    for (const k of TEXTS) if (n.attrs[k]) v[k] = n.attrs[k]!.replace(/_x000a_/gi, "\n").slice(0, 255);
    if ((v.prompt || v.promptTitle) && !on(n.attrs.showInputMessage)) v.noPrompt = true;
    if (type !== "none" || v.prompt || v.promptTitle) out.push(v);
  }
  return out.length ? out : undefined;
}

/** The rules as XML. */
export function validationsXml(rules: Validation[], ref: (m: MergedRange) => string, esc: (s: string) => string): string {
  const attr = (name: string, v: string | undefined) => (v ? ` ${name}="${esc(v).replace(/\n/g, "&#10;")}"` : "");
  // Excel takes a longer list of typed items for damage.
  const fits = (v: Validation) => v.type !== "list" || !v.formulas[0]!.startsWith('="') || v.formulas[0]!.replace(/""/g, '"').length <= 258;
  const list = rules.filter(fits).map((v) => {
    const f = v.formulas.map((x, i) => `<formula${i + 1}>${esc(x.replace(/^=/, ""))}</formula${i + 1}>`).join("");
    return `<dataValidation${v.type === "none" ? "" : attr("type", v.type)}${v.lenient && v.lenient !== "off" ? attr("errorStyle", v.lenient) : ""}${v.operator && v.operator !== "between" ? attr("operator", v.operator) : ""}${v.noBlank ? "" : ' allowBlank="1"'}${v.noArrow ? ' showDropDown="1"' : ""}${v.noPrompt ? "" : ' showInputMessage="1"'}${v.lenient === "off" ? "" : ' showErrorMessage="1"'}${TEXTS.map((k) => attr(k, v[k]?.slice(0, k.endsWith("Title") ? 32 : 255))).join("")} sqref="${v.ranges.map(ref).join(" ")}">${f}</dataValidation>`;
  });
  return list.length ? `<dataValidations count="${list.length}">${list.join("")}</dataValidations>` : "";
}
