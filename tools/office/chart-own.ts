/**
 * Charts that hold their own values, as those in presentations do: the small table that goes into the file with them, and
 * how they are drawn on a slide. Own code.
 */
import { mapChart, ownValues, readOwn, type SheetChart } from "./sheet-charts";
import { sheetPrefix } from "./sheet/formula";
import { chartData, chartSvg } from "./sheet/chart-draw";

export interface ChartTable {
  /** The name of the sheet the values are on. */
  name: string;
  /** Its rows, the first with the names of the series. */
  rows: (string | number)[][];
  /** The chart with its series pointing at the table. */
  chart: SheetChart;
  /** The values behind each of its formulas. */
  valuesOf: (src: string) => (string | number)[] | null;
}

const column = (i: number): string => (i < 26 ? "" : column(Math.floor(i / 26) - 1)) + String.fromCharCode(65 + (i % 26));

/** The values of a chart laid out as a table: the categories first, then a column for each series. */
export function chartTable(chart: SheetChart, name = "Sheet1"): ChartTable {
  const columns: { head: string; values: (string | number)[] }[] = [];
  const known = new Map<string, (string | number)[]>();
  const cats = new Map<string, string>();
  const add = (head: string, values: (string | number)[]) => {
    const c = column(columns.push({ head, values }) - 1);
    const src = `=${sheetPrefix(name)}$${c}$2:$${c}$${Math.max(2, values.length + 1)}`;
    known.set(src, values);
    known.set(`=${sheetPrefix(name)}$${c}$1`, [head]);
    return { src, title: `=${sheetPrefix(name)}$${c}$1` };
  };
  const series = chart.series.map((s) => {
    const next = { ...s };
    if (s.cats) {
      if (!cats.has(s.cats)) cats.set(s.cats, add("", readOwn(s.cats) ?? []).src);
      next.cats = cats.get(s.cats)!;
    }
    // The first column is for the categories, there or not.
    if (!columns.length) add("", []);
    const { src, title } = add(s.name ?? "", readOwn(s.values) ?? []);
    next.values = src;
    if (s.name) next.name = title;
    return next;
  });
  const length = Math.max(0, ...columns.map((c) => c.values.length));
  const rows = [columns.map((c) => c.head), ...Array.from({ length }, (_, r) => columns.map((c) => c.values[r] ?? ""))];
  return { name, rows, chart: { ...chart, series }, valuesOf: (src) => known.get(src) ?? null };
}

/** A chart that points at a table of its own, holding the values instead. */
export function ownedChart(chart: SheetChart, valuesAt: (src: string) => (string | number | null)[]): SheetChart {
  const text = (src: string | undefined) => (src === undefined ? undefined : valuesAt(src).join(" ") || undefined);
  // The names are read before the formulas are changed.
  const names = chart.series.map((s) => (s.name?.startsWith("=") ? text(s.name) : s.name));
  const title = chart.title?.startsWith("=") ? text(chart.title) : chart.title;
  const next = mapChart(chart, (src) => ownValues(valuesAt(src)));
  const out: SheetChart = { ...next, series: next.series.map((s, i) => ({ ...s, name: names[i] })) };
  for (const s of out.series) if (!s.name) delete s.name;
  if (title) out.title = title;
  else delete out.title;
  return out;
}

/** Charts on slides are drawn for a smaller box and enlarged, so that their text can be read. */
const ENLARGED = 1.5;

/** What stands for a chart among the pictures of a slide: all that its drawing depends on. */
export const chartKey = (chart: SheetChart, w: number, h: number): string => `chart:${JSON.stringify([Math.max(1, Math.round(w / 9525 / ENLARGED)), Math.max(1, Math.round(h / 9525 / ENLARGED)), chart])}`;

/** The drawing for a key above, as an SVG file with a size of its own; null for other keys. */
export function keySvg(key: string, locale: string): string | null {
  if (!key.startsWith("chart:")) return null;
  const [w, h, chart] = JSON.parse(key.slice(6)) as [number, number, SheetChart];
  // Three times its size for sharp slide pictures, within what browsers can draw.
  const by = Math.min(3, 4096 / Math.max(w, h));
  return chartSvg(chart, chartData({ sheets: [] }, null, chart, locale), w, h, locale).replace(' stroke="#d9d9d9"/>', "/>").replace('width="100%" height="100%"', `width="${Math.max(1, Math.round(w * by))}" height="${Math.max(1, Math.round(h * by))}"`);
}
