/**
 * Excel 97–2003 workbooks (.xls, BIFF8; BIFF5 from Excel 5/95 is read too): cell values of every
 * worksheet, and writing values back as a BIFF8 workbook. Own code, unit-tested.
 *
 * Reading gives the same row model as `readXlsx`: numbers in Excel's 15-digit text form, dates
 * and times as ISO text when their number format shows a date, TRUE/FALSE and error codes as
 * written. Formulas give their last calculated values (the stored result), and with `formulas` their text too.
 */
import { readXlsProtection, xlsProtection } from "./protection";
import { closedAt, tidyOutline, type Outline } from "./outline";
import type { SheetPage } from "./sheet-page";
import { xlsErrorCode, xlsTokens } from "./xls-formula-write";
import type { Node } from "./sheet/formula";
import { fixedFilter } from "./filter-period";
import { filterRecords, XlsFilter, xlsFilterRange } from "./xls-filter";
import { filterNameRecords, linkRecords, pageRecords, printNameRecords, readFilterName, readPrintName, XlsPage } from "./xls-page";
import { firstShown, tidyStates } from "./tabs";
import { INDEXED_COLORS, linkLook, tidyLink, tidyStyle, tidyStyles, withLink, withNotes, type StyleGrid } from "./cell-style";
import { roundWidth, tidyWidths } from "./col-width";
import { ordered, tidyMerges, type MergedRange } from "./merges";
import { fileRowHeight } from "./row-height";
import { linkRecord, pack, xlsFormats } from "./xls-write";
import { conditionalRecords, ruleColors } from "./xls-conditional-write";
import { XLS_CONDITIONAL, XlsConditional } from "./xls-conditional";
import { nameRecords, namesToKeep, type XlsName } from "./xls-names";
import type { DefinedName } from "./sheet/names";
import { XlsDrawings } from "./xls-note-write";
import { validationRecords, XlsValidations } from "./xls-validation";
import { readLink, readPalette, xlsLooks, XlsNotes } from "./xls-style";
import { BUILTIN_DATE_FORMATS, BUILTIN_FORMATS, isPlainDateCode } from "./num-format";
import { sharedAt, tokensAt, XLS_ERRORS, xlsFormulas, type XlsLinks, type XlsTokens } from "./xls-formula";
import { ToolError } from "@/lib/validation/errors";
import { readCfb, writeCfb } from "./cfb";
import { asNumber, isDateFormat, isoToSerial, isTimeOnlyFormat, MAX_CELLS, numberText, serialToDuration, serialToIso, sheetName, tidyFreeze, tidyHidden, NOTE_COLS, NOTE_ROWS, type Freeze, type Sheet, styledCols, styledRows } from "./xlsx";

export interface XlsInfo {
  /** 8 for Excel 97–2003, 5 for Excel 5/95. */
  biff: 5 | 8;
  /** Formula cells read as their stored results. */
  formulas: number;
  /** Merged cell ranges (values stay in their top-left cell). */
  merged: number;
  /** Chart, macro and dialog sheets left out. */
  skippedSheets: number;
}

export interface XlsBook {
  sheets: Sheet[];
  /** With o.names: defined names, which formulas then keep. */
  names?: DefinedName[];
  info: XlsInfo;
}

const BUILTIN_DATES = new Set([14, 15, 16, 17, 18, 19, 20, 21, 22, 45, 46, 47]);
const BUILTIN_TIMES = new Set([18, 19, 20, 21, 45, 46, 47]);

interface Rec {
  type: number;
  data: Uint8Array;
  /** Offset of the record header in the stream. */
  at: number;
}

function* records(stream: Uint8Array, from = 0): Generator<Rec> {
  let at = from;
  while (at + 4 <= stream.length) {
    const type = stream[at]! | (stream[at + 1]! << 8);
    const len = stream[at + 2]! | (stream[at + 3]! << 8);
    if (at + 4 + len > stream.length) throw new ToolError("corrupt", { detail: `record ${type} past the end` });
    yield { type, data: stream.subarray(at + 4, at + 4 + len), at };
    at += 4 + len;
  }
}

const view = (d: Uint8Array) => new DataView(d.buffer, d.byteOffset, d.byteLength);
const u16 = (d: Uint8Array, o: number) => d[o]! | (d[o + 1]! << 8);
/** What a record cut short doesn't hold counts as 0, so one damaged cell doesn't cost the whole file. */
const u32 = (d: Uint8Array, o: number) => (u16(d, o) | (u16(d, o + 2) << 16)) >>> 0;
const f64 = (d: Uint8Array, o: number) => (o + 8 <= d.length ? view(d).getFloat64(o, true) : 0);

function utf16(d: Uint8Array, o: number, chars: number) {
  let s = "";
  for (let i = 0; i < chars && o + i * 2 + 1 < d.length; i++) s += String.fromCharCode(u16(d, o + i * 2));
  return s;
}
function latin(d: Uint8Array, o: number, chars: number, decoder: TextDecoder | null) {
  const bytes = d.subarray(o, Math.min(d.length, o + chars));
  if (decoder) return decoder.decode(bytes);
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return s;
}

/** BIFF8 unicode string at `o`: count of `lenBytes` bytes, option flags, characters. */
function biff8String(d: Uint8Array, o: number, lenBytes: 1 | 2): { text: string; end: number } {
  const cch = lenBytes === 1 ? d[o]! : u16(d, o);
  let p = o + lenBytes;
  const flags = d[p++] ?? 0;
  const runs = flags & 0x08 ? u16(d, p) : 0;
  if (flags & 0x08) p += 2;
  const ext = flags & 0x04 ? u32(d, p) : 0;
  if (flags & 0x04) p += 4;
  const text = flags & 0x01 ? utf16(d, p, cch) : latin(d, p, cch, null);
  p += cch * (flags & 0x01 ? 2 : 1);
  return { text, end: p + runs * 4 + ext };
}

/** Reads the shared string table, whose strings may continue across CONTINUE records. */
function readSst(parts: Uint8Array[]): string[] {
  const out: string[] = [];
  let part = 0;
  let p = 8;
  const total = u32(parts[0]!, 4);
  const ensure = () => {
    while (part < parts.length && p >= parts[part]!.length) {
      part++;
      p = 0;
    }
    return part < parts.length;
  };
  const byte = () => (ensure() ? parts[part]![p++]! : 0);
  const word = () => byte() | (byte() << 8);
  const skip = (n: number) => {
    while (n > 0 && ensure()) {
      const take = Math.min(n, parts[part]!.length - p);
      p += take;
      n -= take;
    }
  };
  for (let i = 0; i < total && ensure(); i++) {
    const cch = word();
    const flags = byte();
    const runs = flags & 0x08 ? word() : 0;
    const ext = flags & 0x04 ? word() | (word() << 16) : 0;
    let high = flags & 0x01;
    let s = "";
    let left = cch;
    while (left > 0 && part < parts.length) {
      if (p >= parts[part]!.length) {
        // A string split across records goes on with a new option byte.
        part++;
        p = 0;
        if (part >= parts.length) break;
        high = parts[part]![p++]! & 0x01;
      }
      const d = parts[part]!;
      const n = Math.min(left, Math.floor((d.length - p) / (high ? 2 : 1)));
      s += high ? utf16(d, p, n) : latin(d, p, n, null);
      p += n * (high ? 2 : 1);
      left -= n;
      if (n === 0 && p < d.length) p = d.length;
    }
    out.push(s);
    skip(runs * 4 + ext);
  }
  return out;
}

