/**
 * Cell formatting kept by the spreadsheet readers, writers and editor (unit-tested): text size and
 * font, bold, italic, underline, strikethrough, text colour, fill, horizontal and vertical alignment, indent, wrapped and rotated text,
 * number format and borders, and the link a cell opens.
 * Colours are six uppercase hex digits ("C00000"); a missing key means the default (automatic
 * colour, no fill, alignment by the value's type, no border).
 */
import { EDGES, tidyBorder } from "./cell-border";
import { tidyRotation, type Rotation } from "./rotation";
import { tidyFont } from "./text-font";
import { tidySize } from "./text-size";

/** The largest text size Excel accepts, in points. */
export const MAX_TEXT_SIZE = 409;

/** The largest indent Excel accepts, in steps. */
export const MAX_INDENT = 250;
/** One step of indent on screen and on paper, in pixels: three spaces of Excel's default font, about. */
export const INDENT_PX = 9;
/** The room a cell's indent takes, in pixels. */
export const indentPx = (st: CellStyle | undefined) => (st?.indent ?? 0) * INDENT_PX;

export interface CellStyle {
  bold?: true;
  italic?: true;
  underline?: true;
  strike?: true;
  color?: string;
  fill?: string;
  align?: "left" | "center" | "right";
  /** Steps of space between the text and the edge it is aligned to; only with left and right alignment. */
  indent?: number;
  /** Vertical alignment; none for the bottom, as in Excel. */
  valign?: "top" | "middle";
  /** Text wrapped onto lines within the cell's width. */
  wrap?: true;
  /** Rotated text (see rotation.ts). */
  rotate?: Rotation;
  /** An Excel number format code ("#,##0.00", "0%"); none for General. See num-format.ts. */
  numFmt?: string;
  /** Each edge's line: an Excel line style with an optional colour ("thin", "medium 1F4E79"). See cell-border.ts. */
  borderTop?: string;
  borderBottom?: string;
  borderLeft?: string;
  borderRight?: string;
  /** Text size in points, in half-point steps (up to MAX_TEXT_SIZE); none for the file's default size. */
  size?: number;
  /** A font family name ("Arial"); none for the file's default font. */
  font?: string;
  /**
   * The link the cell opens: a web address (http or https), a mail address ("mailto:…") or a place in the
   * workbook ("#Sheet2!A1"). Not part of the cell's look: writers draw links as Excel does (see linkLook).
   */
  link?: string;
  /** Can be changed while the sheet is protected, and its formula isn't shown then (see protection.ts). */
  unlocked?: true;
  hideFormula?: true;
  /** A note about the cell (Excel's notes and comments, ODF's annotations), as text. Not part of its look. */
  note?: string;
}
/** Styles of a sheet's cells by row and column; rows may be shorter (or missing) where cells have none. */
export type StyleGrid = (CellStyle | undefined)[][];

const KEYS = ["bold", "italic", "underline", "strike", "color", "fill", "align", "numFmt", ...EDGES, "valign", "wrap", "size", "font", "link", "note", "indent", "rotate", "unlocked", "hideFormula"] as const;

/** The colour Excel gives links (its Hyperlink cell style); files are written with it, underlined, for links without a colour. */
export const LINK_COLOR = "0563C1";
/** The longest link kept. */
const MAX_LINK = 2048;

/** A link a cell can open (see CellStyle.link), web addresses normalised; undefined for anything else. */
export function tidyLink(link: string | undefined): string | undefined {
  const t = link?.trim();
  if (!t || t.length > MAX_LINK || /\p{Cc}/u.test(t)) return undefined;
  if (t.startsWith("#")) return t.length > 1 ? t : undefined;
  if (/^mailto:/i.test(t)) return t.length > 7 ? `mailto:${t.slice(7)}` : undefined;
  if (!/^https?:\/\//i.test(t)) return undefined;
  try {
    const url = new URL(t);
    return url.hostname ? url.href : undefined;
  } catch {
    return undefined;
  }
}

/** The link typed into the editor: a web address with or without https://, a mail address, or "#" and a place in the workbook. */
export function linkFromInput(text: string): string | undefined {
  const t = text.trim();
  if (!t) return undefined;
  if (t.startsWith("#") || /^[a-z][a-z0-9+.-]*:/i.test(t)) return tidyLink(t);
  if (/^[^\s@/]+@[^\s@/]+\.[^\s@/]+$/.test(t)) return tidyLink(`mailto:${t}`);
  if (/^[^\s/@]+\.[^\s@]+$/.test(t)) return tidyLink(`https://${t}`);
  return undefined;
}

/** The longest note kept. */
export const MAX_NOTE = 10_000;
/** A note's text without control characters and empty lines at its ends; undefined when nothing is left. */
export const tidyNote = (note: string | undefined): string | undefined =>
  note
    ?.replace(/\r\n?/g, "\n")
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, "")
    .trim()
    .slice(0, MAX_NOTE) || undefined;

