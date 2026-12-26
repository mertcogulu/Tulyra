import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { readDoc } from "@/tools/office/doc";
import { loadDocument } from "@/tools/office/doc-editor";
import { readDocx, type Block } from "@/tools/office/docx";
import { writeDocx } from "@/tools/office/docx-writer";
import { readOdt, writeOdt } from "@/tools/office/odt";
import { DEFAULT_PAGE, marginsOf, paperOf, textWidth, tidyPage, withMargins, withPaper, type PageSetup } from "@/tools/office/page-setup";
import { readRtf } from "@/tools/office/rtf";
import { buildDoc, le16, sp } from "./doc-builder";

const blocks: Block[] = [{ type: "p", heading: 0, runs: [{ text: "Hello" }] }];
const LETTER_LANDSCAPE_NARROW: PageSetup = { width: 792, height: 612, top: 36, right: 36, bottom: 36, left: 36 };
const O = { font: "Calibri", size: 11 };
const ascii = (s: string) => Uint8Array.from(s, (c) => c.charCodeAt(0));
const docXml = (bytes: Uint8Array) => strFromU8(unzipSync(bytes)["word/document.xml"]!);

describe("page setup helpers", () => {
  it("names papers and margin presets in either orientation", () => {
    expect(paperOf(DEFAULT_PAGE)).toEqual({ paper: "a4", landscape: false });
    expect(marginsOf(DEFAULT_PAGE)).toBe("normal");
    expect(paperOf(LETTER_LANDSCAPE_NARROW)).toEqual({ paper: "letter", landscape: true });
    expect(marginsOf(LETTER_LANDSCAPE_NARROW)).toBe("narrow");
    expect(paperOf({ ...DEFAULT_PAGE, width: 500 })).toBeNull();
    expect(marginsOf({ ...DEFAULT_PAGE, left: 50 })).toBeNull();
  });

  it("turns the paper with its margins, and applies presets as listed", () => {
    const odd: PageSetup = { width: 595.3, height: 841.9, top: 10, right: 20, bottom: 30, left: 40 };
    // The left margin becomes the top one, as in Word.
    expect(withPaper(odd, "a4", true)).toEqual({ width: 841.9, height: 595.3, top: 40, right: 10, bottom: 20, left: 30 });
    expect(withPaper(withPaper(odd, "a4", true), "a4", false)).toEqual(odd);
    expect(withPaper(odd, "legal", false)).toMatchObject({ width: 612, height: 1008, top: 10, left: 40 });
    // A paper of the file's own keeps its size when turned.
    expect(withPaper({ ...odd, width: 500, height: 700 }, null, true)).toMatchObject({ width: 700, height: 500 });
    expect(withMargins(LETTER_LANDSCAPE_NARROW, "wide")).toEqual({ width: 792, height: 612, top: 72, right: 144, bottom: 72, left: 144 });
    expect(textWidth(DEFAULT_PAGE)).toBeCloseTo(451.3);
  });

  it("refuses pages that are not ones", () => {
    expect(tidyPage({ width: 595.3 })).toBeUndefined();
    expect(tidyPage({ width: 10, height: 800 })).toBeUndefined();
    expect(tidyPage({ width: 600, height: 800, left: 300, right: 300 })).toBeUndefined();
    expect(tidyPage({ width: 600, height: 800, top: -72 })).toEqual({ width: 600, height: 800, top: 72, right: 0, bottom: 0, left: 0 });
  });
});

describe("DOCX page setup", () => {
  it("writes and reads the paper, orientation and margins", () => {
    const bytes = writeDocx(blocks, new Map(), { ...O, page: LETTER_LANDSCAPE_NARROW });
    const xml = docXml(bytes);
    expect(xml).toContain('<w:pgSz w:w="15840" w:h="12240" w:orient="landscape"/>');
    expect(xml).toContain('<w:pgMar w:top="720" w:right="720" w:bottom="720" w:left="720"');
    expect(readDocx(bytes).page).toEqual(LETTER_LANDSCAPE_NARROW);
    // A4 with normal margins when none is given, as before.
    const plain = writeDocx(blocks, new Map(), O);
    expect(docXml(plain)).toContain('<w:pgSz w:w="11906" w:h="16838"/>');
    expect(readDocx(plain).page).toEqual(DEFAULT_PAGE);
  });

  it("sizes tables and pictures to the text width", () => {
    const table: Block = { type: "table", rows: [{ cells: [{ blocks, span: 1 }, { blocks, span: 1 }] }] };
    expect(docXml(writeDocx([table], new Map(), O))).toContain('<w:gridCol w:w="4513"/>');
    expect(docXml(writeDocx([table], new Map(), { ...O, page: LETTER_LANDSCAPE_NARROW }))).toContain('<w:gridCol w:w="7200"/>');
  });

  it("reads the first section's page, turning a landscape page given portrait sizes", () => {
    const files = unzipSync(writeDocx(blocks, new Map(), O));
    const xml = strFromU8(files["word/document.xml"]!).replace(
      /<w:sectPr>.*<\/w:sectPr>/,
      '<w:p><w:pPr><w:sectPr><w:pgSz w:w="12240" w:h="15840" w:orient="landscape"/><w:pgMar w:top="1440" w:right="1080" w:bottom="1440" w:left="1080"/></w:sectPr></w:pPr></w:p><w:sectPr><w:pgSz w:w="11906" w:h="16838"/></w:sectPr>',
    );
    files["word/document.xml"] = strToU8(xml);
    expect(readDocx(zipSync(files)).page).toEqual({ width: 792, height: 612, top: 72, right: 54, bottom: 72, left: 54 });
    // No sectPr: no page.
    files["word/document.xml"] = strToU8(xml.replace(/<w:sectPr>.*?<\/w:sectPr>/g, ""));
    expect(readDocx(zipSync(files)).page).toBeUndefined();
  });
});