/** RK number: a 30-bit integer or the top 30 bits of a double, optionally divided by 100. */
function rk(v: number): number {
  let n: number;
  if (v & 2) n = (v | 0) >> 2;
  else {
    const dv = new DataView(new ArrayBuffer(8));
    dv.setUint32(4, (v & 0xfffffffc) >>> 0, true);
    n = dv.getFloat64(0, true);
  }
  return v & 1 ? n / 100 : n;
}

/** The most cells the sheets of a file may span, empty ones included: one full sheet. */
const MAX_GRID = 65_536 * 256;

/** Records of one cell: number, text, true or false, formula, or empty with formatting. */
const CELLS = new Set([0x00fd, 0x0204, 0x00d6, 0x0203, 0x027e, 0x0205, 0x0006, 0x0201]);
const some = <K extends keyof Sheet>(key: K, value: Sheet[K] | undefined) => (value === undefined ? {} : { [key]: value }) as Partial<Pick<Sheet, K>>;

/** `formulas`: also return each cell's formula, as it is typed (Excel 97 and later), and `styles` the sheets' formatting: cell formats, links,
 * notes, merged cells, column widths, row heights, hidden lines and frozen panes (from Excel 5/95 files without fonts, colours and borders). */
export function readXls(data: Uint8Array, o: { formulas?: boolean; /** Defined names kept, with formulas (Excel 97 and later). */ names?: boolean; styles?: boolean; /** Conditional formatting, with styles (Excel 97 and later). */ conditional?: boolean; /** What may be entered in cells (Excel 97 and later). */ validations?: boolean; /** The filter with its hidden rows (Excel 97 and later). */ filter?: boolean; /** How the sheets are printed. */ page?: boolean } = {}): XlsBook {
  const cfb = readCfb(data);
  if (cfb.read("EncryptedPackage")) throw new ToolError("encrypted");
  const stream = cfb.read("Workbook") ?? cfb.read("Book");
  if (!stream) throw new ToolError("wrong_format", { detail: "no Workbook stream" });
  const it = records(stream);
  const first = it.next().value as Rec | undefined;
  if (!first || (first.type & 0xff) !== 0x09) throw new ToolError("wrong_format", { detail: "no BOF" });
  const version = u16(first.data, 0);
  const biff: 5 | 8 = version === 0x0600 ? 8 : version === 0x0500 ? 5 : (0 as 5);
  if (!biff) throw new ToolError("wrong_format", { detail: `BIFF version ${version.toString(16)}` });
  let decoder: TextDecoder | null = null;
  let date1904 = false;
  const formats = new Map<number, string>();
  const xfFormat: number[] = [];
  const xfs: Uint8Array[] = [];
  const fonts: Uint8Array[] = [];
  let palette: string[] = INDEXED_COLORS;
  const sheetsAt: { name: string; at: number; type: number; state: number }[] = [];
  let sst: string[] = [];
  let sstParts: Uint8Array[] | null = null;
  // What formulas point to: other sheets (by way of the books they are in) and names.
  const books: { own: boolean; addIn: boolean; names: string[] }[] = [];
  const places: { book: number; first: number; last: number }[] = [];
  const names: (XlsLinks["names"][number] & { sheet: number | null })[] = [];
  const withFormulas = !!o.formulas && biff === 8;
  /** The table of each sheet's filter, by its place. */
  const filterNames = new Map<number, MergedRange>();
  /** What each sheet prints, by its place. */
  const printNames = new Map<number, Pick<SheetPage, "areas" | "titleRows" | "titleCols">>();
  for (const r of records(stream, first.at + 4 + first.data.length)) {
    if (sstParts && r.type === 0x003c) {
      sstParts.push(r.data);
      continue;
    }
    if (sstParts) {
      sst = readSst(sstParts);
      sstParts = null;
    }
    const d = r.data;
    if (r.type === 0x000a) break;
    else if (r.type === 0x002f) throw new ToolError("encrypted");
    else if (r.type === 0x0042) {
      const cp = u16(d, 0);
      if (biff === 5 && cp !== 1200 && cp !== 0x8000 && cp !== 0x8001) {
        try {
          decoder = new TextDecoder(cp === 367 ? "ascii" : `windows-${cp}`);
        } catch {
          decoder = null;
        }
      }
    } else if (r.type === 0x0022) date1904 = u16(d, 0) === 1;
    else if (r.type === 0x041e) formats.set(u16(d, 0), biff === 8 ? biff8String(d, 2, 2).text : latin(d, 3, d[2]!, decoder));
    else if (r.type === 0x00e0) {
      xfFormat.push(u16(d, 2));
      xfs.push(d);
    } else if (r.type === 0x0031) fonts.push(d);
    else if (r.type === 0x0092 && d.length >= 2) palette = readPalette(d);
    else if (r.type === 0x0085) {
      const name = biff === 8 ? biff8String(d, 6, 1).text : latin(d, 7, d[6]!, decoder);
      sheetsAt.push({ name, at: u32(d, 0), type: d[5]!, state: d[4]! & 3 });
    } else if (r.type === 0x00fc) sstParts = [d];
    if (o.filter && biff === 8 && r.type === 0x0018) {
      const name = readFilterName(d);
      if (name) filterNames.set(name.sheet, name.range);
    }
    if (o.page && biff === 8 && r.type === 0x0018) {
      const name = readPrintName(d);
      if (name) printNames.set(name.sheet, { ...printNames.get(name.sheet), ...name.page });
    }
    if (withFormulas) {
      if (r.type === 0x01ae && d.length >= 4) books.push({ own: u16(d, 2) === 0x0401, addIn: u16(d, 2) === 0x3a01, names: [] });
      else if (r.type === 0x0023 && d.length >= 8) books.at(-1)?.names.push(biff8String(d, 6, 1).text);
      else if (r.type === 0x0017 && d.length >= 2) for (let i = 0; i < u16(d, 0) && 8 + i * 6 <= d.length; i++) places.push({ book: u16(d, 2 + i * 6), first: u16(d, 4 + i * 6), last: u16(d, 6 + i * 6) });
      else if (r.type === 0x0018 && d.length >= 15) {
        // Built-in names (such as the print area) are one character long and not for formulas.
        const high = d[14]! & 1;
        const builtIn = (u16(d, 0) & 0x20) !== 0;
        names.push({ name: builtIn ? "" : high ? utf16(d, 15, d[3]!) : latin(d, 15, d[3]!, null), sheet: u16(d, 8) ? u16(d, 8) - 1 : null, tokens: builtIn || u16(d, 0) & 0x0e ? null : tokensAt(d, 4, 15 + d[3]! * (high ? 2 : 1)) });
      }
    }
  }
  if (sstParts) sst = readSst(sstParts);
  const dateKind = (xf: number): "date" | "time" | null => {
    const id = xfFormat[xf] ?? 0;
    const code = formats.get(id);
    const isDate = code !== undefined ? isDateFormat(code) : BUILTIN_DATES.has(id);
    if (!isDate) return null;
    return (code !== undefined ? isTimeOnlyFormat(code) : BUILTIN_TIMES.has(id)) ? "time" : "date";
  };
  const numberCell = (v: number, xf: number) => {
    const kind = Number.isFinite(v) ? dateKind(xf) : null;
    return kind === "time" ? serialToDuration(v) : kind === "date" ? serialToIso(v, date1904) : numberText(String(v));
  };
  /** A cell format's number format, as the XLSX reader gives it. */
  const numFmt = (xf: number) => {
    const id = xfFormat[xf]!;
    const date = dateKind(xf) !== null;
    const code = formats.get(id) ?? (date ? BUILTIN_DATE_FORMATS[id] : BUILTIN_FORMATS[id]);
    return code && code !== "@" && !(date && isPlainDateCode(code)) ? code : undefined;
  };
  const styles = !o.styles ? [] : biff === 8 ? xlsLooks(fonts, xfs, palette, numFmt) : xfs.map((_, xf) => tidyStyle({ numFmt: numFmt(xf) }));
  const sheetNames = sheetsAt.map((s, i) => (s.type === 0 ? s.name || `Sheet${sheetsAt.slice(0, i + 1).filter((x) => x.type === 0).length}` : null));
  const formulaText = xlsFormulas({
    sheet: (i) => {
      const at = places[i];
      if (!at || !books[at.book]?.own) return null;
      if (at.first === 0xfffe) return "";
      if (at.first === 0xffff) return undefined;
      return at.first === at.last ? (sheetNames[at.first] ?? null) : null;
    },
    names,
    outer: (i, index) => {
      const book = books[places[i]?.book ?? -1];
      const name = book?.names[index - 1];
      return book && name ? { name, addIn: book.addIn } : null;
    },
  });
  let kept: DefinedName[] = [];
  if (o.names && withFormulas) {
    const found = names.map((n): XlsName => ({ name: n.name, sheet: n.sheet, text: n.tokens?.rgce.length ? formulaText(n.tokens, 0, 0, true) : null }));
    kept = namesToKeep(found, sheetNames.flatMap((n) => n ?? []));
    const keep = new Set(kept.map((x) => x.name));
    for (const n of names) if (n.sheet === null && keep.has(n.name)) n.keep = true;
  }
  const info: XlsInfo = { biff, formulas: 0, merged: 0, skippedSheets: 0 };
  const sheets: Sheet[] = [];
  let cells = 0;
  let room = MAX_GRID;
  const read = new Set<number>();
  for (const [place, s] of sheetsAt.entries()) {
    // Two sheets are never in the same place.
    if (s.type !== 0 || s.at >= stream.length || read.has(s.at)) {
      info.skippedSheets++;
      continue;
    }
    read.add(s.at);
    const rows: string[][] = [];
    const put = (row: number, col: number, text: string) => {
      if (text === "" || col > 255) return;
      while (rows.length <= row) rows.push([]);
      const out = rows[row]!;
      while (out.length < col) out.push("");
      out[col] = text;
      if (++cells > MAX_CELLS) throw new ToolError("output_too_large");
    };
    let pendingString: { row: number; col: number } | null = null;
    // With o.styles: the format of each cell the file lists, of formatted rows' other cells, and of columns.
    const cellXf = new Map<number, number[]>();
    const rowXf = new Map<number, number>();
    const columns: { first: number; last: number; width: number; xf: number; hidden: boolean; level: number }[] = [];
    const heights: { row: number; height: number; custom: boolean }[] = [];
    const hiddenRows: number[] = [];
    const outline: Outline = { rows: [], cols: [] };
    const guard: { on: boolean; hash: number; bits?: number } = { on: false, hash: 0 };
    let defaultHeight = 12.75;
    let frozen = false;
    let freeze: Freeze | undefined;
    const merges: MergedRange[] = [];
    const links: { top: number; bottom: number; left: number; right: number; link: string }[] = [];
    const notes = new XlsNotes();
    let tabColor: string | undefined;
    const filter = o.filter && biff === 8 ? new XlsFilter(rk) : null;
    const rules = o.conditional && o.styles && biff === 8 ? new XlsConditional({ palette, code: (id) => formats.get(id) ?? BUILTIN_DATE_FORMATS[id] ?? BUILTIN_FORMATS[id], formula: (tokens, row, col) => formulaText(tokens, row, col, true) }) : null;
    const entries = o.validations && biff === 8 ? new XlsValidations({ text: (d, at) => biff8String(d, at, 2), formula: (tokens, row, col) => formulaText(tokens, row, col, true), date1904 }) : null;
    const style = (row: number, col: number, xf: number) => {
      if (!o.styles || col > 255) return;
      const line = cellXf.get(row);
      if (line) line[col] = xf;
      else {
        const first: number[] = [];
        first[col] = xf;
        cellXf.set(row, first);
      }
    };
    const page = o.page ? new XlsPage() : null;
    const found: { row: number; col: number; tokens: XlsTokens }[] = [];
    // Formulas several cells share (null: an array formula over several cells, which keep their values), by their first cell.
    const common = new Map<string, { tokens: XlsTokens; array: boolean } | null>();
    let owner = "";
    let started = false;
    for (const r of records(stream, s.at)) {
      const d = r.data;
      if (!started) {
        // A worksheet starts with its own BOF; chart and macro sheets are left out.
        if ((r.type & 0xff) !== 0x09) break;
        const dt = u16(d, 2);
        if (dt !== 0x0010) {
          info.skippedSheets++;
          break;
        }
        started = true;
        continue;
      }
      if (r.type === 0x000a) break;
      filter?.add(r.type, d);
      if (o.styles && r.type === 0x0862 && d.length >= 20) {
        // A colour of its own (Excel 2007 and later), or one of the palette.
        const own = d.length >= 32 && u32(d, 24) === 2 ? [...d.subarray(28, 31)].map((x) => x.toString(16).padStart(2, "0")).join("").toUpperCase() : undefined;
        const icv = u32(d, 16) & 0x7f;
        tabColor = own ?? (icv >= 8 && icv < 64 ? palette[icv] : undefined);
      }
      page?.add(r.type, d, biff === 8 ? (x) => biff8String(x, 0, 2).text : undefined);
      if (o.styles && biff === 8) notes.add(r.type, d);
      if (r.type === 0x01be) {
        entries?.add(d);
        continue;
      }
      if (rules && XLS_CONDITIONAL.has(r.type)) {
        rules.add(r.type, d);
        continue;
      }
      if (r.type === 0x0012 && d.length >= 2) guard.on = u16(d, 0) !== 0;
      if (r.type === 0x0013 && d.length >= 2) guard.hash = u16(d, 0);
      // What is allowed besides, which Excel 2002 added.
      if (r.type === 0x0867 && d.length >= 23 && u16(d, 12) === 2) guard.bits = u16(d, 19);
      if (r.type === 0x0081 && d.length >= 2) {
        outline.above = d[0]! & 0x40 ? undefined : true;
        outline.left = d[0]! & 0x80 ? undefined : true;
      }
      if (o.styles && r.type === 0x0225 && d.length >= 4) defaultHeight = u16(d, 2) / 20;
      if (pendingString && r.type !== 0x0207 && r.type !== 0x04bc && r.type !== 0x0221) pendingString = null;
      // A short text result of a formula (STRING) can be under six bytes too.
      if (d.length < 6 && r.type !== 0x00e5 && r.type !== 0x0207) continue;
      const row = u16(d, 0);
      const col = u16(d, 2);
      const xf = u16(d, 4);
      if (CELLS.has(r.type)) style(row, col, xf);
      switch (r.type) {
        case 0x00fd:
          put(row, col, sst[u32(d, 6)] ?? "");
          break;
        case 0x0204:
        case 0x00d6:
          put(row, col, biff === 8 ? biff8String(d, 6, 2).text : latin(d, 8, u16(d, 6), decoder));
          break;
        case 0x0203:
          put(row, col, numberCell(f64(d, 6), xf));
          break;
        case 0x027e:
          put(row, col, numberCell(rk(u32(d, 6)), xf));
          break;
        case 0x00bd: {
          const last = u16(d, d.length - 2);
          for (let c = col, at = 4; c <= last && at + 6 <= d.length - 2; c++, at += 6) {
            put(row, c, numberCell(rk(u32(d, at + 2)), u16(d, at)));
            style(row, c, u16(d, at));
          }
          break;
        }
        case 0x0205:
          put(row, col, d[7] ? (XLS_ERRORS[d[6]!] ?? "#N/A") : d[6] ? "TRUE" : "FALSE");
          break;
        case 0x0006: {
          info.formulas++;
          if (withFormulas && col <= 255) {
            const tokens = tokensAt(d, 20);
            owner = `${row},${col}`;
            if (tokens) found.push({ row, col, tokens });
          }
          if (u16(d, 12) === 0xffff) {
            const kind = d[6];
            if (kind === 0) pendingString = { row, col };
            else if (kind === 1) put(row, col, d[8] ? "TRUE" : "FALSE");
            else if (kind === 2) put(row, col, XLS_ERRORS[d[8]!] ?? "#N/A");
          } else put(row, col, numberCell(f64(d, 6), xf));
          break;
        }
        case 0x04bc:
        case 0x0221: {
          if (!withFormulas) break;
          // A range of cells, then the formula: shared ones have two more bytes before it, array ones six.
          const array = r.type === 0x0221;
          const tokens = tokensAt(d, array ? 12 : 8);
          const value = tokens && !(array && (row !== col || d[4] !== d[5])) ? { tokens, array } : null;
          common.set(owner, value);
          common.set(`${row},${d[4]!}`, value);
          break;
        }
        case 0x0207:
          if (pendingString) put(pendingString.row, pendingString.col, biff === 8 ? biff8String(d, 0, 2).text : latin(d, 2, u16(d, 0), decoder));
          pendingString = null;
          break;
        case 0x00e5:
          info.merged += u16(d, 0);
          if (o.styles)
            for (let i = 0, at = 2; i < u16(d, 0) && at + 8 <= d.length; i++, at += 8) {
              const m = ordered(u16(d, at), u16(d, at + 4), u16(d, at + 2), u16(d, at + 6));
              if (m && m.right <= 255) merges.push(m);
            }
          break;
        case 0x00be:
          // Empty cells with formatting; alone they are 0x0201.
          for (let c = col, at = 4; at + 2 <= d.length - 2; c++, at += 2) style(row, c, u16(d, at));
          break;
        case 0x007d:
          if (d.length >= 10) columns.push({ first: row, last: Math.min(col, 255), width: xf / 256, xf: u16(d, 6), hidden: (d[8]! & 1) !== 0, level: d[9]! & 7 });
          break;
        case 0x0208: {
          if (d.length < 16) break;
          const flags = d[12]!;
          if (flags & 0x20) hiddenRows.push(row);
          if (flags & 7) outline.rows![row] = flags & 7;
          if (!(d[7]! & 0x80)) heights.push({ row, height: u16(d, 6) / 20, custom: (flags & 0x40) !== 0 });
          if (flags & 0x80) rowXf.set(row, u16(d, 14) & 0x0fff);
          break;
        }
        case 0x023e:
          frozen = (d[0]! & 0x08) !== 0;
          break;
        case 0x0041:
          if (frozen) freeze = tidyFreeze({ rows: col, cols: row });
          break;
        case 0x01b8: {
          const link = biff === 8 && o.styles ? readLink(d) : undefined;
          if (link) links.push({ top: row, bottom: col, left: xf, right: u16(d, 6), link });
          break;
        }
      }
    }
    while (rows.length && rows[rows.length - 1]!.every((x) => x === "")) rows.pop();
    // Sheets are rectangles as wide and long as their values and formulas reach, all of them within a limit.
    let width = rows.reduce((w, r) => Math.max(w, r.length), 0);
    let length = rows.length;
    for (const f of found) {
      width = Math.max(width, f.col + 1);
      length = Math.max(length, f.row + 1);
    }
    if ((room -= width * length) < 0) throw new ToolError("output_too_large");
    while (rows.length < length) rows.push([]);
    for (const r of rows) while (r.length < width) r.push("");
    const sheet: Sheet = { name: s.name || `Sheet${sheets.length + 1}`, rows };
    if (found.length) {
      const formulas: string[][] = [];
      for (const f of found) {
        const at = sharedAt(f.tokens);
        const shared = at && common.get(`${at.row},${at.col}`);
        const text = at && !shared ? null : formulaText(shared ? shared.tokens : f.tokens, f.row, f.col, !!shared && !shared.array);
        if (!text) continue;
        while (formulas.length <= f.row) formulas.push([]);
        const line = formulas[f.row]!;
        while (line.length < f.col) line.push("");
        line[f.col] = text;
      }
      sheet.formulas = formulas;
    }
    if (o.styles) {
      // Formats as in the XLSX reader; lines and notes a little past it.
      const cap = Math.max(width, 64);
      const colXf: number[] = [];
      const widths: number[] = [];
      const hiddenCols: number[] = [];
      for (const c of columns)
        for (let i = c.first; i <= Math.min(c.last, cap - 1); i++) {
          colXf[i] = c.xf;
          if (c.width > 0) widths[i] = roundWidth(c.width);
          if (c.hidden) hiddenCols.push(i);
          if (c.level) outline.cols![i] = c.level;
        }
      let last = -1;
      for (const r of cellXf.keys()) last = Math.max(last, r);
      const grid: StyleGrid = Array.from({ length: styledRows(rows.length, last) }, (_, r) => {
        const own = cellXf.get(r);
        return Array.from({ length: styledCols(width, own?.length ?? 0) }, (_, c) => styles[own?.[c] ?? (r < rows.length && c < width ? (rowXf.get(r) ?? colXf[c]) : undefined) ?? -1]);
      });
      let budget = MAX_CELLS;
      for (const l of links)
        for (let r = l.top; r <= Math.min(l.bottom, rows.length - 1) && budget > 0; r++)
          for (let c = l.left; c <= Math.min(l.right, width - 1) && budget > 0; c++, budget--) grid[r]![c] = withLink(grid[r]![c], l.link);
      const look = withNotes(tidyStyles(grid), notes.list().filter((n) => n.row < rows.length + NOTE_ROWS && n.col < width + NOTE_COLS));
      const lines: number[] = [];
      for (const h of heights) {
        const pt = h.row < rows.length + 64 ? fileRowHeight(h.height, h.custom, defaultHeight) : undefined;
        if (pt) lines[h.row] = pt;
      }
      Object.assign(sheet, {
        ...some("styles", look),
        ...some("widths", tidyWidths(widths)),
        ...some("heights", tidyWidths(lines)),
        ...some("hiddenRows", tidyHidden(hiddenRows, rows.length + 64)),
        ...(s.state === 1 || s.state === 2 ? { state: s.state === 1 ? "hidden" : "veryHidden" } : {}),
        ...some("hiddenCols", tidyHidden(hiddenCols, cap)),
        ...(guard.on ? { protection: readXlsProtection(guard.hash, guard.bits) } : {}),
        ...some("outline", tidyOutline(outline, rows.length + 64, cap)),
        ...some("freeze", freeze),
        ...some("tabColor", tabColor),
        ...some("conditional", rules?.list()),
        ...some("merges", tidyMerges(merges, XLS_MAX_ROWS, XLS_MAX_COLS)),
      } satisfies Partial<Sheet>);
    }
    Object.assign(sheet, some("validations", entries?.list()));
    Object.assign(sheet, some("filter", filter?.list(filterNames.get(place))));
    Object.assign(sheet, some("page", page?.list(printNames.get(place))));
    sheets.push(sheet);
  }
  if (!sheets.length) throw new ToolError("wrong_format", { detail: "no worksheets" });
  tidyStates(sheets);
  return { sheets, info, ...(kept.length ? { names: kept } : {}) };
}

