/**
 * The spreadsheet editor's workbook: what was typed in each cell (a value or a formula), edits
 * that keep formulas pointing at the same cells (as Excel does when rows, columns or sheets
 * change), and recalculation on demand with circular references reported.
 */
import { mapChart } from "../sheet-charts";
import { movePictures, type SheetPicture } from "../sheet-pictures";
import type { SheetProtection } from "../protection";
import { moveOutline, shiftLevels, tidyOutline, type Outline } from "../outline";
import { shiftSheetPage, tidySheetPage, type SheetPage } from "../sheet-page";
import type { SheetState } from "../tabs";
import { xlsTokens } from "../xls-formula-write";
import { namesForXls } from "../xls-names";
import { validationFitsXls } from "../xls-validation";
import { inlineNames, type DefinedName } from "./names";
import { styleKey, tidyStyle, tidyStyles, type CellStyle, type StyleGrid } from "../cell-style";
import { roundWidth, tidyWidths } from "../col-width";
import { roundHeight } from "../row-height";
import { mapRule, shiftRules, type CondRule } from "../conditional";
import type { Validation } from "../validation";
import { filteredRows, shiftFilter, type SheetFilter } from "../filter";
import { growToMerges, overlaps, shiftMerges, type MergedRange } from "../merges";
import { asNumber, isoToSerial, sheetName as excelSheetName, type Sheet, type XlsxCell, type Freeze, tidyFreeze, tidyHidden } from "../xlsx";
import { fileFormula, typedFormula } from "./functions";
import { toOdf } from "./odf-formula";
import { displayValue, err, evaluate, isError, moveReferences, needsArray, numberText, parseFormula, renameSheetReferences, resolveCells, shiftFormula, unknownFunctions, usesNames, type EvalContext, type Node, type Scalar, MAX_COLS, MAX_ROWS } from "./formula";

export interface EditSheet {
  name: string;
  /** What each cell holds as typed: "", a value, a formula ("=…") or text forced with a leading apostrophe. Rows may differ in length. */
  cells: string[][];
  /** Values the opened file stored for formula cells, shown where a formula uses a function this editor doesn't calculate. */
  cached?: string[][];
  /** Column widths in Excel's unit (see col-width.ts); 0 or missing: the editor's default width. */
  widths?: number[];
  /** Row heights in points (see row-height.ts); 0 or missing: the editor's default height. */
  heights?: number[];
  /** Rows at the top and columns at the left kept in view (Excel's frozen panes); none when nothing is frozen. */
  freeze?: Freeze;
  /** Hidden rows and columns, as indexes in order; none when nothing is hidden. */
  hiddenRows?: number[];
  hiddenCols?: number[];
  /** Grouped rows and columns (see outline.ts). */
  outline?: Outline;
  /** How the sheet is protected (see protection.ts and protect.ts). */
  protection?: SheetProtection;
  /** Pictures on the sheet, the last on top (see sheet-pictures.ts). */
  pictures?: SheetPicture[];
  /** Merged cell ranges (see merges.ts); the top-left cell of each holds its value. */
  merges?: MergedRange[];
  /** Each cell's formatting (see cell-style.ts); rows may be shorter or missing where cells have none. */
  styles?: StyleGrid;
  /** Conditional formatting (see conditional.ts), in the order it applies. */
  conditional?: CondRule[];
  /** What may be entered in cells (see validation.ts). */
  validations?: Validation[];
  /** The table with filter buttons (see filter.ts); the rows it hides are among the hidden ones. */
  filter?: SheetFilter;
  /** How the sheet is printed (see sheet-page.ts). */
  page?: SheetPage;
  /** Whether the sheet is hidden, and its tab's colour ("C00000"). */
  state?: SheetState;
  tabColor?: string;
}
export interface EditBook {
  sheets: EditSheet[];
  /** Names for cells and values, used in formulas on every sheet. */
  names?: DefinedName[];
}

export const isFormula = (raw: string) => raw.length > 1 && raw.startsWith("=");

/** What is stored for typed-in text: TRUE and FALSE in capitals, as Excel does. */
export function normalizeInput(text: string): string {
  const up = text.toUpperCase();
  return up === "TRUE" || up === "FALSE" ? up : text;
}

/** A typed-in value as the XLSX writer stores it: numbers, ISO dates and times, TRUE/FALSE; everything else is text. */
export function literalCell(raw: string): Scalar {
  if (raw === "") return null;
  if (raw.startsWith("'")) return raw.slice(1) === "" ? null : raw.slice(1);
  const n = asNumber(raw);
  if (n !== null) return n;
  const d = isoToSerial(raw);
  if (d) return d.serial;
  if (raw === "TRUE" || raw === "FALSE") return raw === "TRUE";
  return raw;
}

/** Text a cell from a file gets so that it keeps meaning the same thing: an apostrophe before text that would read as a formula. */
export const fileText = (s: string) => (s.startsWith("=") || s.startsWith("'") ? "'" + s : s);

export function sheetSize(s: EditSheet): { rows: number; cols: number } {
  let rows = 0;
  let cols = 0;
  s.cells.forEach((row, r) => {
    for (let c = row.length - 1; c >= 0; c--)
      if (row[c] !== "") {
        rows = r + 1;
        cols = Math.max(cols, c + 1);
        break;
      }
  });
  return { rows, cols };
}

/* ---------- edits (each returns a new book; untouched rows are shared) ---------- */

export interface CellEdit {
  row: number;
  col: number;
  raw: string;
}

export function setCells(book: EditBook, sheet: number, edits: CellEdit[]): EditBook {
  const s = book.sheets[sheet]!;
  const cells = s.cells.slice();
  const cached = s.cached?.slice();
  const copied = new Set<number>();
  for (const { row, col, raw } of edits) {
    if (!copied.has(row)) {
      copied.add(row);
      while (cells.length <= row) cells.push([]);
      cells[row] = cells[row]!.slice();
      if (cached?.[row]) cached[row] = cached[row]!.slice();
    }
    const line = cells[row]!;
    if (raw === "" && col >= line.length) continue;
    while (line.length <= col) line.push("");
    line[col] = raw;
    if (cached?.[row] && col < cached[row]!.length) cached[row]![col] = "";
  }
  return { ...book, sheets: book.sheets.map((x, i) => (i === sheet ? { ...x, cells, cached } : x)) };
}

