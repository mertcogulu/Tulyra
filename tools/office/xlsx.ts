/**
 * Read and write Excel workbooks (XLSX, ECMA-376 SpreadsheetML) as tables of
 * text. Reading resolves shared strings, rich text, booleans, errors, cached
 * formula results and dates (built-in and custom date formats, 1900 and 1904
 * date systems). Writing makes a valid workbook with typed numbers, an
 * optional bold, frozen header row and fitted column widths. Own code;
 * fflate builds the ZIP package.
 */
import { chartRange, readXlsxChart, xlsxChartXml } from "./sheet-charts";
import { chartShelf, pictureFiles, pictureShelf, readXlsxPictures, xlsxDrawingXml, type SheetPicture } from "./sheet-pictures";
import { readXlsxProtection, xlsxProtectionXml, type SheetProtection } from "./protection";
import { fromExcelRotation, toExcelRotation } from "./rotation";
import { closedAt, tidyOutline, type Outline } from "./outline";
import { zipSync } from "fflate";
import { ToolError } from "@/lib/validation/errors";
import { extractEntry, listZip, type ZipEntry } from "@/tools/archive/zip-reader";
import { linkLook, ooxmlColor, styleKey, tidyLink, tidyStyle, tidyStyles, withLink, withNotes, tidyNote, type CellStyle, type StyleGrid } from "./cell-style";
import { EDGES, ooxmlBorder, ooxmlBorderXml } from "./cell-border";
import { roundWidth, tidyWidths, widthToPx } from "./col-width";
import { fileRowHeight, heightToPx, roundHeight } from "./row-height";
import { tidyFont } from "./text-font";
import { tidySize } from "./text-size";
import { parseRangeRef, rangeRef, tidyMerges, type MergedRange } from "./merges";
import { BUILTIN_DATE_FORMATS, BUILTIN_FORMATS, isPlainDateCode } from "./num-format";
import { filterXml, readFilter, type SheetFilter } from "./filter";
import { readValidations, validationsXml, type Validation } from "./validation";
import { anchorOf, conditionalXml, mapRule, readConditional, type CondRule } from "./conditional";
import { shiftFormula } from "./sheet/formula";
import { readSheetPage, sheetPageNames, sheetPageXml, type SheetPage } from "./sheet-page";
import { firstShown, tidyStates, type SheetState } from "./tabs";
import { inlineNames, keptNames, type DefinedName } from "./sheet/names";
import { elements, find, localName, parseXml, type XNode } from "./xml";

/** Rows at the top and columns at the left kept in view while the rest scrolls. */
export interface Freeze {
  rows: number;
  cols: number;
}

/** Frozen rows and columns kept in range, or undefined when none is frozen. */
export function tidyFreeze(f: Partial<Freeze> | undefined): Freeze | undefined {
  const rows = Math.max(0, Math.min(1000, Math.floor(Number(f?.rows) || 0)));
  const cols = Math.max(0, Math.min(100, Math.floor(Number(f?.cols) || 0)));
  return rows || cols ? { rows, cols } : undefined;
}

/** Hidden lines as indexes in order, each once and below `max`; undefined when none is hidden. */
export function tidyHidden(list: number[] | undefined, max: number): number[] | undefined {
  if (!list?.length) return undefined;
  const out = [...new Set(list.filter((i) => Number.isInteger(i) && i >= 0 && i < max))].sort((x, y) => x - y);
  return out.length ? out : undefined;
}

export interface Sheet {
  name: string;
  rows: string[][];
  /** With ReadOptions.formulas: each cell's formula ("=SUM(A1:A3)") or "", by row and column; rows may be shorter or missing. */
  formulas?: string[][];
  /**
   * With ReadOptions.widths: column widths in Excel's unit (see col-width.ts), 0 for a column with
   * the default width, none after the last set one. When writing, a set width is used as it is.
   */
  widths?: number[];
  /**
   * With ReadOptions.heights: row heights in points (see row-height.ts), 0 for a row with the
   * default height, none after the last set one. When writing, a set height is stored as set by hand.
   */
  heights?: number[];
  /**
   * With ReadOptions.freeze: the rows at the top and columns at the left kept in view (Excel's
   * frozen panes), none when nothing is frozen. When writing, they are frozen.
   */
  freeze?: Freeze;
  /**
   * With ReadOptions.hidden: the hidden rows and the hidden columns, as indexes in order, none when
   * nothing is hidden. When writing, they are hidden.
   */
  hiddenRows?: number[];
  hiddenCols?: number[];
  /** With ReadOptions.hidden: the grouped rows and columns (see outline.ts). When writing, they are grouped. */
  outline?: Outline;
  /** With ReadOptions.hidden: how the sheet is protected (see protection.ts). When writing, it is protected so. */
  protection?: SheetProtection;
  /** With ReadOptions.pictures: the pictures on the sheet (see sheet-pictures.ts), written in XLSX and ODS files. */
  pictures?: SheetPicture[];
  /**
   * With ReadOptions.styles: each cell's formatting (see cell-style.ts) within the data, by row and
   * column. When writing, cells with a style are stored with it, empty ones too.
   */
  styles?: StyleGrid;
  /** With ReadOptions.merges: merged cell ranges (see merges.ts). When writing, they are stored as they are. */
  merges?: MergedRange[];
  /** With ReadOptions.conditional: conditional formatting (see conditional.ts), in the order it applies. When writing, it is stored. */
  conditional?: CondRule[];
  /** With ReadOptions.validations: what may be entered in cells (see validation.ts). When writing, it is stored. */
  validations?: Validation[];
  /** With ReadOptions.filter: the table with filter buttons (see filter.ts); the rows it hides are among the hidden ones. When writing, it is stored. */
  filter?: SheetFilter;
  /** With ReadOptions.page: how the sheet is printed (see sheet-page.ts). When writing, it is stored. */
  page?: SheetPage;
  /** With ReadOptions.hidden: whether the sheet itself is hidden. When writing, it is. */
  state?: SheetState;
  /** With ReadOptions.styles: the colour of the sheet's tab ("C00000"). When writing, it is stored. */
  tabColor?: string;
}
export interface XlsxBook {
  sheets: Sheet[];
  /** The names kept, with `names`; others are replaced in formulas by what they stand for. */
  names?: DefinedName[];
}

const utf8 = new TextDecoder();
/** Largest number of cells read from one workbook (memory guard). */
export const MAX_CELLS = 5_000_000;

/** How far past the data notes on empty cells are kept. */
export const NOTE_ROWS = 1000;
/** How far past the data empty cells with a format of their own are read, such as the lines of a form. */
export const STYLE_ROWS = 1000;
export const STYLE_COLS = 100;
/** How many rows and, in each, how many columns formats are read for, from the cells that have one. */
export const styledRows = (rows: number, last: number) => Math.max(rows, Math.min(rows + STYLE_ROWS, last + 1));
export const styledCols = (cols: number, end: number) => Math.max(cols, Math.min(cols + STYLE_COLS, end));
export const NOTE_COLS = 100;

function resolve(base: string, target: string) {
  if (target.startsWith("/")) return target.slice(1);
  const parts = base.split("/").slice(0, -1);
  for (const seg of target.split("/")) {
    if (seg === "..") parts.pop();
    else if (seg && seg !== ".") parts.push(seg);
  }
  return parts.join("/");
}

/** "AB12" → zero-based column 27. */
export function columnIndex(ref: string): number {
  let n = 0;
  for (const ch of ref) {
    const c = ch.charCodeAt(0);
    if (c < 65 || c > 90) break;
    n = n * 26 + (c - 64);
  }
  return n - 1;
}

export function columnName(index: number): string {
  let s = "";
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
}

const children = (n: XNode | undefined, name: string) => (n ? elements(n).filter((c) => localName(c.name) === name) : []);
const first = (n: XNode | undefined, name: string) => (n ? elements(n).find((c) => localName(c.name) === name) : undefined);
/** Text of <t> elements, skipping phonetic runs (<rPh>). */
function richText(n: XNode): string {
  let s = "";
  for (const c of n.children) {
    if (typeof c === "string") continue;
    const name = localName(c.name);
    if (name === "t") s += c.children.filter((x) => typeof x === "string").join("");
    else if (name === "r") s += richText(c);
  }
  return s;
}

/** Built-in number formats that show dates or times (ECMA-376 §18.8.30). */
const BUILTIN_DATES = new Set([14, 15, 16, 17, 18, 19, 20, 21, 22, 45, 46, 47]);

/** Whether a custom number format code shows a date or time. */
export function isDateFormat(code: string): boolean {
  // Remove quoted text, escaped characters and [colour]/[condition] sections (but keep [h], [mm], [ss]).
  const plain = code
    .replace(/"[^"]*"/g, "")
    .replace(/\\./g, "")
    .replace(/\[(?![hms]+\])[^\]]*\]/gi, "")
    .split(";")[0]!;
  return /[dmyhs]/i.test(plain) && !/^[#0.,%E+\-\s]*$/i.test(plain);
}