/* ---------- writing ---------- */

export interface WriteXlsOptions {
  /** Store numbers, ISO dates and times, and TRUE/FALSE as typed cells. */
  types: boolean;
  /** Bold, frozen first row. */
  header: boolean;
  /** Also write the sheets' formatting: looks, number formats, links, notes, merged cells, sizes, hidden lines, frozen panes, and the conditional formatting and rules for entries and the filter as far as they fit. */
  styles?: boolean;
  /** The formula of a cell whose value the sheet holds, and whether it is an array formula. Ones the format can't hold leave their value. */
  formula?: (sheet: number, row: number, col: number) => { node: Node; array?: boolean } | null;
  /** Defined names for the formulas that use them; ones the format can't hold are left out. */
  names?: DefinedName[];
}

export interface XlsLimits {
  /** Rows past 65,536 left out. */
  rows: number;
  /** Columns past 256 left out. */
  columns: number;
  /** Cells cut to 32,767 characters. */
  longText: number;
}

export const XLS_MAX_ROWS = 65_536;
export const XLS_MAX_COLS = 256;
const MAX_TEXT = 32_767;
const MAX_RECORD = 8224;

/** What `writeXls` will have to leave out or shorten for these sheets. */
export function xlsLimits(sheets: Sheet[]): XlsLimits {
  const l: XlsLimits = { rows: 0, columns: 0, longText: 0 };
  for (const s of sheets) {
    l.rows += Math.max(0, s.rows.length - XLS_MAX_ROWS);
    for (const r of s.rows.slice(0, XLS_MAX_ROWS)) {
      l.columns = Math.max(l.columns, r.length - XLS_MAX_COLS);
      for (const c of r.slice(0, XLS_MAX_COLS)) if (c.length > MAX_TEXT) l.longText++;
    }
  }
  return l;
}

