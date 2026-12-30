import { describe, expect, it } from "vitest";
import { readDoc } from "@/tools/office/doc";
import { docxToText } from "@/tools/office/docx";
import { readRtf } from "@/tools/office/rtf";
import { buildDoc, IN_TABLE, le16, sp, type TP } from "./doc-builder";

const rtf = (s: string) => readRtf(Uint8Array.from(`{\\rtf1\\ansi\\ansicpg1254{\\fonttbl{\\f0\\fcharset162 Arial;}}${s}}`, (c) => c.charCodeAt(0)));
const body = "Body\\par Next\\par";

describe("RTF headers and footers", () => {
  it("are read with page numbers and tab stops, and stay out of the text", () => {
    const doc = rtf(`\\titlepg{\\header\\pard\\tqc\\tx4536\\tqr\\tx9072 Rapor \\'fe\\tab\\tab {\\b 2026}\\par}{\\footer\\pard\\qc Page {\\field{\\*\\fldinst { PAGE  \\\\* MERGEFORMAT }}{\\fldrslt {7}}} / {\\field{\\*\\fldinst NUMPAGES}{\\fldrslt 9}}\\par}\\pard ${body}`);
    expect(doc.running).toEqual({ header: { left: "Rapor ş", right: "2026" }, footer: { center: "Page {page} / {pages}" }, skipFirst: true });
    expect(docxToText(doc).trim().split(/\n+/)).toEqual(["Body", "Next"]);
    expect(doc.blocks.every((b) => b.type === "p" && !b.align)).toBe(true);
  });

  it("take right-hand pages' where left ones differ, \\chpgn, table cells and several lines", () => {
    expect(rtf(`{\\headerl Left}{\\headerr Right\\line page \\chpgn}{\\footerf First}${body}`).running).toEqual({ header: { left: "Right page {page}" } });
    expect(rtf(`{\\footer\\trowd\\cellx1\\cellx2\\pard\\intbl A\\cell B\\cell\\row\\pard\\par}${body}`).running).toEqual({ footer: { left: "A", right: "B" } });
  });

  it("are the first section's, and none without them", () => {
    expect(rtf(`{\\header One}Body\\sect{\\header Two}Next\\par`).running).toEqual({ header: { left: "One" } });
    expect(rtf(`Body\\sect\\titlepg{\\header Two}Next\\par`).running).toBeUndefined();
    expect(rtf(body).running).toBeUndefined();
  });

  it("leave pictures out", () => {
    const doc = rtf(`{\\header Logo{\\pict\\pngblip 89504e470d0a1a0a00}\\par}${body}`);
    expect(doc.running).toEqual({ header: { left: "Logo" } });
    expect(doc.media).toEqual([]);
  });
});

describe("DOC headers and footers", () => {
  const p = (text: string, papx?: number[], mark?: number): TP => ({ runs: [text], papx, mark });
  /** Adds tab stops at two places: centred and right (sprmPChgTabsPapx). */
  const TABS = sp(0xc60d, 8, 0, 2, ...le16(4536), ...le16(9072), 1, 2);
  const none: TP[][] = [[], [], [], [], [], []];
  const doc = (section: TP[][], extra: number[] = []) => readDoc(buildDoc({ paras: [p("Body"), p("Next")], firstSection: extra, stories: [...none, ...section] }));

  it("are read from the header document, with fields and tab stops, and stay out of the text", () => {
    const d = doc([[p("Even")], [p("Report\t\t2026", TABS), p("")], [], [p("Page \u0013 PAGE \u00147\u0015 of \u0013 NUMPAGES \u00149\u0015", sp(0x2403, 1)), p("")], [p("First")], []], sp(0x300a, 1));
    expect(d.running).toEqual({ header: { left: "Report", right: "2026" }, footer: { center: "Page {page} of {pages}" }, skipFirst: true });
    expect(docxToText(d).trim().split(/\n+/)).toEqual(["Body", "Next"]);
  });

  it("take tab stops away, and table cells to the ends", () => {
    const clear = sp(0xc60d, 7, 1, ...le16(4536), 1, ...le16(9072), 2);
    expect(doc([[], [p("A\tB", clear)], [], [], [], []]).running).toEqual({ header: { left: "A", right: "B" } });
    const row: TP[] = [p("L", IN_TABLE, 7), p("R", IN_TABLE, 7), p("", [...IN_TABLE, ...sp(0x2417, 1)], 7), p("")];
    expect(doc([[], [], [], row, [], []]).running).toEqual({ footer: { left: "L", right: "R" } });
  });

  it("are none in a file without them", () => {
    expect(readDoc(buildDoc({ paras: [p("Body")] })).running).toBeUndefined();
    expect(doc([[], [], [], [], [], []], sp(0x300a, 1)).running).toBeUndefined();
  });
});