/** The styles with notes read from a file put on their cells. */
export function withNotes(styles: StyleGrid | undefined, notes: { row: number; col: number; note: string }[]): StyleGrid | undefined {
  if (!notes.length) return styles;
  const grid = (styles ?? []).map((line) => line.slice());
  for (const { row, col, note } of notes) {
    const text = tidyNote(note);
    if (!text) continue;
    while (grid.length <= row) grid.push([]);
    const line = grid[row]!;
    while (line.length <= col) line.push(undefined);
    line[col] = { ...line[col], note: text };
  }
  return tidyStyles(grid);
}

/** The style as a cell's look alone: without its link and note. */
export function dropLink(st: CellStyle | undefined): CellStyle | undefined {
  if (!st?.link && !st?.note) return st;
  const out: CellStyle = { ...st };
  delete out.link;
  delete out.note;
  return Object.keys(out).length ? out : undefined;
}

/** The look a linked cell is written with: without the link, blue and underlined unless it has its own colour. */
export function linkLook(st: CellStyle | undefined): CellStyle | undefined {
  const plain = dropLink(st);
  if (!st?.link) return plain;
  if (!tidyLink(st.link)) return plain;
  const out = plain ?? {};
  return out.color ? out : { ...out, color: LINK_COLOR, underline: true };
}

/** A cell's style with a link read from a file, without the blue underline files draw links with. */
export function withLink(st: CellStyle | undefined, link: string): CellStyle {
  const out: CellStyle = { ...st, link };
  if (out.underline && (out.color === LINK_COLOR || out.color === "0000FF")) {
    delete out.color;
    delete out.underline;
  }
  return out;
}

/** The style without unset keys, or undefined when nothing is set. */
export function tidyStyle(s: CellStyle | undefined): CellStyle | undefined {
  if (!s) return undefined;
  const out: CellStyle = {};
  if (s.bold) out.bold = true;
  if (s.italic) out.italic = true;
  if (s.underline) out.underline = true;
  if (s.strike) out.strike = true;
  if (s.color) out.color = s.color;
  if (s.fill) out.fill = s.fill;
  if (s.align) out.align = s.align;
  const indent = s.align === "left" || s.align === "right" ? Math.min(MAX_INDENT, Math.round(s.indent ?? 0)) : 0;
  if (indent > 0) out.indent = indent;
  if (s.valign === "top" || s.valign === "middle") out.valign = s.valign;
  if (s.wrap) out.wrap = true;
  if (s.unlocked) out.unlocked = true;
  if (s.hideFormula) out.hideFormula = true;
  const rotate = tidyRotation(s.rotate);
  if (rotate) out.rotate = rotate;
  if (s.numFmt && !/^general$/i.test(s.numFmt)) out.numFmt = s.numFmt;
  for (const e of EDGES) {
    const line = tidyBorder(s[e]);
    if (line) out[e] = line;
  }
  const size = tidySize(s.size);
  if (size !== undefined && size <= MAX_TEXT_SIZE) out.size = size;
  const font = tidyFont(s.font);
  if (font) out.font = font;
  const link = tidyLink(s.link);
  if (link) out.link = link;
  const note = tidyNote(s.note);
  if (note) out.note = note;
  return Object.keys(out).length ? out : undefined;
}

