/**
 * Rules for what may be entered in cells in OpenDocument spreadsheets (table:content-validations), read into
 * those of validation.ts and written from them. Own code.
 */
import { anchorOf, MAX_RANGES, MAX_RULES } from "./conditional";
import type { MergedRange } from "./merges";
import { splitOutside } from "./odf-conditional";
import { cellName, colIndex, MAX_FORMULA, shiftFormula } from "./sheet/formula";
import { fromOdf, toOdf } from "./sheet/odf-formula";
import type { Validation } from "./validation";
import { elements, type XNode } from "./xml";

const SIGNS: [string, NonNullable<Validation["operator"]>][] = [["<=", "lessThanOrEqual"], [">=", "greaterThanOrEqual"], ["!=", "notEqual"], ["<", "lessThan"], [">", "greaterThan"], ["=", "equal"]];
const KINDS: Record<string, Validation["type"]> = { "whole-number": "whole", "decimal-number": "decimal", date: "date", time: "time" };

type Parts = Pick<Validation, "type" | "operator" | "formulas">;

/** What stands between a name's brackets, when they are all of the text. */
function inside(text: string, name: string): string | null {
  return text.startsWith(`${name}(`) && text.endsWith(")") ? text.slice(name.length + 1, -1).trim() : null;
}

/** A condition's text ("of:cell-content-is-whole-number() and cell-content()>5") as a rule's parts; null for one that can't be read. */
function condition(value: string, typed: (src: string) => string): Parts | null {
  const v = value.trim().replace(/^[a-z]{1,8}:/i, "").trim();
  if (v.length > 2 * MAX_FORMULA) return null;
  const formula = inside(v, "is-true-formula");
  if (formula) return { type: "custom", formulas: [typed(formula)] };
  const list = inside(v, "cell-content-is-in-list");
  if (list !== null) {
    const args = splitOutside(list, (ch) => ch === ";" || ch === ",").map((s) => s.trim());
    if (args.length === 1 && args[0] && !args[0].startsWith('"')) return { type: "list", formulas: [typed(args[0])] };
    const items = args.map((s) => (s.length > 1 && s.startsWith('"') && s.endsWith('"') ? s.slice(1, -1).replace(/""/g, '"') : s));
    // A comma parts items here: one that has a comma can't be said.
    return items.some((s) => s.includes(",")) || !items.some(Boolean) ? null : { type: "list", formulas: [`="${items.join(",").replace(/"/g, '""')}"`] };
  }
  const kind = /^cell-content-is-(whole-number|decimal-number|date|time)\(\s*\)\s*(?:and\b)?/i.exec(v);
  const rest = (kind ? v.slice(kind[0].length) : v).trim();
  const length = !kind && rest.startsWith("cell-content-text-length");
  const type = length ? "textLength" : kind ? KINDS[kind[1]!.toLowerCase()]! : "decimal";
  const name = length ? "cell-content-text-length" : "cell-content";
  for (const [word, operator] of [["between", "between"], ["not-between", "notBetween"]] as const) {
    const body = inside(rest, `${name}-is-${word}`);
    const args = body === null ? null : splitOutside(body, (ch) => ch === "," || ch === ";").map((s) => s.trim());
    if (args) return args.length === 2 && args.every(Boolean) ? { type, operator, formulas: args.map(typed) } : null;
  }
  if (!rest.startsWith(`${name}()`)) return null;
  const after = rest.slice(name.length + 2).trim();
  const sign = SIGNS.find(([s]) => after.startsWith(s));
  const limit = sign && after.slice(sign[0].length).trim();
  return limit ? { type, operator: sign[1], formulas: [typed(limit)] } : null;
}

/** The cells that name a rule, gathered row by row from the top. */
export class NamedCells {
  private readonly found = new Map<string, MergedRange[]>();
  private readonly open = new Map<string, MergedRange>();
  private room = MAX_RANGES;
  /** The last cells of the row being read, which the next ones may go on. */
  private last: { name: string; row: number; rows: number; col: number; cols: number } | null = null;

