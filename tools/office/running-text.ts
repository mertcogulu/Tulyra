/**
 * Headers and footers of word-processing documents, as one line each with a left, a centred and a
 * right part (unit-tested). "{page}" stands for the page's number and "{pages}" for how many there are.
 * Readers bring a file's own to this form: its text is kept, its pictures and formatting are not.
 */
import { textWidth, type PageSetup } from "./page-setup";

export const PARTS = ["left", "center", "right"] as const;
export type Part = (typeof PARTS)[number];
export type RunningLine = Partial<Record<Part, string>>;
export interface RunningText {
  header?: RunningLine;
  footer?: RunningLine;
  /** Nothing on the first page (a cover). */
  skipFirst?: boolean;
}

/** The longest part kept. */
export const MAX_PART = 300;
/** Where the header and footer start from the paper's edge, in points (Word's 1.25 cm). */
const EDGE = 35.4;

const tidyLine = (line: RunningLine | undefined): RunningLine | undefined => {
  const out: RunningLine = {};
  for (const p of PARTS) {
    const t = line?.[p]?.replace(/\s+/g, " ").trim().slice(0, MAX_PART);
    if (t) out[p] = t;
  }
  return Object.keys(out).length ? out : undefined;
};

/** Without empty parts and lines; undefined when nothing is left. */
export function tidyRunning(r: RunningText | undefined): RunningText | undefined {
  const header = tidyLine(r?.header);
  const footer = tidyLine(r?.footer);
  if (!header && !footer) return undefined;
  return { ...(header ? { header } : {}), ...(footer ? { footer } : {}), ...(r?.skipFirst ? { skipFirst: true } : {}) };
}

/** A part's text split at its page numbers. */
export const segments = (text: string): string[] => text.split(/(\{pages?\})/).filter((s) => s !== "");

/** Where the header or footer starts from the paper's edge: Word's distance, or half a narrow margin. */
export const edgeOf = (margin: number) => Math.min(EDGE, margin / 2);

/** Tab stops of a header's or footer's line, in points: the middle and the end of the text's width. */
export const tabsOf = (page: PageSetup) => ({ center: textWidth(page) / 2, right: textWidth(page) });

/* ---------- reading ---------- */

export interface TabStop {
  /** Any unit; only the order counts. */
  at: number;
  kind: Part;
}
/** A paragraph of a header or footer: its text with tabs, a tab with its own alignment as "\u0001" plus its first letter (l, c, r). */
export interface SourceLine {
  text: string;
  align?: string;
  stops: TabStop[];
}

/** Where a paragraph's text goes: by its alignment, then by the tab stops its tabs reach. */
function linePlaces(line: SourceLine): RunningLine {
  const out: Record<Part, string> = { left: "", center: "", right: "" };
  let part: Part = line.align === "center" ? "center" : line.align === "right" ? "right" : "left";
  const stops = [...line.stops].sort((a, b) => a.at - b.at);
  let next = 0;
  for (const piece of line.text.split(/(\t|\u0001[lcr])/)) {
    if (piece === "\t") {
      const stop = stops[next++];
      if (stop && stop.kind !== "left") part = stop.kind;
      else out[part] += " ";
    } else if (piece[0] === "\u0001") part = piece[1] === "c" ? "center" : piece[1] === "r" ? "right" : "left";
    else out[part] += piece;
  }
  return out;
}

/** What a Word field's code stands for in a header or footer: the page's number or how many there are; null for others. */
export function pageField(code: string): "{page}" | "{pages}" | null {
  const name = /^\s*([A-Z]+)/i.exec(code)?.[1]?.toUpperCase();
  return name === "PAGE" ? "{page}" : name === "NUMPAGES" || name === "SECTIONPAGES" ? "{pages}" : null;
}

/** Several paragraphs, or table cells beside each other, as one line. */
export function joinLines(lines: RunningLine[]): RunningLine {
  const out: RunningLine = {};
  for (const line of lines)
    for (const p of PARTS) {
      const t = line[p]?.trim();
      if (t) out[p] = out[p] ? `${out[p]} ${t}` : t;
    }
  return out;
}

export const lineOf = (paragraphs: SourceLine[]) => joinLines(paragraphs.map(linePlaces));

/** A table's row as one line: two cells at its ends, three with one in the middle, others one after the other. */
export function rowLine(cells: RunningLine[]): RunningLine {
  const flat = cells.map((c) => PARTS.map((p) => c[p]?.trim()).filter(Boolean).join(" "));
  if (flat.length === 1) return cells[0]!;
  if (flat.length === 2) return { left: flat[0], right: flat[1] };
  if (flat.length === 3) return { left: flat[0], center: flat[1], right: flat[2] };
  return { left: flat.filter(Boolean).join(" ") };
}

/* ---------- printing ---------- */

/** Text as a CSS string; "<" is escaped so that it can't end a style element. */
const cssString = (s: string) => `"${s.replace(/["\\<\p{Cc}]/gu, (c) => `\\${c.codePointAt(0)!.toString(16)} `)}"`;

/** The margin boxes of a header and footer inside an @page rule, with the rule for a first page without them after it. */
export function runningCss(r: RunningText | undefined, font: string): { boxes: string; first: string } {
  const tidy = tidyRunning(r);
  let boxes = "";
  let first = "";
  for (const [line, edge] of [[tidy?.header, "top"], [tidy?.footer, "bottom"]] as const)
    for (const p of PARTS) {
      const text = line?.[p];
      if (!text) continue;
      const content = segments(text)
        .map((s) => (s === "{page}" ? "counter(page)" : s === "{pages}" ? "counter(pages)" : cssString(s)))
        .join(" ");
      boxes += `@${edge}-${p}{content:${content};font:${font};color:#444}`;
      first += `@${edge}-${p}{content:none}`;
    }
  return { boxes, first: tidy?.skipFirst ? `@page:first{${first}}` : "" };
}