class Out {
  private chunks: Uint8Array[] = [];
  length = 0;
  push(b: Uint8Array) {
    this.chunks.push(b);
    this.length += b.length;
  }
  record(type: number, body: Uint8Array) {
    const h = new Uint8Array(4);
    h[0] = type & 0xff;
    h[1] = type >> 8;
    h[2] = body.length & 0xff;
    h[3] = body.length >> 8;
    this.push(h);
    this.push(body);
  }
  bytes() {
    const out = new Uint8Array(this.length);
    let at = 0;
    for (const c of this.chunks) {
      out.set(c, at);
      at += c.length;
    }
    return out;
  }
}

/** Little-endian field builder. */
function fields(spec: (["u8" | "u16" | "u32" | "f64", number] | Uint8Array)[]): Uint8Array {
  const size = spec.reduce((n, f) => n + (f instanceof Uint8Array ? f.length : { u8: 1, u16: 2, u32: 4, f64: 8 }[f[0]]), 0);
  const out = new Uint8Array(size);
  const v = view(out);
  let at = 0;
  for (const f of spec) {
    if (f instanceof Uint8Array) {
      out.set(f, at);
      at += f.length;
    } else if (f[0] === "u8") out[at++] = f[1];
    else if (f[0] === "u16") {
      v.setUint16(at, f[1], true);
      at += 2;
    } else if (f[0] === "u32") {
      v.setUint32(at, f[1] >>> 0, true);
      at += 4;
    } else {
      v.setFloat64(at, f[1], true);
      at += 8;
    }
  }
  return out;
}

