import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { loadDocument } from "@/tools/office/doc-editor";
import { readDocx, type Block } from "@/tools/office/docx";
import { writeDocx } from "@/tools/office/docx-writer";
import { readOdt, writeOdt } from "@/tools/office/odt";
import { DEFAULT_PAGE, withMargins } from "@/tools/office/page-setup";
import { rowLine, runningCss, tidyRunning, type RunningText } from "@/tools/office/running-text";

const blocks: Block[] = [{ type: "p", heading: 0, runs: [{ text: "Hello" }] }];
const O = { font: "Calibri", size: 11 };
const FULL: RunningText = { header: { left: "Report <1> & more", right: "2026" }, footer: { left: "Tulyra", center: "Page {page} of {pages}", right: "Draft" }, skipFirst: true };

/** A file with one of its parts changed. */
const patch = (bytes: Uint8Array, name: string, change: (s: string) => string) => {
  const files = unzipSync(bytes);
  files[name] = strToU8(change(strFromU8(files[name]!)));
  return zipSync(files);
};
const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
/** A DOCX whose footer holds the given XML. */
const withFooter = (xml: string) => patch(writeDocx(blocks, new Map(), { ...O, running: { footer: { left: "x" } } }), "word/footer1.xml", () => `<w:ftr ${W}>${xml}</w:ftr>`);
const footer = (xml: string) => readDocx(withFooter(xml)).running?.footer;
const run = (s: string) => `<w:r><w:t>${s}</w:t></w:r>`;
const char = (type: string) => `<w:r><w:fldChar w:fldCharType="${type}"/></w:r>`;
const field = (code: string, result: string) => `${char("begin")}<w:r><w:instrText> ${code} </w:instrText></w:r>${char("separate")}${run(result)}${char("end")}`;

