/**
 * Charts that hold their own values, as those in presentations do: the small table that goes into the file with them, and
 * how they are drawn on a slide. Own code.
 */
import { CHART_TYPES, mapChart, MAX_SERIES, odfChartTable, ownValues, readOdfChart, readOwn, type ChartSeries, type SheetChart } from "./sheet-charts";
import { chartShelf } from "./sheet-pictures";
import { parseXml, type XNode } from "./xml";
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

/** A chart as an SVG file of its own, `by` times as large as it is drawn. */
function ownSvg(chart: SheetChart, w: number, h: number, locale: string, by: number): string {
  const [width, height] = [w, h].map((v) => Math.max(1, Math.round(v * by)));
  return chartSvg(chart, chartData({ sheets: [] }, null, chart, locale), w, h, locale).replace(' stroke="#d9d9d9"/>', "/>").replace('width="100%" height="100%"', `width="${width}" height="${height}"`);
}

/** The drawing for a key above, as an SVG file with a size of its own; null for other keys. */
export function keySvg(key: string, locale: string): string | null {
  if (!key.startsWith("chart:")) return null;
  const [w, h, chart] = JSON.parse(key.slice(6)) as [number, number, SheetChart];
  // Three times its size for sharp slide pictures, within what browsers can draw.
  return ownSvg(chart, w, h, locale, Math.min(3, 4096 / Math.max(w, h)));
}

/** A chart as an address for <img>. */
export const chartUri = (chart: SheetChart, w: number, h: number, locale: string): string => `data:image/svg+xml;charset=utf-8,${encodeURIComponent(ownSvg(chart, Math.max(1, Math.round(w)), Math.max(1, Math.round(h)), locale, 1))}`;

/** The charts of an ODF file's embedded objects, with the values they bring along; null for objects that aren't charts that can be drawn. */
export function odfOwnCharts(read: (path: string) => Uint8Array | null, sizeOf: (path: string) => number): (object: XNode | undefined) => SheetChart | null {
  const chartAt = chartShelf(
    (path) => read(`${path}/content.xml`),
    (path) => sizeOf(`${path}/content.xml`),
    (bytes) => {
      const doc = parseXml(new TextDecoder().decode(bytes));
      const table = odfChartTable(doc);
      const chart = table && readOdfChart(doc, new Set([table.name.toLowerCase()]));
      return chart && ownedChart(chart, table.at);
    },
  );
  return (object) => {
    const href = (object?.attrs["xlink:href"] ?? "").replace(/^\.\//, "").replace(/\/$/, "");
    return href ? chartAt(href) : null;
  };
}

/** The size of charts that come without one, in pixels. */
export const CHART_SIZE = { width: 480, height: 288 };
/** The longest description of a chart that is read back from a page. */
const MAX_CHART_TEXT = 500_000;

/** A chart with values of its own from the JSON a page holds for it, whoever wrote that; null when it isn't one. */
export function chartOfText(text: string | undefined): SheetChart | null {
  if (!text || text.length > MAX_CHART_TEXT) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
  if (!isObject(raw) || !Array.isArray(raw.series)) return null;
  const type = CHART_TYPES.find((t) => t === (raw as Record<string, unknown>).type);
  if (!type) return null;
  const words = (v: unknown) => (typeof v === "string" && v && !v.startsWith("=") ? v.slice(0, 500) : undefined);
  const own = (v: unknown) => {
    const list = typeof v === "string" ? readOwn(v) : null;
    return list ? ownValues(list) : undefined;
  };
  const number = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
  const oneOf = <T extends string>(v: unknown, all: readonly T[]) => all.find((x) => x === v);
  const color = (v: unknown) => (typeof v === "string" && /^([0-9A-F]{6}|none)$/.test(v) ? v : undefined);
  const yes = (v: unknown): true | undefined => (v === true ? true : undefined);
  const known = <T extends object>(o: T): T => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as T;
  const series = raw.series.slice(0, MAX_SERIES).flatMap((s: unknown): ChartSeries[] => {
    const values = isObject(s) ? own(s.values) : undefined;
    if (!isObject(s) || !values) return [];
    const points = Array.isArray(s.points) ? s.points.slice(0, 100).map((p) => color(p) ?? null) : undefined;
    return [known({ values, name: words(s.name), cats: own(s.cats), color: color(s.color), points, line: yes(s.line), second: yes(s.second) })];
  });
  if (!series.length) return null;
  return known({
    type,
    series,
    stack: oneOf(raw.stack, ["stacked", "percent"]),
    title: words(raw.title),
    xTitle: words(raw.xTitle),
    yTitle: words(raw.yTitle),
    legend: oneOf(raw.legend, ["r", "b", "t", "l"]),
    labels: oneOf(raw.labels, ["value", "percent"]),
    min: number(raw.min),
    max: number(raw.max),
    format: words(raw.format)?.slice(0, 200),
    reverse: yes(raw.reverse),
    joined: yes(raw.joined),
  });
}
