/**
 * Read and write OpenDocument spreadsheets (ODS, ISO/IEC 26300) as sheets of
 * cell text, the model the XLSX reader and writer use: numbers as plain
 * decimals, dates as ISO text ("2024-03-01", "2024-03-01 14:30:00"), times as
 * "14:30:00", booleans as TRUE/FALSE and text as is. Formulas are read as
 * their last calculated values. Own code.
 */
import { chartRange, odfChartXml, readOdfChart } from "./sheet-charts";
import { cellAtPlace, MAX_PICTURES, odfPictureXml, pictureFiles, pictureShelf, readOdfPictures, type SheetPicture } from "./sheet-pictures";
import { odfProtectionXml, readOdfProtection } from "./protection";
import { odfPages, pageLayoutXml, printRangesXml, readOdfPage, runningXml } from "./odf-page";
import { fromOdfAngle } from "./rotation";
import { groupedLines, tidyOutline, type Outline } from "./outline";
import type { SheetPage } from "./sheet-page";
import { firstShown, tidyStates } from "./tabs";
import { inlineNames, keptNames, type DefinedName } from "./sheet/names";
import { fromOdf, odfNameText, odfNameXml } from "./sheet/odf-formula";
import { zipSync } from "fflate";
import { ToolError } from "@/lib/validation/errors";
import { extractEntry, listZip, type ZipEntry } from "@/tools/archive/zip-reader";
import { EDGES, odfBorder, odfBorderValue, type Edge } from "./cell-border";
import { dropLink, styleKey, tidyLink, tidyStyle, tidyStyles, withLink, withNotes, tidyNote, type CellStyle, type StyleGrid } from "./cell-style";
import { lengthToWidth, tidyWidths, widthToLength, widthToPx } from "./col-width";
import { fileRowHeight, heightToLength, lengthToHeight, heightToPx } from "./row-height";
import { ordered, rowMerges, tidyMerges, type MergedRange } from "./merges";
import { cssColor } from "./text-color";
import { anchorOf, mapRule } from "./conditional";
import { filteredRows } from "./filter";
import { odfFilterXml, readOdfFilters } from "./odf-filter";
import { NamedCells, odfValidationXml, readOdfValidations, rowsOfRules, type RowRule } from "./odf-validation";
import { odfConditionalXml, readOdfConditional } from "./odf-conditional";
import { NUMBER_STYLES, odfCode, odfNumberStyles } from "./odf-number";
import { isDateCode, isPlainDateCode } from "./num-format";
import { odfText } from "./odt";
import { tidyFont } from "./text-font";
import { lengthPt } from "./text-size";
import { lengthPoints } from "./page-setup";
import { asNumber, MAX_CELLS, NOTE_COLS, NOTE_ROWS, STYLE_ROWS, styledCols, styledRows, numberText, sheetName, type Sheet, type XlsxBook, type Freeze, tidyFreeze, tidyHidden } from "./xlsx";
import { elements, find, parseXml, textOf, type XNode } from "./xml";

/** One step of indent in points, as LibreOffice's buttons change it. */
const INDENT_PT = 10;

const utf8 = new TextDecoder();
const ODS_MIME = "application/vnd.oasis.opendocument.spreadsheet";
const pad = (n: number) => String(n).padStart(2, "0");

/** "PT14H30M05S" (or "P1DT2H") → "14:30:05" ("26:00:00" past a day). */
export function odfDuration(v: string): string {
  const m = /^-?P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?$/.exec(v.trim());
  if (!m) return v;
  const h = Number(m[1] ?? 0) * 24 + Number(m[2] ?? 0);
  return `${pad(h)}:${pad(Number(m[3] ?? 0))}:${pad(Math.round(Number(m[4] ?? 0)))}`;
}

/** "2024-03-01T14:30:00" → "2024-03-01 14:30:00"; midnight drops the time. */
function odfDate(v: string): string {
  const m = /^(-?\d{4,}-\d{2}-\d{2})(?:T(\d{2}):(\d{2})(?::(\d{2}))?)?/.exec(v.trim());
  if (!m) return v;
  const time = m[2] ? `${m[2]}:${m[3]}:${m[4] ?? "00"}` : "";
  return time && time !== "00:00:00" ? `${m[1]} ${time}` : m[1]!;
}

function cellText(cell: XNode): string {
  // ODF collapses literal white space; text:s, text:tab and text:line-break carry it.
  const para = (n: XNode, top = false): string =>
    n.children
      .map((c, i) => {
        if (typeof c === "string") {
          let t = c.replace(/[ \t\r\n]+/g, " ");
          if (top && i === 0) t = t.replace(/^ /, "");
          if (top && i === n.children.length - 1) t = t.replace(/ $/, "");
          return t;
        }
        if (c.name === "text:s") return " ".repeat(Math.min(1000, Math.max(1, Number(c.attrs["text:c"] ?? "1") || 1)));
        if (c.name === "text:tab") return "\t";
        if (c.name === "text:line-break") return "\n";
        if (c.name === "office:annotation") return "";
        return para(c);
      })
      .join("");
  return elements(cell)
    .filter((p) => p.name === "text:p" || p.name === "text:h")
    .map((p) => para(p, true))
    .join("\n");
}

/** The address of the first link in a cell's text, if any. */
function firstLink(n: XNode): string | undefined {
  for (const c of elements(n)) {
    if (c.name === "text:a") return c.attrs["xlink:href"];
    if (c.name === "office:annotation") continue;
    const deep = firstLink(c);
    if (deep) return deep;
  }
  return undefined;
}

/** Places in the workbook are "#Sheet2.A1" in ODF and "#Sheet2!A1" in CellStyle.link. */
const CELL_AT_END = /\$?[A-Z]{1,3}\$?\d{1,7}(?::\$?[A-Z]{1,3}\$?\d{1,7})?$/i;
const linkFromOdf = (href: string) => (href.startsWith("#") ? href.replace(/\.(?=[^.]*$)/, (dot, i: number) => (CELL_AT_END.test(href.slice(i + 1)) ? "!" : dot)) : href);
const linkToOdf = (link: string) => (link.startsWith("#") ? link.replace(/!(?=[^!]*$)/, ".") : link);

function cellValue(cell: XNode): string {
  const a = cell.attrs;
  switch (a["office:value-type"] ?? a["calcext:value-type"]) {
    case "float":
    case "percentage":
    case "currency":
      return a["office:value"] !== undefined ? numberText(a["office:value"]) : cellText(cell);
    case "date":
      return a["office:date-value"] ? odfDate(a["office:date-value"]) : cellText(cell);
    case "time":
      return a["office:time-value"] ? odfDuration(a["office:time-value"]) : cellText(cell);
    case "boolean":
      return a["office:boolean-value"] === "true" ? "TRUE" : "FALSE";
    default:
      return cellText(cell);
  }
}

/** `formulas`: also return each cell's formula, as it is typed (Sheet.formulas). */
/** `widths`: also return the sheets' column widths (Sheet.widths); `heights`: their row heights (Sheet.heights). */
/** A cell style's look from its OpenDocument properties, over what its parent style gave. */
/** The OpenDocument attribute of each edge's border. */
const ODF_EDGE: Record<Edge, string> = { borderTop: "fo:border-top", borderBottom: "fo:border-bottom", borderLeft: "fo:border-left", borderRight: "fo:border-right" };

/** Font names by their font-face name, and the size and font of cells that set none (left off the cells that have them). */
interface TextBase {
  faces: Map<string, string>;
  size?: number;
  font?: string;
}

/** A text-properties element's size and font, undefined for those it doesn't set. */
function textSizeFont(a: Record<string, string>, faces: Map<string, string>): { size?: number; font?: string } {
  const name = a["style:font-name"];
  return { size: lengthPt(a["fo:font-size"]), font: name !== undefined ? (faces.get(name) ?? tidyFont(name)) : tidyFont(a["fo:font-family"]) };
}