describe("headers and footers", () => {
  it("drops empty parts and lines", () => {
    expect(tidyRunning({ header: { left: "  " }, skipFirst: true })).toBeUndefined();
    expect(tidyRunning({ header: { left: " a \n b ", center: "" }, footer: {}, skipFirst: false })).toEqual({ header: { left: "a b" } });
  });

  it("keeps them in DOCX files, and writes none without them", () => {
    const bytes = writeDocx(blocks, new Map(), { ...O, running: FULL });
    expect(readDocx(bytes).running).toEqual(FULL);
    expect(loadDocument(bytes, "a.docx").running).toEqual(FULL);
    const files = unzipSync(bytes);
    expect(strFromU8(files["word/footer1.xml"]!)).toContain('<w:fldSimple w:instr=" NUMPAGES ">');
    expect(strFromU8(files["[Content_Types].xml"]!)).toContain("/word/header1.xml");
    for (const only of [{ footer: { right: "{page}" } }, { header: { center: "Mid" } }] as RunningText[]) expect(readDocx(writeDocx(blocks, new Map(), { ...O, running: only })).running).toEqual(only);
    const plain = writeDocx(blocks, new Map(), O);
    expect(Object.keys(unzipSync(plain)).some((n) => /header|footer/.test(n))).toBe(false);
    expect(readDocx(plain).running).toBeUndefined();
  });

  it("keeps them in ODT files, with the text where it is without them", () => {
    for (const page of [DEFAULT_PAGE, withMargins(DEFAULT_PAGE, "narrow")]) {
      const doc = readOdt(writeOdt(blocks, new Map(), { ...O, page, running: FULL }));
      expect(doc.running).toEqual(FULL);
      for (const side of ["top", "bottom", "left"] as const) expect(doc.page![side]).toBeCloseTo(page[side], 0);
    }
    expect(readOdt(writeOdt(blocks, new Map(), O)).running).toBeUndefined();
  });

  it("reads Word's own footers: fields, tab stops from the paragraph or alignment, content controls", () => {
    expect(footer(`<w:p><w:pPr><w:jc w:val="center"/></w:pPr>${run("Page ")}${field("PAGE \\* MERGEFORMAT", "7")}${run(" of ")}${field("NUMPAGES", "9")}</w:p>`)).toEqual({ center: "Page {page} of {pages}" });
    expect(footer(`<w:sdt><w:sdtContent><w:p><w:pPr><w:jc w:val="right"/></w:pPr><w:fldSimple w:instr=" PAGE ">${run("3")}</w:fldSimple></w:p></w:sdtContent></w:sdt>`)).toEqual({ right: "{page}" });
    // Other fields keep the result the file holds.
    expect(footer(`<w:p>${field('DATE \\@ "yyyy"', "2026")}</w:p>`)).toEqual({ left: "2026" });
    const tab = "<w:r><w:tab/></w:r>";
    expect(footer(`<w:p><w:pPr><w:tabs><w:tab w:val="right" w:pos="9000"/></w:tabs></w:pPr>${run("A")}${tab}${run("B")}</w:p>`)).toEqual({ left: "A", right: "B" });
    expect(footer(`<w:p>${run("A")}${tab}${run("B")}</w:p>`)).toEqual({ left: "A B" });
    expect(footer(`<w:p>${run("A")}<w:r><w:ptab w:relativeTo="margin" w:alignment="center" w:leader="none"/></w:r>${run("B")}</w:p>`)).toEqual({ left: "A", center: "B" });
    const cell = (s: string) => `<w:tc><w:p>${run(s)}</w:p></w:tc>`;
    expect(footer(`<w:tbl><w:tr>${cell("A")}${cell("B")}</w:tr></w:tbl><w:p/>`)).toEqual({ left: "A", right: "B" });
  });

  it("takes tab stops from the paragraph's style, less those cleared", () => {
    const styled = (own: string) =>
      readDocx(
        patch(withFooter(`<w:p><w:pPr><w:pStyle w:val="Footer"/>${own}</w:pPr><w:r><w:tab/></w:r>${run("B")}</w:p>`), "word/styles.xml", (s) =>
          s.replace("</w:styles>", '<w:style w:type="paragraph" w:styleId="Footer"><w:pPr><w:tabs><w:tab w:val="center" w:pos="4536"/><w:tab w:val="right" w:pos="9072"/></w:tabs></w:pPr></w:style></w:styles>'),
        ),
      ).running?.footer;
    expect(styled("")).toEqual({ center: "B" });
    expect(styled('<w:tabs><w:tab w:val="clear" w:pos="4536"/></w:tabs>')).toEqual({ right: "B" });
  });

  it("takes an ODT's from the page style after one for the first page", () => {
    const bytes = patch(patch(writeOdt(blocks, new Map(), { ...O, running: { footer: { center: "{page}" } } }), "styles.xml", (s) =>
      s.replace("<office:master-styles>", '<office:master-styles><style:master-page style:name="First" style:page-layout-name="pm1" style:next-style-name="Standard"/>'),
    ), "content.xml", (s) => s.replace(/<text:p text:style-name="[^"]*"/, '<text:p text:style-name="PF"').replace("<office:automatic-styles>", '<office:automatic-styles><style:style style:name="PF" style:family="paragraph" style:master-page-name="First"/>'));
    expect(readOdt(bytes).running).toEqual({ footer: { center: "{page}" }, skipFirst: true });
  });

  it("lays table cells out as a line", () => {
    expect(rowLine([{ left: "a" }, { right: "b" }, { center: "c" }])).toEqual({ left: "a", center: "b", right: "c" });
    expect(rowLine([{ left: "a" }, { left: "b" }, {}, { left: "c" }])).toEqual({ left: "a b c" });
  });

  it("makes margin boxes for print, with nothing in the text able to leave them", () => {
    expect(runningCss(undefined, "9pt serif")).toEqual({ boxes: "", first: "" });
    const css = runningCss({ header: { left: 'a"</style>\\' }, footer: { center: "{page} / {pages}" }, skipFirst: true }, "9pt serif");
    expect(css.boxes).toBe('@top-left{content:"a\\22 \\3c /style>\\5c ";font:9pt serif;color:#444}@bottom-center{content:counter(page) " / " counter(pages);font:9pt serif;color:#444}');
    expect(css.first).toBe("@page:first{@top-left{content:none}@bottom-center{content:none}}");
  });
});