/** Every formula in the book rewritten by `f` (given the sheet the formula is on). */
function rewriteFormulas(book: EditBook, f: (src: string, here: string) => string): EditBook {
  return {
    ...book,
    ...(book.names ? { names: book.names.map((x) => ({ ...x, formula: f(x.formula, "") })) } : {}),
    sheets: book.sheets.map((s) => {
      let changed = false;
      const cells = s.cells.map((row) => {
        let line: string[] | null = null;
        row.forEach((raw, c) => {
          if (!isFormula(raw)) return;
          const next = f(raw, s.name);
          if (next !== raw) {
            line ??= row.slice();
            line[c] = next;
          }
        });
        if (line) changed = true;
        return line ?? row;
      });
      const conditional = s.conditional?.map((rule) => mapRule(rule, (src) => f(src, s.name)));
      const ruled = JSON.stringify(conditional) !== JSON.stringify(s.conditional);
      const validations = s.validations?.map((rule) => mapRule(rule, (src) => f(src, s.name)));
      const entries = JSON.stringify(validations) !== JSON.stringify(s.validations);
      const pictures = s.pictures?.map((p) => {
        const chart = p.chart && mapChart(p.chart, (src) => f(src, s.name));
        return chart === p.chart ? p : { ...p, chart };
      });
      const charts = !!pictures?.some((p, i) => p !== s.pictures![i]);
      return changed || ruled || entries || charts ? { ...s, ...(charts ? { pictures } : {}), ...(changed ? { cells } : {}), ...(ruled ? { conditional } : {}), ...(entries ? { validations } : {}) } : s;
    }),
  };
}

/** Inserts (count > 0) or deletes (count < 0) rows or columns at `at`, moving references in every sheet's formulas. */
export function insertDelete(book: EditBook, sheet: number, axis: "row" | "col", at: number, count: number): EditBook {
  const target = book.sheets[sheet]!.name;
  const moved = rewriteFormulas(book, (src, here) => moveReferences(src, here, target, axis, at, count));
  const splice = (grid: string[][] | undefined) => {
    if (!grid) return grid;
    if (axis === "row") {
      const out = grid.slice();
      if (count > 0) {
        if (at < out.length) out.splice(at, 0, ...Array.from({ length: count }, () => []));
      } else out.splice(at, -count);
      return out;
    }
    return grid.map((row) => {
      if (at >= row.length) return row;
      const line = row.slice();
      if (count > 0) line.splice(at, 0, ...Array<string>(count).fill(""));
      else line.splice(at, -count);
      return line;
    });
  };
  // Formatting moves with its cells; inserted rows and columns have none.
  const styles = (grid: StyleGrid | undefined) => {
    if (!grid) return grid;
    if (axis === "row") {
      if (at >= grid.length) return grid;
      const out = grid.slice();
      if (count > 0) out.splice(at, 0, ...Array.from({ length: count }, () => []));
      else out.splice(at, -count);
      return tidyStyles(out);
    }
    return tidyStyles(
      grid.map((row) => {
        if (at >= row.length) return row;
        const line = row.slice();
        if (count > 0) line.splice(at, 0, ...Array<CellStyle | undefined>(count).fill(undefined));
        else line.splice(at, -count);
        return line;
      }),
    );
  };
  // Widths move with their columns; inserted columns have the default width.
  const widths = (w: number[] | undefined) => {
    if (!w || axis === "row" || at >= w.length) return w;
    const out = w.slice();
    if (count > 0) out.splice(at, 0, ...Array<number>(count).fill(0));
    else out.splice(at, -count);
    return tidyWidths(out);
  };
  // Heights move with their rows; inserted rows have the default height.
  const heights = (h: number[] | undefined) => {
    if (!h || axis === "col" || at >= h.length) return h;
    const out = h.slice();
    if (count > 0) out.splice(at, 0, ...Array<number>(count).fill(0));
    else out.splice(at, -count);
    return tidyWidths(out);
  };
  return {
    ...moved,
    sheets: moved.sheets.map((s, i) => {
      if (i !== sheet) return s;
      const next: EditSheet = { ...s, cells: splice(s.cells)!, cached: splice(s.cached) };
      const w = widths(s.widths);
      if (w) next.widths = w;
      else delete next.widths;
      const h = heights(s.heights);
      if (h) next.heights = h;
      else delete next.heights;
      // Hidden lines move with the lines around them; deleted ones go.
      const key = axis === "row" ? "hiddenRows" : "hiddenCols";
      if (s[key]) {
        const kept = count > 0 ? s[key].map((i) => (i >= at ? i + count : i)) : s[key].filter((i) => i < at || i >= at - count).map((i) => (i >= at ? i + count : i));
        if (kept.length) next[key] = kept;
        else delete next[key];
      }
      if (s.pictures) next.pictures = movePictures(s.pictures, axis, at, count)!;
      const outline = tidyOutline(moveOutline(s.outline, axis, at, count), MAX_ROWS, MAX_COLS);
      if (outline) next.outline = outline;
      else delete next.outline;
      // Lines inserted or deleted above or left of the frozen ones move the freeze with them, as in Excel.
      if (s.freeze) {
        const frozen = axis === "row" ? s.freeze.rows : s.freeze.cols;
        const moved = at >= frozen ? frozen : count > 0 ? frozen + count : frozen - Math.min(-count, frozen - at);
        const f = tidyFreeze(axis === "row" ? { ...s.freeze, rows: moved } : { ...s.freeze, cols: moved });
        if (f) next.freeze = f;
        else delete next.freeze;
      }
      const st = styles(s.styles);
      if (st) next.styles = st;
      else delete next.styles;
      // Merged ranges move with their cells, growing or shrinking with lines inserted or deleted inside them.
      const merges = shiftMerges(s.merges, axis, at, count);
      if (merges) next.merges = merges;
      else delete next.merges;
      const shifted = <T extends CondRule | Validation>(rules: T[] | undefined) => shiftRules(rules, axis, at, count, axis === "row" ? MAX_ROWS : MAX_COLS, (src) => moveReferences(src, target, target, axis, at, count), shiftFormula);
      const rules = shifted(book.sheets[i]!.conditional);
      if (rules) next.conditional = rules;
      else delete next.conditional;
      const validations = shifted(book.sheets[i]!.validations);
      if (validations) next.validations = validations;
      else delete next.validations;
      const page = shiftSheetPage(s.page, axis, at, count);
      if (page) next.page = page;
      else delete next.page;
      return shiftFilter(next, axis, at, count);
    }),
  };
}

