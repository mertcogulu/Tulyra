import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { readDoc } from "../../tools/office/doc";
import { blocksToEditorHtml, editorHtmlToModel } from "../../tools/office/doc-editor";
import { docxToHtml, docxToText, readDocx, type Block, type Table } from "../../tools/office/docx";
import { writeDocx } from "../../tools/office/docx-writer";
import { readOdt, writeOdt } from "../../tools/office/odt";
import { readRtf } from "../../tools/office/rtf";
import { tableGrid, tidyRows } from "../../tools/office/table-grid";
import { buildDoc, IN_TABLE, le16, sp, type TP } from "./doc-builder";

const o = { font: "Calibri", size: 11, title: "T" };
const cell = (text: string, span = 1, down = 1) => ({ blocks: [{ type: "p" as const, heading: 0, runs: text ? [{ text }] : [] }], span, ...(down > 1 ? { down } : {}) });
const textOf = (b: Block): string => (b.type === "p" ? b.runs.map((r) => r.text).join("") : short([b]).join("|"));
/** Tables in short: "text" with ">2" for columns and "v2" for rows. */
const short = (blocks: Block[]) =>
  blocks.filter((b): b is Table => b.type === "table").flatMap((t) => t.rows.map((r) => r.cells.map((c) => c.blocks.map(textOf).join("/") + (c.span > 1 ? `>${c.span}` : "") + (c.down ? `v${c.down}` : "")).join(" ")));

// A B B
// A C D
// E C F   (C over two rows, A over two)
const table: Table = { type: "table", rows: [{ cells: [cell("A", 1, 2), cell("B", 2)] }, { cells: [cell("C", 1, 2), cell("D")] }, { cells: [cell("E"), cell("F")] }] };
const SHORT = ["Av2 B>2", "Cv2 D", "E F"];

describe("cells merged down", () => {
  it("are the same after saving, reading and editing", () => {
    expect(short([table])).toEqual(SHORT);
    expect(short(readDocx(writeDocx([table], new Map(), o)).blocks)).toEqual(SHORT);
    expect(short(readOdt(writeOdt([table], new Map(), o)).blocks)).toEqual(SHORT);
    const html = blocksToEditorHtml([table], () => null);
    expect(html).toContain('<td rowspan="2">');
    expect(short(editorHtmlToModel(html).blocks)).toEqual(SHORT);
  });
  it("fill every row of the written files", () => {
    const xml = strFromU8(unzipSync(writeDocx([table], new Map(), o))["word/document.xml"]!);
    expect(xml.match(/<w:tr>.*?<\/w:tr>/g)!.map((r) => r.match(/<w:tc>/g)!.length)).toEqual([2, 3, 3]);
    expect(xml.match(/<w:vMerge[^>]*>/g)).toEqual(['<w:vMerge w:val="restart"/>', "<w:vMerge/>", '<w:vMerge w:val="restart"/>', "<w:vMerge/>"]);
    const odt = strFromU8(unzipSync(writeOdt([table], new Map(), o))["content.xml"]!);
    expect(odt.match(/<table:table-row>.*?<\/table:table-row>/g)!.map((r) => r.match(/<table:(covered-)?table-cell/g)!.length)).toEqual([3, 3, 3]);
  });
  it("keep their columns in HTML and text", () => {
    const doc = readDocx(writeDocx([table], new Map(), o));
    expect(docxToHtml(doc, { images: true })).toContain('<td colspan="2">');
    expect(docxToHtml(doc, { images: true })).toContain('<td rowspan="2">');
    expect(docxToText(doc).trim().split("\n")).toEqual(["A\tB", "\tC\tD", "E\t\tF"]);
  });
  it("in pasted HTML don't move the cells beside them", () => {
    const td = (text: string, attrs = "") => `<td${attrs}>${text}</td>`;
    const read = (...rows: string[]) => short(editorHtmlToModel(`<table>${rows.map((r) => `<tr>${r}</tr>`).join("")}</table>`).blocks);
    expect(read(td("a", ' rowspan="2"') + td("b"), td("c"))).toEqual(["av2 b", "c"]);
    expect(read(td("a", ' rowspan="0"') + td("b"), td("c"), td("d"))).toEqual(["av3 b", "c", "d"]);
    // More rows than there are, and rows all merged with those above.
    expect(read(td("a", ' rowspan="999999999"') + td("b", ' rowspan="3"'), "", "")).toEqual(["a b"]);
    expect(read(td("a", ' rowspan="3"') + td("b"), "", td("c"))).toEqual(["av2 b", "c"]);
  });
  it("rows inside content controls of a DOCX file are read", () => {
    const tc = (t: string, pr = "") => `<w:tc><w:tcPr>${pr}</w:tcPr><w:p><w:r><w:t>${t}</w:t></w:r></w:p></w:tc>`;
    const file = zipSync({
      "_rels/.rels": strToU8('<Relationships><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>'),
      "word/document.xml": strToU8(
        `<w:document xmlns:w="urn:w"><w:body><w:tbl><w:tr>${tc("a", '<w:vMerge w:val="restart"/>')}${tc("b")}</w:tr><w:sdt><w:sdtContent><w:tr>${tc("", '<w:vMerge w:val="continue"/>')}<w:sdt><w:sdtContent>${tc("c")}</w:sdtContent></w:sdt></w:tr></w:sdtContent></w:sdt></w:tbl></w:body></w:document>`,
      ),
    });
    expect(short(readDocx(file).blocks)).toEqual(["av2 b", "c"]);
  });
});

