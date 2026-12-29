/** What a sheet's rules for entries say about a cell, and the panel's fields turned into rules and back. Own code, unit-tested. */
import { anchorOf } from "../conditional";
import type { MergedRange } from "../merges";
import type { Validation } from "../validation";
import { formulaReader, valueText } from "./cond-edit";
import { outside } from "./copy";
import { isError, shiftFormula, type Node } from "./formula";
import { Calculator, fileText, isFormula, normalizeInput, setCells, type EditBook, type EditSheet } from "./model";

/** The most items looked at, and offered in a cell's list. */
const MAX_ITEMS = 100_000;
export const MAX_OFFERED = 1000;

export function validationAt(sheet: EditSheet | undefined, row: number, col: number): Validation | undefined {
  return sheet?.validations?.find((v) => v.ranges.some((m) => row >= m.top && row <= m.bottom && col >= m.left && col <= m.right));
}

/** A formula of a rule as it stands for a cell. */
function formulaFor(v: Validation, i: number, row: number, col: number): string {
  const first = anchorOf(v.ranges);
  return shiftFormula(v.formulas[i] ?? "", row - first.row, col - first.col);
}

/** The items a cell's list offers, as they are typed; null when they can't be worked out (a formula other than a range, OFFSET or INDIRECT). */
export function listItems(book: EditBook, calc: Calculator, sheet: number, row: number, col: number, max = MAX_ITEMS): string[] | null {
  const v = validationAt(book.sheets[sheet], row, col);
  if (v?.type !== "list") return null;
  let node: Node | null = calc.node(formulaFor(v, 0, row, col));
  if (!node) return null;
  if (node.t === "str") return node.v.split(",").map((s) => normalizeInput(s.trim())).filter((s) => s !== "").slice(0, max);
  node = calc.cells(sheet, row, col, node);
  if (node?.t !== "ref" && node?.t !== "range") return null;
  const [from, to] = node.t === "ref" ? [node.ref, node.ref] : [node.from, node.to];
  const name = from.sheet?.toLowerCase();
  const at = name === undefined ? sheet : book.sheets.findIndex((s) => s.name.toLowerCase() === name);
  const cells = book.sheets[at]?.cells;
  if (!cells) return null;
  const out: string[] = [];
  for (let r = Math.min(from.row, to.row); r <= Math.min(Math.max(from.row, to.row), cells.length - 1); r++)
    for (let c = Math.min(from.col, to.col); c <= Math.min(Math.max(from.col, to.col), cells[r]!.length - 1); c++) {
      const raw = cells[r]![c]!;
      if (raw === "") continue;
      out.push(isFormula(raw) ? fileText(calc.display(at, r, c)) : raw);
      if (out.length >= max) return out;
    }
  return out;
}

const shown = (raw: string) => (raw.startsWith("'") ? raw.slice(1) : raw);

/** Whether a cell's rule allows what is typed. Rules that can't be worked out allow everything. */
export function allows(book: EditBook, sheet: number, row: number, col: number, raw: string): boolean {
  const v = validationAt(book.sheets[sheet], row, col);
  if (!v || v.type === "none" || raw === "") return true;
  // The rule may look at the cell itself, so it is asked with the new contents in it.
  const next = setCells(book, sheet, [{ row, col, raw }]);
  const calc = new Calculator(next);
  if (v.type === "list") {
    const items = listItems(next, calc, sheet, row, col);
    if (!items || items.length >= MAX_ITEMS) return true;
    // Typed items must match exactly, as in Excel; those in cells in any case.
    const typed = v.formulas[0]!.startsWith('="');
    const same = (s: string) => (typed ? s : s.toLowerCase());
    const text = same(calc.display(sheet, row, col));
    return items.some((x) => same(shown(x)) === text);
  }
  const result = (i: number) => calc.test(sheet, row, col, formulaFor(v, i, row, col));
  if (v.type === "custom") {
    const r = result(0);
    return isError(r) ? false : typeof r === "number" ? r !== 0 : r === true;
  }
  const value = calc.value(sheet, row, col);
  const n = v.type === "textLength" ? calc.display(sheet, row, col).length : value;
  if (typeof n !== "number" || (v.type === "whole" && !Number.isInteger(n))) return false;
  const limits = v.formulas.map((_, i) => result(i));
  if (limits.some((x) => typeof x !== "number" && x !== null)) return true;
  const [a = 0, b = 0] = limits.map(Number);
  switch (v.operator) {
    case "notBetween":
      return n < a || n > b;
    case "equal":
      return n === a;
    case "notEqual":
      return n !== a;
    case "greaterThan":
      return n > a;
    case "lessThan":
      return n < a;
    case "greaterThanOrEqual":
      return n >= a;
    case "lessThanOrEqual":
      return n <= a;
    default:
      return n >= a && n <= b;
  }
}