/** Columns `from` to `to` given a width (Excel's unit), or the default width with 0. */
export function setWidths(book: EditBook, sheet: number, from: number, to: number, width: number): EditBook {
  const s = book.sheets[sheet]!;
  const w = (s.widths ?? []).slice();
  const value = width > 0 ? roundWidth(width) : 0;
  for (let c = from; c <= to; c++) w[c] = value;
  const tidy = tidyWidths(w);
  if (JSON.stringify(tidy) === JSON.stringify(s.widths)) return book;
  const next: EditSheet = { ...s };
  if (tidy) next.widths = tidy;
  else delete next.widths;
  return { ...book, sheets: book.sheets.map((x, i) => (i === sheet ? next : x)) };
}

/** Hides rows or columns `from` to `to`, or shows the hidden ones among them. */
export function setHidden(book: EditBook, sheet: number, axis: "row" | "col", from: number, to: number, hide: boolean): EditBook {
  const s = book.sheets[sheet]!;
  const key = axis === "row" ? "hiddenRows" : "hiddenCols";
  const set = new Set(s[key] ?? []);
  if (hide) for (let i = from; i <= to; i++) set.add(i);
  else for (const i of set) if (i >= from && i <= to) set.delete(i);
  const list = tidyHidden([...set], axis === "row" ? MAX_ROWS : MAX_COLS);
  if (JSON.stringify(list) === JSON.stringify(s[key])) return book;
  const next: EditSheet = { ...s };
  if (list) next[key] = list;
  else delete next[key];
  return { ...book, sheets: book.sheets.map((x, i) => (i === sheet ? next : x)) };
}

/** Puts rows or columns `from` to `to` in a group (1), or takes them out of their innermost one (-1). */
export function groupLines(book: EditBook, sheet: number, axis: "row" | "col", from: number, to: number, step: 1 | -1): EditBook {
  const s = book.sheets[sheet]!;
  const outline = tidyOutline(shiftLevels(s.outline, axis, from, to, step), MAX_ROWS, MAX_COLS);
  if (JSON.stringify(outline) === JSON.stringify(s.outline)) return book;
  const next: EditSheet = { ...s };
  if (outline) next.outline = outline;
  else delete next.outline;
  return { ...book, sheets: book.sheets.map((x, i) => (i === sheet ? next : x)) };
}

/** Closes groups from a level on and opens those before it, among lines `from` to `to`; rows a filter hides stay hidden. */
export function showLevels(book: EditBook, sheet: number, axis: "row" | "col", level: number, from = 0, to = Infinity): EditBook {
  const s = book.sheets[sheet]!;
  const key = axis === "row" ? "hiddenRows" : "hiddenCols";
  const levels = s.outline?.[axis === "row" ? "rows" : "cols"] ?? [];
  const hidden = new Set(s[key] ?? []);
  const filtered = new Set(axis === "row" ? filteredRows(s) : []);
  for (let i = from; i <= Math.min(to, levels.length - 1); i++) {
    if (levels[i]! >= level) hidden.add(i);
    else if (levels[i] && !filtered.has(i)) hidden.delete(i);
  }
  const list = tidyHidden([...hidden], axis === "row" ? MAX_ROWS : MAX_COLS);
  if (JSON.stringify(list) === JSON.stringify(s[key])) return book;
  const next: EditSheet = { ...s };
  if (list) next[key] = list;
  else delete next[key];
  return { ...book, sheets: book.sheets.map((x, i) => (i === sheet ? next : x)) };
}

/** Freezes the rows above and the columns left of a cell (none of either with 0), or unfreezes with both 0. */
export function setFreeze(book: EditBook, sheet: number, rows: number, cols: number): EditBook {
  const s = book.sheets[sheet]!;
  const f = tidyFreeze({ rows, cols });
  if (JSON.stringify(f) === JSON.stringify(s.freeze)) return book;
  const next: EditSheet = { ...s };
  if (f) next.freeze = f;
  else delete next.freeze;
  return { ...book, sheets: book.sheets.map((x, i) => (i === sheet ? next : x)) };
}

/** Rows `from` to `to` given a height in points, or the default height with 0. */
export function setHeights(book: EditBook, sheet: number, from: number, to: number, height: number): EditBook {
  const s = book.sheets[sheet]!;
  const h = (s.heights ?? []).slice();
  const value = height > 0 ? roundHeight(height) : 0;
  for (let r = from; r <= to; r++) h[r] = value;
  const tidy = tidyWidths(h);
  if (JSON.stringify(tidy) === JSON.stringify(s.heights)) return book;
  const next: EditSheet = { ...s };
  if (tidy) next.heights = tidy;
  else delete next.heights;
  return { ...book, sheets: book.sheets.map((x, i) => (i === sheet ? next : x)) };
}

/** A sheet name that is valid and not taken: Excel's rules (31 characters, none of []:*?/\). */
/**
 * The formatting of the cells from (r0, c0) to (r1, c1) changed by `f` (given each cell's style,
 * or undefined, and its place); the same book when nothing changes.
 */
