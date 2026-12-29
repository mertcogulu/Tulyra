/** What the charts of a sheet show, drawn as SVG; and charts made from a range of cells. Own code. */
import { niceTicks } from "../../data/pivot";
import { chartRange, isRound, MAX_SERIES, readOwn, CHART_COLORS, seriesColor, type ChartKind, type ChartRange, type ChartSeries, type SheetChart } from "../sheet-charts";
import { formatNumber, isDateCode } from "../num-format";
import { isoToSerial } from "../xlsx";
import type { MergedRange } from "../merges";
import { sheetPrefix, colName } from "./formula";
import { sheetSize, type Calculator, type EditBook } from "./model";

/** The most points drawn in a chart. */
export const MAX_POINTS = 20_000;

export interface ChartData {
  title: string;
  labels: string[];
  series: { name: string; values: (number | null)[]; xs: (number | null)[] }[];
}

/** The values, names and labels a chart's cells have now (without a calculator, only values of its own); hidden rows and columns are left out, as in Excel. */
export function chartData(book: EditBook, calc: Calculator | null, chart: SheetChart, locale: string): ChartData {
  const most = Math.max(1, Math.floor(MAX_POINTS / Math.max(1, chart.series.length)));
  const text = (si: number, r: number, c: number) => {
    const [v, code] = [calc!.value(si, r, c), book.sheets[si]!.styles?.[r]?.[c]?.numFmt];
    return (typeof v === "number" && code && formatNumber(v, code, locale)?.text) || calc!.display(si, r, c);
  };
  const cells = <T>(src: string | undefined, f: (si: number, r: number, c: number) => T): T[] | null => {
    const at = chartRange(src);
    const si = at ? book.sheets.findIndex((s) => s.name.toLowerCase() === at.sheet.toLowerCase()) : -1;
    if (!at || si < 0 || !calc) return null;
    const s = book.sheets[si]!;
    const used = sheetSize(s);
    const [rows, cols] = [new Set(s.hiddenRows), new Set(s.hiddenCols)];
    const out: T[] = [];
    for (let r = at.top; r <= Math.min(at.bottom, used.rows - 1); r++) {
      if (rows.has(r)) continue;
      for (let c = at.left; c <= Math.min(at.right, used.cols - 1); c++) {
        if (cols.has(c)) continue;
        if (out.length >= most) return out;
        out.push(f(si, r, c));
      }
    }
    return out;
  };
  const number = (si: number, r: number, c: number) => {
    const v = calc!.value(si, r, c);
    return typeof v === "number" ? v : null;
  };
  const numbers = (src: string | undefined) => cells(src, number) ?? readOwn(src)?.map((v) => (typeof v === "number" ? v : null)) ?? [];
  const words = (src: string | undefined) => (src ? (cells(src, text)?.join(" ") ?? (src.startsWith("=") ? "" : src)) : "");
  const series = chart.series.map((s) => ({ name: words(s.name), values: numbers(s.values), xs: chart.type === "scatter" ? numbers(s.cats) : [] }));
  const cats = chart.series.map((s) => s.cats).find(Boolean);
  const labels = chart.type === "scatter" ? [] : (cells(cats, text) ?? readOwn(cats)?.map(String) ?? []);
  return { title: words(chart.title), labels, series };
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const r1 = (n: number) => Math.round(n * 10) / 10;
const INK = "#404040";
const SIZE = 11;
const wide = (s: string, size = SIZE) => [...s].length * size * 0.56;
const cut = (s: string, room: number, size = SIZE) => {
  const n = Math.max(1, Math.floor(room / (size * 0.56)));
  const all = [...s.replace(/\s+/g, " ")];
  return all.length > n ? `${all.slice(0, Math.max(1, n - 1)).join("")}…` : all.join("");
};
const text = (x: number, y: number, s: string, o: { anchor?: string; size?: number; bold?: boolean; turn?: boolean } = {}) =>
  `<text ${o.turn ? `transform="translate(${r1(x)} ${r1(y)}) rotate(-90)"` : `x="${r1(x)}" y="${r1(y)}"`} text-anchor="${o.anchor ?? "start"}" font-size="${o.size ?? SIZE}"${o.bold ? ' font-weight="600"' : ""} fill="${INK}">${esc(s)}</text>`;

/** Text over bars and slices, with a white edge that keeps it readable on any colour. */
const halo = (s: string) => `<g paint-order="stroke" stroke="#ffffff" stroke-width="3" stroke-linejoin="round">${s}</g>`;

/** The sum of the values under each one of a stack, for positive and negative ones apart. */
function stacked(series: (number | null)[][], percent: boolean): [number, number][][] {
  const n = Math.max(0, ...series.map((v) => v.length));
  const [up, down, total] = [Array<number>(n).fill(0), Array<number>(n).fill(0), Array<number>(n).fill(0)];
  for (const v of series) v.forEach((x, i) => (total[i]! += Math.abs(x ?? 0)));
  return series.map((v) =>
    Array.from({ length: v.length }, (_, i): [number, number] => {
      const x = percent ? (total[i] ? (v[i] ?? 0) / total[i]! : 0) : (v[i] ?? 0);
      const side = x < 0 ? down : up;
      const from = side[i]!;
      side[i] = from + x;
      return [from, from + x];
    }),
  );
}

/** The axis for some values: its marks, and where on it a value is (0 to 1). */
function scaleOf(values: number[], o: { zero: boolean; min?: number; max?: number; count: number }) {
  let [low, high] = [Infinity, -Infinity];
  for (const v of values) {
    if (v < low) low = v;
    if (v > high) high = v;
  }
  if (low > high) [low, high] = [0, 1];
  // As in Excel, values that lie close together are shown close up, except where bars or areas stand on zero.
  if (o.zero || low <= 0 || high <= 0 || (high - low) / high > 1 / 6) [low, high] = [Math.min(0, low), Math.max(0, high)];
  if (o.min !== undefined) low = o.min;
  if (o.max !== undefined) high = o.max;
  // Ends too close for numbers of their size to stand between them are moved apart.
  if (!(high - low > Math.max(Math.abs(low), Math.abs(high)) * 1e-9)) high = low + (Math.abs(low) || 1);
  let marks = niceTicks(low, high, o.count).slice(0, 50);
  if (o.min !== undefined) marks = marks.filter((t) => t >= low);
  if (o.max !== undefined) marks = marks.filter((t) => t <= high);
  const from = o.min ?? marks[0] ?? low;
  const to = o.max ?? marks[marks.length - 1] ?? high;
  return { marks, from, to, at: (v: number) => Math.min(1, Math.max(0, (v - from) / (to - from || 1))) };
}

/** A chart as SVG that fills its box; all text in it is escaped. */
export function chartSvg(chart: SheetChart, data: ChartData, W: number, H: number, locale: string): string {
  const { type } = chart;
  const parts: string[] = [`<rect x="0.5" y="0.5" width="${r1(W - 1)}" height="${r1(H - 1)}" fill="#ffffff" stroke="#d9d9d9"/>`];
  const plain = new Intl.NumberFormat(locale, { maximumSignificantDigits: 6 });
  const share = new Intl.NumberFormat(locale, { style: "percent", maximumFractionDigits: 0 });
  const shown = (v: number) => (chart.format && formatNumber(v, chart.format, locale)?.text) || plain.format(v);
  let [top, left, bottom, right] = [10, 10, H - 10, W - 10];
  if (data.title) {
    parts.push(text(W / 2, top + 14, cut(data.title, W - 20, 15), { anchor: "middle", size: 15, bold: true }));
    top += 26;
  }
  const count = Math.max(0, ...data.series.map((s) => s.values.length));
  const round = isRound(type);
  const pointColor = (i: number) => {
    const c = chart.series[0]?.points?.[i] ?? CHART_COLORS[i % CHART_COLORS.length]!;
    return c === "none" ? "none" : `#${c}`;
  };
  const colors = chart.series.map((s, i) => (seriesColor(s, i) === "none" ? "none" : `#${seriesColor(s, i)}`));
  const legend = (round ? Array.from({ length: Math.min(count, 100) }, (_, i) => ({ name: data.labels[i] ?? String(i + 1), color: pointColor(i) })) : data.series.map((s, i) => ({ name: s.name || String(i + 1), color: colors[i]! }))).filter((e) => e.color !== "none");
  if (chart.legend && legend.length) {
    const key = (x: number, y: number, e: { name: string; color: string }, room: number) => parts.push(`<rect x="${r1(x)}" y="${r1(y - 8)}" width="9" height="9" fill="${e.color}"/>`, text(x + 14, y, cut(e.name, room)));
    if (chart.legend === "r" || chart.legend === "l") {
      const room = Math.min(W * 0.3, Math.max(...legend.map((e) => wide(e.name))) + 4);
      const x = chart.legend === "r" ? right - room - 14 : left;
      const fit = Math.max(1, Math.floor((bottom - top) / 16));
      const y = Math.max(top + 10, (top + bottom) / 2 - Math.min(fit, legend.length) * 8 + 8);
      legend.slice(0, fit).forEach((e, i) => key(x, y + i * 16, e, room));
      if (chart.legend === "r") right -= room + 24;
      else left += room + 24;
    } else {
      const widths = legend.map((e) => Math.min(140, wide(e.name)) + 26);
      let fit = 0;
      let used = 0;
      while (fit < widths.length && used + widths[fit]! <= W - 20) used += widths[fit++]!;
      let x = (W - used) / 2;
      const y = chart.legend === "b" ? bottom - 2 : top + 8;
      legend.slice(0, Math.max(1, fit)).forEach((e, i) => {
        key(x, y, e, 140);
        x += widths[i]!;
      });
      if (chart.legend === "b") bottom -= 20;
      else top += 20;
    }
  }
  const done = () => `<svg xmlns="http://www.w3.org/2000/svg" width="100%" height="100%" viewBox="0 0 ${r1(W)} ${r1(H)}" preserveAspectRatio="none" font-family="system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif">${parts.join("")}</svg>`;

  if (round) {
    // A pie has its first series, a doughnut a ring for each.
    const rings = type === "pie" ? data.series.slice(0, 1) : data.series;
    const [cx, cy, R] = [(left + right) / 2, (top + bottom) / 2, Math.max(4, Math.min(right - left, bottom - top) / 2 - 4)];
    const hole = type === "pie" ? 0 : R * 0.5;
    rings.forEach((s, k) => {
      const [inner, outer] = [hole + ((R - hole) * k) / rings.length, hole + ((R - hole) * (k + 1)) / rings.length];
      const total = s.values.reduce<number>((a, v) => a + Math.abs(v ?? 0), 0);
      let a = -Math.PI / 2;
      s.values.forEach((v, i) => {
        if (!v || !total) return;
        const part = Math.abs(v) / total;
        const b = a + part * Math.PI * 2;
        const p = (r: number, t: number) => `${r1(cx + r * Math.cos(t))},${r1(cy + r * Math.sin(t))}`;
        // An arc can't end where it starts: a whole ring is two halves.
        const arc = (r: number, from: number, to: number, sweep: 0 | 1) => (part > 0.999 ? `A${r1(r)},${r1(r)} 0 0 ${sweep} ${p(r, (from + to) / 2)} ` : "") + `A${r1(r)},${r1(r)} 0 ${part > 0.5 && part <= 0.999 ? 1 : 0} ${sweep} ${p(r, to)}`;
        parts.push(`<path d="M${p(outer, a)} ${arc(outer, a, b, 1)} ${inner ? `L${p(inner, b)} ${arc(inner, b, a, 0)}` : `L${r1(cx)},${r1(cy)}`} Z" fill="${pointColor(i)}" stroke="#ffffff"/>`);
        if (chart.labels && part > 0.03) {
          const [mid, r] = [(a + b) / 2, inner ? (inner + outer) / 2 : outer * 0.7];
          parts.push(halo(text(cx + r * Math.cos(mid), cy + r * Math.sin(mid) + 4, chart.labels === "percent" ? share.format(part) : shown(v), { anchor: "middle" })));
        }
        a = b;
      });
    });
    return done();
  }

  const flat = type === "bar";
  const scatter = type === "scatter";
  const isLine = (i: number) => type === "line" || scatter || !!chart.series[i]!.line;
  const onSecond = (i: number) => !!chart.series[i]!.second;
  // Series are stacked with those of the same kind on the same axis; lines beside columns stand alone.
  const spans: [number, number][][] = data.series.map((s) => s.values.map((v): [number, number] => [0, v ?? 0]));
  if (chart.stack && !scatter)
    for (const second of [false, true]) {
      const together = data.series.map((_, i) => i).filter((i) => onSecond(i) === second && !chart.series[i]!.line);
      stacked(together.map((i) => data.series[i]!.values), chart.stack === "percent").forEach((v, k) => (spans[together[k]!] = v));
    }
  const percent = chart.stack === "percent" && !scatter;
  const scale = (second: boolean) => {
    const mine = data.series.map((_, i) => i).filter((i) => onSecond(i) === second);
    const values = mine.flatMap((i) => spans[i]!.flatMap(([a, b], k) => (data.series[i]!.values[k] === null ? [] : chart.stack && !chart.series[i]!.line ? [a, b] : [b])));
    return scaleOf(values, { zero: mine.some((i) => !isLine(i)), count: Math.max(2, Math.round((flat ? right - left : bottom - top) / (flat ? 70 : 40))), ...(second ? {} : { min: chart.min, max: chart.max }) });
  };
  const mainY = scale(false);
  const sideY = data.series.some((_, i) => onSecond(i)) ? scale(true) : null;
  const mark = (v: number) => (percent && !chart.format ? share.format(v) : shown(v));

  const labelOf = (i: number) => data.labels[i] ?? String(i + 1);
  const labelRoom = flat ? Math.min(W * 0.3, Math.max(10, ...Array.from({ length: Math.min(count, 500) }, (_, i) => wide(labelOf(i))))) : 0;
  const titles = { left: flat ? chart.xTitle : chart.yTitle, bottom: flat ? chart.yTitle : chart.xTitle };
  const title = (s: string | undefined) => (s && !chartRange(s) ? s : "");
  if (title(titles.left)) {
    parts.push(text(left + 10, (top + bottom) / 2, cut(titles.left!, bottom - top), { anchor: "middle", turn: true }));
    left += 18;
  }
  if (title(titles.bottom)) {
    parts.push(text((left + right) / 2, bottom - 3, cut(titles.bottom!, right - left), { anchor: "middle" }));
    bottom -= 18;
  }
  left += flat ? labelRoom + 8 : Math.max(...mainY.marks.map((t) => wide(mark(t))), 8) + 8;
  if (sideY && !flat) right -= Math.max(...sideY.marks.map((t) => wide(mark(t))), 8) + 8;
  if (sideY && flat) top += 16;
  // Room for half of the last number under the plot.
  if (flat || scatter) right -= 14;
  bottom -= 18;
  top += 4;
  const [pw, ph] = [Math.max(1, right - left), Math.max(1, bottom - top)];
  /** Where a value is, from the edges of the plot. */
  const place = (v: number, second = false) => (flat ? left + (second && sideY ? sideY : mainY).at(v) * pw : bottom - (second && sideY ? sideY : mainY).at(v) * ph);
  for (const t of mainY.marks) {
    const p = r1(place(t));
    const stroke = t === 0 ? "#a6a6a6" : "#e3e3e3";
    parts.push(flat ? `<path d="M${p},${r1(top)}V${r1(bottom)}" stroke="${stroke}"/>` : `<path d="M${r1(left)},${p}H${r1(right)}" stroke="${stroke}"/>`, flat ? text(p, bottom + 14, mark(t), { anchor: "middle" }) : text(left - 6, p + 4, mark(t), { anchor: "end" }));
  }
  for (const t of sideY?.marks ?? []) parts.push(flat ? text(place(t, true), top - 5, mark(t), { anchor: "middle" }) : text(right + 6, place(t, true) + 4, mark(t)));

  const xScale = scatter ? scaleOf(data.series.flatMap((s) => s.values.map((_, i) => s.xs[i] ?? (s.xs.some((x) => x !== null) ? NaN : i + 1)).filter(Number.isFinite)), { zero: false, count: Math.max(2, Math.round(pw / 70)) }) : null;
  const n = Math.max(1, count);
  const band = (flat ? ph : pw) / n;
  // In bar charts the first category is at the bottom, as in Excel.
  const middle = (i: number) => {
    const k = (chart.reverse ? n - 1 - i : i) + 0.5;
    return flat ? bottom - k * band : left + k * band;
  };
  if (xScale) for (const t of xScale.marks) parts.push(text(left + xScale.at(t) * pw, bottom + 14, plain.format(t), { anchor: "middle" }));
  else {
    const widest = Math.max(1, ...Array.from({ length: Math.min(count, 500) }, (_, i) => wide(labelOf(i))));
    const every = Math.max(1, Math.ceil((flat ? 13 : Math.min(widest, 90) + 8) / band));
    for (let i = 0; i < count; i += every) parts.push(flat ? text(left - 6, middle(i) + 4, cut(labelOf(i), labelRoom), { anchor: "end" }) : text(middle(i), bottom + 14, cut(labelOf(i), Math.max(band * every - 4, 12)), { anchor: "middle" }));
  }

  const over: string[] = [];
  const label = (x: number, y: number, v: number, anchor = "middle") => {
    if (chart.labels && count <= 200) over.push(text(x, y, shown(v), { anchor }));
  };
  const bars = data.series.map((_, i) => i).filter((i) => !isLine(i) && type !== "area");
  const slots = chart.stack ? 1 : Math.max(1, bars.length);
  const barWidth = (band * 0.72) / slots;
  for (const i of [...data.series.keys()].filter((k) => !isLine(k)).concat([...data.series.keys()].filter(isLine))) {
    const [s, color, second] = [data.series[i]!, colors[i]!, onSecond(i)];
    if (color === "none") continue;
    if (!isLine(i) && type !== "area") {
      const slot = chart.stack ? 0 : flat ? slots - 1 - bars.indexOf(i) : bars.indexOf(i);
      s.values.forEach((v, k) => {
        if (v === null) return;
        const [a, b] = spans[i]![k]!.map((x) => place(x, second)) as [number, number];
        const at = middle(k) - band * 0.36 + slot * barWidth;
        const [from, long] = [Math.min(a, b), Math.abs(a - b)];
        parts.push(flat ? `<rect x="${r1(from)}" y="${r1(at)}" width="${r1(long)}" height="${r1(Math.max(0.5, barWidth * 0.94))}" fill="${color}"/>` : `<rect x="${r1(at)}" y="${r1(from)}" width="${r1(Math.max(0.5, barWidth * 0.94))}" height="${r1(long)}" fill="${color}"/>`);
        const mid = at + barWidth * 0.47;
        if (chart.stack) label(flat ? (a + b) / 2 : mid, flat ? mid + 4 : (a + b) / 2 + 4, v);
        else label(flat ? b + (v < 0 ? -4 : 4) : mid, flat ? mid + 4 : b + (v < 0 ? 13 : -4), v, flat ? (v < 0 ? "end" : "start") : "middle");
      });
      continue;
    }
    const points = s.values.map((v, k): [number, number, number] | null => {
      if (v === null) return null;
      const x = xScale ? (s.xs.some((q) => q !== null) ? s.xs[k] : k + 1) : null;
      if (xScale && (x === null || x === undefined)) return null;
      return [xScale ? left + xScale.at(x!) * pw : middle(k), place(spans[i]![k]![1], second), k];
    });
    if (type === "area" && !isLine(i)) {
      const at = points.map((p, k) => p ?? ([middle(k), place(spans[i]![k]![0], second), k] as const));
      if (at.length) parts.push(`<path d="M${at.map((p) => `${r1(p[0])},${r1(p[1])}`).join("L")}L${at.map((p) => `${r1(p[0])},${r1(place(spans[i]![p[2]]![0], second))}`).reverse().join("L")}Z" fill="${color}" fill-opacity="${chart.stack ? 1 : 0.75}"/>`);
    } else {
      // Empty cells leave a gap in the line.
      const line = points.reduce((d, p, k) => (p ? `${d}${points[k - 1] ? "L" : "M"}${r1(p[0])},${r1(p[1])}` : d), "");
      if (line && (!scatter || chart.joined)) parts.push(`<path d="${line}" fill="none" stroke="${color}" stroke-width="2.25" stroke-linejoin="round" stroke-linecap="round"/>`);
      if (scatter || count <= 60) for (const p of points) if (p) parts.push(`<circle cx="${r1(p[0])}" cy="${r1(p[1])}" r="${scatter ? 3.5 : 2.75}" fill="${color}"/>`);
    }
    points.forEach((p) => p && label(p[0], p[1] - 7, s.values[p[2]]!));
  }
  if (over.length) parts.push(halo(over.join("")));
  return done();
}

/* ---------- making charts ---------- */

/** The filled cells around a cell, as far as they hang together. */
export function areaAround(book: EditBook, sheet: number, row: number, col: number): MergedRange {
  const s = book.sheets[sheet]!;
  const { rows, cols } = sheetSize(s);
  const full = (r: number, c: number) => (s.cells[r]?.[c] ?? "") !== "";
  const a = { top: row, left: col, bottom: row, right: col };
  const anyRow = (r: number) => {
    for (let c = Math.max(0, a.left - 1); c <= Math.min(cols - 1, a.right + 1); c++) if (full(r, c)) return true;
    return false;
  };
  const anyCol = (c: number) => {
    for (let r = Math.max(0, a.top - 1); r <= Math.min(rows - 1, a.bottom + 1); r++) if (full(r, c)) return true;
    return false;
  };
  for (let grown = true; grown; ) {
    grown = false;
    while (a.bottom + 1 < rows && anyRow(a.bottom + 1)) [a.bottom, grown] = [a.bottom + 1, true];
    while (a.right + 1 < cols && anyCol(a.right + 1)) [a.right, grown] = [a.right + 1, true];
    while (a.top > 0 && a.top <= rows && anyRow(a.top - 1)) [a.top, grown] = [a.top - 1, true];
    while (a.left > 0 && a.left <= cols && anyCol(a.left - 1)) [a.left, grown] = [a.left - 1, true];
  }
  return a;
}

const absolute = (sheet: string, top: number, left: number, bottom = top, right = left) => `=${sheetPrefix(sheet)}$${colName(left)}$${top + 1}${top === bottom && left === right ? "" : `:$${colName(right)}$${bottom + 1}`}`;

/**
 * The series of a range of cells: one for each column, or for each row where the range is wider than it is long. A first row
 * and column of names (or dates) become the names of the series and the categories. Null without any numbers.
 */
export function seriesFromRange(book: EditBook, calc: Calculator, sheet: number, box: MergedRange, scatter = false): ChartSeries[] | null {
  const s = book.sheets[sheet]!;
  const used = sheetSize(s);
  const [top, left, bottom, right] = [box.top, box.left, Math.min(box.bottom, used.rows - 1), Math.min(box.right, used.cols - 1)];
  if (bottom < top || right < left) return null;
  /** Whether a cell has a number that is no date. */
  const amount = (r: number, c: number) => typeof calc.value(sheet, r, c) === "number" && !isDateCode(s.styles?.[r]?.[c]?.numFmt ?? "") && !isoToSerial(s.cells[r]?.[c] ?? "");
  const filled = (r: number, c: number) => (s.cells[r]?.[c] ?? "") !== "";
  const lines = Math.min(bottom, top + 5000);
  const some = (r0: number, r1: number, c0: number, c1: number, f: (r: number, c: number) => boolean) => {
    for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) if (f(r, c)) return true;
    return false;
  };
  if (!some(top, lines, left, right, amount)) return null;
  const corner = !filled(top, left);
  const headRow = bottom > top && (!some(top, top, left, right, amount) || (corner && some(top, top, left + 1, right, filled)));
  const first = top + (headRow ? 1 : 0);
  const byText = right > left && (corner || !some(first, lines, left, left, amount));
  // The x values of a scatter chart are its first column, numbers or not.
  const headCol = byText || (scatter && right > left);
  const from = left + (headCol ? 1 : 0);
  const [rows, cols] = [bottom - first + 1, right - from + 1];
  const name = s.name;
  if (cols > rows && !scatter)
    return Array.from({ length: Math.min(rows, MAX_SERIES) }, (_, i) => ({ values: absolute(name, first + i, from, first + i, right), ...(headCol ? { name: absolute(name, first + i, left) } : {}), ...(headRow ? { cats: absolute(name, top, from, top, right) } : {}) }));
  return Array.from({ length: Math.min(cols, MAX_SERIES) }, (_, i) => ({ values: absolute(name, first, from + i, bottom, from + i), ...(headRow ? { name: absolute(name, top, from + i) } : {}), ...(headCol ? { cats: absolute(name, first, left, bottom, left) } : {}) }));
}

