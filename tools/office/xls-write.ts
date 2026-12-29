/**
 * Formatting written into Excel 97–2003 files (BIFF8): the fonts, colours, number formats and cell
 * formats of a workbook, and links. Own code, from the published format (MS-XLS).
 */
import { toExcelRotation } from "./rotation";
import { EDGES, parseBorder } from "./cell-border";
import { INDEXED_COLORS, styleKey, type CellStyle } from "./cell-style";
import { BUILTIN_DATE_FORMATS, BUILTIN_FORMATS } from "./num-format";
import { LINES } from "./xls-style";

/** Little-endian numbers, each as [bytes, value], and bytes as they are. */
export function pack(...parts: ([1 | 2 | 4, number] | Uint8Array)[]): Uint8Array {
  const out: number[] = [];
  for (const p of parts) {
    if (p instanceof Uint8Array) for (const b of p) out.push(b);
    else for (let i = 0; i < p[0]; i++) out.push(Math.floor(p[1] / 2 ** (8 * i)) & 0xff);
  }
  return Uint8Array.from(out);
}
const utf16 = (s: string) => pack(...Array.from({ length: s.length }, (_, i): [2, number] => [2, s.charCodeAt(i)]));
/** Text with a count of its characters, two bytes each. */
const text = (s: string, lenBytes: 1 | 2) => pack([lenBytes, s.length], [1, 1], utf16(s));

/** The most cell formats and fonts a file is written with: Excel takes about 4,000 and 512. */
const MAX_FORMATS = 3900;
const MAX_FONTS = 500;
const AUTOMATIC = 64;

const distance = (a: string, b: string) => [0, 2, 4].reduce((n, i) => n + (parseInt(a.slice(i, i + 2), 16) - parseInt(b.slice(i, i + 2), 16)) ** 2, 0);

/** Numbers for up to 56 colours: the usual palette, with the colours it lacks in place of ones that aren't used, and the nearest one past that. */
export function makePalette(colors: Iterable<string>): { palette: string[]; index: (color: string) => number } {
  const palette = INDEXED_COLORS.slice(8);
  const at = new Map<string, number>();
  const missing: string[] = [];
  for (const c of new Set(colors)) {
    const i = palette.indexOf(c);
    if (i >= 0) at.set(c, i);
    else missing.push(c);
  }
  const taken = new Set(at.values());
  // Black and white stay, and the last colours, which few use, go first.
  const free = palette.map((_, i) => i).filter((i) => i > 1 && !taken.has(i));
  for (const c of missing) {
    let i = free.pop();
    if (i !== undefined) palette[i] = c;
    else i = palette.reduce((best, p, k) => (distance(p, c) < distance(palette[best]!, c) ? k : best), 0);
    at.set(c, i);
  }
  return { palette, index: (c) => 8 + (at.get(c) ?? 0) };
}

export interface XlsFormats {
  /** The number of the cell format for a look, with a number format for looks without one; null when there is no room for more. */
  add(look: CellStyle, format: number): number | null;
  /** A colour used outside cells' looks. */
  use(color: string): void;
  /** The records' contents, once every look is added, and the colours' numbers. */
  records(): { color: (c: string) => number; fonts: Uint8Array[]; formats: Uint8Array[]; cells: Uint8Array[]; palette: Uint8Array | null };
}

