/** Formula tokens and a small XLS workbook with formulas, written record by record as Excel does. */
import { writeCfb } from "../../tools/office/cfb";

export const w16 = (n: number) => [n & 0xff, (n >> 8) & 0xff];
export const w32 = (n: number) => [...w16(n & 0xffff), ...w16(n >>> 16)];
export const f64 = (n: number) => [...new Uint8Array(new Float64Array([n]).buffer)];
export const codes = (s: string) => [...s].map((c) => c.charCodeAt(0));

/* Tokens as Excel stores them. */
export const REL = 0xc000;
export const ref = (row: number, col: number, flags = REL) => [0x44, ...w16(row), ...w16(col | flags)];
export const area = (r1: number, r2: number, c1: number, c2: number, flags = REL) => [0x25, ...w16(r1), ...w16(r2), ...w16(c1 | flags), ...w16(c2 | flags)];
export const int = (n: number) => [0x1e, ...w16(n)];
export const str = (s: string) => [0x17, s.length, 0, ...codes(s)];
export const func = (id: number) => [0x41, ...w16(id)];
export const funcVar = (count: number, id: number) => [0x42, count, ...w16(id)];
export const name = (n: number) => [0x43, ...w32(n)];

const rec = (type: number, ...parts: number[][]) => {
  const body = parts.flat();
  return [...w16(type), ...w16(body.length), ...body];
};
const bof = (dt: number) => rec(0x0809, w16(0x0600), w16(dt), new Array(12).fill(0));
const formula = (row: number, col: number, xf: number, value: number[], tokens: number[], extra: number[] = [], flags = 0) => rec(0x0006, w16(row), w16(col), w16(xf), value, w16(flags), w32(0), w16(tokens.length), tokens, extra);

  const xf = (format: number) => rec(0x00e0, w16(0), w16(format), w16(1), [0x20], new Array(13).fill(0));
  const num = (row: number, col: number, v: number) => rec(0x0203, w16(row), w16(col), w16(0), f64(v));
  const exp = (row: number, col: number) => [0x01, ...w16(row), ...w16(col)];
  const STRING = [0, 0, 0, 0, 0, 0, 0xff, 0xff];
  const sheet1 = [
    ...bof(0x10),
    ...num(0, 0, 2),
    ...num(1, 0, 3),
    ...num(2, 0, 4),
    // B1:B3 share "=A1*10"; C1 is a text; C2 is an array formula in one cell; C3:C4 one over two.
    ...formula(0, 1, 0, f64(20), exp(0, 1), [], 8),
    ...rec(0x04bc, w16(0), w16(2), [1, 1, 0, 3], w16(9), [0x4c, ...w16(0), ...w16(0xff | REL), ...int(10), 0x05]),
    ...formula(1, 1, 0, f64(30), exp(0, 1), [], 8),
    ...formula(2, 1, 0, f64(40), exp(0, 1), [], 8),
    ...formula(0, 2, 0, STRING, [...ref(0, 0), ...str("x"), 0x08]),
    ...rec(0x0207, w16(2), [0], codes("2x")),
    ...formula(1, 2, 0, f64(18), exp(1, 2)),
    ...rec(0x0221, w16(1), w16(1), [2, 2], w16(0), w32(0), w16(17), [...area(0, 2, 0, 0), ...int(2), 0x05, 0x19, 0x10, 0, 0]),
    ...formula(2, 2, 0, f64(7), exp(2, 2)),
    ...rec(0x0221, w16(2), w16(3), [2, 2], w16(0), w32(0), w16(3), int(7)),
    ...formula(3, 2, 0, f64(7), exp(2, 2)),
    // Dates and percentages keep their formats.
    ...formula(0, 3, 1, f64(45352), [...int(2024), ...int(3), ...int(1), ...func(65)]),
    ...formula(1, 3, 2, f64(0.5), [0x3a, ...w16(0), ...w16(0), ...w16(REL)]),
    ...formula(2, 3, 3, f64(45352), [...int(2024), ...int(3), ...int(1), ...func(65)]),
    ...rec(0x000a),
  ];
  const sheet2 = [...bof(0x10), ...num(0, 0, 0.5), ...rec(0x000a)];
