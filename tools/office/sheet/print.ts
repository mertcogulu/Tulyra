/**
 * Lays sheets out for printing (unit-tested): HTML tables whose lengths are already scaled to the
 * paper, so the browser splits the rows into pages and repeats the frozen rows at the top of each.
 * A sheet is printed at the scale it sets, or to fit the pages it sets. Without either, one wider than
 * the paper is made smaller, down to MIN_SCALE; past that its columns are split
 * over several tables, each starting a page.
 */
import { iconSvg } from "./icons";
import { borderCss, parseBorder, type Edge } from "../cell-border";
import { rotatedBox } from "../rotation";
import { indentPx, LINK_COLOR, type CellStyle } from "../cell-style";
import { widthToPx } from "../col-width";
import { mergeIndex } from "../merges";
import { Conditional } from "./conditional";
import { formatNumber } from "../num-format";
import { textWidth, type PageSetup } from "../page-setup";
import { heightToPx } from "../row-height";
import { escapeHtml } from "../xml";
import { isError } from "./formula";
import { cropBox, type SheetPicture } from "../sheet-pictures";
import { sheetSize, type Calculator, type EditBook } from "./model";

/** The smallest a sheet is made to fit the paper's width: text stays readable at half size. */
export const MIN_SCALE = 0.5;
/** The most cells printed at once: more would stall the page. */
export const MAX_PRINT_CELLS = 100_000;
/** The editor's default column width and row height, in pixels. */
const COL_W = 112;
const ROW_H = 28;
const SPILL_MAX = 30;
/** Space left and right of a cell's text, in pixels. */
const PAD = 6;

export interface PrintRange {
  top: number;
  left: number;
  bottom: number;
  right: number;
}
/** More cells than can be laid out at once, with those repeated on each page. */
export class PrintTooLarge extends Error {}

export interface PrintOptions {
  /** How many cells may still be laid out, taken from as sheets are (MAX_PRINT_CELLS for one alone). */
  budget?: { cells: number };
  page: PageSetup;
  locale: string;
  /** Lines around every cell; without them only the cells' own borders are printed. */
  gridLines: boolean;
  /** Measures a cell's text on screen, as for printArea: grid lines that spilled text crosses are left out. */
  textPx?: (row: number, col: number) => number;
  /** Where a picture's file can be loaded from; without it, pictures are left out. */
  pictureUrl?: (p: SheetPicture) => string;
  /** A chart drawn as SVG; without it, charts are left out. */
  chartSvg?: (p: SheetPicture) => string;
}

/**
 * What a sheet prints: its cells with content, fills or borders, the merged ranges they reach into, and
 * the empty columns the last text of a row spills over; null when there are none. `textPx` measures a
 * cell's text on screen (0 for cells whose text stays in them).
 */
export function printArea(book: EditBook, sheet: number, textPx?: (row: number, col: number) => number): PrintRange | null {
  const s = book.sheets[sheet]!;
  let { rows, cols } = sheetSize(s);
  s.styles?.forEach((line, r) =>
    line?.forEach((st, c) => {
      if (st && (st.fill || st.borderTop || st.borderBottom || st.borderLeft || st.borderRight)) {
        rows = Math.max(rows, r + 1);
        cols = Math.max(cols, c + 1);
      }
    }),
  );
  for (const m of s.merges ?? [])
    if (m.top < rows && m.left < cols) {
      rows = Math.max(rows, m.bottom + 1);
      cols = Math.max(cols, m.right + 1);
    }
  // Pictures reach over the cells under them.
  for (const p of s.pictures ?? []) {
    const reach = (from: number, need: number, size: (i: number) => number) => {
      let i = from;
      for (; need > 0 && i < from + 1000; i++) need -= size(i);
      return i;
    };
    rows = Math.max(rows, reach(p.row, p.dy + p.height, (r) => (s.hiddenRows?.includes(r) ? 0 : s.heights?.[r] ? heightToPx(s.heights[r]!) : ROW_H)));
    cols = Math.max(cols, reach(p.col, p.dx + p.width, (c) => (s.hiddenCols?.includes(c) ? 0 : s.widths?.[c] ? widthToPx(s.widths[c]!) : COL_W)));
  }
  const hidden = new Set(s.hiddenCols ?? []);
  const inMerge = mergeIndex(s.merges);
  const used = cols;
  if (textPx)
    s.cells.forEach((line, r) => {
      let c = line.length - 1;
      while (c >= 0 && line[c] === "") c--;
      const align = c < 0 ? undefined : s.styles?.[r]?.[c]?.align;
      if (c < 0 || (align && align !== "left") || s.styles?.[r]?.[c]?.wrap || s.styles?.[r]?.[c]?.rotate || inMerge(r, c)) return;
      let room = -PAD * 2;
      const need = textPx(r, c) + indentPx(s.styles?.[r]?.[c]);
      for (let k = c; k <= c + SPILL_MAX; k++) {
        if (k > c && inMerge(r, k)) return;
        if (!hidden.has(k)) room += s.widths?.[k] ? Math.max(4, widthToPx(s.widths[k]!)) : COL_W;
        if (k >= used) cols = Math.max(cols, k + 1);
        if (room >= need) return;
      }
    });
  return rows && cols ? { top: 0, left: 0, bottom: rows - 1, right: cols - 1 } : null;
}

