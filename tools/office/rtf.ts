/**
 * Read Rich Text Format (RTF 1.x) into the document model the DOCX writer uses:
 * paragraphs with heading styles and alignment, bold/italic/underline/strike,
 * super/subscript, text sizes, text colours and highlights, monospace fonts, HYPERLINK fields, Word list tables and old
 * \pn bullets, tables (with horizontal merges) and PNG/JPEG pictures. Text is
 * decoded with the document code page or the font's charset; \u escapes give
 * Unicode. The first section's header and footer are read as text (running-text.ts);
 * so are footnotes and endnotes (notes.ts), and the text of text boxes follows the
 * paragraph they belong to. Comments come with their writer. Other destinations are skipped. Own code.
 */
import { table } from "@/lib/table";
import { tableRows, type FileCell } from "./table-grid";
import { imageInfo } from "./docx-writer";
import { pictureSize } from "./picture-size";
import { ToolError } from "@/lib/validation/errors";
import { sameFormat, type Block, type DocxDocument, type DocxMedia, type Paragraph, type Run } from "./docx";
import { tidyPage, twips } from "./page-setup";
import { ownColor, ownHighlight } from "./text-color";
import { familyOfPostScript, tidyFont } from "./text-font";
import { commentRun, noteRun } from "./notes";
import { joinLines, lineOf, pageField, rowLine, tidyRunning, type Part, type TabStop, type RunningLine } from "./running-text";
import { halfPoints, liftBody, liftBodySize } from "./text-size";

type Format = Omit<Run, "text" | "image">;

interface State {
  dest: "text" | "skip" | "fonttbl" | "colortbl" | "stylesheet" | "info" | "title" | "pict" | "fldinst" | "list" | "listlevel" | "listoverride" | "pn" | "running" | "note" | "shape" | "author";
  b: boolean;
  i: boolean;
  ul: boolean;
  strike: boolean;
  sup: boolean;
  sub: boolean;
  font: number;
  /** Hidden (\v), or deleted with changes tracked (\deleted). */
  hidden?: boolean;
  deleted?: boolean;
  /** Text size in half points (\fs), when the file sets one; text without one is 12 points. */
  fs?: number;
  /** Colours by their numbers in the colour table: the text's, and those behind it (\highlight, \chcbpat, \cb). */
  cf?: number;
  hl?: number;
  shade?: number;
  cb?: number;
  uc: number;
  href?: string;
  field?: { inst: string };
  /** Inside a header or footer, its fields included. */
  hf?: boolean;
  /** Inside a footnote or endnote, its fields included. */
  nt?: boolean;
  // Paragraph properties (RTF keeps them in groups too).
  align?: Paragraph["align"];
  style: number;
  outline: number;
  intbl: boolean;
  ls: number;
  ilvl: number;
  pnBullet?: boolean;
  /** "Page break before" (\pagebb). */
  pagebb?: boolean;
}

const CHARSETS: Record<number, string> = {
  0: "windows-1252",
  77: "macintosh",
  128: "shift_jis",
  129: "euc-kr",
  134: "gbk",
  136: "big5",
  161: "windows-1253",
  162: "windows-1254",
  163: "windows-1258",
  177: "windows-1255",
  178: "windows-1256",
  186: "windows-1257",
  204: "windows-1251",
  222: "windows-874",
  238: "windows-1250",
};
const CODEPAGES: Record<number, string> = { 437: "ibm866", 874: "windows-874", 932: "shift_jis", 936: "gbk", 949: "euc-kr", 950: "big5", 10000: "macintosh", 65001: "utf-8" };

function decoderFor(label: string): TextDecoder {
  try {
    return new TextDecoder(label);
  } catch {
    return new TextDecoder("windows-1252");
  }
}

const strictUtf8 = new TextDecoder("utf-8", { fatal: true });
function asUtf8(bytes: Uint8Array): string | null {
  try {
    return strictUtf8.decode(bytes);
  } catch {
    return null;
  }
}

/** The headers and footers read: those of all pages, or of right-hand pages where left ones have their own. */
const RUNNING: Record<string, "header" | "footer"> = table({ header: "header", headerr: "header", footer: "footer", footerr: "footer" });
const TAB_KINDS: Record<string, Part> = table({ tqc: "center", tqr: "right" });
/** Destinations whose content is not document text. */
const SKIP = new Set([
  "header", "headerl", "headerr", "headerf", "footer", "footerl", "footerr", "footerf", "atnid", "atrfstart", "atrfend",
  "object", "objdata", "nonshppict", "themedata", "colorschememapping", "datastore", "latentstyles", "rsidtbl", "generator", "xmlnstbl", "mmathPr", "pgdsctbl", "revtbl", "filetbl",
  "userprops", "docvar", "bkmkstart", "bkmkend", "xe", "tc", "listtext", "pntext", "pntxta", "pntxtb", "author", "operator", "company", "subject", "keywords", "comment", "doccomm",
  "creatim", "revtim", "printim", "buptim", "hlinkbase", "fchars", "lchars", "wgrffmtfilter", "passwordhash", "protusertbl", "aftnsep", "aftnsepc", "aftncn", "ftnsep", "ftnsepc", "ftncn",
  "template", "listpicture", "ud", "background", "sp", "sn", "sv", "blipuid", "panose", "falt", "fname", "listname", "leveltext", "levelnumbers", "stylesheetx",
]);
const SYMBOLS: Record<string, string> = table({ bullet: "•", endash: "–", emdash: "—", lquote: "‘", rquote: "’", ldblquote: "“", rdblquote: "”", enspace: "\u2002", emspace: "\u2003", qmspace: "\u2005", zwj: "\u200d", zwnj: "\u200c", ltrmark: "\u200e", rtlmark: "\u200f" });