const compressible = (s: string) => /^[\u0000-\u00ff]*$/.test(s);
function chars(s: string, high: boolean): Uint8Array {
  const out = new Uint8Array(s.length * (high ? 2 : 1));
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (high) {
      out[i * 2] = c & 0xff;
      out[i * 2 + 1] = c >> 8;
    } else out[i] = c;
  }
  return out;
}
/** XLUnicodeString with a 1- or 2-byte count. */
function xlString(s: string, lenBytes: 1 | 2): Uint8Array {
  const high = !compressible(s);
  return fields([[lenBytes === 1 ? "u8" : "u16", s.length], ["u8", high ? 1 : 0], chars(s, high)]);
}

const XF_STYLE = (font: number, used: number) => fields([["u16", font], ["u16", 0], ["u16", 0xfff5], ["u8", 0x20], ["u8", 0], ["u8", 0], ["u8", used], ["u32", 0], ["u32", 0], ["u16", 0x20c0]]);
const XF_CELL = (font: number, fmt: number, used: number) => fields([["u16", font], ["u16", fmt], ["u16", 0x0001], ["u8", 0x20], ["u8", 0], ["u8", 0], ["u8", used], ["u32", 0], ["u32", 0], ["u16", 0x20c0]]);
// Cell formats: 15 default, 16 date, 17 date and time, 18 elapsed time, 19 bold.
const XF_DATE: Record<2 | 3 | 4, number> = { 2: 16, 3: 17, 4: 18 };
const XF_BOLD = 19;

