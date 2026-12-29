/**
 * What the spreadsheet converters carry over besides values: formulas, with the results the file was
 * saved with (nothing is calculated again), and formatting. Own code, unit-tested.
 */
import { asNumber, isoToSerial, sheetName, type Sheet, type XlsxCell } from "../xlsx";
import { mapReferences, needsArray, parseFormula, spanText, unknownFunctions, usesNames, type ErrorCode, type Node } from "./formula";
import { fileFormula, typedFormula } from "./functions";
import { mapRule } from "../conditional";
import { mapChart } from "../sheet-charts";
import { fitsXls } from "../xls-conditional-write";
import { formulaDates, nameSet, readableRules } from "./model";
import { inlineNames, type DefinedName } from "./names";
import { toOdf } from "./odf-formula";
import { xlsTokens } from "../xls-formula-write";
import { namesForXls } from "../xls-names";
import { validationFitsXls } from "../xls-validation";

export interface ConvertOptions {
  /** Keep the formulas; else, and where one can't be carried over, its result is written. */
  formulas: boolean;
  /** Keep fonts, colours, borders, number formats, conditional formatting, rules for entries, filters, links, notes, merged cells, sizes, hidden lines and frozen panes. */
  formatting: boolean;
  /** Make the first row bold; `freeze` also keeps it in view. */
  header: boolean;
  freeze: boolean;
  /** The workbook's defined names, which its formulas and rules use. */
  names?: DefinedName[];
}

export interface Converted {
  sheets: Sheet[];
  /** The defined names to write with them. */
  names: DefinedName[];
  /** For writeXlsx. */
  cell: (sheet: number, row: number, col: number) => XlsxCell | null;
  /** For writeOds. */
  formula: (sheet: number, row: number, col: number) => { formula: string; array?: boolean } | null;
  /** For writeXls. */
  tokens: (sheet: number, row: number, col: number) => { node: Node; array?: boolean } | null;
  /** Formulas carried over, and ones written as their results. */
  kept: number;
  left: number;
}

/** Functions that only the other format's programs have. */
const FOREIGN = { xlsx: /^(ORG|COM)\./i, ods: /^_XL/i };
const ERROR = /^#(DIV\/0!|N\/A|NAME\?|NULL!|NUM!|REF!|VALUE!)$/;

/** A formula's result as the file gives it, for the cell it is stored in. */
function resultOf(text: string): string | number | boolean | { error: ErrorCode } {
  const n = asNumber(text);
  if (n !== null) return n;
  if (text === "TRUE" || text === "FALSE") return text === "TRUE";
  if (ERROR.test(text)) return { error: text as ErrorCode };
  return isoToSerial(text)?.serial ?? text;
}