describe("ODT page setup", () => {
  it("writes and reads the page layout", () => {
    const bytes = writeOdt(blocks, new Map(), { ...O, page: LETTER_LANDSCAPE_NARROW });
    const styles = strFromU8(unzipSync(bytes)["styles.xml"]!);
    expect(styles).toContain('fo:page-width="27.94cm" fo:page-height="21.59cm" style:print-orientation="landscape" fo:margin-top="1.27cm"');
    expect(strFromU8(unzipSync(bytes)["content.xml"]!)).toContain('style:width="25.4cm"');
    const page = readOdt(bytes).page!;
    expect(paperOf(page)).toEqual({ paper: "letter", landscape: true });
    expect(marginsOf(page)).toBe("narrow");
    // LibreOffice's A4 with 2 cm margins when none is given.
    expect(readOdt(writeOdt(blocks, new Map(), O)).page).toEqual({ width: 595.3, height: 841.9, top: 56.7, right: 56.7, bottom: 56.7, left: 56.7 });
  });

  it("follows the page style the first paragraph names", () => {
    const files = unzipSync(writeOdt(blocks, new Map(), O));
    const styles = strFromU8(files["styles.xml"]!)
      .replace("</office:automatic-styles>", '<style:page-layout style:name="pm2"><style:page-layout-properties fo:page-width="14.8cm" fo:page-height="21cm" fo:margin="1in"/></style:page-layout></office:automatic-styles>')
      .replace("</office:master-styles>", '<style:master-page style:name="Small" style:page-layout-name="pm2"/></office:master-styles>');
    files["styles.xml"] = strToU8(styles);
    const content = strFromU8(files["content.xml"]!)
      .replace("<office:automatic-styles>", '<office:automatic-styles><style:style style:name="First" style:family="paragraph" style:master-page-name="Small"/>')
      .replace(/<text:p text:style-name="[^"]*">Hello/, '<text:p text:style-name="First">Hello');
    files["content.xml"] = strToU8(content);
    expect(readOdt(zipSync(files)).page).toEqual({ width: 419.5, height: 595.3, top: 72, right: 72, bottom: 72, left: 72 });
  });
});

describe("DOC and RTF page setup", () => {
  it("reads the first section's paper and margins from a DOC", () => {
    const page = [...sp(0xb01f, ...le16(16838)), ...sp(0xb020, ...le16(11906)), ...sp(0xb021, ...le16(1134)), ...sp(0xb022, ...le16(1134)), ...sp(0x9023, ...le16(567)), ...sp(0x9024, ...le16(567))];
    expect(readDoc(buildDoc({ paras: [{ runs: ["Wide"] }], firstSection: page })).page).toEqual({ width: 841.9, height: 595.3, top: 28.4, right: 56.7, bottom: 28.4, left: 56.7 });
    // Word's defaults where the SEPX gives none: Letter, 1.25-inch sides.
    expect(readDoc(buildDoc({ paras: [{ runs: ["Plain"] }], firstSection: [] })).page).toEqual({ width: 612, height: 792, top: 72, right: 90, bottom: 72, left: 90 });
    expect(readDoc(buildDoc({ paras: [{ runs: ["None"] }] })).page).toBeUndefined();
  });

  it("reads an RTF's paper and margins, the first section's over the document's", () => {
    expect(readRtf(ascii("{\\rtf1\\paperw11906\\paperh16838\\margl1134\\margr1134\\margt1134\\margb1134 A\\par}")).page).toEqual({ width: 595.3, height: 841.9, top: 56.7, right: 56.7, bottom: 56.7, left: 56.7 });
    expect(readRtf(ascii("{\\rtf1\\landscape\\margl720 A\\par}")).page).toEqual({ width: 792, height: 612, top: 72, right: 90, bottom: 72, left: 36 });
    expect(readRtf(ascii("{\\rtf1\\paperw11906\\paperh16838\\sectd\\pgwsxn8391\\pghsxn11906\\marglsxn1440\\margrsxn1440 A\\sect\\sectd\\pgwsxn20000 B\\par}")).page).toEqual({ width: 419.6, height: 595.3, top: 72, right: 72, bottom: 72, left: 72 });
    expect(readRtf(ascii("{\\rtf1 A\\par}")).page).toBeUndefined();
  });

  it("hands an opened file's page to the editor", () => {
    expect(loadDocument(writeDocx(blocks, new Map(), { ...O, page: LETTER_LANDSCAPE_NARROW }), "a.docx").page).toEqual(LETTER_LANDSCAPE_NARROW);
    expect(loadDocument(ascii("<p>Hi</p>"), "a.html").page).toBeUndefined();
  });
});