function cellLook(st: XNode, base: CellStyle, numberFormat: (name: string) => string | undefined, text: TextBase = { faces: new Map() }): CellStyle {
  const out: CellStyle = { ...base };
  if (st.attrs["style:data-style-name"] !== undefined) out.numFmt = numberFormat(st.attrs["style:data-style-name"]);
  for (const p of elements(st)) {
    const a = p.attrs;
    if (p.name === "style:text-properties") {
      if (a["fo:font-weight"]) out.bold = /^(bold|[6-9]00)$/.test(a["fo:font-weight"]) || undefined;
      if (a["fo:font-style"]) out.italic = a["fo:font-style"] === "italic" || a["fo:font-style"] === "oblique" || undefined;
      if (a["style:text-underline-style"]) out.underline = a["style:text-underline-style"] !== "none" || undefined;
      if (a["style:text-line-through-style"]) out.strike = a["style:text-line-through-style"] !== "none" || undefined;
      const { size, font } = textSizeFont(a, text.faces);
      if (size !== undefined) out.size = size === text.size ? undefined : size;
      if (font !== undefined) out.font = font === text.font ? undefined : font;
      if (a["style:use-window-font-color"] === "true") out.color = undefined;
      else if (a["fo:color"]) {
        const c = cssColor(a["fo:color"]);
        // Black is the automatic colour.
        out.color = c && c !== "000000" ? c : undefined;
      }
    } else if (p.name === "style:table-cell-properties") {
      if (a["fo:background-color"]) out.fill = cssColor(a["fo:background-color"]) ?? undefined;
      // fo:border for all four edges, then each edge's own.
      const all = odfBorder(a["fo:border"]);
      if (all !== undefined) for (const e of EDGES) out[e] = all ?? undefined;
      for (const e of EDGES) {
        const line = odfBorder(a[ODF_EDGE[e]]);
        if (line !== undefined) out[e] = line ?? undefined;
      }
      if (a["fo:wrap-option"]) out.wrap = a["fo:wrap-option"] === "wrap" || undefined;
      if (a["style:rotation-angle"]) out.rotate = fromOdfAngle(a["style:rotation-angle"]);
      if (a["style:direction"]) out.rotate = a["style:direction"] === "ttb" ? "stacked" : out.rotate === "stacked" ? undefined : out.rotate;
      const guard = a["style:cell-protect"];
      if (guard) {
        out.unlocked = guard === "none" || guard === "formula-hidden" || undefined;
        out.hideFormula = guard.includes("hidden") || undefined;
      }
      const va = a["style:vertical-align"];
      if (va) out.valign = va === "top" ? "top" : va === "middle" ? "middle" : undefined;
    } else if (p.name === "style:paragraph-properties") {
      // The indent is a margin, on whichever side the text is aligned to.
      const margin = lengthPoints(a["fo:margin-left"]);
      if (margin !== undefined) out.indent = Math.round(margin / INDENT_PT);
      const t = a["fo:text-align"];
      if (t) out.align = t === "start" || t === "left" ? "left" : t === "center" ? "center" : t === "end" || t === "right" ? "right" : undefined;
    }
  }
  // Alignment counts only when it is fixed, not when it follows the value's type.
  const cellProps = elements(st).find((p) => p.name === "style:table-cell-properties");
  if (cellProps?.attrs["style:text-align-source"] === "value-type") out.align = undefined;
  return out;
}