/** `firstCell` and `firstFont`: the numbers of the first cell format and font made here; `firstCode`: of the first number format. */
export function xlsFormats(firstCell: number, firstFont: number, firstCode: number): XlsFormats {
  const numbers = new Map(Object.entries({ ...BUILTIN_FORMATS, ...BUILTIN_DATE_FORMATS }).map(([id, code]) => [code, Number(id)]));
  const own: [number, string][] = [];
  const made: { look: CellStyle; format: number; font: number }[] = [];
  const places = new Map<string, number>();
  const fonts: CellStyle[] = [];
  const fontAt = new Map<string, number>();
  const colors = new Set<string>();

  const formatOf = (code: string) => {
    let id = numbers.get(code);
    if (id === undefined) {
      id = firstCode + own.length;
      numbers.set(code, id);
      own.push([id, code]);
    }
    return id;
  };
  const fontOf = (look: CellStyle) => {
    const { bold, italic, underline, strike, color, size, font } = look;
    if (!(bold || italic || underline || strike || color || size || font)) return 0;
    const key = JSON.stringify([bold, italic, underline, strike, color, size, font]);
    let i = fontAt.get(key);
    if (i === undefined) {
      if (fonts.length >= MAX_FONTS) return 0;
      i = firstFont + fonts.length;
      fonts.push(look);
      fontAt.set(key, i);
      if (color) colors.add(color);
    }
    return i;
  };

  return {
    add(look, format) {
      const id = look.numFmt ? formatOf(look.numFmt) : format;
      const key = `${id}|${styleKey(look)}`;
      const known = places.get(key);
      if (known !== undefined) return known;
      if (made.length >= MAX_FORMATS) return null;
      for (const c of [look.fill, ...EDGES.map((e) => parseBorder(look[e])?.color)]) if (c) colors.add(c);
      const at = firstCell + made.length;
      made.push({ look, format: id, font: fontOf(look) });
      places.set(key, at);
      return at;
    },
    use(color) {
      colors.add(color);
    },
    records() {
      const { palette, index } = makePalette(colors);
      const changed = palette.some((c, i) => c !== INDEXED_COLORS[8 + i]);
      return {
        color: index,
        fonts: fonts.map((f) =>
          pack([2, (f.size ?? 10) * 20], [2, (f.italic ? 2 : 0) | (f.strike ? 8 : 0)], [2, f.color ? index(f.color) : 0x7fff], [2, f.bold ? 700 : 400], [2, 0], [1, f.underline ? 1 : 0], [1, 0], [1, 0], [1, 0], text((f.font ?? "Arial").slice(0, 31), 1)),
        ),
        formats: own.map(([id, code]) => pack([2, id], text(code.slice(0, 255), 2))),
        cells: made.map(({ look, format, font }) => {
          const [left, right, top, bottom] = (["borderLeft", "borderRight", "borderTop", "borderBottom"] as const).map((e) => {
            const b = parseBorder(look[e]);
            return b ? { line: LINES.indexOf(b.style) + 1, color: b.color ? index(b.color) : AUTOMATIC } : { line: 0, color: 0 };
          }) as [Line, Line, Line, Line];
          const across = look.align ? { left: 1, center: 2, right: 3 }[look.align] : 0;
          const down = look.valign ? { top: 0, middle: 1 }[look.valign] : 2;
          return pack(
            [2, font],
            [2, format],
            [2, (look.unlocked ? 0 : 1) | (look.hideFormula ? 2 : 0)],
            [1, across | (look.wrap ? 8 : 0) | (down << 4)],
            [1, toExcelRotation(look.rotate)],
            // These files hold up to 15 steps.
            [1, Math.min(15, look.indent ?? 0)],
            // Which parts differ from the Normal style: all of them are given here.
            [1, 0xfc],
            [4, left.line + right.line * 2 ** 4 + top.line * 2 ** 8 + bottom.line * 2 ** 12 + left.color * 2 ** 16 + right.color * 2 ** 23],
            [4, top.color + bottom.color * 2 ** 7 + (look.fill ? 2 ** 26 : 0)],
            [2, (look.fill ? index(look.fill) : AUTOMATIC) | (65 << 7)],
          );
        }),
        palette: changed ? pack([2, 56], ...palette.map((c): [4, number] => [4, parseInt(c.slice(4, 6) + c.slice(2, 4) + c.slice(0, 2), 16)])) : null,
      };
    },
  };
}
type Line = { line: number; color: number };

const LINK = Uint8Array.from([0xd0, 0xc9, 0xea, 0x79, 0xf9, 0xba, 0xce, 0x11, 0x8c, 0x82, 0x00, 0xaa, 0x00, 0x4b, 0xa9, 0x0b]);
const WEB = Uint8Array.from([0xe0, ...LINK.subarray(1)]);

/** A link of one cell (HLINK): a web or mail address, or "#" and a place in the workbook. */
export function linkRecord(row: number, col: number, link: string): Uint8Array {
  const target = utf16((link.startsWith("#") ? link.slice(1) : link) + "\0");
  const head = [[2, row], [2, row], [2, col], [2, col], LINK, [4, 2]] satisfies Parameters<typeof pack>;
  return link.startsWith("#") ? pack(...head, [4, 8], [4, target.length / 2], target) : pack(...head, [4, 3], WEB, [4, target.length], target);
}
