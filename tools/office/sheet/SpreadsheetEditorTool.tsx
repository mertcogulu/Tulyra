"use client";

/**
 * Spreadsheet editor (own code): a grid that only draws the cells in view, formulas recalculated
 * as you type, several sheets, undo, copy and paste; opens XLSX, XLS, ODS and CSV, and saves an
 * XLSX with its formulas, or the values as ODS, XLS or CSV.
 */
import { commaNumbers } from "@/tools/data/numbers";
import {
  AlignCenter,
  AlignLeft,
  AlignVerticalJustifyCenter,
  AlignVerticalJustifyEnd,
  AlignVerticalJustifyStart,
  AlignRight,
  ArrowDownAZ,
  ArrowDownToLine,
  ArrowDownZA,
  ArrowLeft,
  ArrowRight,
  ArrowRightToLine,
  Baseline,
  BetweenHorizontalStart,
  BetweenVerticalStart,
  Bold,
  ChevronDown,
  ChevronUp,
  CircleAlert,
  CopyPlus,
  DecimalsArrowLeft,
  DecimalsArrowRight,
  Download,
  Eraser,
  EyeOff,
  Grid2x2,
  CopyMinus,
  Funnel,
  Highlighter,
  Italic,
  ListChecks,
  ListOrdered,
  Link2,
  MoveHorizontal,
  MoveVertical,
  PaintBucket,
  PanelBottom,
  PanelLeft,
  PanelRight,
  PanelTop,
  Pencil,
  Plus,
  Printer,
  Redo2,
  RemoveFormatting,
  Search,
  StickyNote,
  Tag,
  Square,
  SquareDashed,
  Strikethrough,
  TableCellsMerge,
  TableCellsSplit,
  Trash2,
  Underline,
  Undo2,
  X,
  WrapText,
  ChartColumn,
  ImagePlus,
  ListIndentDecrease,
  Lock,
  LockOpen,
  ListIndentIncrease,
} from "lucide-react";
import { cloneElement, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ClipboardEvent, type KeyboardEvent, type MouseEvent, type PointerEvent } from "react";
import { createPortal, flushSync } from "react-dom";
import { useI18n } from "@/components/layout/I18nProvider";
import { FileDropzone } from "@/components/tool-ui/FileDropzone";
import { takeHandedOffFiles } from "@/lib/artifacts/handoff";
import { format, formatBytes } from "@/lib/i18n/format";
import type { FileInputSpec } from "@/lib/registry/types";
import { recordRecent } from "@/lib/storage/local-prefs";
import { ToolError } from "@/lib/validation/errors";
import { sanitizeFileName } from "@/lib/validation/files";
import { defaultPaper } from "@/lib/print/paper";
import { detectDelimiter, parseCsv, writeCsv } from "@/tools/data/csv";
import { decodeText } from "@/tools/text/read-text-file";
import type { ToolUiProps } from "@/tools/types";
import { readOds, writeOds } from "../ods";
import { readXls, writeXls, xlsLimits } from "../xls";
import { MAX_CELLS, isoToSerial, readXlsx, writeXlsx, type Sheet } from "../xlsx";
import { cellName, colName, displayValue, FUNCTIONS, isError, MAX_COLS, MAX_ROWS, parseFormula, shiftFormula, spanText, sheetPrefix } from "./formula";
import { indentPx, linkFromInput, MAX_INDENT, MAX_NOTE, type CellStyle, type StyleGrid } from "../cell-style";
import { MAX_COL_WIDTH, pxToWidth, widthToPx } from "../col-width";
import { DEFAULT_ROW_HEIGHT, heightToPx, MAX_ROW_HEIGHT, pxToHeight, wrappedLines } from "../row-height";
import { borderCss, borderValue, EDGES, parseBorder, type BorderStyle, type Edge } from "../cell-border";
import { growToMerges, mergeIndex, overlaps, type MergedRange } from "../merges";
import { changeDecimals, formatNumber } from "../num-format";
import { DEFAULT_PAGE, mm, PAPERS, tidyPage, withMargins, withPaper, type PaperName } from "../page-setup";
import { findMatches, replaceIn, stepMatch } from "./find";
import { anchorOf } from "../conditional";
import { Conditional } from "./conditional";
import { fitsXls } from "../xls-conditional-write";
import { CondIcon } from "./CondIcon";
import { clearLook, pasteLook, type CopiedLook } from "./copy";
import { filteredRows, type SheetFilter } from "../filter";
import { filterColors, filterItems, filterRange, refilter, setFilter, shownRuns, withColumn, withoutFiltered } from "./filter";
import { DuplicatesPanel } from "./DuplicatesPanel";
import { ProtectPanel } from "./ProtectPanel";
import { PicturesPanel } from "./PicturesPanel";
import { ChartFields } from "./ChartFields";
import { areaAround, chartArea, chartData, chartFromRange, chartSvg, seriesFromRange } from "./chart-draw";
import type { SheetChart } from "../sheet-charts";
import { forgetPictures, pictureUrl } from "./picture-urls";
import { MAX_PICTURE, pictureOf } from "../picture-file";
import { chartRange } from "../sheet-charts";
import { cropBox, NO_FILE, MAX_PICTURES, MIN_SIDE, tidyPicture, type SheetPicture } from "../sheet-pictures";
import { isBlocked, isLocked, setProtected } from "./protect";
import { keepsPassword } from "../protection";
import { FilterPanel } from "./FilterPanel";
import { goodName, nameFormula, removeName, setName, type DefinedName } from "./names";
import { NamesPanel } from "./NamesPanel";
import { PrintArea } from "./PrintArea";
import { RunningFields } from "./RunningFields";
import { ownFirst, sheetRunningCss } from "../sheet-running";
import type { SheetPage } from "../sheet-page";
import { continueSeries } from "./series";
import { ICON_SETS } from "./icons";
import { ConditionalPanel } from "./ConditionalPanel";
import { EntryPanel } from "./EntryPanel";
import type { Validation } from "../validation";
import { xlsFilterLeft } from "../xls-filter";
import { allows, entryDraft, listItems, MAX_OFFERED, setValidation, takesTwo, validationAt } from "./validate";
import { rangesText, setRules } from "./cond-edit";
import { MAX_PRINT_CELLS, printArea, printedCells, PrintTooLarge, sheetToPrintHtml, type PrintRange } from "./print";
import { currentRegion, looksLikeHeader, MAX_SORT_KEYS, removeRows, sortRange, type Range, type SortKey } from "./sort";
import { firstShown } from "../tabs";
import { rotatedBox, tidyRotation, type Rotation } from "../rotation";
import { groupsByLine, isClosed, MAX_LEVEL, type LineGroup } from "../outline";
import { xlsSave, addSheet, bookFromSheets, Calculator, type CellEdit, copySheet, hideSheet, moveSheet, setSheetPage, setTabColor, setPictures, deleteSheet, type EditBook, freeSheetName, insertDelete, isFormula, normalizeInput, odsSheets, pasteEdits, renameSheet, setCells, mergeCells, nameSet, setStyles, unmergeCells, setWidths, setHeights, setFreeze, setHidden, groupLines, showLevels, sheetSize, valueSheets, xlsxSheets } from "./model";
import { typedBlock, typedText } from "./typed";

type Ui = Record<string, string>;
/** Colours offered for text and for fills, with the message key of each one's name. */
const TEXT_COLORS = [
  ["C00000", "cDarkRed"],
  ["FF0000", "cRed"],
  ["E36C09", "cOrange"],
  ["00B050", "cGreen"],
  ["0070C0", "cBlue"],
  ["002060", "cDarkBlue"],
  ["7030A0", "cPurple"],
  ["7F7F7F", "cGray"],
] as const;
/** The border buttons: which edges of the selection each one draws, with its message key and icon. */
const BORDER_PRESETS = [
  ["all", "borderAll", Grid2x2],
  ["outside", "borderOutside", Square],
  ["top", "borderTop", PanelTop],
  ["bottom", "borderBottom", PanelBottom],
  ["left", "borderLeft", PanelLeft],
  ["right", "borderRight", PanelRight],
  ["none", "borderNone", SquareDashed],
] as const;
type BorderPreset = (typeof BORDER_PRESETS)[number][0];
/** The line styles offered for borders, with their message keys. */
const BORDER_LINES = [
  ["thin", "lineThin"],
  ["medium", "lineMedium"],
  ["thick", "lineThick"],
  ["dashed", "lineDashed"],
  ["dotted", "lineDotted"],
  ["double", "lineDouble"],
] as const;
/** 1 March 2024, 14:30, as an Excel serial: the example dates and times show. */
const DATE_SAMPLE = 45352 + 14.5 / 24;
/** Number formats offered, with the message key of each one's name and the number its example shows. */
const NUMBER_FORMATS = [
  ["#,##0.00", "fmtNumber", 1234.5],
  ["#,##0", "fmtInteger", 1234.5],
  ["0%", "fmtPercent", 0.125],
  ["0.00%", "fmtPercent", 0.125],
  ['"$"#,##0.00', "fmtCurrency", 1234.5],
  ['#,##0.00 "€"', "fmtCurrency", 1234.5],
  ['"£"#,##0.00', "fmtCurrency", 1234.5],
  ['#,##0.00 "₺"', "fmtCurrency", 1234.5],
  ['#,##0.00 "₽"', "fmtCurrency", 1234.5],
  ["0.00E+00", "fmtScientific", 1234.5],
  ["yyyy-mm-dd", "fmtDate", DATE_SAMPLE],
  ["dd.mm.yyyy", "fmtDate", DATE_SAMPLE],
  ["dd/mm/yyyy", "fmtDate", DATE_SAMPLE],
  ["m/d/yyyy", "fmtDate", DATE_SAMPLE],
  ["d mmmm yyyy", "fmtDate", DATE_SAMPLE],
  ["dd.mm.yyyy hh:mm", "fmtDateTime", DATE_SAMPLE],
  ["hh:mm", "fmtTime", DATE_SAMPLE],
  ["h:mm AM/PM", "fmtTime", DATE_SAMPLE],
  ["[h]:mm:ss", "fmtDuration", 1.5],
] as const;
const FILL_COLORS = [
  ["FFFF00", "cYellow"],
  ["FCE4D6", "cLightOrange"],
  ["FFC7CE", "cLightRed"],
  ["C6EFCE", "cLightGreen"],
  ["DDEBF7", "cLightBlue"],
  ["D9D9D9", "cLightGray"],
] as const;
type SaveFormat = "xlsx" | "ods" | "csv" | "xls";
/** What is printed: the sheet shown, the selected cells or every sheet. */
type PrintWhat = "sheet" | "selection" | "book";
const PAPER_NAMES: Record<PaperName, string> = { a4: "A4", a5: "A5", letter: "Letter", legal: "Legal" };
/** The active cell and the other corner of the selected block. */
interface Selection {
  row: number;
  col: number;
  row2: number;
  col2: number;
}
interface Editing {
  sheet: number;
  row: number;
  col: number;
  draft: string;
  /** "type": started by typing, arrow keys finish it; "edit": F2 or double-click, arrow keys move the caret. */
  mode: "type" | "edit";
  where: "cell" | "bar";
}

const ROW_H = 28;
/** The line height of wrapped text, with WRAP_PAD pixels above and below it. */
const WRAP_LINE = 20;
const WRAP_PAD = 4;
const COL_W = 112;
/** The fonts and text sizes offered in the toolbar (others a file has are offered too while selected). */
const SHEET_FONTS = ["Calibri", "Arial", "Times New Roman", "Georgia", "Verdana", "Courier New"];
const SHEET_SIZES = [8, 9, 10, 11, 12, 14, 16, 18, 20, 24, 28, 36];
/** A cell's text size in pixels (the grid's 14 pixels when it has none). */
const textPx = (st: CellStyle | undefined) => (st?.size ? Math.round((st.size * 4) / 3) : 14);
/** The height a line of unwrapped text needs: the default row height for the default size. */
const lineFor = (px: number) => Math.max(ROW_H, Math.ceil(px * 1.25) + 6);
/** The line height of wrapped text of a size. */
const wrapLine = (px: number) => Math.round((px * WRAP_LINE) / 14);
/** A CSS font family list with a cell's font first. */
const cellFamily = (st: CellStyle | undefined, family: string) => (st?.font ? `"${st.font}", ${family}` : family);
/** A canvas font for measuring a cell's text. */
const cellFont = (st: CellStyle | undefined, family: string) => `${st?.italic ? "italic " : ""}${st?.bold ? "bold " : ""}${textPx(st)}px ${cellFamily(st, family)}`;
/** The most columns text spills over, and how far outside the view cells whose text spills into it are looked for. */
const SPILL_MAX = 30;
const SPILL_BACK = 8;
/** The most rows or columns hidden at once. */
const MAX_HIDE = 10_000;
/** Most separate pieces of rows a filter leaves that are deleted, cut or given a look one by one. */
const MAX_RUNS = 200;
/** Runs of hidden lines as [first, last], from indexes in order. */
function hiddenRuns(list: number[] | undefined): [number, number][] {
  const out: [number, number][] = [];
  for (const i of list ?? []) {
    const last = out[out.length - 1];
    if (last && last[1] === i - 1) last[1] = i;
    else out.push([i, i]);
  }
  return out;
}
/** Where a cell's text is drawn when it spills over its neighbours: its box, the part of it shown, and the part its text covers. */
interface Spill {
  boxL: number;
  boxR: number;
  clipL: number;
  clipR: number;
  textL: number;
  textR: number;
}
/** Text widths in a cell's font, measured on a shared canvas and remembered (0 without one, as when prerendering). */
let widthCanvas: { ctx: CanvasRenderingContext2D; family: string } | null | undefined;
const widthCache = new Map<string, number>();
const textWidth = (text: string, st: CellStyle | undefined) => {
  if (widthCanvas === undefined) {
    const ctx = typeof document === "undefined" ? null : document.createElement("canvas").getContext("2d");
    widthCanvas = ctx ? { ctx, family: getComputedStyle(document.body).fontFamily } : null;
  }
  if (!widthCanvas) return 0;
  const font = cellFont(st, widthCanvas.family);
  const key = `${font}\n${text}`;
  let w = widthCache.get(key);
  if (w === undefined) {
    if (widthCache.size > 20_000) widthCache.clear();
    widthCanvas.ctx.font = font;
    w = widthCanvas.ctx.measureText(text).width;
    widthCache.set(key, w);
  }
  return w;
};
/** The room a cell's rotated text takes. */
const rotatedIn = (text: string, st: CellStyle) =>
  rotatedBox(text, Math.ceil(Math.max(...text.split("\n").map((l) => textWidth(l, st)))), wrapLine(textPx(st)), textPx(st), st.rotate!);
/** Rows looked at when a column is fitted to its text. */
const FIT_ROWS = 20_000;
const HEAD_W = 56;
const HISTORY = 100;
const MAX_BLOCK = 1_000_000;
const MIME: Record<SaveFormat, string> = {
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ods: "application/vnd.oasis.opendocument.spreadsheet",
  csv: "text/csv",
  xls: "application/vnd.ms-excel",
};
const ARROWS: Record<string, [number, number]> = { ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] };

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
const box = (s: Selection) => ({ top: Math.min(s.row, s.row2), bottom: Math.max(s.row, s.row2), left: Math.min(s.col, s.col2), right: Math.max(s.col, s.col2) });
const single = (row: number, col: number): Selection => ({ row, col, row2: row, col2: col });

/** The selection's name: its cell, or the range it covers (grown over merged cells, as `b` is). */
function selectionName(s: Selection, b = box(s)): string {
  return s.row === s.row2 && s.col === s.col2 ? cellName(s.row, s.col) : `${cellName(b.top, b.left)}:${cellName(b.bottom, b.right)}`;
}

/** The size of conditional formatting's icons. */
const ICON = 14;
/** The sizes to print at that are always offered: automatic, pages across x down, and percents. */
const PRINT_SIZES = new Set(["0", "1x0", "1x1", "50", "75", "90", "125", "150"]);