describe("merged cells of RTF files", () => {
  const read = (rows: string[]) => short(readRtf(strToU8(`{\\rtf1\\ansi ${rows.join("")}\\pard end\\par}`)).blocks);
  const row = (defs: string, ...cells: string[]) => `\\trowd${defs}\\pard\\intbl ${cells.map((c) => `${c}\\cell `).join("")}\\row`;
  it("down, and across by their sides", () => {
    expect(read([row("\\clvmgf\\cellx1000\\cellx3000", "A", "B"), row("\\clvmrg\\cellx1000\\cellx2010\\cellx3000", "", "C", "D")])).toEqual(["Av2 B>2", "C D"]);
    expect(read([row("\\cellx1000\\clmgf\\cellx2000\\clmrg\\cellx3000", "A", "B", ""), row("\\cellx1000\\cellx2000\\cellx3000", "C", "D", "E")])).toEqual(["A B>2", "C D E"]);
  });
  it("of rows that start further in", () => {
    expect(read([row("\\cellx1000\\cellx2000", "A", "B"), row("\\trleft1000\\cellx2000", "C")])).toEqual(["A B", " C"]);
  });
  it("without usable sides stay as they are", () => {
    expect(read([row("\\cellx1000\\cellx1000", "A", "B"), row("\\cellx500", "C")])).toEqual(["A B", "C"]);
  });
});

describe("merged cells of DOC files", () => {
  const rowOf = (cells: string[], sides: number[], flags: number[]): TP[] => {
    const body = [cells.length, ...sides.flatMap(le16), ...flags.flatMap((f) => [...le16(f), ...new Array(18).fill(0)])];
    return [...cells.map((c) => ({ runs: c ? [c] : [], mark: 7, papx: IN_TABLE })), { runs: [], mark: 7, papx: [...IN_TABLE, ...sp(0x2417, 1), ...sp(0xd608, ...le16(body.length + 1), ...body)] }];
  };
  it("down, and across by their sides", () => {
    const file = buildDoc({ paras: [...rowOf(["A", "B"], [0, 1000, 3000], [3 << 5, 0]), ...rowOf(["", "C", "D"], [5, 1000, 2000, 3000], [1 << 5, 0, 0]), { runs: ["end"] }] });
    expect(short(readDoc(file).blocks)).toEqual(["Av2 B>2", "C D"]);
  });
});

describe("the grid of a table", () => {
  it("cuts cells that would overlap and fills gaps", () => {
    const rows = [{ cells: [cell("a"), cell("b", 1, 3), cell("c")] }, { cells: [cell("wide", 3)] }, { cells: [] }, { cells: [cell("d")] }];
    const { cols, rows: grid } = tableGrid(rows);
    expect(cols).toBe(3);
    for (const slots of grid) expect(slots.reduce((s, x) => s + x.span, 0)).toBe(3);
    expect(grid[1]!.map((s) => [s.below ? "^" : s.cell ? "x" : "", s.span])).toEqual([["x", 1], ["^", 1], ["", 1]]);
  });
  it("of a large damaged table takes a moment", () => {
    const rows = tidyRows(Array.from({ length: 5000 }, () => ({ cells: [cell("a", 63, 9999), cell("b")] })));
    const started = performance.now();
    tableGrid(rows.slice(0, 300));
    expect(performance.now() - started).toBeLessThan(3000);
  });
});
