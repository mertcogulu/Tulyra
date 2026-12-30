import { describe, expect, it } from "vitest";
import { readDoc } from "@/tools/office/doc";
import type { Block, Run } from "@/tools/office/docx";
import { readRtf } from "@/tools/office/rtf";
import { ownColor } from "@/tools/office/text-color";
import { familyOfPostScript } from "@/tools/office/text-font";
import { BOLD, buildDoc, le16, sp, type TDoc } from "./doc-builder";

const runs = (blocks: Block[]) => blocks.flatMap((b) => (b.type === "p" ? [b.runs] : [])) as Run[][];
const size = (pt: number) => sp(0x4a43, ...le16(pt * 2));
const font = (n: number) => sp(0x4a4f, ...le16(n));
const LONG = "Most of the text is in this look. ";

describe("the look of DOC text", () => {
  const styles: TDoc["styles"] = [
    { sti: 0, stk: 1, name: "Normal", chpx: [...size(12), ...font(1)] },
    { sti: 1, stk: 1, base: 0, name: "heading 1", papx: sp(0x2640, 0), chpx: [...BOLD, ...size(20), ...sp(0x2a42, 9)] },
    { sti: 0xffe, stk: 2, name: "Loud", chpx: [...size(16), ...sp(0x2a42, 6)] },
    { sti: 0xffe, stk: 1, base: 0, name: "Small", chpx: size(9) },
  ];
  const fonts = ["Arial", "Times New Roman", "Georgia"];

  it("comes from styles and the text's own properties, the most common as the document's", () => {
    const doc = readDoc(
      buildDoc({
        fonts,
        styles,
        paras: [
          { istd: 1, runs: ["Head", ["ing", [...size(30), ...font(2)]]] },
          { runs: [LONG, ["Georgia 8", [...size(8), ...font(2)]], ["loud", sp(0x4a30, 2, 0)]] },
          { istd: 3, runs: ["Small"] },
        ],
      }),
    );
    expect(doc).toMatchObject({ size: 12, font: "Times New Roman" });
    expect(runs(doc.blocks)).toEqual([
      [{ text: "Head" }, { text: "ing", size: 30, font: "Georgia" }],
      [{ text: LONG }, { text: "Georgia 8", size: 8, font: "Georgia" }, { text: "loud", size: 16, color: "FF0000" }],
      [{ text: "Small", size: 9 }],
    ]);
  });

  it("is 10 points in the style sheet's font where nothing gives it, and survives a missing or damaged font table", () => {
    const paras = [{ runs: [LONG, ["big", size(14)] as [string, number[]], ["odd", font(99)] as [string, number[]]] }];
    const doc = readDoc(buildDoc({ fonts, defaultFont: 2, paras }));
    expect(doc).toMatchObject({ size: 10, font: "Georgia" });
    expect(runs(doc.blocks)).toEqual([[{ text: LONG }, { text: "big", size: 14 }, { text: "odd" }]]);
    expect(readDoc(buildDoc({ paras })).font).toBeUndefined();
  });

  it("has the colours of the palette, of 24 bits, highlights and shading", () => {
    const ref = (r: number, g: number, b: number, auto = 0) => [r, g, b, auto];
    const shd = (front: number[], back: number[], pattern: number) => sp(0xca71, 10, ...front, ...back, ...le16(pattern));
    const AUTO = ref(0, 0, 0, 0xff);
    const parts: [string, number[], Partial<Run>][] = [
      ["a", sp(0x2a42, 2), { color: "0000FF" }],
      ["b", sp(0x6870, 0xc0, 0x10, 0x05, 0), { color: "C01005" }],
      ["c", [...sp(0x2a42, 6), ...sp(0x6870, ...AUTO)], {}],
      ["d", sp(0x2a42, 1), {}],
      ["e", [...sp(0x2a42, 1), ...sp(0x2a0c, 7)], { color: "000000", highlight: "FFFF00" }],
      ["f", shd(AUTO, ref(1, 2, 3), 0), { highlight: "010203" }],
      ["g", shd(ref(9, 9, 9), AUTO, 1), { highlight: "090909" }],
      ["h", shd(AUTO, AUTO, 0), {}],
      ["i", sp(0x4866, ...le16(16 << 5)), { highlight: "C0C0C0" }],
    ];
    const doc = readDoc(buildDoc({ paras: parts.map(([t, g]) => ({ runs: [[t, g]] })) }));
    expect(runs(doc.blocks)).toEqual(parts.map(([text, , look]) => [{ text, ...look }]));
  });
});

describe("the colours of RTF text", () => {
  it("line breaks macOS writes as separators are line breaks", () => {
    expect(runs(readRtf(Uint8Array.from("{\\rtf1\\ansi one\\uc0\\u8232 two}", (c) => c.charCodeAt(0))).blocks)).toEqual([[{ text: "one\ntwo" }]]);
  });

  const rtf = (s: string) => runs(readRtf(Uint8Array.from(`{\\rtf1\\ansi{\\colortbl ;\\red192\\green0\\blue0;\\red255\\green255\\blue0;\\red0\\green0\\blue0;\\red5\\green99\\blue193;}${s}}`, (c) => c.charCodeAt(0))).blocks);

  it("come from the colour table, end with their group and \\plain, and leave black out", () => {
    expect(rtf("a{\\cf1 b}\\highlight2 c\\highlight0 d\\cf1\\chcbpat2 e\\plain f\\cb2 g\\cb0\\cf3 h\\cf0 i\\cf77 j")).toEqual([
      [{ text: "a" }, { text: "b", color: "C00000" }, { text: "c", highlight: "FFFF00" }, { text: "d" }, { text: "e", color: "C00000", highlight: "FFFF00" }, { text: "f" }, { text: "g", highlight: "FFFF00" }, { text: "hij" }],
    ]);
  });

  it("leave out white behind text, and the fonts have their families' names", () => {
    const doc = readRtf(Uint8Array.from("{\\rtf1\\ansi\\deff0{\\fonttbl{\\f0 Georgia;}{\\f1 ArialMT;}{\\f2 TimesNewRomanPS-BoldMT;}}{\\colortbl;\\red255\\green255\\blue255;}Most of it here \\f1\\cb1 a\\f2 b}", (c) => c.charCodeAt(0)));
    expect(runs(doc.blocks)).toEqual([[{ text: "Most of it here " }, { text: "a", font: "Arial" }, { text: "b", font: "Times New Roman" }]]);
    expect(["Georgia-Bold", "Gill Sans MT", "HelveticaNeue", "MT", "Segoe UI"].map(familyOfPostScript)).toEqual(["Georgia", "Gill Sans MT", "Helvetica Neue", "MT", "Segoe UI"]);
  });

  it("leave out the usual colour of links, but not of other text", () => {
    expect(rtf('{\\field{\\*\\fldinst HYPERLINK "https://example.com/"}{\\fldrslt\\cf4 link}}\\cf4 text')).toEqual([[{ text: "link", href: "https://example.com/" }, { text: "text", color: "0563C1" }]]);
    expect(ownColor("C00000", undefined, true)).toBe("C00000");
  });
});