/** A sheet's rules with one for the cells of a box, in place of those it had; none when `v` is null. */
export function setValidation(book: EditBook, sheet: number, box: MergedRange, v: Omit<Validation, "ranges"> | null): EditBook {
  const next: EditSheet = { ...book.sheets[sheet]! };
  const rest = (next.validations ?? []).flatMap((x) => {
    const ranges = x.ranges.flatMap((m) => outside(m, box));
    if (!ranges.length) return [];
    const [old, now] = [anchorOf(x.ranges), anchorOf(ranges)];
    return [{ ...x, ranges, formulas: x.formulas.map((f) => shiftFormula(f, now.row - old.row, now.col - old.col)) }];
  });
  const all = v ? [...rest, { ...v, ranges: [box] }] : rest;
  if (all.length) next.validations = all;
  else delete next.validations;
  return { ...book, sheets: book.sheets.map((s, i) => (i === sheet ? next : s)) };
}

/* ---------- the panel's fields ---------- */

export const ENTRY_TYPES = ["none", "list", "whole", "decimal", "date", "time", "textLength", "custom"] as const;
export interface EntryDraft {
  type: Validation["type"];
  operator: NonNullable<Validation["operator"]>;
  /** The list's items or cells, the first limit, or the formula. */
  a: string;
  b: string;
  /** Other values are kept, with a message. */
  lenient: boolean;
  /** The message for other values, and the hint shown while the cell is selected. */
  error: string;
  prompt: string;
}
export type EntryProblem = "list" | "long" | "value" | "formula";

export const takesTwo = (d: Pick<EntryDraft, "type" | "operator">) => !["none", "list", "custom"].includes(d.type) && (d.operator === "between" || d.operator === "notBetween");

/** The fields for a cell's rule (its formulas as they stand for that cell). */
export function entryDraft(v: Validation | undefined, row: number, col: number): EntryDraft {
  if (!v) return { type: "list", operator: "between", a: "", b: "", lenient: false, error: "", prompt: "" };
  const field = (i: number) => {
    if (v.formulas[i] === undefined) return "";
    const f = formulaFor(v, i, row, col);
    const t = v.type === "custom" ? f : valueText(f);
    return v.type === "list" && t !== f ? t.split(",").map((s) => s.trim()).join(", ") : v.type === "date" || v.type === "time" ? serialText(t, v.type) : t;
  };
  return { type: v.type, operator: v.operator ?? "between", a: field(0), b: field(1), lenient: !!v.lenient, error: v.error ?? "", prompt: v.prompt ?? "" };
}

function serialText(t: string, type: "date" | "time"): string {
  // Parts of a day have more digits than a typed number may, so they come as a formula.
  const n = Number(t.replace(/^=/, ""));
  if (t === "" || !Number.isFinite(n) || n < 0 || n >= 2_958_466 || (type === "time" && n >= 1)) return t;
  if (type === "date" && n < 61) return t;
  const iso = new Date(Math.round((n - 25_569) * 86_400) * 1000).toISOString();
  return type === "time" ? iso.slice(11, 19) : Number.isInteger(n) ? iso.slice(0, 10) : iso.slice(0, 19).replace("T", " ");
}

/** A rule from the panel's fields, its formulas written for the selection's first cell; `from` is the one the cell had, `names` the workbook's in capitals. */
export function entryRule(d: EntryDraft, from?: Validation, names?: ReadonlySet<string>): Omit<Validation, "ranges"> | EntryProblem {
  const valueFormula = formulaReader(names);
  const [error, prompt] = [d.error.trim().slice(0, 255), d.prompt.trim().slice(0, 255)];
  // What the panel has no fields for stays as it came.
  const base = {
    ...(d.lenient ? { lenient: from?.lenient ?? ("warning" as const) } : {}),
    ...(error ? { error } : {}),
    ...(prompt ? { prompt } : {}),
    ...(from?.errorTitle && error ? { errorTitle: from.errorTitle } : {}),
    ...(from?.promptTitle && prompt ? { promptTitle: from.promptTitle } : {}),
    ...(from?.noArrow && d.type === "list" ? { noArrow: true as const } : {}),
    ...(from?.noBlank ? { noBlank: true as const } : {}),
  };
  if (d.type === "none") return { ...base, type: "none", formulas: [] };
  if (d.type === "list") {
    const t = d.a.trim();
    if (t.startsWith("=")) {
      const f = valueFormula(t);
      return f ? { ...base, type: "list", formulas: [f] } : "formula";
    }
    const items = t.split(/[,;\n]/).map((s) => s.trim()).filter(Boolean);
    if (!items.length) return "list";
    const joined = items.join(",");
    // Excel's limit.
    return joined.length > 255 ? "long" : { ...base, type: "list", formulas: [`="${joined.replace(/"/g, '""')}"`] };
  }
  if (d.type === "custom") {
    const t = d.a.trim();
    const f = valueFormula(t.startsWith("=") ? t : `=${t}`);
    return f && t ? { ...base, type: "custom", formulas: [f] } : "formula";
  }
  const values = (takesTwo(d) ? [d.a, d.b] : [d.a]).map((x) => valueFormula(x));
  if (values.some((f) => f === null)) return [d.a, d.b].some((x) => x.trim().startsWith("=")) ? "formula" : "value";
  // Limits are numbers, dates or times, or formulas for them.
  if (values.some((f) => f!.startsWith('="') || /^=(TRUE|FALSE)$/.test(f!))) return "value";
  return { ...base, type: d.type, operator: d.operator, formulas: values as string[] };
}
