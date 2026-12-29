/** Print settings of sheets in XLS files (BIFF5/8): the page records of a sheet, and the built-in names for its print area and titles. Own code. */
import type { MergedRange } from "./merges";
import { PAPER_IDS, tidySheetPage, type SheetPage } from "./sheet-page";
import type { PaperName } from "./page-setup";

const ROWS = 65_536;
const COLS = 256;
const MAX_AREAS = 100;
const FILTER_NAME = 0x0d;
const AREA_NAME = 6;
const TITLES_NAME = 7;
const u16 = (d: Uint8Array, o: number) => d[o]! | (d[o + 1]! << 8);
const f64 = (d: Uint8Array, o: number) => new DataView(d.buffer, d.byteOffset, d.byteLength).getFloat64(o, true);
const MARGINS = { 0x26: "left", 0x27: "right", 0x28: "top", 0x29: "bottom" } as const;

/** Collects a sheet's page records. */
export class XlsPage {
  private page: SheetPage = {};
  private sides: Partial<Record<"left" | "right" | "top" | "bottom", number>> = {};
  private distance = { header: 0.3, footer: 0.3 };
  private fits = false;
  private pages = { wide: 1, tall: 1 };
  private scale = 100;
  private parts: [string, string][] = [];

  /** `text` reads a header's or footer's text (none for files older than Excel 97). */
  add(type: number, d: Uint8Array, text?: (d: Uint8Array) => string): void {
    if (type === 0x2b && d.length >= 2) {
      if (u16(d, 0) === 1) this.page.gridLines = true;
    } else if (type === 0x81 && d.length >= 2) this.fits = (u16(d, 0) & 0x100) !== 0;
    else if (type in MARGINS && d.length >= 8) this.sides[MARGINS[type as keyof typeof MARGINS]] = f64(d, 0);
    else if ((type === 0x14 || type === 0x15) && d.length > 2 && text) {
      const s = text(d);
      if (s) this.parts.push([type === 0x14 ? "oddHeader" : "oddFooter", s]);
    } else if (type === 0xa1 && d.length >= 32) {
      const flags = u16(d, 10);
      this.pages = { wide: Math.min(u16(d, 6), 32_767), tall: Math.min(u16(d, 8), 32_767) };
      this.distance = { header: f64(d, 16), footer: f64(d, 24) };
      // Without a printer's settings the paper, scale and orientation mean nothing.
      if (flags & 0x04) return;
      const paper = (Object.keys(PAPER_IDS) as PaperName[]).find((k) => PAPER_IDS[k] === u16(d, 0));
      if (paper) this.page.paper = paper;
      this.scale = u16(d, 2);
      if (!(flags & 0x40)) this.page.landscape = !(flags & 0x02);
    }
  }

  list(names: Pick<SheetPage, "areas" | "titleRows" | "titleCols"> | undefined): SheetPage | undefined {
    const page: SheetPage = { ...this.page, ...names };
    const { left, right, top, bottom } = this.sides;
    if (left !== undefined && right !== undefined && top !== undefined && bottom !== undefined) {
      const margins = { left, right, top, bottom, ...this.distance };
      if (Object.values(margins).every((n) => n >= 0 && n <= 10)) page.margins = margins;
    }
    if (this.fits) page.fit = this.pages;
    else if (this.scale >= 10 && this.scale <= 400 && this.scale !== 100) page.scale = this.scale;
    if (this.parts.length) page.running = { attrs: {}, parts: this.parts };
    return tidySheetPage(page);
  }
}

/** The cells a built-in name's formula lists; null when it holds anything else. */
function areasOf(d: Uint8Array): MergedRange[] | null {
  const out: MergedRange[] = [];
  for (let p = 0; p < d.length; ) {
    const token = d[p]!;
    const kind = token >= 0x20 ? (token & 0x1f) | 0x20 : token;
    if (kind === 0x3b && p + 11 <= d.length) {
      out.push({ top: u16(d, p + 3), bottom: u16(d, p + 5), left: u16(d, p + 7) & 0xff, right: u16(d, p + 9) & 0xff });
      p += 11;
    } else if (kind === 0x3a && p + 7 <= d.length) {
      const [row, col] = [u16(d, p + 3), u16(d, p + 5) & 0xff];
      out.push({ top: row, bottom: row, left: col, right: col });
      p += 7;
    } else if (kind === 0x29) p += 3;
    else if (kind === 0x26) p += 7;
    else if (kind === 0x10 || kind === 0x15) p++;
    else return null;
    if (out.length > MAX_AREAS) return null;
  }
  return out.every((m) => m.top <= m.bottom && m.left <= m.right) ? out : null;
}

/** A name record that says which cells a sheet's filter is for, with the sheet's place from 0. */
export function readFilterName(d: Uint8Array): { sheet: number; range: MergedRange } | null {
  if (d.length < 16 || !(u16(d, 0) & 0x20) || d[3] !== 1 || !u16(d, 8) || d[15] !== FILTER_NAME) return null;
  const from = 16 + (d[14]! & 1);
  const areas = areasOf(d.subarray(from, from + u16(d, 4)));
  return areas?.length === 1 ? { sheet: u16(d, 8) - 1, range: areas[0]! } : null;
}