  add(name: string, row: number, rows: number, col: number, cols: number) {
    const l = this.last;
    if (l && l.name === name && l.row === row && l.col + l.cols === col) l.cols += cols;
    else {
      this.flush();
      this.last = { name, row, rows, col, cols };
    }
  }
  private flush() {
    if (!this.last) return;
    const { name, row, rows, col, cols } = this.last;
    this.last = null;
    if (row >= 1_048_576 || col >= 16_384) return;
    const [bottom, right] = [Math.min(row + rows, 1_048_576) - 1, Math.min(col + cols, 16_384) - 1];
    const key = `${col}:${right}:${name}`;
    const above = this.open.get(key);
    if (above && above.bottom === row - 1) {
      above.bottom = bottom;
      return;
    }
    if (this.room-- <= 0) return;
    const range = { top: row, left: col, bottom, right };
    this.open.set(key, range);
    const list = this.found.get(name);
    if (list) list.push(range);
    else this.found.set(name, [range]);
  }
  ranges(name: string) {
    this.flush();
    return this.found.get(name);
  }
}

const text = (n: XNode): string => n.children.map((c) => (typeof c === "string" ? c : c.name === "text:line-break" ? "\n" : c.name === "text:s" ? " ".repeat(Math.min(255, Math.max(1, Number(c.attrs["text:c"] ?? "1") || 1))) : text(c))).join("");
const paragraphs = (n: XNode) => elements(n).filter((x) => x.name === "text:p").map(text).join("\n").slice(0, 255);

/** The rules of a sheet whose cells name them, from the workbook's list. */
export function readOdfValidations(book: XNode, cells: NamedCells): Validation[] | undefined {
  const list = elements(book).find((x) => x.name === "table:content-validations");
  const out: Validation[] = [];
  for (const n of list ? elements(list) : []) {
    const ranges = n.name === "table:content-validation" ? cells.ranges(n.attrs["table:name"] ?? "") : undefined;
    if (!ranges || out.length >= MAX_RULES) continue;
    const first = anchorOf(ranges);
    // Formulas are written for the base cell; rules hold them for the first one.
    const at = /\.\$?([A-Za-z]{1,3})\$?(\d{1,7})$/.exec(n.attrs["table:base-cell-address"] ?? "");
    const [dr, dc] = at ? [first.row + 1 - Number(at[2]), first.col - colIndex(at[1]!)] : [0, 0];
    const source = n.attrs["table:condition"]?.trim();
    const parts: Parts | null = source
      ? condition(source, (src) => {
          const f = fromOdf(`of:=${src}`);
          return dr || dc ? shiftFormula(f, dr, dc) : f;
        })
      : { type: "none", formulas: [] };
    if (!parts) continue;
    const v: Validation = { ranges, ...parts };
    if (parts.type === "list" && n.attrs["table:display-list"] === "none") v.noArrow = true;
    if (n.attrs["table:allow-empty-cell"] === "false") v.noBlank = true;
    const error = elements(n).find((x) => x.name === "table:error-message");
    const style = error?.attrs["table:message-type"];
    if (error?.attrs["table:display"] !== "true") v.lenient = "off";
    else if (style === "warning" || style === "information") v.lenient = style;
    if (error) {
      if (error.attrs["table:title"]) v.errorTitle = error.attrs["table:title"].slice(0, 255);
      if (paragraphs(error)) v.error = paragraphs(error);
    }
    const help = elements(n).find((x) => x.name === "table:help-message");
    if (help) {
      if (help.attrs["table:title"]) v.promptTitle = help.attrs["table:title"].slice(0, 255);
      if (paragraphs(help)) v.prompt = paragraphs(help);
      if ((v.prompt || v.promptTitle) && help.attrs["table:display"] !== "true") v.noPrompt = true;
    }
    if (parts.type !== "none" || v.prompt || v.promptTitle) out.push(v);
  }
  return out.length ? out : undefined;
}