export function setStyles(
  book: EditBook,
  sheet: number,
  r0: number,
  c0: number,
  r1: number,
  c1: number,
  f: (s: CellStyle | undefined, row: number, col: number) => CellStyle | undefined,
): EditBook {
  const s = book.sheets[sheet]!;
  const grid = (s.styles ?? []).slice();
  let changed = false;
  for (let r = r0; r <= r1; r++) {
    const old = grid[r] ?? [];
    let line: (CellStyle | undefined)[] | null = null;
    for (let c = c0; c <= c1; c++) {
      const next = tidyStyle(f(old[c], r, c));
      if (styleKey(next) === styleKey(old[c])) continue;
      line ??= old.slice();
      while (line.length <= c) line.push(undefined);
      line[c] = next;
    }
    if (line) {
      while (grid.length <= r) grid.push([]);
      grid[r] = line;
      changed = true;
    }
  }
  if (!changed) return book;
  const next: EditSheet = { ...s };
  const tidy = tidyStyles(grid);
  if (tidy) next.styles = tidy;
  else delete next.styles;
  return { ...book, sheets: book.sheets.map((x, i) => (i === sheet ? next : x)) };
}

export function freeSheetName(book: EditBook, wanted: string, except = -1): string {
  return excelSheetName(wanted, new Set(book.sheets.filter((_, i) => i !== except).map((s) => s.name.toLowerCase())));
}

export function addSheet(book: EditBook, base: string): { book: EditBook; index: number } {
  let n = book.sheets.length + 1;
  const taken = new Set(book.sheets.map((s) => s.name.toLowerCase()));
  while (taken.has(`${base}${n}`.toLowerCase())) n++;
  return { book: { ...book, sheets: [...book.sheets, { name: `${base}${n}`, cells: [] }] }, index: book.sheets.length };
}

export function renameSheet(book: EditBook, sheet: number, wanted: string): EditBook {
  const old = book.sheets[sheet]!.name;
  const name = freeSheetName(book, wanted, sheet);
  if (name === old) return book;
  const renamed = rewriteFormulas(book, (src) => renameSheetReferences(src, old, name));
  return { ...renamed, sheets: renamed.sheets.map((s, i) => (i === sheet ? { ...s, name } : s)) };
}

export function deleteSheet(book: EditBook, sheet: number): EditBook {
  if (book.sheets.length < 2) return book;
  const old = book.sheets[sheet]!.name;
  const rest = { ...book, sheets: book.sheets.filter((_, i) => i !== sheet) };
  return rewriteFormulas(rest, (src) => renameSheetReferences(src, old, null));
}

/** A sheet moved to another place in the order. */
export function moveSheet(book: EditBook, from: number, to: number): EditBook {
  if (from === to || !book.sheets[from] || !book.sheets[to]) return book;
  const sheets = book.sheets.filter((_, i) => i !== from);
  sheets.splice(to, 0, book.sheets[from]);
  return { ...book, sheets };
}

/** A copy of a sheet right after it; formulas that name the sheet point to the copy. */
export function copySheet(book: EditBook, sheet: number): EditBook {
  const s = { ...book.sheets[sheet]! };
  delete s.state;
  // "Data (2)", "Data (3)" and so on, as in Excel.
  const base = s.name.replace(/ \(\d{1,4}\)$/, "");
  const taken = new Set(book.sheets.map((x) => x.name.toLowerCase()));
  let n = 2;
  const numbered = () => `${base.slice(0, 28 - String(n).length)} (${n})`;
  while (taken.has(numbered().toLowerCase())) n++;
  const name = freeSheetName(book, numbered());
  const copy = rewriteFormulas({ sheets: [s] }, (src) => renameSheetReferences(src, s.name, name)).sheets[0]!;
  return { ...book, sheets: [...book.sheets.slice(0, sheet + 1), { ...copy, name }, ...book.sheets.slice(sheet + 1)] };
}

/** A sheet hidden or shown; the last visible one stays. */
export function hideSheet(book: EditBook, sheet: number, hide: boolean): EditBook {
  if (hide && !book.sheets.some((s, i) => i !== sheet && !s.state)) return book;
  const s = { ...book.sheets[sheet]! };
  if (hide) s.state = "hidden";
  else delete s.state;
  return { ...book, sheets: book.sheets.map((x, i) => (i === sheet ? s : x)) };
}

/** The colour of a sheet's tab ("C00000"), or none. */
export function setTabColor(book: EditBook, sheet: number, color: string | null): EditBook {
  const s = { ...book.sheets[sheet]! };
  if (color) s.tabColor = color;
  else delete s.tabColor;
  return { ...book, sheets: book.sheets.map((x, i) => (i === sheet ? s : x)) };
}

/** A sheet's print settings changed; an undefined one goes back to the default. */
export function setSheetPage(book: EditBook, sheet: number, change: Partial<SheetPage>): EditBook {
  const s = { ...book.sheets[sheet]! };
  const page = tidySheetPage({ ...s.page, ...change });
  if (JSON.stringify(page) === JSON.stringify(s.page)) return book;
  if (page) s.page = page;
  else delete s.page;
  return { ...book, sheets: book.sheets.map((x, i) => (i === sheet ? s : x)) };
}

/** Cells copied from (r0, c0) and pasted at (row, col): formulas move with relative references unless `shift` is false (cut and paste). */
export function pasteEdits(block: string[][], r0: number, c0: number, row: number, col: number, shift: boolean): CellEdit[] {
  const edits: CellEdit[] = [];
  block.forEach((line, dr) =>
    line.forEach((raw, dc) => {
      edits.push({ row: row + dr, col: col + dc, raw: shift && isFormula(raw) ? shiftFormula(raw, row - r0, col - c0) : raw });
    }),
  );
  return edits;
}

/* ---------- recalculation ---------- */

const parsedCache = new Map<string, Node | null>();
function parsed(raw: string): Node | null {
  let n = parsedCache.get(raw);
  if (n === undefined) {
    try {
      n = parseFormula(raw);
    } catch {
      n = null;
    }
    if (parsedCache.size > 50_000) parsedCache.clear();
    parsedCache.set(raw, n);
  }
  return n;
}

