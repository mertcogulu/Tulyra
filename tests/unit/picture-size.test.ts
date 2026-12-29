import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { blocksToEditorHtml, editorHtmlToModel } from "../../tools/office/doc-editor";
import { docxToHtml, readDocx, type Block, type Run } from "../../tools/office/docx";
import { writeDocx } from "../../tools/office/docx-writer";
import { htmlToDocxModel } from "../../tools/office/html-to-docx";
import { readOdt, writeOdt } from "../../tools/office/odt";
import { lengthPx, pictureSize, savedSize } from "../../tools/office/picture-size";
import { readRtf } from "../../tools/office/rtf";

// 2×1 PNG.
const B64 = "iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAIAAAB7QOjdAAAADUlEQVR4nGP4zwAE/wEHAAH/4iOeWQAAAABJRU5ErkJggg==";
const PNG = Uint8Array.from(atob(B64), (c) => c.charCodeAt(0));
const media = new Map([["a", PNG]]);
const o = { font: "Calibri", size: 11, title: "T" };
const pic = (size: { width?: number; height?: number } = {}): Block => ({ type: "p", heading: 0, runs: [{ text: "", image: { path: "a", alt: "Leaf", ...size } }] });
const sizes = (blocks: Block[]) => blocks.flatMap((b) => (b.type === "p" ? b.runs : [])).filter((r): r is Run & { image: NonNullable<Run["image"]> } => !!r.image).map((r) => [r.image.width, r.image.height]);
const change = (bytes: Uint8Array, part: string, f: (xml: string) => string) => {
  const parts = unzipSync(bytes);
  return zipSync({ ...parts, [part]: strToU8(f(strFromU8(parts[part]!))) });
};

describe("the size of pictures in documents", () => {
  const blocks = [pic({ width: 200, height: 50 }), pic(), pic({ width: 60.5, height: 90.25 }), pic({ width: 6040, height: 3020 })];

  it("is kept in DOCX and ODT files, no wider than the text", () => {
    // A4 with margins of 2.5 cm, or the writer's own page, is about 604 pixels wide.
    const docx = sizes(readDocx(writeDocx(blocks, media, o)).blocks);
    const odt = sizes(readOdt(writeOdt(blocks, media, o)).blocks);
    for (const got of [docx, odt]) {
      expect(got.map((s) => s.map((v) => v && Math.round(v * 4) / 4)).slice(0, 3)).toEqual([[200, 50], [undefined, undefined], [60.5, 90.25]]);
      expect(got[3]![0]).toBeLessThan(700);
      expect(got[3]![0]! / got[3]![1]!).toBeCloseTo(2, 1);
    }
    // One picture used twice is stored once, at both sizes.
    expect(Object.keys(unzipSync(writeDocx(blocks, media, o))).filter((k) => k.startsWith("word/media/"))).toHaveLength(1);
  });

  it("is kept on the editor's page and in HTML", () => {
    const html = blocksToEditorHtml(blocks, () => PNG);
    expect(html).toContain('alt="Leaf" width="200" height="50" style="aspect-ratio: 200 / 50">');
    expect(html).toContain('alt="Leaf"></p>');
    expect(sizes(editorHtmlToModel(html).blocks)).toEqual(sizes(blocks));
    expect(docxToHtml(readDocx(writeDocx(blocks, media, o)), { images: true })).toContain('alt="Leaf" width="200" height="50">');
  });

  it("is read from HTML in its attributes and styles", () => {
    const of = (attrs: string) => sizes(htmlToDocxModel(`<p><img src="data:image/png;base64,${B64}" ${attrs}></p>`).blocks)[0];
    expect(of('width="100"')).toEqual([100, 50]);
    expect(of('width="100" height="30" style="max-width: 5px; height: 1in"')).toEqual([100, 96]);
    expect(of('style="width:72pt"')).toEqual([96, 48]);
    for (const none of ["", 'width="50%"', 'style="width: 100%; height: auto"', 'width="0"', 'width="2" height="1"', 'width="-5"', 'width="1e9"']) expect(of(none)).toEqual([undefined, undefined]);
  });

  it("is read from RTF files with its scale", () => {
    const hex = [...PNG].map((b) => b.toString(16).padStart(2, "0")).join("");
    const rtf = (words: string) => sizes(readRtf(strToU8(`{\\rtf1 {\\pict\\pngblip${words} ${hex}}\\par}`)).blocks)[0];
    expect(rtf("\\picwgoal3000\\pichgoal1500\\picscalex50\\picscaley100")).toEqual([100, 100]);
    expect(rtf("\\picwgoal30\\pichgoal15")).toEqual([undefined, undefined]);
    expect(rtf("")).toEqual([undefined, undefined]);
  });

  it("goes by the whole picture when the file shows a part of it", () => {
    const docx = change(writeDocx([pic({ width: 100, height: 50 })], media, o), "word/document.xml", (x) => x.replace("<a:stretch>", '<a:srcRect l="25000" r="25000" b="50000"/><a:stretch>'));
    expect(sizes(readDocx(docx).blocks)).toEqual([[200, 100]]);
    const odt = change(writeOdt([pic({ width: 100, height: 100 })], media, o), "content.xml", (x) => x.replace(/(style:name="fr1"[^>]*><style:graphic-properties)/, '$1 fo:clip="rect(0cm, 0.01cm, 0cm, 0cm)"'));
    expect(sizes(readOdt(odt).blocks).map((s) => s.map((v) => Math.round(v!)))).toEqual([[100, 50]]);
  });

  it("is read from older drawings, and not from groups", () => {
    const vml = (style: string, group = false) =>
      sizes(
        readDocx(
          change(writeDocx([pic()], media, o), "word/document.xml", (x) =>
            x.replace(/<w:drawing>.*?r:embed="([^"]+)".*?<\/w:drawing>/, (_, id) => `<w:pict xmlns:v="urn:schemas-microsoft-com:vml">${group ? "<v:group>" : ""}<v:shape style="${style}"><v:imagedata r:id="${id}"/></v:shape>${group ? "</v:group>" : ""}</w:pict>`),
          ),
        ).blocks,
      )[0];
    expect(vml("position:absolute;width:150pt;height:75pt")).toEqual([200, 100]);
    expect(vml("width:150pt;height:75pt", true)).toEqual([undefined, undefined]);
  });

  it("has limits", () => {
    expect(pictureSize(1e9, 1, null)).toEqual({ width: 20_000, height: 1 });
    expect([pictureSize(NaN, 5, null), pictureSize(Infinity, 5, null), pictureSize(5, undefined, null), pictureSize(undefined, undefined, { width: 5, height: 5 })]).toEqual([undefined, undefined, undefined, undefined]);
    expect([lengthPx("5"), lengthPx("5", true), lengthPx("1in"), lengthPx("50%", true), lengthPx("calc(1px)")]).toEqual([undefined, 5, 96, undefined, undefined]);
    expect(savedSize({}, { width: 1000, height: 10 }, 500)).toEqual({ width: 500, height: 5 });
  });
});
