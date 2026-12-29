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

  const xf = (format: number) => rec(0x00e0, w16(0), w16(format), new Array(16).fill(0));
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

