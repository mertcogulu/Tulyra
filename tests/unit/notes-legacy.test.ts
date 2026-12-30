import { describe, expect, it } from "vitest";
import { readDoc } from "@/tools/office/doc";
import { docxToText, type Block } from "@/tools/office/docx";
import { MAX_DOC_NOTE } from "@/tools/office/notes";
import { readRtf } from "@/tools/office/rtf";
import { BOLD, buildDoc, IN_TABLE, sp, type TP } from "./doc-builder";

const rtf = (s: string) => readRtf(Uint8Array.from(`{\\rtf1\\ansi\\ansicpg1254{\\fonttbl{\\f0\\fcharset162 Arial;}{\\f1\\fcharset204 Arial Cyr;}}${s}}`, (c) => c.charCodeAt(0)));
/** Paragraph texts with each note as [text] or [end: text]. */
const flat = (blocks: Block[]): string[] =>
  blocks.flatMap((b) => (b.type === "p" ? [b.runs.map((r) => (r.note ? `[${r.note.end ? "end: " : ""}${r.note.text}]` : r.text)).join("")] : b.rows.flatMap((row) => row.cells.flatMap((c) => flat(c.blocks)))));

describe("RTF notes", () => {
  it("are read where their numbers stand, with several paragraphs, and leave the text's formatting alone", () => {
    const doc = rtf(`\\pard\\qc One{\\super\\chftn{\\footnote\\pard\\plain\\ql {\\super\\chftn} Not \\'fe\\tab x\\par Second {\\b bold} line\\par}} then\\par \\pard Next{\\super\\chftn}{\\footnote\\ftnalt\\pard {\\super\\chftn}\\f1 \\'cf\\'e0\\par}.\\par`);
    expect(flat(doc.blocks)).toEqual(["One[Not ş\tx\nSecond bold line] then", "Next[end: Па]."]);
    expect(doc.blocks[0]).toMatchObject({ align: "center" });
    expect(docxToText(doc)).toBe("One then\nNext.\n");
  });

  it("are read in tables, at the end without a paragraph mark, and with links; empty ones and those in headers are left out", () => {
    expect(flat(rtf("\\trowd\\cellx1\\pard\\intbl A{\\footnote In a cell}\\cell\\row\\pard\\par").blocks)).toEqual(["A[In a cell]"]);
    expect(flat(rtf('X{\\footnote See {\\field{\\*\\fldinst HYPERLINK "https://example.com/"}{\\fldrslt the page}}.}').blocks)).toEqual(["X[See the page.]"]);
    const doc = rtf("{\\header Head{\\footnote No}}Y{\\footnote {\\super\\chftn} }\\par");
    expect(flat(doc.blocks)).toEqual(["Y"]);
    expect(doc.running).toEqual({ header: { left: "Head" } });
  });
});

describe("DOC notes", () => {
  const p = (text: string, papx?: number[], mark?: number): TP => ({ runs: [text], papx, mark });
  /** A note's automatic number: character 2, special. */
  const REF: [string, number[]] = ["\u0002", sp(0x0855, 1)];
  const note = (text: string): TP => ({ runs: [REF, ` ${text}`] });

  it("are read from their stories, beside headers, and stay out of the text", () => {
    const doc = readDoc(
      buildDoc({
        paras: [{ runs: ["One", REF, " two", REF, "."] }, { runs: ["Own", "*"] }],
        footnotes: [{ cp: 3, paras: [note("First"), p("second line")] }, { cp: 14, paras: [{ runs: ["* Marked ", ["bold", BOLD]] }] }],
        stories: [[], [], [], [], [], [], [], [p("Head")], [], [], [], []],
        endnotes: [{ cp: 8, paras: [note("See \u0013 HYPERLINK \"https://example.com/\" \u0014the page\u0015")] }],
      }),
    );
    expect(flat(doc.blocks)).toEqual(["One[First\nsecond line] two[end: See the page].", "Own[* Marked bold]"]);
    expect(doc.running).toEqual({ header: { left: "Head" } });
    expect(docxToText(doc)).toBe("One two.\nOwn\n");
  });

  it("are read in table cells", () => {
    const doc = readDoc(buildDoc({ paras: [{ runs: ["A", REF], papx: IN_TABLE, mark: 7 }, p("", [...IN_TABLE, ...sp(0x2417, 1)], 7), p("End")], footnotes: [{ cp: 1, paras: [note("In a cell")] }] }));
    expect(flat(doc.blocks)).toEqual(["A[In a cell]", "End"]);
  });

  it("leave out hidden and deleted text as the main text does, also when a style hides it", () => {
    const styles = [
      { sti: 0, stk: 1 as const, name: "Normal" },
      { sti: 0xffe, stk: 1 as const, base: 0, name: "Secret", chpx: sp(0x083c, 1) },
      ...Array.from({ length: 8 }, () => null),
      { sti: 65, stk: 2 as const, name: "Default Paragraph Font" },
      { sti: 0xffe, stk: 2 as const, base: 10, name: "Quiet", chpx: sp(0x083c, 1) },
    ];
    const parts: TP["runs"] = ["Seen", [" own", sp(0x083c, 1)], [" style", sp(0x4a30, 11, 0)], [" gone", [...sp(0x0800, 1), ...sp(0x083c, 0)]], [" end", sp(0x083c, 0)]];
    const doc = readDoc(
      buildDoc({
        styles,
        paras: [{ runs: ["Text", REF, ...parts.slice(1)] }],
        footnotes: [{ cp: 4, paras: [{ runs: [REF, ...parts] }, { runs: ["All of it", [" but this", sp(0x083c, 0)]], istd: 1 }] }],
        stories: [[], [], [], [], [], [], [], [{ runs: parts }], [], [], [], []],
      }),
    );
    expect(flat(doc.blocks)).toEqual(["Text[Seen end\n but this] end"]);
    expect(doc.running).toEqual({ header: { left: "Seen end" } });
  });

  it("stop at a note's limit, and at ranges that overlap or leave the story", () => {
    const long = "x".repeat(MAX_DOC_NOTE + 500);
    const doc = { paras: [{ runs: ["A", REF, "B", REF] }], footnotes: [{ cp: 1, paras: [p(long)] }, { cp: 3, paras: [p("Two")] }] };
    expect(flat(readDoc(buildDoc(doc)).blocks)).toEqual([`A[${long.slice(0, MAX_DOC_NOTE)}]B[Two]`]);
    const small = { paras: doc.paras, footnotes: [{ cp: 1, paras: [p("One")] }, { cp: 3, paras: [p("Two")] }] };
    expect(flat(readDoc(buildDoc({ ...small, noteStarts: [0, 4, 8] })).blocks)).toEqual(["A[One]B[Two]"]);
    expect(flat(readDoc(buildDoc({ ...small, noteStarts: [0, 8, 4] })).blocks)).toEqual(["A[One\nTwo]B"]);
    expect(flat(readDoc(buildDoc({ ...small, noteStarts: [0, 4, 4000] })).blocks)).toEqual(["A[One]B"]);
    expect(flat(readDoc(buildDoc({ ...small, noteStarts: [-3, 4, 8] })).blocks)).toEqual(["AB"]);
  });
});