/** Writes the sheets as an Excel 97–2003 workbook (BIFF8 in a compound file). */
/** The height a row's text needs, in points, where the file sets none: the default, or more for large text and lines of its own. */
const textHeight = (row: string[] = [], looks: StyleGrid[number] = []) =>
  looks.reduce((h, look, c) => Math.max(h, look && row[c] ? (look.size ?? 10) * 1.275 * (look.wrap ? row[c]!.split("\n").length : 1) : 0), 12.75);

export function writeXls(input: Sheet[], o: WriteXlsOptions): Uint8Array {
  const used = new Set<string>();
  const sheets = (input.length ? input : [{ name: "Sheet1", rows: [] }]).map((s) => ({ name: sheetName(s.name, used), rows: s.rows.slice(0, XLS_MAX_ROWS).map((r) => r.slice(0, XLS_MAX_COLS)), from: s }));
  // Hidden sheets come with the formatting; one has to be visible.
  const hides = !!o.styles && input.some((s) => !s.state);
  const shownFirst = hides ? firstShown(input) : 0;
  const formats = xlsFormats(XF_BOLD + 1, 6, 166);
  const strings: string[] = [];
  const index = new Map<string, number>();
  let total = 0;
  const shared = (s: string) => {
    total++;
    let i = index.get(s);
    if (i === undefined) {
      i = strings.length;
      strings.push(s);
      index.set(s, i);
    }
    return i;
  };
  // The sheets that formulas and names refer to, in the order of their numbers in the file.
  const linked: number[] = [];
  const place = (sheet: number) => (linked.includes(sheet) ? linked.indexOf(sheet) : linked.push(sheet) - 1);
  const byName = new Map(sheets.map((s, i) => [s.name.toLowerCase(), i]));
  sheets.forEach((s, i) => byName.has(s.from.name.toLowerCase()) || byName.set(s.from.name.toLowerCase(), i));
  const placeOf = (name: string) => {
    const i = byName.get(name.toLowerCase());
    return i === undefined ? null : place(i);
  };
  const named = nameRecords(o.names ?? [], placeOf);
  const drawings = new XlsDrawings();
  // Sheet substreams first, to collect the shared strings.
  const drafts = sheets.map((sheet, si) => {
    const b = new Out();
    b.record(0x0809, fields([["u16", 0x0600], ["u16", 0x0010], ["u16", 0x0dbb], ["u16", 0x07cc], ["u32", 0], ["u32", 6]]));
    const { styles = [], widths = [], heights = [], merges = [], hiddenRows = [], hiddenCols = [], freeze, conditional = [], validations = [], filter, page, outline: groups, protection } = o.styles ? sheet.from : ({} as Partial<Sheet>);
    const width = Math.min(XLS_MAX_COLS, styles.reduce((w, r) => Math.max(w, r.length), sheet.rows.reduce((w, r) => Math.max(w, r.length), 0)));
    const length = Math.min(XLS_MAX_ROWS, Math.max(sheet.rows.length, styles.length));
    const [noRows, noCols] = [new Set(hiddenRows), new Set(hiddenCols)];
    const outline = tidyOutline(groups, XLS_MAX_ROWS, XLS_MAX_COLS);
    const [rowLevels, colLevels] = [outline?.rows ?? [], outline?.cols ?? []];
    const [closedRows, closedCols] = [closedAt(outline, "row", noRows), closedAt(outline, "col", noCols)];
    const settings = page ? pageRecords(page, (s) => xlString(s, 2)) : [];
    if (outline) {
      const deep = (levels: number[]) => (levels.length ? levels.reduce((a, v) => Math.max(a, v), 0) + 1 : 0);
      const [down, across] = [deep(rowLevels), deep(colLevels)];
      const flags = 0x0401 | (outline.above ? 0 : 0x40) | (outline.left ? 0 : 0x80) | (page?.fit ? 0x100 : 0);
      const at = settings.findIndex(([type]) => type !== 0x2b && type !== 0x82);
      // The room for the marks, then which side of a group its line is on.
      settings.splice(at < 0 ? settings.length : at, page?.fit ? 1 : 0, [0x80, pack([2, down ? down * 12 + 5 : 0], [2, across ? across * 12 + 5 : 0], [2, down], [2, across])], [0x81, pack([2, flags])]);
    }
    for (const [type, body] of settings) b.record(type, body);
    const guard = protection && xlsProtection(protection);
    if (guard) {
      b.record(0x0012, pack([2, 1]));
      if (!(guard.bits & 2)) b.record(0x00dd, pack([2, 1]));
      if (!(guard.bits & 1)) b.record(0x0063, pack([2, 1]));
      if (guard.hash) b.record(0x0013, pack([2, guard.hash]));
    }
    for (let c = 0; c < Math.min(XLS_MAX_COLS, Math.max(widths.length, (hiddenCols.at(-1) ?? -1) + 1, colLevels.length ? colLevels.length + 1 : 0)); c++)
      if (widths[c] || noCols.has(c) || colLevels[c] || closedCols.has(c)) b.record(0x007d, pack([2, c], [2, c], [2, Math.round((widths[c] || 8.43) * 256)], [2, 15], [2, (noCols.has(c) ? 1 : 0) | ((colLevels[c] ?? 0) << 8) | (closedCols.has(c) ? 0x1000 : 0)], [2, 0]));
    for (const [type, body] of filterRecords(filter && fixedFilter(filter, sheet.rows))) b.record(type, body);
    b.record(0x0200, fields([["u32", 0], ["u32", length], ["u16", 0], ["u16", width], ["u16", 0]]));
    const lines = Math.min(XLS_MAX_ROWS, Math.max(length, heights.length, (hiddenRows.at(-1) ?? -1) + 1, rowLevels.length ? rowLevels.length + 1 : 0));
    const links: Uint8Array[] = [];
    for (let r = 0; r < lines; r++) {
      // Each row with cells, a height of its own, or hidden has its record before the cells of its block of 32 rows. Excel writes
      // them for all rows with cells, and some readers (macOS) show a row without one empty when others have theirs.
      if (r % 32 === 0)
        for (let i = r; i < Math.min(lines, r + 32); i++)
          if (heights[i] || noRows.has(i) || rowLevels[i] || closedRows.has(i) || sheet.rows[i]?.some((v) => v !== "") || styles[i]?.some(Boolean)) b.record(0x0208, pack([2, i], [2, 0], [2, width], [2, Math.min(8190, Math.round((heights[i] || textHeight(sheet.rows[i], styles[i])) * 20))], [2, 0], [2, 0], [2, 0x0100 | (heights[i] ? 0x40 : 0) | (noRows.has(i) ? 0x20 : 0) | (rowLevels[i] ?? 0) | (closedRows.has(i) ? 0x10 : 0)], [2, 15]));
      const row = sheet.rows[r] ?? [];
      const looks = styles[r] ?? [];
      for (let c = 0; c < Math.min(XLS_MAX_COLS, Math.max(row.length, looks.length)); c++) {
        const raw = row[c] ?? "";
        const link = tidyLink(looks[c]?.link);
        if (link) links.push(linkRecord(r, c, link));
        const look = linkLook(looks[c]);
        /** The cell format for the look, or the plain one. */
        const xf = (plain: number, format = 0) => (look ? (formats.add(look, format) ?? plain) : plain);
        const value = raw.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "").slice(0, MAX_TEXT);
        const head = o.header && r === 0;
        const typed = o.types && !head;
        const f = typed ? o.formula?.(si, r, c) : null;
        const tokens = f ? xlsTokens(f.node, placeOf, f.array, undefined, named.number) : null;
        const n = typed ? asNumber(value) : null;
        const date = n === null && typed ? isoToSerial(value) : null;
        if (tokens) {
          const code = xlsErrorCode(value);
          const bool = value === "TRUE" || value === "FALSE";
          const number = n ?? date?.serial;
          const special = (kind: number, v = 0) => Uint8Array.from([kind, 0, v, 0, 0, 0, 0xff, 0xff]);
          // Errors only this editor has are kept as #VALUE! until the formula is worked out again.
          const own = value === "#CIRC!" || value === "#ERROR!";
          const text = number === undefined && !bool && code === undefined && !own && value !== "" ? value.slice(0, 4000) : null;
          const result = number !== undefined ? fields([["f64", number]]) : bool ? special(1, value === "TRUE" ? 1 : 0) : code !== undefined || own ? special(2, code ?? 0x0f) : special(text === null ? 3 : 0);
          const format = date ? xf(XF_DATE[date.style], { 2: 164, 3: 165, 4: 46 }[date.style]) : xf(15);
          // Worked out again when the file is opened; an array formula stands in a record of its own.
          const exp = Uint8Array.from([0x01, r & 0xff, r >> 8, c, 0]);
          const body = f!.array ? [["u16", exp.length] as ["u16", number], exp] : [["u16", tokens.rgce.length] as ["u16", number], tokens.rgce, tokens.extra];
          b.record(0x0006, fields([["u16", r], ["u16", c], ["u16", format], result, ["u16", 0x02], ["u32", 0], ...body]));
          if (f!.array) b.record(0x0221, fields([["u16", r], ["u16", r], ["u8", c], ["u8", c], ["u16", 0x02], ["u32", 0], ["u16", tokens.rgce.length], tokens.rgce, tokens.extra]));
          if (text !== null) b.record(0x0207, xlString(text, 2));
          continue;
        }
        if (value === "") {
          if (look) b.record(0x0201, fields([["u16", r], ["u16", c], ["u16", xf(15)]]));
          continue;
        }
        if (n !== null) b.record(0x0203, fields([["u16", r], ["u16", c], ["u16", xf(15)], ["f64", n]]));
        else if (date) b.record(0x0203, fields([["u16", r], ["u16", c], ["u16", xf(XF_DATE[date.style], { 2: 164, 3: 165, 4: 46 }[date.style])], ["f64", date.serial]]));
        else if (typed && (value === "TRUE" || value === "FALSE")) b.record(0x0205, fields([["u16", r], ["u16", c], ["u16", xf(15)], ["u8", value === "TRUE" ? 1 : 0], ["u8", 0]]));
        else b.record(0x00fd, fields([["u16", r], ["u16", c], ["u16", head ? XF_BOLD : xf(15)], ["u32", shared(value)]]));
      }
    }
    for (const [type, body] of drawings.sheet(styles, filter && xlsFilterRange(filter) ? { range: xlsFilterRange(filter)!, active: filter.columns.map((c) => c.col) } : undefined)) b.record(type, body);
    const panes = freeze ?? (o.header && sheet.rows.length > 1 ? { rows: 1, cols: 0 } : null);
    const frozen = !!panes;
    b.record(0x023e, fields([["u16", (si === shownFirst ? 0x0600 : 0) | 0x00b6 | (frozen ? 0x0108 : 0)], ["u16", 0], ["u16", 0], ["u16", 0x40], ["u16", 0], ["u16", 0], ["u16", 0], ["u32", 0]]));
    if (panes) b.record(0x0041, fields([["u16", panes.cols], ["u16", panes.rows], ["u16", panes.rows], ["u16", panes.cols], ["u8", panes.rows && panes.cols ? 0 : panes.rows ? 2 : 1], ["u8", 0]]));
    const joined = tidyMerges(merges, XLS_MAX_ROWS, XLS_MAX_COLS) ?? [];
    for (let i = 0; i < joined.length; i += 1000) {
      const part = joined.slice(i, i + 1000);
      b.record(0x00e5, pack([2, part.length], ...part.flatMap((m): [2, number][] => [[2, m.top], [2, m.bottom], [2, m.left], [2, m.right]])));
    }
    for (const c of ruleColors(conditional)) formats.use(c);
    const tab = o.styles ? sheet.from.tabColor : undefined;
    if (tab) formats.use(tab);
    // The colours' numbers are known only once every sheet is done.
    return (color: (c: string) => number) => {
      for (const [type, body] of conditionalRecords(conditional, color)) b.record(type, body);
      for (const l of links) b.record(0x01b8, l);
      for (const [type, body] of validationRecords(validations, sheet.from.name, named.number)) b.record(type, body);
      if (tab) b.record(0x0862, pack([2, 0x0862], new Uint8Array(10), [4, 20], [4, color(tab)]));
      if (guard) b.record(0x0867, pack([2, 0x0867], new Uint8Array(10), [2, 2], [1, 1], [4, 0xffffffff], [4, guard.bits]));
      b.record(0x000a, new Uint8Array(0));
      return b.bytes();
    };
  });

  const g = new Out();
  g.record(0x0809, fields([["u16", 0x0600], ["u16", 0x0005], ["u16", 0x0dbb], ["u16", 0x07cc], ["u32", 0], ["u32", 6]]));
  g.record(0x0042, fields([["u16", 1200]]));
  g.record(0x003d, fields([["u16", 0], ["u16", 0], ["u16", 0x3a5c], ["u16", 0x23be], ["u16", 0x0038], ["u16", shownFirst], ["u16", 0], ["u16", 1], ["u16", 0x0258]]));
  g.record(0x0022, fields([["u16", 0]]));
  const font = (bold: boolean) => fields([["u16", 200], ["u16", 0], ["u16", 0x7fff], ["u16", bold ? 700 : 400], ["u16", 0], ["u8", 0], ["u8", 0], ["u8", 0], ["u8", 0], xlString("Arial", 1)]);
  // Font index 4 doesn't exist in BIFF, so the fifth FONT record is index 5 (bold).
  for (let i = 0; i < 4; i++) g.record(0x0031, font(false));
  g.record(0x0031, font(true));
  const extra = formats.records();
  const bodies = drafts.map((finish) => finish(extra.color));
  for (const f of extra.fonts) g.record(0x0031, f);
  // Elapsed times use the built-in format 46 ("[h]:mm:ss"), which every reader knows.
  const FORMATS: [number, string][] = [[164, "yyyy\\-mm\\-dd"], [165, "yyyy\\-mm\\-dd\\ hh:mm:ss"]];
  for (const [id, code] of FORMATS) g.record(0x041e, fields([["u16", id], xlString(code, 2)]));
  for (const f of extra.formats) g.record(0x041e, f);
  g.record(0x00e0, XF_STYLE(0, 0x00));
  for (let i = 1; i < 15; i++) g.record(0x00e0, XF_STYLE(0, 0xf4));
  g.record(0x00e0, XF_CELL(0, 0, 0x00));
  g.record(0x00e0, XF_CELL(0, 164, 0x04));
  g.record(0x00e0, XF_CELL(0, 165, 0x04));
  g.record(0x00e0, XF_CELL(0, 46, 0x04));
  g.record(0x00e0, XF_CELL(5, 0, 0x08));
  for (const x of extra.cells) g.record(0x00e0, x);
  g.record(0x0293, fields([["u16", 0x8000], ["u8", 0], ["u8", 0xff]]));
  if (extra.palette) g.record(0x0092, extra.palette);
  // BOUNDSHEET records point at the sheet substreams; their offsets are known once the globals are laid out.
  const boundAt: number[] = [];
  for (const s of sheets) {
    boundAt.push(g.length + 4);
    g.record(0x0085, fields([["u32", 0], ["u8", hides && s.from.state ? (s.from.state === "hidden" ? 1 : 2) : 0], ["u8", 0], xlString(s.name, 1)]));
  }
  const printNames = o.styles ? [...printNameRecords(sheets.map((s) => s.from.page), place), ...filterNameRecords(sheets.map((s) => xlsFilterRange(s.from.filter)), place)] : [];
  for (const [type, body] of [...linkRecords(sheets.length, linked), ...named.records, ...printNames]) g.record(type, body);
  // Split like any long record, the later parts as CONTINUE.
  const drawn = drawings.group() ?? new Uint8Array();
  for (let i = 0; i < drawn.length; i += 8224) g.record(i ? 0x003c : 0x00eb, drawn.subarray(i, i + 8224));
  writeSst(g, strings, total);
  g.record(0x000a, new Uint8Array(0));
  const globals = g.bytes();
  const gv = view(globals);
  let at = globals.length;
  bodies.forEach((b, i) => {
    gv.setUint32(boundAt[i]!, at, true);
    at += b.length;
  });
  const stream = new Uint8Array(at);
  stream.set(globals, 0);
  let p = globals.length;
  for (const b of bodies) {
    stream.set(b, p);
    p += b.length;
  }
  return writeCfb([{ name: "Workbook", data: stream }]);
}

