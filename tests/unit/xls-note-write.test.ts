import { describe, expect, it } from "vitest";
import type { StyleGrid } from "../../tools/office/cell-style";
import { readXls, writeXls } from "../../tools/office/xls";
import { XlsDrawings } from "../../tools/office/xls-note-write";

interface Shape {
  type: number;
  instance: number;
  body: Uint8Array;
  kids: Shape[];
}
const u32 = (d: Uint8Array, o: number) => new DataView(d.buffer, d.byteOffset).getUint32(o, true);
const u16 = (d: Uint8Array, o: number) => new DataView(d.buffer, d.byteOffset).getUint16(o, true);
/** Drawing records as a tree; throws unless every length ends just where its contents do. */
function tree(d: Uint8Array): Shape[] {
  const out: Shape[] = [];
  let at = 0;
  while (at < d.length) {
    if (at + 8 > d.length) throw new Error("cut");
    const [head, type, size] = [u16(d, at), u16(d, at + 2), u32(d, at + 4)];
    if (at + 8 + size > d.length) throw new Error(`too long: ${type.toString(16)}`);
    const body = d.slice(at + 8, at + 8 + size);
    out.push({ type, instance: head >> 4, body, kids: (head & 15) === 15 ? tree(body) : [] });
    at += 8 + size;
  }
  return out;
}
const join = (list: Uint8Array[]) => Uint8Array.from(list.flatMap((x) => [...x]));
const drawing = (records: [number, Uint8Array][]) => tree(join(records.filter(([t]) => t === 0xec).map(([, d]) => d)));
const notesIn = (n: number): StyleGrid => Array.from({ length: n }, (_, i) => [{ note: `n${i}` }]);

describe("notes written in XLS files", () => {
  it("come back with their text, on every sheet", () => {
    const styles: StyleGrid = [[{ note: "Şu hücre\nikinci satır" }, undefined, { note: "plain", bold: true }], [], [undefined, { note: "x".repeat(9_999) + "я" }]];
    const file = writeXls([{ name: "A", rows: [["1", "2", "3"], ["4"]], styles }, { name: "B", rows: [["1"]] }, { name: "C", rows: [], styles: [[{ note: "alone" }]] }], { types: true, header: false, styles: true });
    const back = readXls(file, { styles: true }).sheets;
    const notes = back.map((s) => s.styles?.flatMap((line, r) => (line ?? []).flatMap((st, c) => (st?.note ? [[r, c, st.note]] : []))));
    expect(notes).toEqual([[[0, 0, "Şu hücre\nikinci satır"], [0, 2, "plain"], [2, 1, "x".repeat(9_999) + "я"]], undefined, [[0, 0, "alone"]]]);
    expect(back[0]!.styles![0]![2]!.bold).toBe(true);
  });

  it("are drawn in records whose lengths and numbers agree", () => {
    const d = new XlsDrawings();
    const [one, , three] = [d.sheet([[{ note: "a" }]]), d.sheet([[{ bold: true }]]), d.sheet(notesIn(1500))];
    expect(d.sheet([])).toEqual([]);
    expect(one.map(([t]) => t)).toEqual([0xec, 0x5d, 0xec, 0x1b6, 0x3c, 0x3c, 0x1c]);
    expect(one[1]![1].length).toBe(52);
    expect(one[3]![1].length).toBe(18);

    const read = (records: [number, Uint8Array][]) => {
      const top = drawing(records);
      expect(top.map((x) => x.type)).toEqual([0xf002]);
      const [dg, group] = top[0]!.kids as [Shape, Shape];
      expect([dg.type, group.type]).toEqual([0xf008, 0xf003]);
      const ids = group.kids.map((s) => u32(s.kids.find((k) => k.type === 0xf00a)!.body, 0));
      for (const s of group.kids.slice(1)) expect(s.kids.map((k) => k.type)).toEqual([0xf00a, 0xf00b, 0xf010, 0xf011, 0xf00d]);
      expect(group.kids[1]!.kids[1]!.body.length).toBe(group.kids[1]!.kids[1]!.instance * 6);
      return { drawing: dg.instance, count: u32(dg.body, 0), last: u32(dg.body, 4), ids };
    };
    expect(read(one)).toEqual({ drawing: 1, count: 2, last: 1025, ids: [1024, 1025] });
    const many = read(three);
    expect([many.drawing, many.count, many.last, many.ids[0], new Set(many.ids).size]).toEqual([2, 1501, 2048 + 1500, 2048, 1501]);
    // Objects and notes go by the same numbers.
    expect(three.filter(([t]) => t === 0x5d).map(([, b]) => u16(b, 6))).toEqual(three.filter(([t]) => t === 0x1c).map(([, b]) => u16(b, 6)));

    const [all] = tree(d.group()!);
    expect(all!.kids.map((k) => k.type)).toEqual([0xf006, 0xf00b, 0xf11e]);
    const dgg = all!.kids[0]!.body;
    expect(Array.from({ length: dgg.length / 4 }, (_, i) => u32(dgg, i * 4))).toEqual([2048 + 1501, 4, 1503, 2, 1, 2, 2, 1024, 2, 477]);
  });

  it("share a sheet with the arrows of a filter", () => {
    const d = new XlsDrawings();
    const records = d.sheet([[{ note: "a" }]], { range: { top: 2, left: 254, bottom: 9, right: 255 }, active: [255] });
    const [top] = drawing(records);
    const [dg, group] = top!.kids as [Shape, Shape];
    expect([u32(dg.body, 0), u32(dg.body, 4)]).toEqual([4, 1027]);
    expect(group.kids.map((s) => s.kids.find((k) => k.type === 0xf00a)!.instance)).toEqual([0, 201, 201, 202]);
    const objects = records.filter(([t]) => t === 0x5d).map(([, b]) => b);
    expect(objects.map((b) => [u16(b, 4), u16(b, 6), b.length])).toEqual([[20, 1, 70], [20, 2, 70], [25, 3, 52]]);
    expect(objects.slice(0, 2).map((b) => b[60])).toEqual([0x02, 0x0a]);
    expect(u16(records.at(-1)![1], 6)).toBe(3);
    const box = group.kids[2]!.kids.find((k) => k.type === 0xf010)!.body;
    expect([u16(box, 2), u16(box, 10)]).toEqual([255, 255]);
  });

  it("keep their boxes on the sheet, and write nothing without notes", () => {
    const d = new XlsDrawings();
    expect(d.group()).toBeNull();
    const styles: StyleGrid = [];
    styles[65_535] = [];
    styles[65_535]![255] = { note: "\n".repeat(200) };
    const [top] = drawing(d.sheet(styles));
    const box = top!.kids[1]!.kids[1]!.kids.find((k) => k.type === 0xf010)!.body;
    expect([u16(box, 2), u16(box, 6), u16(box, 10), u16(box, 14)]).toEqual([252, 65_505, 254, 65_535]);
  });

  it("split a long list of drawings over records", () => {
    const sheets = Array.from({ length: 1100 }, (_, i) => ({ name: `S${i}`, rows: [], styles: [[{ note: String(i) }]] as StyleGrid }));
    const back = readXls(writeXls(sheets, { types: true, header: false, styles: true }), { styles: true }).sheets;
    expect(back.map((s) => s.styles?.[0]?.[0]?.note)).toEqual(sheets.map((_, i) => String(i)));
  });
});
