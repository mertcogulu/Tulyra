import { strToU8, strFromU8, unzipSync, zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { readDoc } from "@/tools/office/doc";
import { blocksToEditorHtml, editorHtmlToModel, PAGE_BREAK_HTML } from "@/tools/office/doc-editor";
import { docxToHtml, readDocx, type Block } from "@/tools/office/docx";
import { writeDocx } from "@/tools/office/docx-writer";
import { htmlToDocxModel } from "@/tools/office/html-to-docx";
import { readOdt, writeOdt } from "@/tools/office/odt";
import { readRtf } from "@/tools/office/rtf";
import { buildDoc, sp } from "./doc-builder";

/** Each top-level block's text (a table's is "[table]") and whether it starts a new page. */
const pages = (blocks: Block[]) => blocks.map((b) => [b.type === "table" ? "[table]" : b.runs.map((r) => r.text).join(""), !!b.pageBreak]);

const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
const docx = (body: string, bodySect = '<w:sectPr><w:type w:val="continuous"/></w:sectPr>') =>
  zipSync({
    "[Content_Types].xml": strToU8('<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>'),
    "word/styles.xml": strToU8(`<w:styles ${W}><w:style w:type="paragraph" w:styleId="Chapter"><w:name w:val="Chapter"/><w:pPr><w:pageBreakBefore/></w:pPr></w:style><w:style w:type="paragraph" w:styleId="SubChapter"><w:name w:val="Sub chapter"/><w:basedOn w:val="Chapter"/></w:style></w:styles>`),
    "word/document.xml": strToU8(`<w:document ${W}><w:body>${body}${bodySect}</w:body></w:document>`),
  });
const p = (inner: string, pPr = "") => `<w:p>${pPr ? `<w:pPr>${pPr}</w:pPr>` : ""}${inner}</w:p>`;
const r = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
const BR = '<w:r><w:br w:type="page"/></w:r>';
const table = (cell: string) => `<w:tbl><w:tr><w:tc>${cell}</w:tc></w:tr></w:tbl>`;

describe("page breaks in DOCX", () => {
  it("reads break runs, page break before, section breaks, and none in table cells", () => {
    const doc = readDocx(
      docx(
        p(r("Cover"), "<w:pageBreakBefore/>") +
          p(BR) +
          p(r("Intro")) +
          p(r("Before") + BR + r("After")) +
          p(r("Own"), "<w:pageBreakBefore/>") +
          p(r("Chapter"), '<w:pStyle w:val="SubChapter"/>') +
          p(r("Not"), '<w:pStyle w:val="Chapter"/><w:pageBreakBefore w:val="0"/>') +
          p(BR + BR) +
          table(p(r("x") + BR + r("y"), "<w:pageBreakBefore/>")) +
          p(r("End1"), '<w:sectPr><w:type w:val="continuous"/></w:sectPr>') +
          p(r("Mid")) +
          p(r("End2"), "<w:sectPr/>") +
          p(r("Last")),
      ),
    );
    expect(pages(doc.blocks)).toEqual([
      ["Cover", false],
      ["Intro", true],
      ["Before", false],
      ["After", true],
      ["Own", true],
      ["Chapter", true],
      ["Not", false],
      ["", true],
      ["[table]", true],
      ["End1", false],
      ["Mid", true],
      ["End2", false],
      ["Last", false],
    ]);
    const cell = doc.blocks[8]!.type === "table" ? doc.blocks[8]!.rows[0]!.cells[0]!.blocks : [];
    expect(pages(cell)).toEqual([["xy", false]]);
    // A break at the end starts an empty last page.
    expect(pages(readDocx(docx(p(r("Only") + BR))).blocks)).toEqual([
      ["Only", false],
      ["", true],
    ]);
  });

  it("writes a break paragraph before each block that starts a page, and reads them back", () => {
    const blocks: Block[] = [
      { type: "p", heading: 1, runs: [{ text: "One" }] },
      { type: "p", heading: 0, runs: [{ text: "Two" }], pageBreak: true },
      { type: "table", rows: [{ cells: [{ blocks: [{ type: "p", heading: 0, runs: [{ text: "cell" }], pageBreak: true }], span: 1 }] }] },
      { type: "table", rows: [{ cells: [{ blocks: [{ type: "p", heading: 0, runs: [{ text: "next" }] }], span: 1 }] }], pageBreak: true },
      { type: "p", heading: 0, runs: [{ text: "Item" }], list: { ordered: true, level: 0, numId: "1" }, pageBreak: true },
    ];
    const bytes = writeDocx(blocks, new Map(), { font: "Calibri", size: 11 });
    const xml = strFromU8(unzipSync(bytes)["word/document.xml"]!);
    const BREAK = '<w:p><w:r><w:br w:type="page"/></w:r></w:p>';
    expect(xml.split(BREAK).length - 1).toBe(3);
    // No break in the cell, and the break paragraph separates the two tables.
    expect(xml).toContain(`</w:tbl>${BREAK}<w:tbl>`);
    expect(pages(readDocx(bytes).blocks)).toEqual([
      ["One", false],
      ["Two", true],
      ["[table]", false],
      ["[table]", true],
      ["Item", true],
    ]);
  });

  it("starts printed pages in the HTML export", () => {
    const html = docxToHtml(
      {
        title: "",
        media: [],
        read: () => null,
        blocks: [
          { type: "p", heading: 0, runs: [{ text: "a" }] },
          { type: "p", heading: 2, runs: [{ text: "b" }], align: "center", pageBreak: true },
          { type: "table", rows: [{ cells: [{ blocks: [], span: 1 }] }], pageBreak: true },
          { type: "p", heading: 0, runs: [], pageBreak: true },
        ],
      },
      { images: false },
    );
    expect(html).toContain('<h2 style="text-align:center;break-before:page">b</h2>');
    expect(html).toContain('<table style="break-before:page">');
    expect(html).toContain('<div style="break-before:page"></div>');
  });
});

const NS =
  'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"';
const odt = (styles: string, body: string) =>
  zipSync({
    mimetype: [strToU8("application/vnd.oasis.opendocument.text"), { level: 0 }],
    "styles.xml": strToU8(`<office:document-styles ${NS}><office:styles><style:style style:name="Chapter" style:family="paragraph"><style:paragraph-properties fo:break-before="page"/></style:style></office:styles></office:document-styles>`),
    "content.xml": strToU8(`<office:document-content ${NS}><office:automatic-styles>${styles}</office:automatic-styles><office:body><office:text>${body}</office:text></office:body></office:document-content>`),
  });

describe("page breaks in ODT", () => {
  it("reads break-before and break-after on paragraphs and tables, and page styles after the first", () => {
    const styles = [
      '<style:style style:name="P1" style:family="paragraph" style:parent-style-name="Standard" style:master-page-name="Standard"/>',
      '<style:style style:name="P2" style:family="paragraph"><style:paragraph-properties fo:break-before="page"/></style:style>',
      '<style:style style:name="P3" style:family="paragraph"><style:paragraph-properties fo:break-after="page"/></style:style>',
      '<style:style style:name="P4" style:family="paragraph" style:parent-style-name="Chapter"/>',
      '<style:style style:name="P5" style:family="paragraph" style:parent-style-name="Chapter"><style:paragraph-properties fo:break-before="auto"/></style:style>',
      '<style:style style:name="P6" style:family="paragraph" style:master-page-name="Landscape"/>',
      '<style:style style:name="Tb1" style:family="table"><style:table-properties fo:break-before="page"/></style:style>',
    ].join("");
    const body = [
      '<text:p text:style-name="P1">First</text:p>',
      '<text:p text:style-name="P2">Broken</text:p>',
      '<text:p text:style-name="P3">Ends page</text:p>',
      "<text:p>Next</text:p>",
      '<text:h text:style-name="P4" text:outline-level="1">Chapter</text:h>',
      '<text:p text:style-name="P5">Inherits none</text:p>',
      '<text:p text:style-name="P2"/>',
      "<text:p>After empty</text:p>",
      '<table:table table:style-name="Tb1"><table:table-column/><table:table-row><table:table-cell><text:p text:style-name="P2">in cell</text:p></table:table-cell></table:table-row></table:table>',
      '<text:p text:style-name="P6">Landscape</text:p>',
    ].join("");
    expect(pages(readOdt(odt(styles, body)).blocks)).toEqual([
      ["First", false],
      ["Broken", true],
      ["Ends page", false],
      ["Next", true],
      ["Chapter", true],
      ["Inherits none", false],
      ["After empty", true],
      ["[table]", true],
      ["Landscape", true],
    ]);
  });

  it("writes break-before styles for paragraphs, headings, list items and tables, and reads them back", () => {
    const blocks: Block[] = [
      { type: "p", heading: 0, runs: [{ text: "a" }], align: "center" },
      { type: "p", heading: 0, runs: [{ text: "b" }], align: "center", pageBreak: true },
      { type: "p", heading: 2, runs: [{ text: "c" }], pageBreak: true },
      { type: "p", heading: 0, runs: [{ text: "d" }], list: { ordered: false, level: 0, numId: "1" }, pageBreak: true },
      { type: "table", rows: [{ cells: [{ blocks: [{ type: "p", heading: 0, runs: [{ text: "e" }] }], span: 1 }] }], pageBreak: true },
    ];
    const bytes = writeOdt(blocks, new Map(), { font: "Liberation Serif", size: 12 });
    const content = strFromU8(unzipSync(bytes)["content.xml"]!);
    expect(content).toContain('<style:paragraph-properties fo:text-align="center"/>');
    expect(content).toContain('<style:paragraph-properties fo:text-align="center" fo:break-before="page"/>');
    expect(content).toContain('table:style-name="TblBreak"');
    expect(pages(readOdt(bytes).blocks)).toEqual([
      ["a", false],
      ["b", true],
      ["c", true],
      ["d", true],
      ["[table]", true],
    ]);
  });
});

describe("page breaks in Word 97 and RTF files", () => {
  it("reads page-break characters, section starts and page break before in DOC", () => {
    const doc = readDoc(
      buildDoc({
        paras: [{ runs: ["First"], papx: sp(0x2407, 1) }, { runs: ["Ends"], mark: 0x0c }, { runs: ["Two"] }, { runs: [], mark: 0x0c }, { runs: ["Three"] }, { runs: ["Own"], papx: sp(0x2407, 1) }],
      }),
    );
    expect(pages(doc.blocks)).toEqual([
      ["First", false],
      ["Ends", false],
      ["Two", true],
      ["Three", true],
      ["Own", true],
    ]);
    // Section breaks: a continuous one starts no page, a new-page one does.
    const sections = readDoc(buildDoc({ paras: [{ runs: ["A"], mark: 0x0c }, { runs: ["B"], mark: 0x0c }, { runs: ["C"] }], sections: [{ cp: 2, bkc: 0 }, { cp: 4, bkc: 2 }] }));
    expect(pages(sections.blocks)).toEqual([
      ["A", false],
      ["B", false],
      ["C", true],
    ]);
  });

  it("reads \\page, \\pagebb and section breaks in RTF", () => {
    const rtf = String.raw`{\rtf1\ansi One\par\page Two\par Three\sect\sectd\sbknone Four\sect\sectd Five\par\pard\pagebb Six\par\pard Seven\par}`;
    expect(pages(readRtf(Uint8Array.from(rtf, (c) => c.charCodeAt(0))).blocks)).toEqual([
      ["One", false],
      ["Two", true],
      ["Three", false],
      ["Four", false],
      ["Five", true],
      ["Six", true],
      ["Seven", false],
    ]);
  });
});

describe("page breaks in HTML and on the editable page", () => {
  it("reads page-break marks and CSS breaks, but not plain rules or breaks in cells", () => {
    const html = [
      '<h1 style="page-break-before: always">Title</h1>',
      "<p>a</p>",
      PAGE_BREAK_HTML,
      "<p>b</p><hr><p>c</p>",
      "<p class=MsoNormal>d<br clear=all style='mso-special-character:line-break;page-break-before:always'>e</p>",
      '<h2 style="break-before: page">Chapter</h2>',
      '<div style="break-after: page">f</div><p>g</p>',
      '<ul style="break-before: page"><li>h</li></ul>',
      '<table><tr><td>i<hr style="break-after: page">j</td></tr></table>',
      PAGE_BREAK_HTML,
    ].join("");
    expect(pages(htmlToDocxModel(html).blocks)).toEqual([
      ["Title", false],
      ["a", false],
      ["b", true],
      ["c", false],
      ["d", false],
      ["e", true],
      ["Chapter", true],
      ["f", false],
      ["g", true],
      ["h", true],
      ["[table]", false],
      ["", true],
    ]);
  });

  it("puts a mark before each block that starts a page, ending lists and grouped quotes, and reads it back", () => {
    const blocks: Block[] = [
      { type: "p", heading: 0, runs: [{ text: "a" }] },
      { type: "p", heading: 0, runs: [{ text: "one" }], list: { ordered: true, level: 0, numId: "1" } },
      { type: "p", heading: 0, runs: [{ text: "two" }], list: { ordered: true, level: 0, numId: "1" }, pageBreak: true },
      { type: "p", heading: 0, runs: [{ text: "q1" }], quote: true },
      { type: "p", heading: 0, runs: [{ text: "q2" }], quote: true, pageBreak: true },
      { type: "p", heading: 0, runs: [], pageBreak: true },
    ];
    const html = blocksToEditorHtml(blocks, () => null);
    expect(html).toBe(`<p>a</p><ol><li>one</li></ol>${PAGE_BREAK_HTML}<ol><li>two</li></ol><blockquote><p>q1</p></blockquote>${PAGE_BREAK_HTML}<blockquote><p>q2</p></blockquote>${PAGE_BREAK_HTML}<p><br></p>`);
    expect(pages(editorHtmlToModel(html).blocks)).toEqual([
      ["a", false],
      ["one", false],
      ["two", true],
      ["q1", false],
      ["q2", true],
      ["", true],
    ]);
    // A break at the very start of the page is kept: the document starts with an empty page.
    expect(pages(editorHtmlToModel(`${PAGE_BREAK_HTML}<p>x</p>`).blocks)).toEqual([["x", true]]);
  });
});