/** Built-in formats that show only a time or a duration. */
const BUILTIN_TIMES = new Set([18, 19, 20, 21, 45, 46, 47]);

/** Whether a date/time format shows only a time or duration (no year, month or day). */
export function isTimeOnlyFormat(code: string): boolean {
  const plain = code
    .replace(/"[^"]*"/g, "")
    .replace(/\\./g, "")
    .replace(/\[([hms]+)\]/gi, "$1")
    .replace(/\[[^\]]*\]/g, "")
    .replace(/am\/pm|a\/p/gi, "")
    .split(";")[0]!
    .toLowerCase();
  const runs = plain.match(/y+|m+|d+|h+|s+/g) ?? [];
  if (runs.some((r) => r[0] === "y" || r[0] === "d")) return false;
  // "m" right after hours or right before seconds is minutes; any other "m" is a month.
  if (runs.some((r, i) => r[0] === "m" && runs[i - 1]?.[0] !== "h" && runs[i + 1]?.[0] !== "s")) return false;
  return runs.some((r) => r[0] === "h" || r[0] === "s");
}

/** Serial days → elapsed "HH:MM:SS" (hours may pass 24). */
export function serialToDuration(serial: number): string {
  const total = Math.round(Math.abs(serial) * 86400);
  return `${serial < 0 ? "-" : ""}${pad(Math.floor(total / 3600))}:${pad(Math.floor((total % 3600) / 60))}:${pad(total % 60)}`;
}

function pad(n: number, w = 2) {
  return String(n).padStart(w, "0");
}

