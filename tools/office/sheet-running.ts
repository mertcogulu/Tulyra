/**
 * Page headers and footers of sheets. Files hold each as one text with codes ("&LName&RPage &P"); here its three
 * parts are shown as text with "{page}", "{pages}", "{date}", "{time}", "{file}" and "{sheet}". Formatting and
 * pictures have codes too: they stay in the file until their part is changed. Own code.
 */
import { PARTS, runningCss, type Part, type RunningLine } from "./running-text";
import type { SheetPage } from "./sheet-page";

export type SheetRunning = NonNullable<SheetPage["running"]>;
export type RunningPart = "oddHeader" | "oddFooter" | "evenHeader" | "evenFooter" | "firstHeader" | "firstFooter";

const FIELDS: Record<string, string> = { P: "{page}", N: "{pages}", D: "{date}", T: "{time}", F: "{file}", A: "{sheet}" };
const CODES = Object.fromEntries(Object.entries(FIELDS).map(([code, field]) => [field, `&${code}`]));
const SECTIONS: Record<string, Part> = { L: "left", C: "center", R: "right" };
/** The longest header Excel takes, codes included. */
export const MAX_CODE = 255;
const TOKEN = /&(?:([LCR])|"[^"]*"|K(?:[0-9A-F]{6}|\d\d[+-]\d{3})|\d{1,3}|P[+-]\d+|&|[\s\S])|[^&]+|&$/gi;

/** The three parts of a header or footer, as the file has them and as text. */
export function runningParts(code: string): { raw: Record<Part, string>; text: Record<Part, string> } {
  const raw = { left: "", center: "", right: "" };
  const text = { left: "", center: "", right: "" };
  // Text before any part's code is in the middle.
  let at: Part = "center";
  for (const [token, section] of code.matchAll(TOKEN)) {
    if (section) {
      at = SECTIONS[section.toUpperCase()]!;
      continue;
    }
    raw[at] += token;
    if (token[0] !== "&") text[at] += token;
    else if (token === "&&") text[at] += "&";
    else if (token.length === 2 || /^&P[+-]/i.test(token)) text[at] += FIELDS[token[1]!.toUpperCase()] ?? "";
  }
  return { raw, text };
}

const encode = (text: string) =>
  text
    .split(/(\{(?:pages?|date|time|file|sheet)\})/)
    .map((s) => CODES[s] ?? s.replace(/&/g, "&&"))
    .join("");
const joined = (raw: Record<Part, string>) => PARTS.map((p) => (raw[p] ? `&${p[0]!.toUpperCase()}${raw[p]}` : "")).join("");

/** A header's or footer's code with one part's text changed, cut where it would be too long for Excel. */
export function withPart(code: string, part: Part, text: string): string {
  const { raw } = runningParts(code);
  const pieces = text.split(/(\{(?:pages?|date|time|file|sheet)\})/).flatMap((s) => (CODES[s] ? [s] : [...s]));
  for (;;) {
    const out = joined({ ...raw, [part]: encode(pieces.join("")) });
    if (out.length <= MAX_CODE || !pieces.length) return out;
    pieces.pop();
  }
}

/** The code of three texts. */
export const runningCode = (line: RunningLine): string => PARTS.reduce((code, p) => (line[p] ? withPart(code, p, line[p]) : code), "");

export const partOf = (r: SheetRunning | undefined, name: RunningPart): string => r?.parts.find(([k]) => k === name)?.[1] ?? "";
const yes = (v: string | undefined) => v === "1" || v === "true";
/** Whether the first page, or even ones, have texts of their own, or none. */
export const ownFirst = (r: SheetRunning | undefined) => yes(r?.attrs.differentFirst);
export const ownEven = (r: SheetRunning | undefined) => yes(r?.attrs.differentOddEven);

/** Headers and footers with one changed; none when all are empty. */
export function withRunning(r: SheetRunning | undefined, name: RunningPart, code: string): SheetRunning | undefined {
  const parts = (r?.parts ?? []).filter(([k]) => k !== name);
  if (code) parts.push([name, code]);
  return parts.length ? { attrs: r?.attrs ?? {}, parts } : undefined;
}

/** Headers and footers left out of the first page, or on it as on the others; its own texts go. */
export function skipFirst(r: SheetRunning, skip: boolean): SheetRunning | undefined {
  const attrs = Object.fromEntries(Object.entries(r.attrs).filter(([k]) => k !== "differentFirst"));
  const parts = r.parts.filter(([k]) => !k.startsWith("first"));
  return parts.length ? { attrs: skip ? { ...attrs, differentFirst: "1" } : attrs, parts } : undefined;
}

/** What the fields stand for besides page numbers. */
export type RunningValues = Record<"date" | "time" | "file" | "sheet", string>;

/** The margin boxes for an @page rule, and the rules for even and first pages after it. */
export function sheetRunningCss(r: SheetRunning | undefined, values: RunningValues, font: string): { boxes: string; rules: string } {
  if (!r) return { boxes: "", rules: "" };
  const line = (name: RunningPart): RunningLine => {
    const { text } = runningParts(partOf(r, name));
    return Object.fromEntries(PARTS.map((p) => [p, text[p].replace(/\{(date|time|file|sheet)\}/g, (_, k: keyof RunningValues) => values[k])]));
  };
  const boxes = (kind: "odd" | "even" | "first") => runningCss({ header: line(`${kind}Header`), footer: line(`${kind}Footer`) }, font).boxes;
  // Boxes a page of its own leaves empty would show the others' otherwise.
  const none = (["top", "bottom"] as const).flatMap((edge) => PARTS.map((p) => `@${edge}-${p}{content:none}`)).join("");
  return {
    boxes: boxes("odd"),
    rules: (ownEven(r) ? `@page:left{${none}${boxes("even")}}` : "") + (ownFirst(r) ? `@page:first{${none}${boxes("first")}}` : ""),
  };
}
