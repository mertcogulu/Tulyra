import { describe, expect, it } from "vitest";
import { writeCfb } from "../../tools/office/cfb";
import { bookFromSheets, Calculator } from "../../tools/office/sheet/model";
import { Conditional } from "../../tools/office/sheet/conditional";
import { convertSheets } from "../../tools/office/sheet/convert";
import { readXls } from "../../tools/office/xls";
import { readXlsx, writeXlsx } from "../../tools/office/xlsx";
import { codes, f64, func, int, REL, str, w16, w32 } from "./xls-builder";

const ALL = { formulas: true, styles: true, conditional: true };
const zeros = (n: number): number[] => new Array(n).fill(0);
const rec = (type: number, ...parts: number[][]) => {
  const body = parts.flat();
  return [...w16(type), ...w16(body.length), ...body];
};
const bof = (dt: number) => rec(0x0809, w16(0x0600), w16(dt), zeros(12));
/** A workbook whose only sheet has 1 to 6 in A1:A6 and these records. */
function file(...records: number[][]) {
  const globals = [...bof(5), ...rec(0x00e0, w16(0), w16(0), w16(1), [0x20], zeros(13))];
  const bound = (at: number) => rec(0x0085, w32(at), [0, 0, 1, 0], codes("S"));
  const cells = [1, 2, 3, 4, 5, 6].flatMap((v, r) => rec(0x0203, w16(r), w16(0), w16(0), f64(v)));
  const sheet = [...bof(0x10), ...cells, ...records.flat(), ...rec(0x000a)];
  return writeCfb([{ name: "Workbook", data: Uint8Array.from([...globals, ...bound(globals.length + bound(0).length + 4), ...rec(0x000a), ...sheet]) }]);
}
const read = (...records: number[][]) => readXls(file(...records), ALL).sheets[0]!.conditional;

const A = { top: 0, left: 0, bottom: 5, right: 0 };
const box = (m = A) => [...w16(m.top), ...w16(m.bottom), ...w16(m.left), ...w16(m.right)];
const structure = (count: number, id: number, ranges = [A]) => [...w16(count), ...w16(id << 1), ...box(), ...w16(ranges.length), ...ranges.flatMap(box)];
const condfmt = (count = 1, id = 1, ranges = [A]) => rec(0x01b0, structure(count, id, ranges));
const condfmt12 = (count = 1, id = 2, ranges = [A]) => rec(0x0879, zeros(12), structure(count, id, ranges));

/** A look: every field marked as not set but those given. */
const IGNORED = 0x1fffff;
const fill = (icv: number) => [...w32((IGNORED & ~(1 << 18)) | (1 << 29)), ...w16(0), ...w32((icv << 23) >>> 0)];
const font = (o: { ink?: number; bold?: boolean; italic?: boolean; strike?: boolean; underline?: boolean }) => [
  ...zeros(64),
  ...w32(0xffffffff),
  ...w32((o.italic ? 2 : 0) | (o.strike ? 0x80 : 0)),
  ...w16(o.bold ? 700 : 0xffff),
  ...w16(0),
  o.underline ? 1 : 0,
  ...zeros(3),
  ...w32(o.ink ?? 0xffffffff),
  ...w32(0),
  ...w32((o.italic ? 0 : 2) | (o.strike ? 0 : 0x80)),
  ...w32(1),
  ...w32(o.underline ? 0 : 1),
  ...w32(o.bold ? 0 : 1),
  ...zeros(12),
  ...w16(1),
];
const NONE = [...w32(IGNORED), ...w16(0)];
const RED = fill(10);
const cf = (ct: number, cp: number, look: number[], one: number[], two: number[] = []) => rec(0x01b1, [ct, cp], w16(one.length), w16(two.length), look, one, two);
const rel = (row: number, col: number) => [0x4c, ...w16(row), ...w16(col | REL)];
const cfex = (id: number, index: number, o: { template?: number; priority: number; flags?: number; params?: number[] }) =>
  rec(0x087b, zeros(12), w32(0), w16(id), w16(index), [0, o.template ?? 0], w16(o.priority), [o.flags ?? 1, 0, 16], [...(o.params ?? []), ...zeros(16 - (o.params?.length ?? 0))]);