/** Sheets read with their formulas and formatting, made ready for a writer of `to`. */
export function convertSheets(input: Sheet[], to: "xlsx" | "ods" | "xls", o: ConvertOptions): Converted {
  // Writers change names Excel doesn't take; formulas follow.
  const used = new Set<string>();
  const renamed = new Map<string, string>();
  for (const s of input) {
    const name = sheetName(s.name, used);
    const key = s.name.toLowerCase();
    if (name !== s.name && !renamed.has(key)) renamed.set(key, name);
  }
  const follow = (src: string) =>
    renamed.size ? mapReferences(src, (span) => (span.sheet !== undefined && renamed.has(span.sheet.toLowerCase()) ? spanText({ ...span, sheet: renamed.get(span.sheet.toLowerCase())! }) : null)) : src;

  const places = new Set([...input.map((s) => s.name.toLowerCase()), ...[...renamed.values()].map((n) => n.toLowerCase())]);
  const all = o.formulas || o.formatting ? (o.names ?? []).map((x): DefinedName => ({ name: x.name, formula: follow(typedFormula(x.formula)) })) : [];
  const names = to === "xls" ? namesForXls(all, [...places]) : all;
  const known = nameSet(names) ?? new Set<string>();
  const meanings = (list: DefinedName[]) => inlineNames(new Map(list.map((x) => [`|${x.name.toLowerCase()}`, x.formula.slice(1)])));
  const [everything, others] = [meanings(all), meanings(all.filter((x) => !names.includes(x) && !known.has(x.name.toUpperCase())))];
  /** A formula with what all names stand for in their place, and with only those that aren't written. */
  const plain = (f: string) => everything?.(f, 0, 0, 0) ?? f;
  const named = (f: string) => others?.(f, 0, 0, 0) ?? f;
  /** Whether a formula works on arrays, which names for cells count in. */
  const arrays = (node: Node, src: string) => {
    if (!usesNames(node)) return needsArray(node);
    try {
      return needsArray(parseFormula(plain(typedFormula(src))));
    } catch {
      return false;
    }
  };
  // In XLS files, formulas the format holds; not those of the bold row, or past its last row and column.
  const fits = (node: Node, src: string, r: number, c: number) => r < 65_536 && c < 256 && xlsTokens(node, (name) => (places.has(name.toLowerCase()) ? 0 : null), arrays(node, src), undefined, (name) => (known.has(name.toUpperCase()) ? 1 : null)) !== null;
  let kept = 0;
  let left = 0;
  const formulas = input.map((s) => {
    const out = new Map<number, Map<number, { src: string; array: boolean; node: Node }>>();
    s.formulas?.forEach((line, r) =>
      line.forEach((read, c) => {
        if (!read) return;
        const f = named(read);
        let node: Node | null = null;
        if (o.formulas) {
          try {
            node = parseFormula(to === "xls" ? follow(typedFormula(f)) : typedFormula(f));
          } catch {
            // Written as its result.
          }
        }
        const unknown = node ? unknownFunctions(node) : [];
        if (!node || usesNames(node, known) || (to === "xls" ? !fits(node, f, r, c) : unknown.some((x) => FOREIGN[to].test(x)))) return void left++;
        kept++;
        // Newer functions this site doesn't know may give arrays to others.
        const array = arrays(node, f) || (to === "xlsx" && unknown.length > 0 && /_xlfn\./i.test(f));
        if (!out.has(r)) out.set(r, new Map());
        out.get(r)!.set(c, { src: follow(typedFormula(f)), array, node });
      }),
    );
    return out;
  });

  const sheets = input.map((s, si): Sheet => {
    const base: Sheet = o.formatting ? { ...s } : { name: s.name, rows: s.rows };
    if (base.pictures) base.pictures = base.pictures.map((p) => (p.chart ? { ...p, chart: mapChart(p.chart, follow) } : p));
    delete base.formulas;
    // Such Excels' rules hold only values.
    const read = readableRules(to === "xls" ? base.conditional?.map((rule) => mapRule(rule, (f) => plain(typedFormula(f)))) : base.conditional, known);
    const rules = to === "xls" ? read?.filter(fitsXls) : read;
    if (rules?.length) base.conditional = rules.map((rule) => mapRule(rule, (f) => (to === "xlsx" ? "=" + fileFormula(follow(f).slice(1)) : follow(f))));
    else delete base.conditional;
    const readable = readableRules(base.validations?.map((rule) => mapRule(rule, (f) => named(typedFormula(f)))), known);
    const entries = to === "xls" ? readable?.filter((v) => validationFitsXls(v, s.name, known)) : readable;
    // In XLS files they stay within their sheet, whatever it is called.
    if (entries?.length) base.validations = to === "xls" ? entries : entries.map((rule) => mapRule(rule, (f) => (to === "xlsx" ? "=" + fileFormula(follow(f).slice(1)) : follow(f))));
    else delete base.validations;
    // A formula's date needs its format beside it; values have the writers' own.
    const lines = formulas[si]!;
    const dated = lines.size ? formulaDates({ ...base, formulas: s.formulas!.map((line, r) => line.map((_, c) => (lines.get(r)?.has(c) ? "=" : ""))) }) : base.styles;
    if (dated) base.styles = dated;
    if (o.header && s.rows.length) {
      const first = base.styles?.[0] ?? [];
      base.styles = [s.rows[0]!.map((v, c) => (v !== "" || first[c] ? { ...first[c], bold: true as const } : undefined)), ...(base.styles ?? []).slice(1)];
      if (o.freeze && s.rows.length > 1) base.freeze ??= { rows: 1, cols: 0 };
    }
    return base;
  });

  const at = (si: number, r: number, c: number) => formulas[si]?.get(r)?.get(c);
  return {
    sheets,
    names: to === "xlsx" ? names.map((x) => ({ ...x, formula: "=" + fileFormula(x.formula.slice(1)) })) : names,
    kept,
    left,
    cell: (si, r, c) => {
      const f = at(si, r, c);
      return f ? { formula: fileFormula(f.src.replace(/^=/, "")), ...(f.array ? { array: true } : {}), value: resultOf(sheets[si]!.rows[r]?.[c] ?? "") } : null;
    },
    tokens: (si, r, c) => {
      const f = at(si, r, c);
      return f ? { node: f.node, ...(f.array ? { array: true } : {}) } : null;
    },
    formula: (si, r, c) => {
      const f = at(si, r, c);
      return f ? { formula: toOdf(f.src), ...(f.array ? { array: true } : {}) } : null;
    },
  };
}