/** Splits lines of the given sizes into pages at a scale; `lead` is what repeats on every page after the first. */
function split(sizes: number[], scale: number, room: number, lead = 0): [number, number][] {
  const pages: [number, number][] = [];
  let from = 0;
  let sum = 0;
  sizes.forEach((w, i) => {
    if (i > from && (sum + w) * scale > room) {
      pages.push([from, i - 1]);
      from = i;
      sum = lead;
    }
    sum += w;
  });
  pages.push([from, sizes.length - 1]);
  return pages;
}

/** Splits columns of the given widths into pages: at a set scale, or all on one when they fit at MIN_SCALE or more, else as many as fit each. */
export function columnPages(widths: number[], room: number, set?: number, lead = 0): { scale: number; pages: [number, number][] } {
  const total = widths.reduce((a, b) => a + b, 0);
  const scale = set ?? Math.max(MIN_SCALE, Math.min(1, room / total));
  // Whole when it fits, however the sizes round.
  if (total * scale <= room * 1.000001) return { scale, pages: [[0, widths.length - 1]] };
  return { scale, pages: split(widths, scale, room, lead) };
}

/** The largest scale, from 10% to 100%, at which lines take at most so many pages across and down (0: any number). */
export function fitScale(across: { sizes: number[]; room: number; lead: number; pages: number }, down: { sizes: number[]; room: number; lead: number; pages: number }): number {
  const fits = (scale: number) => [across, down].every((d) => !d.pages || split(d.sizes, scale, d.room, repeats(d.lead, scale, d.room) ? d.lead : 0).length <= d.pages);
  let [low, high] = [10, 100];
  // In whole percents, as spreadsheets have it.
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (fits(mid / 100)) low = mid;
    else high = mid - 1;
  }
  return low / 100;
}

/** Lines are repeated on each page unless they would fill much of it. */
const repeats = (size: number, scale: number, room: number) => size * scale <= room / 3;

const OPPOSITE: Record<Edge, [Edge, number, number]> = {
  borderTop: ["borderBottom", -1, 0],
  borderBottom: ["borderTop", 1, 0],
  borderLeft: ["borderRight", 0, -1],
  borderRight: ["borderLeft", 0, 1],
};
const CSS_EDGE: Record<Edge, string> = { borderTop: "border-top", borderBottom: "border-bottom", borderLeft: "border-left", borderRight: "border-right" };

/** The cells of a range that take part in printing: how many rows and columns of it are shown. */
export function printedCells(book: EditBook, sheet: number, range: PrintRange): number {
  const s = book.sheets[sheet]!;
  const shown = (from: number, to: number, hidden: number[] | undefined) => to - from + 1 - (hidden ?? []).filter((i) => i >= from && i <= to).length;
  return shown(range.top, range.bottom, s.hiddenRows) * shown(range.left, range.right, s.hiddenCols);
}

