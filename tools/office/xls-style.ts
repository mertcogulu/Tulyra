/**
 * Formatting in Excel 97–2003 files (BIFF8): fonts, colours, fills, borders and alignment of cell
 * formats, links and the text of notes. Own code, from the published format (MS-XLS).
 */
import { fromExcelRotation } from "./rotation";
import { BORDER_STYLES, borderValue } from "./cell-border";
import { INDEXED_COLORS, tidyLink, tidyStyle, type CellStyle } from "./cell-style";
import { tidyFont } from "./text-font";
import { tidySize } from "./text-size";

const u16 = (d: Uint8Array, o: number) => d[o]! | (d[o + 1]! << 8);
const u32 = (d: Uint8Array, o: number) => (u16(d, o) | (u16(d, o + 2) << 16)) >>> 0;
const chars = (d: Uint8Array, o: number, count: number, high: boolean) => {
  let s = "";
  for (let i = 0; i < count && o + i * (high ? 2 : 1) + (high ? 1 : 0) < d.length; i++) s += String.fromCharCode(high ? u16(d, o + i * 2) : d[o + i]!);
  return s;
};

/** The colours a workbook sets in place of the first ones of the usual palette (PALETTE). */
export function readPalette(d: Uint8Array): string[] {
  const out = INDEXED_COLORS.slice();
  for (let i = 0; i < Math.min(56, u16(d, 0)) && 6 + i * 4 <= d.length; i++) out[8 + i] = [0, 1, 2].map((k) => d[2 + i * 4 + k]!.toString(16).padStart(2, "0")).join("").toUpperCase();
  return out;
}

/** The looks of a workbook's cell formats, from its FONT, PALETTE and XF records; `numFmt` gives a format's number format. */
export function xlsLooks(fonts: Uint8Array[], xfs: Uint8Array[], palette: string[], numFmt: (xf: number) => string | undefined): (CellStyle | undefined)[] {
  const color = (icv: number) => (icv < 64 ? palette[icv] : undefined);
  const size = (f: Uint8Array | undefined) => (f && f.length >= 2 ? tidySize(u16(f, 0) / 20) : undefined);
  const family = (f: Uint8Array | undefined) => (f && f.length >= 16 ? tidyFont(chars(f, 16, f[14]!, (f[15]! & 1) !== 0)) : undefined);
  // Sizes and fonts count only where they differ from the workbook's own font, the first one.
  const [baseSize, baseFont] = [size(fonts[0]), family(fonts[0])];
  const looks = fonts.map((f): CellStyle => {
    if (f.length < 14) return {};
    const ink = color(u16(f, 4));
    return {
      bold: u16(f, 6) >= 600 || undefined,
      italic: (f[2]! & 0x02) !== 0 || undefined,
      strike: (f[2]! & 0x08) !== 0 || undefined,
      underline: f[10] !== 0 || undefined,
      // Black is the automatic colour.
      color: ink !== "000000" ? ink : undefined,
      size: size(f) !== baseSize ? size(f) : undefined,
      font: family(f) !== baseFont ? family(f) : undefined,
    };
  });
  return xfs.map((x, i) => {
    if (x.length < 20) return tidyStyle({ numFmt: numFmt(i) });
    // There is no font number 4.
    const font = u16(x, 0);
    const line = (style: number, icv: number) => (style >= 1 && style <= 13 ? borderValue(LINES[style - 1]!, color(icv)) : undefined);
    const [a, b, c] = [u32(x, 10), u32(x, 14), u16(x, 18)];
    const across = x[6]! & 7;
    const down = (x[6]! >> 4) & 7;
    return tidyStyle({
      ...looks[font > 4 ? font - 1 : font],
      align: across === 1 ? "left" : across === 3 ? "right" : across === 2 || across === 6 ? "center" : undefined,
      indent: x[8]! & 15,
      rotate: fromExcelRotation(x[7]!),
      unlocked: !(x[4]! & 1) || undefined,
      hideFormula: (x[4]! & 2) !== 0 || undefined,
      valign: down === 0 ? "top" : down === 1 ? "middle" : undefined,
      wrap: (x[6]! & 8) !== 0 || undefined,
      fill: b >>> 26 === 1 ? color(c & 0x7f) : undefined,
      borderLeft: line(a & 15, (a >>> 16) & 0x7f),
      borderRight: line((a >>> 4) & 15, (a >>> 23) & 0x7f),
      borderTop: line((a >>> 8) & 15, b & 0x7f),
      borderBottom: line((a >>> 12) & 15, (b >>> 7) & 0x7f),
      numFmt: numFmt(i),
    });
  });
}
/** Line styles by their number in the file, from 1. */
export const LINES = (["thin", "medium", "dashed", "dotted", "thick", "double", "hair", "mediumDashed", "dashDot", "mediumDashDot", "dashDotDot", "mediumDashDotDot", "slantDashDot"] as const) satisfies readonly (typeof BORDER_STYLES)[number][];

