import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { readDoc } from "@/tools/office/doc";
import { blocksToEditorHtml, cleanHtml, editorHtmlToModel } from "@/tools/office/doc-editor";
import { docxToHtml, docxToText, readDocx, type Block, type Run } from "@/tools/office/docx";
import { writeDocx } from "@/tools/office/docx-writer";
import { commentRun, initialsOf, numberNotes } from "@/tools/office/notes";
import { readOdt, writeOdt } from "@/tools/office/odt";
import { readRtf } from "@/tools/office/rtf";
import { buildDoc, sp, type TP } from "./doc-builder";

const p = (...runs: Run[]): Block => ({ type: "p", heading: 0, runs });
const none = new Map<string, Uint8Array>();
const opts = { font: "Arial", size: 11 };
const ANN = commentRun("Is <this> right?\nPlease check", "Ann & Co", "2026-03-04T05:06:07Z")!;
const BARE = commentRun("No name")!;
const BLOCKS: Block[] = [p({ text: "Before" }, ANN, { text: " after" }, { text: "", note: { text: "A note" } }), { type: "table", rows: [{ cells: [{ span: 1, blocks: [p({ text: "Cell" }, BARE)] }] }] }];
/** Text with each comment as [writer|date|text] and each note as [text]. */
const flat = (blocks: Block[]): string[] =>
  blocks.flatMap((b) =>
    b.type === "p"
      ? [b.runs.map((r) => (r.note?.comment ? `[${r.note.comment.author ?? ""}|${r.note.comment.date ?? ""}|${r.note.text}]` : r.note ? `[${r.note.text}]` : r.text)).join("")]
      : b.rows.flatMap((row) => row.cells.flatMap((c) => flat(c.blocks))),
  );
const FLAT = ["Before[Ann & Co|2026-03-04T05:06:07|Is <this> right?\nPlease check] after[A note]", "Cell[||No name]"];
const kept = (blocks: Block[]) => flat(blocks).filter(Boolean);

describe("comments", () => {
  it("are numbered apart from notes, with tidy writers and dates", () => {
    expect(numberNotes([{ text: "a", comment: {} }, { text: "b" }, { text: "c", comment: {} }]).map((n) => n.label)).toEqual(["#1", "1", "#2"]);
    expect(commentRun(" \n", "Ann")).toBeNull();
    expect(commentRun("x", " A\u0000nn\n", "yesterday")!.note).toEqual({ text: "x", comment: { author: "A nn" } });
    expect(commentRun("x", "", "2026-01-02T03:04")!.note!.comment).toEqual({ date: "2026-01-02T03:04:00" });
    expect(initialsOf("Ann  Öz")).toBe("AÖ");
  });

  it("are kept through DOCX, as real comments", () => {
    const bytes = writeDocx(BLOCKS, none, opts);
    const files = unzipSync(bytes);
    const comments = strFromU8(files["word/comments.xml"]!);
    expect(comments).toContain('<w:comment w:id="0" w:author="Ann &amp; Co" w:date="2026-03-04T05:06:07Z" w:initials="A&amp;C">');
    expect(strFromU8(files["[Content_Types].xml"]!)).toContain('PartName="/word/comments.xml"');
    expect(strFromU8(files["word/_rels/document.xml.rels"]!)).toContain('/comments" Target="comments.xml"');
    expect(kept(readDocx(bytes).blocks)).toEqual(FLAT);
    // References to comments that are gone are left out, and a document without comments has no part for them.
    delete files["word/comments.xml"];
    expect(kept(readDocx(zipSync(files)).blocks)).toEqual(["Before after[A note]", "Cell"]);
    expect(Object.keys(unzipSync(writeDocx([p({ text: "x" })], none, opts)))).not.toContain("word/comments.xml");
  });

  it("are kept through ODT, and read where a comment marks a stretch of text", () => {
    const bytes = writeOdt(BLOCKS, none, opts);
    expect(kept(readOdt(bytes).blocks)).toEqual(FLAT);
    const files = unzipSync(bytes);
    const C = "content.xml";
    files[C] = strToU8(strFromU8(files[C]!).replace("<office:annotation>", '<office:annotation office:name="1">').replace(" after", ' after<office:annotation-end office:name="1"/>'));
    expect(kept(readOdt(zipSync(files)).blocks)).toEqual(FLAT);
  });

  it("are kept on the editable page, and stay out of finished pages and plain text", () => {
    const html = blocksToEditorHtml(BLOCKS, () => null);
    expect(flat(editorHtmlToModel(cleanHtml(html)).blocks)).toEqual(FLAT);
    const doc = { title: "", blocks: BLOCKS, media: [], read: () => null };
    for (const out of [blocksToEditorHtml(BLOCKS, () => null, true), docxToHtml(doc, { images: false }), docxToText(doc, { listMarkers: true, notes: true })]) {
      expect(out).toContain("Before");
      for (const secret of ["Ann", "check", "No name"]) expect(out).not.toContain(secret);
    }
    expect(docxToText(doc, { listMarkers: true, notes: true })).toContain("Before after[1]");
  });

  it("are read from RTF with their writers", () => {
    const rtf = (s: string) => flat(readRtf(Uint8Array.from(`{\\rtf1\\ansi\\ansicpg1254 ${s}}`, (c) => c.charCodeAt(0))).blocks);
    expect(
      rtf("A{\\*\\atrfstart 1}b{\\*\\atrfend 1}{\\*\\atnid AO}{\\*\\atnauthor Ay\\'fee}\\chatn{\\*\\annotation{\\*\\atnref 1}{\\*\\atndate 123}\\pard\\plain {\\chatn} One\\par Two} c{\\*\\atnid X}\\chatn{\\*\\annotation Next}.\\par"),
    ).toEqual(["Ab[Ayşe||One\nTwo] c[||Next]."]);
    expect(rtf("A{\\v {\\*\\atnauthor Bo}\\chatn{\\*\\annotation Hidden}}B")).toEqual(["AB"]);
  });

  it("are read from DOC with their writers", () => {
    const REF: [string, number[]] = ["\u0005", sp(0x0855, 1)];
    const para = (...runs: TP["runs"]): TP => ({ runs });
    const doc = readDoc(
      buildDoc({
        paras: [para("One", REF, " two", REF, ["\u0002", sp(0x0855, 1)], ".")],
        comments: [
          { cp: 3, author: "Ann Öz", paras: [para(REF, " First"), para("line 2")] },
          { cp: 8, author: "Bo", paras: [para(REF, "Second")] },
        ],
        endnotes: [{ cp: 9, paras: [para("End")] }],
      }),
    );
    expect(flat(doc.blocks).join("|")).toContain("One[Ann Öz||First\nline 2] two[Bo||Second][End].");
  });
});