export function readOds(data: Uint8Array, o: { widths?: boolean; heights?: boolean; freeze?: boolean; hidden?: boolean; styles?: boolean; merges?: boolean; formulas?: boolean; /** Conditional formatting, with styles. */ conditional?: boolean; /** Rules for what may be entered in cells. */ validations?: boolean; /** Filters, with hidden. */ filter?: boolean; /** Defined names, with formulas. */ names?: boolean; /** How the sheets are printed. */ pictures?: boolean; page?: boolean } = {}): XlsxBook {
  let entries: ZipEntry[];
  try {
    entries = listZip(data, { maxEntries: 50_000 }).entries;
  } catch {
    throw new ToolError("wrong_format");
  }
  const byName = new Map(entries.map((e) => [e.path, e]));
  const read = (path: string) => {
    const e = byName.get(path);
    if (!e || e.dir) return null;
    if (e.encrypted) throw new ToolError("encrypted");
    return extractEntry(data, e);
  };
  const manifest = read("META-INF/manifest.xml");
  if (manifest && /encryption-data/.test(utf8.decode(manifest))) throw new ToolError("encrypted");
  const mime = read("mimetype");
  if (mime && !utf8.decode(mime).trim().startsWith(ODS_MIME)) throw new ToolError("wrong_format");
  const content = read("content.xml");
  const root = content ? parseXml(utf8.decode(content)) : null;
  const book = root && find(root, "office:spreadsheet");
  if (!book) throw new ToolError("wrong_format");

  // With o.freeze: frozen rows and columns by table name, from the first view in settings.xml (split
  // mode 2 is frozen; the split positions count the frozen columns and rows).
  const frozen = new Map<string, Freeze>();
  const settingsFile = o.freeze ? read("settings.xml") : null;
  const indexed = settingsFile ? find(parseXml(utf8.decode(settingsFile)), "config:config-item-map-indexed") : undefined;
  const views = indexed ? elements(indexed)[0] : undefined;
  const tablesMap = views && elements(views).find((x) => x.name === "config:config-item-map-named" && x.attrs["config:name"] === "Tables");
  for (const entry of tablesMap ? elements(tablesMap) : []) {
    const item = (name: string) => {
      const x = elements(entry).find((c) => c.attrs["config:name"] === name);
      return x ? Number(textOf(x)) : 0;
    };
    const freeze = tidyFreeze({ rows: item("VerticalSplitMode") === 2 ? item("VerticalSplitPosition") : 0, cols: item("HorizontalSplitMode") === 2 ? item("HorizontalSplitPosition") : 0 });
    if (freeze) frozen.set(entry.attrs["config:name"] ?? "", freeze);
  }

  // With o.styles: cell styles by name, from content.xml's automatic styles and styles.xml's named
  // ones, each over its parent's.
  const cellStyles = new Map<string, XNode>();
  const byDisplayName = new Map<string, string>();
  const numberStyles = new Map<string, XNode>();
  const text: TextBase = { faces: new Map() };
  if (o.styles) {
    const stylesFile = read("styles.xml");
    const stylesRoot = stylesFile ? parseXml(utf8.decode(stylesFile)) : undefined;
    const named = stylesRoot ? find(stylesRoot, "office:styles") : undefined;
    // Font faces by name, then the size and font cells have by default (the default style's, under
    // the Default style's).
    for (const decls of [stylesRoot && find(stylesRoot, "office:font-face-decls"), find(root, "office:font-face-decls")])
      for (const face of decls ? elements(decls) : []) {
        const family = tidyFont(face.attrs["svg:font-family"]);
        if (face.attrs["style:name"] && family) text.faces.set(face.attrs["style:name"], family);
      }
    for (const st of named ? elements(named) : [])
      if ((st.name === "style:default-style" && st.attrs["style:family"] === "table-cell") || (st.name === "style:style" && st.attrs["style:name"] === "Default" && st.attrs["style:family"] === "table-cell")) {
        const props = elements(st).find((p) => p.name === "style:text-properties");
        const own = props ? textSizeFont(props.attrs, text.faces) : {};
        if (own.size !== undefined) text.size = own.size;
        if (own.font !== undefined) text.font = own.font;
      }
    for (const group of [named, find(root, "office:automatic-styles")])
      for (const st of group ? elements(group) : []) {
        if (st.name === "style:style" && st.attrs["style:family"] === "table-cell") {
          cellStyles.set(st.attrs["style:name"] ?? "", st);
          if (st.attrs["style:display-name"]) byDisplayName.set(st.attrs["style:display-name"], st.attrs["style:name"] ?? "");
        }
        else if (NUMBER_STYLES.has(st.name)) numberStyles.set(st.attrs["style:name"] ?? "", st);
      }
  }
  // Dates in year-month-day need no format: that is how their cells are read.
  const numberFormat = (name: string) => {
    const code = odfCode(name, numberStyles);
    return code && !(isDateCode(code) && isPlainDateCode(code)) ? code : undefined;
  };
  const looks = new Map<string, CellStyle | undefined>();
  const lookOf = (name: string | undefined, depth = 0): CellStyle | undefined => {
    if (!name || depth > 20) return undefined;
    if (looks.has(name)) return looks.get(name);
    const st = cellStyles.get(name);
    const look = st ? tidyStyle(cellLook(st, lookOf(st.attrs["style:parent-style-name"], depth + 1) ?? {}, numberFormat, text)) : undefined;
    looks.set(name, look);
    return look;
  };

  let cells = 0;
  const sheets: Sheet[] = [];
  // Column styles: their names and widths.
  const columnWidths = new Map<string, number>();
  if (o.widths) {
    const styles = find(root, "office:automatic-styles");
    for (const st of styles ? elements(styles) : []) {
      if (st.name !== "style:style" || st.attrs["style:family"] !== "table-column") continue;
      const props = elements(st).find((c) => c.name === "style:table-column-properties");
      const w = lengthToWidth(props?.attrs["style:column-width"]);
      if (w) columnWidths.set(st.attrs["style:name"] ?? "", w);
    }
  }
  // Row styles: their heights, kept as row-height.ts says (LibreOffice's default row is 0.178in).
  const rowHeights = new Map<string, number>();
  if (o.heights) {
    const styles = find(root, "office:automatic-styles");
    for (const st of styles ? elements(styles) : []) {
      if (st.name !== "style:style" || st.attrs["style:family"] !== "table-row") continue;
      const props = elements(st).find((c) => c.name === "style:table-row-properties");
      const h = lengthToHeight(props?.attrs["style:row-height"]);
      const kept = h ? fileRowHeight(h, props?.attrs["style:use-optimal-row-height"] === "false", 12.8) : undefined;
      if (kept) rowHeights.set(st.attrs["style:name"] ?? "", kept);
    }
  }
  // With o.formulas: defined names by the number of their sheet, for the whole workbook without one.
  const names = new Map<string, string>();
  const labels = new Map<string, string>();
  const addNames = (parent: XNode, scope: string) => {
    const list = o.formulas ? elements(parent).find((x) => x.name === "table:named-expressions") : undefined;
    for (const x of list ? elements(list) : []) {
      const a = x.attrs;
      const text = odfNameText(a["table:cell-range-address"], a["table:expression"], a["table:base-cell-address"]);
      if (!a["table:name"] || !text) continue;
      names.set(`${scope}|${a["table:name"].toLowerCase()}`, text);
      labels.set(`${scope}|${a["table:name"].toLowerCase()}`, a["table:name"]);
    }
  };
  addNames(book, "");
  elements(book)
    .filter((x) => x.name === "table:table")
    .forEach((t, i) => addNames(t, String(i)));
  const kept = o.names ? keptNames(names, labels, elements(book).filter((x) => x.name === "table:table").map((x) => x.attrs["table:name"] ?? "")) : [];
  const inline = inlineNames(names);
  // The properties of each sheet's style: whether it is shown, and its tab's colour.
  const tabs = new Map<string, Record<string, string>>();
  const auto = o.hidden || o.styles || o.page ? find(root, "office:automatic-styles") : undefined;
  for (const st of auto ? elements(auto) : [])
    if (st.name === "style:style" && st.attrs["style:family"] === "table") tabs.set(st.attrs["style:name"] ?? "", elements(st).find((p) => p.name === "style:table-properties")?.attrs ?? {});
  // The page style each table style names.
  const masterOf = new Map<string, string>();
  for (const st of o.page && auto ? elements(auto) : []) if (st.name === "style:style" && st.attrs["style:family"] === "table" && st.attrs["style:master-page-name"]) masterOf.set(st.attrs["style:name"] ?? "", st.attrs["style:master-page-name"]);
  const pageFile = o.page ? read("styles.xml") : null;
  const pages = pageFile ? odfPages(parseXml(utf8.decode(pageFile))) : new Map<string, SheetPage>();
  const filters = o.filter ? readOdfFilters(book) : null;
  const shelf = pictureShelf(read);
  const tableNames = new Set(elements(book).flatMap((t) => (t.name === "table:table" ? [(t.attrs["table:name"] ?? "").toLowerCase()] : [])));
  /** The chart of an embedded object, when it is one that can be shown. */
  const chartAt = (path: string) => {
    let bytes: Uint8Array | null = null;
    try {
      bytes = read(`${path}/content.xml`);
    } catch {
      // A damaged object doesn't keep the rest of the file from opening.
    }
    return bytes && readOdfChart(parseXml(utf8.decode(bytes)), tableNames);
  };
  for (const table of elements(book)) {
    if (table.name !== "table:table") continue;
    const formulas: { row: number; col: number; formula: string }[] = [];
    const rows: string[][] = [];
    // With o.heights: rows with a height, as [first row, count, height].
    const heightRuns: [number, number, number][] = [];
    // With o.hidden: hidden rows (collapsed, or filtered out), as [first row, count].
    const hiddenRuns: [number, number][] = [];
    // With o.hidden: grouped rows, as [first row, count, level].
    const levelRuns: [number, number, number][] = [];
    let emptyRows = 0;
    // With o.styles: the cells that name their style, as [first column, count, style] for rows from `at`.
    const named: { at: number; repeat: number; runs: [number, number, string][] }[] = [];
    // With o.merges: cells spanning others (the cells they cover are table:covered-table-cell).
    const mergeList: MergedRange[] = [];
    // With o.styles: cells whose text links somewhere, as [row, column, rows, columns, link].
    const linkRuns: [number, number, number, number, string][] = [];
    const notes: { row: number; col: number; note: string }[] = [];
    const pictures: SheetPicture[] = [];
    const entryCells = new NamedCells();
    const addRow = (row: XNode, level: number, closed: boolean) => {
      const repeatRows = Math.max(1, Number(row.attrs["table:number-rows-repeated"] ?? "1") || 1);
      const at = rows.length + emptyRows;
      const height = rowHeights.get(row.attrs["table:style-name"] ?? "");
      if (height) heightRuns.push([at, repeatRows, height]);
      const shown = row.attrs["table:visibility"];
      if (o.hidden && level) levelRuns.push([at, repeatRows, level]);
      if (o.hidden && (closed || shown === "collapse" || shown === "filter")) hiddenRuns.push([at, repeatRows]);
      const runs: [number, number, string][] = [];
      let col = 0;
      const values: string[] = [];
      let emptyCells = 0;
      for (const c of elements(row)) {
        if (c.name !== "table:table-cell" && c.name !== "table:covered-table-cell") continue;
        const repeat = Math.max(1, Number(c.attrs["table:number-columns-repeated"] ?? "1") || 1);
        if (o.styles && c.attrs["table:style-name"] && col < 16_384) runs.push([col, repeat, c.attrs["table:style-name"]]);
        if (o.styles && c.name === "table:table-cell" && col < 16_384) {
          const href = firstLink(c);
          const link = href ? tidyLink(linkFromOdf(href)) : undefined;
          if (link) linkRuns.push([at, col, repeatRows, repeat, link]);
          const annotation = elements(c).find((x) => x.name === "office:annotation");
          if (annotation) notes.push({ row: at, col, note: cellText(annotation) });
        }
        if (o.pictures && col < 16_384 && pictures.length < MAX_PICTURES) pictures.push(...readOdfPictures(c, shelf, (dx, dy) => ({ row: at, col, dx, dy }), chartAt));
        const entry = c.attrs["table:content-validation-name"];
        if (o.validations && entry) entryCells.add(entry, at, repeatRows, col, repeat);
        if (o.merges && c.name === "table:table-cell") {
          const across = Number(c.attrs["table:number-columns-spanned"] ?? "1") || 1;
          const down = Number(c.attrs["table:number-rows-spanned"] ?? "1") || 1;
          const m = across > 1 || down > 1 ? ordered(at, col, at + down - 1, col + across - 1) : null;
          if (m) mergeList.push(m);
        }
        // An array formula for several cells can't be kept in one: they keep their values.
        const several = Number(c.attrs["table:number-matrix-columns-spanned"] ?? "1") > 1 || Number(c.attrs["table:number-matrix-rows-spanned"] ?? "1") > 1;
        const formula = o.formulas && c.name === "table:table-cell" && !several && col < 16_384 ? c.attrs["table:formula"] : undefined;
        if (formula) formulas.push({ row: at, col, formula: fromOdf(formula) });
        col += repeat;
        const v = c.name === "table:covered-table-cell" ? "" : cellValue(c);
        if (v === "" && !formula) {
          emptyCells += repeat;
          continue;
        }
        // Empty cells count only when something follows them.
        for (; emptyCells > 0; emptyCells--) values.push("");
        for (let k = 0; k < Math.min(repeat, 16_384); k++) values.push(v);
        if (values.length > 16_384) throw new ToolError("too_many_entries");
      }
      if (runs.length) named.push({ at, repeat: repeatRows, runs });
      if (!values.length) {
        emptyRows += repeatRows;
        return;
      }
      for (let r = 0; r < Math.min(repeatRows, 1_048_576); r++) {
        for (; emptyRows > 0; emptyRows--) rows.push([]);
        rows.push(r ? [...values] : values);
        cells += values.length;
        if (cells > MAX_CELLS || rows.length > 1_048_576) throw new ToolError("too_many_entries");
      }
    };
    const walk = (x: XNode, level = 0, closed = false) => {
      for (const c of elements(x)) {
        if (c.name === "table:table-row") addRow(c, level, closed);
        else if (c.name === "table:table-row-group") walk(c, level + 1, closed || c.attrs["table:display"] === "false");
        else if (c.name === "table:table-header-rows" || c.name === "table:table-rows") walk(c, level, closed);
      }
    };
    walk(table);
    const width = rows.reduce((w, r) => Math.max(w, r.length), 0);
    for (const r of rows) while (r.length < width) r.push("");
    const sheet: Sheet = { name: table.attrs["table:name"] ?? `Sheet${sheets.length + 1}`, rows };
    if (o.formulas) {
      const grid = rows.map((row) => row.map(() => ""));
      for (const f of formulas) if (grid[f.row]) grid[f.row]![f.col] = inline ? inline(f.formula, sheets.length, f.row, f.col) : f.formula;
      sheet.formulas = grid;
    }
    if (o.conditional) {
      const rules = readOdfConditional(table, (name) => {
        const own = byDisplayName.get(name) ?? name;
        const look = lookOf(own);
        // Black is a colour of its own here: it may go over a cell's.
        const props = cellStyles.get(own) && elements(cellStyles.get(own)!).find((p) => p.name === "style:text-properties");
        return props && cssColor(props.attrs["fo:color"] ?? "") === "000000" ? { ...look, color: "000000" } : look;
      });
      if (rules)
        sheet.conditional = rules.map((rule) => {
          const { row, col } = anchorOf(rule.ranges);
          return inline ? mapRule(rule, (f) => inline(f, sheets.length, row, col)) : rule;
        });
    }
    if (o.validations) {
      const rules = readOdfValidations(book, entryCells);
      if (rules)
        sheet.validations = rules.map((rule) => {
          const { row, col } = anchorOf(rule.ranges);
          return inline ? mapRule(rule, (f) => inline(f, sheets.length, row, col)) : rule;
        });
    }
    if (o.page) {
      const page = readOdfPage(table, pages.get(masterOf.get(table.attrs["table:style-name"] ?? "") ?? ""));
      if (page) sheet.page = page;
    }
    const filter = filters?.get(sheet.name);
    if (filter) sheet.filter = filter;
    const freeze = frozen.get(sheet.name);
    if (freeze) sheet.freeze = freeze;
    if (o.merges) {
      const merges = tidyMerges(mergeList, 1_048_576, 16_384);
      if (merges) sheet.merges = merges;
    }
    if (o.hidden) {
      // Hidden lines are kept a little past the data, as heights and widths are.
      const rowCap = rows.length + 64;
      const hiddenRows: number[] = [];
      for (const [at, repeat] of hiddenRuns) for (let r = at; r < Math.min(at + repeat, rowCap); r++) hiddenRows.push(r);
      const rowsHidden = tidyHidden(hiddenRows, rowCap);
      if (rowsHidden) sheet.hiddenRows = rowsHidden;
      const colCap = Math.max(width, 64);
      const hiddenCols: number[] = [];
      let col = 0;
      const outline: Outline = { rows: [], cols: [] };
      for (const [at, repeat, level] of levelRuns) for (let r = at; r < Math.min(at + repeat, rowCap); r++) outline.rows![r] = level;
      const columns = (x: XNode, level = 0, closed = false) => {
        for (const c of elements(x)) {
          if (c.name === "table:table-column") {
            const repeat = Math.max(1, Number(c.attrs["table:number-columns-repeated"] ?? "1") || 1);
            const shown = c.attrs["table:visibility"];
            for (let k = col; k < Math.min(col + repeat, colCap); k++) {
              if (closed || shown === "collapse" || shown === "filter") hiddenCols.push(k);
              if (level) outline.cols![k] = level;
            }
            col += repeat;
          } else if (c.name === "table:table-column-group") columns(c, level + 1, closed || c.attrs["table:display"] === "false");
          else if (c.name === "table:table-header-columns" || c.name === "table:table-columns") columns(c, level, closed);
        }
      };
      columns(table);
      const colsHidden = tidyHidden(hiddenCols, colCap);
      if (colsHidden) sheet.hiddenCols = colsHidden;
      const protection = readOdfProtection(table.attrs);
      if (protection) sheet.protection = protection;
      const grouped = tidyOutline(outline, rowCap, colCap);
      if (grouped) sheet.outline = grouped;
    }
    if (o.heights) {
      // Repeated rows (often to the sheet's edge) are cut a little past the data.
      const cap = rows.length + 64;
      const heights: number[] = [];
      for (const [at, repeat, h] of heightRuns) for (let r = at; r < Math.min(at + repeat, cap); r++) heights[r] = h;
      const tidy = tidyWidths(heights);
      if (tidy) sheet.heights = tidy;
    }
    if (o.widths) {
      // Repeated columns (often a thousand to the sheet's edge) are cut a little past the data.
      const cap = Math.max(width, 64);
      const widths: number[] = [];
      const columns = (x: XNode) => {
        for (const c of elements(x)) {
          if (c.name === "table:table-column") {
            const repeat = Math.max(1, Number(c.attrs["table:number-columns-repeated"] ?? "1") || 1);
            const w = columnWidths.get(c.attrs["table:style-name"] ?? "") ?? 0;
            for (let k = 0; k < repeat && widths.length < cap; k++) widths.push(w);
          } else if (c.name === "table:table-column-group" || c.name === "table:table-header-columns" || c.name === "table:table-columns") columns(c);
        }
      };
      columns(table);
      const tidy = tidyWidths(widths);
      if (tidy) sheet.widths = tidy;
    }
    if (o.styles && cellStyles.size) {
      // A cell's own style, a little past the data too; within it, else its column's default cell style.
      const colDefault: (string | undefined)[] = [];
      const columns = (x: XNode) => {
        for (const c of elements(x)) {
          if (c.name === "table:table-column") {
            const repeat = Math.max(1, Number(c.attrs["table:number-columns-repeated"] ?? "1") || 1);
            for (let k = 0; k < repeat && colDefault.length < width; k++) colDefault.push(c.attrs["table:default-cell-style-name"]);
          } else if (c.name === "table:table-column-group" || c.name === "table:table-header-columns" || c.name === "table:table-columns") columns(c);
        }
      };
      columns(table);
      const own: ([number, number, string][] | undefined)[] = [];
      for (const n of named) for (let r = n.at; r < Math.min(n.at + n.repeat, rows.length + STYLE_ROWS); r++) own[r] = n.runs;
      const grid: StyleGrid = Array.from({ length: styledRows(rows.length, own.length - 1) }, (_, r) => {
        const names = r < rows.length ? colDefault.slice() : [];
        const cols = styledCols(width, (own[r] ?? []).reduce((n, [start, count]) => Math.max(n, start + count), 0));
        for (const [start, count, name] of own[r] ?? []) for (let c = start; c < Math.min(start + count, cols); c++) names[c] = name;
        const line: (CellStyle | undefined)[] = [];
        for (let c = 0; c < cols; c++) line.push(lookOf(names[c]));
        return line;
      });
      const tidy = tidyStyles(grid);
      if (tidy) sheet.styles = tidy;
    }
    if (o.pictures) {
      // Those that stand on the sheet and not in a cell are placed by the sizes of its columns and rows.
      for (const x of elements(table))
        if (x.name === "table:shapes") pictures.push(...readOdfPictures(x, shelf, (left, top) => cellAtPlace(left, top, (c) => (sheet.widths?.[c] ? widthToPx(sheet.widths[c]!) : 85), (r) => (sheet.heights?.[r] ? heightToPx(sheet.heights[r]!) : 17)), chartAt));
      if (pictures.length) sheet.pictures = pictures;
    }
    if (o.hidden && tabs.get(table.attrs["table:style-name"] ?? "")?.["table:display"] === "false") sheet.state = "hidden";
    if (o.styles) {
      const at = tabs.get(table.attrs["table:style-name"] ?? "");
      const tab = /^#([\da-f]{6})$/i.exec(at?.["table:tab-color"] ?? at?.["tableooo:tab-color"] ?? "");
      if (tab) sheet.tabColor = tab[1]!.toUpperCase();
    }
    if (linkRuns.length) {
      // Links are kept within the data.
      const grid = (sheet.styles ?? []).map((line) => line.slice());
      for (const [r0, c0, down, across, link] of linkRuns)
        for (let r = r0; r < Math.min(r0 + down, rows.length); r++) {
          while (grid.length <= r) grid.push([]);
          for (let c = c0; c < Math.min(c0 + across, width); c++) grid[r]![c] = withLink(grid[r]![c], link);
        }
      const tidy = tidyStyles(grid);
      if (tidy) sheet.styles = tidy;
    }
    // Notes are kept on empty cells too, a little past the data.
    const noted = withNotes(sheet.styles, notes.filter((n) => n.row < rows.length + NOTE_ROWS && n.col < width + NOTE_COLS));
    if (noted) sheet.styles = noted;
    sheets.push(sheet);
  }
  if (!sheets.length) throw new ToolError("wrong_format");
  tidyStates(sheets);
  return { sheets, ...(kept.length ? { names: kept } : {}) };
}