export function SpreadsheetEditorTool({ slug, input, messages }: ToolUiProps<FileInputSpec>) {
  const ui = (messages as { ui: Ui }).ui;
  const { common, locale } = useI18n();
  const nf = useMemo(() => new Intl.NumberFormat(locale, { maximumFractionDigits: 10 }), [locale]);
  const [history, setHistory] = useState(() => ({ books: [{ sheets: [{ name: `${ui.sheetBase}1`, cells: [] }] }] as EditBook[], at: 0, blocked: false }));
  const book = history.books[history.at]!;
  const [sheetState, setSheet] = useState(0);
  const sheet = Math.min(sheetState, book.sheets.length - 1);
  const [sel, setSel] = useState<Selection>(single(0, 0));
  const [editing, setEditingState] = useState<Editing | null>(null);
  const [scroll, setScroll] = useState({ top: 0, left: 0 });
  const [view, setView] = useState({ w: 900, h: 480 });
  const [fileName, setFileName] = useState<string | null>(null);
  const [saveFormat, setSaveFormat] = useState<SaveFormat>("xlsx");
  // CSV with semicolons and decimal commas, as Excel reads it in Turkish and Russian: like the opened file, else by the page.
  const [localCsv, setLocalCsv] = useState(locale !== "en");
  const [error, setError] = useState<string | null>(null);
  const [protectPanel, setProtectPanel] = useState(false);
  // The picture chosen, and how far it is being dragged or stretched.
  const [picked, setPicked] = useState(-1);
  const [pictureMove, setPictureMove] = useState<{ x: number; y: number; size: boolean } | null>(null);
  const pictureStart = useRef<{ x: number; y: number } | null>(null);
  const pictureInput = useRef<HTMLInputElement>(null);
  useEffect(() => forgetPictures, []);
  const [opened, setOpened] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [nameDraft, setNameDraft] = useState<string | null>(null);
  const [dirty, setDirty] = useState(false);
  const [printWhat, setPrintWhat] = useState<PrintWhat>("sheet");
  const [printNote, setPrintNote] = useState<string | null>(null);
  // The tables to print, attached to <body> as the only thing printed until printing ends.
  const [printHtml, setPrintHtml] = useState<string | null>(null);
  const [printRunning, setPrintRunning] = useState({ boxes: "", rules: "" });
  const printRef = useRef<() => void>(() => undefined);
  const [sorting, setSorting] = useState<{ range: Range; header: boolean; keys: SortKey[] } | null>(null);
  /** The range whose repeated rows are looked for. */
  const [dupes, setDupes] = useState<Range | null>(null);
  const sortFirstRef = useRef<HTMLSelectElement>(null);
  // The column width panel, or with axis "row" the row height panel.
  const [widthPanel, setWidthPanel] = useState<{ axis?: "row"; from: number; to: number; draft: string; invalid: boolean } | null>(null);
  const widthInputRef = useRef<HTMLInputElement>(null);
  const [finding, setFinding] = useState<{ query: string; replacement: string; matchCase: boolean; wholeCell: boolean; replacing: boolean } | null>(null);
  const [colorPanel, setColorPanel] = useState<null | "color" | "fill" | "border">(null);
  const [linkPanel, setLinkPanel] = useState<{ draft: string; invalid: boolean } | null>(null);
  const [notePanel, setNotePanel] = useState<{ draft: string } | null>(null);
  const [condOpen, setCondOpen] = useState(false);
  const [entryOpen, setEntryOpen] = useState(false);
  /** The column whose filter the panel shows; -1 when there is no table to filter. */
  const [filterCol, setFilterCol] = useState<number | null>(null);
  const [namesOpen, setNamesOpen] = useState(false);
  const [filterNote, setFilterNote] = useState<string | null>(null);
  /** What a cell's rule refused, or kept with a warning. */
  const [refused, setRefused] = useState<{ cell: string; value: string; rule: Validation; kept: boolean } | null>(null);
  const listRef = useRef<HTMLSelectElement>(null);
  const [borderLine, setBorderLine] = useState<BorderStyle>("thin");
  const [borderColor, setBorderColor] = useState("");
  const [findNote, setFindNote] = useState<string | null>(null);
  const findRef = useRef<HTMLInputElement>(null);
  const linkRef = useRef<HTMLInputElement>(null);
  const noteRef = useRef<HTMLTextAreaElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const colHeadRef = useRef<HTMLDivElement>(null);
  const rowHeadRef = useRef<HTMLDivElement>(null);
  const barRef = useRef<HTMLInputElement>(null);
  const cellInputRef = useRef<HTMLInputElement>(null);
  const editRef = useRef<Editing | null>(null);
  const clip = useRef<{ text: string; block: string[][]; row: number; col: number; shift: boolean; look: CopiedLook; /** Where each copied row was, when a filter hid others between them. */ from?: number[] } | null>(null);
  /** Takes the paste of Ctrl+Shift+V (values only): browsers send that one only to text fields. */
  const plainRef = useRef<HTMLTextAreaElement>(null);
  const drag = useRef(false);
  /** The cells the selection is being dragged over to by its corner, to fill them; null when only held. */
  const [fillTo, setFillTo] = useState<MergedRange | null>(null);
  const filling = useRef<{ to: MergedRange | null } | null>(null);
  /** Whether the mouse was last pressed on that corner: the grid takes the clicks then, since it holds the pointer. */
  const onCorner = useRef(false);
  const pointerType = useRef("mouse");

  const calc = useMemo(() => new Calculator(book), [book]);
  const knownNames = useMemo(() => nameSet(book.names), [book.names]);
  const cond = useMemo(() => new Conditional(book, calc, sheet), [book, calc, sheet]);
  // Their range is one of the sheet they were opened on.
  const [panelSheet, setPanelSheet] = useState(sheet);
  if (panelSheet !== sheet) {
    setPanelSheet(sheet);
    setSorting(null);
    setDupes(null);
  }
  const sortOpen = sorting !== null;
  useEffect(() => {
    if (sortOpen) sortFirstRef.current?.focus();
  }, [sortOpen]);
  const widthOpen = widthPanel !== null && widthPanel.axis !== "row";
  const heightOpen = widthPanel?.axis === "row";
  // The panel's field takes the focus when it opens, for columns or rows.
  const sizePanel = widthOpen ? "col" : heightOpen ? "row" : null;
  useEffect(() => {
    if (!sizePanel) return;
    widthInputRef.current?.focus();
    widthInputRef.current?.select();
  }, [sizePanel]);
  const findOpen = finding !== null;
  useEffect(() => {
    if (!findOpen) return;
    findRef.current?.focus();
    findRef.current?.select();
  }, [findOpen]);
  const linkOpen = linkPanel !== null;
  useEffect(() => {
    if (!linkOpen) return;
    linkRef.current?.focus();
    linkRef.current?.select();
  }, [linkOpen]);
  const noteOpen = notePanel !== null;
  useEffect(() => {
    if (noteOpen) noteRef.current?.focus();
  }, [noteOpen]);
  const cells = book.sheets[sheet]!.cells;
  const used = useMemo(() => sheetSize(book.sheets[sheet]!), [book, sheet]);
  // Merged cells: a selection grows to hold every merged range it touches, as in Excel.
  const merges = book.sheets[sheet]!.merges;
  const mergeOf = useMemo(() => mergeIndex(merges), [merges]);
  const mergeEnd = useMemo(() => (merges ?? []).reduce((e, m) => ({ row: Math.max(e.row, m.bottom + 1), col: Math.max(e.col, m.right + 1) }), { row: 0, col: 0 }), [merges]);
  const b = growToMerges(box(sel), merges);
  // Notes on empty cells may lie past the data.
  const styledGrid = book.sheets[sheet]!.styles;
  const styledEnd = useMemo(() => {
    const end = { row: 0, col: 0 };
    styledGrid?.forEach((line, r) =>
      line?.forEach((st, c) => {
        if (!st) return;
        end.row = r + 1;
        end.col = Math.max(end.col, c + 1);
      }),
    );
    // The rows and columns pictures lie over, at least by the default sizes.
    for (const p of book.sheets[sheet]!.pictures ?? []) {
      end.row = Math.max(end.row, p.row + Math.ceil((p.dy + p.height) / ROW_H));
      end.col = Math.max(end.col, p.col + Math.ceil((p.dx + p.width) / COL_W));
    }
    return end;
  }, [styledGrid, book, sheet]);
  const rows = Math.min(MAX_ROWS, Math.max(100, used.rows, b.bottom + 1, mergeEnd.row, styledEnd.row) + 50);
  const cols = Math.min(MAX_COLS, Math.max(26, used.cols, b.right + 1, mergeEnd.col, styledEnd.col) + 10);
  // What may be entered in the active cell, and the items its list offers.
  const entryRuleHere = validationAt(book.sheets[sheet], sel.row, sel.col);
  const offered = useMemo(() => (entryRuleHere && !entryRuleHere.noArrow ? listItems(book, calc, sheet, sel.row, sel.col, MAX_OFFERED) : null), [book, calc, sheet, sel.row, sel.col, entryRuleHere]);
  /* ----- column widths: each column's left edge, with the one being dragged at its live width ----- */
  const [resize, setResize] = useState<{ col: number; px: number } | null>(null);
  const resizeStart = useRef<{ col: number; x: number; px: number } | null>(null);
  const widths = book.sheets[sheet]!.widths;
  // Hidden rows and columns take no room.
  const hiddenRows = book.sheets[sheet]!.hiddenRows;
  const hiddenCols = book.sheets[sheet]!.hiddenCols;
  const hiddenRowSet = useMemo(() => new Set(hiddenRows ?? []), [hiddenRows]);
  // The rows a filter hides: what is done to the selection leaves them as they are.
  const filter = book.sheets[sheet]!.filter;
  const filteredSet = useMemo(() => new Set(filteredRows({ filter, hiddenRows })), [filter, hiddenRows]);
  const hiddenColSet = useMemo(() => new Set(hiddenCols ?? []), [hiddenCols]);
  // Grouped lines, and the groups opened and closed at each line's head.
  const outline = book.sheets[sheet]!.outline;
  const rowGroups = useMemo(() => groupsByLine(outline, "row"), [outline]);
  const colGroups = useMemo(() => groupsByLine(outline, "col"), [outline]);
  const levelsOf = (axis: "row" | "col") => (axis === "row" ? outline?.rows : outline?.cols) ?? [];
  const lefts = useMemo(() => {
    const out = [0];
    for (let c = 0; c < cols; c++) out.push(out[c]! + (hiddenColSet.has(c) ? 0 : resize?.col === c ? resize.px : widths?.[c] ? Math.max(4, widthToPx(widths[c]!)) : COL_W));
    return out;
  }, [widths, cols, resize, hiddenColSet]);
  const leftsRef = useRef(lefts);
  useLayoutEffect(() => {
    leftsRef.current = lefts;
  }, [lefts]);
  const colW = (c: number) => lefts[c + 1]! - lefts[c]!;
  /* ----- row heights: each row's top edge, with the one being dragged at its live height ----- */
  const [rowResize, setRowResize] = useState<{ row: number; px: number } | null>(null);
  const rowResizeStart = useRef<{ row: number; y: number; px: number } | null>(null);
  const heights = book.sheets[sheet]!.heights;
  const tops = useMemo(() => {
    const out = [0];
    for (let r = 0; r < rows; r++) out.push(out[r]! + (hiddenRowSet.has(r) ? 0 : rowResize?.row === r ? rowResize.px : heights?.[r] ? Math.max(4, heightToPx(heights[r]!)) : ROW_H));
    return out;
  }, [heights, rows, rowResize, hiddenRowSet]);
  const topsRef = useRef(tops);
  useLayoutEffect(() => {
    topsRef.current = tops;
  }, [tops]);
  const rowH = (r: number) => tops[r + 1]! - tops[r]!;
  /** The height from row `top` to row `bottom`, both included. */
  const spanH = (top: number, bottom: number) => tops[bottom + 1]! - tops[top]!;
  /* ----- frozen panes: rows at the top and columns at the left kept in view ----- */
  const freeze = book.sheets[sheet]!.freeze;
  const fr = Math.min(freeze?.rows ?? 0, rows - 1);
  const fc = Math.min(freeze?.cols ?? 0, cols - 1);
  const frozenH = tops[fr]!;
  const frozenW = lefts[fc]!;
  const frozenRef = useRef({ fr, fc });
  useLayoutEffect(() => {
    frozenRef.current = { fr, fc };
  }, [fr, fc]);
  /** The row at y pixels from the grid's top edge. */
  const rowAtY = (y: number) => {
    let lo = 0;
    let hi = rows - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (tops[mid]! <= y) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  };
  /** The column at x pixels from the grid's left edge. */
  const colAtX = (x: number) => {
    let lo = 0;
    let hi = cols - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (lefts[mid]! <= x) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  };

  const setEditing = (e: Editing | null) => {
    editRef.current = e;
    setEditingState(e);
  };
  // The sheet shown, whose protection an edit has to keep; edits that open files or lift it are free.
  const sheetRef = useRef(sheet);
  useLayoutEffect(() => {
    sheetRef.current = sheet;
  });
  const apply = useCallback((f: (bk: EditBook) => EditBook, free = false) => {
    const shown = sheetRef.current;
    setHistory((h) => {
      const cur = h.books[h.at]!;
      const next = f(cur);
      if (next === cur) return h;
      if (!free && next.sheets.length === cur.sheets.length && isBlocked(cur.sheets[shown], next.sheets[shown])) return { ...h, blocked: true };
      const books = [...h.books.slice(Math.max(0, h.at + 1 - HISTORY), h.at + 1), next];
      return { books, at: books.length - 1, blocked: false };
    });
    setDirty(true);
  }, []);
  const undo = () => setHistory((h) => (h.at > 0 ? { ...h, at: h.at - 1, blocked: false } : h));
  const redo = () => setHistory((h) => (h.at < h.books.length - 1 ? { ...h, at: h.at + 1, blocked: false } : h));
  const focusGrid = () => bodyRef.current?.focus({ preventScroll: true });

  /* ----- viewport ----- */

  useEffect(() => {
    const el = bodyRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setView({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const onScroll = () => {
    const el = bodyRef.current!;
    if (colHeadRef.current) colHeadRef.current.style.transform = `translateX(${-el.scrollLeft}px)`;
    if (rowHeadRef.current) rowHeadRef.current.style.transform = `translateY(${-el.scrollTop}px)`;
    setScroll({ top: el.scrollTop, left: el.scrollLeft });
  };
  // Keep the moving corner of the selection in view.
  useLayoutEffect(() => {
    const el = bodyRef.current;
    if (!el) return;
    const top = topsRef.current[sel.row2] ?? 0;
    const height = (topsRef.current[sel.row2 + 1] ?? top + ROW_H) - top;
    const left = leftsRef.current[sel.col2] ?? 0;
    const width = (leftsRef.current[sel.col2 + 1] ?? left + COL_W) - left;
    // Frozen lines are always in view; the others scroll out from under them.
    const { fr, fc } = frozenRef.current;
    const fh = topsRef.current[fr] ?? 0;
    const fw = leftsRef.current[fc] ?? 0;
    if (sel.row2 >= fr) {
      if (top - fh < el.scrollTop || height > el.clientHeight - fh) el.scrollTop = top - fh;
      else if (top + height > el.scrollTop + el.clientHeight) el.scrollTop = top + height - el.clientHeight;
    }
    if (sel.col2 >= fc) {
      if (left - fw < el.scrollLeft || width > el.clientWidth - fw) el.scrollLeft = left - fw;
      else if (left + width > el.scrollLeft + el.clientWidth) el.scrollLeft = left + width - el.clientWidth;
    }
  }, [sel.row2, sel.col2, sheet]);
  // Put the caret at the end when editing starts in a cell.
  const editKey = editing?.where === "cell" ? `${editing.sheet}:${editing.row}:${editing.col}` : null;
  useLayoutEffect(() => {
    const el = cellInputRef.current;
    if (!editKey || !el) return;
    el.focus({ preventScroll: true });
    el.setSelectionRange(el.value.length, el.value.length);
  }, [editKey]);
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  // The scrolling lines in view (those under the frozen ones are hidden by them).
  const r0 = Math.max(fr, rowAtY(scroll.top + frozenH) - 3);
  const r1 = Math.min(rows - 1, rowAtY(scroll.top + view.h) + 3);
  const c0 = Math.max(fc, colAtX(scroll.left + frozenW) - 1);
  const c1 = Math.min(cols - 1, colAtX(scroll.left + view.w) + 1);

  /* ----- selection and editing ----- */

  /** A single selected cell: a cell inside a merged range selects its top-left cell. */
  const pick = (row: number, col: number): Selection => {
    const m = mergeOf(row, col);
    return m ? single(m.top, m.left) : single(row, col);
  };
  /** Where a step from a cell starts: the far edge of its merged range in the step's direction. */
  const stepFrom = (row: number, col: number, dr: number, dc: number) => {
    const m = mergeOf(row, col);
    return m ? { row: dr > 0 ? m.bottom : dr < 0 ? m.top : row, col: dc > 0 ? m.right : dc < 0 ? m.left : col } : { row, col };
  };
  /** The nearest line that isn't hidden, on the way the selection moves (back the other way at the sheet's edge). */
  const shownLine = (i: number, from: number, hidden: Set<number>, max: number) => {
    if (!hidden.has(i)) return i;
    const dir = i >= from ? 1 : -1;
    for (let k = i; k >= 0 && k < max; k += dir) if (!hidden.has(k)) return k;
    for (let k = i; k >= 0 && k < max; k -= dir) if (!hidden.has(k)) return k;
    return i;
  };
  const go = (row: number, col: number, extend = false) => {
    row = shownLine(clamp(row, 0, MAX_ROWS - 1), extend ? sel.row2 : sel.row, hiddenRowSet, MAX_ROWS);
    col = shownLine(clamp(col, 0, MAX_COLS - 1), extend ? sel.col2 : sel.col, hiddenColSet, MAX_COLS);
    setSel((s) => (extend ? { ...s, row2: row, col2: col } : pick(row, col)));
  };
  const commit = (move?: [number, number]) => {
    const ed = editRef.current;
    if (!ed) return;
    const before = book.sheets[ed.sheet]?.cells[ed.row]?.[ed.col] ?? "";
    const raw = ed.draft === before ? before : normalizeInput(typedText(ed.draft, locale, before));
    const rule = raw !== before ? validationAt(book.sheets[ed.sheet], ed.row, ed.col) : undefined;
    if (rule && rule.lenient !== "off" && !allows(book, ed.sheet, ed.row, ed.col, raw)) {
      setRefused({ cell: cellName(ed.row, ed.col), value: ed.draft.slice(0, 60), rule, kept: !!rule.lenient });
      if (!rule.lenient) {
        // Enter keeps the cell open to change it; leaving the cell brings its old contents back.
        if (!move) setEditing(null);
        return;
      }
    } else setRefused(null);
    setEditing(null);
    apply((bk) => {
      const s = bk.sheets[ed.sheet];
      if (!s || (s.cells[ed.row]?.[ed.col] ?? "") === raw) return bk;
      return setCells(bk, ed.sheet, [{ row: ed.row, col: ed.col, raw }]);
    });
    if (move) go(ed.row + move[0], ed.col + move[1]);
    focusGrid();
  };
  const cancel = () => {
    setEditing(null);
    setRefused(null);
    focusGrid();
  };
  const startEdit = (mode: Editing["mode"], draft?: string, at: { row: number; col: number } = sel) => {
    if (isLocked(book.sheets[sheet], at.row, at.col)) return setHistory((h) => ({ ...h, blocked: true }));
    if (history.blocked) setHistory((h) => ({ ...h, blocked: false }));
    setEditing({ sheet, row: at.row, col: at.col, draft: draft ?? cells[at.row]?.[at.col] ?? "", mode, where: "cell" });
  };
  const clearSelection = () => {
    const edits: CellEdit[] = [];
    for (let r = b.top; r <= Math.min(b.bottom, cells.length - 1); r++) {
      if (filteredSet.has(r)) continue;
      const line = cells[r]!;
      for (let c = b.left; c <= Math.min(b.right, line.length - 1); c++) if (line[c] !== "") edits.push({ row: r, col: c, raw: "" });
    }
    if (edits.length) apply((bk) => setCells(bk, sheet, edits));
  };
  /* ----- cell formatting ----- */
  const activeStyle = book.sheets[sheet]!.styles?.[sel.row]?.[sel.col];
  /** Changes the formatting of the selected cells (at most a million of them): one step of undo. */
  const formatCells = (f: (s: CellStyle | undefined, row: number, col: number) => CellStyle | undefined) => {
    commit();
    const bottom = Math.min(b.bottom, b.top + Math.max(1, Math.floor(1_000_000 / (b.right - b.left + 1))) - 1);
    apply((bk) => setStyles(bk, sheet, b.top, b.left, bottom, b.right, (st, r, c) => (filteredSet.has(r) ? st : f(st, r, c))));
  };
  /** Bold, italic, underline or strikethrough on or off for the selection, by what the active cell has (as in Excel). */
  const toggleStyle = (key: "bold" | "italic" | "underline" | "strike") => {
    const on = !activeStyle?.[key];
    formatCells((st) => {
      const next: CellStyle = { ...st };
      next[key] = on ? true : undefined;
      return next;
    });
  };
  /** Aligns the selection; the active cell's own alignment again goes back to aligning by the value's type. */
  const alignCells = (align: "left" | "center" | "right") => {
    const value = activeStyle?.align === align ? undefined : align;
    formatCells((st) => ({ ...st, align: value }));
  };
  /** Moves the selection's text a step further from the edge it is aligned to, or back; other cells are aligned left for it, as in Excel. */
  const indentCells = (step: 1 | -1) =>
    formatCells((st) => (step < 0 && !st?.indent ? st : { ...st, align: st?.align === "right" ? "right" : "left", indent: Math.min(MAX_INDENT, (st?.indent ?? 0) + step) }));
  /** Places the selection's text at the top, middle or bottom (none) of its cells. */
  const valignCells = (valign: "top" | "middle" | undefined) => formatCells((st) => ({ ...st, valign }));
  /** Shows hidden rows or columns `from` to `to` again. */
  const showLines = (axis: "row" | "col", from: number, to: number) => {
    commit();
    apply((bk) => setHidden(bk, sheet, axis, from, to, false));
    focusGrid();
  };
  /** Hides the selection's rows or columns, moving the selection off them, or shows the hidden ones in it or all of them. */
  const hideLines = (kind: string) => {
    commit();
    if (kind === "rows" || kind === "cols") {
      const axis = kind === "rows" ? "row" : "col";
      const [from, to] = axis === "row" ? [b.top, b.bottom] : [b.left, b.right];
      const hidden = new Set(axis === "row" ? hiddenRowSet : hiddenColSet);
      for (let i = from; i <= to; i++) hidden.add(i);
      apply((bk) => setHidden(bk, sheet, axis, from, to, true));
      // The selection goes to the next line shown after them, or before them at the sheet's edge.
      const max = axis === "row" ? MAX_ROWS : MAX_COLS;
      let next = to + 1;
      while (next < max && hidden.has(next)) next++;
      if (next >= max) for (next = from - 1; next >= 0 && hidden.has(next); next--);
      if (next >= 0) setSel(axis === "row" ? pick(next, sel.col) : pick(sel.row, next));
    } else if (kind === "show-rows") apply((bk) => setHidden(bk, sheet, "row", b.top, b.bottom, false));
    else if (kind === "show-cols") apply((bk) => setHidden(bk, sheet, "col", b.left, b.right, false));
    else if (kind === "show-all") apply((bk) => setHidden(setHidden(filter ? setFilter(bk, sheet, { ...filter, columns: [] }, new Calculator(bk)) : bk, sheet, "row", 0, MAX_ROWS - 1, false), sheet, "col", 0, MAX_COLS - 1, false));
    focusGrid();
  };
  /** Moves the selection off lines that are to be hidden, to the next one shown after them or before them. */
  const leaveLines = (axis: "row" | "col", gone: (i: number) => boolean) => {
    const [at, max, hidden] = axis === "row" ? [sel.row, MAX_ROWS, hiddenRowSet] : [sel.col, MAX_COLS, hiddenColSet];
    if (!gone(at)) return;
    const out = (i: number) => gone(i) || hidden.has(i);
    let next = at;
    while (next < max && out(next)) next++;
    if (next >= max) for (next = at; next >= 0 && out(next); next--);
    if (next >= 0) setSel(axis === "row" ? pick(next, sel.col) : pick(sel.row, next));
  };
  /** Closes a group, or opens it and those in it. */
  const toggleGroup = (axis: "row" | "col", g: LineGroup) => {
    commit();
    const closed = isClosed(g, axis === "row" ? hiddenRowSet : hiddenColSet);
    if (!closed) leaveLines(axis, (i) => i >= g.from && i <= g.to);
    apply((bk) => showLevels(bk, sheet, axis, closed ? MAX_LEVEL + 1 : g.level, g.from, g.to));
    focusGrid();
  };
  /** Groups the selection's lines, takes them out of their group, or shows the groups down to a level ("row:2"). */
  const groupAs = (kind: string) => {
    commit();
    const [axis, what] = kind.split(":") as ["row" | "col", string];
    if (what === "add" || what === "drop") apply((bk) => groupLines(bk, sheet, axis, axis === "row" ? b.top : b.left, axis === "row" ? b.bottom : b.right, what === "add" ? 1 : -1));
    else {
      const levels = levelsOf(axis);
      leaveLines(axis, (i) => (levels[i] ?? 0) >= Number(what));
      apply((bk) => showLevels(bk, sheet, axis, Number(what)));
    }
    focusGrid();
  };
  /** Freezes the rows above and columns left of the active cell, the top row or first column, or none. */
  const freezeAt = (kind: string) => {
    const [r, c] = kind === "panes" ? [sel.row, sel.col] : kind === "row" ? [1, 0] : kind === "col" ? [0, 1] : [0, 0];
    commit();
    apply((bk) => setFreeze(bk, sheet, r, c));
    // The frozen lines are the sheet's first ones, so show them from the start.
    const el = bodyRef.current;
    if (el && (r || c)) {
      if (r) el.scrollTop = 0;
      if (c) el.scrollLeft = 0;
    }
    focusGrid();
  };
  /** Wraps the selection's text onto lines, or stops, by what the active cell has; rows grow to fit the wrapped text, as in Excel (none shrinks). */
  const toggleWrap = () => {
    const on = !activeStyle?.wrap;
    formatAndGrow((st) => ({ ...st, wrap: on ? true : undefined }));
  };
  /** Rotates the selection's text (0: level), rows growing to hold it. */
  const rotateCells = (value: string) => {
    const rotate: Rotation | undefined = tidyRotation(value === "stacked" ? value : Number(value));
    formatAndGrow((st) => ({ ...st, rotate }));
  };
  /** Formats the selection, then grows its rows to fit their text (none shrinks), in one step of undo. */
  const formatAndGrow = (f: (s: CellStyle | undefined) => CellStyle | undefined) => {
    commit();
    const bottom = Math.min(b.bottom, b.top + Math.max(1, Math.floor(1_000_000 / (b.right - b.left + 1))) - 1);
    const measure = measurer();
    apply((bk) => {
      let next = setStyles(bk, sheet, b.top, b.left, bottom, b.right, (st, r) => (filteredSet.has(r) ? st : f(st)));
      if (measure)
        for (let r = b.top; r <= Math.min(bottom, b.top + FIT_ROWS - 1, used.rows - 1); r++) {
          if (filteredSet.has(r)) continue;
          const px = textHeight(r, next.sheets[sheet]!.styles, measure);
          if (px > rowH(r)) next = setHeights(next, sheet, r, r, pxToHeight(px));
        }
      return next;
    });
  };
  /** A text size for the selection (none: the default), rows growing for larger text, as in Excel. */
  const setTextSize = (value: string) => formatAndGrow((st) => ({ ...st, size: value ? Number(value) : undefined }));
  /** A font for the selection (none: the default). */
  const setFontName = (value: string) => formatAndGrow((st) => ({ ...st, font: value || undefined }));
  /** Merges the selection into one cell, or splits the merged cells it touches. */
  const mergeSelection = () => {
    commit();
    if ((merges ?? []).some((m) => overlaps(m, b))) apply((bk) => unmergeCells(bk, sheet, b));
    else if ((b.bottom - b.top + 1) * (b.right - b.left + 1) <= MAX_BLOCK) apply((bk) => mergeCells(bk, sheet, b));
  };
  const selectionMerged = (merges ?? []).some((m) => overlaps(m, b));
  const setNumberFormat = (code: string) => formatCells((st) => ({ ...st, numFmt: code || undefined }));
  /** One more or one fewer decimal place: from the cell's format, or else from the decimals its number shows. */
  const stepDecimals = (step: 1 | -1) =>
    formatCells((st, r, c) => {
      let code = st?.numFmt;
      if (!code) {
        // A date or time without a format keeps it: decimal places don't apply.
        if (isoToSerial(cells[r]?.[c] ?? "")) return st;
        const v = calc.value(sheet, r, c);
        if (v !== null && typeof v !== "number") return st;
        const shown = typeof v === "number" ? (calc.display(sheet, r, c).split(".")[1] ?? "").replace(/e.*$/i, "").length : 0;
        code = shown ? `0.${"0".repeat(shown)}` : "0";
      }
      return { ...st, numFmt: changeDecimals(code, step) };
    });
  const openColor = (kind: "color" | "fill" | "border") => {
    setSorting(null);
    setDupes(null);
    setFinding(null);
    setWidthPanel(null);
    setLinkPanel(null);
    setNotePanel(null);
    setCondOpen(false);
    setEntryOpen(false);
    setFilterCol(null);
    setNamesOpen(false);
    setColorPanel(colorPanel === kind ? null : kind);
  };
  const closeColor = () => {
    setColorPanel(null);
    focusGrid();
  };
  /** Draws the chosen line on the edges of the selection a border button names, or takes the borders away. */
  const borderCells = (preset: BorderPreset) => {
    const line = borderValue(borderLine, borderColor || null);
    formatCells((st, r, c) => {
      const next: CellStyle = { ...st };
      if (preset === "none") for (const e of EDGES) delete next[e];
      const on: Record<Edge, boolean> = {
        borderTop: preset === "all" || ((preset === "outside" || preset === "top") && r === b.top),
        borderBottom: preset === "all" || ((preset === "outside" || preset === "bottom") && r === b.bottom),
        borderLeft: preset === "all" || ((preset === "outside" || preset === "left") && c === b.left),
        borderRight: preset === "all" || ((preset === "outside" || preset === "right") && c === b.right),
      };
      for (const e of EDGES) if (on[e]) next[e] = line;
      return next;
    });
    closeColor();
  };
  const colorCells = (kind: "color" | "fill", hex: string | null) => {
    formatCells((st) => {
      const next: CellStyle = { ...st };
      next[kind] = hex ?? undefined;
      return next;
    });
    closeColor();
  };
  const fill = (dir: "down" | "right") => {
    const edits: CellEdit[] = [];
    if ((b.bottom - b.top + 1) * (b.right - b.left + 1) > MAX_BLOCK) return;
    if (dir === "down")
      for (let c = b.left; c <= b.right; c++) {
        const src = cells[b.top]?.[c] ?? "";
        for (let r = b.top + 1; r <= b.bottom; r++) edits.push({ row: r, col: c, raw: isFormula(src) ? shiftFormula(src, r - b.top, 0) : src });
      }
    else
      for (let r = b.top; r <= b.bottom; r++) {
        const src = cells[r]?.[b.left] ?? "";
        for (let c = b.left + 1; c <= b.right; c++) edits.push({ row: r, col: c, raw: isFormula(src) ? shiftFormula(src, 0, c - b.left) : src });
      }
    const first = dir === "down" ? { ...b, bottom: b.top } : { ...b, right: b.left };
    const rest = dir === "down" ? { ...b, top: b.top + 1 } : { ...b, left: b.left + 1 };
    if (edits.length) apply((bk) => fillLook(setCells(bk, sheet, shownEdits(edits)), rest, (x, to) => pasteLook(x, sheet, { sheet: bk.sheets[sheet]!, box: first }, to, true)));
  };
  /** Edits for the rows a filter doesn't hide. */
  const shownEdits = (edits: CellEdit[]) => (filteredSet.size ? edits.filter((x) => !filteredSet.has(x.row)) : edits);
  /** Gives the shown rows of filled cells their look; with very many pieces only their contents are filled. */
  const fillLook = (bk: EditBook, to: MergedRange, paint: (bk: EditBook, to: MergedRange) => EditBook) => {
    const runs = shownRuns(bk.sheets[sheet]!, to.top, to.bottom);
    return runs.length > MAX_RUNS ? bk : runs.reduce((x, [top, bottom]) => paint(x, { ...to, top, bottom }), bk);
  };
  /** Fills the cells beside a block with the series it makes, or with its cells over again, their look too. */
  const fillFrom = (src: MergedRange, to: MergedRange) => {
    if ((to.bottom - to.top + 1) * (to.right - to.left + 1) > MAX_BLOCK) return;
    const edits: CellEdit[] = [];
    const down = to.left === src.left && to.right === src.right;
    const forward = down ? to.top > src.bottom : to.left > src.right;
    const [first, last] = down ? [src.top, src.bottom] : [src.left, src.right];
    const count = down ? to.bottom - to.top + 1 : to.right - to.left + 1;
    for (let line = down ? src.left : src.top; line <= (down ? src.right : src.bottom); line++) {
      const source = Array.from({ length: last - first + 1 }, (_, i) => (down ? cells[first + i]?.[line] : cells[line]?.[first + i]) ?? "");
      continueSeries(source, count, forward).forEach((f, k) => {
        const at = forward ? last + 1 + k : first - 1 - k;
        const raw = "raw" in f ? f.raw : source[f.copy]!;
        const move = "copy" in f && isFormula(raw) ? at - first - f.copy : 0;
        edits.push({ row: down ? at : line, col: down ? line : at, raw: move ? shiftFormula(raw, down ? move : 0, down ? 0 : move) : raw });
      });
    }
    apply((bk) => fillLook(setCells(bk, sheet, shownEdits(edits)), to, (x, part) => pasteLook(x, sheet, { sheet: bk.sheets[sheet]!, box: src }, part, false, { row: src.top, col: src.left })));
    setSel({ row: Math.min(src.top, to.top), col: Math.min(src.left, to.left), row2: Math.max(src.bottom, to.bottom), col2: Math.max(src.right, to.right) });
  };
  /** Continues the filled cells at the selection's start into the empty ones after them: down, or to the right. */
  const fillSeries = () => {
    if ((b.bottom - b.top + 1) * (b.right - b.left + 1) > MAX_BLOCK) return;
    let [bottom, right] = [b.top - 1, b.left - 1];
    for (let r = b.top; r <= b.bottom; r++)
      for (let c = b.left; c <= b.right; c++)
        if ((cells[r]?.[c] ?? "") !== "") {
          bottom = r;
          right = Math.max(right, c);
        }
    if (bottom < b.top) return;
    if (bottom < b.bottom) fillFrom({ ...b, bottom }, { ...b, top: bottom + 1 });
    else if (right < b.right) fillFrom({ ...b, right }, { ...b, left: right + 1 });
  };
  /** Double-clicking the selection's corner: down as far as the cells beside it are filled. */
  const fillAlong = () => {
    for (const c of [b.left - 1, b.right + 1]) {
      let end = b.bottom;
      while (c >= 0 && (cells[end + 1]?.[c] ?? "") !== "") end++;
      if (end > b.bottom) return fillFrom(b, { ...b, top: b.bottom + 1, bottom: end });
    }
  };
  /** Opens the panel for removing repeated rows, for the same range as sorting. */
  const openDupes = () => {
    openSort();
    setSorting(null);
    const range: Range = b.top === b.bottom && b.left === b.right ? currentRegion(cells, sel.row, sel.col) : { ...b };
    setDupes({ ...range, bottom: Math.max(range.top, Math.min(range.bottom, cells.length - 1)), right: Math.max(range.left, Math.min(range.right, sheetSize(book.sheets[sheet]!).cols - 1)) });
  };
  const closeDupes = () => {
    setDupes(null);
    focusGrid();
  };
  const removeDupes = (rows: Range, gone: number[]) => {
    apply((bk) => {
      const next = removeRows(bk, sheet, rows, gone);
      return next.sheets[sheet]!.filter?.columns.length ? refilter(next, sheet, new Calculator(next)) : next;
    });
    closeDupes();
  };
  const cellValue = useCallback((r: number, c: number) => calc.value(sheet, r, c), [calc, sheet]);
  /** Opens the sort panel for the selection, or for the block of data around a single selected cell. */
  const openSort = () => {
    commit();
    setDupes(null);
    setFinding(null);
    setWidthPanel(null);
    setColorPanel(null);
    setLinkPanel(null);
    setNotePanel(null);
    setCondOpen(false);
    setEntryOpen(false);
    setFilterCol(null);
    setNamesOpen(false);
    const range: Range = b.top === b.bottom && b.left === b.right ? currentRegion(cells, sel.row, sel.col) : { ...b };
    setSel({ row: range.top, col: range.left, row2: range.bottom, col2: range.right });
    setSorting({ range, header: looksLikeHeader(cells, range, (r, c) => calc.value(sheet, r, c)), keys: [{ col: clamp(sel.col, range.left, range.right) }] });
  };
  const closeSort = () => {
    setSorting(null);
    setDupes(null);
    focusGrid();
  };
  // Rows with merged cells can't be sorted, as in Excel.
  const sortBlocked = !!sorting && (merges ?? []).some((m) => overlaps(m, sorting.header ? { ...sorting.range, top: sorting.range.top + 1 } : sorting.range));
  /** Another column, the first one not used yet, to decide between equal rows. */
  const addSortKey = () => {
    if (!sorting) return;
    const { range, keys } = sorting;
    const col = Array.from({ length: range.right - range.left + 1 }, (_, i) => range.left + i).find((c) => !keys.some((k) => k.col === c));
    if (col !== undefined) setSorting({ ...sorting, keys: [...keys, { col }] });
  };
  const removeSortKey = (level: number) => {
    if (sorting) setSorting({ ...sorting, keys: sorting.keys.filter((_, i) => i !== level) });
    sortFirstRef.current?.focus();
  };
  /** Sorts by the chosen columns; `descending` is for a single one. */
  const doSort = (descending?: boolean) => {
    if (!sorting) return;
    const { range, header } = sorting;
    const keys = descending === undefined ? sorting.keys : [{ ...sorting.keys[0]!, descending }];
    const rows: Range = header ? { ...range, top: range.top + 1 } : range;
    if (sortBlocked) return;
    if (rows.bottom > rows.top && (rows.bottom - rows.top + 1) * (rows.right - rows.left + 1) <= MAX_BLOCK)
      apply((bk) => {
        const c = new Calculator(bk);
        const sorted = sortRange(bk, sheet, rows, keys, false, (r, col) => c.value(sheet, r, col), locale);
        // The rows a filter hides have moved.
        return sorted.sheets[sheet]!.filter?.columns.length ? refilter(sorted, sheet, new Calculator(sorted)) : sorted;
      });
    closeSort();
  };
  /* ----- filter ----- */
  const openFilter = () => {
    commit();
    setFinding(null);
    setSorting(null);
    setDupes(null);
    setWidthPanel(null);
    setColorPanel(null);
    setLinkPanel(null);
    setNotePanel(null);
    setCondOpen(false);
    setEntryOpen(false);
    setNamesOpen(false);
    if (filterCol !== null) return closeFilter();
    if (filter) return setFilterCol(clamp(sel.col, filter.range.left, filter.range.right));
    const range = filterRange(cells, b);
    if (range) {
      apply((bk) => setFilter(bk, sheet, { range, columns: [] }, new Calculator(bk)));
      setSel(single(range.top, clamp(sel.col, range.left, range.right)));
    }
    setFilterCol(range ? clamp(sel.col, range.left, range.right) : -1);
  };
  /** Opens the panel for names, closing the others. */
  const openNames = () => {
    commit();
    setFinding(null);
    setSorting(null);
    setDupes(null);
    setWidthPanel(null);
    setColorPanel(null);
    setLinkPanel(null);
    setNotePanel(null);
    setCondOpen(false);
    setEntryOpen(false);
    setFilterCol(null);
    setNamesOpen(!namesOpen);
  };
  const closeFilter = () => {
    setFilterCol(null);
    setNamesOpen(false);
    focusGrid();
  };
  const changeFilter = (next: SheetFilter | null) => {
    apply((bk) => setFilter(bk, sheet, next, new Calculator(bk)));
    // The header row is always in view of its table; the selected row may be hidden now.
    if (filter && sel.row > filter.range.top && sel.row <= filter.range.bottom) setSel(single(filter.range.top, sel.col));
  };
  /* ----- column widths ----- */
  /** A column's width fitted to the text it shows (the default width when it shows none). */
  /** What a cell shows: its value, in its number format if it has one. */
  const shownText = (r: number, c: number) => {
    const v = calc.value(sheet, r, c);
    const code = book.sheets[sheet]!.styles?.[r]?.[c]?.numFmt;
    return (typeof v === "number" && code && formatNumber(v, code, locale)?.text) || calc.display(sheet, r, c);
  };
  const fitWidth = (c: number, measure: CanvasRenderingContext2D, family: string) => {
    let widest = 0;
    const styles = book.sheets[sheet]!.styles;
    for (let r = 0; r < Math.min(used.rows, FIT_ROWS); r++) {
      // A merged cell spanning columns is left out, as in Excel.
      const m = mergeOf(r, c);
      if (!cells[r]?.[c] || (m && m.left !== m.right)) continue;
      measure.font = cellFont(styles?.[r]?.[c], family);
      const turned = styles?.[r]?.[c];
      if (turned?.rotate) widest = Math.max(widest, rotatedIn(shownText(r, c), turned).width);
      else for (const line of shownText(r, c).split("\n")) widest = Math.max(widest, measure.measureText(line).width + indentPx(styles?.[r]?.[c]));
    }
    // The cell's padding on both sides, and a little room.
    return widest ? pxToWidth(Math.ceil(widest) + 16) : 0;
  };
  const fitColumns = (from: number, to: number) => {
    const measure = document.createElement("canvas").getContext("2d");
    if (!measure || !bodyRef.current) return;
    const family = getComputedStyle(bodyRef.current).fontFamily;
    const fitted = Array.from({ length: to - from + 1 }, (_, i) => fitWidth(from + i, measure, family));
    apply((bk) => fitted.reduce((out, w, i) => setWidths(out, sheet, from + i, from + i, w), bk));
  };
  const startResize = (e: PointerEvent<HTMLDivElement>, c: number) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    commit();
    e.currentTarget.setPointerCapture(e.pointerId);
    resizeStart.current = { col: c, x: e.clientX, px: colW(c) };
    setResize({ col: c, px: colW(c) });
  };
  const draggedPx = (e: PointerEvent<HTMLDivElement>, st: { x: number; px: number }) => clamp(Math.round(st.px + e.clientX - st.x), 4, widthToPx(MAX_COL_WIDTH));
  const moveResize = (e: PointerEvent<HTMLDivElement>) => {
    const st = resizeStart.current;
    if (st) setResize({ col: st.col, px: draggedPx(e, st) });
  };
  const endResize = (e: PointerEvent<HTMLDivElement>) => {
    const st = resizeStart.current;
    if (!st) return;
    resizeStart.current = null;
    setResize(null);
    const px = draggedPx(e, st);
    if (px !== st.px) apply((bk) => setWidths(bk, sheet, st.col, st.col, pxToWidth(px)));
    focusGrid();
  };
  /** A canvas to measure text in the grid's font. */
  const measurer = () => {
    const ctx = document.createElement("canvas").getContext("2d");
    return ctx && bodyRef.current ? { ctx, family: getComputedStyle(bodyRef.current).fontFamily } : null;
  };
  /**
   * The height in pixels a row's text needs: the lines of its wrapped text, or one line of its
   * largest text (0 when it has neither); merged cells are left out, as in Excel.
   */
  const textHeight = (r: number, styles: StyleGrid | undefined, { ctx, family }: { ctx: CanvasRenderingContext2D; family: string }) => {
    let px = 0;
    const line = cells[r] ?? [];
    for (let c = 0; c < line.length; c++) {
      const st = styles?.[r]?.[c];
      if (!st || !(st.wrap || st.size || st.rotate) || !line[c] || mergeOf(r, c)) continue;
      const size = textPx(st);
      if (st.rotate) px = Math.max(px, rotatedIn(shownText(r, c), st).height + 2 * WRAP_PAD);
      else if (st.wrap) {
        ctx.font = cellFont(st, family);
        const lines = wrappedLines(shownText(r, c), colW(c) - 12 - indentPx(st), (s) => ctx.measureText(s).width);
        px = Math.max(px, lines * wrapLine(size) + 2 * WRAP_PAD);
      } else px = Math.max(px, lineFor(size));
    }
    return px;
  };
  /** Rows fitted to their wrapped and large text, or given the default height when they have none. */
  const fitRows = (from: number, to: number) => {
    const measure = measurer();
    if (!measure) return;
    const styles = book.sheets[sheet]!.styles;
    const fitted = Array.from({ length: to - from + 1 }, (_, i) => {
      const px = textHeight(from + i, styles, measure);
      return px > ROW_H ? pxToHeight(px) : 0;
    });
    apply((bk) => fitted.reduce((out, h, i) => setHeights(out, sheet, from + i, from + i, h), bk));
  };
  const startRowResize = (e: PointerEvent<HTMLDivElement>, r: number) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    commit();
    e.currentTarget.setPointerCapture(e.pointerId);
    rowResizeStart.current = { row: r, y: e.clientY, px: rowH(r) };
    setRowResize({ row: r, px: rowH(r) });
  };
  const draggedRowPx = (e: PointerEvent<HTMLDivElement>, st: { y: number; px: number }) => clamp(Math.round(st.px + e.clientY - st.y), 4, heightToPx(MAX_ROW_HEIGHT));
  const moveRowResize = (e: PointerEvent<HTMLDivElement>) => {
    const st = rowResizeStart.current;
    if (st) setRowResize({ row: st.row, px: draggedRowPx(e, st) });
  };
  const endRowResize = (e: PointerEvent<HTMLDivElement>) => {
    const st = rowResizeStart.current;
    if (!st) return;
    rowResizeStart.current = null;
    setRowResize(null);
    const px = draggedRowPx(e, st);
    if (px !== st.px) apply((bk) => setHeights(bk, sheet, st.row, st.row, pxToHeight(px)));
    focusGrid();
  };
  const openHeight = () => {
    commit();
    setFinding(null);
    setSorting(null);
    setDupes(null);
    setColorPanel(null);
    setLinkPanel(null);
    setNotePanel(null);
    setCondOpen(false);
    setEntryOpen(false);
    setFilterCol(null);
    setNamesOpen(false);
    // The panel changes every selected row.
    const current = heights?.[sel.row] || DEFAULT_ROW_HEIGHT;
    setWidthPanel({ axis: "row", from: b.top, to: b.bottom, draft: String(current), invalid: false });
  };
  const openWidth = () => {
    commit();
    setFinding(null);
    setSorting(null);
    setDupes(null);
    setColorPanel(null);
    setLinkPanel(null);
    setNotePanel(null);
    setCondOpen(false);
    setEntryOpen(false);
    setFilterCol(null);
    setNamesOpen(false);
    // The panel changes every selected column.
    const current = widths?.[sel.col] || pxToWidth(COL_W);
    setWidthPanel({ from: b.left, to: b.right, draft: String(Math.round(current * 100) / 100), invalid: false });
  };
  const closeWidth = () => {
    setWidthPanel(null);
    focusGrid();
  };
  const applyWidth = (how: "set" | "fit" | "default") => {
    if (!widthPanel) return;
    const { from, to, draft } = widthPanel;
    if (widthPanel.axis === "row") {
      if (how === "fit") fitRows(from, to);
      else if (how === "default") apply((bk) => setHeights(bk, sheet, from, to, 0));
      else {
        const h = Number(draft.replace(",", "."));
        if (!(h >= 1 && h <= MAX_ROW_HEIGHT)) return setWidthPanel({ ...widthPanel, invalid: true });
        apply((bk) => setHeights(bk, sheet, from, to, h));
      }
      return closeWidth();
    }
    if (how === "fit") fitColumns(from, to);
    else if (how === "default") apply((bk) => setWidths(bk, sheet, from, to, 0));
    else {
      const w = Number(draft.replace(",", "."));
      if (!(w >= 0.5 && w <= MAX_COL_WIDTH)) return setWidthPanel({ ...widthPanel, invalid: true });
      apply((bk) => setWidths(bk, sheet, from, to, w));
    }
    closeWidth();
  };

  /* ----- find and replace ----- */
  const findOpts = finding ? { matchCase: finding.matchCase, wholeCell: finding.wholeCell } : { matchCase: false, wholeCell: false };
  const matches = finding ? findMatches(cells, finding.query, findOpts).filter((m) => !filteredSet.has(m.row)) : [];
  const matchAt = matches.findIndex((m) => m.row === sel.row && m.col === sel.col);
  const openFind = (replacing: boolean) => {
    commit();
    setFindNote(null);
    setSorting(null);
    setDupes(null);
    setWidthPanel(null);
    setColorPanel(null);
    setLinkPanel(null);
    setNotePanel(null);
    setCondOpen(false);
    setEntryOpen(false);
    setFilterCol(null);
    setNamesOpen(false);
    setFinding((f) => (f ? { ...f, replacing: f.replacing || replacing } : { query: "", replacement: "", matchCase: false, wholeCell: false, replacing }));
    findRef.current?.focus();
    findRef.current?.select();
  };
  const closeFind = () => {
    setFinding(null);
    setFindNote(null);
    focusGrid();
  };
  /** Opens the link panel with the selection's link, closing the other panels. */
  const openLink = () => {
    commit();
    setFinding(null);
    setSorting(null);
    setDupes(null);
    setWidthPanel(null);
    setColorPanel(null);
    setNotePanel(null);
    setCondOpen(false);
    setEntryOpen(false);
    setFilterCol(null);
    setNamesOpen(false);
    setLinkPanel({ draft: book.sheets[sheet]!.styles?.[b.top]?.[b.left]?.link ?? "", invalid: false });
  };
  const closeLink = () => {
    setLinkPanel(null);
    focusGrid();
  };
  /** Takes the selection's links away. */
  const removeLink = () => {
    formatCells((st) => (st?.link ? { ...st, link: undefined } : st));
    closeLink();
  };
  /** Gives every selected cell the typed link (none when the field is empty). */
  const applyLink = () => {
    if (!linkPanel) return;
    if (!linkPanel.draft.trim()) return removeLink();
    const link = linkFromInput(linkPanel.draft);
    if (!link) return setLinkPanel({ ...linkPanel, invalid: true });
    formatCells((st) => ({ ...st, link }));
    closeLink();
  };
  // The active cell's note (its merged range's first cell's).
  const noteCell = { row: mergeOf(sel.row, sel.col)?.top ?? sel.row, col: mergeOf(sel.row, sel.col)?.left ?? sel.col };
  const activeNote = styledGrid?.[noteCell.row]?.[noteCell.col]?.note;
  /** Opens the note panel with the active cell's note, closing the other panels. */
  const openNote = () => {
    commit();
    setFinding(null);
    setSorting(null);
    setDupes(null);
    setWidthPanel(null);
    setColorPanel(null);
    setLinkPanel(null);
    setCondOpen(false);
    setEntryOpen(false);
    setFilterCol(null);
    setNamesOpen(false);
    setNotePanel({ draft: activeNote ?? "" });
  };
  const closeNote = () => {
    setNotePanel(null);
    setCondOpen(false);
    setEntryOpen(false);
    setFilterCol(null);
    setNamesOpen(false);
    focusGrid();
  };
  /** Opens the conditional formatting panel, closing the others. */
  const openCond = () => {
    commit();
    setFinding(null);
    setSorting(null);
    setDupes(null);
    setWidthPanel(null);
    setColorPanel(null);
    setLinkPanel(null);
    setNotePanel(null);
    setCondOpen(!condOpen);
    setEntryOpen(false);
    setFilterCol(null);
    setNamesOpen(false);
  };
  /** Opens the panel for what may be entered, closing the others. */
  const openEntry = () => {
    commit();
    setFinding(null);
    setSorting(null);
    setDupes(null);
    setWidthPanel(null);
    setColorPanel(null);
    setLinkPanel(null);
    setNotePanel(null);
    setCondOpen(false);
    setFilterCol(null);
    setNamesOpen(false);
    setEntryOpen(!entryOpen);
  };
  /** Gives the active cell a note; none takes its note away. */
  const applyNote = (text: string) => {
    apply((bk) => setStyles(bk, sheet, noteCell.row, noteCell.col, noteCell.row, noteCell.col, (st) => ({ ...st, note: text })));
    closeNote();
  };
  const findStep = (back: boolean) => {
    const next = stepMatch(matches, { row: sel.row, col: sel.col }, back);
    setFindNote(null);
    if (next) setSel(pick(next.row, next.col));
  };
  const replaceOne = () => {
    if (!finding) return;
    if (matchAt < 0) return findStep(false);
    const raw = cells[sel.row]![sel.col]!;
    const next = normalizeInput(replaceIn(raw, finding.query, finding.replacement, findOpts));
    if (next !== raw) apply((bk) => setCells(bk, sheet, [{ row: sel.row, col: sel.col, raw: next }]));
    // The next match after this cell, among the cells as they will be.
    const after = matches.filter((m) => m.row !== sel.row || m.col !== sel.col);
    const step = stepMatch(after, { row: sel.row, col: sel.col }, false);
    if (step) setSel(pick(step.row, step.col));
    setFindNote(null);
  };
  const replaceAll = () => {
    if (!finding || !matches.length) return;
    const edits: CellEdit[] = matches.map((m) => ({ ...m, raw: normalizeInput(replaceIn(cells[m.row]![m.col]!, finding.query, finding.replacement, findOpts)) }));
    apply((bk) => setCells(bk, sheet, edits));
    setFindNote(format(ui.findReplaced!, { count: edits.length }));
  };
  const lines = (axis: "row" | "col", insert: boolean) => {
    const at = axis === "row" ? b.top : b.left;
    const n = axis === "row" ? b.bottom - b.top + 1 : b.right - b.left + 1;
    setFilterNote(null);
    if (!insert && axis === "row" && filteredSet.size) {
      // Rows a filter hides stay: the shown ones go, piece by piece from the last.
      const runs = shownRuns(book.sheets[sheet]!, b.top, Math.min(b.bottom, Math.max(used.rows - 1, filter!.range.bottom)));
      if (runs.length > MAX_RUNS) return setFilterNote(ui.filterManyRows!);
      return apply((bk) => runs.reduceRight((x, [from, to]) => insertDelete(x, sheet, axis, from, from - to - 1), bk));
    }
    apply((bk) => {
      const next = insertDelete(bk, sheet, axis, at, insert ? n : -n);
      // A deleted column hides rows no more.
      return axis === "col" && !insert && next.sheets[sheet]!.filter?.columns.length ? refilter(next, sheet, new Calculator(next)) : next;
    });
  };
  /** Moves the sheet past its next visible neighbour. */
  const shownAt = (step: 1 | -1) => {
    let i = sheet + step;
    while (book.sheets[i]?.state) i += step;
    return book.sheets[i] ? i : -1;
  };
  const shiftSheet = (step: 1 | -1) => {
    const to = shownAt(step);
    if (to < 0) return;
    commit();
    apply((bk) => moveSheet(bk, sheet, to));
    setSheet(to);
  };
  /** The sheet to show when this one goes: the visible one before it, or else after it. */
  const beside = shownAt(-1) >= 0 ? shownAt(-1) : shownAt(1);
  const hiddenSheets = book.sheets.flatMap((s, i) => (s.state && i !== sheet ? [i] : []));
  const switchSheet = (i: number) => {
    commit();
    setHistory((h) => (h.blocked ? { ...h, blocked: false } : h));
    setProtectPanel(false);
    setPicked(-1);
    setSheet(i);
    setSel(single(0, 0));
    bodyRef.current?.scrollTo(0, 0);
  };

  const onGridKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.target !== bodyRef.current) return;
    const k = e.key;
    if (picked >= 0 && pictures?.[picked]) {
      if (k === "Delete" || k === "Backspace") {
        e.preventDefault();
        return deletePicture(picked);
      }
      if (!["Shift", "Control", "Alt", "Meta"].includes(k)) setPicked(-1);
      if (k === "Escape") return;
    }
    // Ctrl or Cmd shortcuts; Ctrl+Alt is AltGr on Windows keyboards and types characters.
    const shortcut = (e.ctrlKey || e.metaKey) && !(e.ctrlKey && e.altKey);
    const arrow = ARROWS[k];
    if (k === "ArrowDown" && e.altKey && offered) {
      e.preventDefault();
      listRef.current?.focus();
      try {
        listRef.current?.showPicker();
      } catch {
        // The list has the focus: arrow keys choose in it.
      }
      return;
    }
    if (shortcut && e.shiftKey && k.toLowerCase() === "v") {
      plainRef.current?.focus({ preventScroll: true });
      // Back to the grid, also when nothing was pasted.
      setTimeout(() => document.activeElement === plainRef.current && focusGrid(), 300);
      return;
    }
    if (arrow) {
      e.preventDefault();
      // A selection grows from the edge of what it already holds; a cell steps out of its merged range.
      const from = e.shiftKey
        ? {
            row: arrow[0] > 0 && sel.row2 >= sel.row ? b.bottom : arrow[0] < 0 && sel.row2 <= sel.row ? b.top : sel.row2,
            col: arrow[1] > 0 && sel.col2 >= sel.col ? b.right : arrow[1] < 0 && sel.col2 <= sel.col ? b.left : sel.col2,
          }
        : stepFrom(sel.row, sel.col, arrow[0], arrow[1]);
      const fromR = shortcut ? (e.shiftKey ? sel.row2 : sel.row) : from.row;
      const fromC = shortcut ? (e.shiftKey ? sel.col2 : sel.col) : from.col;
      if (shortcut) {
        const r = arrow[0] < 0 ? 0 : arrow[0] > 0 ? Math.max(used.rows - 1, fromR) : fromR;
        const c = arrow[1] < 0 ? 0 : arrow[1] > 0 ? Math.max(used.cols - 1, fromC) : fromC;
        go(r, c, e.shiftKey);
      } else go(fromR + arrow[0], fromC + arrow[1], e.shiftKey);
      return;
    }
    const page = Math.max(1, Math.floor(view.h / ROW_H) - 1);
    if (k === "PageDown" || k === "PageUp") {
      e.preventDefault();
      go((e.shiftKey ? sel.row2 : sel.row) + (k === "PageDown" ? page : -page), e.shiftKey ? sel.col2 : sel.col, e.shiftKey);
    } else if (k === "Home") {
      e.preventDefault();
      go(shortcut ? 0 : sel.row, 0, e.shiftKey);
    } else if (k === "End" && shortcut) {
      e.preventDefault();
      go(Math.max(0, used.rows - 1), Math.max(0, used.cols - 1), e.shiftKey);
    } else if (k === "Enter") {
      e.preventDefault();
      const step = e.shiftKey ? -1 : 1;
      go(stepFrom(sel.row, sel.col, step, 0).row + step, sel.col);
    } else if (k === "Tab") {
      e.preventDefault();
      const step = e.shiftKey ? -1 : 1;
      go(sel.row, stepFrom(sel.row, sel.col, 0, step).col + step);
    } else if (k === "F2" && e.shiftKey) {
      e.preventDefault();
      openNote();
    } else if (k === "F2") {
      e.preventDefault();
      startEdit("edit");
    } else if (k === "Delete" || k === "Backspace") {
      e.preventDefault();
      clearSelection();
    } else if (shortcut) {
      const lower = k.toLowerCase();
      if (lower === "z") {
        e.preventDefault();
        if (e.shiftKey) redo();
        else undo();
      } else if (lower === "y") {
        e.preventDefault();
        redo();
      } else if (lower === "a") {
        e.preventDefault();
        setSel({ row: 0, col: 0, row2: Math.max(0, used.rows - 1), col2: Math.max(0, used.cols - 1) });
      } else if (lower === "d") {
        e.preventDefault();
        fill("down");
      } else if (lower === "b" || lower === "i" || lower === "u") {
        e.preventDefault();
        toggleStyle(lower === "b" ? "bold" : lower === "i" ? "italic" : "underline");
      } else if (lower === "f" || lower === "h") {
        e.preventDefault();
        openFind(lower === "h");
      } else if (lower === "k") {
        e.preventDefault();
        openLink();
      }
    } else if (k.length === 1) {
      e.preventDefault();
      startEdit("type", k);
    }
  };
  const onEditorKey = (e: KeyboardEvent<HTMLInputElement>) => {
    const ed = editRef.current;
    if (!ed) return;
    if (e.key === "Enter") {
      e.preventDefault();
      commit([e.shiftKey ? -1 : 1, 0]);
    } else if (e.key === "Tab") {
      e.preventDefault();
      commit([0, e.shiftKey ? -1 : 1]);
    } else if (e.key === "Escape") {
      e.preventDefault();
      cancel();
    } else if (ARROWS[e.key] && ed.mode === "type" && ed.where === "cell" && !e.shiftKey && !isFormula(ed.draft)) {
      e.preventDefault();
      commit(ARROWS[e.key]);
    }
  };
  const onDraft = (draft: string) => {
    if (editRef.current) setEditing({ ...editRef.current, draft });
  };

  /* ----- mouse and touch ----- */

  const cellAt = (e: { clientX: number; clientY: number }, insideOnly: boolean) => {
    const el = bodyRef.current!;
    const rect = el.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    if (insideOnly && (x < 0 || y < 0 || x >= el.clientWidth || y >= el.clientHeight)) return null;
    // Frozen rows and columns don't scroll.
    return { row: rowAtY(y < frozenH ? y : y + el.scrollTop), col: colAtX(x < frozenW ? x : x + el.scrollLeft) };
  };
  /* ----- pictures ----- */
  const pictures = book.sheets[sheet]!.pictures;
  const changePicture = (i: number, change: Partial<SheetPicture>) => apply((bk) => setPictures(bk, sheet, (list) => list.map((p, k) => (k === i ? (tidyPicture({ ...p, ...change }) ?? p) : p))));
  const deletePicture = (i: number) => {
    apply((bk) => setPictures(bk, sheet, (list) => list.filter((_, k) => k !== i)));
    setPicked(-1);
    focusGrid();
  };
  const addPictures = async (files: File[]) => {
    const added: SheetPicture[] = [];
    let bad = "";
    for (const f of files) {
      const p = f.size <= MAX_PICTURE ? await pictureOf(f) : null;
      // At most as large as fits the view, in its own proportions.
      const scale = p ? Math.min(1, 480 / p.w, 360 / p.h) : 1;
      const tidy = p && tidyPicture({ row: sel.row, col: sel.col, dx: added.length * 16, dy: added.length * 16, width: p.w * scale, height: p.h * scale, bytes: p.bytes });
      if (tidy) added.push(tidy);
      else bad = f.name;
    }
    setError(bad ? format(ui.pictureBad!, { name: bad }) : null);
    if (!added.length) return;
    apply((bk) => setPictures(bk, sheet, (list) => [...list, ...added].slice(0, MAX_PICTURES)));
    setPicked(Math.min(MAX_PICTURES, (pictures?.length ?? 0) + added.length) - 1);
  };
  /** A chart as SVG for a box of a size. */
  const drawChart = (chart: SheetChart, width: number, height: number) => chartSvg(chart, chartData(book, calc, chart, locale), width, height, locale);
  /** A chart of the selected cells, or of those around the active one. */
  const addChart = () => {
    commit();
    const one = b.top === b.bottom && b.left === b.right;
    const area = one ? areaAround(book, sheet, sel.row, sel.col) : b;
    const chart = chartFromRange(book, calc, sheet, area);
    setError(chart ? null : ui.chartEmpty!);
    // Beside its cells, where there is room.
    const col = Math.min(area.right, used.cols - 1) + 1;
    const p = chart && tidyPicture({ row: area.top, col: Math.min(MAX_COLS - 1, Math.max(0, col)), dx: 12, dy: 4, width: 480, height: 288, bytes: NO_FILE, chart });
    if (!p || (pictures?.length ?? 0) >= MAX_PICTURES) return;
    apply((bk) => setPictures(bk, sheet, (list) => [...list, p]));
    setPicked(pictures?.length ?? 0);
  };
  const pickedChart = pictures?.[picked]?.chart;
  const pickedArea = pickedChart && chartArea(pickedChart);
  const areaText = pickedArea ? `${pickedArea.sheet.toLowerCase() === book.sheets[sheet]!.name.toLowerCase() ? "" : sheetPrefix(pickedArea.sheet)}${cellName(pickedArea.top, pickedArea.left)}:${cellName(pickedArea.bottom, pickedArea.right)}` : "";
  /** Other cells for a chart; its colours stay. */
  const chartCells = (text: string): boolean => {
    const src = text.trim().replace(/^=/, "");
    const at = chartRange(`=${src}`) ?? chartRange(`=${sheetPrefix(book.sheets[sheet]!.name)}${src}`);
    const si = at ? book.sheets.findIndex((s) => s.name.toLowerCase() === at.sheet.toLowerCase()) : -1;
    const series = at && si >= 0 && pickedChart ? seriesFromRange(book, calc, si, at, pickedChart.type === "scatter") : null;
    if (!series || !pickedChart) return false;
    const kept = series.map((s, i) => {
      const { color, points, line, second } = pickedChart.series[i] ?? {};
      return { ...s, ...(color ? { color } : {}), ...(points ? { points } : {}), ...(line ? { line } : {}), ...(second ? { second } : {}) };
    });
    changePicture(picked, { chart: { ...pickedChart, series: kept } });
    return true;
  };
  /** Where a picture is drawn, with the drag going on counted in. */
  const pictureBox = (p: SheetPicture, i: number) => {
    const move = i === picked ? pictureMove : null;
    const [x, y] = [lefts[Math.min(p.col, cols)]! + (colW(Math.min(p.col, cols - 1)) ? p.dx : 0), tops[Math.min(p.row, rows)]! + (rowH(Math.min(p.row, rows - 1)) ? p.dy : 0)];
    const width = move?.size ? Math.max(MIN_SIDE, p.width + move.x) : p.width;
    return { left: Math.max(0, x + (move && !move.size ? move.x : 0)), top: Math.max(0, y + (move && !move.size ? move.y : 0)), width, height: p.chart ? Math.max(MIN_SIDE, p.height + (move?.size ? move.y : 0)) : (p.height * width) / p.width };
  };
  const dropPicture = (i: number) => {
    const at = pictureBox(pictures![i]!, i);
    const move = pictureMove;
    pictureStart.current = null;
    setPictureMove(null);
    if (!move || (!move.x && !move.y)) return;
    if (move.size) return changePicture(i, { width: at.width, height: at.height });
    const [row, col] = [rowAtY(at.top), colAtX(at.left)];
    changePicture(i, { row, col, dx: at.left - lefts[col]!, dy: at.top - tops[row]! });
  };
  const paintPictures = (region: string, ra: number, rb: number, ca: number, cb: number) =>
    (pictures ?? []).map((p, i) => {
      if (hiddenRowSet.has(p.row) || hiddenColSet.has(p.col)) return null;
      const at = pictureBox(p, i);
      if (at.top > tops[rb + 1]! || at.top + at.height < tops[ra]! || at.left > lefts[cb + 1]! || at.left + at.width < lefts[ca]!) return null;
      const image = cropBox(p);
      const start = (size: boolean) => (e: PointerEvent<HTMLDivElement>) => {
        e.stopPropagation();
        if (e.button !== 0) return;
        e.preventDefault();
        commit();
        focusGrid();
        setPicked(i);
        if (e.pointerType !== "mouse") return;
        pictureStart.current = { x: e.clientX, y: e.clientY };
        setPictureMove({ x: 0, y: 0, size });
        e.currentTarget.setPointerCapture(e.pointerId);
      };
      const drag = {
        onPointerMove: (e: PointerEvent<HTMLDivElement>) => {
          const from = pictureStart.current;
          if (from) setPictureMove((m) => m && { ...m, x: e.clientX - from.x, y: e.clientY - from.y });
        },
        onPointerUp: () => {
          if (pictureStart.current) dropPicture(i);
        },
        onPointerCancel: () => {
          pictureStart.current = null;
          setPictureMove(null);
        },
      };
      // For a mouse or a finger; from the keyboard there is the list of pictures under the grid.
      return (
        <div
          key={`p${i}`}
          className={`absolute z-[3] cursor-move ${i === picked ? "outline-2 outline-[var(--color-accent)]" : ""}`}
          style={{ ...at, transform: p.turn ? `rotate(${p.turn}deg)` : undefined }}
          aria-hidden="true"
          title={p.alt}
          onPointerDown={start(false)}
          {...drag}
          onClick={(e) => e.stopPropagation()}
          onDoubleClick={(e) => e.stopPropagation()}
          data-testid={region === "br" ? `sheet-picture-${i}` : undefined}
        >
          <div className="absolute inset-0 overflow-hidden">
            {p.chart ? (
              <div className="h-full w-full [&>svg]:block" dangerouslySetInnerHTML={{ __html: drawChart(p.chart, at.width, at.height) }} />
            ) : (
              // eslint-disable-next-line @next/next/no-img-element -- a file the user opened
              <img src={pictureUrl(p.bytes)} alt="" draggable={false} className="absolute max-w-none" style={{ left: `${image.left * 100}%`, top: `${image.top * 100}%`, width: `${image.width * 100}%`, height: `${image.height * 100}%` }} />
            )}
          </div>
          {i === picked && <div className="border-surface absolute -right-1.5 -bottom-1.5 h-3 w-3 cursor-nwse-resize border bg-[var(--color-accent)]" onPointerDown={start(true)} {...drag} data-testid={region === "br" ? "sheet-picture-size" : undefined} />}
        </div>
      );
    });

  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    setPicked(-1);
    pointerType.current = e.pointerType;
    onCorner.current = false;
    if (e.target === cellInputRef.current || e.pointerType !== "mouse" || e.button !== 0) return;
    const hit = cellAt(e, true);
    if (!hit) return;
    e.preventDefault();
    commit();
    focusGrid();
    setSel((s) => (e.shiftKey ? { ...s, row2: hit.row, col2: hit.col } : pick(hit.row, hit.col)));
    drag.current = true;
    bodyRef.current!.setPointerCapture(e.pointerId);
  };
  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    if (filling.current) {
      const hit = cellAt(e, false)!;
      const el = bodyRef.current!;
      const rect = el.getBoundingClientRect();
      // Past the edge, the grid scrolls along.
      if (e.clientY > rect.top + el.clientHeight) el.scrollTop += ROW_H;
      else if (e.clientY < rect.top) el.scrollTop -= ROW_H;
      if (e.clientX > rect.left + el.clientWidth) el.scrollLeft += ROW_H;
      else if (e.clientX < rect.left) el.scrollLeft -= ROW_H;
      const ways: [number, MergedRange][] = [
        [hit.row - b.bottom, { ...b, top: b.bottom + 1, bottom: hit.row }],
        [b.top - hit.row, { ...b, top: hit.row, bottom: b.top - 1 }],
        [hit.col - b.right, { ...b, left: b.right + 1, right: hit.col }],
        [b.left - hit.col, { ...b, left: hit.col, right: b.left - 1 }],
      ];
      const way = ways.reduce((x, y) => (y[0] > x[0] ? y : x));
      filling.current.to = way[0] > 0 ? way[1] : null;
      setFillTo(filling.current.to);
      return;
    }
    if (!drag.current) return;
    const hit = cellAt(e, false)!;
    setSel((s) => (s.row2 === hit.row && s.col2 === hit.col ? s : { ...s, row2: hit.row, col2: hit.col }));
  };
  const onClick = (e: MouseEvent<HTMLDivElement>) => {
    if (pointerType.current === "mouse" || e.target === cellInputRef.current) return;
    const hit = cellAt(e, true);
    if (!hit) return;
    commit();
    setSel(pick(hit.row, hit.col));
  };
  const onDoubleClick = (e: MouseEvent<HTMLDivElement>) => {
    if (onCorner.current) return fillAlong();
    if (e.target === cellInputRef.current) return;
    const hit = cellAt(e, true);
    if (!hit) return;
    const at = pick(hit.row, hit.col);
    setSel(at);
    startEdit("edit", undefined, { row: at.row, col: at.col });
  };
  const selectLine = (axis: "row" | "col", i: number, extend: boolean) => {
    commit();
    focusGrid();
    if (axis === "col") setSel((s) => (extend ? { row: 0, col: s.col, row2: rows - 1, col2: i } : { row: 0, col: i, row2: rows - 1, col2: i }));
    else setSel((s) => (extend ? { row: s.row, col: 0, row2: i, col2: cols - 1 } : { row: i, col: 0, row2: i, col2: cols - 1 }));
  };

  /* ----- clipboard ----- */

  const onCopy = (e: ClipboardEvent<HTMLDivElement>, cut = false) => {
    if (e.target !== bodyRef.current) return;
    e.preventDefault();
    const { styles } = book.sheets[sheet]!;
    // Formatted cells count too, also empty ones.
    const bottom = Math.min(b.bottom, Math.max(b.top, used.rows - 1, (styles?.length ?? 0) - 1));
    const right = Math.min(b.right, Math.max(b.left, used.cols - 1, (styles ?? []).reduce((w, line) => Math.max(w, line.length), 0) - 1));
    if ((bottom - b.top + 1) * (right - b.left + 1) > MAX_BLOCK) return;
    const block: string[][] = [];
    const shown: string[][] = [];
    // Rows a filter hides aren't copied.
    const runs = filteredSet.size ? shownRuns(book.sheets[sheet]!, b.top, bottom) : [[b.top, bottom] as [number, number]];
    const from = runs.flatMap(([a, z]) => Array.from({ length: z - a + 1 }, (_, i) => a + i));
    if (!from.length || (cut && runs.length > MAX_RUNS)) return setFilterNote(from.length ? ui.filterManyRows! : null);
    for (const r of from) {
      const rawLine: string[] = [];
      const shownLine: string[] = [];
      for (let c = b.left; c <= right; c++) {
        rawLine.push(cells[r]?.[c] ?? "");
        shownLine.push(calc.display(sheet, r, c));
      }
      block.push(rawLine);
      shown.push(shownLine);
    }
    const text = writeCsv(shown, { delimiter: "\t", lineEnding: "\r\n" }).replace(/\r\n$/, "");
    e.clipboardData.setData("text/plain", text);
    const box = { top: b.top, left: b.left, bottom, right };
    const parts = from.length < bottom - b.top + 1;
    clip.current = { text, block, row: from[0]!, col: b.left, shift: !cut, look: parts ? withoutFiltered(book.sheets[sheet]!, box, runs) : { sheet: book.sheets[sheet]!, box }, ...(parts ? { from } : {}) };
    if (cut)
      apply((bk) =>
        runs.reduce(
          (x, [top, last]) => clearLook(x, sheet, { ...box, top, bottom: last }),
          setCells(bk, sheet, block.flatMap((line, r) => line.flatMap((raw, c) => (raw === "" ? [] : [{ row: from[r]!, col: b.left + c, raw: "" }])))),
        ),
      );
  };
  const onPaste = (e: ClipboardEvent<HTMLElement>) => {
    const plain = e.target === plainRef.current;
    if (e.target !== bodyRef.current && !plain) return;
    if (plain) focusGrid();
    const text = e.clipboardData.getData("text/plain");
    if (plain || text) e.preventDefault();
    if (!text) return;
    const own = !plain && clip.current && clip.current.text === text ? clip.current : null;
    let block: string[][];
    if (own) block = own.block;
    else {
      const t = text.replace(/\r?\n$/, "");
      block = (/[\t\n]/.test(t) ? typedBlock(parseCsv(t, "\t").rows, locale) : [[typedText(t, locale)]]).map((line) => line.map(normalizeInput));
    }
    const width = block.reduce((w, line) => Math.max(w, line.length), 0);
    let edits: CellEdit[];
    let to: MergedRange;
    const single = block.length === 1 && width === 1;
    if (block.length === 1 && width === 1 && (b.bottom > b.top || b.right > b.left)) {
      // One copied cell fills the whole selection.
      if ((b.bottom - b.top + 1) * (b.right - b.left + 1) > MAX_BLOCK) return;
      edits = [];
      to = b;
      // Cells that a merged one covers stay empty.
      const covered = (r: number, c: number) => {
        const m = mergeOf(r, c);
        return !!m && (m.top !== r || m.left !== c);
      };
      for (let r = b.top; r <= b.bottom; r++) for (let c = b.left; c <= b.right; c++) if (!covered(r, c) && !filteredSet.has(r)) edits.push(...pasteEdits(block, own ? own.row : r, own ? own.col : c, r, c, !!own?.shift));
    } else {
      if (block.length * width > MAX_BLOCK) return;
      const pasted = own?.from
        ? block.flatMap((line, i) => pasteEdits([line], own.from![i]!, own.col, b.top + i, b.left, own.shift))
        : pasteEdits(block, own ? own.row : b.top, own ? own.col : b.left, b.top, b.left, !!own?.shift);
      edits = pasted.filter((x) => x.row < MAX_ROWS && x.col < MAX_COLS);
      to = { top: b.top, left: b.left, bottom: Math.min(MAX_ROWS - 1, b.top + block.length - 1), right: Math.min(MAX_COLS - 1, b.left + width - 1) };
      setSel({ row: to.top, col: to.left, row2: to.bottom, col2: to.right });
    }
    // One cell pasted over a selection leaves the rows a filter hides alone; a block goes on over them, as in Excel.
    const paint = (x: EditBook, part: MergedRange) => pasteLook(x, sheet, own!.look, part, single);
    apply((bk) => (own ? (single ? fillLook(setCells(bk, sheet, edits), to, paint) : paint(setCells(bk, sheet, edits), to)) : setCells(bk, sheet, edits)));
  };

  /* ----- files ----- */

  const openFile = useCallback(
    async (f: File) => {
      setError(null);
      setOpened(null);
      if (f.size > input.maxFileBytes) return setError(format(common.errors.file_too_large, { size: formatBytes(input.maxFileBytes, locale) }));
      try {
        const bytes = new Uint8Array(await f.arrayBuffer());
        let next: EditBook;
        if (bytes[0] === 0x50 && bytes[1] === 0x4b) {
          let sheets: Sheet[];
          let names: DefinedName[] | undefined;
          try {
            ({ sheets, names } = readXlsx(bytes, { pictures: true, filter: true, formulas: true, widths: true, heights: true, freeze: true, hidden: true, styles: true, merges: true, conditional: true, validations: true, names: true, page: true }));
          } catch (e) {
            if (!(e instanceof ToolError && e.code === "wrong_format")) throw e;
            ({ sheets, names } = readOds(bytes, { pictures: true, filter: true, formulas: true, widths: true, heights: true, freeze: true, hidden: true, styles: true, merges: true, conditional: true, validations: true, names: true, page: true }));
          }
          next = bookFromSheets(sheets, names);
        } else if (bytes[0] === 0xd0 && bytes[1] === 0xcf) {
          const { sheets, names } = readXls(bytes, { formulas: true, names: true, styles: true, conditional: true, validations: true, filter: true, page: true });
          next = bookFromSheets(sheets, names);
        }
        else {
          const decoded = decodeText(bytes);
          if (!decoded.ok) throw new ToolError("wrong_format");
          const text = decoded.text;
          const delimiter = /\.tsv$/i.test(f.name) ? "\t" : detectDelimiter(text);
          const rowsOf = parseCsv(text, delimiter).rows;
          if (rowsOf.reduce((n, r) => n + r.length, 0) > MAX_CELLS) throw new ToolError("output_too_large");
          const name = freeSheetName({ sheets: [] }, f.name.replace(/\.[^.]+$/, "") || `${ui.sheetBase}1`);
          // "1.234,50" of a table with decimal commas becomes a number to calculate with.
          // As in Excel, a CSV cell starting with "=" is a formula; a leading apostrophe is kept as text.
          setLocalCsv(delimiter === ";");
          next = { sheets: [{ name, cells: typedBlock(rowsOf, locale).map((r) => r.map((v) => (v.startsWith("'") ? "'" + v : v))) }] };
        }
        if (!next.sheets.length) next.sheets.push({ name: `${ui.sheetBase}1`, cells: [] });
        editRef.current = null;
        setEditingState(null);
        apply(() => next, true);
        setPicked(-1);
        setSorting(null);
        setDupes(null);
        setDirty(false);
        setSheet(firstShown(next.sheets));
        setSel(single(0, 0));
        bodyRef.current?.scrollTo(0, 0);
        setFileName(f.name);
        setOpened(format(ui.opened!, { name: f.name, sheets: new Intl.NumberFormat(locale).format(next.sheets.length) }));
        recordRecent(slug);
      } catch (e) {
        const code = e instanceof ToolError ? e.code : "";
        const key = code === "encrypted" || code === "encrypted_entry" ? "err_encrypted" : code === "wrong_format" ? "err_wrong_format" : code === "too_many_entries" || code === "output_too_large" ? "err_too_big" : "err_corrupt";
        setError(format(ui[key]!, { name: f.name }));
      }
    },
    [apply, common.errors.file_too_large, input.maxFileBytes, locale, slug, ui],
  );
  useEffect(() => {
    const [handed] = takeHandedOffFiles(slug);
    if (handed) queueMicrotask(() => void openFile(handed));
  }, [slug, openFile]);

  const xlsWarning = useMemo(() => {
    if (saveFormat !== "xls") return null;
    const l = xlsLimits(book.sheets.map((s) => ({ name: s.name, rows: s.cells })));
    return l.rows || l.columns || l.longText ? l : null;
  }, [saveFormat, book]);

  const filtersLeft = book.sheets.reduce((n, s) => n + xlsFilterLeft(s.filter), 0);
  const xlsLeft = useMemo(() => (saveFormat === "xls" ? xlsSave(book, calc).left : { formulas: 0, entries: 0, names: 0 }), [saveFormat, book, calc]);

  function download() {
    const base = fileName ? fileName.replace(/\.[^.]+$/, "") : ui.defaultName!;
    let data: Uint8Array | string;
    if (saveFormat === "xlsx") {
      const { sheets, cell, names } = xlsxSheets(book, calc);
      data = writeXlsx(sheets, { numbers: true, dates: true, booleans: true, header: false, cell, names });
    } else if (saveFormat === "ods") {
      const { sheets, formula, names } = odsSheets(book, calc);
      data = writeOds(sheets, { types: true, header: false, formula, names });
    } else if (saveFormat === "xls") {
      const { sheets, names, formula } = xlsSave(book, calc);
      data = writeXls(sheets, { types: true, header: false, styles: true, names, formula });
    }
    else data = "\ufeff" + writeCsv(localCsv ? commaNumbers(valueSheets(book, calc)[sheet]!.rows) : valueSheets(book, calc)[sheet]!.rows, { delimiter: localCsv ? ";" : ",", lineEnding: "\r\n" });
    const blob = typeof data === "string" ? new Blob([data], { type: `${MIME.csv};charset=utf-8` }) : new Blob([data as Uint8Array<ArrayBuffer>], { type: MIME[saveFormat] });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = sanitizeFileName(`${base}.${saveFormat}`, `.${saveFormat}`, ui.defaultName!);
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    setDirty(false);
    recordRecent(slug);
  }

  /* ----- printing: the tables of print.ts, on the paper chosen ----- */

  const sheetPage = book.sheets[sheet]!.page;
  const fitTo = sheetPage?.fit && (sheetPage.fit.wide || sheetPage.fit.tall) ? sheetPage.fit : undefined;
  const printSize = fitTo ? `${fitTo.wide}x${fitTo.tall}` : String(sheetPage?.scale ?? 0);
  const paper = sheetPage?.paper ?? defaultPaper(locale);
  const changePage = (change: Partial<SheetPage>) => apply((bk) => setSheetPage(bk, sheet, change));
  const turned = withPaper(withMargins(DEFAULT_PAGE, "narrow"), paper, !!sheetPage?.landscape);
  const edges = sheetPage?.margins;
  const printPage = (edges && tidyPage({ ...turned, top: edges.top * 72, right: edges.right * 72, bottom: edges.bottom * 72, left: edges.left * 72 })) || turned;
  /** The width on screen of text that may spill over its neighbours (0 for numbers and other values). */
  const spillPx = (i: number) => (r: number, c: number) => (typeof calc.value(i, r, c) === "string" ? textWidth(calc.display(i, r, c), book.sheets[i]!.styles?.[r]?.[c]) : 0);
  const printSheets = () => {
    const areas: { sheet: number; range: PrintRange }[] = [];
    for (const i of printWhat === "book" ? book.sheets.flatMap((s, k) => (s.state && k !== sheet ? [] : [k])) : [sheet]) {
      const all = printArea(book, i, spillPx(i));
      if (!all) continue;
      // Each range of the sheet's print area starts a page.
      for (const m of printWhat === "selection" ? [b] : (book.sheets[i]!.page?.areas ?? [all])) {
        const range = { top: m.top, left: m.left, bottom: Math.min(m.bottom, all.bottom), right: Math.min(m.right, all.right) };
        if (range.top <= range.bottom && range.left <= range.right && printedCells(book, i, range) > 0) areas.push({ sheet: i, range });
      }
    }
    const count = areas.reduce((n, a) => n + printedCells(book, a.sheet, a.range), 0);
    const tooLarge = () => setPrintNote(format(ui.printTooLarge!, { max: nf.format(MAX_PRINT_CELLS) }));
    if (count > MAX_PRINT_CELLS) return tooLarge();
    if (!count) {
      setPrintNote(ui.printEmpty!);
      return;
    }
    const budget = { cells: MAX_PRINT_CELLS };
    let html: string;
    try {
      html = areas.flatMap((a) => sheetToPrintHtml(book, calc, a.sheet, a.range, { page: printPage, locale, gridLines: !!sheetPage?.gridLines, textPx: spillPx(a.sheet), budget, pictureUrl: (p) => pictureUrl(p.bytes), chartSvg: (p) => drawChart(p.chart!, p.width, p.height) })).join("");
    } catch (e) {
      if (e instanceof PrintTooLarge) return tooLarge();
      throw e;
    }
    // The sheet shown gives the header and footer of the whole job, as it does the paper.
    const now = new Date();
    const running = sheetRunningCss(
      sheetPage?.running,
      {
        date: new Intl.DateTimeFormat(locale, { dateStyle: "medium" }).format(now),
        time: new Intl.DateTimeFormat(locale, { timeStyle: "short" }).format(now),
        file: fileName || ui.defaultName!,
        sheet: areas.every((a) => a.sheet === sheet) ? book.sheets[sheet]!.name : "",
      },
      "9pt sans-serif",
    );
    // The copy is in the page before the print dialog opens, and goes when printing ends.
    flushSync(() => {
      setPrintNote(null);
      setPrintHtml(html);
      setPrintRunning(running);
    });
    const print = () => {
      window.addEventListener("afterprint", () => setPrintHtml(null), { once: true });
      window.print();
    };
    // Pictures have to be loaded before they can be printed.
    const waiting = [...document.querySelectorAll<HTMLImageElement>(".sheet-print img")].filter((img) => !img.complete);
    if (waiting.length) void Promise.allSettled(waiting.map((img) => img.decode())).then(print);
    else print();
  };
  useLayoutEffect(() => {
    printRef.current = printSheets;
  });
  /** Ctrl+P anywhere in the editor prints the sheets instead of the whole page; what is being typed is kept first. */
  const onRootKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey || e.key.toLowerCase() !== "p") return;
    e.preventDefault();
    flushSync(() => commit());
    printRef.current();
  };

  /* ----- what the status line shows ----- */

  const stats = useMemo(() => {
    const bx = box(sel);
    if (bx.top === bx.bottom && bx.left === bx.right) return null;
    let sum = 0;
    let count = 0;
    let filled = 0;
    let seen = 0;
    const grid = book.sheets[sheet]!.cells;
    outer: for (let r = bx.top; r <= Math.min(bx.bottom, grid.length - 1); r++) {
      if (filteredSet.has(r)) continue;
      const line = grid[r]!;
      for (let c = bx.left; c <= Math.min(bx.right, line.length - 1); c++) {
        if (line[c] === "") continue;
        filled++;
        const v = calc.value(sheet, r, c);
        if (typeof v === "number") {
          sum += v;
          count++;
        }
        if (++seen > MAX_BLOCK) break outer;
      }
    }
    return { sum, count, filled };
  }, [sel, book, sheet, calc, filteredSet]);
  const note = calc.note(sheet, sel.row, sel.col);
  const activeRaw = cells[sel.row]?.[sel.col] ?? "";

  /* ----- drawing ----- */

  const editingCell = editing && editing.sheet === sheet ? editing : null;
  const activeMerge = mergeOf(sel.row, sel.col);
  const sheetStyles = book.sheets[sheet]!.styles;
  const ruled = !!book.sheets[sheet]!.conditional;
  /** A cell's formatting, with what conditional formatting gives it; and the last column to look at in a row. */
  const lookOf = (r: number, c: number) => cond.over(sheetStyles?.[r]?.[c], r, c);
  const lastOf = (r: number, cb: number) => (ruled ? cb : Math.min(cb, (sheetStyles?.[r]?.length ?? 0) - 1));
  /** Fills, merged ranges and borders of rows ra–rb and columns ca–cb, drawn under the selection and the text. */
  const paintUnder = (ra: number, rb: number, ca: number, cb: number) => {
    const fills: React.ReactNode[] = [];
    const barOf = (r: number, c: number, width: number, height: number) => {
      const rule = cond.at(r, c);
      const bar = rule?.bar;
      const own = lookOf(r, c);
      // An icon stands at the cell's left edge, on the text's line; without the value, where the value would be.
      const side = rule?.hideValue ? own?.align : undefined;
      const [x, y] = [side === "center" ? (width - ICON) / 2 : side === "right" ? width - ICON - 5 : 4, own?.valign === "top" ? 4 : own?.valign === "middle" ? (height - ICON) / 2 : height - ICON - 6];
      const icon = rule?.icon && width > ICON / 2 && height > ICON / 2 && (
        <div key={`i${r}-${c}`} className="absolute overflow-hidden" style={{ top: tops[r], left: lefts[c], width, height }} aria-hidden="true">
          <CondIcon set={rule.icon.set} index={rule.icon.index} size={ICON} style={{ position: "absolute", left: x, top: y }} data-icon={`${cellName(r, c)} ${rule.icon.set} ${rule.icon.index + 1}`} />
        </div>
      );
      const drawn = bar ? <div key={`b${r}-${c}`} className="absolute" style={{ top: tops[r]! + 1, left: lefts[c]! + 1, width: Math.max(0, (width - 3) * bar.share), height: Math.max(0, height - 3), background: `#${bar.color}` }} aria-hidden="true" data-bar={cellName(r, c)} /> : null;
      return icon ? [drawn, icon] : drawn;
    };
    for (let r = ra; r <= rb; r++)
      for (let c = ca; c <= lastOf(r, cb); c++) {
        if (mergeOf(r, c)) continue;
        const fill = lookOf(r, c)?.fill;
        if (fill) fills.push(<div key={`${r}-${c}`} className="absolute" style={{ top: tops[r], left: lefts[c], width: colW(c), height: rowH(r), background: `#${fill}` }} aria-hidden="true" data-fill={cellName(r, c)} />);
        if (ruled) fills.push(barOf(r, c, colW(c), rowH(r)));
      }
    // Merged ranges in view: one cell each, over the grid lines, with the top-left cell's fill.
    const inView = (merges ?? []).filter((m) => m.bottom >= ra && m.top <= rb && m.right >= ca && m.left <= cb);
    for (const m of inView) {
      const fill = lookOf(m.top, m.left)?.fill;
      fills.push(
        <div
          key={`m${m.top}-${m.left}`}
          className="bg-surface absolute"
          style={{ top: tops[m.top], left: lefts[m.left], width: lefts[m.right + 1]! - lefts[m.left]!, height: spanH(m.top, m.bottom), background: fill ? `#${fill}` : undefined }}
          aria-hidden="true"
          data-testid={`sheet-merged-${cellName(m.top, m.left)}`}
        />,
        barOf(m.top, m.left, lefts[m.right + 1]! - lefts[m.left]!, spanH(m.top, m.bottom)),
      );
    }
    // Borders in view, each edge a line on the grid line (the same edge of two cells drawn twice in
    // one place), above the fills; edges inside a merged range aren't drawn.
    const borders: React.ReactNode[] = [];
    for (let r = ra; r <= rb; r++) {
      for (let c = ca; c <= lastOf(r, cb); c++) {
        const st = lookOf(r, c);
        if (!st || !(st.borderTop || st.borderBottom || st.borderLeft || st.borderRight) || colW(c) === 0 || rowH(r) === 0) continue;
        const m = mergeOf(r, c);
        for (const edge of EDGES) {
          const v = parseBorder(st[edge]);
          if (!v) continue;
          if (m && ((edge === "borderTop" && r !== m.top) || (edge === "borderBottom" && r !== m.bottom) || (edge === "borderLeft" && c !== m.left) || (edge === "borderRight" && c !== m.right))) continue;
          const { width, css } = borderCss(v.style);
          const stroke = `${width}px ${css} #${v.color ?? "000000"}`;
          const half = Math.floor(width / 2);
          borders.push(
            <div
              key={`${edge}${r}-${c}`}
              className="pointer-events-none absolute"
              style={
                edge === "borderTop" || edge === "borderBottom"
                  ? { top: tops[edge === "borderTop" ? r : r + 1]! - half, left: lefts[c], width: colW(c), height: 0, borderTop: stroke }
                  : { left: lefts[edge === "borderLeft" ? c : c + 1]! - half, top: tops[r], width: 0, height: rowH(r), borderLeft: stroke }
              }
              aria-hidden="true"
              data-edge={`${cellName(r, c)}-${edge}`}
            />,
          );
        }
      }
    }
    // A mark in the corner of each cell with a note, which also shows the note when pointed at.
    for (let r = ra; r <= rb && sheetStyles; r++) {
      const line = sheetStyles[r];
      if (!line || rowH(r) === 0) continue;
      for (let c = ca; c <= Math.min(cb, line.length - 1); c++) {
        const text = line[c]?.note;
        if (!text || colW(c) === 0) continue;
        const m = mergeOf(r, c);
        if (m && (m.top !== r || m.left !== c)) continue;
        borders.push(<div key={`n${r}-${c}`} className="absolute z-[1] h-2 w-2 bg-[#c00000] [clip-path:polygon(0_0,100%_0,100%_100%)]" style={{ top: tops[r], left: lefts[(m?.right ?? c) + 1]! - 9 }} title={text} aria-hidden="true" data-note={cellName(r, c)} />);
      }
    }
    return { fills, borders, inView };
  };
  /** The arrow of the active cell's list: the browser's own list, laid over it. */
  /** A filter's column by its title and letter. */
  const columnTitle = (c: number) => {
    const title = filter ? shownText(filter.range.top, c) : "";
    return title ? `${title} (${colName(c)})` : format(ui.sortColumn!, { col: colName(c) });
  };
  const filterRef = useRef<HTMLDivElement>(null);
  const filterOpen = filterCol !== null;
  useEffect(() => {
    if (filterOpen) filterRef.current?.focus();
  }, [filterOpen]);
  const filterValues = useMemo(() => {
    if (!filter || filterCol === null || filterCol < filter.range.left || filterCol > filter.range.right) return [];
    const shown = (r: number, c: number) => {
      const v = calc.value(sheet, r, c);
      const code = book.sheets[sheet]!.styles?.[r]?.[c]?.numFmt;
      return (typeof v === "number" && code && formatNumber(v, code, locale)?.text) || calc.display(sheet, r, c);
    };
    return filterItems(book, calc, sheet, filterCol, shown, locale);
  }, [filter, filterCol, book, calc, sheet, locale]);
  const filterHues = useMemo(() => (filter && filterCol !== null && filterCol >= filter.range.left && filterCol <= filter.range.right ? filterColors(book, calc, sheet, filterCol) : { fill: [], font: [] }), [filter, filterCol, book, calc, sheet]);
  const listArrow = (items: string[], right: number, raw: string) => (
    <span className="bg-surface-2 absolute bottom-0.5 z-[3] flex h-6 max-h-full w-5 items-center justify-center rounded border border-[var(--color-border-strong)]" style={{ left: right - 24 }}>
      <ChevronDown size={12} aria-hidden="true" />
      <select
        ref={listRef}
        className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
        aria-label={format(ui.dvChoose!, { cell: cellName(sel.row, sel.col) })}
        value={items.includes(raw) ? raw : ""}
        onPointerDown={(e) => {
          pointerType.current = "mouse";
          e.stopPropagation();
        }}
        onClick={(e) => e.stopPropagation()}
        onDoubleClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          if (e.key === "Escape") focusGrid();
        }}
        onChange={(e) => {
          const value = e.target.value;
          setRefused(null);
          apply((bk) => setCells(bk, sheet, [{ row: sel.row, col: sel.col, raw: value }]));
          focusGrid();
        }}
        data-testid="sheet-list"
      >
        {!items.includes(raw) && <option value="" disabled />}
        {[...new Set(items)].map((x) => (
          <option key={x} value={x}>
            {x.startsWith("'") ? x.slice(1) : x}
          </option>
        ))}
      </select>
    </span>
  );
  const drawCell = (r: number, c: number, live = true) => {
    const merged = mergeOf(r, c);
    // Cells covered by a merged range aren't drawn.
    if (merged && (merged.top !== r || merged.left !== c)) return null;
    const raw = cells[r]?.[c] ?? "";
    const isActive = r === sel.row && c === sel.col;
    const editingHere = editingCell && editingCell.row === r && editingCell.col === c;
    if (raw === "" && !isActive && !editingHere) return null;
    const look = lookOf(r, c);
    let text = "";
    let align = "text-left";
    let tone = "";
    let codeColor: string | undefined;
    if (editingHere && editingCell.where === "bar") text = editingCell.draft;
    else if (raw !== "") {
      text = calc.display(sheet, r, c);
      const v = calc.value(sheet, r, c);
      if (typeof v === "number") {
        align = "text-right";
        const shown = look?.numFmt ? formatNumber(v, look.numFmt, locale) : null;
        if (shown) {
          text = shown.text;
          codeColor = shown.color;
        }
      }
      else if (typeof v === "boolean" || isError(v)) align = "text-center";
      if (isError(v)) tone = "text-danger";
      if (cond.at(r, c)?.hideValue) text = "";
    }
    if (look?.align) align = `text-${look.align}`;
    // Links are underlined, and blue unless the cell has a colour of its own.
    const lines = [(look?.underline || look?.link) && "underline", look?.strike && "line-through"].filter(Boolean).join(" ");
    const inCell = editingHere && editingCell.where === "cell";
    // The cell's height (a merged cell's range's), its text on the bottom line unless it says otherwise, as in Excel.
    const height = merged ? spanH(merged.top, merged.bottom) : rowH(r);
    const px = textPx(look);
    const lineH = Math.min(lineFor(px), height);
    const room = height - lineH;
    const above = look?.valign === "top" ? 0 : look?.valign === "middle" ? Math.floor(room / 2) : room;
    const turned = look?.rotate && text && !inCell ? rotatedIn(text, look) : null;
    const wrapped = !!look?.wrap && !inCell && !turned;
    const spill = spillOf(r, c);
    const icon = cond.at(r, c)?.icon;
    return (
      <div
        key={c}
        id={`sc-${r}-${c}`}
        role="gridcell"
        aria-colindex={c + 1}
        aria-colspan={merged && merged.right > merged.left ? merged.right - merged.left + 1 : undefined}
        aria-rowspan={merged && merged.bottom > merged.top ? merged.bottom - merged.top + 1 : undefined}
        aria-selected={r >= b.top && r <= b.bottom && c >= b.left && c <= b.right}
        aria-label={`${cellName(r, c)}${text ? ` ${text}` : ""}${icon ? `, ${format(ui.cfIconOf!, { n: icon.index + 1, count: ICON_SETS[icon.set]! })}` : ""}${look?.note ? `, ${ui.cellNote}: ${look.note}` : ""}`}
        data-cell={cellName(r, c)}
        title={[look?.note, look?.link && format(ui.linkHint!, { link: look.link })].filter(Boolean).join("\n\n") || undefined}
        data-link={look?.link}
        className={`${look?.link && !look.color && !tone && !codeColor ? "text-accent-text " : ""}absolute top-0 px-1.5 text-sm ${turned ? "flex overflow-hidden" : wrapped ? "flex flex-col overflow-hidden break-words whitespace-pre-wrap" : `whitespace-pre ${inCell ? "z-10 overflow-visible" : "truncate"}`} ${align} ${tone} ${look?.bold ? "font-bold" : ""} ${look?.italic ? "italic" : ""}`}
        style={{
          left: spill ? spill.boxL : lefts[c],
          // A merged cell spans its range, and text spilling over its neighbours goes over them.
          width: merged ? lefts[merged.right + 1]! - lefts[c]! : spill ? spill.boxR - spill.boxL : colW(c),
          clipPath: spill && (spill.clipL > spill.boxL || spill.clipR < spill.boxR) ? `inset(0 ${spill.boxR - spill.clipR}px 0 ${spill.clipL - spill.boxL}px)` : undefined,
          height,
          paddingRight: live && isActive && !editingHere && offered?.length ? 26 : look?.align === "right" && look.indent && !inCell ? 6 + indentPx(look) : undefined,
          paddingLeft: icon && align === "text-left" && !inCell ? ICON + 8 + indentPx(look) : look?.align === "left" && look.indent && !inCell ? 6 + indentPx(look) : undefined,
          ...(turned
            ? { paddingBlock: Math.min(WRAP_PAD, Math.max(0, (height - turned.height) / 2)), justifyContent: align === "text-right" ? "flex-end" : align === "text-center" ? "center" : "flex-start", alignItems: look?.valign === "top" ? "flex-start" : look?.valign === "middle" ? "center" : "flex-end" }
            : wrapped
            ? { paddingBlock: WRAP_PAD, lineHeight: `${wrapLine(px)}px`, justifyContent: look?.valign === "top" ? "flex-start" : look?.valign === "middle" ? "center" : "flex-end" }
            : { paddingTop: above || undefined, lineHeight: `${lineH}px` }),
          fontSize: look?.size ? px : undefined,
          fontFamily: look?.font ? cellFamily(look, "var(--font-sans)") : undefined,
          textDecorationLine: lines || undefined, color: codeColor ? `#${codeColor}` : look?.color && !tone ? `#${look.color}` : undefined }}
      >
        {inCell ? (
          <input
            ref={cellInputRef}
            className="bg-surface absolute top-0 left-0 border-2 border-[var(--color-accent)] px-1 text-left font-mono text-sm outline-none select-text"
            style={{ top: height - lineH, height: lineH, width: Math.max(colW(c), Math.min(480, editingCell.draft.length * 8 + 24)) }}
            aria-label={`${cellName(r, c)}: ${ui.formulaBar}`}
            value={editingCell.draft}
            onChange={(e) => onDraft(e.target.value)}
            onKeyDown={onEditorKey}
            onBlur={(e) => {
              if (e.relatedTarget !== barRef.current) commit();
            }}
            spellCheck={false}
            autoComplete="off"
            data-testid="sheet-cell-input"
          />
        ) : turned ? (
          <span className="relative shrink-0" style={{ width: turned.width, height: turned.height }}>
            <span
              className="absolute text-center whitespace-pre"
              style={{ left: (turned.width - turned.w) / 2, top: (turned.height - turned.h) / 2, width: turned.w, height: turned.h, lineHeight: `${wrapLine(px)}px`, ...(look!.rotate === "stacked" ? { textAlign: "left", writingMode: "vertical-lr", textOrientation: "upright" } : { transform: `rotate(${-Number(look!.rotate)}deg)` }) }}
            >
              {text}
            </span>
          </span>
        ) : (
          text
        )}
        {live && isActive && !editingHere && offered && offered.length > 0 && listArrow(offered, lefts[(merged?.right ?? c) + 1]! - (spill ? spill.boxL : lefts[c]!), raw)}
      </div>
    );
  };
  /** The part of the grid a cell is drawn in: frozen rows (t) or not (b), frozen columns (l) or not (r). Each cell is drawn in one. */
  const regionOf = (r: number, c: number) => `${r < fr ? "t" : "b"}${c < fc ? "l" : "r"}`;
  const spills = new Map<number, Spill | null>();
  /**
   * How far a cell's text spills over its empty neighbours, as in Excel: unwrapped text (not
   * numbers) wider than its cell goes on to the right when left-aligned, to the left when
   * right-aligned and both ways when centred, up to a cell with content, a merged cell or the edge
   * of the frozen panes. Null when it stays in its cell.
   */
  const spillOf = (r: number, c: number): Spill | null => {
    const key = r * MAX_COLS + c;
    const known = spills.get(key);
    if (known !== undefined) return known;
    let out: Spill | null = null;
    const look = lookOf(r, c);
    const edited = (k: number) => !!editingCell && editingCell.row === r && editingCell.col === k;
    if ((cells[r]?.[c] ?? "") !== "" && !look?.wrap && !look?.rotate && !mergeOf(r, c) && !edited(c) && colW(c) > 0 && rowH(r) > 0 && typeof calc.value(sheet, r, c) === "string") {
      const need = textWidth(calc.display(sheet, r, c), look) + 12 + indentPx(look);
      const own = colW(c);
      if (need > own) {
        const align = look?.align ?? "left";
        const region = regionOf(r, c);
        const free = (k: number) => k >= 0 && k < cols && Math.abs(k - c) <= SPILL_MAX && regionOf(r, k) === region && (cells[r]?.[k] ?? "") === "" && !mergeOf(r, k) && !edited(k);
        const half = (need - own) / 2;
        let right = lefts[c + 1]!;
        if (align !== "right") for (let k = c + 1; right - lefts[c + 1]! < (align === "left" ? need - own : half) && free(k); k++) right = lefts[k + 1]!;
        let left = lefts[c]!;
        if (align !== "left") for (let k = c - 1; lefts[c]! - left < (align === "right" ? need - own : half) && free(k); k--) left = lefts[k]!;
        if (left !== lefts[c] || right !== lefts[c + 1]) {
          // Centred text keeps its centre: drawn as wide as it needs both ways, cut where the room ends.
          const boxL = align === "center" ? lefts[c]! - half : left;
          const boxR = align === "center" ? lefts[c + 1]! + half : right;
          const clipL = Math.max(left, boxL);
          const clipR = Math.min(right, boxR);
          out = { boxL, boxR, clipL, clipR, textL: align === "right" ? Math.max(clipL, boxR - need) : clipL, textR: align === "left" ? Math.min(clipR, boxL + need) : clipR };
        }
      }
    }
    spills.set(key, out);
    return out;
  };
  /** Bits of paper over the grid lines that spilled text crosses (fills, borders and the selection are drawn over them). */
  const spillLines = (region: string, ra: number, rb: number, ca: number, cb: number) => {
    const out: React.ReactNode[] = [];
    for (let r = ra; r <= rb; r++) {
      const line = cells[r];
      if (!line) continue;
      for (let c = Math.max(0, ca - SPILL_BACK); c <= Math.min(cb + SPILL_BACK, line.length - 1); c++) {
        if (!line[c] || regionOf(r, c) !== region) continue;
        const sp = spillOf(r, c);
        if (!sp) continue;
        for (let k = colAtX(sp.textL) + 1; k < cols && lefts[k]! < sp.textR; k++)
          out.push(<div key={`s${r}-${c}-${k}`} className="bg-surface pointer-events-none absolute w-px" style={{ left: lefts[k]! - 1, top: tops[r], height: rowH(r) - 1 }} aria-hidden="true" />);
      }
    }
    return out;
  };
  // The cells in view, plus the active and the edited cell wherever they are (the grid points at the active one, and the editor must stay mounted).
  const paintCells = (region: string, ra: number, rb: number, ca: number, cb: number, inView: MergedRange[]) => {
    const drawn = new Map<number, Map<number, React.ReactNode>>();
    const put = (r: number, c: number) => {
      if (regionOf(r, c) !== region || drawn.get(r)?.has(c)) return;
      const el = drawCell(r, c);
      if (!el) return;
      if (!drawn.has(r)) drawn.set(r, new Map());
      drawn.get(r)!.set(c, el);
    };
    for (let r = ra; r <= rb; r++) {
      if (hiddenRowSet.has(r)) continue;
      for (let c = ca; c <= cb; c++) if (!hiddenColSet.has(c)) put(r, c);
      // Cells just out of view whose text spills into it.
      for (let c = Math.max(0, ca - SPILL_BACK); c < ca; c++) if (spillOf(r, c)) put(r, c);
      for (let c = cb + 1; c <= Math.min(cols - 1, cb + SPILL_BACK); c++) if (spillOf(r, c)) put(r, c);
    }
    for (const m of inView) put(m.top, m.left);
    put(sel.row, sel.col);
    if (editingCell) put(editingCell.row, editingCell.col);
    return [...drawn.entries()]
      .sort((x, y) => x[0] - y[0])
      .map(([r, row]) => (
        <div key={r} role="row" aria-rowindex={r + 1} className="absolute left-0" style={{ top: tops[r], height: rowH(r), width: lefts[cols] }}>
          {[...row.entries()].sort((x, y) => x[0] - y[0]).map(([, el]) => el)}
        </div>
      ));
  };
  /**
   * The text of merged cells that reach into this part from another one, across the edge of the frozen
   * panes: drawn again for the eye only, since the cell itself is in the part of its first cell.
   */
  const paintAcross = (region: string, inView: MergedRange[]) =>
    inView
      .filter((m) => regionOf(m.top, m.left) !== region && !(editingCell && editingCell.where === "cell" && editingCell.row === m.top && editingCell.col === m.left))
      .map((m) => {
        const el = drawCell(m.top, m.left, false);
        return el ? (
          <div key={`x${m.top}-${m.left}`} className="absolute left-0" style={{ top: tops[m.top], width: lefts[cols] }} aria-hidden="true" data-testid={`sheet-across-${region}-${cellName(m.top, m.left)}`}>
            {cloneElement(el, { id: undefined, role: undefined, "data-cell": undefined, "aria-label": undefined, "aria-selected": undefined, "aria-colindex": undefined, "aria-colspan": undefined, "aria-rowspan": undefined })}
          </div>
        ) : null;
      });
  /** One part of the grid: its grid lines, fills and borders, the selection and the cells, in the grid's own coordinates. */
  const layer = (region: string, ra: number, rb: number, ca: number, cb: number) => {
    const { fills, borders, inView } = paintUnder(ra, rb, ca, cb);
    return (
      <>
        {/* Row lines, each at its row's bottom edge (rows differ in height). */}
        {Array.from({ length: Math.max(0, rb - ra + 1) }, (_, i) => (
          <div key={`r${ra + i}`} className="pointer-events-none absolute left-0 h-px w-full bg-[var(--color-border)]" style={{ top: tops[ra + i + 1]! - 1 }} aria-hidden="true" />
        ))}
        {/* Column lines, each at its column's right edge (columns differ in width). */}
        {Array.from({ length: Math.max(0, cb - ca + 1) }, (_, i) => (
          <div key={`c${ca + i}`} className="pointer-events-none absolute top-0 h-full w-px bg-[var(--color-border)]" style={{ left: lefts[ca + i + 1]! - 1 }} aria-hidden="true" />
        ))}
        {spillLines(region, ra, rb, ca, cb)}
        {fills}
        {borders}
        <div
          className="pointer-events-none absolute border border-[var(--color-accent)] bg-[color-mix(in_srgb,var(--color-accent)_10%,transparent)]"
          style={{ top: tops[b.top], left: lefts[b.left], width: lefts[b.right + 1]! - lefts[b.left]!, height: spanH(b.top, b.bottom) }}
          aria-hidden="true"
        />
        <div
          className="pointer-events-none absolute border-2 border-[var(--color-accent)]"
          style={activeMerge ? { top: tops[activeMerge.top], left: lefts[activeMerge.left], width: lefts[activeMerge.right + 1]! - lefts[activeMerge.left]!, height: spanH(activeMerge.top, activeMerge.bottom) } : { top: tops[sel.row], left: lefts[sel.col], width: colW(sel.col), height: rowH(sel.row) }}
          aria-hidden="true"
        />
        {paintAcross(region, inView)}
        {paintCells(region, ra, rb, ca, cb, inView)}
        {filter && filter.range.top >= ra && filter.range.top <= rb && rowH(filter.range.top) > 0 &&
          Array.from({ length: Math.max(0, Math.min(cb, filter.range.right) - Math.max(ca, filter.range.left) + 1) }, (_, i) => Math.max(ca, filter.range.left) + i)
            .filter((c) => colW(c) >= 28)
            .map((c) => {
              const active = filter.columns.some((x) => x.col === c);
              return (
                // For a mouse or a finger; from the keyboard there is the Filter button.
                <button
                  key={`f${c}`}
                  type="button"
                  tabIndex={-1}
                  aria-hidden="true"
                  title={format(ui.filterOf!, { name: columnTitle(c) })}
                  className={`absolute z-[2] flex h-5 w-5 items-center justify-center rounded border ${active ? "border-[var(--color-accent)] bg-accent-soft text-accent-text" : "bg-surface-2 text-muted border-[var(--color-border-strong)]"}`}
                  style={{ top: tops[filter.range.top + 1]! - Math.min(24, rowH(filter.range.top)) + 2, left: lefts[c + 1]! - 24 }}
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={(e) => {
                    e.stopPropagation();
                    if (filterCol === c) return closeFilter();
                    if (filterCol === null) openFilter();
                    setFilterCol(c);
                  }}
                  onDoubleClick={(e) => e.stopPropagation()}
                  data-testid={`sheet-filter-button-${colName(c)}`}
                >
                  {active ? <Funnel size={12} aria-hidden="true" /> : <ChevronDown size={12} aria-hidden="true" />}
                </button>
              );
            })}
        {fillTo && (
          <div
            className="pointer-events-none absolute border-2 border-dashed border-[var(--color-accent)]"
            style={{ top: tops[fillTo.top], left: lefts[fillTo.left], width: lefts[fillTo.right + 1]! - lefts[fillTo.left]!, height: spanH(fillTo.top, fillTo.bottom) }}
            aria-hidden="true"
          />
        )}
        {paintPictures(region, ra, rb, ca, cb)}
        {!editing && regionOf(b.bottom, b.right) === region && (
          // The corner to fill cells from, for a mouse; on touch screens and from the keyboard there is the Continue series button.
          <div
            className="border-surface absolute z-[2] h-2.5 w-2.5 cursor-crosshair border bg-[var(--color-accent)] pointer-coarse:hidden"
            style={{ top: tops[b.top]! + spanH(b.top, b.bottom) - 6, left: lefts[b.right + 1]! - 6 }}
            title={ui.fillHandle}
            aria-hidden="true"
            onPointerDown={(e) => {
              if (e.pointerType !== "mouse" || e.button !== 0) return;
              e.preventDefault();
              e.stopPropagation();
              focusGrid();
              pointerType.current = "mouse";
              onCorner.current = true;
              filling.current = { to: null };
              bodyRef.current!.setPointerCapture(e.pointerId);
            }}
            data-testid="sheet-fill-handle"
          />
        )}
      </>
    );
  };
  // The frozen rows, the frozen columns and the corner where they meet, kept in place by sticky positioning over the rest.
  const freezeLine = "pointer-events-none absolute bg-[var(--color-border-strong)]";
  const frozenBands = (
    <>
      {fr > 0 && (
        <div className="sticky top-0 z-20 h-0 w-0">
          <div className="sheet-paper absolute top-0 left-0 overflow-hidden" style={{ width: lefts[cols], height: frozenH }} data-testid="sheet-frozen-rows">
            {layer("tr", 0, fr - 1, c0, c1)}
            <div className={`${freezeLine} left-0 h-0.5 w-full`} style={{ top: frozenH - 2 }} aria-hidden="true" />
          </div>
        </div>
      )}
      {fc > 0 && (
        <div className="sticky left-0 z-20 h-0 w-0">
          <div className="sheet-paper absolute top-0 left-0 overflow-hidden" style={{ width: frozenW, height: tops[rows] }} data-testid="sheet-frozen-cols">
            {layer("bl", r0, r1, 0, fc - 1)}
            <div className={`${freezeLine} top-0 h-full w-0.5`} style={{ left: frozenW - 2 }} aria-hidden="true" />
          </div>
        </div>
      )}
      {fr > 0 && fc > 0 && (
        <div className="sticky top-0 left-0 z-30 h-0 w-0">
          <div className="sheet-paper absolute top-0 left-0 overflow-hidden" style={{ width: frozenW, height: frozenH }}>
            {layer("tl", 0, fr - 1, 0, fc - 1)}
            <div className={`${freezeLine} left-0 h-0.5 w-full`} style={{ top: frozenH - 2 }} aria-hidden="true" />
            <div className={`${freezeLine} top-0 h-full w-0.5`} style={{ left: frozenW - 2 }} aria-hidden="true" />
          </div>
        </div>
      )}
    </>
  );
  // Column letters and the handles that resize them, the frozen ones apart (they don't scroll).
  const colHeads: React.ReactNode[] = [];
  const frozenColHeads: React.ReactNode[] = [];
  for (const c of [...Array.from({ length: fc }, (_, i) => i), ...Array.from({ length: c1 - c0 + 1 }, (_, i) => c0 + i)].filter((i) => !hiddenColSet.has(i)))
    (c < fc ? frozenColHeads : colHeads).push(
      <button
        key={c}
        type="button"
        tabIndex={-1}
        className={`absolute top-0 h-full border-e border-[var(--color-border)] text-xs font-semibold ${c >= b.left && c <= b.right ? "bg-accent-soft text-accent-text" : "text-muted"}`}
        style={{ left: lefts[c], width: colW(c), boxShadow: outline?.cols?.[c] ? `inset 0 ${2 * outline.cols[c]!}px 0 -1px var(--color-accent)` : undefined }}
        onMouseDown={(e) => {
          e.preventDefault();
          selectLine("col", c, e.shiftKey);
        }}
        data-col={colName(c)}
      >
        {colName(c)}
      </button>,
      <div
        key={`w${c}`}
        className="absolute top-0 z-10 h-full w-2 cursor-col-resize hover:bg-[var(--color-accent)] hover:opacity-50"
        style={{ left: lefts[c + 1]! - 4 }}
        title={ui.resizeHint}
        onPointerDown={(e) => startResize(e, c)}
        onPointerMove={moveResize}
        onPointerUp={endResize}
        onPointerCancel={() => {
          resizeStart.current = null;
          setResize(null);
        }}
        onDoubleClick={() => fitColumns(c, c)}
        data-testid={`sheet-resize-${colName(c)}`}
      />,
    );
  // Row numbers and the handles that resize them, the frozen ones apart.
  const rowHeads: React.ReactNode[] = [];
  const frozenRowHeads: React.ReactNode[] = [];
  for (const r of [...Array.from({ length: fr }, (_, i) => i), ...Array.from({ length: r1 - r0 + 1 }, (_, i) => r0 + i)].filter((i) => !hiddenRowSet.has(i)))
    (r < fr ? frozenRowHeads : rowHeads).push(
      <button
        key={r}
        type="button"
        tabIndex={-1}
        className={`absolute left-0 w-full border-b border-[var(--color-border)] text-xs font-semibold ${r >= b.top && r <= b.bottom ? "bg-accent-soft text-accent-text" : filteredSet.size && r > filter!.range.top && r <= filter!.range.bottom ? "text-accent-text" : "text-muted"}`}
        style={{ top: tops[r], height: rowH(r), boxShadow: outline?.rows?.[r] ? `inset ${2 * outline.rows[r]!}px 0 0 -1px var(--color-accent)` : undefined }}
        onMouseDown={(e) => {
          e.preventDefault();
          selectLine("row", r, e.shiftKey);
        }}
        data-row={r + 1}
      >
        {r + 1}
      </button>,
      <div
        key={`h${r}`}
        className="absolute left-0 z-10 h-2 w-full cursor-row-resize hover:bg-[var(--color-accent)] hover:opacity-50"
        style={{ top: tops[r + 1]! - 4 }}
        title={ui.rowResizeHint}
        onPointerDown={(e) => startRowResize(e, r)}
        onPointerMove={moveRowResize}
        onPointerUp={endRowResize}
        onPointerCancel={() => {
          rowResizeStart.current = null;
          setRowResize(null);
        }}
        onDoubleClick={() => fitRows(r, r)}
        data-testid={`sheet-row-resize-${r + 1}`}
      />,
    );
  // Marks where lines are hidden, between the heads of the lines around them: a double-click shows them.
  for (const [start, end] of hiddenRuns(hiddenCols))
    (start < fc ? frozenColHeads : colHeads).push(
      <div
        key={`hidden${start}`}
        className="absolute top-0 z-20 h-full w-1 cursor-pointer bg-[var(--color-accent)] opacity-60 hover:opacity-100"
        style={{ left: lefts[start]! - 2 }}
        title={format(ui.hiddenCols!, { lines: start === end ? colName(start) : `${colName(start)}–${colName(end)}` })}
        onDoubleClick={() => showLines("col", start, end)}
        data-testid={`sheet-hidden-cols-${colName(start)}`}
      />,
    );
  for (const [start, end] of hiddenRuns(filteredSet.size ? hiddenRows?.filter((r) => !filteredSet.has(r)) : hiddenRows))
    (start < fr ? frozenRowHeads : rowHeads).push(
      <div
        key={`hidden${start}`}
        className="absolute left-0 z-20 h-1 w-full cursor-pointer bg-[var(--color-accent)] opacity-60 hover:opacity-100"
        style={{ top: tops[start]! - 2 }}
        title={format(ui.hiddenRows!, { lines: start === end ? `${start + 1}` : `${start + 1}–${end + 1}` })}
        onDoubleClick={() => showLines("row", start, end)}
        data-testid={`sheet-hidden-rows-${start + 1}`}
      />,
    );

  // Buttons that open and close groups, at the heads of the lines after them (or before them).
  const groupButton = (axis: "row" | "col", at: number, g: LineGroup) => {
    const closed = isClosed(g, axis === "row" ? hiddenRowSet : hiddenColSet);
    const lines = axis === "row" ? `${g.from + 1}–${g.to + 1}` : `${colName(g.from)}–${colName(g.to)}`;
    return (
      <button
        key={`group${at}`}
        type="button"
        tabIndex={-1}
        className="bg-surface absolute z-20 flex h-4 w-4 items-center justify-center rounded-sm border border-[var(--color-border-strong)] text-xs leading-none font-bold hover:bg-[var(--color-accent)] hover:text-[var(--color-surface)]"
        style={axis === "row" ? { left: 2, top: tops[at]! + Math.max(0, (rowH(at) - 16) / 2) } : { left: lefts[at]! + 2, top: 2 }}
        title={format(closed ? ui.openGroup! : ui.closeGroup!, { lines })}
        onMouseDown={(e) => {
          e.preventDefault();
          e.stopPropagation();
        }}
        onClick={() => toggleGroup(axis, g)}
        data-testid={`sheet-group-${axis}-${axis === "row" ? at + 1 : colName(at)}`}
      >
        {closed ? "+" : "−"}
      </button>
    );
  };
  for (const [at, g] of colGroups) if (at < cols && !hiddenColSet.has(at) && (at < fc || (at >= c0 && at <= c1))) (at < fc ? frozenColHeads : colHeads).push(groupButton("col", at, g));
  for (const [at, g] of rowGroups) if (at < rows && !hiddenRowSet.has(at) && (at < fr || (at >= r0 && at <= r1))) (at < fr ? frozenRowHeads : rowHeads).push(groupButton("row", at, g));

  /** The selection's address, or its name if it has one. */
  const selectionLabel = () => {
    const text = selectionName(sel, b);
    const formula = book.names && nameFormula(text, book.sheets[sheet]!.name);
    return book.names?.find((x) => x.formula === formula)?.name ?? text;
  };
  /** Selects the cells of a reference or name; with `define`, a new name is given to the selection. */
  const goToName = (text: string, define = false) => {
    setNameDraft(null);
    try {
      const own = book.names?.find((x) => x.name.toLowerCase() === text.trim().toLowerCase());
      const node = parseFormula(own?.formula ?? text.trim());
      if (define && node.t === "name" && goodName(text.trim())) {
        const formula = nameFormula(selectionName(sel, b), book.sheets[sheet]!.name);
        if (!namesOpen) openNames();
        if (formula) apply((bk) => setName(bk, { name: text.trim(), formula }));
        return;
      }
      if (node.t !== "ref" && node.t !== "range") return focusGrid();
      const ref = node.t === "ref" ? node.ref : node.from;
      const to = node.t === "range" ? node.to : node.ref;
      if (ref.sheet !== undefined) {
        const i = book.sheets.findIndex((s) => s.name.toLowerCase() === ref.sheet!.toLowerCase());
        if (i < 0) return focusGrid();
        if (i !== sheet) setSheet(i);
      }
      commit();
      setSel({ row: ref.row, col: ref.col, row2: to.row, col2: to.col });
    } catch {
      // Not a cell reference: keep the selection.
    }
    focusGrid();
  };
  /** The link of a cell (of its merged range's first cell). */
  const linkAt = (r: number, c: number) => {
    const m = mergeOf(r, c);
    return sheetStyles?.[m ? m.top : r]?.[m ? m.left : c]?.link;
  };
  /** Opens a cell's link: a web or mail address in a new tab, a place in the workbook by selecting it. */
  const openLinkAt = (r: number, c: number) => {
    const link = linkAt(r, c);
    if (!link) return;
    if (link.startsWith("#")) goToName(link.slice(1));
    else window.open(link, "_blank", "noopener,noreferrer");
  };
  /** Ctrl+click (Cmd+click on a Mac) opens a cell's link; true when it did. */
  const linkClick = (e: PointerEvent<HTMLDivElement>) => {
    if (e.pointerType !== "mouse" || e.button !== 0 || !(e.ctrlKey || e.metaKey) || e.target === cellInputRef.current) return false;
    const hit = cellAt(e, true);
    if (!hit || !linkAt(hit.row, hit.col)) return false;
    e.preventDefault();
    commit();
    openLinkAt(hit.row, hit.col);
    return true;
  };
  let selectionHasLink = false;
  for (let r = b.top; r <= Math.min(b.bottom, b.top + 999) && !selectionHasLink; r++)
    for (let c = b.left; c <= Math.min(b.right, b.left + 199); c++)
      if (sheetStyles?.[r]?.[c]?.link) {
        selectionHasLink = true;
        break;
      }

  /** What a rule allows, in words. */
  const entryText = (rule: Validation) => {
    if (rule.type === "list") return ui.dvFromList;
    const { row, col } = anchorOf(rule.ranges);
    const d = entryDraft(rule, row, col);
    if (rule.type === "custom") return format(ui.dvFormula!, { formula: d.a });
    return format(ui.dvAllowed!, { rule: `${ui[`dv_${rule.type}`]}, ${ui[`cf_${d.operator}`]} ${d.a}${takesTwo(d) ? ` – ${d.b}` : ""}` });
  };
  const toolButton = (label: string, icon: React.ReactNode, onClick: () => void, testId: string, disabled = false) => (
    <button type="button" className="btn btn-ghost min-h-9 gap-1.5 px-2 text-sm" onClick={onClick} disabled={disabled} title={label} data-testid={testId}>
      {icon}
      <span className="hidden sm:inline">{label}</span>
      <span className="sr-only sm:hidden">{label}</span>
    </button>
  );

  return (
    <div className="space-y-3" onKeyDown={onRootKey}>
      <FileDropzone title={ui.dropTitle!} buttonLabel={ui.addFile!} multiple={false} accept={[...input.extensions, ...input.mimeTypes].join(",")} hint={ui.hint} compact onFiles={(fs) => fs[0] && void openFile(fs[0])} />
      {error && (
        <p role="alert" className="text-danger flex items-center gap-2 text-sm" data-testid="sheet-error">
          <CircleAlert size={18} aria-hidden="true" /> {error}
        </p>
      )}
      {opened && (
        <p className="text-muted text-sm" role="status" data-testid="sheet-opened">
          {opened}
        </p>
      )}
      <div className="card space-y-2 p-2 sm:p-3">
        <div role="toolbar" aria-label={ui.toolbar} className="flex flex-wrap items-center gap-1">
          {toolButton(ui.undo!, <Undo2 size={16} aria-hidden="true" />, undo, "sheet-undo", history.at === 0)}
          {toolButton(ui.redo!, <Redo2 size={16} aria-hidden="true" />, redo, "sheet-redo", history.at === history.books.length - 1)}
          <span className="mx-1 h-6 w-px bg-[var(--color-border)]" aria-hidden="true" />
          {toolButton(ui.insertRows!, <BetweenHorizontalStart size={16} aria-hidden="true" />, () => lines("row", true), "sheet-insert-rows")}
          {toolButton(ui.deleteRows!, <Trash2 size={16} aria-hidden="true" />, () => lines("row", false), "sheet-delete-rows")}
          {toolButton(ui.insertCols!, <BetweenVerticalStart size={16} aria-hidden="true" />, () => lines("col", true), "sheet-insert-cols")}
          {toolButton(ui.deleteCols!, <Trash2 size={16} aria-hidden="true" className="rotate-90" />, () => lines("col", false), "sheet-delete-cols")}
          <span className="mx-1 h-6 w-px bg-[var(--color-border)]" aria-hidden="true" />
          {toolButton(ui.fillDown!, <ArrowDownToLine size={16} aria-hidden="true" />, () => fill("down"), "sheet-fill-down", b.top === b.bottom)}
          {toolButton(ui.fillRight!, <ArrowRightToLine size={16} aria-hidden="true" />, () => fill("right"), "sheet-fill-right", b.left === b.right)}
          {toolButton(ui.fillSeries!, <ListOrdered size={16} aria-hidden="true" />, fillSeries, "sheet-fill-series", b.top === b.bottom && b.left === b.right)}
          {toolButton(ui.clear!, <Eraser size={16} aria-hidden="true" />, clearSelection, "sheet-clear")}
          <span className="mx-1 h-6 w-px bg-[var(--color-border)]" aria-hidden="true" />
          <select className="input min-h-9 w-auto max-w-[10rem] py-1 text-sm" aria-label={ui.font} title={ui.font} value={activeStyle?.font ?? ""} onChange={(e) => setFontName(e.target.value)} data-testid="sheet-font">
            <option value="">{ui.fontDefault}</option>
            {(activeStyle?.font && !SHEET_FONTS.includes(activeStyle.font) ? [activeStyle.font, ...SHEET_FONTS] : SHEET_FONTS).map((f) => (
              <option key={f} value={f}>
                {f}
              </option>
            ))}
          </select>
          <select className="input min-h-9 w-auto py-1 text-sm" aria-label={ui.textSize} title={ui.textSize} value={activeStyle?.size ? String(activeStyle.size) : ""} onChange={(e) => setTextSize(e.target.value)} data-testid="sheet-font-size">
            <option value="">{ui.sizeDefault}</option>
            {(activeStyle?.size && !SHEET_SIZES.includes(activeStyle.size) ? [...SHEET_SIZES, activeStyle.size].sort((x, y) => x - y) : SHEET_SIZES).map((n) => (
              <option key={n} value={String(n)}>
                {n}
              </option>
            ))}
          </select>
          {(
            [
              ["bold", ui.bold, Bold],
              ["italic", ui.italic, Italic],
              ["underline", ui.underline, Underline],
              ["strike", ui.strike, Strikethrough],
            ] as const
          ).map(([key, label, Icon]) => (
            <button
              key={key}
              type="button"
              className={`btn min-h-9 min-w-9 px-2 ${activeStyle?.[key] ? "bg-accent-soft text-accent-text" : "btn-ghost"}`}
              aria-label={label}
              aria-pressed={!!activeStyle?.[key]}
              title={label}
              onClick={() => toggleStyle(key)}
              data-testid={`sheet-${key}`}
            >
              <Icon size={16} aria-hidden="true" />
            </button>
          ))}
          <button type="button" className={`btn min-h-9 min-w-9 px-2 ${colorPanel === "color" ? "bg-accent-soft text-accent-text" : "btn-ghost"}`} aria-label={ui.textColor} title={ui.textColor} aria-expanded={colorPanel === "color"} onClick={() => openColor("color")} data-testid="sheet-color-open">
            <Baseline size={16} aria-hidden="true" />
          </button>
          <button type="button" className={`btn min-h-9 min-w-9 px-2 ${colorPanel === "fill" ? "bg-accent-soft text-accent-text" : "btn-ghost"}`} aria-label={ui.fillColor} title={ui.fillColor} aria-expanded={colorPanel === "fill"} onClick={() => openColor("fill")} data-testid="sheet-fill-open">
            <PaintBucket size={16} aria-hidden="true" />
          </button>
          <button type="button" className={`btn min-h-9 min-w-9 px-2 ${colorPanel === "border" ? "bg-accent-soft text-accent-text" : "btn-ghost"}`} aria-label={ui.borders} title={ui.borders} aria-expanded={colorPanel === "border"} onClick={() => openColor("border")} data-testid="sheet-border-open">
            <Grid2x2 size={16} aria-hidden="true" />
          </button>
          {(
            [
              ["left", ui.alignLeft, AlignLeft],
              ["center", ui.alignCenter, AlignCenter],
              ["right", ui.alignRight, AlignRight],
            ] as const
          ).map(([key, label, Icon]) => (
            <button
              key={key}
              type="button"
              className={`btn min-h-9 min-w-9 px-2 ${activeStyle?.align === key ? "bg-accent-soft text-accent-text" : "btn-ghost"}`}
              aria-label={label}
              aria-pressed={activeStyle?.align === key}
              title={label}
              onClick={() => alignCells(key)}
              data-testid={`sheet-align-${key}`}
            >
              <Icon size={16} aria-hidden="true" />
            </button>
          ))}
          {(
            [
              [-1, ui.indentLess, ListIndentDecrease],
              [1, ui.indentMore, ListIndentIncrease],
            ] as const
          ).map(([step, label, Icon]) => (
            <button key={step} type="button" className="btn btn-ghost min-h-9 min-w-9 px-2" aria-label={label} title={label} onClick={() => indentCells(step)} data-testid={step > 0 ? "sheet-indent-more" : "sheet-indent-less"}>
              <Icon size={16} aria-hidden="true" />
            </button>
          ))}
          {(
            [
              ["top", ui.alignTop, AlignVerticalJustifyStart],
              ["middle", ui.alignMiddle, AlignVerticalJustifyCenter],
              ["bottom", ui.alignBottom, AlignVerticalJustifyEnd],
            ] as const
          ).map(([key, label, Icon]) => {
            const on = (activeStyle?.valign ?? "bottom") === key;
            return (
              <button
                key={key}
                type="button"
                className={`btn min-h-9 min-w-9 px-2 ${on ? "bg-accent-soft text-accent-text" : "btn-ghost"}`}
                aria-label={label}
                aria-pressed={on}
                title={label}
                onClick={() => valignCells(key === "bottom" ? undefined : key)}
                data-testid={`sheet-valign-${key}`}
              >
                <Icon size={16} aria-hidden="true" />
              </button>
            );
          })}
          <button
            type="button"
            className={`btn min-h-9 min-w-9 px-2 ${activeStyle?.wrap ? "bg-accent-soft text-accent-text" : "btn-ghost"}`}
            aria-label={ui.wrap}
            aria-pressed={!!activeStyle?.wrap}
            title={ui.wrap}
            onClick={toggleWrap}
            data-testid="sheet-wrap"
          >
            <WrapText size={16} aria-hidden="true" />
          </button>
          <select className="input min-h-9 w-auto max-w-[10rem] py-1 text-sm" aria-label={ui.rotate} title={ui.rotate} value={String(activeStyle?.rotate ?? 0)} onChange={(e) => rotateCells(e.target.value)} data-testid="sheet-rotate">
            <option value="0">{ui.rotateNone}</option>
            {[...new Set([45, 90, -45, -90, ...(typeof activeStyle?.rotate === "number" ? [activeStyle.rotate] : [])])].map((n) => (
              <option key={n} value={n}>
                {format(n > 0 ? ui.rotateUp! : ui.rotateDown!, { n: Math.abs(n) })}
              </option>
            ))}
            <option value="stacked">{ui.rotateStacked}</option>
          </select>
          <button
            type="button"
            className={`btn min-h-9 min-w-9 px-2 ${selectionMerged ? "bg-accent-soft text-accent-text" : "btn-ghost"}`}
            aria-label={selectionMerged ? ui.unmerge : ui.merge}
            aria-pressed={selectionMerged}
            title={selectionMerged ? ui.unmerge : ui.merge}
            onClick={mergeSelection}
            disabled={!selectionMerged && b.top === b.bottom && b.left === b.right}
            data-testid="sheet-merge"
          >
            {selectionMerged ? <TableCellsSplit size={16} aria-hidden="true" /> : <TableCellsMerge size={16} aria-hidden="true" />}
          </button>
          <button type="button" className="btn btn-ghost min-h-9 min-w-9 px-2" aria-label={ui.pictureAdd} title={ui.pictureAdd} onClick={() => pictureInput.current?.click()} data-testid="sheet-picture-add">
            <ImagePlus size={16} aria-hidden="true" />
          </button>
          <button type="button" className="btn btn-ghost min-h-9 min-w-9 px-2" aria-label={ui.chartAdd} title={ui.chartAdd} onClick={addChart} data-testid="sheet-chart-add">
            <ChartColumn size={16} aria-hidden="true" />
          </button>
          <input
            ref={pictureInput}
            type="file"
            accept="image/*"
            multiple
            className="hidden"
            tabIndex={-1}
            aria-hidden="true"
            onChange={(e) => {
              const files = [...(e.target.files ?? [])];
              e.target.value = "";
              commit();
              void addPictures(files);
            }}
            data-testid="sheet-picture-input"
          />
          <button type="button" className="btn btn-ghost min-h-9 min-w-9 px-2" aria-label={ui.clearFormat} title={ui.clearFormat} onClick={() => formatCells((st) => (st?.note ? { note: st.note } : undefined))} data-testid="sheet-clear-format">
            <RemoveFormatting size={16} aria-hidden="true" />
          </button>
          <span className="mx-1 h-6 w-px bg-[var(--color-border)]" aria-hidden="true" />
          <select
            className="input min-h-9 w-auto max-w-[13rem] py-1 text-sm"
            aria-label={ui.numberFormat}
            title={ui.numberFormat}
            value={activeStyle?.numFmt ?? ""}
            onChange={(e) => setNumberFormat(e.target.value)}
            data-testid="sheet-numfmt"
          >
            <option value="">{ui.fmtGeneral}</option>
            {NUMBER_FORMATS.map(([code, name, sample]) => (
              <option key={code} value={code}>{`${ui[name]} (${formatNumber(sample, code, locale)?.text ?? code})`}</option>
            ))}
            {activeStyle?.numFmt && !NUMBER_FORMATS.some(([code]) => code === activeStyle.numFmt) && <option value={activeStyle.numFmt}>{format(ui.fmtCustom!, { code: activeStyle.numFmt })}</option>}
          </select>
          <button type="button" className="btn btn-ghost min-h-9 min-w-9 px-2" aria-label={ui.moreDecimals} title={ui.moreDecimals} onClick={() => stepDecimals(1)} data-testid="sheet-more-decimals">
            <DecimalsArrowRight size={16} aria-hidden="true" />
          </button>
          <button type="button" className="btn btn-ghost min-h-9 min-w-9 px-2" aria-label={ui.fewerDecimals} title={ui.fewerDecimals} onClick={() => stepDecimals(-1)} data-testid="sheet-fewer-decimals">
            <DecimalsArrowLeft size={16} aria-hidden="true" />
          </button>
          <span className="mx-1 h-6 w-px bg-[var(--color-border)]" aria-hidden="true" />
          <button type="button" className="btn btn-ghost min-h-9 gap-1.5 px-2 text-sm" onClick={openWidth} title={ui.widthTitle} aria-expanded={widthOpen} data-testid="sheet-width-open">
            <MoveHorizontal size={16} aria-hidden="true" />
            <span className="hidden sm:inline">{ui.width}</span>
            <span className="sr-only sm:hidden">{ui.width}</span>
          </button>
          <button type="button" className="btn btn-ghost min-h-9 gap-1.5 px-2 text-sm" onClick={openHeight} title={ui.heightTitle} aria-expanded={heightOpen} data-testid="sheet-height-open">
            <MoveVertical size={16} aria-hidden="true" />
            <span className="hidden sm:inline">{ui.height}</span>
            <span className="sr-only sm:hidden">{ui.height}</span>
          </button>
          {/* An action menu: it always shows its name, and each choice freezes at once. */}
          <select className="input min-h-9 w-auto max-w-[11rem] py-1 text-sm" aria-label={ui.freeze} title={ui.freeze} value="" onChange={(e) => freezeAt(e.target.value)} data-testid="sheet-freeze">
            <option value="" disabled hidden>
              {freeze ? `${ui.freeze} (${cellName(fr, fc)})` : ui.freeze}
            </option>
            <option value="panes" disabled={sel.row === 0 && sel.col === 0}>
              {`${ui.freezePanes} (${cellName(sel.row, sel.col)})`}
            </option>
            <option value="row">{ui.freezeRow}</option>
            <option value="col">{ui.freezeCol}</option>
            <option value="none" disabled={!freeze}>
              {ui.unfreeze}
            </option>
          </select>
          <select className="input min-h-9 w-auto max-w-[11rem] py-1 text-sm" aria-label={ui.hide} title={ui.hide} value="" onChange={(e) => hideLines(e.target.value)} data-testid="sheet-hide">
            <option value="" disabled hidden>
              {ui.hide}
            </option>
            <option value="rows" disabled={b.bottom - b.top >= MAX_HIDE}>
              {`${ui.hideRows} (${b.top === b.bottom ? b.top + 1 : `${b.top + 1}–${b.bottom + 1}`})`}
            </option>
            <option value="cols" disabled={b.right - b.left >= MAX_HIDE}>
              {`${ui.hideCols} (${b.left === b.right ? colName(b.left) : `${colName(b.left)}–${colName(b.right)}`})`}
            </option>
            <option value="show-rows" disabled={!hiddenRows?.some((i) => i >= b.top && i <= b.bottom)}>
              {ui.showRows}
            </option>
            <option value="show-cols" disabled={!hiddenCols?.some((i) => i >= b.left && i <= b.right)}>
              {ui.showCols}
            </option>
            <option value="show-all" disabled={!hiddenRows && !hiddenCols}>
              {ui.showAll}
            </option>
          </select>
          <select className="input min-h-9 w-auto max-w-[11rem] py-1 text-sm" aria-label={ui.group} title={ui.group} value="" onChange={(e) => groupAs(e.target.value)} data-testid="sheet-group">
            <option value="" disabled hidden>
              {ui.group}
            </option>
            {(["row", "col"] as const).map((axis) => {
              const [from, to] = axis === "row" ? [b.top, b.bottom] : [b.left, b.right];
              const name = (i: number) => (axis === "row" ? `${i + 1}` : colName(i));
              const levels = levelsOf(axis);
              const inside = levels.slice(from, to + 1);
              const deepest = levels.reduce((a, v) => Math.max(a, v), 0);
              const lines = from === to ? name(from) : `${name(from)}–${name(to)}`;
              return (
                <optgroup key={axis} label={axis === "row" ? ui.groupRows : ui.groupCols}>
                  <option value={`${axis}:add`} disabled={to - from >= MAX_HIDE || inside.includes(MAX_LEVEL)}>
                    {format(ui.groupAdd!, { lines })}
                  </option>
                  <option value={`${axis}:drop`} disabled={to - from >= MAX_HIDE || !inside.some((v) => v > 0)}>
                    {format(ui.groupDrop!, { lines })}
                  </option>
                  {deepest > 0 &&
                    Array.from({ length: deepest + 1 }, (_, i) => (
                      <option key={i} value={`${axis}:${i + 1}`}>
                        {i === 0 ? ui.closeGroups : i === deepest ? ui.openGroups : format(ui.groupLevel!, { n: i })}
                      </option>
                    ))}
                </optgroup>
              );
            })}
          </select>
          <button type="button" className="btn btn-ghost min-h-9 gap-1.5 px-2 text-sm" onClick={openLink} title={`${ui.link} (Ctrl+K)`} aria-expanded={linkPanel !== null} data-testid="sheet-link-open-panel">
            <Link2 size={16} aria-hidden="true" />
            <span className="hidden sm:inline">{ui.link}</span>
            <span className="sr-only sm:hidden">{ui.link}</span>
          </button>
          <button type="button" className="btn btn-ghost min-h-9 gap-1.5 px-2 text-sm" onClick={openCond} title={ui.cfTitle} aria-expanded={condOpen} data-testid="sheet-cf-open">
            <Highlighter size={16} aria-hidden="true" />
            <span className="hidden sm:inline">{ui.cfOpen}</span>
            <span className="sr-only sm:hidden">{ui.cfOpen}</span>
          </button>
          <button type="button" className="btn btn-ghost min-h-9 gap-1.5 px-2 text-sm" onClick={openEntry} title={ui.dvTitle} aria-expanded={entryOpen} data-testid="sheet-dv-open">
            <ListChecks size={16} aria-hidden="true" />
            <span className="hidden sm:inline">{ui.dvOpen}</span>
            <span className="sr-only sm:hidden">{ui.dvOpen}</span>
          </button>
          <button type="button" className="btn btn-ghost min-h-9 gap-1.5 px-2 text-sm" onClick={openNote} title={`${ui.cellNote} (Shift+F2)`} aria-expanded={notePanel !== null} data-testid="sheet-note-open">
            <StickyNote size={16} aria-hidden="true" />
            <span className="hidden sm:inline">{ui.cellNote}</span>
            <span className="sr-only sm:hidden">{ui.cellNote}</span>
          </button>
          <button type="button" className="btn btn-ghost min-h-9 gap-1.5 px-2 text-sm" onClick={() => openFind(true)} title={ui.find} aria-expanded={finding !== null} data-testid="sheet-find-open">
            <Search size={16} aria-hidden="true" />
            <span className="hidden sm:inline">{ui.find}</span>
            <span className="sr-only sm:hidden">{ui.find}</span>
          </button>
          <button type="button" className="btn btn-ghost min-h-9 gap-1.5 px-2 text-sm" onClick={openSort} title={ui.sort} aria-expanded={sorting !== null} data-testid="sheet-sort-open">
            <ArrowDownAZ size={16} aria-hidden="true" />
            <span className="hidden sm:inline">{ui.sort}</span>
            <span className="sr-only sm:hidden">{ui.sort}</span>
          </button>
          <button type="button" className="btn btn-ghost min-h-9 gap-1.5 px-2 text-sm" onClick={openDupes} title={ui.dupTitle} aria-expanded={dupes !== null} data-testid="sheet-duplicates-open">
            <CopyMinus size={16} aria-hidden="true" />
            <span className="hidden sm:inline">{ui.dup}</span>
            <span className="sr-only sm:hidden">{ui.dup}</span>
          </button>
          <button type="button" className="btn btn-ghost min-h-9 gap-1.5 px-2 text-sm" onClick={openFilter} title={ui.filterTitle} aria-expanded={filterCol !== null} data-testid="sheet-filter-open">
            <Funnel size={16} aria-hidden="true" />
            <span className="hidden sm:inline">{ui.filter}</span>
            <span className="sr-only sm:hidden">{ui.filter}</span>
          </button>
          <button type="button" className="btn btn-ghost min-h-9 gap-1.5 px-2 text-sm" onClick={openNames} title={ui.namesTitle} aria-expanded={namesOpen} data-testid="sheet-names-open">
            <Tag size={16} aria-hidden="true" />
            <span className="hidden sm:inline">{ui.names}</span>
            <span className="sr-only sm:hidden">{ui.names}</span>
          </button>
        </div>
        {colorPanel === "border" && (
          <div
            className="flex flex-wrap items-center gap-1.5"
            role="group"
            aria-label={ui.borders}
            onKeyDown={(e) => {
              if (e.key === "Escape") closeColor();
            }}
            data-testid="sheet-border-panel"
          >
            <span className="mr-1 text-sm font-semibold">{ui.borders}</span>
            {BORDER_PRESETS.map(([preset, key, Icon]) => (
              <button key={preset} type="button" className="btn btn-secondary min-h-9 min-w-9 px-2" aria-label={ui[key]} title={ui[key]} onClick={() => borderCells(preset)} data-testid={`sheet-border-${preset}`}>
                <Icon size={16} aria-hidden="true" />
              </button>
            ))}
            <label className="ms-2 flex items-center gap-1.5 text-sm">
              {ui.borderLine}
              <select className="input min-h-9 w-auto py-1 text-sm" value={borderLine} onChange={(e) => setBorderLine(e.target.value as BorderStyle)} data-testid="sheet-border-line">
                {BORDER_LINES.map(([style, key]) => (
                  <option key={style} value={style}>
                    {ui[key]}
                  </option>
                ))}
              </select>
            </label>
            <label className="flex items-center gap-1.5 text-sm">
              {ui.borderColor}
              <select className="input min-h-9 w-auto py-1 text-sm" value={borderColor} onChange={(e) => setBorderColor(e.target.value)} data-testid="sheet-border-color">
                <option value="">{ui.colorAuto}</option>
                {TEXT_COLORS.map(([hex, name]) => (
                  <option key={hex} value={hex}>
                    {ui[name]}
                  </option>
                ))}
              </select>
            </label>
            <button type="button" className="btn btn-ghost ms-auto min-h-9 min-w-9 px-2" aria-label={ui.borderClose} title={ui.borderClose} onClick={closeColor} data-testid="sheet-border-close">
              <X size={16} aria-hidden="true" />
            </button>
          </div>
        )}
        {(colorPanel === "color" || colorPanel === "fill") && (
          <div
            className="flex flex-wrap items-center gap-1.5"
            role="group"
            aria-label={colorPanel === "color" ? ui.textColor : ui.fillColor}
            onKeyDown={(e) => {
              if (e.key === "Escape") closeColor();
            }}
            data-testid="sheet-color-panel"
          >
            <span className="mr-1 text-sm font-semibold">{colorPanel === "color" ? ui.textColor : ui.fillColor}</span>
            <button type="button" className="btn btn-secondary min-h-9 px-3 text-sm" onClick={() => colorCells(colorPanel, null)} data-testid="sheet-color-none">
              {colorPanel === "color" ? ui.colorAuto : ui.noFill}
            </button>
            {(colorPanel === "color" ? TEXT_COLORS : FILL_COLORS).map(([hex, name]) => (
              <button
                key={hex}
                type="button"
                className="h-8 w-8 rounded-md border border-[var(--color-border-strong)]"
                style={{ background: `#${hex}` }}
                aria-label={ui[name]}
                title={ui[name]}
                onClick={() => colorCells(colorPanel, hex)}
                data-testid={`sheet-swatch-${hex}`}
              />
            ))}
            <label className="btn btn-ghost min-h-9 cursor-pointer gap-1.5 px-2 text-sm">
              {ui.customColor}
              <input
                key={colorPanel}
                type="color"
                className="h-6 w-7 cursor-pointer border-0 bg-transparent p-0"
                defaultValue={colorPanel === "color" ? "#c00000" : "#ffff00"}
                // Applied when the picker closes (change), not on every colour passed on the way (input).
                ref={(el) => {
                  if (!el) return;
                  const kind = colorPanel;
                  const pick = () => colorCells(kind, el.value.slice(1).toUpperCase());
                  el.addEventListener("change", pick);
                  return () => el.removeEventListener("change", pick);
                }}
                data-testid="sheet-color-custom"
              />
            </label>
            <button type="button" className="btn btn-ghost ms-auto min-h-9 min-w-9 px-2" aria-label={ui.colorClose} title={ui.colorClose} onClick={closeColor} data-testid="sheet-color-close">
              <X size={16} aria-hidden="true" />
            </button>
          </div>
        )}
        {widthPanel && (
          <form
            noValidate
            aria-label={heightOpen ? ui.heightTitle : ui.widthTitle}
            className="bg-surface-2 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg p-2 text-sm"
            data-testid={heightOpen ? "sheet-height" : "sheet-width"}
            onSubmit={(e) => {
              e.preventDefault();
              applyWidth("set");
            }}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                e.preventDefault();
                closeWidth();
              }
            }}
          >
            <label className="flex items-center gap-2">
              <span className="font-medium" data-testid={heightOpen ? "sheet-height-rows" : "sheet-width-cols"}>
                {heightOpen
                  ? widthPanel.from === widthPanel.to
                    ? format(ui.heightOfRow!, { row: widthPanel.from + 1 })
                    : format(ui.heightOfRows!, { from: widthPanel.from + 1, to: widthPanel.to + 1 })
                  : format(ui.widthOf!, { cols: widthPanel.from === widthPanel.to ? colName(widthPanel.from) : `${colName(widthPanel.from)}:${colName(widthPanel.to)}` })}
              </span>
              <input
                ref={widthInputRef}
                className="input min-h-9 w-24 py-1"
                type="number"
                min={heightOpen ? 1 : 0.5}
                max={heightOpen ? MAX_ROW_HEIGHT : MAX_COL_WIDTH}
                step="any"
                value={widthPanel.draft}
                aria-invalid={widthPanel.invalid}
                aria-describedby={widthPanel.invalid ? "sheet-width-error" : undefined}
                onChange={(e) => setWidthPanel({ ...widthPanel, draft: e.target.value, invalid: false })}
                data-testid={heightOpen ? "sheet-height-input" : "sheet-width-input"}
              />
            </label>
            <span className="flex flex-wrap gap-1">
              <button type="submit" className="btn btn-primary min-h-9 px-3 text-sm" data-testid={heightOpen ? "sheet-height-apply" : "sheet-width-apply"}>
                {ui.widthApply}
              </button>
              <button type="button" className="btn btn-secondary min-h-9 px-3 text-sm" onClick={() => applyWidth("fit")} data-testid={heightOpen ? "sheet-height-fit" : "sheet-width-fit"}>
                {ui.widthFit}
              </button>
              <button type="button" className="btn btn-secondary min-h-9 px-3 text-sm" onClick={() => applyWidth("default")} data-testid={heightOpen ? "sheet-height-default" : "sheet-width-default"}>
                {heightOpen ? ui.heightDefault : ui.widthDefault}
              </button>
              <button type="button" className="btn btn-ghost min-h-9 px-3 text-sm" onClick={closeWidth} data-testid={heightOpen ? "sheet-height-cancel" : "sheet-width-cancel"}>
                {common.actions.cancel}
              </button>
            </span>
            {widthPanel.invalid && (
              <p id="sheet-width-error" className="text-danger w-full" role="alert" data-testid={heightOpen ? "sheet-height-error" : "sheet-width-error"}>
                {heightOpen ? ui.heightInvalid : ui.widthInvalid}
              </p>
            )}
          </form>
        )}
        {linkPanel && (
          <div
            role="group"
            aria-label={ui.linkTitle}
            className="bg-surface-2 flex items-start gap-2 rounded-lg p-2 text-sm"
            data-testid="sheet-link"
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                e.preventDefault();
                closeLink();
              }
            }}
          >
            <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-2">
              <input
                ref={linkRef}
                className="input min-h-9 w-72 max-w-full py-1"
                aria-label={ui.linkAddress}
                placeholder={ui.linkPlaceholder}
                aria-invalid={linkPanel.invalid || undefined}
                aria-describedby={linkPanel.invalid ? "sheet-link-error" : undefined}
                value={linkPanel.draft}
                onChange={(e) => setLinkPanel({ draft: e.target.value, invalid: false })}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    applyLink();
                  }
                }}
                spellCheck={false}
                autoComplete="off"
                data-testid="sheet-link-address"
              />
              <button type="button" className="btn btn-secondary min-h-9 px-3 text-sm" onClick={applyLink} data-testid="sheet-link-apply">
                {ui.linkApply}
              </button>
              <button type="button" className="btn btn-ghost min-h-9 px-3 text-sm" onClick={removeLink} disabled={!selectionHasLink} data-testid="sheet-link-remove">
                {ui.linkRemove}
              </button>
              <button type="button" className="btn btn-ghost min-h-9 px-3 text-sm" onClick={() => openLinkAt(sel.row, sel.col)} disabled={!linkAt(sel.row, sel.col)} data-testid="sheet-link-go">
                {ui.linkOpen}
              </button>
              {linkPanel.invalid && (
                <span id="sheet-link-error" className="text-danger w-full" role="alert" data-testid="sheet-link-error">
                  {ui.linkInvalid}
                </span>
              )}
            </div>
            <button type="button" className="btn btn-ghost btn-icon min-h-9 min-w-9 shrink-0" onClick={closeLink} aria-label={ui.linkClose} title={ui.linkClose} data-testid="sheet-link-close">
              <X size={16} aria-hidden="true" />
            </button>
          </div>
        )}
        {condOpen && (
          <ConditionalPanel
            key={sheet}
            ui={ui}
            rules={book.sheets[sheet]!.conditional}
            names={knownNames}
            selection={rangesText([b])}
            onChange={(rules) => apply((bk) => setRules(bk, sheet, rules))}
            onClose={() => {
              setCondOpen(false);
    setEntryOpen(false);
    setFilterCol(null);
    setNamesOpen(false);
              focusGrid();
            }}
          />
        )}
        {entryOpen && (
          <EntryPanel
            key={`${sheet}:${sel.row}:${sel.col}`}
            ui={ui}
            rule={entryRuleHere}
            names={knownNames}
            row={sel.row}
            col={sel.col}
            onChange={(rule) => {
              // The rule is written for the active cell; the box's first one may be another.
              const move = (f: string) => shiftFormula(f, b.top - sel.row, b.left - sel.col);
              apply((bk) => setValidation(bk, sheet, b, rule && { ...rule, formulas: rule.formulas.map(move) }));
            }}
            onClose={() => {
              setEntryOpen(false);
              setFilterCol(null);
              setNamesOpen(false);
              focusGrid();
            }}
          />
        )}
        {notePanel && (
          <div
            role="group"
            aria-label={format(ui.noteTitle!, { cell: cellName(noteCell.row, noteCell.col) })}
            className="bg-surface-2 flex items-start gap-2 rounded-lg p-2 text-sm"
            data-testid="sheet-note"
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                e.preventDefault();
                closeNote();
              } else if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
                e.preventDefault();
                applyNote(notePanel.draft);
              }
            }}
          >
            <div className="flex min-w-0 flex-1 flex-wrap items-end gap-x-3 gap-y-2">
              <label className="flex w-96 max-w-full flex-col gap-1">
                <span className="font-semibold">{format(ui.noteTitle!, { cell: cellName(noteCell.row, noteCell.col) })}</span>
                <textarea ref={noteRef} className="input min-h-20 w-full py-1" rows={3} maxLength={MAX_NOTE} value={notePanel.draft} onChange={(e) => setNotePanel({ draft: e.target.value })} data-testid="sheet-note-draft" />
              </label>
              <button type="button" className="btn btn-secondary min-h-9 px-3 text-sm" onClick={() => applyNote(notePanel.draft)} data-testid="sheet-note-apply">
                {ui.noteApply}
              </button>
              <button type="button" className="btn btn-ghost min-h-9 px-3 text-sm" onClick={() => applyNote("")} disabled={!activeNote} data-testid="sheet-note-remove">
                {ui.noteRemove}
              </button>
            </div>
            <button type="button" className="btn btn-ghost btn-icon min-h-9 min-w-9 shrink-0" onClick={closeNote} aria-label={ui.noteClose} title={ui.noteClose} data-testid="sheet-note-close">
              <X size={16} aria-hidden="true" />
            </button>
          </div>
        )}
        {finding && (
          <div
            role="search"
            aria-label={ui.findTitle}
            className="bg-surface-2 flex items-start gap-2 rounded-lg p-2 text-sm"
            data-testid="sheet-find"
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                e.preventDefault();
                closeFind();
              }
            }}
          >
            <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-2">
            <input
              ref={findRef}
              className="input min-h-9 w-44 py-1"
              aria-label={ui.findWhat}
              placeholder={ui.findWhat}
              value={finding.query}
              onChange={(e) => {
                setFinding({ ...finding, query: e.target.value });
                setFindNote(null);
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  findStep(e.shiftKey);
                }
              }}
              data-testid="sheet-find-query"
            />
            <span className="flex gap-1">
              <button type="button" className="btn btn-ghost btn-icon min-h-9 min-w-9" onClick={() => findStep(true)} disabled={!matches.length} aria-label={ui.findPrev} title={ui.findPrev} data-testid="sheet-find-prev">
                <ChevronUp size={16} aria-hidden="true" />
              </button>
              <button type="button" className="btn btn-ghost btn-icon min-h-9 min-w-9" onClick={() => findStep(false)} disabled={!matches.length} aria-label={ui.findNext} title={ui.findNext} data-testid="sheet-find-next">
                <ChevronDown size={16} aria-hidden="true" />
              </button>
            </span>
            <span className="text-muted tabular-nums" role="status" data-testid="sheet-find-status">
              {findNote ?? (finding.query ? (matches.length ? format(ui.findCount!, { at: matchAt >= 0 ? matchAt + 1 : "–", count: matches.length }) : ui.findNone) : "")}
            </span>
            <label className="flex items-center gap-2">
              <input type="checkbox" checked={finding.matchCase} onChange={(e) => setFinding({ ...finding, matchCase: e.target.checked })} className="accent-[var(--color-accent)] size-4" data-testid="sheet-find-case" />
              {ui.findCase}
            </label>
            <label className="flex items-center gap-2">
              <input type="checkbox" checked={finding.wholeCell} onChange={(e) => setFinding({ ...finding, wholeCell: e.target.checked })} className="accent-[var(--color-accent)] size-4" data-testid="sheet-find-whole" />
              {ui.findWhole}
            </label>
            {finding.replacing && (
              <span className="flex w-full flex-wrap items-center gap-2">
                <input
                  className="input min-h-9 w-44 py-1"
                  aria-label={ui.replaceWith}
                  placeholder={ui.replaceWith}
                  value={finding.replacement}
                  onChange={(e) => setFinding({ ...finding, replacement: e.target.value })}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      replaceOne();
                    }
                  }}
                  data-testid="sheet-replace-with"
                />
                <button type="button" className="btn btn-secondary min-h-9 px-3 text-sm" onClick={replaceOne} disabled={!matches.length} data-testid="sheet-replace">
                  {ui.replace}
                </button>
                <button type="button" className="btn btn-secondary min-h-9 px-3 text-sm" onClick={replaceAll} disabled={!matches.length} data-testid="sheet-replace-all">
                  {ui.replaceAll}
                </button>
              </span>
            )}
            </div>
            <button type="button" className="btn btn-ghost btn-icon min-h-9 min-w-9 shrink-0" onClick={closeFind} aria-label={ui.findClose} title={ui.findClose} data-testid="sheet-find-close">
              <X size={16} aria-hidden="true" />
            </button>
          </div>
        )}
        {namesOpen && (
          <NamesPanel
            ui={ui}
            names={book.names ?? []}
            sheet={book.sheets[sheet]!.name}
            selection={selectionName(sel, b)}
            onSet={(name) => apply((bk) => setName(bk, name))}
            onRemove={(name) => apply((bk) => removeName(bk, name))}
            onGo={(name) => goToName(name)}
            onClose={() => {
              setNamesOpen(false);
              focusGrid();
            }}
          />
        )}
        {filterCol !== null && (
          <div
            ref={filterRef}
            role="group"
            aria-label={ui.filterTitle}
            tabIndex={-1}
            className="bg-surface-2 rounded-lg p-2 text-sm outline-none"
            data-testid="sheet-filter"
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                e.preventDefault();
                closeFilter();
              }
            }}
          >
            {filter && filterCol >= filter.range.left && filterCol <= filter.range.right ? (
              <FilterPanel
                key={`${sheet}:${filterCol}`}
                ui={ui}
                columns={Array.from({ length: filter.range.right - filter.range.left + 1 }, (_, i) => filter.range.left + i).map((c) => ({ col: c, title: columnTitle(c), active: filter.columns.some((x) => x.col === c) }))}
                col={filterCol}
                column={filter.columns.find((x) => x.col === filterCol)}
                items={filterValues}
                colors={filterHues}
                locale={locale}
                onColumn={setFilterCol}
                onApply={(column) => {
                  changeFilter(withColumn(filter, filterCol, column));
                  closeFilter();
                }}
                onRemove={() => {
                  changeFilter(null);
                  closeFilter();
                }}
                onClose={closeFilter}
              />
            ) : (
              <p role="status" data-testid="sheet-filter-empty">
                {ui.filterNoTable}
              </p>
            )}
          </div>
        )}
        {filter && filter.columns.length > 0 && (
          <div className="flex flex-wrap items-center gap-2 text-sm" data-testid="sheet-filter-status">
            <span role="status">{format(ui.filterStatus!, { shown: nf.format(filter.range.bottom - filter.range.top - filteredSet.size), total: nf.format(filter.range.bottom - filter.range.top) })}</span>
            <button
              type="button"
              className="btn btn-ghost min-h-9 px-2 text-sm"
              onClick={() => {
                commit();
                changeFilter(filter);
              }}
              title={ui.filterAgainHint}
              data-testid="sheet-filter-again"
            >
              {ui.filterAgain}
            </button>
            <button
              type="button"
              className="btn btn-ghost min-h-9 px-2 text-sm"
              onClick={() => {
                commit();
                changeFilter({ ...filter, columns: [] });
                focusGrid();
              }}
              data-testid="sheet-filter-show"
            >
              {ui.filterShowAll}
            </button>
          </div>
        )}
        {filterNote && (
          <p className="text-danger text-sm" role="alert" data-testid="sheet-filter-many">
            {filterNote}
          </p>
        )}
        {dupes && (
          <DuplicatesPanel
            key={`${sheet}:${dupes.top}:${dupes.left}:${dupes.bottom}:${dupes.right}`}
            ui={ui}
            range={dupes}
            name={`${cellName(dupes.top, dupes.left)}:${cellName(dupes.bottom, dupes.right)}`}
            cells={cells}
            value={cellValue}
            columnName={(c, header) => {
              const title = header ? displayValue(calc.value(sheet, dupes.top, c)) : "";
              return title ? `${title} (${colName(c)})` : format(ui.sortColumn!, { col: colName(c) });
            }}
            merged={(rows) => (merges ?? []).some((m) => overlaps(m, rows))}
            number={(n) => nf.format(n)}
            cancel={common.actions.cancel}
            onRemove={removeDupes}
            onClose={closeDupes}
          />
        )}
        {sorting && (
          <div
            role="group"
            aria-label={ui.sortTitle}
            className="bg-surface-2 flex flex-wrap items-center gap-x-4 gap-y-2 rounded-lg p-2 text-sm"
            data-testid="sheet-sort"
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                e.preventDefault();
                closeSort();
              }
            }}
          >
            <span className="font-medium" data-testid="sheet-sort-range">
              {format(ui.sortRange!, { range: `${cellName(sorting.range.top, sorting.range.left)}:${cellName(sorting.range.bottom, sorting.range.right)}` })}
            </span>
            {sorting.keys.map((k, level) => {
              const change = (next: Partial<SortKey>) => setSorting({ ...sorting, keys: sorting.keys.map((x, i) => (i === level ? { ...x, ...next } : x)) });
              return (
                <span key={level} className="flex flex-wrap items-center gap-2">
                  <label className="flex items-center gap-2">
                    {level ? ui.sortThen : ui.sortBy}
                    <select ref={level ? undefined : sortFirstRef} className="input min-h-9 w-auto max-w-60 py-1" value={k.col} onChange={(e) => change({ col: Number(e.target.value) })} data-testid={level ? `sheet-sort-key-${level + 1}` : "sheet-sort-key"}>
                      {Array.from({ length: sorting.range.right - sorting.range.left + 1 }, (_, i) => {
                        const c = sorting.range.left + i;
                        const title = sorting.header ? displayValue(calc.value(sheet, sorting.range.top, c)) : "";
                        return (
                          <option key={c} value={c} disabled={sorting.keys.some((x, n) => n !== level && x.col === c)}>
                            {title ? `${title} (${colName(c)})` : format(ui.sortColumn!, { col: colName(c) })}
                          </option>
                        );
                      })}
                    </select>
                  </label>
                  {sorting.keys.length > 1 && (
                    <>
                      <select className="input min-h-9 w-auto py-1" aria-label={format(ui.sortOrder!, { n: level + 1 })} value={k.descending ? "desc" : "asc"} onChange={(e) => change({ descending: e.target.value === "desc" })} data-testid={`sheet-sort-order-${level + 1}`}>
                        <option value="asc">{ui.sortAsc}</option>
                        <option value="desc">{ui.sortDesc}</option>
                      </select>
                      <button type="button" className="btn btn-ghost min-h-9 min-w-9 px-2" onClick={() => removeSortKey(level)} aria-label={format(ui.sortRemove!, { n: level + 1 })} title={format(ui.sortRemove!, { n: level + 1 })} data-testid={`sheet-sort-remove-${level + 1}`}>
                        <X size={16} aria-hidden="true" />
                      </button>
                    </>
                  )}
                </span>
              );
            })}
            {sorting.keys.length < Math.min(MAX_SORT_KEYS, sorting.range.right - sorting.range.left + 1) && (
              <button type="button" className="btn btn-ghost min-h-9 gap-1.5 px-2 text-sm" onClick={addSortKey} data-testid="sheet-sort-add">
                <Plus size={16} aria-hidden="true" /> {ui.sortAdd}
              </button>
            )}
            <label className="flex items-center gap-2">
              <input type="checkbox" checked={sorting.header} onChange={(e) => setSorting({ ...sorting, header: e.target.checked })} className="accent-[var(--color-accent)] size-4" data-testid="sheet-sort-header" />
              {ui.sortHeader}
            </label>
            <span className="flex flex-wrap gap-1">
              {sorting.keys.length > 1 ? (
                <button type="button" className="btn btn-primary min-h-9 px-3 text-sm" onClick={() => doSort()} disabled={sortBlocked} data-testid="sheet-sort-go">
                  {ui.sort}
                </button>
              ) : (
                <>
                  <button type="button" className="btn btn-secondary min-h-9 gap-1.5 px-3 text-sm" onClick={() => doSort(false)} disabled={sortBlocked} data-testid="sheet-sort-asc">
                    <ArrowDownAZ size={16} aria-hidden="true" /> {ui.sortAsc}
                  </button>
                  <button type="button" className="btn btn-secondary min-h-9 gap-1.5 px-3 text-sm" onClick={() => doSort(true)} disabled={sortBlocked} data-testid="sheet-sort-desc">
                    <ArrowDownZA size={16} aria-hidden="true" /> {ui.sortDesc}
                  </button>
                </>
              )}
              <button type="button" className="btn btn-ghost min-h-9 px-3 text-sm" onClick={closeSort} data-testid="sheet-sort-cancel">
                {common.actions.cancel}
              </button>
            </span>
            {sortBlocked && (
              <span className="text-danger w-full" role="alert" data-testid="sheet-sort-merged">
                {ui.sortMerged}
              </span>
            )}
          </div>
        )}
        <div className="flex items-center gap-2">
          <input
            className="input min-h-9 w-28 shrink-0 font-mono text-sm"
            aria-label={ui.nameBox}
            value={nameDraft ?? selectionLabel()}
            onFocus={(e) => {
              setNameDraft(selectionLabel());
              e.currentTarget.select();
            }}
            onChange={(e) => setNameDraft(e.target.value)}
            onBlur={() => setNameDraft(null)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                goToName(e.currentTarget.value, true);
              } else if (e.key === "Escape") {
                setNameDraft(null);
                focusGrid();
              }
            }}
            data-testid="sheet-namebox"
          />
          <span className="text-muted font-serif text-sm italic" aria-hidden="true">
            fx
          </span>
          <input
            ref={barRef}
            className="input min-h-9 min-w-0 flex-1 font-mono text-sm"
            aria-label={ui.formulaBar}
            value={editing ? editing.draft : activeRaw}
            onFocus={() => {
              const ed = editRef.current;
              if (ed) setEditing({ ...ed, where: "bar" });
              else setEditing({ sheet, row: sel.row, col: sel.col, draft: activeRaw, mode: "edit", where: "bar" });
            }}
            onChange={(e) => onDraft(e.target.value)}
            onKeyDown={onEditorKey}
            onBlur={(e) => {
              if (e.relatedTarget !== cellInputRef.current) commit();
            }}
            spellCheck={false}
            autoComplete="off"
            data-testid="sheet-formula"
          />
        </div>
        {refused && (
          <p className={`text-sm break-words ${refused.kept ? "text-muted" : "text-danger"}`} role="alert" data-testid="sheet-refused">
            {format(refused.kept ? ui.dvKept! : ui.dvRefused!, { cell: refused.cell, value: refused.value })} {refused.rule.error || entryText(refused.rule)}
          </p>
        )}
        <div className="overflow-hidden rounded-lg border border-[var(--color-border)]">
          <div className="grid" style={{ gridTemplateColumns: `${HEAD_W}px minmax(0,1fr)`, gridTemplateRows: `${ROW_H}px auto` }}>
            <button
              type="button"
              tabIndex={-1}
              className="bg-surface-2 border-e border-b border-[var(--color-border)]"
              aria-label={ui.selectAll}
              onMouseDown={(e) => {
                e.preventDefault();
                commit();
                focusGrid();
                setSel({ row: 0, col: 0, row2: Math.max(0, used.rows - 1), col2: Math.max(0, used.cols - 1) });
              }}
            />
            <div className="bg-surface-2 relative overflow-clip border-b border-[var(--color-border)]" aria-hidden="true">
              <div ref={colHeadRef} className="relative h-full" style={{ width: lefts[cols], transform: `translateX(${-scroll.left}px)` }}>
                {colHeads}
              </div>
              {fc > 0 && (
                <div className="bg-surface-2 absolute inset-y-0 left-0 z-10" style={{ width: frozenW }}>
                  {frozenColHeads}
                </div>
              )}
            </div>
            <div className="bg-surface-2 relative overflow-clip border-e border-[var(--color-border)]" aria-hidden="true">
              <div ref={rowHeadRef} className="absolute inset-x-0 top-0" style={{ height: tops[rows], transform: `translateY(${-scroll.top}px)` }}>
                {rowHeads}
              </div>
              {fr > 0 && (
                <div className="bg-surface-2 absolute inset-x-0 top-0 z-10" style={{ height: frozenH }}>
                  {frozenRowHeads}
                </div>
              )}
            </div>
            <div
              ref={bodyRef}
              role="grid"
              aria-label={ui.grid}
              aria-rowcount={rows}
              aria-colcount={cols}
              aria-multiselectable="true"
              aria-activedescendant={`sc-${sel.row}-${sel.col}`}
              tabIndex={0}
              className="sheet-paper relative h-[min(62vh,34rem)] touch-pan-x touch-pan-y overflow-auto outline-none select-none focus-visible:ring-1 focus-visible:ring-[var(--color-border-strong)] focus-visible:ring-inset"
              onScroll={onScroll}
              onKeyDown={onGridKey}
              onPointerDown={(e) => {
                if (!linkClick(e)) onPointerDown(e);
              }}
              onPointerMove={onPointerMove}
              onPointerUp={() => {
                drag.current = false;
                const to = filling.current?.to;
                filling.current = null;
                if (to) fillFrom(b, to);
                setFillTo(null);
              }}
              onPointerCancel={() => {
                drag.current = false;
                filling.current = null;
                setFillTo(null);
              }}
              onClick={onClick}
              onDoubleClick={onDoubleClick}
              onCopy={(e) => onCopy(e)}
              onCut={(e) => onCopy(e, true)}
              onPaste={onPaste}
              data-testid="sheet-grid"
            >
              <div
                className="relative"
                style={{ width: lefts[cols], height: tops[rows] }}
              >
                {layer("br", r0, r1, c0, c1)}
                {frozenBands}
              </div>
            </div>
            <textarea ref={plainRef} className="sr-only" tabIndex={-1} aria-hidden="true" onPaste={onPaste} />
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-1" role="group" aria-label={ui.sheets}>
          {book.sheets.map((s, i) =>
            s.state && i !== sheet ? null : renaming !== null && i === sheet ? (
              <input
                key={i}
                className="input min-h-9 w-40 text-sm"
                aria-label={ui.sheetName}
                value={renaming}
                autoFocus
                onChange={(e) => setRenaming(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") e.currentTarget.blur();
                  else if (e.key === "Escape") setRenaming(null);
                }}
                onBlur={() => {
                  const wanted = renaming.trim();
                  setRenaming(null);
                  if (wanted) apply((bk) => renameSheet(bk, i, wanted));
                }}
                data-testid="sheet-rename-input"
              />
            ) : (
              <button
                key={i}
                type="button"
                aria-current={i === sheet ? "true" : undefined}
                className={`min-h-9 rounded-md px-3 text-sm ${i === sheet ? "bg-accent-soft text-accent-text font-semibold" : "hover:bg-surface-2"}`}
                onClick={() => (i === sheet ? undefined : switchSheet(i))}
                onDoubleClick={() => setRenaming(s.name)}
                style={s.tabColor ? { boxShadow: `inset 0 -3px 0 #${s.tabColor}` } : undefined}
                data-testid={`sheet-tab-${i}`}
              >
                {s.name}
              </button>
            ),
          )}
          <button
            type="button"
            className="btn btn-ghost min-h-9 px-2"
            title={ui.addSheet}
            aria-label={ui.addSheet}
            onClick={() => {
              commit();
              apply((bk) => addSheet(bk, ui.sheetBase!).book);
              setSheet(book.sheets.length);
              setSel(single(0, 0));
              bodyRef.current?.scrollTo(0, 0);
            }}
            data-testid="sheet-add"
          >
            <Plus size={16} aria-hidden="true" />
          </button>
          <button type="button" className="btn btn-ghost min-h-9 px-2" title={ui.renameSheet} aria-label={ui.renameSheet} onClick={() => setRenaming(book.sheets[sheet]!.name)} data-testid="sheet-rename">
            <Pencil size={16} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="btn btn-ghost min-h-9 px-2"
            title={ui.deleteSheet}
            aria-label={ui.deleteSheet}
            disabled={beside < 0}
            onClick={() => {
              commit();
              apply((bk) => deleteSheet(bk, sheet));
              setSheet(beside > sheet ? beside - 1 : beside);
              setSel(single(0, 0));
            }}
            data-testid="sheet-delete"
          >
            <Trash2 size={16} aria-hidden="true" />
          </button>
          <button type="button" className="btn btn-ghost min-h-9 px-2" title={ui.sheetLeft} aria-label={ui.sheetLeft} disabled={shownAt(-1) < 0} onClick={() => shiftSheet(-1)} data-testid="sheet-move-left">
            <ArrowLeft size={16} aria-hidden="true" />
          </button>
          <button type="button" className="btn btn-ghost min-h-9 px-2" title={ui.sheetRight} aria-label={ui.sheetRight} disabled={shownAt(1) < 0} onClick={() => shiftSheet(1)} data-testid="sheet-move-right">
            <ArrowRight size={16} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="btn btn-ghost min-h-9 px-2"
            title={ui.sheetCopy}
            aria-label={ui.sheetCopy}
            onClick={() => {
              commit();
              apply((bk) => copySheet(bk, sheet));
              setSheet(sheet + 1);
            }}
            data-testid="sheet-copy"
          >
            <CopyPlus size={16} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="btn btn-ghost min-h-9 px-2"
            title={ui.sheetHide}
            aria-label={ui.sheetHide}
            disabled={beside < 0}
            onClick={() => {
              commit();
              apply((bk) => hideSheet(bk, sheet, true));
              switchSheet(beside);
            }}
            data-testid="sheet-hide-sheet"
          >
            <EyeOff size={16} aria-hidden="true" />
          </button>
          <button
            type="button"
            className={`btn min-h-9 px-2 ${book.sheets[sheet]!.protection ? "bg-accent-soft text-accent-text" : "btn-ghost"}`}
            title={book.sheets[sheet]!.protection ? ui.unprotect : ui.protect}
            aria-label={book.sheets[sheet]!.protection ? ui.unprotect : ui.protect}
            aria-expanded={protectPanel}
            onClick={() => setProtectPanel((on) => !on)}
            data-testid="sheet-protect"
          >
            {book.sheets[sheet]!.protection ? <Lock size={16} aria-hidden="true" /> : <LockOpen size={16} aria-hidden="true" />}
          </button>
          <select className="input min-h-9 w-auto py-1 text-sm" aria-label={ui.sheetColor} title={ui.sheetColor} value={book.sheets[sheet]!.tabColor ?? ""} onChange={(e) => apply((bk) => setTabColor(bk, sheet, e.target.value || null))} data-testid="sheet-tab-color">
            <option value="">{ui.sheetNoColor}</option>
            {book.sheets[sheet]!.tabColor && !TEXT_COLORS.some(([hex]) => hex === book.sheets[sheet]!.tabColor) && <option value={book.sheets[sheet]!.tabColor}>#{book.sheets[sheet]!.tabColor}</option>}
            {TEXT_COLORS.map(([hex, name]) => (
              <option key={hex} value={hex}>
                {ui[name]}
              </option>
            ))}
          </select>
          {hiddenSheets.length > 0 && (
            <select
              className="input min-h-9 w-auto max-w-full py-1 text-sm"
              aria-label={ui.sheetShow}
              value=""
              onChange={(e) => {
                const i = Number(e.target.value);
                apply((bk) => hideSheet(bk, i, false));
                switchSheet(i);
              }}
              data-testid="sheet-show"
            >
              <option value="">{format(ui.sheetsHidden!, { count: nf.format(hiddenSheets.length) })}</option>
              {hiddenSheets.map((i) => (
                <option key={i} value={i}>
                  {book.sheets[i]!.name}
                </option>
              ))}
            </select>
          )}
        </div>
        {history.blocked && (
          <p className="text-danger text-sm" role="alert" data-testid="sheet-blocked">
            {ui.protectBlocked}
          </p>
        )}
        {protectPanel && (
          <ProtectPanel
            key={sheet}
            ui={ui}
            protection={book.sheets[sheet]!.protection}
            open={!!activeStyle?.unlocked}
            selection={b.top === b.bottom && b.left === b.right ? cellName(b.top, b.left) : `${cellName(b.top, b.left)}:${cellName(b.bottom, b.right)}`}
            cancel={common.actions.cancel}
            onProtect={(on) => {
              commit();
              apply((bk) => setProtected(bk, sheet, on), true);
              setProtectPanel(false);
              focusGrid();
            }}
            onOpenCells={(open) => apply((bk) => setStyles(bk, sheet, b.top, b.left, b.bottom, b.right, (st) => ({ ...st, unlocked: open ? true : undefined })))}
            onClose={() => {
              setProtectPanel(false);
              focusGrid();
            }}
          />
        )}
        <p className="text-muted min-h-5 text-sm" aria-live="polite" data-testid="sheet-status">
          {note === "syntax"
            ? ui.noteSyntax
            : note === "circular"
              ? ui.noteCircular
              : note === "kept"
                ? ui.noteKept
                : note
                  ? format(ui.noteUnknown!, { names: note.unknown.join(", ") })
                  : stats
                    ? stats.count
                      ? format(ui.stats!, { sum: nf.format(stats.sum), average: nf.format(stats.sum / stats.count), count: nf.format(stats.count) })
                      : format(ui.countOnly!, { count: nf.format(stats.filled) })
                    : ""}
        </p>
        {entryRuleHere && !entryRuleHere.noPrompt && (entryRuleHere.prompt || entryRuleHere.promptTitle) && (
          <p className="bg-surface-2 max-h-40 overflow-y-auto rounded-lg p-2 text-sm break-words whitespace-pre-wrap" data-testid="sheet-hint">
            {entryRuleHere.promptTitle && <span className="font-semibold">{entryRuleHere.promptTitle}: </span>}
            {entryRuleHere.prompt}
          </p>
        )}
        {pictures && (
          <PicturesPanel
            ui={ui}
            pictures={pictures}
            picked={picked}
            activeCell={cellName(sel.row, sel.col)}
            onPick={(i) => {
              setPicked(i);
              const p = pictures[i];
              if (p) bodyRef.current?.scrollTo({ top: Math.max(0, tops[Math.min(p.row, rows)]! - frozenH - 20), left: Math.max(0, lefts[Math.min(p.col, cols)]! - frozenW - 20) });
            }}
            onChange={(change) => changePicture(picked, change)}
            onHere={() => changePicture(picked, { row: sel.row, col: sel.col, dx: 0, dy: 0 })}
            onDelete={() => deletePicture(picked)}
          >
            {pickedChart && <ChartFields ui={ui} chart={pickedChart} range={areaText} onChange={(chart) => changePicture(picked, { chart })} onRange={chartCells} />}
          </PicturesPanel>
        )}
        {activeNote && !notePanel && (
          <p className="bg-surface-2 max-h-40 overflow-y-auto rounded-lg p-2 text-sm break-words whitespace-pre-wrap" data-testid="sheet-active-note">
            <span className="font-semibold">{format(ui.noteTitle!, { cell: cellName(noteCell.row, noteCell.col) })}:</span> {activeNote}
          </p>
        )}
        <p className="text-muted text-xs">{ui.keys}</p>
      </div>
      <div className="card space-y-3 p-3 sm:p-4">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
          <label className="flex flex-col gap-1 text-sm sm:max-w-sm sm:flex-1">
            <span className="font-semibold">{ui.saveAs}</span>
            <select className="input min-h-11" value={saveFormat} onChange={(e) => setSaveFormat(e.target.value as SaveFormat)} data-testid="sheet-format">
              <option value="xlsx">{ui.fmtXlsx}</option>
              <option value="ods">{ui.fmtOds}</option>
              <option value="xls">{ui.fmtXls}</option>
              <option value="csv">{ui.fmtCsv}</option>
            </select>
          </label>
          <button type="button" className="btn btn-primary min-h-11 px-4" onClick={download} data-testid="download-link">
            <Download size={18} aria-hidden="true" /> {ui.download}
          </button>
        </div>
        {saveFormat === "csv" && (
          <label className="flex min-h-10 items-center gap-2 text-sm">
            <input type="checkbox" className="size-4 accent-[var(--color-accent)]" checked={localCsv} onChange={(e) => setLocalCsv(e.target.checked)} data-testid="sheet-local-csv" />
            {ui.localCsv}
          </label>
        )}
        {book.sheets.some((s) => (saveFormat === "csv" ? !!s.protection : !keepsPassword(s.protection, saveFormat))) && (
          <p className="text-muted text-xs" data-testid="sheet-protect-note">
            {saveFormat === "csv" ? ui.protectNoteCsv : ui.protectNote}
          </p>
        )}
        {(saveFormat === "csv" || saveFormat === "xls") && book.sheets.some((s) => s.pictures) && (
          <p className="text-muted text-xs" data-testid="sheet-picture-note">
            {format(ui.pictureNote!, { format: `.${saveFormat}` })}
          </p>
        )}
        {xlsLeft.formulas > 0 && (
          <p className="text-muted text-xs" data-testid="sheet-xls-left">
            {format(ui.xlsLeft!, { count: nf.format(xlsLeft.formulas) })}
          </p>
        )}
        {xlsWarning && (
          <p className="text-danger text-sm" data-testid="sheet-xls-limit">
            {ui.limitXls}
          </p>
        )}
        {(saveFormat === "csv" ? book.sheets.some((s) => s.filter) : saveFormat === "xls" && filtersLeft > 0) && (
          <p className="text-muted text-xs" data-testid="sheet-filter-note">
            {saveFormat === "xls" ? format(ui.filterNoteXls!, { count: nf.format(filtersLeft) }) : ui.filterNote}
          </p>
        )}
        {(saveFormat === "ods" || saveFormat === "xls") && book.sheets.some((s) => s.filter?.columns.some((c) => c.period)) && (
          <p className="text-muted text-xs" data-testid="sheet-filter-period-note">
            {ui.filterNotePeriod}
          </p>
        )}
        {(saveFormat === "csv" ? !!book.names?.length : xlsLeft.names > 0) && (
          <p className="text-muted text-xs" data-testid="sheet-names-note">
            {saveFormat === "xls" ? format(ui.nameNoteXls!, { count: nf.format(xlsLeft.names) }) : ui.nameNote}
          </p>
        )}
        {(saveFormat === "csv" ? book.sheets.some((s) => s.validations) : xlsLeft.entries > 0) && (
          <p className="text-muted text-xs" data-testid="sheet-validation-note">
            {saveFormat === "xls" ? format(ui.dvNoteXls!, { count: nf.format(xlsLeft.entries) }) : ui.dvNote}
          </p>
        )}
        {(saveFormat === "csv" ? book.sheets.some((s) => s.conditional) : saveFormat === "xls" && book.sheets.some((s) => s.conditional?.some((rule) => !fitsXls(rule)))) && (
          <p className="text-muted text-xs" data-testid="sheet-conditional-note">
            {saveFormat === "xls" ? ui.conditionalNoteXls : ui.conditionalNote}
          </p>
        )}
        <p className="text-muted text-xs">{ui.note}</p>
        <fieldset className="border-border space-y-3 border-t pt-3">
          <legend className="float-left mb-2 w-full text-sm font-semibold">{ui.print}</legend>
          <div className="clear-both flex flex-wrap items-end gap-3">
            <label className="flex flex-col gap-1 text-sm">
              <span>{ui.printWhat}</span>
              <select className="input min-h-11" value={printWhat} onChange={(e) => setPrintWhat(e.target.value as PrintWhat)} data-testid="sheet-print-what">
                <option value="sheet">{ui.printSheet}</option>
                <option value="selection">{ui.printSelection}</option>
                <option value="book">{ui.printBook}</option>
              </select>
            </label>
            <label className="flex flex-col gap-1 text-sm">
              <span>{ui.paper}</span>
              <select className="input min-h-11" value={paper} onChange={(e) => changePage({ paper: e.target.value as PaperName })} data-testid="sheet-paper">
                {(Object.keys(PAPERS) as PaperName[]).map((name) => (
                  <option key={name} value={name}>
                    {PAPER_NAMES[name]}
                  </option>
                ))}
              </select>
            </label>
            <label className="flex flex-col gap-1 text-sm">
              <span>{ui.orientation}</span>
              <select className="input min-h-11" value={sheetPage?.landscape ? "landscape" : "portrait"} onChange={(e) => changePage({ landscape: e.target.value === "landscape" })} data-testid="sheet-orientation">
                <option value="portrait">{ui.portrait}</option>
                <option value="landscape">{ui.landscape}</option>
              </select>
            </label>
            <label className="flex flex-col gap-1 text-sm">
              <span>{ui.printSize}</span>
              <select
                className="input min-h-11"
                value={printSize}
                onChange={(e) => {
                  const [wide, tall] = e.target.value.split("x").map(Number);
                  changePage(tall !== undefined ? { fit: { wide: wide!, tall }, scale: undefined } : { fit: undefined, scale: wide || undefined });
                }}
                data-testid="sheet-print-size"
              >
                <option value="0">{ui.printSizeAuto}</option>
                <option value="1x0">{ui.printSizeWide}</option>
                <option value="1x1">{ui.printSizeOne}</option>
                {[50, 75, 90, 125, 150].map((n) => (
                  <option key={n} value={n}>
                    {nf.format(n)}%
                  </option>
                ))}
                {!PRINT_SIZES.has(printSize) && <option value={printSize}>{printSize.includes("x") ? ui.printSizeFile : `${nf.format(Number(printSize))}%`}</option>}
              </select>
            </label>
            <label className="flex min-h-11 items-center gap-2 text-sm">
              <input type="checkbox" checked={!!sheetPage?.gridLines} onChange={(e) => changePage({ gridLines: e.target.checked || undefined })} data-testid="sheet-grid-lines" />
              {ui.gridLines}
            </label>
            <button type="button" className="btn btn-secondary min-h-11 px-4" onClick={printSheets} data-testid="sheet-print">
              <Printer size={18} aria-hidden="true" /> {ui.print}
            </button>
          </div>
          <PrintArea
            key={sheet}
            ui={ui}
            page={sheetPage}
            onArea={(on) => changePage({ areas: on ? [{ top: b.top, left: b.left, bottom: b.bottom, right: b.right }] : undefined })}
            onRows={(rows) => changePage({ titleRows: rows ?? undefined })}
            onCols={(cols) => changePage({ titleCols: cols ?? undefined })}
          />
          <RunningFields key={`running${sheet}`} ui={ui} running={sheetPage?.running} onChange={(running) => changePage({ running })} />
          {book.sheets.some((s) => (saveFormat === "csv" ? s.page : saveFormat === "xls" && (ownFirst(s.page?.running) || s.page?.running?.parts.some(([k]) => !k.startsWith("odd"))))) && (
            <p className="text-muted text-xs" data-testid="sheet-page-note">
              {saveFormat === "xls" ? ui.pageNoteXls : ui.pageNote}
            </p>
          )}
          <p className="text-danger text-sm empty:hidden" role="status" data-testid="sheet-print-note">
            {printNote}
          </p>
          <p className="text-muted text-xs">{ui.printHelp}</p>
        </fieldset>
        {printHtml !== null &&
          createPortal(
            <div data-print-root="" data-testid="sheet-print-copy">
              <style>{`@page{size:${mm(printPage.width)}mm ${mm(printPage.height)}mm;margin:${mm(printPage.top)}mm ${mm(printPage.right)}mm ${mm(printPage.bottom)}mm ${mm(printPage.left)}mm${printRunning.boxes && `;${printRunning.boxes}`}}${printRunning.rules}`}</style>
              <div className="sheet-paper sheet-print" dangerouslySetInnerHTML={{ __html: printHtml }} />
            </div>,
            document.body,
          )}
        <details className="text-sm">
          <summary className="cursor-pointer font-semibold">{format(ui.functionsTitle!, { count: String(FUNCTIONS.length) })}</summary>
          <p className="text-muted mt-2 font-mono text-xs leading-relaxed" data-testid="sheet-functions">
            {FUNCTIONS.join(", ")}
          </p>
          <p className="text-muted mt-2 text-xs">{format(ui.functionsHelp!, { example: spanText({ from: { row: 0, col: 0, absCol: false, absRow: false }, to: { row: 9, col: 0, absCol: false, absRow: false } }) })}</p>
        </details>
      </div>
    </div>
  );
}
