/**
 * How a sheet is printed, as spreadsheets store it: paper, direction, the cells to print, rows repeated on each
 * page. What isn't used here (scale, headers and footers) is kept for the file. XLSX parts, own code.
 */
import { rangeRef, shiftBox, type MergedRange } from "./merges";
import type { PaperName } from "./page-setup";
import { mapReferences, MAX_COLS, MAX_ROWS } from "./sheet/formula";
import { elements, find, type XNode } from "./xml";

export interface SheetPage {
  paper?: PaperName;
  landscape?: boolean;
  gridLines?: true;
  /** The cells to print, each range on pages of its own; the whole sheet without any. */
  areas?: MergedRange[];
  /** Rows and columns repeated on each page, first and last. */
  titleRows?: [number, number];
  titleCols?: [number, number];
  /** Margins in inches. */
  margins?: { left: number; right: number; top: number; bottom: number; header: number; footer: number };
  /** Percent, or pages across and down to fit on (0: as many as needed). */
  scale?: number;
  fit?: { wide: number; tall: number };
  /** Headers and footers as the file has them. */
  running?: { attrs: Record<string, string>; parts: [string, string][] };
}

/** Excel's numbers for the papers known here. */
export const PAPER_IDS: Record<PaperName, number> = { letter: 1, legal: 5, a4: 9, a5: 11 };
const SIDES = ["left", "right", "top", "bottom", "header", "footer"] as const;
const PARTS = ["oddHeader", "oddFooter", "evenHeader", "evenFooter", "firstHeader", "firstFooter"];
const PART_ATTRS = ["differentOddEven", "differentFirst", "scaleWithDoc", "alignWithMargins"];
const MAX_AREAS = 100;
const yes = (v: string | undefined) => v === "1" || v === "true";

/** A page without what is empty; none when nothing is left. */
export function tidySheetPage(p: SheetPage): SheetPage | undefined {
  const out = { ...p };
  for (const k of Object.keys(out) as (keyof SheetPage)[]) if (out[k] === undefined) delete out[k];
  if (!out.areas?.length) delete out.areas;
  return Object.keys(out).length ? out : undefined;
}

/** A sheet's page from its part of an XLSX file, and the texts of its print area and titles. */
export function readSheetPage(doc: XNode, area: string | undefined, titles: string | undefined): SheetPage | undefined {
  const at = (name: string) => find(doc, name)?.attrs ?? {};
  const [setup, options, margins] = [at("pageSetup"), at("printOptions"), at("pageMargins")];
  const p: SheetPage = {};
  const paper = (Object.keys(PAPER_IDS) as PaperName[]).find((k) => PAPER_IDS[k] === Number(setup.paperSize));
  if (paper) p.paper = paper;
  if (setup.orientation === "landscape" || setup.orientation === "portrait") p.landscape = setup.orientation === "landscape";
  if (yes(options.gridLines)) p.gridLines = true;
  const sides = SIDES.map((k) => Number(margins[k] ?? NaN));
  if (sides.every((n) => n >= 0 && n <= 10)) p.margins = Object.fromEntries(SIDES.map((k, i) => [k, sides[i]])) as SheetPage["margins"];
  const scale = Number(setup.scale ?? 100);
  if (yes(at("pageSetUpPr").fitToPage)) {
    const pages = (v: string | undefined) => Math.min(32_767, Math.max(0, Math.trunc(Number(v ?? 1)) || 0));
    p.fit = { wide: pages(setup.fitToWidth), tall: pages(setup.fitToHeight) };
  } else if (scale >= 10 && scale <= 400 && scale !== 100) p.scale = Math.round(scale);
  const running = find(doc, "headerFooter");
  const parts = running ? elements(running).flatMap((x): [string, string][] => {
    const text = x.children.filter((c) => typeof c === "string").join("");
    return PARTS.includes(x.name) && text ? [[x.name, text]] : [];
  }) : [];
  if (running && parts.length) p.running = { attrs: Object.fromEntries(PART_ATTRS.flatMap((k) => (running.attrs[k] ? [[k, running.attrs[k]!]] : []))), parts };
  if (area) {
    const areas: MergedRange[] = [];
    mapReferences(area, ({ from, to = from }) => {
      areas.push({ top: Math.min(from.row, to.row), left: Math.min(from.col, to.col), bottom: Math.max(from.row, to.row), right: Math.max(from.col, to.col) });
      return null;
    });
    if (areas.length && areas.length <= MAX_AREAS && !area.includes("#REF!")) p.areas = areas;
  }
  if (titles)
    mapReferences(titles, ({ from, to = from, whole }) => {
      if (whole === "rows") p.titleRows = [Math.min(from.row, to.row), Math.max(from.row, to.row)];
      else if (whole === "cols") p.titleCols = [Math.min(from.col, to.col), Math.max(from.col, to.col)];
      return null;
    });
  return tidySheetPage(p);
}