/** The hidden records naming the tables of sheets' filters. */
export function filterNameRecords(ranges: (MergedRange | undefined)[], place: (sheet: number) => number): [number, Uint8Array][] {
  return ranges.flatMap((m, sheet): [number, Uint8Array][] => (m ? [[0x18, Uint8Array.from([...words(0x21), 0, 1, ...words(11, 0, sheet + 1), 0, 0, 0, 0, 0, FILTER_NAME, 0x3b, ...words(place(sheet), m.top, m.bottom, m.left, m.right)])]] : []));
}

/** A name record (Excel 97 and later) that says what a sheet prints, with the sheet's place from 0. */
export function readPrintName(d: Uint8Array): { sheet: number; page: Pick<SheetPage, "areas" | "titleRows" | "titleCols"> } | null {
  if (d.length < 16 || !(u16(d, 0) & 0x20) || d[3] !== 1 || !u16(d, 8)) return null;
  const key = d[15]!;
  const from = 16 + (d[14]! & 1);
  const areas = key === AREA_NAME || key === TITLES_NAME ? areasOf(d.subarray(from, from + u16(d, 4))) : null;
  if (!areas?.length) return null;
  const sheet = u16(d, 8) - 1;
  if (key === AREA_NAME) return { sheet, page: { areas } };
  const rows = areas.find((m) => m.left === 0 && m.right === COLS - 1);
  const cols = areas.find((m) => m.top === 0 && m.bottom === ROWS - 1);
  return { sheet, page: { ...(rows ? { titleRows: [rows.top, rows.bottom] } : {}), ...(cols && cols !== rows ? { titleCols: [cols.left, cols.right] } : {}) } };
}

const bytes = (size: number, fill: (v: DataView) => void): Uint8Array => {
  const out = new Uint8Array(size);
  fill(new DataView(out.buffer));
  return out;
};
const words = (...n: number[]) => bytes(n.length * 2, (v) => n.forEach((x, i) => v.setUint16(i * 2, x, true)));

/** A sheet's page records, in the order files have them; `text` writes a header's or footer's text. */
export function pageRecords(p: SheetPage, text: (s: string) => Uint8Array): [number, Uint8Array][] {
  const out: [number, Uint8Array][] = [];
  if (p.gridLines) out.push([0x2b, words(1)], [0x82, words(1)]);
  if (p.fit) out.push([0x81, words(0x05c1)]);
  for (const [type, name] of [[0x14, "oddHeader"], [0x15, "oddFooter"]] as const) {
    const part = p.running?.parts.find(([k]) => k === name)?.[1];
    if (part && part.length <= 255) out.push([type, text(part)]);
  }
  const m = p.margins;
  if (m) for (const [type, side] of Object.entries(MARGINS)) out.push([Number(type), bytes(8, (v) => v.setFloat64(0, m[side], true))]);
  if (m || p.paper || p.landscape !== undefined || p.scale || p.fit)
    out.push([
      0xa1,
      bytes(34, (v) => {
        const flags = p.landscape === undefined ? 0x42 : p.landscape ? 0 : 0x02;
        [p.paper ? PAPER_IDS[p.paper] : 0, p.scale ?? 100, 1, p.fit?.wide ?? 1, p.fit?.tall ?? 1, flags, 600, 600].forEach((n, i) => v.setUint16(i * 2, n, true));
        v.setFloat64(16, m?.header ?? 0.3, true);
        v.setFloat64(24, m?.footer ?? 0.3, true);
        v.setUint16(32, 1, true);
      }),
    ]);
  return out;
}

/** The records naming what sheets print; `place` gives the number by which the file refers to a sheet. */
export function printNameRecords(pages: (SheetPage | undefined)[], place: (sheet: number) => number): [number, Uint8Array][] {
  const names: [number, Uint8Array][] = [];
  pages.forEach((p, sheet) => {
    const inside = (p?.areas ?? []).filter((m) => m.top < ROWS && m.left < COLS).map((m) => ({ ...m, bottom: Math.min(m.bottom, ROWS - 1), right: Math.min(m.right, COLS - 1) }));
    const titles = [
      ...(p?.titleCols && p.titleCols[1] < COLS ? [{ top: 0, bottom: ROWS - 1, left: p.titleCols[0], right: p.titleCols[1] }] : []),
      ...(p?.titleRows && p.titleRows[1] < ROWS ? [{ top: p.titleRows[0], bottom: p.titleRows[1], left: 0, right: COLS - 1 }] : []),
    ];
    for (const [key, areas] of [[AREA_NAME, inside], [TITLES_NAME, titles]] as const) {
      if (!areas.length) continue;
      const list = areas.flatMap((m, i) => [0x3b, ...words(place(sheet), m.top, m.bottom, m.left, m.right), ...(i ? [0x10] : [])]);
      // Several ranges stand behind a token giving their length.
      const tokens = areas.length > 1 ? [0x29, ...words(list.length), ...list] : list;
      names.push([0x18, Uint8Array.from([...words(0x20), 0, 1, ...words(tokens.length, 0, sheet + 1), 0, 0, 0, 0, 0, key, ...tokens])]);
    }
  });
  return names;
}

/** The records that let formulas refer to sheets: this workbook, then its sheets in the order of their numbers. */
export const linkRecords = (sheets: number, used: number[]): [number, Uint8Array][] => (used.length ? [[0x01ae, words(sheets, 0x0401)], [0x17, words(used.length, ...used.flatMap((s) => [0, s, s]))]] : []);