/** A string that is the same for equal styles ("" for none). */
export function styleKey(s: CellStyle | undefined): string {
  return s ? KEYS.map((k) => s[k] ?? "").join("|").replace(/^\|+$/, "") : "";
}

/** The grid with empty cells at the ends of rows and empty rows at the end removed; undefined if no cell has a style. */
export function tidyStyles(grid: StyleGrid | undefined): StyleGrid | undefined {
  if (!grid) return undefined;
  const out = grid.map((row) => {
    let end = row.length;
    while (end > 0 && !row[end - 1]) end--;
    return end === row.length ? row : row.slice(0, end);
  });
  while (out.length && !out[out.length - 1]!.length) out.pop();
  return out.length ? out : undefined;
}

/* ---------- colours in OOXML files ---------- */

/** The legacy palette that `indexed` colours refer to (64 and 65 are the automatic colours). */
export const INDEXED_COLORS = [
  "000000", "FFFFFF", "FF0000", "00FF00", "0000FF", "FFFF00", "FF00FF", "00FFFF",
  "000000", "FFFFFF", "FF0000", "00FF00", "0000FF", "FFFF00", "FF00FF", "00FFFF",
  "800000", "008000", "000080", "808000", "800080", "008080", "C0C0C0", "808080",
  "9999FF", "993366", "FFFFCC", "CCFFFF", "660066", "FF8080", "0066CC", "CCCCFF",
  "000080", "FF00FF", "FFFF00", "00FFFF", "800080", "800000", "008080", "0000FF",
  "00CCFF", "CCFFFF", "CCFFCC", "FFFF99", "99CCFF", "FF99CC", "CC99FF", "FFCC99",
  "3366FF", "33CCCC", "99CC00", "FFCC00", "FF9900", "FF6600", "666699", "969696",
  "003366", "339966", "003300", "333300", "993300", "993366", "333399", "333333",
];

/** A colour made lighter (tint > 0) or darker (tint < 0) in HSL lightness, as OOXML's tint attribute does. */
export function applyTint(hex: string, tint: number): string {
  if (!tint) return hex;
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255) as [number, number, number];
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  let l = (max + min) / 2;
  const d = max - min;
  const s = d === 0 ? 0 : d / (1 - Math.abs(2 * l - 1));
  let h = 0;
  if (d) h = max === r ? ((g - b) / d + 6) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  l = tint < 0 ? l * (1 + tint) : l * (1 - tint) + tint;
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs((h % 2) - 1));
  const m = l - c / 2;
  const [r1, g1, b1] = h < 1 ? [c, x, 0] : h < 2 ? [x, c, 0] : h < 3 ? [0, c, x] : h < 4 ? [0, x, c] : h < 5 ? [x, 0, c] : [c, 0, x];
  return [r1, g1, b1].map((v) => Math.round(Math.min(1, Math.max(0, v + m)) * 255).toString(16).padStart(2, "0")).join("").toUpperCase();
}

/**
 * The colour an OOXML colour element gives: rgb (ARGB), theme (with the workbook's theme colours,
 * in the order dk1 lt1 dk2 lt2 accent1–6 hlink folHlink) or indexed, then its tint; null for the
 * automatic colour and for colours that can't be told.
 */
export function ooxmlColor(attrs: Record<string, string> | undefined, theme: string[]): string | null {
  if (!attrs || attrs.auto === "1" || attrs.auto === "true") return null;
  let hex: string | null = null;
  const rgb = /^(?:[0-9a-f]{2})?([0-9a-f]{6})$/i.exec(attrs.rgb ?? "");
  if (rgb) hex = rgb[1]!.toUpperCase();
  else if (attrs.theme !== undefined) {
    // Spreadsheets number the first four the other way round: 0 is lt1 (the background), 1 is dk1 (the text).
    const i = Number(attrs.theme);
    hex = theme[i < 4 ? [1, 0, 3, 2][i]! : i] ?? null;
  } else if (attrs.indexed !== undefined) hex = INDEXED_COLORS[Number(attrs.indexed)] ?? null;
  if (!hex) return null;
  const tint = Number(attrs.tint ?? 0);
  return Number.isFinite(tint) && tint ? applyTint(hex, Math.max(-1, Math.min(1, tint))) : hex;
}