/** A new chart of a range. */
export function chartFromRange(book: EditBook, calc: Calculator, sheet: number, box: MergedRange, type: ChartKind = "column"): SheetChart | null {
  const series = seriesFromRange(book, calc, sheet, box, type === "scatter");
  if (!series?.length) return null;
  return { type, series, ...(series.length === 1 && series[0]!.name ? { title: series[0]!.name } : {}), ...(series.length > 1 || isRound(type) ? { legend: "b" as const } : {}) };
}

/** The range all of a chart's cells are in, where they are on one sheet. */
export function chartArea(chart: SheetChart): ChartRange | null {
  let all: ChartRange | null = null;
  for (const src of chart.series.flatMap((s) => [s.values, s.name, s.cats])) {
    if (!src?.startsWith("=")) continue;
    const at = chartRange(src);
    if (!at || (all && all.sheet.toLowerCase() !== at.sheet.toLowerCase())) return null;
    all = all ? { sheet: all.sheet, top: Math.min(all.top, at.top), left: Math.min(all.left, at.left), bottom: Math.max(all.bottom, at.bottom), right: Math.max(all.right, at.right) } : at;
  }
  return all;
}

/** A chart as another kind, without what that kind doesn't have. */
export function withType(chart: SheetChart, type: ChartKind): SheetChart {
  const next: SheetChart = { ...chart, type };
  if (isRound(type) || type === "scatter") delete next.stack;
  if (!isRound(type) && next.labels === "percent") next.labels = "value";
  if (type !== "column" && type !== "area") 
    next.series = next.series.map((x) => {
      const s = { ...x };
      delete s.line;
      delete s.second;
      return s;
    });
  if (isRound(type)) next.legend ??= "b";
  return next;
}
