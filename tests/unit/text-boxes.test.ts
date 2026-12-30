import { strToU8, zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { readDoc } from "../../tools/office/doc";
import { readDocx, type Block } from "../../tools/office/docx";
import { readOdt } from "../../tools/office/odt";
import { readRtf } from "../../tools/office/rtf";
import { buildDoc, sp } from "./doc-builder";

/** Blocks in short: text, with a mark for alignment, page breaks and tables. */
const short = (blocks: Block[]): string[] =>
  blocks.map((b) => (b.pageBreak ? "|" : "") + (b.type === "table" ? `[${b.rows.map((r) => r.cells.map((c) => short(c.blocks).join("/")).join(";")).join("#")}]` : `${b.align ? `${b.align}:` : ""}${b.runs.map((r) => (r.image ? "<img>" : r.bold ? `*${r.text}*` : r.text)).join("")}`));

const NS = ["w", "r", "a", "wp", "mc", "wps", "v"].map((x) => `xmlns:${x}="urn:${x}"`).join(" ");
const docx = (body: string) =>
  readDocx(
    zipSync({
      "_rels/.rels": strToU8('<Relationships><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>'),
      "word/_rels/document.xml.rels": strToU8('<Relationships><Relationship Id="rId6" Type="x/image" Target="media/image1.png"/></Relationships>'),
      "word/document.xml": strToU8(`<w:document ${NS}><w:body>${body}<w:sectPr/></w:body></w:document>`),
      "word/media/image1.png": new Uint8Array([0x89, 0x50, 0x4e, 0x47]),
    }),
  ).blocks;
const t = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
const p = (inner: string, pr = "") => `<w:p>${pr ? `<w:pPr>${pr}</w:pPr>` : ""}${inner}</w:p>`;
const shape = (inside: string) => `<w:drawing><wp:anchor><a:graphic><wps:wsp><wps:txbx><w:txbxContent>${inside}</w:txbxContent></wps:txbx></wps:wsp></a:graphic></wp:anchor></w:drawing>`;
const old = (inside: string) => `<w:pict><v:shape><v:textbox><w:txbxContent>${inside}</w:txbxContent></v:textbox></v:shape></w:pict>`;
/** As Word saves a box: for newer programs, and again for older ones. */
const box = (inside: string) => `<w:r><mc:AlternateContent><mc:Choice Requires="wps">${shape(inside)}</mc:Choice><mc:Fallback>${old(inside)}</mc:Fallback></mc:AlternateContent></w:r>`;
const blip = '<w:r><w:drawing><a:blip r:embed="rId6"/></w:drawing></w:r>';

describe("text boxes in DOCX files", () => {
  it("are read once, after their paragraph, which keeps its own settings", () => {
    expect(short(docx(p(t("Before") + box(p(t("One"), '<w:jc w:val="center"/>') + p(t("Two"))) + t(" after")) + p(t("Next"))))).toEqual(["Before after", "center:One", "Two", "Next"]);
    expect(short(docx(p(t("Old") + `<w:r>${old(p(t("Box")))}</w:r>`)))).toEqual(["Old", "Box"]);
  });
  it("keep tables, pictures and boxes inside them", () => {
    const table = `<w:tbl><w:tr><w:tc>${p(t("a"))}</w:tc><w:tc>${p(t("b"))}</w:tc></w:tr></w:tbl>`;
    expect(short(docx(p(t("x") + box(table + p(blip) + p(t("in") + box(p(t("deep"))))))))).toEqual(["x", "[a;b]", "<img>", "in", "deep"]);
  });
  it("take the place of a paragraph without text; empty ones leave no trace", () => {
    expect(short(docx(p(t("1")) + p(box(p(t("Alone"))), "<w:pageBreakBefore/>") + p(t("2") + box(p("")))))).toEqual(["1", "|Alone", "2"]);
  });
  it("stay on their page, and in their table cell", () => {
    expect(short(docx(p(box(p(t("Cover"))) + '<w:r><w:br w:type="page"/></w:r>') + p(t("Text"))))).toEqual(["Cover", "|Text"]);
    expect(short(docx(`<w:tbl><w:tr><w:tc>${p(t("a") + box(p(t("in a"))))}</w:tc><w:tc>${p(t("b"))}</w:tc></w:tr></w:tbl>`))).toEqual(["[a/in a;b]"]);
  });
  it("nested deep are read in a moment", () => {
    let inside = p(t("end"));
    for (let k = 0; k < 40; k++) inside = p(t("x") + `<w:r><mc:AlternateContent><mc:Choice>${shape(inside)}</mc:Choice><mc:Fallback>${old(p(t("no")))}</mc:Fallback></mc:AlternateContent></w:r>`);
    const started = performance.now();
    expect(short(docx(inside))).toEqual([...new Array(40).fill("x"), "end"]);
    expect(performance.now() - started).toBeLessThan(3000);
  });
});

describe("damaged and hidden text boxes", () => {
  it("versions nested in versions without a box take no time", () => {
    let inside = "";
    for (let k = 0; k < 60; k++) inside = `<mc:AlternateContent><mc:Choice>${inside}</mc:Choice><mc:Fallback/></mc:AlternateContent>`;
    const started = performance.now();
    expect(short(docx(p(t("x") + `<w:r>${inside}</w:r>`)))).toEqual(["x"]);
    expect(performance.now() - started).toBeLessThan(3000);
  });
  it("tied to hidden or deleted text of a DOC file stay out", () => {
    const hidden = (sprm: number): [string, number[]] => ["\u0008", [...sp(0x0855, 1), ...sp(sprm, 1)]];
    const read = (shape: [string, number[]], spid: number) =>
      short(readDoc(buildDoc({ paras: [{ runs: ["a", shape] }], spa: [{ cp: 1, spid }], textBoxes: [{ spid: 1025, paras: [{ runs: ["Secret"] }] }] })).blocks);
    for (const sprm of [0x083c, 0x0800]) {
      expect(read(hidden(sprm), 1025)).toEqual(["a"]);
      // The hidden shape may be a group that holds the box.
      expect(read(hidden(sprm), 1030)).toEqual(["a"]);
    }
    expect(read(["\u0008", sp(0x0855, 1)], 1030)).toEqual(["a", "Secret"]);
  });
});

describe("text boxes in RTF files", () => {
  const rtf = (body: string) => short(readRtf(strToU8(String.raw`{\rtf1\ansi\deff0{\fonttbl{\f0 Arial;}}` + body + "}")).blocks);
  const shp = (inside: string) => String.raw`{\shp{\*\shpinst\shpleft10{\sp{\sn shapeType}{\sv 202}}{\shptxt ${inside}}}{\shprslt{\*\do{\dptxbxtext ${inside}}}}}`;
  it("follow their paragraph with their own formatting", () => {
    expect(rtf(String.raw`\pard\qr\b Before${shp(String.raw`\pard\plain One\par\qc {\b Two}`)} after\par\pard\plain Next\par`)).toEqual(["right:*Before after*", "One", "center:*Two*", "Next"]);
  });
  it("in tables, inside others, alone and in a cut file", () => {
    expect(rtf(String.raw`\trowd\cellx100\cellx200\pard\intbl a${shp(String.raw`\pard in a\par`)}\cell b\cell\row\pard c\par`)).toEqual(["[a/in a;b]", "c"]);
    expect(rtf(String.raw`\pard x${shp(String.raw`\pard y${shp(String.raw`\pard z\par`)}\par`)}\par`)).toEqual(["x", "y", "z"]);
    expect(rtf(String.raw`\pard 1\par\page\pard ${shp(String.raw`\pard Alone\par`)}\par 2\par`)).toEqual(["1", "|Alone", "2"]);
    expect(short(readRtf(strToU8(String.raw`{\rtf1 a{\shp{\*\shpinst{\shptxt cut`)).blocks)).toEqual(["a", "cut"]);
  });
});

describe("text boxes in DOC files", () => {
  const FLOAT: [string, number[]] = ["\u0008", sp(0x0855, 1)];
  it("follow the paragraph their shape is tied to; the rest come last", () => {
    const file = buildDoc({
      paras: [{ runs: ["Before", FLOAT, " it"] }, { runs: [FLOAT] }, { runs: ["End"] }],
      footnotes: [],
      stories: [],
      spa: [{ cp: 6, spid: 1026 }, { cp: 11, spid: 1025 }],
      textBoxes: [{ spid: 1025, paras: [{ runs: ["Second"] }] }, { spid: 1026, paras: [{ runs: ["First"] }, { runs: ["line"] }, { runs: [] }] }, { spid: 1030, paras: [{ runs: ["Grouped"] }] }],
    });
    expect(short(readDoc(file).blocks)).toEqual(["Before it", "First", "line", "Second", "End", "Grouped"]);
  });
  it("given to several places come once", () => {
    const file = buildDoc({ paras: [{ runs: ["a", FLOAT, FLOAT] }], spa: [{ cp: 1, spid: 1025 }, { cp: 2, spid: 1025 }], textBoxes: [{ spid: 1025, paras: [{ runs: ["Box"] }] }] });
    expect(short(readDoc(file).blocks)).toEqual(["a", "Box"]);
  });
});

describe("shapes with text in ODT files", () => {
  it("follow their paragraph, as frames do", () => {
    const ns = ["office", "text", "draw", "svg"].map((x) => `xmlns:${x}="urn:${x}"`).join(" ");
    const body = '<text:p>Before<draw:custom-shape><text:p>In a shape</text:p><draw:enhanced-geometry/></draw:custom-shape><draw:rect><text:p>In a box</text:p></draw:rect><draw:frame><draw:text-box><text:p>In a frame</text:p></draw:text-box></draw:frame> it</text:p>';
    const file = zipSync({ mimetype: strToU8("application/vnd.oasis.opendocument.text"), "content.xml": strToU8(`<office:document-content ${ns}><office:body><office:text>${body}</office:text></office:body></office:document-content>`) });
    expect(short(readOdt(file).blocks)).toEqual(["Before it", "In a shape", "In a box", "In a frame"]);
  });
});