/** SST with CONTINUE records (strings split between records restart with an option byte), then EXTSST. */
function writeSst(g: Out, strings: string[], total: number) {
  const records: Uint8Array[] = [];
  let cur: number[] = [];
  const header = fields([["u32", total], ["u32", strings.length]]);
  cur.push(...header);
  const buckets: { ib: number; cb: number }[] = [];
  const sstStart = g.length;
  const offsetOf = (recordIndex: number, inRecord: number) => {
    let off = sstStart;
    for (let i = 0; i < recordIndex; i++) off += 4 + records[i]!.length;
    return off + 4 + inRecord;
  };
  const flush = () => {
    records.push(Uint8Array.from(cur));
    cur = [];
  };
  strings.forEach((s, i) => {
    const high = !compressible(s);
    const unit = high ? 2 : 1;
    // A string header plus its first character never splits.
    if (cur.length + 3 + unit > MAX_RECORD) flush();
    if (i % 8 === 0) buckets.push({ ib: offsetOf(records.length, cur.length), cb: 4 + cur.length });
    cur.push(s.length & 0xff, s.length >> 8, high ? 1 : 0);
    const body = chars(s, high);
    let k = 0;
    while (k < body.length) {
      const room = Math.floor((MAX_RECORD - cur.length) / unit) * unit;
      if (room <= 0) {
        flush();
        cur.push(high ? 1 : 0);
        continue;
      }
      const take = Math.min(room, body.length - k);
      for (let j = 0; j < take; j++) cur.push(body[k + j]!);
      k += take;
    }
  });
  flush();
  records.forEach((r, i) => g.record(i === 0 ? 0x00fc : 0x003c, r));
  g.record(0x00ff, fields([["u16", 8], ...buckets.flatMap((b) => [["u32", b.ib], ["u16", b.cb], ["u16", 0]] as ["u32" | "u16", number][])]));
}