class TooDeep {
  constructor(readonly key: number) {}
}
const ROWS_COLS = 2 ** 34;
const MAX_DEPTH = 800;

/** "kept": a file's formula the editor can't read, or with a name it doesn't have; its value is kept instead. */
export type CellNote = "syntax" | "circular" | "kept" | { unknown: string[] } | null;

/** In `cached`, the value of a file's formula that gave empty text (an empty string there means no value). */
const EMPTY = "'";

/** Values of a book's cells, calculated when first asked for and kept until the book changes. */
/** Whether a formula has a SUBTOTAL or AGGREGATE in it. */
function hasTotal(n: Node): boolean {
  if (n.t === "neg" || n.t === "pct") return hasTotal(n.a);
  if (n.t === "bin") return hasTotal(n.a) || hasTotal(n.b);
  return n.t === "call" && (n.name === "SUBTOTAL" || n.name === "AGGREGATE" || n.args.some(hasTotal));
}

export class Calculator {
  private memo = new Map<number, Scalar>();
  private busy = new Set<number>();
  /** Formulas of the file that look a defined name up in text: their saved values are kept. */
  private byName = new Set<number>();
  private depth = 0;
  private names: Map<string, number>;
  private extents: { rows: number; cols: number }[];
  private ctxs: EvalContext[];
  private inline: ReturnType<typeof inlineNames>;
  private inlined = new Map<string, string>();
  private hidden = new Map<EditSheet, { all: Set<number>; filter: Set<number> }>();

