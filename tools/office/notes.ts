/**
 * Footnotes and endnotes of documents, as plain text. In the document model a note is a run of its
 * own, without text, where its number stands (Run.note). Numbers are not stored: footnotes count
 * 1, 2, 3 and endnotes i, ii, iii in the order they come, as word processors number them.
 */
import type { Block, Paragraph, Run } from "./docx";
import { escapeHtml } from "./xml";

export interface DocNote {
  /** The note's text, its paragraphs separated by line breaks. */
  text: string;
  /** An endnote (at the end of the document) instead of a footnote (at the foot of its page). */
  end?: boolean;
  /** A comment instead: who wrote it and when (ISO), as far as the file says. Comments aren't part of printed pages, web pages and plain text. */
  comment?: { author?: string; date?: string };
}

/** Longest note read or written, in characters. */
export const MAX_DOC_NOTE = 10_000;

/** A note's text without control characters, trailing spaces and empty lines around it. */
export const tidyNoteText = (text: string) =>
  text
    .replace(/\r\n?/g, "\n")
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufeff]/g, "")
    .replace(/[ \t]+$/gm, "")
    .replace(/^\n+|\n+$/g, "")
    .trimStart()
    .slice(0, MAX_DOC_NOTE);

/** A run that holds a note; none when the note has no text. */
export function noteRun(text: string, end = false): Run | null {
  const tidy = tidyNoteText(text);
  return tidy ? { text: "", note: end ? { text: tidy, end: true } : { text: tidy } } : null;
}

/** A run that holds a comment; none when it has no text. */
export function commentRun(text: string, author?: string, date?: string): Run | null {
  const run = noteRun(text);
  if (!run) return null;
  const by = (author ?? "").replace(/[\u0000-\u001f\ufeff]+/g, " ").trim().slice(0, 200);
  const when = /^\d{4}-\d\d-\d\dT\d\d:\d\d(:\d\d)?/.exec(date ?? "")?.[0];
  run.note!.comment = { ...(by ? { author: by } : {}), ...(when ? { date: when.length === 16 ? `${when}:00` : when } : {}) };
  return run;
}
/** The initials of a comment's writer, which Word shows beside it. */
export const initialsOf = (author: string) => author.split(/\s+/).map((w) => [...w][0] ?? "").join("").slice(0, 9);

export function roman(n: number): string {
  let out = "";
  for (const [value, letters] of [[1000, "m"], [900, "cm"], [500, "d"], [400, "cd"], [100, "c"], [90, "xc"], [50, "l"], [40, "xl"], [10, "x"], [9, "ix"], [5, "v"], [4, "iv"], [1, "i"]] as const)
    while (n >= value) {
      out += letters;
      n -= value;
    }
  return out;
}

/** The notes of a document in order, each with the number it shows. */
export function numberNotes(notes: DocNote[]): (DocNote & { label: string })[] {
  let foot = 0;
  let end = 0;
  let comment = 0;
  return notes.map((n) => ({ ...n, label: n.comment ? `#${++comment}` : n.end ? roman(++end) : String(++foot) }));
}

/** Every note in the blocks, in document order. */
export function notesOf(blocks: Block[]): DocNote[] {
  const out: DocNote[] = [];
  const walk = (list: Block[]) => {
    for (const b of list) {
      if (b.type === "p") out.push(...b.runs.flatMap((r) => r.note ?? []));
      else for (const row of b.rows) for (const cell of row.cells) walk(cell.blocks);
    }
  };
  walk(blocks);
  return out;
}

/** The text of a note's own blocks. */
export function blocksNoteText(blocks: Block[]): string {
  const line = (p: Paragraph) => p.runs.map((r) => r.text).join("");
  return blocks.map((b) => (b.type === "p" ? line(b) : b.rows.map((row) => row.cells.map((c) => blocksNoteText(c.blocks).replace(/\n/g, " ")).join("\t")).join("\n"))).join("\n");
}

const attr = (text: string) => escapeHtml(text).replace(/\n/g, "&#10;");

/**
 * A note's mark on the editable page: a picture, which browsers' editing commands insert, move and
 * delete whole wherever the caret is (they take an empty element apart, or drop it in lists and
 * tables). Its number is drawn by the page once the mark is on it (noteNumber).
 */
export const noteMarkHtml = (n: DocNote) =>
  `<img data-note="${attr(n.text)}"${n.comment ? ` data-comment="${attr(n.comment.author ?? "")}"${n.comment.date ? ` data-comment-date="${attr(n.comment.date)}"` : ""}` : n.end ? ' data-note-end=""' : ""} title="${attr(n.text)}" alt="">`;

/** A note's number as a picture, for its mark. */
export function noteNumber(label: string): string {
  // Digits are about 0.56 em wide in the usual fonts; the text is fitted to the picture.
  const width = [...label].reduce((w, c) => w + (c === "i" || c === "l" ? 5 : c === "m" ? 15 : 10), 2);
  return `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="16" viewBox="0 0 ${width} 16"><text x="1" y="13" textLength="${width - 2}" lengthAdjust="spacingAndGlyphs" font-family="Arial, Helvetica, sans-serif" font-size="17" fill="${label.startsWith("#") ? "#9a3412" : "#3730a3"}">${label}</text></svg>`)}`;
}

/** The note an element of a page stands for (both kinds of page write data-note), if it is one. */
export function noteOfAttrs(attrs: Record<string, string>): Run | null {
  if (attrs["data-note"] !== undefined && attrs["data-comment"] !== undefined) return commentRun(attrs["data-note"], attrs["data-comment"], attrs["data-comment-date"]);
  return attrs["data-note"] === undefined ? null : noteRun(attrs["data-note"], attrs["data-note-end"] !== undefined);
}

/** Notes on a finished page (printed or saved as HTML): numbered links, and the notes in lists at its end. */
export function pageNotes() {
  const notes: DocNote[] = [];
  const id = (n: DocNote & { label: string }) => `${n.end ? "endnote" : "footnote"}-${n.label}`;
  return {
    mark(note: DocNote): string {
      if (note.comment) return "";
      notes.push(note);
      const n = numberNotes(notes)[notes.length - 1]!;
      return `<sup data-note="${attr(n.text)}"${n.end ? ' data-note-end=""' : ""} id="${id(n)}-ref"><a href="#${id(n)}">${n.label}</a></sup>`;
    },
    lists(): string {
      const all = numberNotes(notes);
      const list = (items: typeof all, type: string) =>
        items.length ? `<ol style="list-style: ${type}">${items.map((n) => `<li id="${id(n)}">${escapeHtml(n.text).replace(/\n/g, "<br>")} <a href="#${id(n)}-ref">↩</a></li>`).join("")}</ol>` : "";
      if (!all.length) return "";
      return `<section data-notes="" style="border-top: 1px solid #999; margin-top: 2em; padding-top: 0.6em; font-size: 0.85em">${list(all.filter((n) => !n.end), "decimal")}${list(all.filter((n) => n.end), "lower-roman")}</section>`;
    },
  };
}
