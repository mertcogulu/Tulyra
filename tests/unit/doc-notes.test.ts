import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { blocksToEditorHtml, cleanHtml, editorHtmlToModel } from "@/tools/office/doc-editor";
import { docxToHtml, docxToText, readDocx, type Block, type Run } from "@/tools/office/docx";
import { writeDocx } from "@/tools/office/docx-writer";
import { MAX_DOC_NOTE, noteRun, numberNotes, roman, tidyNoteText } from "@/tools/office/notes";
import { readOdt, writeOdt } from "@/tools/office/odt";

const p = (...runs: Run[]): Block => ({ type: "p", heading: 0, runs });
const foot = (text: string): Run => ({ text: "", note: { text } });
const end = (text: string): Run => ({ text: "", note: { text, end: true } });
const none = new Map<string, Uint8Array>();
const opts = { font: "Arial", size: 11 };
/** Runs without the keys readers set to false. */
const runs = (b: Block) => (b.type === "p" ? b.runs.map((r) => Object.fromEntries(Object.entries(r).filter(([k, v]) => v || k === "text"))) : []);

const BLOCKS: Block[] = [
  { type: "p", heading: 1, runs: [{ text: "Title" }, foot("On the title")] },
  p({ text: "First" }, foot("One & <two>\nSecond line"), { text: " then" }, end("At the end"), { text: "." }),
  { type: "table", rows: [{ cells: [{ span: 1, blocks: [p({ text: "Cell" }, foot("In a cell"))] }] }] },
  p(foot("Alone")),
];

describe("notes", () => {
  it("are numbered by kind and tidied", () => {
    expect(numberNotes([{ text: "a" }, { text: "b", end: true }, { text: "c" }, { text: "d", end: true }]).map((n) => n.label)).toEqual(["1", "i", "2", "ii"]);
    expect([4, 9, 14, 40, 1994].map(roman)).toEqual(["iv", "ix", "xiv", "xl", "mcmxciv"]);
    expect(tidyNoteText("\n  A \r\nB\u0002 \n\n")).toBe("A\nB");
    expect(noteRun(" \n ")).toBeNull();
    expect(noteRun("x".repeat(MAX_DOC_NOTE + 5))!.note!.text).toHaveLength(MAX_DOC_NOTE);
  });

  it("are kept through DOCX, as real footnotes and endnotes", () => {
    const bytes = writeDocx(BLOCKS, none, opts);
    const files = unzipSync(bytes);
    const notes = strFromU8(files["word/footnotes.xml"]!);
    expect(notes).toContain('<w:footnote w:type="separator" w:id="-1">');
    expect(notes).toContain("One &amp; &lt;two&gt;");
    expect(strFromU8(files["word/endnotes.xml"]!)).toContain("At the end");
    expect(strFromU8(files["word/document.xml"]!)).toContain('<w:footnoteReference w:id="2"/></w:r><w:r><w:t xml:space="preserve"> then');
    expect(strFromU8(files["word/_rels/document.xml.rels"]!)).toContain('/footnotes" Target="footnotes.xml"');
    expect(strFromU8(files["[Content_Types].xml"]!)).toContain('PartName="/word/endnotes.xml"');
    const doc = readDocx(bytes);
    expect(runs(doc.blocks[0]!)).toEqual([{ text: "Title" }, foot("On the title")]);
    expect(runs(doc.blocks[1]!)).toEqual([{ text: "First" }, foot("One & <two>\nSecond line"), { text: " then" }, end("At the end"), { text: "." }]);
    expect(JSON.stringify(doc.blocks[2])).toContain("In a cell");
    expect(doc.blocks.some((b) => runs(b).some((r) => (r.note as { text: string } | undefined)?.text === "Alone"))).toBe(true);
    // A document without notes has no parts for them.
    expect(Object.keys(unzipSync(writeDocx([p({ text: "x" })], none, opts))).filter((f) => f.includes("notes"))).toEqual([]);
  });

  it("are read from a DOCX without separators, missing notes and a writer's own marks", () => {
    const files = unzipSync(writeDocx([p({ text: "A" }, foot("Kept"), { text: "B" }, foot("Gone"))], none, opts));
    const W = "word/document.xml";
    files[W] = strToU8(strFromU8(files[W]!).replace('<w:footnoteReference w:id="1"/>', '<w:footnoteReference w:customMarkFollows="1" w:id="1"/><w:t>*</w:t>').replace('w:footnoteReference w:id="2"', 'w:footnoteReference w:id="-1"'));
    expect(runs(readDocx(zipSync(files)).blocks[0]!)).toEqual([{ text: "A" }, foot("Kept"), { text: "B" }]);
  });

  it("are kept through ODT, without taking the page breaks around them", () => {
    const blocks = [...BLOCKS, { ...p({ text: "New page" }, foot("There")), pageBreak: true } as Block];
    const bytes = writeOdt(blocks, none, opts);
    const files = unzipSync(bytes);
    expect(strFromU8(files["content.xml"]!)).toContain('<text:note text:id="edn1" text:note-class="endnote"><text:note-citation>i</text:note-citation>');
    expect(strFromU8(files["styles.xml"]!)).toContain('<text:notes-configuration text:note-class="footnote"');
    const doc = readOdt(bytes);
    expect(runs(doc.blocks[1]!)).toEqual([{ text: "First" }, foot("One & <two>\nSecond line"), { text: " then" }, end("At the end"), { text: "." }]);
    expect(doc.blocks[doc.blocks.length - 1]).toMatchObject({ pageBreak: true, runs: [{ text: "New page" }, foot("There")] });
    expect(doc.blocks.filter((b) => b.pageBreak)).toHaveLength(1);
    expect(strFromU8(unzipSync(writeOdt([p({ text: "x" })], none, opts))["styles.xml"]!)).not.toContain("notes-configuration");
  });

  it("go to the editable page and back, and a finished page lists them", () => {
    const html = blocksToEditorHtml(BLOCKS, () => null);
    expect(html).toContain('First<img data-note="One &amp; &lt;two&gt;&#10;Second line"');
    expect(editorHtmlToModel(html).blocks.map(runs)).toEqual(BLOCKS.map(runs));
    const page = blocksToEditorHtml(BLOCKS, () => null, true);
    expect(page).toContain('id="footnote-2-ref"><a href="#footnote-2">2</a></sup> then<sup data-note="At the end" data-note-end="" id="endnote-i-ref">');
    expect(page).toContain('<li id="footnote-2">One &amp; &lt;two&gt;<br>Second line <a href="#footnote-2-ref">↩</a></li>');
    // A saved page opened again has its notes, not their numbers and lists as text.
    expect(cleanHtml(page)).toBe(html);
    expect(blocksToEditorHtml([p({ text: "x" })], () => null, true)).toBe("<p>x</p>");
  });

  it("are numbered in plain text when asked for, and left out by the text and HTML converters", () => {
    const doc = { title: "", blocks: BLOCKS, media: [], read: () => null };
    expect(docxToText(doc, { listMarkers: true, notes: true })).toBe("Title[1]\nFirst[2] then[i].\nCell[3]\n\n[4]\n\n[1] On the title\n[2] One & <two>\nSecond line\n[i] At the end\n[3] In a cell\n[4] Alone\n");
    expect(docxToText(doc)).toBe("Title\nFirst then.\nCell\n");
    expect(docxToHtml(doc, { images: true })).not.toMatch(/On the title|data-note/);
  });
});