/** The web or mail address, or the place in the workbook, that a HLINK record's cells open; undefined for files and damaged records. */
export function readLink(d: Uint8Array): string | undefined {
  if (d.length < 32) return undefined;
  const flags = u32(d, 28);
  let p = 32;
  /** Text with its length in characters, a closing zero included. */
  const text = () => {
    if (p + 4 > d.length) return "";
    const n = u32(d, p);
    p += 4;
    if (n * 2 > d.length - p) {
      p = d.length;
      return "";
    }
    const s = chars(d, p, n, true).replace(/\0[\s\S]*$/, "");
    p += n * 2;
    return s;
  };
  if (flags & 0x10) text();
  if (flags & 0x80) text();
  let address = "";
  if (flags & 0x01) {
    if (flags & 0x100) address = text();
    else {
      // Only web addresses: the class of the object says so.
      const web = [0xe0, 0xc9, 0xea, 0x79, 0xf9, 0xba, 0xce, 0x11, 0x8c, 0x82, 0x00, 0xaa, 0x00, 0x4b, 0xa9, 0x0b].every((b, i) => d[p + i] === b);
      if (!web || p + 20 > d.length) return undefined;
      const size = u32(d, p + 16);
      p += 20;
      if (size > d.length - p) return undefined;
      address = chars(d, p, size >> 1, true).replace(/\0[\s\S]*$/, "");
      p += size;
    }
    if (!address) return undefined;
  }
  const place = flags & 0x08 ? text() : "";
  return tidyLink(address + (place ? `#${place}` : ""));
}

/** Collects the texts of notes: each is in the records after its box, and a NOTE record says which cell the box belongs to. */
export class XlsNotes {
  private readonly texts = new Map<number, string>();
  private readonly cells: { row: number; col: number; box: number }[] = [];
  private box: number | null = null;
  private left = 0;

  /** Takes a sheet's next record. */
  add(type: number, d: Uint8Array) {
    if (type === 0x003c) {
      if (this.box === null || this.left <= 0 || !d.length) return;
      const high = (d[0]! & 1) !== 0;
      const count = Math.min(this.left, Math.floor((d.length - 1) / (high ? 2 : 1)));
      this.texts.set(this.box, (this.texts.get(this.box) ?? "") + chars(d, 1, count, high));
      this.left -= count;
      return;
    }
    if (type === 0x005d) this.box = d.length >= 8 && u16(d, 0) === 0x15 && u16(d, 4) === 0x19 ? u16(d, 6) : null;
    else if (type === 0x01b6) this.left = d.length >= 12 ? u16(d, 10) : 0;
    else if (type === 0x001c && d.length >= 8) this.cells.push({ row: u16(d, 0), col: u16(d, 2), box: u16(d, 6) });
    // The text comes right after the box's own records.
    if (type !== 0x01b6) this.left = 0;
  }

  list(): { row: number; col: number; note: string }[] {
    return this.cells.flatMap(({ row, col, box }) => {
      const note = this.texts.get(box);
      return note ? [{ row, col, note }] : [];
    });
  }
}