/** Excel serial date → ISO text ("2024-03-01", "2024-03-01 14:30:00" or "14:30:00"). */
export function serialToIso(serial: number, date1904: boolean): string {
  // Excel's day 60 is the non-existent 1900-02-29; days before it are one off.
  const days = date1904 ? serial + 1462 : serial < 60 ? serial + 1 : serial;
  const ms = Math.round((days - 25569) * 86_400_000);
  const d = new Date(ms);
  const time = Math.round((((serial % 1) + 1) % 1) * 86400) % 86400;
  const hh = Math.floor(time / 3600);
  const mm = Math.floor((time % 3600) / 60);
  const ss = time % 60;
  const t = `${pad(hh)}:${pad(mm)}:${pad(ss)}`;
  if (serial >= 0 && serial < 1) return t;
  const date = `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
  return time ? `${date} ${t}` : date;
}

/** Shortest text for a stored number, at Excel's 15 significant digits. */
export function numberText(raw: string): string {
  const n = Number(raw);
  if (!Number.isFinite(n)) return raw;
  const r = Number(n.toPrecision(15));
  // Plain notation for ordinary magnitudes.
  if (Math.abs(r) >= 1e-6 && Math.abs(r) < 1e21) return r.toLocaleString("en-US", { useGrouping: false, maximumSignificantDigits: 15 });
  return String(r);
}

export interface ReadOptions {
  /** Also read conditional formatting (with styles). */
  conditional?: boolean;
  /** Also read the rules for what may be entered in cells. */
  validations?: boolean;
  /** Also read the filter of each sheet (use with `hidden`, for the rows it hides). */
  filter?: boolean;
  /** Show dates as ISO text (default) or as Excel serial numbers. */
  dates?: "iso" | "serial";
  /** Keep defined names in formulas (with `formulas`), and return them. */
  names?: boolean;
  /** Also return each cell's formula (shared formulas expanded to every cell). */
  formulas?: boolean;
  /** Also return the pictures on each sheet (with `widths` and `heights`, placed by them). */
  pictures?: boolean;
  /** Also return the sheets' column widths. */
  widths?: boolean;
  /** Also return the sheets' row heights (the ones set by hand or taller than the editor's rows). */
  heights?: boolean;
  /** Also return the sheets' frozen rows and columns. */
  freeze?: boolean;
  /** Also return the sheets' hidden and grouped rows and columns. */
  hidden?: boolean;
  /** Also return the cells' formatting (bold, italic, underline, strikethrough, colours, alignment). */
  styles?: boolean;
  /** Also return the sheets' merged cells. */
  merges?: boolean;
  /** Also return how the sheets are printed. */
  page?: boolean;
}

/** The workbook's defined names, for `inlineNames`. */
function definedNames(wbRoot: XNode): { texts: Map<string, string>; labels: Map<string, string> } {
  const texts = new Map<string, string>();
  const labels = new Map<string, string>();
  for (const d of children(first(wbRoot, "definedNames"), "definedName")) {
    const name = d.attrs.name ?? "";
    const text = d.children.filter((x) => typeof x === "string").join("").trim();
    if (!name || !text || /^_xlnm\./i.test(name)) continue;
    const key = `${d.attrs.localSheetId ?? ""}|${name.toLowerCase()}`;
    texts.set(key, text);
    // Hidden names and those for macros can't be listed.
    if (!/^(1|true)$/i.test(d.attrs.hidden ?? "") && !/^(1|true)$/i.test(d.attrs.function ?? "")) labels.set(key, name);
    else labels.delete(key);
  }
  return { texts, labels };
}

export function readXlsx(data: Uint8Array, o: ReadOptions = {}): XlsxBook {
  let entries: ZipEntry[];
  try {
    entries = listZip(data, { maxEntries: 50_000 }).entries;
  } catch {
    // Password-protected workbooks are OLE files, not ZIP packages.
    if (data[0] === 0xd0 && data[1] === 0xcf) throw new ToolError("encrypted");
    throw new ToolError("wrong_format");
  }
  const byName = new Map(entries.map((e) => [e.path.toLowerCase(), e]));
  const read = (path: string) => {
    const e = byName.get(path.toLowerCase());
    if (!e || e.dir) return null;
    if (e.encrypted) throw new ToolError("encrypted");
    return extractEntry(data, e);
  };
  const sizeOf = (path: string) => byName.get(path.toLowerCase())?.size ?? 0;
  const xml = (path: string) => {
    const b = read(path);
    return b ? parseXml(utf8.decode(b)) : null;
  };
  const rels = (part: string) => {
    const doc = xml(resolve(part, `_rels/${part.split("/").pop()}.rels`));
    const map = new Map<string, string>();
    for (const r of doc ? children(first(doc, "Relationships") ?? doc, "Relationship") : []) map.set(r.attrs.Id ?? "", resolve(part, r.attrs.Target ?? ""));
    return map;
  };
  const shelf = pictureShelf(read, sizeOf);
  let chartTheme: string[] = [];
  const chartAt = chartShelf(read, sizeOf, (bytes) =>
    readXlsxChart(parseXml(utf8.decode(bytes)), { sheets: new Set(children(first(wbRoot ?? undefined, "sheets"), "sheet").map((s) => (s.attrs.name ?? "").toLowerCase())), theme: chartTheme }),
  );
  const pkgRels = xml("_rels/.rels");
  const wbTarget = children(first(pkgRels ?? undefined, "Relationships"), "Relationship").find((r) => (r.attrs.Type ?? "").endsWith("/officeDocument"))?.attrs.Target;
  const workbookPath = wbTarget ? resolve("", wbTarget) : "xl/workbook.xml";
  const wb = xml(workbookPath);
  const wbRoot = wb && first(wb, "workbook");
  if (!wbRoot) throw new ToolError("wrong_format");
  const date1904 = ["1", "true"].includes(first(wbRoot, "workbookPr")?.attrs.date1904 ?? "");
  const wbRels = rels(workbookPath);

  // Shared strings.
  const strings: string[] = [];
  const sstPath = [...wbRels.entries()].find(([, t]) => /sharedStrings\.xml$/i.test(t))?.[1] ?? "xl/sharedStrings.xml";
  const sst = xml(sstPath);
  for (const si of sst ? children(first(sst, "sst"), "si") : []) strings.push(richText(si));

  // Styles: which cell formats show dates, and which of those only a time or duration.
  const dateStyle: boolean[] = [];
  const timeStyle: boolean[] = [];
  // With o.styles: each cell format's look, one shared object per format.
  const xfStyle: (CellStyle | undefined)[] = [];
  // With o.conditional: the formats conditional formatting uses.
  const dxfs: (CellStyle | undefined)[] = [];
  /** The colours of the same formats for filters. */
  const filterColors: (string | null)[] = [];
  let readColor = (attrs: Record<string, string> | undefined) => ooxmlColor(attrs, []);
  const stylesPath = [...wbRels.entries()].find(([, t]) => /styles\.xml$/i.test(t))?.[1] ?? "xl/styles.xml";
  const styles = xml(stylesPath);
  if (styles) {
    const root = first(styles, "styleSheet");
    const custom = new Map<number, string>();
    for (const f of children(first(root, "numFmts"), "numFmt")) custom.set(Number(f.attrs.numFmtId), f.attrs.formatCode ?? "");
    for (const xf of children(first(root, "cellXfs"), "xf")) {
      const id = Number(xf.attrs.numFmtId ?? 0);
      const isDate = custom.has(id) ? isDateFormat(custom.get(id)!) : BUILTIN_DATES.has(id);
      dateStyle.push(isDate);
      timeStyle.push(isDate && (custom.has(id) ? isTimeOnlyFormat(custom.get(id)!) : BUILTIN_TIMES.has(id)));
    }
    if (o.styles) {
      // Theme colours in the order dk1 lt1 dk2 lt2 accent1–6 hlink folHlink.
      const themePath = [...wbRels.values()].find((t) => /theme\d*\.xml$/i.test(t));
      const themeDoc = themePath ? xml(themePath) : null;
      const scheme = themeDoc ? find(themeDoc, "a:clrScheme") : undefined;
      const theme = (scheme ? elements(scheme) : []).map((c) => {
        const v = elements(c)[0];
        const hex = v?.attrs.lastClr ?? v?.attrs.val ?? "";
        return /^[0-9a-f]{6}$/i.test(hex) ? hex.toUpperCase() : "";
      });
      chartTheme = theme;
      readColor = (attrs) => ooxmlColor(attrs, theme);
      // Sizes and fonts count only where they differ from the workbook's own font (the first one, Normal's).
      const fontNodes = children(first(root, "fonts"), "font");
      const fontSize = (f: XNode | undefined) => tidySize(Number(first(f, "sz")?.attrs.val));
      const fontName = (f: XNode | undefined) => tidyFont(first(f, "name")?.attrs.val);
      const baseSize = fontSize(fontNodes[0]);
      const baseFont = fontName(fontNodes[0]);
      const fonts = fontNodes.map((f): CellStyle => {
        const on = (name: string) => {
          const e = first(f, name);
          return !!e && !["0", "false"].includes(e.attrs.val ?? "");
        };
        const u = first(f, "u");
        const color = ooxmlColor(first(f, "color")?.attrs, theme);
        return {
          bold: on("b") || undefined,
          italic: on("i") || undefined,
          underline: (!!u && u.attrs.val !== "none") || undefined,
          strike: on("strike") || undefined,
          // Black is the automatic colour.
          color: color && color !== "000000" ? color : undefined,
          size: fontSize(f) !== baseSize ? fontSize(f) : undefined,
          font: fontName(f) !== baseFont ? fontName(f) : undefined,
        };
      });
      const readBorder = (bd: XNode | undefined): CellStyle => {
        const edge = (...names: string[]) => {
          for (const name of names) {
            const e = first(bd, name);
            const line = e && ooxmlBorder(e.attrs.style, ooxmlColor(first(e, "color")?.attrs, theme));
            if (line) return line;
          }
          return undefined;
        };
        return { borderTop: edge("top"), borderBottom: edge("bottom"), borderLeft: edge("left", "start"), borderRight: edge("right", "end") };
      };
      const borders = children(first(root, "borders"), "border").map(readBorder);
      if (o.filter)
        for (const d of children(first(root, "dxfs"), "dxf")) {
          // For filters the colour is a cell's fill, also for text colours; the background is often black.
          const p = first(first(d, "fill"), "patternFill");
          const solid = p && (p.attrs.patternType ?? "solid") === "solid";
          filterColors.push((solid && (readColor(first(p, "fgColor")?.attrs) ?? readColor(first(p, "bgColor")?.attrs))) || readColor(first(first(d, "font"), "color")?.attrs) || null);
        }
      if (o.conditional)
        for (const d of children(first(root, "dxfs"), "dxf")) {
          const f = first(d, "font");
          const on = (name: string) => {
            const e = first(f, name);
            return (!!e && !["0", "false", "none"].includes(e.attrs.val ?? "")) || undefined;
          };
          const p = first(first(d, "fill"), "patternFill");
          // A solid fill has its colour as the background here, unlike in cells' own formats.
          const fill = p && (p.attrs.patternType ?? "solid") === "solid" ? (readColor(first(p, "bgColor")?.attrs) ?? readColor(first(p, "fgColor")?.attrs)) : null;
          const code = first(d, "numFmt")?.attrs.formatCode;
          dxfs.push(tidyStyle({ bold: on("b"), italic: on("i"), underline: on("u"), strike: on("strike"), color: readColor(first(f, "color")?.attrs) ?? undefined, fill: fill ?? undefined, ...readBorder(first(d, "border")), numFmt: code && code !== "@" ? code : undefined }));
        }
      const fills = children(first(root, "fills"), "fill").map((f) => {
        const p = first(f, "patternFill");
        return p && p.attrs.patternType === "solid" ? ooxmlColor(first(p, "fgColor")?.attrs, theme) : null;
      });
      children(first(root, "cellXfs"), "xf").forEach((xf, i) => {
        const al = first(xf, "alignment")?.attrs;
        const lock = first(xf, "protection")?.attrs;
        const h = al?.horizontal;
        const align = h === "left" || h === "right" ? h : h === "center" || h === "centerContinuous" ? "center" : undefined;
        const indent = Number(al?.indent) || undefined;
        const valign = al?.vertical === "top" ? "top" : al?.vertical === "center" ? "middle" : undefined;
        const wrap = al?.wrapText === "1" || al?.wrapText === "true" ? true : undefined;
        // Number, date and time formats; none for text (@) or for dates shown as their cells are
        // anyway (year-month-day, as the cells are read).
        const id = Number(xf.attrs.numFmtId ?? 0);
        const own = custom.get(id) ?? (dateStyle[i] ? BUILTIN_DATE_FORMATS[id] : BUILTIN_FORMATS[id]);
        const code = own && own !== "@" && !(dateStyle[i] && isPlainDateCode(own)) ? own : undefined;
        xfStyle.push(tidyStyle({ ...fonts[Number(xf.attrs.fontId ?? 0)], ...borders[Number(xf.attrs.borderId ?? 0)], fill: fills[Number(xf.attrs.fillId ?? 0)] ?? undefined, align, indent, valign, wrap, rotate: fromExcelRotation(Number(al?.textRotation) || 0), unlocked: lock?.locked === "0" || lock?.locked === "false" || undefined, hideFormula: lock?.hidden === "1" || lock?.hidden === "true" || undefined, numFmt: code && code !== "@" ? code : undefined }));
      });
    }
  }

  const defined = o.formulas ? definedNames(wbRoot) : null;
  const kept = defined && o.names ? keptNames(defined.texts, defined.labels, children(first(wbRoot, "sheets"), "sheet").map((s) => s.attrs.name ?? "")) : [];
  const inline = defined ? inlineNames(defined.texts) : null;
  let cells = 0;
  const sheets: Sheet[] = [];
  for (const [sheetIndex, s] of children(first(wbRoot, "sheets"), "sheet").entries()) {
    const rid = s.attrs["r:id"] ?? Object.entries(s.attrs).find(([k]) => k.endsWith(":id"))?.[1] ?? "";
    const path = wbRels.get(rid);
    const doc = path ? xml(path) : null;
    if (!doc) continue; // chartsheets and missing parts
    const data = find(doc, "sheetData") ?? find(doc, "x:sheetData");
    const rows: string[][] = [];
    const formulas: string[][] = [];
    const shared = new Map<string, { text: string; row: number; col: number }>();
    // With o.styles: the format of each cell the file lists, and of formatted rows' other cells.
    const cellXf = new Map<number, number[]>();
    const rowXf = new Map<number, number>();
    let rowCount = 0;
    const heights: number[] = [];
    const hiddenRows: number[] = [];
    const outline: Outline = { rows: [], cols: [] };
    const defaultHeight = Number(find(doc, "sheetFormatPr")?.attrs.defaultRowHeight) || 15;
    for (const row of data ? children(data, "row") : []) {
      const r = row.attrs.r ? Number(row.attrs.r) - 1 : rowCount;
      if (o.hidden && (row.attrs.hidden === "1" || row.attrs.hidden === "true") && r >= 0 && r < 1_048_576) hiddenRows.push(r);
      if (o.hidden && row.attrs.outlineLevel && r >= 0 && r < 1_048_576) outline.rows![r] = Number(row.attrs.outlineLevel);
      if (o.heights && row.attrs.ht && r >= 0 && r < 1_048_576) {
        const h = fileRowHeight(Number(row.attrs.ht), row.attrs.customHeight === "1" || row.attrs.customHeight === "true", defaultHeight);
        if (h) heights[r] = h;
      }
      if (!(r >= 0) || r > 1_048_575) continue;
      rowCount = r + 1;
      const out: string[] = [];
      const fout: string[] = [];
      const xfs: number[] = [];
      if (o.styles && ["1", "true"].includes(row.attrs.customFormat ?? "") && row.attrs.s) rowXf.set(r, Number(row.attrs.s));
      let next = 0;
      for (const c of children(row, "c")) {
        const col = c.attrs.r ? columnIndex(c.attrs.r) : next;
        next = col + 1;
        if (col < 0 || col > 16_383) continue;
        if (o.styles) xfs[col] = Number(c.attrs.s ?? 0);
        const t = c.attrs.t ?? "n";
        const v = first(c, "v");
        const raw = v ? v.children.filter((x) => typeof x === "string").join("") : "";
        let text = "";
        if (t === "s") text = strings[Number(raw)] ?? "";
        else if (t === "inlineStr") text = first(c, "is") ? richText(first(c, "is")!) : "";
        else if (t === "str" || t === "e" || t === "d") text = raw;
        else if (t === "b") text = raw === "1" ? "TRUE" : raw ? "FALSE" : "";
        else if (raw !== "") {
          const style = Number(c.attrs.s ?? 0);
          const v = Number(raw);
          text = dateStyle[style] && o.dates !== "serial" && Number.isFinite(v) ? (timeStyle[style] ? serialToDuration(v) : serialToIso(v, date1904)) : numberText(raw);
        }
        let formula = "";
        const f = o.formulas ? first(c, "f") : undefined;
        // An array formula for several cells can't be kept in one: they keep their values.
        if (f && f.attrs.t !== "dataTable" && !(f.attrs.t === "array" && (f.attrs.ref ?? "").includes(":"))) {
          const body = f.children.filter((x) => typeof x === "string").join("");
          if (body) {
            formula = "=" + body;
            if (f.attrs.t === "shared" && f.attrs.si !== undefined) shared.set(f.attrs.si, { text: formula, row: r, col });
          } else if (f.attrs.t === "shared" && f.attrs.si !== undefined) {
            const master = shared.get(f.attrs.si);
            if (master) formula = shiftFormula(master.text, r - master.row, col - master.col);
          }
        }
        if (formula && inline) formula = inline(formula, sheetIndex, r, col);
        if (text !== "" || formula) {
          while (out.length < col) out.push("");
          out[col] = text;
          if (formula) {
            while (fout.length < col) fout.push("");
            fout[col] = formula;
          }
          if (++cells > MAX_CELLS) throw new ToolError("output_too_large");
        }
      }
      while (rows.length < r) rows.push([]);
      rows[r] = out;
      if (o.styles && xfs.length) cellXf.set(r, xfs);
      if (o.formulas) {
        while (formulas.length < r) formulas.push([]);
        formulas[r] = fout;
      }
    }
    // Drop trailing empty rows and give every row the same width.
    while (rows.length && rows[rows.length - 1]!.every((x) => x === "")) rows.pop();
    const width = rows.reduce((w, row) => Math.max(w, row.length), 0);
    for (const row of rows) while (row.length < width) row.push("");
    const sheet: Sheet = { name: s.attrs.name ?? `Sheet${sheets.length + 1}`, rows };
    if (o.formulas) {
      formulas.length = Math.min(formulas.length, rows.length);
      while (formulas.length < rows.length) formulas.push([]);
      for (const row of formulas) while (row.length < width) row.push("");
      sheet.formulas = formulas;
    }
    if (o.freeze) {
      // Panes split by freezing (Excel's "frozen", or "frozenSplit" for a split that was frozen).
      const pane = children(find(doc, "sheetView"), "pane")[0];
      const freeze = pane && (pane.attrs.state === "frozen" || pane.attrs.state === "frozenSplit") ? tidyFreeze({ rows: Number(pane.attrs.ySplit), cols: Number(pane.attrs.xSplit) }) : undefined;
      if (freeze) sheet.freeze = freeze;
    }
    if (o.page) {
      const own = (key: string) => {
        const name = children(first(wbRoot, "definedNames"), "definedName").find((d) => d.attrs.name === `_xlnm.${key}` && d.attrs.localSheetId === String(sheetIndex));
        return name?.children.filter((x) => typeof x === "string").join("");
      };
      const page = readSheetPage(doc, own("Print_Area"), own("Print_Titles"));
      if (page) sheet.page = page;
    }
    if (o.styles) {
      const tab = readColor(first(find(doc, "sheetPr"), "tabColor")?.attrs);
      if (tab) sheet.tabColor = tab;
    }
    if (o.hidden) {
      if (s.attrs.state === "hidden" || s.attrs.state === "veryHidden") sheet.state = s.attrs.state;
      // Hidden lines are kept a little past the data, as heights and widths are.
      const rowsHidden = tidyHidden(hiddenRows, rows.length + 64);
      if (rowsHidden) sheet.hiddenRows = rowsHidden;
      const cap = Math.max(width, 64);
      const hiddenCols: number[] = [];
      for (const col of children(find(doc, "cols") ?? find(doc, "x:cols"), "col")) {
        const min = Number(col.attrs.min);
        const max = Number(col.attrs.max);
        if (!(min >= 1) || !(max >= min)) continue;
        for (let c = min - 1; c < Math.min(max, cap); c++) {
          if (col.attrs.hidden === "1" || col.attrs.hidden === "true") hiddenCols.push(c);
          if (col.attrs.outlineLevel) outline.cols![c] = Number(col.attrs.outlineLevel);
        }
      }
      const colsHidden = tidyHidden(hiddenCols, cap);
      if (colsHidden) sheet.hiddenCols = colsHidden;
      const sides = first(find(doc, "sheetPr"), "outlinePr")?.attrs;
      const before = (v: string | undefined) => (v === "0" || v === "false" ? (true as const) : undefined);
      const grouped = tidyOutline({ ...outline, above: before(sides?.summaryBelow), left: before(sides?.summaryRight) }, rows.length + 64, cap);
      if (grouped) sheet.outline = grouped;
      const protection = readXlsxProtection(find(doc, "sheetProtection")?.attrs);
      if (protection) sheet.protection = protection;
    }
    if (o.heights) {
      // Heights of empty rows are kept a little past the data.
      const tidy = tidyWidths(heights.slice(0, rows.length + 64));
      if (tidy) sheet.heights = tidy;
    }
    if (o.widths) {
      // Ranges such as min="1" max="16384" are cut a little past the data.
      const cap = Math.max(width, 64);
      const widths: number[] = [];
      for (const col of children(find(doc, "cols") ?? find(doc, "x:cols"), "col")) {
        const w = Number(col.attrs.width);
        const min = Number(col.attrs.min);
        const max = Number(col.attrs.max);
        if (!(w > 0) || !(min >= 1) || !(max >= min)) continue;
        for (let c = min - 1; c < Math.min(max, cap); c++) widths[c] = roundWidth(w);
      }
      const tidy = tidyWidths(widths);
      if (tidy) sheet.widths = tidy;
    }
    if (o.styles && xfStyle.some(Boolean)) {
      // A cell's own format, a little past the data too; within it, else its row's or its column's.
      const colXf: number[] = [];
      for (const col of children(find(doc, "cols") ?? find(doc, "x:cols"), "col")) {
        const min = Number(col.attrs.min);
        const max = Number(col.attrs.max);
        if (!col.attrs.style || !(min >= 1) || !(max >= min)) continue;
        for (let c = min - 1; c < Math.min(max, width); c++) colXf[c] = Number(col.attrs.style);
      }
      let last = -1;
      for (const r of cellXf.keys()) last = Math.max(last, r);
      const grid: StyleGrid = Array.from({ length: styledRows(rows.length, last) }, (_, r) => {
        const own = cellXf.get(r);
        const line: (CellStyle | undefined)[] = [];
        for (let c = 0; c < styledCols(width, own?.length ?? 0); c++) line.push(xfStyle[own?.[c] ?? (r < rows.length && c < width ? (rowXf.get(r) ?? colXf[c] ?? 0) : -1)]);
        return line;
      });
      const tidy = tidyStyles(grid);
      if (tidy) sheet.styles = tidy;
    }
    if (o.styles) {
      // Links: a web or mail address the sheet's relationships hold, or a place in the workbook; kept within the data.
      const targets = new Map<string, string>();
      const relDoc = xml(resolve(path!, `_rels/${path!.split("/").pop()}.rels`));
      for (const rel of relDoc ? children(first(relDoc, "Relationships") ?? relDoc, "Relationship") : []) if (rel.attrs.Id && rel.attrs.Target) targets.set(rel.attrs.Id, rel.attrs.Target);
      const corner = (ref: string) => {
        const m = /^\$?([A-Z]{1,3})\$?(\d{1,7})$/i.exec(ref.trim());
        return m ? { r: Number(m[2]) - 1, c: columnIndex(m[1]!.toUpperCase()) } : null;
      };
      let grid: StyleGrid | null = null;
      for (const h of children(find(doc, "hyperlinks") ?? find(doc, "x:hyperlinks"), "hyperlink")) {
        const id = h.attrs["r:id"] ?? Object.entries(h.attrs).find(([k]) => k.endsWith(":id"))?.[1];
        const where = h.attrs.location;
        const link = tidyLink(id && targets.has(id) ? targets.get(id)! + (where ? `#${where}` : "") : where ? `#${where}` : undefined);
        const [from, to] = (h.attrs.ref ?? "").split(":");
        const a = corner(from ?? "");
        const z = to ? corner(to) : a;
        if (!link || !a || !z) continue;
        grid ??= (sheet.styles ?? []).map((line) => line.slice());
        for (let r = Math.min(a.r, z.r); r <= Math.min(Math.max(a.r, z.r), rows.length - 1); r++) {
          while (grid.length <= r) grid.push([]);
          for (let c = Math.min(a.c, z.c); c <= Math.min(Math.max(a.c, z.c), width - 1); c++) grid[r]![c] = withLink(grid[r]![c], link);
        }
      }
      if (grid) {
        const tidy = tidyStyles(grid);
        if (tidy) sheet.styles = tidy;
        else delete sheet.styles;
      }
      // Notes: the comments part, or a threaded comment's own text (its note only says that Excel is too old for it).
      const notes = new Map<string, string>();
      const partOf = (kind: RegExp) => (relDoc ? children(first(relDoc, "Relationships") ?? relDoc, "Relationship") : []).filter((r) => kind.test(r.attrs.Type ?? "") && r.attrs.Target).map((r) => xml(resolve(path!, r.attrs.Target!)));
      for (const part of partOf(/\/comments$/i)) {
        const list = part && find(part, "commentList");
        for (const c of children(list ?? undefined, "comment")) if (c.attrs.ref) notes.set(c.attrs.ref, richText(first(c, "text") ?? c));
      }
      for (const part of partOf(/\/threadedComment$/i)) {
        const threads = new Map<string, string[]>();
        for (const c of part ? children(first(part, "ThreadedComments"), "threadedComment") : []) {
          const text = first(c, "text")?.children.filter((x) => typeof x === "string").join("");
          if (c.attrs.ref && text) threads.set(c.attrs.ref, [...(threads.get(c.attrs.ref) ?? []), text]);
        }
        for (const [ref, texts] of threads) notes.set(ref, texts.join("\n"));
      }
      // Notes are kept on empty cells too, a little past the data.
      const placed = [...notes].flatMap(([ref, note]) => {
        const at = corner(ref);
        return at && at.r < rows.length + NOTE_ROWS && at.c < width + NOTE_COLS ? [{ row: at.r, col: at.c, note }] : [];
      });
      const noted = withNotes(sheet.styles, placed);
      if (noted) sheet.styles = noted;
    }
    const drawing = o.pictures ? (find(doc, "drawing") ?? find(doc, "x:drawing")) : undefined;
    const drawingId = drawing && Object.entries(drawing.attrs).find(([k]) => /(^|:)id$/.test(k))?.[1];
    const drawingPath = drawingId && rels(path!).get(drawingId);
    const drawingDoc = drawingPath ? xml(drawingPath) : null;
    if (drawingDoc) {
      const targets = rels(drawingPath!);
      const pictures = readXlsxPictures(drawingDoc, (id) => targets.get(id), shelf, (c) => (sheet.widths?.[c] ? widthToPx(sheet.widths[c]!) : 64), (r) => (sheet.heights?.[r] ? heightToPx(sheet.heights[r]!) : 20), chartAt);
      if (pictures) sheet.pictures = pictures;
    }
    if (o.merges) {
      const list = children(find(doc, "mergeCells") ?? find(doc, "x:mergeCells"), "mergeCell").flatMap((m) => parseRangeRef(m.attrs.ref ?? "") ?? []);
      const merges = tidyMerges(list, 1_048_576, 16_384);
      if (merges) sheet.merges = merges;
    }
    if (o.conditional) {
      const root = find(doc, "worksheet") ?? find(doc, "x:worksheet");
      const rules = root && readConditional(root, dxfs, readColor);
      if (rules)
        sheet.conditional = rules.map((rule) => {
          const { row, col } = anchorOf(rule.ranges);
          return inline ? mapRule(rule, (f) => inline(f, sheetIndex, row, col)) : rule;
        });
    }
    if (o.validations) {
      const root = find(doc, "worksheet") ?? find(doc, "x:worksheet");
      const rules = root && readValidations(root, date1904);
      if (rules)
        sheet.validations = rules.map((rule) => {
          const { row, col } = anchorOf(rule.ranges);
          return inline ? mapRule(rule, (f) => inline(f, sheetIndex, row, col)) : rule;
        });
    }
    if (o.filter) {
      const root = find(doc, "worksheet") ?? find(doc, "x:worksheet");
      const filter = root && readFilter(root, filterColors);
      if (filter) sheet.filter = filter;
    }
    sheets.push(sheet);
  }
  if (!sheets.length) throw new ToolError("wrong_format");
  tidyStates(sheets);
  return { sheets, ...(kept.length ? { names: kept } : {}) };
}