  constructor(
    private book: EditBook,
    now?: () => number,
  ) {
    this.names = new Map(book.sheets.map((s, i) => [s.name.toLowerCase(), i]));
    this.extents = book.sheets.map((s) => ({ rows: s.cells.length, cols: s.cells.reduce((w, r) => Math.max(w, r.length), 0) }));
    this.inline = inlineNames(new Map(book.names?.map((x) => [`|${x.name.toLowerCase()}`, x.formula.slice(1)])));
    const budget = { left: 1_000_000_000 };
    this.ctxs = book.sheets.map((s) => ({
      sheet: s.name,
      budget,
      now,
      extent: (name) => {
        const i = this.names.get(name.toLowerCase());
        return i === undefined ? null : this.extents[i]!;
      },
      cell: (name, r, c) => {
        const i = this.names.get(name.toLowerCase());
        return i === undefined ? err("#REF!") : this.inner(i, r, c);
      },
      nameOf: (name) => {
        const found = book.names?.find((x) => x.name.toLowerCase() === name.toLowerCase());
        return found ? parsed(found.formula) : null;
      },
      hidden: (name, r) => {
        const rows = this.hiddenRows(this.names.get(name.toLowerCase()));
        return rows.filter.has(r) ? "filter" : rows.all.has(r) ? "hand" : null;
      },
      subtotal: (name, r, c) => {
        const raw = book.sheets[this.names.get(name.toLowerCase()) ?? -1]?.cells[r]?.[c] ?? "";
        const node = isFormula(raw) && /(SUBTOTAL|AGGREGATE)\s*\(/i.test(raw) ? this.node(raw) : null;
        return !!node && hasTotal(node);
      },
    }));
  }

  /** A formula with what the book's names stand for in their place. */
  plain(src: string): string {
    if (!this.inline) return src;
    let out = this.inlined.get(src);
    if (out === undefined) this.inlined.set(src, (out = this.inline(src, 0, 0, 0)));
    return out;
  }

  /** A formula read, names worked out; null when it can't be. */
  node(src: string): Node | null {
    const node = parsed(src);
    return node && this.inline && usesNames(node) ? parsed(this.plain(src)) : node;
  }

  private hiddenRows(sheet: number | undefined) {
    const s = this.book.sheets[sheet ?? -1];
    let rows = s && this.hidden.get(s);
    if (!rows) {
      rows = { all: new Set(s?.hiddenRows), filter: new Set(s ? filteredRows(s) : []) };
      if (s) this.hidden.set(s, rows);
    }
    return rows;
  }

  /** A cell's value. */
  value(sheet: number, row: number, col: number): Scalar {
    for (;;) {
      try {
        return this.inner(sheet, row, col);
      } catch (e) {
        if (!(e instanceof TooDeep)) throw e;
        // A long chain of formulas: work out the far end first, then come back.
        const k = e.key;
        this.value(Math.floor(k / ROWS_COLS), Math.floor((k % ROWS_COLS) / 16384), k % 16384);
      }
    }
  }

  /** The result of a formula as if it stood in a cell, for conditional formatting; what is in the cell doesn't matter. */
  test(sheet: number, row: number, col: number, src: string): Scalar {
    const node = this.node(src);
    if (!node) return err("#ERROR!");
    for (;;) {
      try {
        return evaluate(node, { ...this.ctxs[sheet]!, at: { row, col } });
      } catch (e) {
        if (!(e instanceof TooDeep)) throw e;
        this.value(Math.floor(e.key / ROWS_COLS), Math.floor((e.key % ROWS_COLS) / 16384), e.key % 16384);
      }
    }
  }

  /** The cells a formula stands for as if it stood in a cell, for lists of entries; null when it is something else. */
  cells(sheet: number, row: number, col: number, node: Node): Node | null {
    for (;;) {
      try {
        const out = resolveCells(node, { ...this.ctxs[sheet]!, at: { row, col } });
        return out.t === "ref" || out.t === "range" ? out : null;
      } catch (e) {
        if (!(e instanceof TooDeep)) throw e;
        this.value(Math.floor(e.key / ROWS_COLS), Math.floor((e.key % ROWS_COLS) / 16384), e.key % 16384);
      }
    }
  }

  /** The text a cell shows. */
  display(sheet: number, row: number, col: number): string {
    const raw = this.book.sheets[sheet]?.cells[row]?.[col] ?? "";
    if (!isFormula(raw)) return raw.startsWith("'") ? raw.slice(1) : raw;
    const note = this.note(sheet, row, col);
    if (note === "kept" || (note && typeof note === "object")) return this.saved(sheet, row, col)!;
    const v = this.value(sheet, row, col);
    return typeof v === "number" ? numberText(v) : displayValue(v);
  }

  /** The value the file had for a formula; null for cells typed or changed here. */
  saved(sheet: number, row: number, col: number): string | null {
    const v = this.book.sheets[sheet]?.cached?.[row]?.[col];
    return v ? (v === EMPTY ? "" : v) : null;
  }

  /** Why a formula cell shows what it shows, when that needs explaining. */
  note(sheet: number, row: number, col: number): CellNote {
    const raw = this.book.sheets[sheet]?.cells[row]?.[col] ?? "";
    if (!isFormula(raw)) return null;
    const node = this.node(raw);
    const saved = this.saved(sheet, row, col) !== null;
    if (saved && (!node || usesNames(node))) return "kept";
    if (!node) return "syntax";
    const unknown = unknownFunctions(node);
    if (unknown.length && saved) return { unknown };
    const v = this.value(sheet, row, col);
    if (this.byName.has(sheet * ROWS_COLS + row * 16384 + col)) return "kept";
    return isError(v) && v.error === "#CIRC!" ? "circular" : null;
  }

  private inner(sheet: number, row: number, col: number): Scalar {
    const s = this.book.sheets[sheet]!;
    const raw = s.cells[row]?.[col] ?? "";
    if (!isFormula(raw)) return literalCell(raw);
    const key = sheet * ROWS_COLS + row * 16384 + col;
    const known = this.memo.get(key);
    if (known !== undefined) return known;
    if (this.busy.has(key)) return err("#CIRC!");
    if (this.depth >= MAX_DEPTH) throw new TooDeep(key);
    const node = this.node(raw);
    const saved = this.saved(sheet, row, col);
    let v: Scalar;
    if (saved !== null && (!node || usesNames(node) || unknownFunctions(node).length)) v = saved === "" ? "" : literalCell(saved);
    else if (!node) v = err("#ERROR!");
    else {
      this.busy.add(key);
      this.depth++;
      try {
        let named = false;
        v = evaluate(node, { ...this.ctxs[sheet]!, at: { row, col }, named: () => (named = true) });
        if (named && saved !== null) {
          v = saved === "" ? "" : literalCell(saved);
          this.byName.add(key);
        }
      } finally {
        this.depth--;
        this.busy.delete(key);
      }
    }
    // A cell that only took part in a circle is not kept: from another start it may be fine.
    if (!(isError(v) && v.error === "#CIRC!" && this.busy.size)) this.memo.set(key, v);
    return v;
  }
}

/* ---------- files ---------- */

/** A book opened from a reader's sheets: values, with each cell's formula where the file had one. */
/**
 * The readers give dates as year-month-day text and leave that format out, since a date cell shows it
 * anyway. A formula's result is a number again once it is calculated, so its cell needs the format.
 */
export function formulaDates(s: Sheet): StyleGrid | undefined {
  if (!s.formulas) return s.styles;
  let out: StyleGrid | null = null;
  s.formulas.forEach((line, r) =>
    line.forEach((f, c) => {
      const date = f && !s.styles?.[r]?.[c]?.numFmt ? isoToSerial(s.rows[r]?.[c] ?? "") : null;
      if (!date) return;
      out ??= (s.styles ?? []).map((row) => row.slice());
      while (out.length <= r) out.push([]);
      const row = out[r]!;
      while (row.length < c) row.push(undefined);
      row[c] = { ...row[c], numFmt: { 2: "yyyy-mm-dd", 3: "yyyy-mm-dd hh:mm:ss", 4: "[hh]:mm:ss" }[date.style] };
    }),
  );
  return out ?? s.styles;
}

/**
 * A file's rules of conditional formatting, with formulas as they are typed. Ones with formulas the editor can't
 * read, such as those that point to other files, would break the file they are saved in: they are left out.
 */
export function readableRules<T extends Pick<CondRule, "ranges" | "formulas" | "steps">>(rules: T[] | undefined, names?: ReadonlySet<string>): T[] | undefined {
  const out = rules
    ?.map((rule) => mapRule(rule, typedFormula))
    .filter((rule) =>
      [...rule.formulas, ...(rule.steps ?? []).flatMap((x) => (x.val?.startsWith("=") ? [x.val] : []))].every((f) => {
        const node = parsed(f);
        return node && !usesNames(node, names);
      }),
    );
  return out?.length ? out : undefined;
}

export function bookFromSheets(sheets: Sheet[], names?: DefinedName[]): EditBook {
  const known = nameSet(names);
  return {
    ...(names?.length ? { names: names.map((x) => ({ ...x, formula: typedFormula(x.formula) })) } : {}),
    sheets: sheets.map((s) => {
      const cells = s.rows.map((row, r) =>
        row.map((v, c) => {
          const f = s.formulas?.[r]?.[c];
          return f && isFormula(f) ? typedFormula(f) : fileText(v);
        }),
      );
      const hasFormulas = !!s.formulas?.some((row) => row.some((f) => f !== ""));
      const sheet: EditSheet = { name: s.name, cells, cached: hasFormulas ? s.rows.map((row, r) => (s.formulas?.[r]?.some((f, c) => f && !row[c]) ? row.map((v, c) => v || (s.formulas![r]![c] ? EMPTY : "")) : row)) : undefined };
      if (s.widths) sheet.widths = s.widths;
      if (s.heights) sheet.heights = s.heights;
      if (s.freeze) sheet.freeze = s.freeze;
      if (s.hiddenRows) sheet.hiddenRows = s.hiddenRows;
      if (s.hiddenCols) sheet.hiddenCols = s.hiddenCols;
      if (s.outline) sheet.outline = s.outline;
      if (s.protection) sheet.protection = s.protection;
      if (s.pictures) sheet.pictures = s.pictures;
      const styles = formulaDates(s);
      if (styles) sheet.styles = styles;
      if (s.merges) sheet.merges = s.merges;
      const rules = readableRules(s.conditional, known);
      if (rules) sheet.conditional = rules;
      const validations = readableRules(s.validations, known);
      if (validations) sheet.validations = validations;
      if (s.filter) sheet.filter = s.filter;
      if (s.page) sheet.page = s.page;
      if (s.state) sheet.state = s.state;
      if (s.tabColor) sheet.tabColor = s.tabColor;
      return sheet;
    }),
  };
}

/** Trailing empty rows and columns removed. */
function trimmed(cells: string[][]): string[][] {
  const { rows, cols } = sheetSize({ name: "", cells });
  return cells.slice(0, rows).map((row) => {
    const line = row.slice(0, cols);
    while (line.length < cols) line.push("");
    return line;
  });
}

/** Functions only one program's files have: their formulas are saved as values in the other format. */
const foreign = (note: CellNote, names: RegExp) => note !== null && typeof note === "object" && note.unknown.some((x) => names.test(x));

/** Sheets for the XLSX writer, with the cell override that stores formulas with their values and forced text as text. */
export function xlsxSheets(book: EditBook, calc: Calculator): { sheets: Sheet[]; names?: DefinedName[]; cell: (sheet: number, row: number, col: number) => XlsxCell | null } {
  const sheets = book.sheets.map(
    (s, si): Sheet => ({
      name: s.name,
      // Formulas the editor can't read would break the file: it gets their values.
      rows: trimmed(s.cells).map((row, r) => row.map((raw, c) => (isFormula(raw) && (calc.note(si, r, c) === "kept" || foreign(calc.note(si, r, c), /^(ORG|COM)\./i)) ? fileText(calc.saved(si, r, c)!) : raw))), ...(s.widths ? { widths: s.widths } : {}), ...(s.heights ? { heights: s.heights } : {}), ...(s.page ? { page: s.page } : {}), ...(s.state ? { state: s.state } : {}), ...(s.tabColor ? { tabColor: s.tabColor } : {}), ...(s.freeze ? { freeze: s.freeze } : {}), ...(s.hiddenRows ? { hiddenRows: s.hiddenRows } : {}), ...(s.hiddenCols ? { hiddenCols: s.hiddenCols } : {}), ...(s.outline ? { outline: s.outline } : {}), ...(s.protection ? { protection: s.protection } : {}), ...(s.pictures ? { pictures: s.pictures } : {}), ...(s.styles ? { styles: s.styles } : {}), ...(s.merges ? { merges: s.merges } : {}),
      ...(s.conditional ? { conditional: s.conditional.map((rule) => mapRule(rule, (f) => "=" + fileFormula(f.slice(1)))) } : {}),
      ...(s.validations ? { validations: s.validations.map((rule) => mapRule(rule, (f) => "=" + fileFormula(f.slice(1)))) } : {}),
      ...(s.filter ? { filter: s.filter } : {}),
    }),
  );
  const cell = (si: number, r: number, c: number): XlsxCell | null => {
    const raw = sheets[si]!.rows[r]![c]!;
    if (raw.startsWith("'")) return { text: raw.slice(1) };
    if (!isFormula(raw)) return null;
    const note = calc.note(si, r, c);
    if (note === "syntax") return { text: raw };
    const v = calc.value(si, r, c);
    const formula = fileFormula(raw.slice(1));
    const node = calc.node(raw);
    // Newer functions the editor doesn't know may give arrays to others.
    const array = (node && needsArray(node)) || (note !== null && typeof note === "object" && /_xlfn\./i.test(raw));
    return { formula, ...(array ? { array } : {}), value: isError(v) && (v.error === "#CIRC!" || v.error === "#ERROR!") ? null : v };
  };
  return { sheets, cell, names: book.names?.map((x) => ({ ...x, formula: `=${fileFormula(x.formula.slice(1))}` })) };
}

/** Sheets of shown values for the ODS writer, with the formulas behind them. */
export function odsSheets(book: EditBook, calc: Calculator): { sheets: Sheet[]; names?: DefinedName[]; formula: (sheet: number, row: number, col: number) => { formula: string; array?: boolean } | null } {
  const formula = (si: number, r: number, c: number) => {
    const raw = book.sheets[si]?.cells[r]?.[c] ?? "";
    if (!isFormula(raw)) return null;
    const note = calc.note(si, r, c);
    const node = calc.node(raw);
    if (!node || note === "kept" || foreign(note, /^_XL/i)) return null;
    return { formula: toOdf(raw), ...(needsArray(node) ? { array: true } : {}) };
  };
  return { sheets: ruledSheets(book, calc), formula, names: book.names };
}

/** A book for the XLS writer, and how many formulas, rules for entries and names the format can't hold. */
export function xlsSave(book: EditBook, calc: Calculator) {
  const names = namesForXls(book.names, book.sheets.map((s) => s.name));
  const known = nameSet(names);
  const sheets = ruledSheets(book, calc, true, known);
  const { formula, left } = xlsFormulaCells(book, calc, names);
  const entries = sheets.reduce((n, s) => n + (s.validations?.filter((v) => !validationFitsXls(v, s.name, known)).length ?? 0), 0);
  return { sheets, names, formula, left: { formulas: left, entries, names: (book.names?.length ?? 0) - names.length } };
}

/** The formulas behind the shown values, for the XLS writer (with the names it writes), and how many of the book's the format can't hold. */
export function xlsFormulaCells(book: EditBook, calc: Calculator, names: DefinedName[] = []): { formula: (sheet: number, row: number, col: number) => { node: Node; array?: boolean } | null; left: number } {
  const places = new Set(book.sheets.map((s) => s.name.toLowerCase()));
  const known = nameSet(names) ?? new Set<string>();
  let left = 0;
  const kept = book.sheets.map((s, si) => {
    const out = new Map<string, { node: Node; array?: boolean }>();
    s.cells.slice(0, 65_536).forEach((row, r) =>
      row.slice(0, 256).forEach((raw, c) => {
        const node = isFormula(raw) && calc.note(si, r, c) !== "kept" ? calc.node(raw) : null;
        if (!node) return void (left += isFormula(raw) ? 1 : 0);
        const array = needsArray(node);
        // With the names the file has, and what others stand for in their place.
        const typed = parsed(raw);
        const saved = typed && !usesNames(typed, known) ? typed : node;
        if (xlsTokens(saved, (name) => (places.has(name.toLowerCase()) ? 0 : null), array, undefined, (name) => (known.has(name.toUpperCase()) ? 1 : null))) out.set(`${r},${c}`, { node: saved, ...(array ? { array } : {}) });
        else left++;
      }),
    );
    return out;
  });
  return { formula: (si, r, c) => kept[si]?.get(`${r},${c}`) ?? null, left };
}

/** The defined names of a book in capitals, as parsed formulas have them. */
export const nameSet = (names: DefinedName[] | undefined): ReadonlySet<string> | undefined => (names?.length ? new Set(names.map((x) => x.name.toUpperCase())) : undefined);

/** Whether a formula uses no other names than these. */
const keepsNames = (f: string, kept: ReadonlySet<string> | undefined) => {
  const node = kept ? parsed(f) : null;
  return !!node && !usesNames(node, kept);
};

/** The sheets with their values, as below, and their rules of conditional formatting; `plain` for files saved without names, or with only the `kept` ones (in capitals), which rules for entries keep. */
export function ruledSheets(book: EditBook, calc: Calculator, plain = false, kept?: ReadonlySet<string>): Sheet[] {
  return valueSheets(book, calc).map((s, i) => ({ ...s, ...(book.sheets[i]!.conditional ? { conditional: plain ? book.sheets[i]!.conditional!.map((rule) => mapRule(rule, (f) => calc.plain(f))) : book.sheets[i]!.conditional } : {}), ...(book.sheets[i]!.validations ? { validations: plain ? book.sheets[i]!.validations!.map((rule) => mapRule(rule, (f) => (keepsNames(f, kept) ? f : calc.plain(f)))) : book.sheets[i]!.validations } : {}), ...(book.sheets[i]!.filter ? { filter: book.sheets[i]!.filter } : {}) }));
}

/** Sheets of shown values, for formats that hold values or keep formulas beside them (XLS, CSV). */
export function valueSheets(book: EditBook, calc: Calculator): Sheet[] {
  return book.sheets.map((s, si) => ({
    name: s.name,
    rows: trimmed(s.cells).map((row, r) => row.map((raw, c) => (isFormula(raw) ? calc.display(si, r, c) : raw.startsWith("'") ? raw.slice(1) : raw))),
    ...(s.widths ? { widths: s.widths } : {}),
    ...(s.heights ? { heights: s.heights } : {}),
    ...(s.page ? { page: s.page } : {}), ...(s.state ? { state: s.state } : {}), ...(s.tabColor ? { tabColor: s.tabColor } : {}), ...(s.freeze ? { freeze: s.freeze } : {}),
    ...(s.hiddenRows ? { hiddenRows: s.hiddenRows } : {}),
    ...(s.hiddenCols ? { hiddenCols: s.hiddenCols } : {}), ...(s.outline ? { outline: s.outline } : {}), ...(s.protection ? { protection: s.protection } : {}), ...(s.pictures ? { pictures: s.pictures } : {}),
    ...(s.styles ? { styles: s.styles } : {}),
    ...(s.merges ? { merges: s.merges } : {}),
  }));
}

/**
 * The cells of a box merged into one, as Excel's Merge & Center does: the top-left cell keeps its
 * value and is centred, the others are cleared, and merged ranges it touches become part of it.
 */
export function mergeCells(book: EditBook, sheet: number, box: MergedRange): EditBook {
  const s = book.sheets[sheet]!;
  const m = growToMerges({ top: box.top, left: box.left, bottom: box.bottom, right: box.right }, s.merges);
  if (m.top === m.bottom && m.left === m.right) return book;
  const clear = (grid: string[][] | undefined) =>
    grid?.map((row, r) => {
      if (r < m.top || r > m.bottom) return row;
      let line = row;
      for (let c = m.left; c <= Math.min(m.right, row.length - 1); c++)
        if ((r !== m.top || c !== m.left) && line[c] !== "") {
          if (line === row) line = row.slice();
          line[c] = "";
        }
      return line;
    });
  const next: EditSheet = { ...s, cells: clear(s.cells)!, cached: clear(s.cached), merges: [...(s.merges ?? []).filter((x) => !overlaps(x, m)), m] };
  const merged = { ...book, sheets: book.sheets.map((x, i) => (i === sheet ? next : x)) };
  return setStyles(merged, sheet, m.top, m.left, m.top, m.left, (st) => ({ ...st, align: "center" }));
}

/** The merged ranges a box touches split back into their cells; the same book when there are none. */
export function unmergeCells(book: EditBook, sheet: number, box: MergedRange): EditBook {
  const s = book.sheets[sheet]!;
  const kept = (s.merges ?? []).filter((m) => !overlaps(m, box));
  if (kept.length === (s.merges?.length ?? 0)) return book;
  const next: EditSheet = { ...s };
  if (kept.length) next.merges = kept;
  else delete next.merges;
  return { ...book, sheets: book.sheets.map((x, i) => (i === sheet ? next : x)) };
}

/** The sheet's pictures changed; none left takes them off the sheet. */
export function setPictures(book: EditBook, sheet: number, f: (list: SheetPicture[]) => SheetPicture[]): EditBook {
  const s = book.sheets[sheet];
  if (!s) return book;
  const pictures = f(s.pictures ?? []);
  if (pictures === s.pictures || (!pictures.length && !s.pictures)) return book;
  const next = { ...s, pictures };
  if (!pictures.length) delete (next as EditSheet).pictures;
  return { ...book, sheets: book.sheets.map((x, i) => (i === sheet ? next : x)) };
}