/** A rule's condition as OpenDocument says it; none for one that allows anything. */
function conditionText(v: Validation): string {
  const f = v.formulas.map((src) => toOdf(src).replace(/^of:=/, ""));
  if (v.type === "none") return "";
  if (v.type === "custom") return `is-true-formula(${f[0]})`;
  if (v.type === "list") {
    const typed = /^="((?:[^"]|"")*)"$/.exec(v.formulas[0]!);
    const items = typed?.[1]!.split(",").map((s) => s.trim()).filter(Boolean);
    return `cell-content-is-in-list(${items ? items.map((s) => `"${s}"`).join(";") : f[0]})`;
  }
  const name = v.type === "textLength" ? "cell-content-text-length" : "cell-content";
  const kind = Object.entries(KINDS).find(([, t]) => t === v.type)?.[0];
  const compare = v.operator === "between" || v.operator === "notBetween" ? `${name}-is-${v.operator === "between" ? "between" : "not-between"}(${f.join(",")})` : `${name}()${SIGNS.find(([, op]) => op === v.operator)![0]}${f[0]}`;
  return kind ? `cell-content-is-${kind}() and ${compare}` : compare;
}

/** A rule as XML, under a name that its cells give; `sheet` is the name of the sheet they are on. */
export function odfValidationXml(v: Validation, name: string, sheet: string, esc: (s: string) => string): string {
  const place = /^[A-Za-z_][A-Za-z0-9_]*$/.test(sheet) ? sheet : `'${sheet.replace(/'/g, "''")}'`;
  const { row, col } = anchorOf(v.ranges);
  const condition = conditionText(v);
  const message = (tag: string, attrs: string, title: string | undefined, body: string | undefined) =>
    `<table:${tag}${title ? ` table:title="${esc(title)}"` : ""}${attrs}>${body ? body.split("\n").map((line) => `<text:p>${esc(line)}</text:p>`).join("") : ""}</table:${tag}>`;
  return (
    `<table:content-validation table:name="${name}"${condition ? ` table:condition="${esc(`of:${condition}`)}"` : ""} table:allow-empty-cell="${v.noBlank ? "false" : "true"}"${v.type === "list" ? ` table:display-list="${v.noArrow ? "none" : "unsorted"}"` : ""} table:base-cell-address="${esc(`${place}.${cellName(row, col)}`)}">` +
    (v.prompt || v.promptTitle ? message("help-message", ` table:display="${v.noPrompt ? "false" : "true"}"`, v.promptTitle, v.prompt) : "") +
    message("error-message", ` table:message-type="${v.lenient && v.lenient !== "off" ? v.lenient : "stop"}" table:display="${v.lenient === "off" ? "false" : "true"}"`, v.errorTitle, v.error) +
    "</table:content-validation>"
  );
}

/** Which columns of a row have which rule, from left to right. */
export interface RowRule {
  left: number;
  right: number;
  name: string;
}

/** The rules' cells as rows that have the same ones: each entry holds from its row to the next entry's. */
export function rowsOfRules(rules: { ranges: MergedRange[]; name: string }[]): { from: number; rules: RowRule[] }[] {
  const all = rules.flatMap(({ ranges, name }) => ranges.map((m) => ({ m, name })));
  const edges = [...new Set([0, ...all.flatMap(({ m }) => [m.top, m.bottom + 1])])].sort((a, b) => a - b);
  // Ranges come in by their first row and go out by their last, keeping the rules' order: the first one a cell has counts.
  const starts = new Map<number, number[]>();
  all.forEach(({ m }, i) => {
    const at = starts.get(m.top);
    if (at) at.push(i);
    else starts.set(m.top, [i]);
  });
  let active: number[] = [];
  return edges.map((from) => {
    active = [...active.filter((i) => all[i]!.m.bottom >= from), ...(starts.get(from) ?? [])].sort((a, b) => a - b);
    const line: RowRule[] = [];
    for (const i of active) {
      let parts = [{ left: all[i]!.m.left, right: all[i]!.m.right }];
      for (const r of line)
        parts = parts.flatMap((p) => (p.right < r.left || p.left > r.right ? [p] : [{ left: p.left, right: r.left - 1 }, { left: r.right + 1, right: p.right }].filter((x) => x.left <= x.right)));
      for (const p of parts) line.push({ ...p, name: all[i]!.name });
    }
    return { from, rules: line.sort((a, b) => a.left - b.left) };
  });
}