export const xlsFile = () => {
    const custom = rec(0x041e, w16(170), w16(10), [0], codes("yyyy-mm-dd"));
    const globals = [...bof(5), ...custom, ...xf(0), ...xf(14), ...xf(9), ...xf(170), ...rec(0x01ae, w16(2), w16(0x0401)), ...rec(0x0017, w16(1), w16(0), w16(1), w16(1))];
    const bound = (at: number, n: string) => rec(0x0085, w32(at), [0, 0, n.length, 0], codes(n));
    const start = globals.length + bound(0, "One").length + bound(0, "Two").length + 4;
    return writeCfb([{ name: "Workbook", data: Uint8Array.from([...globals, ...bound(start, "One"), ...bound(start + sheet1.length, "Two"), ...rec(0x000a), ...sheet1, ...sheet2]) }]);
  };


const utf16 = (s: string) => codes(s).flatMap(w16);

/** A workbook with one sheet and every kind of formatting the reader keeps. */
export const xlsStyledFile = () => {
  const font = (size: number, flags: number, color: number, weight: number, underline: number, family: string) => rec(0x0031, w16(size * 20), w16(flags), w16(color), w16(weight), w16(0), [underline, 0, 0, 0, family.length, 0], codes(family));
  const xf = (o: { font?: number; format?: number; align?: number; left?: number; right?: number; top?: number; bottom?: number; ink?: number; solid?: boolean; fore?: number }) => {
    const [ink, line] = [o.ink ?? 64, (n = 0) => n];
    const a = line(o.left) | (line(o.right) << 4) | (line(o.top) << 8) | (line(o.bottom) << 12) | (ink << 16) | (ink << 23);
    const b = ink | (ink << 7) | ((o.solid ? 1 : 0) << 26);
    return rec(0x00e0, w16(o.font ?? 0), w16(o.format ?? 0), w16(1), [o.align ?? 0x20, 0, 0, 0], w32(a >>> 0), w32(b >>> 0), w16((o.fore ?? 64) | (65 << 7)));
  };
  const label = (row: number, col: number, x: number, s: string) => rec(0x0204, w16(row), w16(col), w16(x), w16(s.length), [0], codes(s));
  const globals = [
    ...bof(5),
    ...font(10, 0, 0x7fff, 400, 0, "Arial"),
    ...font(10, 0, 0x7fff, 400, 0, "Arial"),
    ...font(10, 0, 0x7fff, 400, 0, "Arial"),
    ...font(10, 0, 0x7fff, 400, 0, "Arial"),
    // Number 5 in cell formats: there is no 4.
    ...font(14, 0x0a, 10, 700, 1, "Georgia"),
    ...rec(0x0092, w16(3), [0, 0, 0, 0, 255, 255, 255, 0, 0x12, 0x34, 0x56, 0]),
    ...xf({}),
    ...xf({ font: 5, align: 0x02 | 0x08 | 0x10, solid: true, fore: 43 }),
    ...xf({ left: 1, right: 6, top: 2, bottom: 13, ink: 10, format: 10 }),
    ...xf({ align: 0x03, solid: true, fore: 42 }),
  ];
  const range = (r1: number, r2: number, c1: number, c2: number) => [...w16(r1), ...w16(r2), ...w16(c1), ...w16(c2)];
  const url = utf16("https://example.com/\0");
  const web = [0xe0, 0xc9, 0xea, 0x79, 0xf9, 0xba, 0xce, 0x11, 0x8c, 0x82, 0, 0xaa, 0, 0x4b, 0xa9, 0x0b];
  const place = utf16("Styled!A1\0");
  const note = "Check this";
  const sheet = [
    ...bof(0x10),
    ...rec(0x0225, w16(0), w16(255)),
    ...rec(0x007d, w16(0), w16(1), w16(20 * 256), w16(0), w16(0), w16(0)),
    ...rec(0x007d, w16(2), w16(2), w16(10 * 256), w16(0), w16(1), w16(0)),
    ...rec(0x0208, w16(0), w16(0), w16(4), w16(30 * 20), w16(0), w16(0), w16(0x40), w16(0)),
    ...rec(0x0208, w16(1), w16(0), w16(4), w16(255), w16(0), w16(0), w16(0x20), w16(0)),
    ...rec(0x0208, w16(3), w16(0), w16(4), w16(255), w16(0), w16(0), w16(0x80), w16(3)),
    ...label(0, 0, 1, "Title"),
    ...rec(0x0201, w16(0), w16(1), w16(1)),
    ...label(1, 0, 0, "Hidden"),
    ...rec(0x0203, w16(2), w16(0), w16(2), f64(0.5)),
    ...rec(0x00be, w16(2), w16(1), w16(2), w16(0), w16(3), w16(3)),
    ...label(3, 0, 0, "Link"),
    ...label(3, 3, 0, "Place"),
    // The note's box, its text over two records, and its cell.
    ...rec(0x005d, w16(0x15), w16(18), w16(0x19), w16(7), new Array(14).fill(0)),
    ...rec(0x01b6, w16(0), w16(0), new Array(6).fill(0), w16(note.length), w16(16), w32(0)),
    ...rec(0x003c, [0], codes(note.slice(0, 6))),
    ...rec(0x003c, [1], utf16(note.slice(6))),
    ...rec(0x003c, new Array(16).fill(0)),
    ...rec(0x001c, w16(2), w16(0), w16(0), w16(7), w16(1), [0, 65]),
    ...rec(0x023e, w16(0x06b6 | 8), new Array(16).fill(0)),
    ...rec(0x0041, w16(1), w16(1), w16(1), w16(1), w16(0)),
    ...rec(0x00e5, w16(1), range(0, 0, 0, 1)),
    ...rec(0x01b8, range(3, 3, 0, 0), new Array(16).fill(0), w32(2), w32(3), web, w32(url.length), url),
    ...rec(0x01b8, range(3, 3, 3, 3), new Array(16).fill(0), w32(2), w32(8), w32(place.length / 2), place),
    // A link to a file on the computer.
    ...rec(0x01b8, range(1, 1, 0, 0), new Array(16).fill(0), w32(2), w32(1), new Array(16).fill(3), w32(0)),
    ...rec(0x000a),
  ];
  const bound = (at: number) => rec(0x0085, w32(at), [0, 0, 6, 0], codes("Styled"));
  return writeCfb([{ name: "Workbook", data: Uint8Array.from([...globals, ...bound(globals.length + bound(0).length + 4), ...rec(0x000a), ...sheet]) }]);
};

/** A workbook whose only sheet has 1 to 6 in A1:A6, and a rule that fills the cells over 4 with red. */
export const xlsRulesFile = () => {
  const range = [...w16(0), ...w16(5), ...w16(0), ...w16(0)];
  const globals = [...bof(5), ...rec(0x00e0, w16(0), w16(0), w16(1), [0x20], new Array(13).fill(0))];
  const bound = (at: number) => rec(0x0085, w32(at), [0, 0, 1, 0], codes("S"));
  const sheet = [
    ...bof(0x10),
    ...[1, 2, 3, 4, 5, 6].flatMap((v, r) => rec(0x0203, w16(r), w16(0), w16(0), f64(v))),
    ...rec(0x01b0, w16(1), w16(2), range, w16(1), range),
    ...rec(0x01b1, [1, 5], w16(3), w16(0), w32((0x1fffff & ~(1 << 18)) | (1 << 29)), w16(0), w32(10 << 23), int(4)),
    ...rec(0x000a),
  ];
  return writeCfb([{ name: "Workbook", data: Uint8Array.from([...globals, ...bound(globals.length + bound(0).length + 4), ...rec(0x000a), ...sheet]) }]);
};