/** A sheet's range as HTML tables, one for each page's width of columns. Hidden rows and columns are left out. */
export function sheetToPrintHtml(book: EditBook, calc: Calculator, sheet: number, range: PrintRange, o: PrintOptions): string[] {
  const s = book.sheets[sheet]!;
  const hiddenRows = new Set(s.hiddenRows ?? []);
  const hiddenCols = new Set(s.hiddenCols ?? []);
  const list = (from: number, to: number, hidden: Set<number>) => Array.from({ length: to - from + 1 }, (_, i) => from + i).filter((i) => !hidden.has(i));
  // The rows a file repeats come first, unless the printed ones start before them; else the frozen ones do.
  const titles = s.page?.titleRows && s.page.titleRows[0] <= range.top ? list(s.page.titleRows[0], Math.min(s.page.titleRows[1], s.page.titleRows[0] + 100), hiddenRows) : [];
  const last = titles.at(-1) ?? -1;
  const own = list(range.top, range.bottom, hiddenRows).filter((r) => r > last);
  const rows = [...titles, ...own];
  // Columns a file repeats, likewise.
  const side = s.page?.titleCols && s.page.titleCols[0] <= range.left ? list(s.page.titleCols[0], Math.min(s.page.titleCols[1], s.page.titleCols[0] + 100), hiddenCols) : [];
  const lastSide = side.at(-1) ?? -1;
  const ownCols = list(range.left, range.right, hiddenCols).filter((c) => c > lastSide);
  const cols = [...side, ...ownCols];
  if (!rows.length || !cols.length) return [];
  const colPx = (c: number) => (s.widths?.[c] ? Math.max(4, widthToPx(s.widths[c]!)) : COL_W);
  const rowPx = (r: number) => (s.heights?.[r] ? Math.max(4, heightToPx(s.heights[r]!)) : ROW_H);
  const room = Math.floor((textWidth(o.page) * 96) / 72) - 2;
  const pageH = ((o.page.height - o.page.top - o.page.bottom) * 96) / 72;
  // Frozen rows repeat on every page when the sheet names none.
  const frozen = titles.length ? titles : rows.filter((r) => r < (s.freeze?.rows ?? 0));
  const [headH, sideW] = [frozen.reduce((h, r) => h + rowPx(r), 0), side.reduce((w, c) => w + colPx(c), 0)];
  const fit = s.page?.fit;
  const set =
    fit && (fit.wide || fit.tall)
      ? fitScale({ sizes: cols.map(colPx), room, lead: sideW, pages: fit.wide }, { sizes: rows.map(rowPx), room: pageH - 2, lead: headH, pages: fit.tall })
      : s.page?.scale && s.page.scale / 100;
  const { scale, pages } = columnPages(cols.map(colPx), room, set, repeats(sideW, set ?? MIN_SCALE, room) ? sideW : 0);
  const px = (n: number) => `${Math.round(n * scale * 100) / 100}px`;
  const mergeOf = mergeIndex(s.merges);
  const picturesAt = new Map<string, SheetPicture[]>();
  for (const p of s.pictures ?? []) {
    const m = mergeOf(p.row, p.col);
    const key = m ? `${m.top},${m.left}` : `${p.row},${p.col}`;
    picturesAt.set(key, [...(picturesAt.get(key) ?? []), p]);
  }
  const cond = new Conditional(book, calc, sheet);
  const styleOf = (r: number, c: number): CellStyle | undefined => cond.over(s.styles?.[r]?.[c], r, c);

  // Grid lines crossed by spilled text, as "row,column" of the cell to the left of each.
  const crossed = new Set<string>();
  if (o.gridLines && o.textPx)
    for (const r of rows)
      cols.forEach((c, at) => {
        const st = styleOf(r, c);
        if ((s.cells[r]?.[c] ?? "") === "" || st?.wrap || st?.rotate || mergeOf(r, c)) return;
        const over = o.textPx!(r, c) + indentPx(st) + PAD * 2 - colPx(c);
        const cross = (step: 1 | -1, need: number) => {
          for (let k = at + step; need > 0 && k >= 0 && k < cols.length && Math.abs(k - at) <= SPILL_MAX; k += step) {
            if ((s.cells[r]?.[cols[k]!] ?? "") !== "" || mergeOf(r, cols[k]!)) return;
            crossed.add(`${r},${cols[step > 0 ? k - 1 : k]}`);
            need -= colPx(cols[k]!);
          }
        };
        const align = st?.align ?? "left";
        if (align !== "right") cross(1, align === "center" ? over / 2 : over);
        if (align !== "left") cross(-1, align === "center" ? over / 2 : over);
      });

  /** A cell's line on one edge: its own, else its neighbour's on the same edge, else a grid line. */
  const edgeCss = (r: number, c: number, edge: Edge) => {
    const [other, dr, dc] = OPPOSITE[edge];
    const v = parseBorder(styleOf(r, c)?.[edge]) ?? parseBorder(styleOf(r + dr, c + dc)?.[other]);
    const before = edge === "borderRight" ? c : edge === "borderLeft" ? cols[cols.indexOf(c) - 1] : undefined;
    if (!v) return o.gridLines && !(before !== undefined && crossed.has(`${r},${before}`)) ? `${CSS_EDGE[edge]}:1px solid #bfbfbf;` : "";
    const { width, css } = borderCss(v.style);
    return `${CSS_EDGE[edge]}:${width}px ${css} #${v.color ?? "000000"};`;
  };

  const head = frozen.length < rows.length && repeats(headH, scale, pageH) ? frozen.length : 0;

  const cell = (r: number, c: number, part: number[], inRows: number[]): string => {
    const m = mergeOf(r, c);
    // A merged range is one cell in each table, cut where the printed rows and columns end.
    const mRows = m ? inRows.filter((x) => x >= m.top && x <= m.bottom) : [r];
    const mCols = m ? part.filter((x) => x >= m.left && x <= m.right) : [c];
    if (mRows[0] !== r || mCols[0] !== c) return "";
    const lastR = mRows[mRows.length - 1]!;
    const lastC = mCols[mCols.length - 1]!;
    const st = styleOf(m?.top ?? r, m?.left ?? c);
    // The text goes where the range's first printed cell is, once.
    const first = !m || (rows.find((x) => x >= m.top) === r && cols.find((x) => x >= m.left) === c);
    const [vr, vc] = m ? [m.top, m.left] : [r, c];
    let text = first && (s.cells[vr]?.[vc] ?? "") !== "" ? calc.display(sheet, vr, vc) : "";
    let align = "left";
    let color: string | undefined;
    let spills = false;
    if (text) {
      const v = calc.value(sheet, vr, vc);
      if (typeof v === "number") {
        align = "right";
        const shown = st?.numFmt ? formatNumber(v, st.numFmt, o.locale) : null;
        if (shown) {
          text = shown.text;
          color = shown.color;
        }
      } else if (typeof v === "boolean" || isError(v)) align = "center";
      else spills = !st?.wrap && !st?.rotate && !m;
    }
    if (st?.align) align = st.align;
    const rule = cond.at(vr, vc);
    if (rule?.hideValue) text = "";
    // An icon stands at the cell's left edge; without the value, where the value would be.
    const side = text || !st?.align ? "left" : align;
    const icon = first && rule?.icon ? iconSvg(rule.icon.set, rule.icon.index, `width:${px(14)};height:${px(14)};${side === "center" ? "display:block;margin:0 auto" : `float:${side === "right" ? "right" : "left"}`}`) : "";
    const bar = rule?.bar && `background-image:linear-gradient(#${rule.bar.color},#${rule.bar.color});background-repeat:no-repeat;background-size:${Math.round(rule.bar.share * 1000) / 10}% 100%;`;
    color ??= st?.color ?? (st?.link ? LINK_COLOR : undefined);
    // Unwrapped text goes on over the empty cells beside it, as on screen.
    const at = part.indexOf(c);
    const free = (step: 1 | -1) => {
      let w = 0;
      for (let k = at + step; k >= 0 && k < part.length && Math.abs(k - at) <= SPILL_MAX; k += step) {
        if ((s.cells[r]?.[part[k]!] ?? "") !== "" || mergeOf(r, part[k]!)) break;
        w += colPx(part[k]!);
      }
      return w;
    };
    const right = spills && align !== "right" ? free(1) : 0;
    const left = spills && align !== "left" ? free(-1) : 0;
    const [outL, outR] = align === "center" ? [Math.min(left, right), Math.min(left, right)] : [left, right];
    const size = st?.size ? (st.size * 4) / 3 : 14;
    const lines = [(st?.underline || st?.link) && "underline", st?.strike && "line-through"].filter(Boolean).join(" ");
    const css =
      (st?.fill ? `background:#${st.fill};` : "") +
      (bar ?? "") +
      edgeCss(r, c, "borderTop") +
      edgeCss(lastR, c, "borderBottom") +
      edgeCss(r, c, "borderLeft") +
      edgeCss(r, lastC, "borderRight") +
      `vertical-align:${st?.valign ?? "bottom"};`;
    // Rotated text stands in the room it takes, turned about its middle.
    let shown = escapeHtml(text);
    if (text && st?.rotate) {
      const long = Math.max(...text.split("\n").map((l) => [...l].length));
      const box = rotatedBox(text, Math.ceil(o.textPx?.(vr, vc) || long * size * 0.6), Math.round(size * 1.4), size, st.rotate);
      const turn = st.rotate === "stacked" ? "writing-mode:vertical-lr;text-orientation:upright" : `text-align:center;transform:rotate(${-st.rotate}deg)`;
      shown = `<div style="display:inline-block;vertical-align:top;position:relative;width:${px(box.width)};height:${px(box.height)}"><div style="position:absolute;left:${px((box.width - box.w) / 2)};top:${px((box.height - box.h) / 2)};width:${px(box.w)};height:${px(box.h)};line-height:${px(Math.round(size * 1.4))};white-space:pre;${turn}">${shown}</div></div>`;
    }
    const inner = text
      ? `<div style="${
          `text-align:${align};font-size:${px(size)};white-space:${st?.wrap && !st.rotate ? "pre-wrap;overflow-wrap:anywhere" : "pre"};overflow:hidden;` +
          (outL || outR ? `margin:0 -${px(outR)} 0 -${px(outL)};` : "") +
          (st?.indent ? `padding-${align}:${px(indentPx(st))};` : "") +
          (st?.bold ? "font-weight:700;" : "") +
          (st?.italic ? "font-style:italic;" : "") +
          (st?.font ? `font-family:'${st.font.replace(/['"\\;<>]/g, "")}',sans-serif;` : "") +
          (lines ? `text-decoration:${lines};` : "") +
          (color ? `color:#${color};` : "")
        }">${shown}</div>`
      : "";
    const span = (mCols.length > 1 ? ` colspan="${mCols.length}"` : "") + (mRows.length > 1 ? ` rowspan="${mRows.length}"` : "");
    // Pictures stand at their cell, over what comes after it.
    const images = picturesAt.get(`${r},${c}`)?.map((p) => {
      if (p.chart ? !o.chartSvg : !o.pictureUrl) return "";
      const box = cropBox(p);
      return `<div style="position:absolute;z-index:1;left:${px(p.dx)};top:${px(p.dy)};width:${px(p.width)};height:${px(p.height)};overflow:hidden;${p.turn ? `transform:rotate(${p.turn}deg);` : ""}">${p.chart ? o.chartSvg!(p) : `<img alt="" src="${o.pictureUrl!(p)}" style="position:absolute;max-width:none;left:${box.left * 100}%;top:${box.top * 100}%;width:${box.width * 100}%;height:${box.height * 100}%">`}</div>`;
    });
    return `<td${span} style="${css}${images ? "position:relative;overflow:visible;" : ""}">${icon}${inner}${images?.join("") ?? ""}</td>`;
  };

  // Repeated columns count on every page they are on, and all of it before anything is laid out.
  const again = repeats(sideW, scale, room) ? side.length : 0;
  const budget = o.budget ?? { cells: MAX_PRINT_CELLS };
  budget.cells -= (cols.length + (pages.length - 1) * again) * rows.length;
  if (budget.cells < 0) throw new PrintTooLarge();

  return pages.map(([a, z]) => {
    const part = a > 0 && again ? [...side.filter((c) => c < cols[a]!), ...cols.slice(a, z + 1)] : cols.slice(a, z + 1);
    const width = part.reduce((w, c) => w + colPx(c), 0);
    const lines = (list: number[]) => list.map((r) => `<tr style="height:${px(rowPx(r))}">${part.map((c) => cell(r, c, part, list)).join("")}</tr>`).join("");
    return (
      `<table style="width:${px(width)};--pad:${px(PAD)}"><colgroup>${part.map((c) => `<col style="width:${px(colPx(c))}">`).join("")}</colgroup>` +
      (head ? `<thead>${lines(rows.slice(0, head))}</thead>` : "") +
      `<tbody>${lines(rows.slice(head))}</tbody></table>`
    );
  });
}