/* ---------- writing ---------- */

/** A sheet's notes: their text, and a hidden box beside each cell, as tall as its text needs (Excel shows none without one). */
function notesXml(notes: { r: number; c: number; note: string }[], sheet: number): { comments: string; drawing: string } {
  const list = notes.map(({ r, c, note }) => `<comment ref="${columnName(c)}${r + 1}" authorId="0"><text><r><t xml:space="preserve">${esc(note)}</t></r></text></comment>`);
  const shapes = notes.map(({ r, c, note }, i) => {
    const lines = note.split("\n").reduce((n, line) => n + Math.max(1, Math.ceil(line.length / 24)), 0);
    const tall = Math.min(20, Math.max(4, lines + 1));
    return `<v:shape id="_x0000_s${sheet * 1024 + i + 1}" type="#_x0000_t202" style="position:absolute;visibility:hidden" fillcolor="#ffffe1" o:insetmode="auto"><v:fill color2="#ffffe1"/><v:shadow on="t" color="black" obscured="t"/><v:path o:connecttype="none"/><v:textbox style="mso-direction-alt:auto"><div style="text-align:left"></div></v:textbox><x:ClientData ObjectType="Note"><x:MoveWithCells/><x:SizeWithCells/><x:Anchor>${c + 1}, 15, ${Math.max(0, r - 1)}, 10, ${c + 3}, 15, ${Math.max(0, r - 1) + tall}, 4</x:Anchor><x:AutoFill>False</x:AutoFill><x:Row>${r}</x:Row><x:Column>${c}</x:Column></x:ClientData></v:shape>`;
  });
  return {
    comments: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<comments xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><authors><author></author></authors><commentList>${list.join("")}</commentList></comments>`,
    drawing: `<xml xmlns:v="urn:schemas-microsoft-com:vml" xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:x="urn:schemas-microsoft-com:office:excel"><o:shapelayout v:ext="edit"><o:idmap v:ext="edit" data="${sheet}"/></o:shapelayout><v:shapetype id="_x0000_t202" coordsize="21600,21600" o:spt="202" path="m,l,21600r21600,l21600,xe"><v:stroke joinstyle="miter"/><v:path gradientshapeok="t" o:connecttype="rect"/></v:shapetype>${shapes.join("")}</xml>`,
  };
}

export interface WriteXlsxOptions {
  /** Defined names, with formulas as the file has them. */
  names?: DefinedName[];
  /** Store number-looking cells as numbers (leading zeros and very long digit strings stay text). */
  numbers: boolean;
  /** Bold, frozen first row. */
  header: boolean;
  /** Store ISO dates ("2024-03-01", "2024-03-01 14:30:00") and times ("14:30:00") as date cells. */
  dates?: boolean;
  /** Store TRUE and FALSE as logical cells. */
  booleans?: boolean;
  /**
   * How a particular non-empty cell is stored instead of the default: a formula (text without the
   * "=") with its computed value, or text that stays text even if it looks like a number. Null
   * keeps the default. Workbooks with formulas are recalculated by Excel when opened.
   */
  cell?: (sheet: number, row: number, col: number) => XlsxCell | null;
}

export type XlsxCell = { formula: string; /** An array formula in this cell. */ array?: boolean; value: number | string | boolean | { error: string } | null } | { text: string };

const ISO_DATE_TIME = /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2}))?)?$/;
const ISO_TIME_ONLY = /^(\d{1,3}):(\d{2})(?::(\d{2}))?$/;

/** ISO date/time text → Excel serial and style (2 date, 3 date-time, 4 time); null if not a real date. */
export function isoToSerial(s: string): { serial: number; style: 2 | 3 | 4 } | null {
  const d = ISO_DATE_TIME.exec(s);
  if (d) {
    const [y, mo, day] = [Number(d[1]), Number(d[2]), Number(d[3])];
    const ms = Date.UTC(y, mo - 1, day);
    const dt = new Date(ms);
    if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== day || y < 1900) return null;
    const [h, mi, se] = [Number(d[4] ?? 0), Number(d[5] ?? 0), Number(d[6] ?? 0)];
    if (h > 23 || mi > 59 || se > 59) return null;
    let days = ms / 86_400_000 + 25569;
    // Excel counts the non-existent 1900-02-29 (serial 60).
    if (days < 61) days -= 1;
    return { serial: days + (h * 3600 + mi * 60 + se) / 86400, style: d[4] ? 3 : 2 };
  }
  const t = ISO_TIME_ONLY.exec(s);
  if (t && Number(t[2]) < 60 && Number(t[3] ?? 0) < 60) return { serial: (Number(t[1]) * 3600 + Number(t[2]) * 60 + Number(t[3] ?? 0)) / 86400, style: 4 };
  return null;
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const clean = (s: string) => s.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, "");
const NUMBER = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/;

/** Whether text is stored as a number: plain decimal notation that survives a round trip. */
export function asNumber(s: string): number | null {
  if (!NUMBER.test(s) || s.replace(/[-.]|e.*$/gi, "").length > 15) return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

/** A sheet name Excel accepts: at most 31 characters, none of []:*?/\, unique in the workbook. */
export function sheetName(name: string, used: Set<string>): string {
  let base = clean(name).replace(/[[\]:*?/\\]/g, "_").replace(/^'+|'+$/g, "").trim().slice(0, 31) || "Sheet";
  if (base.toLowerCase() === "history") base = "History_";
  let candidate = base;
  for (let i = 2; used.has(candidate.toLowerCase()); i++) candidate = `${base.slice(0, 31 - String(i).length - 1)}_${i}`;
  used.add(candidate.toLowerCase());
  return candidate;
}

export function writeXlsx(sheets: Sheet[], o: WriteXlsxOptions): Uint8Array {
  // Charts keep a copy of their cells' values, which previews show without working the workbook out; not of very large ranges.
  let copies = 200_000;
  const chartValues = (src: string, kind: "str" | "num"): (string | number)[] | null => {
    const at = chartRange(src);
    const rows = at && sheets.find((s) => s.name.toLowerCase() === at.sheet.toLowerCase())?.rows;
    const size = at ? (at.bottom - at.top + 1) * (at.right - at.left + 1) : 0;
    if (!rows || size > 10_000 || size > copies) return null;
    copies -= size;
    return Array.from({ length: size }, (_, i) => {
      const width = at.right - at.left + 1;
      const value = rows[at.top + Math.floor(i / width)]?.[at.left + (i % width)] ?? "";
      return kind === "str" ? value : ((o.numbers ? asNumber(value) : null) ?? (o.dates ? isoToSerial(value)?.serial : undefined) ?? value);
    });
  };
  const strings: string[] = [];
  const index = new Map<string, number>();
  const sharedIndex = (s: string) => {
    let i = index.get(s);
    if (i === undefined) {
      i = strings.length;
      strings.push(s);
      index.set(s, i);
    }
    return i;
  };
  const used = new Set<string>();
  const names = sheets.map((s) => sheetName(s.name, used));
  let anyFormula = false;

  // Cell formats: the five fixed ones (0 plain, 1 bold header, 2–4 dates and times), then one for
  // each number format and cell style used together, with the fonts and fills they need.
  const fontXml: string[] = [];
  const fontIndex = new Map<string, number>();
  const fillXml: string[] = [];
  const fillIndex = new Map<string, number>();
  const borderXml: string[] = [];
  const borderIndex = new Map<string, number>();
  const xfXml: string[] = [];
  const xfIndex = new Map<string, number>();
  // Number formats: built-in codes by their id, others from 167 on (164–166 are the date formats).
  const builtinId = new Map(Object.entries({ ...BUILTIN_FORMATS, ...BUILTIN_DATE_FORMATS }).map(([id, code]) => [code, Number(id)]));
  const numFmtXml: string[] = [];
  const numFmtIndex = new Map<string, number>();
  const numFmtId = (code: string) => {
    const known = builtinId.get(code) ?? numFmtIndex.get(code);
    if (known !== undefined) return known;
    const id = 167 + numFmtXml.length;
    numFmtIndex.set(code, id);
    numFmtXml.push(`<numFmt numFmtId="${id}" formatCode="${esc(code)}"/>`);
    return id;
  };
  const xfFor = (base: number, style: CellStyle | undefined): number => {
    // A link isn't part of the format: linked cells are drawn blue and underlined, as Excel does.
    const look = linkLook(style);
    if (!look) return base;
    const st: CellStyle = base === 1 ? { ...look, bold: true } : look;
    const key = `${base}|${styleKey(st)}`;
    const known = xfIndex.get(key);
    if (known !== undefined) return known;
    const fontKey = [st.bold, st.italic, st.underline, st.strike, st.color, st.size, st.font].map((x) => x ?? "").join("|");
    let font = fontKey === "||||||" ? 0 : fontKey === "true||||||" ? 1 : fontIndex.get(fontKey);
    if (font === undefined) {
      font = 2 + fontXml.length;
      fontIndex.set(fontKey, font);
      fontXml.push(`<font>${st.bold ? "<b/>" : ""}${st.italic ? "<i/>" : ""}${st.strike ? "<strike/>" : ""}${st.underline ? "<u/>" : ""}<sz val="${st.size ?? 11}"/>${st.color ? `<color rgb="FF${st.color}"/>` : ""}${st.font ? `<name val="${esc(st.font)}"/>` : '<name val="Calibri"/><family val="2"/>'}</font>`);
    }
    let fill = 0;
    if (st.fill) {
      fill = fillIndex.get(st.fill) ?? 2 + fillXml.length;
      if (!fillIndex.has(st.fill)) {
        fillIndex.set(st.fill, fill);
        fillXml.push(`<fill><patternFill patternType="solid"><fgColor rgb="FF${st.fill}"/><bgColor indexed="64"/></patternFill></fill>`);
      }
    }
    const borderKey = EDGES.map((e) => st[e] ?? "").join("|");
    let border = 0;
    if (borderKey !== "|||") {
      border = borderIndex.get(borderKey) ?? 1 + borderXml.length;
      if (!borderIndex.has(borderKey)) {
        borderIndex.set(borderKey, border);
        borderXml.push(`<border>${ooxmlBorderXml("left", st.borderLeft)}${ooxmlBorderXml("right", st.borderRight)}${ooxmlBorderXml("top", st.borderTop)}${ooxmlBorderXml("bottom", st.borderBottom)}<diagonal/></border>`);
      }
    }
    // The style's format, else a date's year-month-day.
    const numFmt = st.numFmt ? numFmtId(st.numFmt) : base >= 2 ? ([0, 0, 164, 165, 166][base] ?? 0) : 0;
    const i = 5 + xfXml.length;
    xfIndex.set(key, i);
    const apply = `${numFmt ? ' applyNumberFormat="1"' : ""}${font ? ' applyFont="1"' : ""}${fill ? ' applyFill="1"' : ""}${border ? ' applyBorder="1"' : ""}`;
    const lock = st.unlocked || st.hideFormula ? `<protection${st.unlocked ? ' locked="0"' : ""}${st.hideFormula ? ' hidden="1"' : ""}/>` : "";
    const alignment = `${st.align ? ` horizontal="${st.align}"` : ""}${st.indent ? ` indent="${st.indent}"` : ""}${st.valign ? ` vertical="${st.valign === "middle" ? "center" : "top"}"` : ""}${st.rotate ? ` textRotation="${toExcelRotation(st.rotate)}"` : ""}${st.wrap ? ' wrapText="1"' : ""}`;
    xfXml.push(`<xf numFmtId="${numFmt}" fontId="${font}" fillId="${fill}" borderId="${border}" xfId="0"${apply}${alignment ? ' applyAlignment="1"' : ""}${lock ? ' applyProtection="1"' : ""}${alignment || lock ? `>${alignment ? `<alignment${alignment}/>` : ""}${lock}</xf>` : "/>"}`);
    return i;
  };
  const dxfXml: string[] = [];
  const dxfIndex = new Map<string, number>();
  /** The number of a format for conditional formatting. */
  const dxfFor = (st: CellStyle) => {
    const key = styleKey(st);
    let i = dxfIndex.get(key);
    if (i === undefined) {
      i = dxfXml.length;
      dxfIndex.set(key, i);
      const font = `${st.bold ? "<b/>" : ""}${st.italic ? "<i/>" : ""}${st.strike ? "<strike/>" : ""}${st.underline ? "<u/>" : ""}${st.color ? `<color rgb="FF${st.color}"/>` : ""}`;
      const edges = (["borderLeft", "borderRight", "borderTop", "borderBottom"] as const).map((e) => (st[e] ? ooxmlBorderXml(e.slice(6).toLowerCase(), st[e]) : "")).join("");
      dxfXml.push(`<dxf>${font && `<font>${font}</font>`}${st.numFmt ? `<numFmt numFmtId="${numFmtId(st.numFmt)}" formatCode="${esc(st.numFmt)}"/>` : ""}${st.fill ? `<fill><patternFill patternType="solid"><bgColor rgb="FF${st.fill}"/></patternFill></fill>` : ""}${edges && `<border>${edges}</border>`}</dxf>`);
    }
    return i;
  };
  /** The number of a format whose fill is a filter's colour, "" for none. */
  const colorDxf = (hex: string) => {
    const key = `filter ${hex}`;
    let i = dxfIndex.get(key);
    if (i === undefined) {
      i = dxfXml.length;
      dxfIndex.set(key, i);
      dxfXml.push(`<dxf><fill><patternFill patternType="${hex ? `solid"><fgColor rgb="FF${hex}"/><bgColor rgb="FF${hex}"/>` : 'none"><fgColor indexed="64"/><bgColor indexed="65"/>'}</patternFill></fill></dxf>`);
    }
    return i;
  };
  const sAttr = (base: number, style: CellStyle | undefined) => {
    const i = xfFor(base, style);
    return i ? ` s="${i}"` : "";
  };

  // Each sheet's relationships to the web and mail addresses its links open; none for a sheet without them.
  const sheetRels: (string | null)[] = [];
  // Each sheet's notes and the boxes Excel draws them in; none for a sheet without them.
  const media = pictureFiles(sheets);
  const drawings: { n: number; xml: string; rels: string }[] = [];
  const charts: string[] = [];
  const sheetNotes: ({ comments: string; drawing: string } | null)[] = [];
  const sheetXml = sheets.map((sheet, sheetIndex) => {
    const widths: number[] = [];
    const rowsXml: string[] = [];
    const styleRows = sheet.styles ?? [];
    const heights = sheet.heights ?? [];
    const hiddenRows = new Set(sheet.hiddenRows ?? []);
    const hiddenCols = new Set(sheet.hiddenCols ?? []);
    const outline = tidyOutline(sheet.outline, 1_048_576, 16_384);
    const [closedRows, closedCols] = [closedAt(outline, "row", hiddenRows), closedAt(outline, "col", hiddenCols)];
    const grouped = (level: number | undefined, closed: boolean) => (level ? ` outlineLevel="${level}"` : "") + (closed ? ' collapsed="1"' : "");
    // A closed group's mark is on the line after it.
    const deepest = (levels: number[] | undefined) => levels?.reduce((a, b) => Math.max(a, b), 0) ?? 0;
    for (let r = 0; r < Math.max(sheet.rows.length, styleRows.length, heights.length, (sheet.hiddenRows?.at(-1) ?? -1) + 1, outline?.rows ? outline.rows.length + 1 : 0); r++) {
      const row = sheet.rows[r] ?? [];
      const rowStyles = styleRows[r] ?? [];
      const cells: string[] = [];
      const put = (c: number) => {
        const st = rowStyles[c];
        const value = clean(row[c] ?? "");
        const ref = `${columnName(c)}${r + 1}`;
        if (value === "") {
          // An empty cell is stored only for its formatting.
          if (st) cells.push(`<c r="${ref}"${sAttr(0, st)}/>`);
          return;
        }
        widths[c] = Math.max(widths[c] ?? 0, Math.min(60, [...value].length));
        const custom = o.cell ? o.cell(sheetIndex, r, c) : null;
        if (custom && "text" in custom) {
          const text = clean(custom.text);
          if (text !== "") cells.push(`<c r="${ref}"${sAttr(0, st)} t="s"><v>${sharedIndex(text)}</v></c>`);
          else if (st) cells.push(`<c r="${ref}"${sAttr(0, st)}/>`);
          return;
        }
        if (custom) {
          anyFormula = true;
          const f = `<f${custom.array ? ` t="array" ref="${ref}"` : ""}>${esc(clean(custom.formula))}</f>`;
          const v = custom.value;
          const sa = sAttr(0, st);
          if (typeof v === "number" && Number.isFinite(v)) cells.push(`<c r="${ref}"${sa}>${f}<v>${v}</v></c>`);
          else if (typeof v === "string") cells.push(`<c r="${ref}"${sa} t="str">${f}<v>${esc(clean(v))}</v></c>`);
          else if (typeof v === "boolean") cells.push(`<c r="${ref}"${sa} t="b">${f}<v>${v ? 1 : 0}</v></c>`);
          else if (v && typeof v === "object" && /^#(DIV\/0!|N\/A|NAME\?|NULL!|NUM!|REF!|VALUE!)$/.test(v.error)) cells.push(`<c r="${ref}"${sa} t="e">${f}<v>${esc(v.error)}</v></c>`);
          else cells.push(`<c r="${ref}"${sa}>${f}</c>`);
          return;
        }
        const header = o.header && r === 0;
        const n = o.numbers && !header ? asNumber(value) : null;
        const date = n === null && o.dates && !header ? isoToSerial(value) : null;
        const style = sAttr(date ? date.style : header ? 1 : 0, st);
        if (n !== null) cells.push(`<c r="${ref}"${style}><v>${n}</v></c>`);
        else if (date) cells.push(`<c r="${ref}"${style}><v>${Number(date.serial.toFixed(10))}</v></c>`);
        else if (o.booleans && !header && (value === "TRUE" || value === "FALSE")) cells.push(`<c r="${ref}"${style} t="b"><v>${value === "TRUE" ? 1 : 0}</v></c>`);
        else cells.push(`<c r="${ref}"${style} t="s"><v>${sharedIndex(value)}</v></c>`);
      };
      for (let c = 0; c < Math.max(row.length, rowStyles.length); c++) put(c);
      const ht = (heights[r] ? ` ht="${roundHeight(heights[r]!)}" customHeight="1"` : "") + (hiddenRows.has(r) ? ' hidden="1"' : "") + grouped(outline?.rows?.[r], closedRows.has(r));
      if (cells.length || ht) rowsXml.push(`<row r="${r + 1}"${ht}>${cells.join("")}</row>`);
    }
    // A width the sheet sets is kept; other columns with text are fitted to it.
    const set = sheet.widths ?? [];
    const colXml: string[] = [];
    for (let i = 0; i < Math.max(widths.length, set.length, (sheet.hiddenCols?.at(-1) ?? -1) + 1, outline?.cols ? outline.cols.length + 1 : 0); i++) {
      const w = set[i] ? roundWidth(set[i]!) : widths[i] !== undefined ? Math.max(8, Math.min(60, widths[i]! + 2)) : 0;
      const group = grouped(outline?.cols?.[i], closedCols.has(i));
      // A hidden column keeps its width for when it is shown again (Excel's default when it has none).
      if (hiddenCols.has(i)) colXml.push(`<col min="${i + 1}" max="${i + 1}" width="${w || 9.140625}"${w ? ' customWidth="1"' : ""} hidden="1"${group}/>`);
      else if (w || group) colXml.push(`<col min="${i + 1}" max="${i + 1}" width="${w || 9.140625}"${w ? ' customWidth="1"' : ""}${group}/>`);
    }
    const sides = outline?.above || outline?.left ? `<outlinePr${outline.above ? ' summaryBelow="0"' : ""}${outline.left ? ' summaryRight="0"' : ""}/>` : "";
    const cols = colXml.length ? `<cols>${colXml.join("")}</cols>` : "";
    // The sheet's frozen panes, else a frozen header row.
    const freeze = sheet.freeze ? tidyFreeze(sheet.freeze) : o.header && sheet.rows.length > 1 ? { rows: 1, cols: 0 } : undefined;
    const views = freeze
      ? `<sheetViews><sheetView workbookViewId="0"><pane${freeze.cols ? ` xSplit="${freeze.cols}"` : ""}${freeze.rows ? ` ySplit="${freeze.rows}"` : ""} topLeftCell="${columnName(freeze.cols)}${freeze.rows + 1}" activePane="${freeze.rows && freeze.cols ? "bottomRight" : freeze.rows ? "bottomLeft" : "topRight"}" state="frozen"/></sheetView></sheetViews>`
      : '<sheetViews><sheetView workbookViewId="0"/></sheetViews>';
    const mergeXml = sheet.merges?.length ? `<mergeCells count="${sheet.merges.length}">${sheet.merges.map((m) => `<mergeCell ref="${rangeRef(m)}"/>`).join("")}</mergeCells>` : "";
    // Links: addresses through the sheet's relationships, places in the workbook by location.
    const linkXml: string[] = [];
    const relXml: string[] = [];
    (sheet.styles ?? []).forEach((line, r) =>
      line?.forEach((st, c) => {
        const link = tidyLink(st?.link);
        if (!link) return;
        const ref = `${columnName(c)}${r + 1}`;
        if (link.startsWith("#")) linkXml.push(`<hyperlink ref="${ref}" location="${esc(link.slice(1))}" display="${esc(link.slice(1))}"/>`);
        else {
          relXml.push(`<Relationship Id="rId${relXml.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="${esc(link)}" TargetMode="External"/>`);
          linkXml.push(`<hyperlink ref="${ref}" r:id="rId${relXml.length}"/>`);
        }
      }),
    );
    const notes: { r: number; c: number; note: string }[] = [];
    (sheet.styles ?? []).forEach((line, r) =>
      line?.forEach((st, c) => {
        const note = tidyNote(st?.note);
        if (note) notes.push({ r, c, note });
      }),
    );
    let drawing = "";
    if (sheet.pictures?.length) {
      const n = sheetIndex + 1;
      relXml.push(`<Relationship Id="rId${relXml.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/drawing" Target="../drawings/drawing${n}.xml"/>`);
      drawing = `<drawing r:id="rId${relXml.length}"/>`;
      const own = [...new Set(sheet.pictures.map((p) => p.chart ?? p.bytes))];
      const files = own.map((x) => (x instanceof Uint8Array ? { type: "image", target: `media/${media.get(x)}` } : { type: "chart", target: `charts/chart${charts.push(xlsxChartXml(x, (s) => esc(clean(s)), { valuesOf: chartValues }))}.xml` }));
      drawings.push({
        n,
        xml: xlsxDrawingXml(sheet.pictures, (p) => `rId${own.indexOf(p.chart ?? p.bytes) + 1}`, (s) => esc(clean(s))),
        rels: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${files.map((f, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${f.type}" Target="../${f.target}"/>`).join("")}</Relationships>`,
      });
    }
    let legacyDrawing = "";
    if (notes.length) {
      const n = sheetIndex + 1;
      const REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
      relXml.push(`<Relationship Id="rId${relXml.length + 1}" Type="${REL}/vmlDrawing" Target="../drawings/vmlDrawing${n}.vml"/>`);
      legacyDrawing = `<legacyDrawing r:id="rId${relXml.length}"/>`;
      relXml.push(`<Relationship Id="rId${relXml.length + 1}" Type="${REL}/comments" Target="../comments${n}.xml"/>`);
      sheetNotes.push(notesXml(notes, n));
    } else sheetNotes.push(null);
    sheetRels.push(relXml.length ? `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${relXml.join("")}</Relationships>` : null);
    const hyperlinks = linkXml.length ? `<hyperlinks>${linkXml.join("")}</hyperlinks>` : "";
    return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">${sheet.filter?.columns.length || sheet.tabColor || sheet.page?.fit || sides ? `<sheetPr${sheet.filter?.columns.length ? ' filterMode="1"' : ""}${sheet.tabColor || sheet.page?.fit || sides ? `>${sheet.tabColor ? `<tabColor rgb="FF${sheet.tabColor}"/>` : ""}${sides}${sheet.page?.fit ? '<pageSetUpPr fitToPage="1"/>' : ""}</sheetPr>` : "/>"}` : ""}${views}<sheetFormatPr defaultRowHeight="15"${outline?.rows ? ` outlineLevelRow="${deepest(outline.rows)}"` : ""}${outline?.cols ? ` outlineLevelCol="${deepest(outline.cols)}"` : ""}/>${cols}<sheetData>${rowsXml.join("")}</sheetData>${sheet.protection ? xlsxProtectionXml(sheet.protection, (s) => esc(clean(s))) : ""}${sheet.filter ? filterXml(sheet.filter, rangeRef, (s) => esc(clean(s)), colorDxf) : ""}${mergeXml}${sheet.conditional ? conditionalXml(sheet.conditional, dxfFor, (s) => esc(clean(s))) : ""}${sheet.validations ? validationsXml(sheet.validations, rangeRef, (s) => esc(clean(s))) : ""}${hyperlinks}${sheet.page ? sheetPageXml(sheet.page, (s) => esc(clean(s))) : ""}${drawing}${legacyDrawing}</worksheet>`;
  });
  // Excel also names each filter's table, and what is printed.
  const definedXml = (o.names ?? []).map((x) => `<definedName name="${esc(x.name)}">${esc(clean(x.formula.slice(1)))}</definedName>`).join("");
  const filterNames = sheets
    .map((s, i) => (s.filter ? `<definedName name="_xlnm._FilterDatabase" localSheetId="${i}" hidden="1">${esc(`'${names[i]!.replace(/'/g, "''")}'!${rangeRef(s.filter.range).replace(/([A-Z]+)(\d+)/g, "$$$1$$$2")}`)}</definedName>` : "") + (s.page ? sheetPageNames(s.page, names[i]!, i, esc) : ""))
    .join("");
  const enc = new TextEncoder();
  const files: Record<string, string> = {
    "[Content_Types].xml": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>${sheetNotes.some(Boolean) ? '<Default Extension="vml" ContentType="application/vnd.openxmlformats-officedocument.vmlDrawing"/>' : ""}${[...new Set([...media.values()].map((name) => name.replace(/^.*\./, "")))].map((ext) => `<Default Extension="${ext}" ContentType="image/${ext}"/>`).join("")}${drawings.map((d) => `<Override PartName="/xl/drawings/drawing${d.n}.xml" ContentType="application/vnd.openxmlformats-officedocument.drawing+xml"/>`).join("")}${charts.map((_, i) => `<Override PartName="/xl/charts/chart${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.drawingml.chart+xml"/>`).join("")}<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>${sheets.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join("")}${sheetNotes.map((x, i) => (x ? `<Override PartName="/xl/comments${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.comments+xml"/>` : "")).join("")}<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/><Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/></Types>`,
    "_rels/.rels": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    "xl/workbook.xml": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><bookViews><workbookView${firstShown(sheets) ? ` activeTab="${firstShown(sheets)}"` : ""}/></bookViews><sheets>${names.map((n, i) => `<sheet name="${esc(n)}" sheetId="${i + 1}"${sheets[i]!.state && sheets.some((s) => !s.state) ? ` state="${sheets[i]!.state}"` : ""} r:id="rId${i + 1}"/>`).join("")}</sheets>${filterNames || definedXml ? `<definedNames>${filterNames}${definedXml}</definedNames>` : ""}${anyFormula ? '<calcPr calcId="191029" fullCalcOnLoad="1"/>' : ""}</workbook>`,
    "xl/_rels/workbook.xml.rels": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join("")}<Relationship Id="rId${sheets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/><Relationship Id="rId${sheets.length + 2}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="sharedStrings.xml"/></Relationships>`,
    "xl/styles.xml": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><numFmts count="${3 + numFmtXml.length}"><numFmt numFmtId="164" formatCode="yyyy\\-mm\\-dd"/><numFmt numFmtId="165" formatCode="yyyy\\-mm\\-dd\\ hh:mm:ss"/><numFmt numFmtId="166" formatCode="[hh]:mm:ss"/>${numFmtXml.join("")}</numFmts><fonts count="${2 + fontXml.length}"><font><sz val="11"/><name val="Calibri"/><family val="2"/></font><font><b/><sz val="11"/><name val="Calibri"/><family val="2"/></font>${fontXml.join("")}</fonts><fills count="${2 + fillXml.length}"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill>${fillXml.join("")}</fills><borders count="${1 + borderXml.length}"><border><left/><right/><top/><bottom/><diagonal/></border>${borderXml.join("")}</borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="${5 + xfXml.length}"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/><xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="165" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="166" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>${xfXml.join("")}</cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>${dxfXml.length ? `<dxfs count="${dxfXml.length}">${dxfXml.join("")}</dxfs>` : ""}</styleSheet>`,
  };
  // Built last: the shared strings are collected while writing the sheets.
  files["xl/sharedStrings.xml"] = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="${strings.length}" uniqueCount="${strings.length}">${strings.map((s) => `<si><t${/^\s|\s$|\n/.test(s) ? ' xml:space="preserve"' : ""}>${esc(s)}</t></si>`).join("")}</sst>`;
  sheetXml.forEach((x, i) => (files[`xl/worksheets/sheet${i + 1}.xml`] = x));
  sheetRels.forEach((x, i) => {
    if (x) files[`xl/worksheets/_rels/sheet${i + 1}.xml.rels`] = x;
  });
  sheetNotes.forEach((x, i) => {
    if (!x) return;
    files[`xl/comments${i + 1}.xml`] = x.comments;
    files[`xl/drawings/vmlDrawing${i + 1}.vml`] = x.drawing;
  });
  charts.forEach((chart, i) => (files[`xl/charts/chart${i + 1}.xml`] = chart));
  for (const d of drawings) {
    files[`xl/drawings/drawing${d.n}.xml`] = d.xml;
    files[`xl/drawings/_rels/drawing${d.n}.xml.rels`] = d.rels;
  }
  const mtime = new Date(2020, 0, 1);
  type Entry = [Uint8Array, { mtime: Date; level?: 0 }];
  const packed = Object.entries(files).map(([k, v]): [string, Entry] => [k, [enc.encode(v), { mtime }]]);
  // Pictures are compressed already.
  const pictures = [...media].map(([bytes, name]): [string, Entry] => [`xl/media/${name}`, [bytes, { mtime, level: 0 }]]);
  return zipSync(Object.fromEntries([...packed, ...pictures]), { level: 6 });
}