// ---------------------------------------------------------------- writer

export interface WriteOdsOptions {
  /** Defined names, with formulas as typed. */
  names?: DefinedName[];
  /** Store numbers, ISO dates and times, and TRUE/FALSE with their types. */
  types: boolean;
  /** Bold first row (always text). */
  header: boolean;
  /** The formula of a cell whose value the sheet holds, as the file writes it (toOdf), and whether it is an array formula. */
  formula?: (sheet: number, row: number, col: number) => { formula: string; array?: boolean } | null;
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
export const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2}))?)?$/;
export const ISO_TIME = /^(\d{1,3}):(\d{2})(?::(\d{2}))?$/;

/** Whether ISO text names a real calendar date (and time). */
export function validDate(m: RegExpExecArray): boolean {
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const dt = new Date(Date.UTC(y, mo - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === mo - 1 && dt.getUTCDate() === d && (m[4] === undefined || (Number(m[4]) < 24 && Number(m[5]) < 60 && Number(m[6] ?? 0) < 60));
}

export function writeOds(sheets: Sheet[], o: WriteOdsOptions): Uint8Array {
  const used = new Set<string>();
  const enc = new TextEncoder();
  /** Column styles by width (an OpenDocument length). */
  const rowStyles = new Map<string, string>();
  const rowStyle = (length: string) => {
    let name = rowStyles.get(length);
    if (!name) {
      name = `ro${rowStyles.size + 1}`;
      rowStyles.set(length, name);
    }
    return name;
  };
  const colStyles = new Map<string, string>();
  const hides = sheets.some((s) => !s.state);
  const tabStyles = new Map<string, string>();
  /** Page styles by what they say, with their numbers. */
  const layouts = new Map<string, { n: number; props: string; styles: string; texts: string }>();
  const tabStyle = (s: Sheet) => {
    const hidden = hides && !!s.state;
    const layout = s.page ? pageLayoutXml(s.page) : "";
    if (!hidden && !s.tabColor && !layout) return "";
    const running = layout ? runningXml(s.page!, esc) : { styles: "", texts: "" };
    const key = layout + running.styles + running.texts;
    if (layout && !layouts.has(key)) layouts.set(key, { n: layouts.size + 1, props: layout, ...running });
    const props = `${layout ? ` style:master-page-name="Page${layouts.get(key)!.n}"` : ""}><style:table-properties table:display="${!hidden}"${s.tabColor ? ` table:tab-color="#${s.tabColor.toLowerCase()}"` : ""}`;
    if (!tabStyles.has(props)) tabStyles.set(props, `ta${tabStyles.size + 1}`);
    return ` table:style-name="${tabStyles.get(props)!}"`;
  };
  const colStyle = (length: string) => {
    let name = colStyles.get(length);
    if (!name) {
      name = `co${colStyles.size + 1}`;
      colStyles.set(length, name);
    }
    return name;
  };

  /** Cell styles for cells with formatting: one per look, date format and header, after the fixed ones (ceH, ceD, ceDT, ceT). */
  const looks = new Map<string, { name: string; look: CellStyle; data: string; header: boolean }>();
  const named = (fixed: string, look: CellStyle | undefined, data = "", header = false) => {
    if (!look) return fixed ? ` table:style-name="${fixed}"` : "";
    const key = `${styleKey(look)}|${data}|${header}`;
    let entry = looks.get(key);
    if (!entry) {
      entry = { name: `ce${looks.size + 1}`, look, data, header };
      looks.set(key, entry);
    }
    return ` table:style-name="${entry.name}"`;
  };
  /** Number styles for the formats used, by code (none for a code they can't hold). */
  const numberStyles = new Map<string, { name: string; xml: string } | null>();
  const numberStyle = (code: string | undefined) => {
    if (!code) return "";
    if (!numberStyles.has(code)) {
      const name = `NF${numberStyles.size + 1}`;
      const xml = odfNumberStyles(code, name);
      numberStyles.set(code, xml ? { name, xml } : null);
    }
    return numberStyles.get(code)?.name ?? "";
  };
  const lookXml = ({ name, look, data, header }: { name: string; look: CellStyle; data: string; header: boolean }) => {
    const bold = look.bold || header;
    const text =
      (bold ? ' fo:font-weight="bold" style:font-weight-asian="bold" style:font-weight-complex="bold"' : "") +
      (look.italic ? ' fo:font-style="italic" style:font-style-asian="italic" style:font-style-complex="italic"' : "") +
      (look.underline ? ' style:text-underline-style="solid" style:text-underline-width="auto" style:text-underline-color="font-color"' : "") +
      (look.strike ? ' style:text-line-through-style="solid"' : "") +
      (look.color ? ` fo:color="#${look.color.toLowerCase()}"` : "") +
      (look.size ? ` fo:font-size="${look.size}pt" style:font-size-asian="${look.size}pt" style:font-size-complex="${look.size}pt"` : "") +
      (look.font ? ` style:font-name="${esc(look.font)}"` : "");
    // Borders: one fo:border when the four edges are the same, else each edge's own.
    const lines = EDGES.map((e) => odfBorderValue(look[e]));
    const borders = lines.every((l) => l && l === lines[0]) ? ` fo:border="${lines[0]}"` : EDGES.map((e, i) => (lines[i] ? ` ${ODF_EDGE[e]}="${lines[i]}"` : "")).join("");
    const cell =
      (look.fill ? ` fo:background-color="#${look.fill.toLowerCase()}"` : "") +
      borders +
      (look.align ? ' style:text-align-source="fix" style:repeat-content="false"' : "") +
      (look.wrap ? ' fo:wrap-option="wrap"' : "") +
      (look.unlocked || look.hideFormula ? ` style:cell-protect="${look.unlocked ? (look.hideFormula ? "formula-hidden" : "none") : "protected formula-hidden"}"` : "") +
      (look.rotate === "stacked" ? ' style:direction="ttb"' : look.rotate ? ` style:rotation-angle="${(look.rotate + 360) % 360}" style:rotation-align="none"` : "") +
      (look.valign ? ` style:vertical-align="${look.valign}"` : "");
    return (
      `<style:style style:name="${name}" style:family="table-cell" style:parent-style-name="Default"${data ? ` style:data-style-name="${data}"` : ""}>` +
      (cell ? `<style:table-cell-properties${cell}/>` : "") +
      (look.align ? `<style:paragraph-properties fo:text-align="${{ left: "start", center: "center", right: "end" }[look.align]}"${look.indent ? ` fo:margin-left="${look.indent * INDENT_PT}pt"` : ""}/>` : "") +
      (text ? `<style:text-properties${text}/>` : "") +
      "</style:style>"
    );
  };

  /** A cell with its note, which goes before its text. */
  const cellXml = (value: string, header: boolean, st?: CellStyle, frames = "") => {
    const cell = plainCellXml(value, header, st);
    const xml = !frames ? cell : cell.endsWith("</table:table-cell>") ? `${cell.slice(0, -"</table:table-cell>".length)}${frames}</table:table-cell>` : `${cell.slice(0, -2)}>${frames}</table:table-cell>`;
    const note = tidyNote(st?.note);
    if (!note) return xml;
    const annotation = `<office:annotation>${note.split("\n").map((line) => `<text:p>${odfText(line)}</text:p>`).join("")}</office:annotation>`;
    return xml.endsWith("/>") && xml.indexOf(">") === xml.length - 1 ? `${xml.slice(0, -2)}>${annotation}</table:table-cell>` : xml.replace(">", () => `>${annotation}`);
  };
  const plainCellXml = (value: string, header: boolean, linked?: CellStyle) => {
    // A link wraps the cell's text; it isn't part of the cell's style.
    const link = tidyLink(linked?.link);
    const look = dropLink(linked);
    if (value === "") return look ? `<table:table-cell${named("", look)}/>` : "<table:table-cell/>";
    const href = link ? esc(linkToOdf(link)) : "";
    const text = value
      .split("\n")
      .map((line) => `<text:p>${href ? `<text:a xlink:href="${href}" xlink:type="simple">${odfText(line)}</text:a>` : odfText(line)}</text:p>`)
      .join("");
    if (header) return `<table:table-cell${named("ceH", look, "", true)} office:value-type="string">${text}</table:table-cell>`;
    if (o.types) {
      const n = asNumber(value);
      if (n !== null) return `<table:table-cell${named("", look, numberStyle(look?.numFmt))} office:value-type="float" office:value="${n}">${text}</table:table-cell>`;
      const d = ISO_DATE.exec(value);
      if (d && validDate(d)) {
        const iso = d[4] ? `${d[1]}-${d[2]}-${d[3]}T${d[4]}:${d[5]}:${d[6] ?? "00"}` : `${d[1]}-${d[2]}-${d[3]}`;
        return `<table:table-cell${named(d[4] ? "ceDT" : "ceD", look, numberStyle(look?.numFmt) || (d[4] ? "N2" : "N1"))} office:value-type="date" office:date-value="${iso}">${text}</table:table-cell>`;
      }
      const t = ISO_TIME.exec(value);
      if (t && Number(t[2]) < 60 && Number(t[3] ?? 0) < 60)
        return `<table:table-cell${named("ceT", look, numberStyle(look?.numFmt) || "N3")} office:value-type="time" office:time-value="PT${pad(Number(t[1]))}H${t[2]}M${t[3] ?? "00"}S">${text}</table:table-cell>`;
      if (value === "TRUE" || value === "FALSE") return `<table:table-cell${named("", look)} office:value-type="boolean" office:boolean-value="${value === "TRUE"}"><text:p>${value}</text:p></table:table-cell>`;
    }
    return `<table:table-cell${named("", look)} office:value-type="string">${text}</table:table-cell>`;
  };

  /** The named styles conditional formatting gives cells, which go in styles.xml with the number styles they use. */
  const ruleLooks = new Map<string, { name: string; xml: string }>();
  const ruleStyle = (look: CellStyle) => {
    const key = styleKey(look);
    let entry = ruleLooks.get(key);
    if (!entry) {
      const name = `Rule${ruleLooks.size + 1}`;
      const number = look.numFmt ? odfNumberStyles(look.numFmt, `${name}N`) : null;
      entry = { name, xml: (number ?? "") + lookXml({ name, look, data: number ? `${name}N` : "", header: false }) };
      ruleLooks.set(key, entry);
    }
    return entry.name;
  };
  const media = pictureFiles(sheets);
  let pictureCount = 0;
  const charts: string[] = [];
  /** What a cell a chart's title points at shows. */
  const shownAt = (src: string) => {
    const at = chartRange(src);
    return sheets.find((s) => s.name.toLowerCase() === at?.sheet.toLowerCase())?.rows[at!.top]?.[at!.left] ?? "";
  };
  const frozenTables: [string, Freeze][] = [];
  const opens = firstShown(sheets);
  let openName = "";
  const entryRules: string[] = [];
  const filterRanges: string[] = [];
  const tables = sheets
    .map((sheet, sheetIndex) => {
      const width = sheet.rows.reduce((w, r) => Math.max(w, r.length), 0);
      const name = sheetName(sheet.name, used);
      if (sheetIndex === opens) openName = name;
      // Rules for entries: listed for the whole workbook, and named by their cells.
      const entries = rowsOfRules(
        (sheet.validations ?? []).map((v) => {
          const id = `val${entryRules.length + 1}`;
          entryRules.push(odfValidationXml(v, id, name, esc));
          return { ranges: v.ranges, name: id };
        }),
      );
      const ruleEnd = (sheet.validations ?? []).reduce((end, v) => v.ranges.reduce((e, m) => Math.max(e, m.right + 1), end), 0);
      /** Empty cells from one column up to another, with the rules they have. */
      const emptyCells = (from: number, to: number, rules: RowRule[]) => {
        let xml = "";
        const put = (count: number, rule?: string) => {
          if (count > 0) xml += `<table:table-cell${count > 1 ? ` table:number-columns-repeated="${count}"` : ""}${rule ? ` table:content-validation-name="${rule}"` : ""}/>`;
        };
        let at = from;
        for (const r of rules) {
          if (r.right < at || r.left >= to) continue;
          put(r.left - at);
          at = Math.max(at, r.left);
          const end = Math.min(r.right + 1, to);
          put(end - at, r.name);
          at = end;
        }
        put(to - at);
        return xml;
      };
      // A width the sheet sets is kept; other columns are fitted to their text.
      const set = sheet.widths ?? [];
      const hiddenCols = new Set(sheet.hiddenCols ?? []);
      const hiddenRows = new Set(sheet.hiddenRows ?? []);
      const outline = tidyOutline(sheet.outline, 1_048_576, 16_384);
      const filtered = new Set(filteredRows(sheet));
      if (sheet.filter) filterRanges.push(odfFilterXml(sheet.filter, sheet, name, sheetIndex, esc));
      // Lines repeated on each page, unless they are far past the data.
      const near = (lines: [number, number] | undefined, end: number) => (lines && lines[1] < end + 100 ? lines : undefined);
      const titleRows = near(sheet.page?.titleRows, sheet.rows.length);
      const titleCols = near(sheet.page?.titleCols, width);
      const widths = Array.from({ length: Math.max(width, set.length, (sheet.hiddenCols?.at(-1) ?? -1) + 1, titleCols ? titleCols[1] + 1 : 0, outline?.cols?.length ?? 0) }, (_, c) =>
        set[c] ? widthToLength(set[c]!) : `${(Math.max(8, Math.min(60, sheet.rows.reduce((w, r) => Math.max(w, Math.min(60, [...(r[c] ?? "")].length)), 0) + 2)) * 0.19).toFixed(3)}cm`,
      );
      const cols = groupedLines(widths.map((w, c) => `<table:table-column table:style-name="${colStyle(w)}"${hiddenCols.has(c) ? ' table:visibility="collapse"' : ""} table:default-cell-style-name="Default"/>`), titleCols, outline?.cols, hiddenCols, "column") || '<table:table-column table:default-cell-style-name="Default"/>';
      const moreCols = ruleEnd > widths.length && widths.length ? `<table:table-column${ruleEnd - widths.length > 1 ? ` table:number-columns-repeated="${ruleEnd - widths.length}"` : ""} table:default-cell-style-name="Default"/>` : "";
      const styleRows = sheet.styles ?? [];
      // A merged range's top-left cell spans it; the others are covered cells.
      const inRow = rowMerges(sheet.merges);
      const mergeEnd = (sheet.merges ?? []).reduce((end, m) => Math.max(end, m.bottom + 1), 0);
      const heights = sheet.heights ?? [];
      // Pictures go in their cells; one in a merged range, in its first cell.
      const framesAt = new Map<number, Map<number, string>>();
      for (const p of sheet.pictures ?? []) {
        const m = sheet.merges?.find((x) => p.row >= x.top && p.row <= x.bottom && p.col >= x.left && p.col <= x.right);
        const [r, c] = m ? [m.top, m.left] : [p.row, p.col];
        const line = framesAt.get(r) ?? new Map<number, string>();
        framesAt.set(r, line);
        line.set(c, (line.get(c) ?? "") + odfPictureXml(p, `${p.chart ? "Chart" : "Picture"} ${++pictureCount}`, p.chart ? `Object ${charts.push(odfChartXml(p.chart, p.width, p.height, esc, shownAt))}` : `Pictures/${media.get(p.bytes)}`, esc));
      }
      const rowCount = Math.max(...[...framesAt.keys()].map((r) => r + 1), sheet.rows.length, styleRows.length, mergeEnd, heights.length, (sheet.hiddenRows?.at(-1) ?? -1) + 1, titleRows ? titleRows[1] + 1 : 0, outline?.rows?.length ?? 0);
      let entryAt = 0;
      const rows = groupedLines(Array.from({ length: rowCount }, (_, r) => {
        while (entryAt + 1 < entries.length && entries[entryAt + 1]!.from <= r) entryAt++;
        const rowRules = entries[entryAt]!.rules;
        const row = sheet.rows[r] ?? [];
        const rowStyles = styleRows[r] ?? [];
        const merges = inRow(r);
        let last = row.length;
        const formulaAt = (c: number) => (o.formula && c < row.length ? o.formula(sheetIndex, r, c) : null);
        while (last > 0 && row[last - 1] === "" && !formulaAt(last - 1)) last--;
        const frames = framesAt.get(r);
        last = merges.reduce((end, m) => Math.max(end, m.right + 1), Math.max(last, rowStyles.length, ...[...(frames?.keys() ?? [])].map((c) => c + 1)));
        let cells = "";
        let empty = 0;
        let covered = 0;
        // The column the cells written so far end at, with the empty ones still to write.
        let at = 0;
        const flush = () => {
          if (empty) cells += emptyCells(at - empty, at, rowRules);
          if (covered) cells += covered > 1 ? `<table:covered-table-cell table:number-columns-repeated="${covered}"/>` : "<table:covered-table-cell/>";
          empty = 0;
          covered = 0;
        };
        for (let c = 0; c < last; c++) {
          at = c;
          const m = merges.find((x) => c >= x.left && c <= x.right);
          if (m && (m.top !== r || m.left !== c)) {
            if (empty) flush();
            covered++;
            continue;
          }
          const v = row[c] ?? "";
          const look = rowStyles[c];
          const span = m ? ` table:number-columns-spanned="${m.right - m.left + 1}" table:number-rows-spanned="${m.bottom - m.top + 1}"` : "";
          const f = formulaAt(c);
          if (v === "" && !look && !span && !f && !frames?.has(c)) {
            if (covered) flush();
            empty++;
            continue;
          }
          flush();
          const xml = cellXml(v, o.header && r === 0, look, frames?.get(c));
          const formula = f ? ` table:formula="${esc(f.formula)}"${f.array ? ' table:number-matrix-columns-spanned="1" table:number-matrix-rows-spanned="1"' : ""}${v === "" ? ' office:value-type="string"' : ""}` : "";
          const rule = rowRules.length ? rowRules.find((x) => c >= x.left && c <= x.right)?.name : undefined;
          const entry = rule ? ` table:content-validation-name="${rule}"` : "";
          cells += span || formula || entry ? xml.replace("<table:table-cell", () => `<table:table-cell${entry}${span}${formula}`) : xml;
        }
        at = last;
        flush();
        const rulesEnd = (rowRules.at(-1)?.right ?? -1) + 1;
        if (rulesEnd > last) cells += emptyCells(last, rulesEnd, rowRules);
        const tall = (heights[r] ? ` table:style-name="${rowStyle(heightToLength(heights[r]!))}"` : "") + (hiddenRows.has(r) ? ` table:visibility="${filtered.has(r) ? "filter" : "collapse"}"` : "");
        return `<table:table-row${tall}>${cells || "<table:table-cell/>"}</table:table-row>`;
      }), titleRows, outline?.rows, hiddenRows, "row");
      // Rules go on below the rows with anything in them.
      const below = entries
        .map((e, i) => ({ from: Math.max(e.from, rowCount), to: entries[i + 1]?.from ?? e.from, rules: e.rules }))
        .filter((e) => e.to > e.from)
        .map((e) => `<table:table-row${e.to - e.from > 1 ? ` table:number-rows-repeated="${e.to - e.from}"` : ""}>${emptyCells(0, (e.rules.at(-1)?.right ?? -1) + 1, e.rules) || "<table:table-cell/>"}</table:table-row>`)
        .join("");
      const freeze = sheet.freeze && tidyFreeze(sheet.freeze);
      if (freeze) frozenTables.push([name, freeze]);
      return `<table:table table:name="${esc(name)}"${tabStyle(sheet)}${odfProtectionXml(sheet.protection, esc)}${printRangesXml(sheet.page?.areas, name, esc)}>${cols}${moreCols}${rows + below || "<table:table-row><table:table-cell/></table:table-row>"}${sheet.conditional ? odfConditionalXml(sheet.conditional, name, ruleStyle, esc) : ""}</table:table>`;
    })
    .join("");

  const NS =
    'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0" xmlns:svg="urn:oasis:names:tc:opendocument:xmlns:svg-compatible:1.0" xmlns:xlink="http://www.w3.org/1999/xlink" xmlns:number="urn:oasis:names:tc:opendocument:xmlns:datastyle:1.0" xmlns:meta="urn:oasis:names:tc:opendocument:xmlns:meta:1.0" xmlns:calcext="urn:org:documentfoundation:names:experimental:calc:xmlns:calcext:1.0" xmlns:loext="urn:org:documentfoundation:names:experimental:office:xmlns:loext:1.0" office:version="1.3"';
  const dataStyles =
    '<number:date-style style:name="N1"><number:year number:style="long"/><number:text>-</number:text><number:month number:style="long"/><number:text>-</number:text><number:day number:style="long"/></number:date-style>' +
    '<number:date-style style:name="N2"><number:year number:style="long"/><number:text>-</number:text><number:month number:style="long"/><number:text>-</number:text><number:day number:style="long"/><number:text> </number:text><number:hours number:style="long"/><number:text>:</number:text><number:minutes number:style="long"/><number:text>:</number:text><number:seconds number:style="long"/></number:date-style>' +
    '<number:time-style style:name="N3" number:truncate-on-overflow="false"><number:hours number:style="long"/><number:text>:</number:text><number:minutes number:style="long"/><number:text>:</number:text><number:seconds number:style="long"/></number:time-style>';
  // Frozen panes, and the sheet shown first when that isn't the first one, are view settings.
  const viewed = frozenTables.length > 0 || opens > 0;
  const automatic =
    [...tabStyles].map(([props, name]) => `<style:style style:name="${name}" style:family="table"${props}/></style:style>`).join("") +
    [...colStyles].map(([length, name]) => `<style:style style:name="${name}" style:family="table-column"><style:table-column-properties style:column-width="${length}"/></style:style>`).join("") +
    [...rowStyles].map(([length, name]) => `<style:style style:name="${name}" style:family="table-row"><style:table-row-properties style:row-height="${length}" style:use-optimal-row-height="false"/></style:style>`).join("") +
    '<style:style style:name="ceH" style:family="table-cell" style:parent-style-name="Default"><style:text-properties fo:font-weight="bold" style:font-weight-asian="bold" style:font-weight-complex="bold"/></style:style>' +
    '<style:style style:name="ceD" style:family="table-cell" style:parent-style-name="Default" style:data-style-name="N1"/><style:style style:name="ceDT" style:family="table-cell" style:parent-style-name="Default" style:data-style-name="N2"/><style:style style:name="ceT" style:family="table-cell" style:parent-style-name="Default" style:data-style-name="N3"/>' +
    [...looks.values()].map(lookXml).join("");
  // The fonts cells use, declared as faces (cells name them by face).
  const faces = [...new Set([...looks.values()].map((v) => v.look.font).filter((f): f is string => !!f))];
  const faceDecls = faces.length ? `<office:font-face-decls>${faces.map((f) => `<style:font-face style:name="${esc(f)}" svg:font-family="${esc(`'${f}'`)}"/>`).join("")}</office:font-face-decls>` : "";
  const content = `<?xml version="1.0" encoding="UTF-8"?>
<office:document-content ${NS}>${faceDecls}<office:automatic-styles>${dataStyles}${[...numberStyles.values()].map((v) => v?.xml ?? "").join("")}${automatic}</office:automatic-styles><office:body><office:spreadsheet>${entryRules.length ? `<table:content-validations>${entryRules.join("")}</table:content-validations>` : ""}${tables}${o.names?.length ? `<table:named-expressions>${o.names.map((x) => odfNameXml(x, sheets[0]!.name, esc)).join("")}</table:named-expressions>` : ""}${filterRanges.length ? `<table:database-ranges>${filterRanges.join("")}</table:database-ranges>` : ""}</office:spreadsheet></office:body></office:document-content>`;
  const pageStyles = layouts.size
    ? `<office:automatic-styles>${[...layouts.values()].map((l) => `<style:page-layout style:name="pm${l.n}"><style:page-layout-properties${l.props}/>${l.styles}</style:page-layout>`).join("")}</office:automatic-styles><office:master-styles>${[...layouts.values()].map((l) => `<style:master-page style:name="Page${l.n}" style:page-layout-name="pm${l.n}">${l.texts}</style:master-page>`).join("")}</office:master-styles>`
    : "";
  const styles = `<?xml version="1.0" encoding="UTF-8"?>
<office:document-styles ${NS}><office:styles><style:default-style style:family="table-cell"><style:text-properties style:font-name="Liberation Sans" fo:font-size="10pt"/></style:default-style><style:style style:name="Default" style:family="table-cell"/>${[...ruleLooks.values()].map((r) => r.xml).join("")}</office:styles>${pageStyles}</office:document-styles>`;
  const meta = `<?xml version="1.0" encoding="UTF-8"?>
<office:document-meta ${NS}><office:meta><meta:generator>Tulyra</meta:generator></office:meta></office:document-meta>`;
  const manifest = `<?xml version="1.0" encoding="UTF-8"?>
<manifest:manifest xmlns:manifest="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0" manifest:version="1.3"><manifest:file-entry manifest:full-path="/" manifest:version="1.3" manifest:media-type="${ODS_MIME}"/><manifest:file-entry manifest:full-path="content.xml" manifest:media-type="text/xml"/><manifest:file-entry manifest:full-path="styles.xml" manifest:media-type="text/xml"/><manifest:file-entry manifest:full-path="meta.xml" manifest:media-type="text/xml"/>${viewed ? '<manifest:file-entry manifest:full-path="settings.xml" manifest:media-type="text/xml"/>' : ""}${[...media.values()].map((name) => `<manifest:file-entry manifest:full-path="Pictures/${name}" manifest:media-type="image/${name.replace(/^.*\./, "")}"/>`).join("")}${charts.map((_, i) => `<manifest:file-entry manifest:full-path="Object ${i + 1}/" manifest:version="1.3" manifest:media-type="application/vnd.oasis.opendocument.chart"/><manifest:file-entry manifest:full-path="Object ${i + 1}/content.xml" manifest:media-type="text/xml"/>`).join("")}</manifest:manifest>`;
  // Frozen panes live in the view settings, as LibreOffice writes them.
  const item = (name: string, type: string, value: string | number) => `<config:config-item config:name="${name}" config:type="${type}">${value}</config:config-item>`;
  const settings = `<?xml version="1.0" encoding="UTF-8"?>
<office:document-settings xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:config="urn:oasis:names:tc:opendocument:xmlns:config:1.0" office:version="1.3"><office:settings><config:config-item-set config:name="ooo:view-settings"><config:config-item-map-indexed config:name="Views"><config:config-item-map-entry>${item("ViewId", "string", "view1")}${opens ? item("ActiveTable", "string", esc(openName)) : ""}<config:config-item-map-named config:name="Tables">${frozenTables
    .map(
      ([name, f]) =>
        `<config:config-item-map-entry config:name="${esc(name)}">${item("HorizontalSplitMode", "short", f.cols ? 2 : 0)}${item("VerticalSplitMode", "short", f.rows ? 2 : 0)}${item("HorizontalSplitPosition", "int", f.cols)}${item("VerticalSplitPosition", "int", f.rows)}${item("ActiveSplitRange", "short", 2)}${item("PositionLeft", "int", 0)}${item("PositionRight", "int", f.cols)}${item("PositionTop", "int", 0)}${item("PositionBottom", "int", f.rows)}</config:config-item-map-entry>`,
    )
    .join("")}</config:config-item-map-named></config:config-item-map-entry></config:config-item-map-indexed></config:config-item-set></office:settings></office:document-settings>`;
  const mtime = new Date(2020, 0, 1);
  // The mimetype entry must come first and be stored uncompressed.
  return zipSync(
    {
      mimetype: [enc.encode(ODS_MIME), { mtime, level: 0 }],
      "META-INF/manifest.xml": [enc.encode(manifest), { mtime }],
      "content.xml": [enc.encode(content), { mtime }],
      "styles.xml": [enc.encode(styles), { mtime }],
      "meta.xml": [enc.encode(meta), { mtime }],
      ...Object.fromEntries([...media].map(([bytes, name]): [string, [Uint8Array, { mtime: Date; level: 0 }]] => [`Pictures/${name}`, [bytes, { mtime, level: 0 }]])),
      ...Object.fromEntries(charts.map((chart, i): [string, [Uint8Array, { mtime: Date }]] => [`Object ${i + 1}/content.xml`, [enc.encode(chart), { mtime }]])),
      ...(viewed ? { "settings.xml": [enc.encode(settings), { mtime }] as [Uint8Array, { mtime: Date }] } : {}),
    },
    { level: 6 },
  );
}