const cf12 = (ct: number, body: number[], o: { cp?: number; look?: number[]; one?: number[]; template?: number; priority?: number; flags?: number; params?: number[] } = {}) =>
  rec(0x087a, zeros(12), [ct, o.cp ?? 0], w16(o.one?.length ?? 0), w16(0), o.look ? [...w32(o.look.length), ...o.look] : zeros(6), o.one ?? [], w16(0), [o.flags ?? 0], w16(o.priority ?? 1), w16(o.template ?? 0), [16], [...(o.params ?? []), ...zeros(16 - (o.params?.length ?? 0))], body);
const cfvo = (type: number, v?: number) => [type, ...w16(0), ...(v === undefined ? [] : f64(v))];
const rgb = (r: number, g: number, b: number) => [...w32(2), r, g, b, 255, ...f64(0)];

describe("conditional formatting in XLS files", () => {
  it("reads the published format's own example", () => {
    // Red text for values from 1.5 to 2.5; the look has only a font.
    const look = [...w32(IGNORED | (1 << 26)), ...w16(0), ...font({ ink: 10 })];
    const record = cf(1, 1, look, [0x1f, ...f64(1.5)], [0x1f, ...f64(2.5)]);
    expect(record.length - 4).toBe(148);
    expect(read(condfmt(), record)).toEqual([{ ranges: [A], type: "cellIs", attrs: { operator: "between" }, formulas: ["=1.5", "=2.5"], look: { color: "FF0000" } }]);
  });

  it("reads looks", () => {
    const text = [...w32(IGNORED | (1 << 26)), ...w16(0), ...font({ bold: true, italic: true, strike: true, underline: true })];
    expect(read(condfmt(), cf(1, 5, text, int(1)))![0]!.look).toEqual({ bold: true, italic: true, strike: true, underline: true });
    const border = [...w32((IGNORED & ~(0xf << 10)) | (1 << 28)), ...w16(0), ...w32(1 | (10 << 16)), ...w32(0)];
    expect(read(condfmt(), cf(1, 5, border, int(1)))![0]!.look).toEqual({ borderLeft: "thin FF0000" });
    const own = [...w32((IGNORED & ~(1 << 19)) | (1 << 25)), ...w16(1), ...w16(9), ...w16(4), 0, ...codes("0.00")];
    expect(read(condfmt(), cf(1, 5, own, int(1)))![0]!.look).toEqual({ numFmt: "0.00" });
    const builtIn = [...w32((IGNORED & ~(1 << 19)) | (1 << 25)), ...w16(0), 0, 10];
    expect(read(condfmt(), cf(1, 5, builtIn, int(1)))![0]!.look).toEqual({ numFmt: "0.00%" });
    expect(read(condfmt(), cf(1, 5, NONE, int(1)))![0]!.look).toBeUndefined();
  });

  it("uses the first condition that holds, and moves references with the cell", () => {
    const one = { top: 0, left: 0, bottom: 0, right: 0 };
    const rest = { top: 1, left: 0, bottom: 5, right: 0 };
    // The cell itself over 4; then the cell over the one above it, which goes round the sheet's edge for A1.
    const rules = read(condfmt(2, 1, [one, rest]), cf(1, 5, RED, int(4)), cf(2, 0, fill(11), [...rel(0, 0), ...rel(0xffff, 0), 0x0d]))!;
    expect(rules.map((r) => [r.formulas, r.look, r.stop])).toEqual([
      [["=4"], { fill: "FF0000" }, true],
      [["=A1>A65536"], { fill: "00FF00" }, undefined],
    ]);
    const book = bookFromSheets(readXls(file(condfmt(2, 1, [rest]), cf(1, 5, RED, int(4)), cf(2, 0, fill(11), [...rel(0, 0), ...rel(0xffff, 0), 0x0d])), ALL).sheets);
    const c = new Conditional(book, new Calculator(book), 0, () => 0);
    expect([0, 1, 2, 3, 4, 5].map((r) => c.at(r, 0)?.style?.fill)).toEqual([undefined, "00FF00", "00FF00", "00FF00", "FF0000", "FF0000"]);
  });

  it("reads what newer Excels say about a rule: its order, kind and whether it stops the next", () => {
    const find = [...str("a \"b"), ...rel(0, 0), 0x42, 2, ...w16(82), ...func(3), ...func(38)];
    const rules = read(
      condfmt(3),
      cf(1, 5, RED, int(4)),
      cf(2, 0, RED, find),
      cf(2, 0, RED, [0x1d, 1]),
      cfex(1, 0, { priority: 3 }),
      cfex(1, 1, { priority: 1, template: 8, flags: 3 }),
      cfex(1, 2, { priority: 2, template: 0x1a, params: [1] }),
    )!;
    expect(rules).toMatchObject([
      { type: "containsText", attrs: { operator: "containsText", text: 'a "b' }, formulas: ['=NOT(ISERROR(SEARCH("a ""b",A1)))'], stop: true },
      { type: "aboveAverage", attrs: { aboveAverage: "0", stdDev: "1" }, formulas: [] },
      { type: "cellIs", formulas: ["=4"] },
    ]);
    expect(rules.map((r) => r.stop)).toEqual([true, undefined, undefined]);
    // A rule turned off.
    expect(read(condfmt(), cf(1, 5, RED, int(4)), cfex(1, 0, { priority: 1, flags: 0 }))).toBeUndefined();
  });

  it("reads colour scales, data bars, icon sets and highest values", () => {
    const point = (v: number[], at: number) => [...v, ...f64(at)];
    const scale = cf12(3, [...zeros(3), 3, 3, 3, ...point(cfvo(2), 0), ...point(cfvo(5, 50), 0.5), ...point([7, ...w16(5), 0x44, ...w16(0), ...w16(1)], 1), ...[0, 0.5, 1].flatMap((g, i) => [...f64(g), ...rgb(i * 100, 0, 255)])], { priority: 4 });
    const bar = cf12(4, [...zeros(3), 0, 10, 90, ...rgb(0x63, 0x8e, 0xc6), ...cfvo(1, 0), ...cfvo(3)], { priority: 3 });
    const icons = cf12(6, [...zeros(3), 3, 4, 5, ...[0, 33, 67].flatMap((v, i) => [...cfvo(4, v), i === 1 ? 1 : 0, ...zeros(4)])], { priority: 2 });
    const top = cf12(5, [...w16(4), 0, 3, ...w16(20)], { priority: 1, template: 5, look: RED });
    expect(read(condfmt12(4), scale, bar, icons, top)).toEqual([
      { ranges: [A], type: "top10", attrs: { rank: "20", percent: "1" }, formulas: [], look: { fill: "FF0000" } },
      { ranges: [A], type: "iconSet", attrs: { iconSet: "3Signs", reverse: "1" }, formulas: [], steps: [{ type: "percent", val: "0" }, { type: "percent", val: "33" }, { type: "percent", val: "67", over: true }], colors: [], hideValue: true },
      { ranges: [A], type: "dataBar", attrs: {}, formulas: [], steps: [{ type: "num", val: "0" }, { type: "max" }], colors: ["638EC6"], hideValue: true },
      { ranges: [A], type: "colorScale", attrs: {}, formulas: [], steps: [{ type: "min" }, { type: "percentile", val: "50" }, { type: "formula", val: "=$B$1" }], colors: ["0000FF", "6400FF", "C800FF"] },
    ]);
  });

  it("is carried over to XLSX", () => {
    const { sheets } = readXls(file(condfmt(), cf(1, 5, RED, int(4))), ALL);
    const made = convertSheets(sheets, "xlsx", { formulas: true, formatting: true, header: false, freeze: false });
    const back = readXlsx(writeXlsx(made.sheets, { numbers: true, header: false, cell: made.cell }), { styles: true, conditional: true }).sheets[0]!;
    expect(back.conditional).toEqual([{ ranges: [A], type: "cellIs", attrs: { operator: "greaterThan" }, formulas: ["=4"], look: { fill: "FF0000" } }]);
  });

  it("leaves damaged rules out, one by one, in limited time", () => {
    const good = cf(1, 5, RED, int(4));
    expect(read(condfmt(3), rec(0x01b1, [1, 5]), cf(1, 0, RED, int(1)), good, cf(2, 0, RED, [0x03]))).toHaveLength(1);
    // Records with no block, blocks with more cells than they say, unknown icons, looks past the end.
    expect(read(good, cfex(9, 3, { priority: 1 }), rec(0x01b0, w16(1), w16(2), box(), w16(60_000)), good, condfmt12(), cf12(6, [...zeros(3), 3, 99, 0]), cf12(3, [...zeros(3), 9, 9, 3]), rec(0x087a, zeros(12), [1, 5], w16(1), w16(1), w32(0xffffffff)))).toBeUndefined();
    const start = performance.now();
    expect(read(condfmt(1, 1, new Array(1000).fill(A)), ...new Array(3000).fill(good))).toHaveLength(10);
    expect(read(condfmt(), ...new Array(3000).fill(good))).toHaveLength(2000);
    expect(performance.now() - start).toBeLessThan(3000);
  });
});