export function readRtf(data: Uint8Array): DocxDocument {
  // "{\rtf" possibly after a byte order mark or white space.
  let start = 0;
  while (start < data.length && start < 8 && data[start] !== 0x7b) start++;
  const head = String.fromCharCode(...data.subarray(start, start + 5));
  if (head !== "{\\rtf") throw new ToolError("wrong_format");

  let docDecoder = decoderFor("windows-1252");
  const fontCharset = new Map<number, TextDecoder>();
  const fontMono = new Set<number>();
  const fontNames = new Map<number, string>();
  // The colour table; an entry without values is the automatic colour.
  const colors: (string | undefined)[] = [];
  let colorEntry: number[] | null = null;
  let defaultFont = 0;
  const styleHeading = new Map<number, number>();
  const listKinds = new Map<number, boolean[]>(); // listid → ordered per level
  const overrides = new Map<number, number>(); // ls → listid
  const media = new Map<string, Uint8Array>();
  const mediaList: DocxMedia[] = [];
  let title = "";
  let skippedImages = 0;

  let blocks: Block[] = [];
  let table: { type: "table"; rows: FileCell[][] } | null = null;
  let row: FileCell[] = [];
  let cell: Block[] = [];
  // The row's cells as \cellx and the words before it give them: whether each joins the one before it (\clmrg) or above it
  // (\clvmrg), and its right side.
  let cellDefs: { join: boolean; below: boolean; right: number | null }[] = [];
  let pendingMerge = { join: false, below: false };
  let rowLeft = 0;
  let runs: Run[] = [];

  let st: State = { dest: "text", b: false, i: false, ul: false, strike: false, sup: false, sub: false, font: 0, uc: 1, style: 0, outline: -1, intbl: false, ls: 0, ilvl: 0 };
  const stack: State[] = [];
  // The text of the text boxes in the paragraph being read, which follows it; and what was being read around each open box.
  let boxed: Block[] = [];
  const around: { depth: number; resume: () => void }[] = [];
  // Per-group scratch for destinations that complete when the group closes.
  let fontEntry = { id: -1, charset: -1, name: "" };
  let styleEntry = { id: 0, outline: -1, name: "", para: true };
  let listLevels: boolean[] = [];
  let listId = 0;
  let overrideEntry = { listid: 0, ls: 0 };
  const noPict = () => ({ kind: "", hex: [] as number[], bin: null as Uint8Array | null, goal: [0, 0], scale: [100, 100] });
  let pict = noPict();
  let pictNibble = -1;
  let starNext = false;

  const decoder = () => fontCharset.get(st.font) ?? docDecoder;
  let pending: number[] = [];
  /** The pending bytes stand in the file as they are, not as \'hh. */
  let plainBytes = false;
  const flushBytes = () => {
    if (!pending.length) return;
    const bytes = new Uint8Array(pending);
    // RTF is 7-bit, but some programs write UTF-8 straight into it: such bytes hardly ever make sense in a code page as well.
    const text = (plainBytes && /^(windows|macintosh|ibm)/.test(decoder().encoding) ? asUtf8(bytes) : null) ?? decoder().decode(bytes);
    pending = [];
    addText(text);
  };
  const fmt = (): Format => {
    const f: Format = {};
    if (st.b) f.bold = true;
    if (st.i) f.italic = true;
    if (st.ul) f.underline = true;
    if (st.strike) f.strike = true;
    if (st.sup) f.sup = true;
    else if (st.sub) f.sub = true;
    // Text in the default font (\deff) has no font of its own.
    if (fontMono.has(st.font)) f.mono = true;
    else if (st.font !== defaultFont && fontNames.has(st.font)) f.font = fontNames.get(st.font);
    const size = st.fs === undefined ? undefined : halfPoints(st.fs);
    if (size) f.size = size;
    // Number 0 behind text is none.
    const behind = (n: number | undefined) => (n ? colors[n] : undefined);
    const highlight = ownHighlight(behind(st.hl) ?? behind(st.shade) ?? behind(st.cb));
    if (highlight) f.highlight = highlight;
    const color = ownColor(st.cf === undefined ? undefined : colors[st.cf], highlight, !!st.href);
    if (color) f.color = color;
    if (st.href) f.href = st.href;
    return f;
  };
  function addText(text: string) {
    if (!text) return;
    // The separators macOS writes for a line break (\u8232).
    text = text.replace(/[\u2028\u2029]/g, "\n");
    if ((st.hidden || st.deleted) && (st.dest === "text" || st.dest === "note" || st.dest === "running")) return;
    switch (st.dest) {
      case "text": {
        const f = fmt();
        const last = runs[runs.length - 1];
        if (last && sameFormat(last, f)) last.text += text;
        else runs.push({ text, ...f });
        return;
      }
      case "fonttbl": {
        // Entries end with ";" (grouped or not).
        const parts = text.split(";");
        fontEntry.name += parts[0];
        if (parts.length > 1) completeFont();
        return;
      }
      case "colortbl":
        for (const c of text)
          if (c === ";" && colors.length < 4096) {
            colors.push(colorEntry?.map((v) => Math.min(255, Math.max(0, v)).toString(16).padStart(2, "0")).join("").toUpperCase());
            colorEntry = null;
          }
        return;
      case "stylesheet": {
        const parts = text.split(";");
        styleEntry.name += parts[0];
        if (parts.length > 1) completeStyle();
        return;
      }
      case "title":
        title += text;
        return;
      case "running":
        line.text += text;
        return;
      case "note":
        note.text += text;
        return;
      case "author":
        author += text;
        return;
      case "fldinst":
        if (st.field) st.field.inst += text;
        return;
      default:
    }
  }

  function completeFont() {
    if (fontEntry.id < 0) return;
    const name = fontEntry.name.trim();
    if (fontEntry.charset >= 0 && CHARSETS[fontEntry.charset]) fontCharset.set(fontEntry.id, decoderFor(CHARSETS[fontEntry.charset]!));
    if (/courier|consolas|mono|menlo|lucida console/i.test(name)) fontMono.add(fontEntry.id);
    const family = tidyFont(familyOfPostScript(name));
    if (family) fontNames.set(fontEntry.id, family);
    fontEntry = { id: -1, charset: -1, name: "" };
  }
  function completeStyle() {
    const name = styleEntry.name.trim().toLowerCase();
    if (styleEntry.para && styleEntry.id >= 0) {
      const m = /^heading\s*([1-9])$/.exec(name);
      const level = m ? Number(m[1]) : name === "title" ? 1 : styleEntry.outline >= 0 && styleEntry.outline < 9 ? styleEntry.outline + 1 : 0;
      if (level) styleHeading.set(styleEntry.id, level);
    }
    styleEntry = { id: -1, outline: -1, name: "", para: true };
  }

  const finishParagraph = (force = false) => {
    flushBytes();
    const kept = runs.filter((r) => r.image || r.note || r.text);
    runs = [];
    const p: Paragraph = { type: "p", heading: 0, runs: kept };
    const h = st.outline >= 0 && st.outline < 9 ? st.outline + 1 : (styleHeading.get(st.style) ?? 0);
    if (h) p.heading = Math.min(6, h);
    if (st.align) p.align = st.align;
    if (!p.heading && st.ls > 0) {
      const kinds = listKinds.get(overrides.get(st.ls) ?? -1);
      p.list = { ordered: kinds ? (kinds[Math.min(st.ilvl, kinds.length - 1)] ?? false) : false, level: Math.min(8, st.ilvl), numId: `rtf${st.ls}` };
    } else if (!p.heading && st.pnBullet !== undefined) p.list = { ordered: !st.pnBullet, level: 0, numId: "rtfpn" };
    if (!kept.length && !force) return null;
    return p;
  };
  // Page breaks (\page, and \sect unless the next section is continuous or starts a column): a block
  // after one starts a new page. "Page break before" on the first block starts no empty page.
  let breakPending = false;
  let sectionBreak = false;
  // The paper and margins: the document's (\paperw and so on), then the first section's (\pgwsxn and
  // so on), over RTF's defaults (Letter, 1.25-inch margins left and right, 1 inch top and bottom).
  const pageDoc: Record<string, number> = {};
  const pageSect: Record<string, number> = {};
  let firstSection = true;
  // The first section's header and footer: their lines, and the one being read.
  const running: Record<"header" | "footer", RunningLine[]> = { header: [], footer: [] };
  let line = { text: "", stops: [] as TabStop[], kind: "left" as Part, cells: [] as RunningLine[], cell: [] as RunningLine[], into: "header" as "header" | "footer" };
  let skipFirst = false;
  const endLine = (end: "par" | "cell" | "row" = "par") => {
    flushBytes();
    const read = lineOf([{ text: line.text, align: st.align, stops: line.stops }]);
    line.text = "";
    if (end === "par" && !st.intbl) running[line.into].push(read);
    else line.cell.push(read);
    if (end === "cell") {
      line.cells.push(joinLines(line.cell));
      line.cell = [];
    } else if (end === "row") {
      if (line.cells.length) running[line.into].push(rowLine(line.cells));
      line.cells = [];
      line.cell = [];
    }
  };
  // The footnote or endnote being read; its number stands where its group is in the text.
  let note = { text: "", end: false, comment: false };
  // The writer of the comment that follows (\atnauthor).
  let author = "";
  /** Control words inside a note; false for those that work as in the text. */
  const noteControl = (word: string): boolean => {
    if (word === "f" || word === "uc") return false;
    flushBytes();
    if (word === "ftnalt") note.end = true;
    else if (word === "par" || word === "line" || word === "sect" || word === "row" || word === "nestrow") addText("\n");
    else if (word === "tab" || word === "cell" || word === "nestcell") addText("\t");
    else if (word === "plain") st.font = defaultFont;
    else if (SYMBOLS[word]) addText(SYMBOLS[word]!);
    return true;
  };
  /** Control words inside a header or footer; false for those that work as in the text. */
  const runningControl = (word: string, param: number | null): boolean => {
    if (word === "f" || word === "uc") return false;
    if (word === "par" || word === "line" || word === "sect") endLine();
    else if (word === "cell" || word === "nestcell") endLine("cell");
    else if (word === "row" || word === "nestrow") endLine("row");
    else if (word === "tab") {
      flushBytes();
      addText("\t");
    } else if (word === "chpgn") {
      flushBytes();
      addText("{page}");
    } else if (word === "pard") {
      flushBytes();
      line.stops = [];
      line.kind = "left";
      st.align = undefined;
      st.intbl = false;
    } else if (word === "plain") {
      flushBytes();
      st.font = defaultFont;
    } else if (word === "intbl") st.intbl = true;
    else if (word === "qc") st.align = "center";
    else if (word === "qr") st.align = "right";
    else if (word === "ql" || word === "qj") st.align = undefined;
    else if (TAB_KINDS[word]) line.kind = TAB_KINDS[word]!;
    else if (word === "tx") {
      line.stops.push({ at: param ?? 0, kind: line.kind });
      line.kind = "left";
    } else if (SYMBOLS[word]) {
      flushBytes();
      addText(SYMBOLS[word]!);
    }
    return true;
  };
  const place = (b: Block, before = false) => {
    if (breakPending || sectionBreak || (before && blocks.length)) b.pageBreak = true;
    breakPending = false;
    sectionBreak = false;
    blocks.push(b);
  };
  const closeTable = () => {
    if (table) {
      if (row.length) table.rows.push(row);
      const rows = tableRows(table.rows);
      if (rows.length) place({ type: "table", rows });
    }
    table = null;
    row = [];
    cell = [];
  };
  const endPar = () => {
    const p = finishParagraph();
    const texts = boxed;
    boxed = [];
    if (st.intbl) {
      if (p) cell.push(p);
      cell.push(...texts);
      return;
    }
    closeTable();
    if (p) place(p, st.pagebb);
    texts.forEach((b, k) => place(b, !p && k === 0 && st.pagebb));
  };
  const endCell = () => {
    const p = finishParagraph();
    if (p) cell.push(p);
    cell.push(...boxed);
    boxed = [];
    table ??= { type: "table", rows: [] };
    const n = row.reduce((s, c) => s + c.span, 0);
    const def = cellDefs[n];
    const last = row[row.length - 1];
    if (def?.join && last) {
      last.span++;
      if (last.sides && def.right !== null) last.sides = [last.sides[0], def.right];
    } else {
      const left = n ? cellDefs[n - 1]?.right : rowLeft;
      row.push({ blocks: cell, span: 1, below: def?.below, ...(def && def.right !== null && typeof left === "number" ? { sides: [left, def.right] as [number, number] } : {}) });
    }
    cell = [];
  };
  const endRow = () => {
    flushBytes();
    if (boxed.length || runs.some((r) => r.text || r.image || r.note)) endCell();
    table ??= { type: "table", rows: [] };
    if (row.length) table.rows.push(row);
    row = [];
  };

  const resetChar = () => {
    st.b = st.i = st.ul = st.strike = st.sup = st.sub = false;
    st.font = defaultFont;
    st.fs = undefined;
    st.cf = st.hl = st.shade = st.cb = undefined;
  };
  const resetPara = () => {
    st.align = undefined;
    st.style = 0;
    st.outline = -1;
    st.intbl = false;
    st.ls = 0;
    st.ilvl = 0;
    st.pnBullet = undefined;
    st.pagebb = undefined;
  };

  /** A text box in a shape: its text is read as a small document of its own. */
  const openBox = () => {
    flushBytes();
    const saved = { blocks, table, row, cell, cellDefs, pendingMerge, rowLeft, runs, boxed, breakPending, sectionBreak };
    around.push({
      depth: stack.length,
      resume: () => {
        if (boxed.length || runs.some((r) => r.text.trim() || r.image || r.note)) endPar();
        closeTable();
        const read = blocks;
        ({ blocks, table, row, cell, cellDefs, pendingMerge, rowLeft, runs, boxed, breakPending, sectionBreak } = saved);
        for (const b of read) {
          delete b.pageBreak;
          boxed.push(b);
        }
      },
    });
    blocks = [];
    table = null;
    row = [];
    cell = [];
    cellDefs = [];
    pendingMerge = { join: false, below: false };
    rowLeft = 0;
    runs = [];
    boxed = [];
    breakPending = sectionBreak = false;
    st.dest = "text";
    st.href = undefined;
    st.field = undefined;
    resetChar();
    resetPara();
  };

  const control = (word: string, param: number | null, star: boolean) => {
    const on = param === null || param !== 0;
    // Destinations.
    if (st.dest === "skip") return;
    switch (word) {
      case "fonttbl":
        st.dest = "fonttbl";
        return;
      case "colortbl":
        st.dest = "colortbl";
        return;
      case "stylesheet":
        st.dest = "stylesheet";
        return;
      case "info":
        st.dest = "info";
        return;
      case "title":
        st.dest = st.dest === "info" ? "title" : "skip";
        return;
      case "pn":
        st.dest = "pn";
        return;
      case "pict":
        st.dest = "pict";
        pict = noPict();
        return;
      case "shppict":
        return;
      case "shpinst":
        st.dest = st.dest === "text" || st.dest === "shape" ? "shape" : "skip";
        return;
      case "shptxt":
        if (st.dest === "shape" && !st.hidden && !st.deleted) openBox();
        else st.dest = "skip";
        return;
      case "field":
        st.field = { inst: "" };
        return;
      case "fldinst":
        st.dest = "fldinst";
        return;
      case "fldrslt": {
        if (st.nt) {
          st.dest = "note";
          return;
        }
        if (st.hf) {
          // In a header or footer, a page number's result gives way to what it stands for.
          const token = pageField(st.field?.inst ?? "");
          st.dest = "running";
          if (token) {
            addText(token);
            st.dest = "skip";
          }
          return;
        }
        const m = /HYPERLINK\s+(?:\\l\s+)?"([^"]*)"/i.exec(st.field?.inst ?? "") ?? /HYPERLINK\s+(\S+)/i.exec(st.field?.inst ?? "");
        const href = m?.[1]?.trim();
        st.href = href && /^(https?:|mailto:)/i.test(href) ? href : undefined;
        st.dest = "text";
        return;
      }
      case "listtable":
      case "listoverridetable":
        return;
      case "list":
        st.dest = "list";
        listLevels = [];
        listId = 0;
        return;
      case "listlevel":
        st.dest = "listlevel";
        listLevels.push(false);
        return;
      case "levelnfc":
      case "levelnfcn":
        if (st.dest === "listlevel") listLevels[listLevels.length - 1] = param !== 23 && param !== 255;
        return;
      case "listid":
        if (st.dest === "list") listId = param ?? 0;
        else if (st.dest === "listoverride") overrideEntry.listid = param ?? 0;
        return;
      case "listoverride":
        st.dest = "listoverride";
        overrideEntry = { listid: 0, ls: 0 };
        return;
      default:
    }
    if (word === "footnote" || word === "annotation") {
      if (st.dest !== "text") {
        st.dest = "skip";
        return;
      }
      flushBytes();
      st.dest = "note";
      st.nt = true;
      note = { text: "", end: false, comment: word === "annotation" };
      return;
    }
    if (word === "atnauthor" && st.dest === "text") {
      flushBytes();
      st.dest = "author";
      author = "";
      return;
    }
    if (RUNNING[word] && firstSection && st.dest === "text") {
      flushBytes();
      st.dest = "running";
      st.hf = true;
      st.align = undefined;
      st.intbl = false;
      line = { text: "", stops: [], kind: "left", cells: [], cell: [], into: RUNNING[word]! };
      running[line.into] = [];
      return;
    }
    if (SKIP.has(word) || (star && !["fldinst", "shppict", "listtable", "listoverridetable"].includes(word)) || st.dest === "info") {
      st.dest = "skip";
      return;
    }
    if (st.dest === "shape") return;
    if ((word === "v" || word === "deleted") && (st.dest === "text" || st.dest === "note" || st.dest === "running")) {
      flushBytes();
      st[word === "v" ? "hidden" : "deleted"] = on;
      return;
    }
    if (word === "plain") {
      flushBytes();
      st.hidden = st.deleted = false;
    }
    if (st.dest === "running" && runningControl(word, param)) return;
    if (st.dest === "note" && noteControl(word)) return;
    // Table definitions.
    switch (word) {
      case "trowd":
        cellDefs = [];
        pendingMerge = { join: false, below: false };
        rowLeft = 0;
        return;
      case "clmgf":
        pendingMerge.join = false;
        return;
      case "clmrg":
        pendingMerge.join = true;
        return;
      case "clvmrg":
        pendingMerge.below = true;
        return;
      case "trleft":
        rowLeft = param ?? 0;
        return;
      case "cellx":
        cellDefs.push({ ...pendingMerge, right: param });
        pendingMerge = { join: false, below: false };
        return;
      default:
    }
    switch (st.dest) {
      case "fonttbl":
        if (word === "f") fontEntry = { id: param ?? 0, charset: -1, name: "" };
        else if (word === "fcharset") fontEntry.charset = param === 1 || param === 2 ? -1 : (param ?? 0);
        return;
      case "colortbl":
        if (word === "red" || word === "green" || word === "blue") (colorEntry ??= [0, 0, 0])[["red", "green", "blue"].indexOf(word)] = param ?? 0;
        return;
      case "stylesheet":
        if (word === "s") styleEntry = { id: param ?? 0, outline: -1, name: "", para: true };
        else if (word === "cs" || word === "ds" || word === "ts" || word === "tsrowd") styleEntry = { id: -1, outline: -1, name: "", para: false };
        else if (word === "outlinelevel") styleEntry.outline = param ?? -1;
        return;
      case "pict":
        if (word === "pngblip") pict.kind = "png";
        else if (word === "jpegblip") pict.kind = "jpeg";
        else if (word === "picwgoal" || word === "pichgoal") pict.goal[word === "picwgoal" ? 0 : 1] = param ?? 0;
        else if (word === "picscalex" || word === "picscaley") pict.scale[word === "picscalex" ? 0 : 1] = param ?? 100;
        else if (/blip$|^wmetafile$|^dibitmap$|^wbitmap$|^macpict$/.test(word)) pict.kind = pict.kind || "other";
        return;
      case "listoverride":
        if (word === "ls") overrideEntry.ls = param ?? 0;
        return;
      case "list":
      case "listlevel":
        return;
      default:
    }
    switch (word) {
      case "ansicpg":
        docDecoder = decoderFor(CODEPAGES[param ?? 1252] ?? `windows-${param ?? 1252}`);
        return;
      case "mac":
        docDecoder = decoderFor("macintosh");
        return;
      case "pc":
        docDecoder = decoderFor("ibm437");
        return;
      case "deff":
        defaultFont = param ?? 0;
        st.font = defaultFont;
        return;
      case "uc":
        st.uc = Math.max(0, param ?? 1);
        return;
      case "par":
        endPar();
        return;
      case "page":
        endPar();
        if (!st.intbl) breakPending = true;
        return;
      case "sect":
        endPar();
        sectionBreak = true;
        firstSection = false;
        return;
      case "paperw":
      case "paperh":
      case "margl":
      case "margr":
      case "margt":
      case "margb":
        if (param !== null) pageDoc[word] = param;
        return;
      case "landscape":
        pageDoc.landscape = 1;
        return;
      case "pgwsxn":
      case "pghsxn":
      case "marglsxn":
      case "margrsxn":
      case "margtsxn":
      case "margbsxn":
        if (param !== null && firstSection) pageSect[word.slice(0, -3).replace(/^pgw$/, "paperw").replace(/^pgh$/, "paperh")] = param;
        return;
      case "lndscpsxn":
        if (firstSection) pageSect.landscape = 1;
        return;
      case "titlepg":
        if (firstSection) skipFirst = true;
        return;
      case "sbknone":
      case "sbkcol":
        sectionBreak = false;
        return;
      case "pagebb":
        st.pagebb = on;
        return;
      case "line":
        flushBytes();
        addText("\n");
        return;
      case "tab":
        flushBytes();
        addText("\t");
        return;
      case "cell":
      case "nestcell":
        endCell();
        return;
      case "row":
      case "nestrow":
        endRow();
        return;
      case "pard":
        flushBytes();
        resetPara();
        return;
      case "plain":
        flushBytes();
        resetChar();
        return;
      case "intbl":
        st.intbl = on;
        return;
      case "qc":
        st.align = "center";
        return;
      case "qr":
        st.align = "right";
        return;
      case "qj":
        st.align = "justify";
        return;
      case "ql":
        st.align = undefined;
        return;
      case "s":
        st.style = param ?? 0;
        return;
      case "outlinelevel":
        st.outline = param ?? -1;
        return;
      case "ls":
        st.ls = param ?? 0;
        return;
      case "ilvl":
        st.ilvl = Math.max(0, param ?? 0);
        return;
      case "pnlvlblt":
        st.pnBullet = true;
        return;
      case "pnlvlbody":
        st.pnBullet = false;
        return;
      default:
    }
    // Character formatting changes flush pending bytes first.
    flushBytes();
    switch (word) {
      case "b":
        st.b = on;
        return;
      case "i":
        st.i = on;
        return;
      case "ul":
      case "uld":
      case "uldb":
      case "uldash":
      case "uldashd":
      case "uldashdd":
      case "ulth":
      case "ulw":
      case "ulwave":
      case "ulhwave":
      case "uldbwave":
        st.ul = on;
        return;
      case "ulnone":
        st.ul = false;
        return;
      case "strike":
      case "striked":
        st.strike = on;
        return;
      case "super":
        st.sup = on;
        st.sub = false;
        return;
      case "sub":
        st.sub = on;
        st.sup = false;
        return;
      case "up":
        st.sup = on;
        return;
      case "dn":
        st.sub = on;
        return;
      case "nosupersub":
        st.sup = st.sub = false;
        return;
      case "f":
        st.font = param ?? 0;
        return;
      case "fs":
        st.fs = param ?? 24;
        return;
      case "cf":
        st.cf = param ?? 0;
        return;
      case "highlight":
        st.hl = param ?? 0;
        return;
      case "chcbpat":
        st.shade = param ?? 0;
        return;
      case "cb":
        st.cb = param ?? 0;
        return;
      default:
    }
    const sym = SYMBOLS[word];
    if (sym && st.dest === "text") addText(sym);
  };

  let i = start;
  let skipChars = 0;
  const n = data.length;
  let depthGuard = 0;
  while (i < n) {
    const c = data[i]!;
    if (c === 0x7b) {
      // {
      flushBytes();
      skipChars = 0;
      if (++depthGuard > 2000) throw new ToolError("corrupt");
      stack.push(st);
      st = { ...st };
      i++;
      continue;
    }
    if (c === 0x7d) {
      // }
      flushBytes();
      skipChars = 0;
      const closing = st;
      if (around.length && around[around.length - 1]!.depth === stack.length) around.pop()!.resume();
      const parent = stack.pop();
      depthGuard--;
      // Complete the destination this group held.
      const unseen = !!(parent?.hidden || parent?.deleted);
      if (closing.dest === "note" && parent?.dest === "text") {
        const run = note.comment ? commentRun(note.text, author) : noteRun(note.text, note.end);
        if (note.comment) author = "";
        if (run && !unseen) runs.push(run);
      } else if (closing.dest === "running" && parent?.dest !== "running") {
        if (line.text) endLine();
        if (line.cells.length) running[line.into].push(rowLine(line.cells));
      } else if (closing.dest === "fonttbl") completeFont();
      else if (closing.dest === "stylesheet" && (styleEntry.name || styleEntry.id > 0)) completeStyle();
      else if (closing.dest === "pn" && parent && parent.dest !== "pn") parent.pnBullet = closing.pnBullet;
      else if (closing.dest === "pict" && parent?.dest !== "pict") {
        const bytes = pict.bin ?? Uint8Array.from(pict.hex);
        if (unseen) {
          // A hidden picture isn't one that was left out.
        } else if (parent?.dest === "text" && !((pict.kind === "png" || pict.kind === "jpeg") && bytes.length > 8)) skippedImages++;
        else if (parent?.dest === "text") {
          const path = `rtf/image${media.size + 1}.${pict.kind === "jpeg" ? "jpg" : "png"}`;
          media.set(path, bytes);
          mediaList.push({ path, name: path.split("/")[1]!, size: bytes.length, mime: pict.kind === "jpeg" ? "image/jpeg" : "image/png" });
          const [width, height] = pict.goal.map((v, k) => (v * pict.scale[k]!) / 100 / 15);
          runs.push({ text: "", image: { path, alt: "", ...pictureSize(width, height, imageInfo(bytes)) } });
        }
      } else if (closing.dest === "list" && parent?.dest !== "list") {
        if (listId) listKinds.set(listId, listLevels);
      } else if (closing.dest === "listoverride" && parent?.dest !== "listoverride") {
        if (overrideEntry.ls) overrides.set(overrideEntry.ls, overrideEntry.listid);
      }
      st = parent ?? st;
      i++;
      continue;
    }
    if (c === 0x5c) {
      // backslash
      const next = data[i + 1];
      if (next === undefined) break;
      if ((next >= 0x61 && next <= 0x7a) || (next >= 0x41 && next <= 0x5a)) {
        let j = i + 1;
        while (j < n && ((data[j]! >= 0x61 && data[j]! <= 0x7a) || (data[j]! >= 0x41 && data[j]! <= 0x5a)) && j - i < 33) j++;
        const word = String.fromCharCode(...data.subarray(i + 1, j));
        let param: number | null = null;
        if (data[j] === 0x2d || (data[j]! >= 0x30 && data[j]! <= 0x39)) {
          let k = j + (data[j] === 0x2d ? 1 : 0);
          while (k < n && data[k]! >= 0x30 && data[k]! <= 0x39 && k - j < 11) k++;
          param = Number(String.fromCharCode(...data.subarray(j, k)));
          j = k;
        }
        if (data[j] === 0x20) j++;
        i = j;
        if (skipChars > 0) {
          skipChars--;
          continue;
        }
        if (word === "u" && param !== null) {
          flushBytes();
          if (st.dest !== "skip") addText(String.fromCharCode(param < 0 ? param + 65536 : param));
          skipChars = st.uc;
          continue;
        }
        if (word === "bin" && param !== null) {
          const len = Math.max(0, Math.min(param, n - i));
          if (st.dest === "pict") pict.bin = data.slice(i, i + len);
          i += len;
          continue;
        }
        const star = starNext;
        starNext = false;
        control(word, param, star);
        continue;
      }
      i += 2;
      if (next === 0x27) {
        // \'hh
        const hex = String.fromCharCode(data[i] ?? 0, data[i + 1] ?? 0);
        i += 2;
        if (skipChars > 0) {
          skipChars--;
          continue;
        }
        const v = parseInt(hex, 16);
        if (!Number.isNaN(v) && (st.dest === "text" || st.dest === "fonttbl" || st.dest === "stylesheet" || st.dest === "title" || st.dest === "running" || st.dest === "note" || st.dest === "author" || st.dest === "fldinst")) {
          if (plainBytes) flushBytes();
          plainBytes = false;
          pending.push(v);
        }
        continue;
      }
      if (skipChars > 0) {
        skipChars--;
        continue;
      }
      if (next === 0x2a) {
        starNext = true;
        continue;
      }
      if (st.dest === "skip") continue;
      flushBytes();
      if (next === 0x5c || next === 0x7b || next === 0x7d) addText(String.fromCharCode(next));
      else if (next === 0x7e) addText("\u00a0");
      else if (next === 0x5f) addText("\u2011");
      else if (next === 0x0a || next === 0x0d) {
        if (st.dest === "running") endLine();
        else if (st.dest === "note") addText("\n");
        else endPar();
      }
      // \- (optional hyphen) and others add nothing.
      continue;
    }
    // Plain bytes.
    i++;
    if (c === 0x0a || c === 0x0d) continue;
    if (skipChars > 0) {
      skipChars--;
      continue;
    }
    if (st.dest === "pict") {
      const v = c >= 0x30 && c <= 0x39 ? c - 0x30 : c >= 0x61 && c <= 0x66 ? c - 0x57 : c >= 0x41 && c <= 0x46 ? c - 0x37 : -1;
      if (v >= 0) {
        if (pictNibble < 0) pictNibble = v;
        else {
          pict.hex.push((pictNibble << 4) | v);
          pictNibble = -1;
        }
      }
      continue;
    }
    if (st.dest === "skip" || st.dest === "shape" || st.dest === "list" || st.dest === "listlevel" || st.dest === "listoverride") continue;
    if (c === 0x09) {
      flushBytes();
      addText("\t");
    } else if (c >= 0x80) {
      if (!plainBytes) flushBytes();
      plainBytes = true;
      pending.push(c);
    } else {
      flushBytes();
      addText(String.fromCharCode(c));
    }
  }
  flushBytes();
  // Boxes left open by a cut file keep their text.
  while (around.length) around.pop()!.resume();
  if (boxed.length || runs.some((r) => r.text.trim() || r.image || r.note)) endPar();
  closeTable();

  // Paragraph spacing: strip the trailing spaces RTF writers put before \par.
  for (const b of blocks) if (b.type === "p" && b.runs.length) {
    const last = b.runs[b.runs.length - 1]!;
    if (!last.image) last.text = last.text.replace(/[ \u00a0]+$/, "");
  }
  const size = liftBodySize(blocks, 12);
  const font = liftBody(blocks, "font", fontNames.get(defaultFont));
  const given = { ...pageDoc, ...pageSect };
  let page;
  if (Object.keys(given).length) {
    const v: Record<string, number> = { paperw: 12240, paperh: 15840, margl: 1800, margr: 1800, margt: 1440, margb: 1440, ...given };
    let [width, height] = [twips(v.paperw), twips(v.paperh)];
    if (v.landscape && width !== undefined && height !== undefined && width < height) [width, height] = [height, width];
    page = tidyPage({ width, height, top: twips(v.margt), right: twips(v.margr), bottom: twips(v.margb), left: twips(v.margl) });
  }
  const headers = tidyRunning({ header: joinLines(running.header), footer: joinLines(running.footer), skipFirst });
  return { title: title.trim(), blocks, media: mediaList, read: (path) => media.get(path) ?? null, skippedImages, ...(size ? { size } : {}), ...(font ? { font } : {}), ...(page ? { page } : {}), ...(headers ? { running: headers } : {}) };
}
