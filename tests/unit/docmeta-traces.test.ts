import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { cleanDocument, readDocument } from "@/tools/privacy/docmeta";

const pack = (files: Record<string, string>) => zipSync(Object.fromEntries(Object.entries(files).map(([k, v]) => [k, strToU8(v)])));
const all = { keepTitle: false, removeThumbnail: true };
const TYPES = { "[Content_Types].xml": "<Types></Types>" };
const text = (b: Uint8Array, p: string) => strFromU8(unzipSync(b)[p]!);

describe("traces outside the document properties", () => {
  it("removes the folder and the name in a workbook", () => {
    const book = (path: string, user: string) =>
      `<workbook><fileVersion appName="xl"/><fileSharing readOnlyRecommended="1"${user}/><mc:AlternateContent><mc:Choice Requires="x15">${path}</mc:Choice></mc:AlternateContent><sheets><sheet name="A" r:id="rId1"/></sheets></workbook>`;
    const file = pack({ ...TYPES, "xl/workbook.xml": book('<x15ac:absPath url="C:\\Users\\ayse\\Ara&amp;Gel\\" xmlns:x15ac="u"/>', ' userName="Ayşe"') });
    expect(readDocument(file).properties).toEqual([
      { part: "xl/workbook.xml", name: "absPath", value: "C:\\Users\\ayse\\Ara&Gel\\" },
      { part: "xl/workbook.xml", name: "userName", value: "Ayşe" },
    ]);
    const { bytes, removed } = cleanDocument(file, all);
    expect(removed).toBe(2);
    expect(text(bytes, "xl/workbook.xml")).toBe(book("", ""));
  });

  it("removes the template's path with the setting that uses it", () => {
    const rel = (kind: string, target: string) => `<Relationship Id="rId1" Type="http://x/${kind}" Target="${target}" TargetMode="External"/>`;
    const file = pack({
      ...TYPES,
      "word/settings.xml": '<w:settings><w:zoom w:percent="100"/><w:attachedTemplate r:id="rId1"/></w:settings>',
      "word/glossary/settings.xml": '<w:settings><w:attachedTemplate r:id="rId1"/></w:settings>',
      "word/glossary/_rels/settings.xml.rels": `<Relationships>${rel("attachedTemplate", "file:///C:\\Users\\ayse\\b.dotm")}</Relationships>`,
      "word/_rels/settings.xml.rels": `<Relationships>${rel("attachedTemplate", "file:///C:\\Users\\ayse\\a.dotm")}${rel("other", "b")}</Relationships>`,
    });
    expect(readDocument(file).properties.map((p) => p.value)).toEqual(["file:///C:\\Users\\ayse\\b.dotm", "file:///C:\\Users\\ayse\\a.dotm"]);
    const { bytes } = cleanDocument(file, all);
    expect(text(bytes, "word/glossary/settings.xml")).toBe("<w:settings></w:settings>");
    expect(text(bytes, "word/glossary/_rels/settings.xml.rels")).toBe("<Relationships></Relationships>");
    expect(text(bytes, "word/settings.xml")).toBe('<w:settings><w:zoom w:percent="100"/></w:settings>');
    expect(text(bytes, "word/_rels/settings.xml.rels")).toBe(`<Relationships>${rel("other", "b")}</Relationships>`);
  });

  it("empties the printer in OpenDocument files and keeps a title with a dollar sign", () => {
    const item = (name: string, v: string) => `<config:config-item config:name="${name}" config:type="string">${v}</config:config-item>`;
    const file = pack({
      mimetype: "application/vnd.oasis.opendocument.text",
      "settings.xml": `<s>${item("PrinterName", "Office-3")}${item("PrinterSetup", "abcd")}${item("Zoom", "100")}</s>`,
      "meta.xml": "<office:document-meta><office:meta><dc:title>Cost $&amp; $' more</dc:title><dc:creator>A</dc:creator></office:meta></office:document-meta>",
      "content.xml": "<c/>",
      "styles.xml": "<s><dc:creator>Header Person</dc:creator></s>",
    });
    expect(readDocument(file).reviewAuthors).toEqual(["Header Person"]);
    const { bytes, removed } = cleanDocument(file, { ...all, keepTitle: true });
    expect(removed).toBe(3);
    expect(text(bytes, "settings.xml")).toBe(`<s>${item("PrinterName", "")}${item("PrinterSetup", "")}${item("Zoom", "100")}</s>`);
    expect(text(bytes, "meta.xml")).toBe("<office:document-meta><office:meta><dc:title>Cost $&amp; $' more</dc:title></office:meta></office:document-meta>");
  });

  it("names reviewers of headers and notes, and reads impossible characters", () => {
    const file = pack({ ...TYPES, "word/header1.xml": '<w:ins w:author="H"/>', "word/footnotes.xml": '<w:del w:author="N &#99999999;"/>', "docProps/core.xml": "<c><dc:creator>A&#x110000;</dc:creator></c>" });
    expect(readDocument(file).reviewAuthors.sort()).toEqual(["H", "N"]);
    expect(readDocument(file).properties[0]!.value).toBe("A");
  });
});