/** The elements of a sheet's part that hold its page, in the order they come there. */
export function sheetPageXml(p: SheetPage, esc: (s: string) => string): string {
  const setup =
    (p.paper ? ` paperSize="${PAPER_IDS[p.paper]}"` : "") +
    (p.scale && !p.fit ? ` scale="${p.scale}"` : "") +
    (p.fit ? ` fitToWidth="${p.fit.wide}" fitToHeight="${p.fit.tall}"` : "") +
    (p.landscape === undefined ? "" : ` orientation="${p.landscape ? "landscape" : "portrait"}"`);
  return (
    (p.gridLines ? '<printOptions gridLines="1"/>' : "") +
    (p.margins ? `<pageMargins${SIDES.map((k) => ` ${k}="${p.margins![k]}"`).join("")}/>` : "") +
    (setup ? `<pageSetup${setup}/>` : "") +
    (p.running ? `<headerFooter${Object.entries(p.running.attrs).map(([k, v]) => ` ${k}="${esc(v)}"`).join("")}>${PARTS.flatMap((k) => p.running!.parts.filter(([name]) => name === k)).map(([k, v]) => `<${k} xml:space="preserve">${esc(v)}</${k}>`).join("")}</headerFooter>` : "")
  );
}

/** The defined names a sheet's print area and titles are stored as. */
export function sheetPageNames(p: SheetPage, sheet: string, index: number, esc: (s: string) => string): string {
  const place = `'${sheet.replace(/'/g, "''")}'!`;
  const fixed = (ref: string) => place + ref.replace(/([A-Z]+)(\d+)/g, "$$$1$$$2");
  const letters = (c: number) => rangeRef({ top: 0, left: c, bottom: 0, right: c }).replace(/\d.*$/, "");
  const name = (key: string, text: string) => (text ? `<definedName name="_xlnm.${key}" localSheetId="${index}">${esc(text)}</definedName>` : "");
  const titles = [p.titleCols && `${place}$${letters(p.titleCols[0])}:$${letters(p.titleCols[1])}`, p.titleRows && `${place}$${p.titleRows[0] + 1}:$${p.titleRows[1] + 1}`].filter(Boolean);
  return name("Print_Area", (p.areas ?? []).map((m) => fixed(rangeRef(m))).join(",")) + name("Print_Titles", titles.join(","));
}

/** A page after lines were inserted (count > 0) or deleted. */
export function shiftSheetPage(p: SheetPage | undefined, axis: "row" | "col", at: number, count: number): SheetPage | undefined {
  if (!p) return p;
  const limit = (m: MergedRange): MergedRange => ({ ...m, bottom: Math.min(m.bottom, MAX_ROWS - 1), right: Math.min(m.right, MAX_COLS - 1) });
  const next: SheetPage = { ...p };
  if (p.areas) next.areas = p.areas.flatMap((m) => shiftBox(m, axis, at, count) ?? []).map(limit);
  const key = axis === "row" ? "titleRows" : "titleCols";
  if (p[key]) {
    const [a, b] = p[key];
    const moved = shiftBox({ top: a, bottom: b, left: 0, right: 0 }, "row", at, count);
    if (moved) next[key] = [moved.top, moved.bottom];
    else delete next[key];
  }
  return tidySheetPage(next);
}

/** Columns typed as "A:B" or "C"; null for none, undefined when they can't be read. */
export function parseCols(text: string): [number, number] | null | undefined {
  if (!text.trim()) return null;
  const m = /^\s*\$?([A-Za-z]{1,3})\s*(?:[:–-]\s*\$?([A-Za-z]{1,3})\s*)?$/.exec(text);
  const number = (s: string) => [...s.toUpperCase()].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0) - 1;
  const cols = m && [number(m[1]!), number(m[2] ?? m[1]!)];
  return cols && Math.max(...cols) < MAX_COLS ? [Math.min(...cols), Math.max(...cols)] : undefined;
}

/** Rows typed as "1:2" or "3"; null for none, undefined when it can't be read. */
export function parseRows(text: string): [number, number] | null | undefined {
  if (!text.trim()) return null;
  const m = /^\s*\$?(\d{1,7})\s*(?:[:–-]\s*\$?(\d{1,7})\s*)?$/.exec(text);
  const rows = m && [Number(m[1]) - 1, Number(m[2] ?? m[1]) - 1];
  return rows && Math.min(...rows) >= 0 && Math.max(...rows) < MAX_ROWS ? [Math.min(...rows), Math.max(...rows)] : undefined;
}
