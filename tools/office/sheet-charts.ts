/**
 * Charts on sheets: column, bar, line, area, pie, doughnut and scatter charts whose series point at cells, read from and
 * written to the chart parts of XLSX files and the chart objects of ODS files. Own code.
 */
import { table } from "@/lib/table";
import { mapReferences, MAX_COLS, MAX_ROWS, type RefSpan } from "./sheet/formula";
import { fromOdf, toOdf } from "./sheet/odf-formula";
import { formatNumber, isDateCode } from "./num-format";
import type { XNode } from "./xml";

export const CHART_TYPES = ["column", "bar", "line", "area", "pie", "doughnut", "scatter"] as const;
export type ChartKind = (typeof CHART_TYPES)[number];

export interface ChartSeries {
  /** Cells as a formula with its sheet ("=Data!$B$2:$B$9"), or numbers of its own ("={1,2,3}"). */
  values: string;
  /** Its name: such a formula, or text. */
  name?: string;
  /** What stands under the values (for scatter charts, the x values). */
  cats?: string;
  /** "4472C4", or "none" for one that isn't drawn. */
  color?: string;
  /** Colours of single points, for pie and doughnut charts. */
  points?: (string | null)[];
  /** In a column or area chart: drawn as a line. */
  line?: true;
  /** Measured by a second axis at the right. */
  second?: true;
}

export interface SheetChart {
  type: ChartKind;
  series: ChartSeries[];
  stack?: "stacked" | "percent";
  /** Text, or a cell as a formula. */
  title?: string;
  /** The titles of the axes: under the categories (or x values), and of the values. */
  xTitle?: string;
  yTitle?: string;
  legend?: "r" | "b" | "t" | "l";
  labels?: "value" | "percent";
  /** The ends of the value axis, where they are set, and its number format. */
  min?: number;
  max?: number;
  format?: string;
  /** The categories from the other end. */
  reverse?: true;
  /** Of a scatter chart: its points joined by lines. */
  joined?: true;
}

export const MAX_SERIES = 100;
/** The most points a series keeps of its own, where it doesn't point at cells of the file. */
const MAX_OWN = 1000;
const MAX_TITLE = 500;

/** Colours of a chart's series that have none of their own (Okabe–Ito, distinguishable with colour-vision deficiencies). */
export const CHART_COLORS = ["0072B2", "E69F00", "009E73", "D55E00", "56B4E9", "CC79A7", "F0E442", "7F7F7F"];
export const seriesColor = (s: ChartSeries, i: number) => s.color ?? CHART_COLORS[i % CHART_COLORS.length]!;

export const isRound = (t: ChartKind) => t === "pie" || t === "doughnut";

/* ---------- references ---------- */

export interface ChartRange {
  sheet: string;
  top: number;
  left: number;
  bottom: number;
  right: number;
}

/** The cells a formula stands for, when it is one reference with its sheet and nothing else. */
export function chartRange(src: string | undefined): ChartRange | null {
  if (!src?.startsWith("=") || src.length > 500) return null;
  const spans: RefSpan[] = [];
  const rest = mapReferences(src, (span) => {
    spans.push(span);
    return "";
  });
  const span = spans[0];
  if (spans.length !== 1 || rest.replace(/^=/, "").trim() || span!.sheet === undefined) return null;
  const { from, to = from, whole } = span!;
  return {
    sheet: span!.sheet,
    top: whole === "cols" ? 0 : Math.min(from.row, to.row),
    bottom: whole === "cols" ? MAX_ROWS - 1 : Math.max(from.row, to.row),
    left: whole === "rows" ? 0 : Math.min(from.col, to.col),
    right: whole === "rows" ? MAX_COLS - 1 : Math.max(from.col, to.col),
  };
}

/** The colours of a pie's points, for the files: each one a colour, so that other programs show the same ones. */
function pointColors(s: ChartSeries): string[] {
  const at = chartRange(s.values);
  const size = at ? (at.bottom - at.top + 1) * (at.right - at.left + 1) : (readOwn(s.values)?.length ?? 0);
  return Array.from({ length: Math.min(100, Math.max(size, 0)) }, (_, i) => s.points?.[i] ?? CHART_COLORS[i % CHART_COLORS.length]!);
}

/** Numbers and texts of a chart's own as a formula, and back. */
export const ownValues = (list: (string | number | null)[]) => `={${list.slice(0, MAX_OWN).map((v) => (typeof v === "number" ? String(v) : `"${(v ?? "").replace(/"/g, '""')}"`)).join(",")}}`;
export function readOwn(src: string | undefined): (string | number)[] | null {
  if (!src?.startsWith("={") || !src.endsWith("}")) return null;
  return [...src.slice(2, -1).matchAll(/"((?:[^"]|"")*)"|([^,"]+)/g)].map((m) => (m[2] !== undefined && Number.isFinite(Number(m[2])) ? Number(m[2]) : (m[1] ?? "").replace(/""/g, '"')));
}

/** A chart with its formulas changed; the same one when none is. */
export function mapChart(chart: SheetChart, f: (src: string) => string): SheetChart {
  let changed = false;
  const one = <T extends string | undefined>(src: T): T => {
    if (!src || !chartRange(src)) return src;
    const next = f(src) as T & string;
    if (next !== src) changed = true;
    return next;
  };
  const next: SheetChart = {
    ...chart,
    ...(chart.title ? { title: one(chart.title) } : {}),
    series: chart.series.map((s) => ({ ...s, values: one(s.values), ...(s.name ? { name: one(s.name) } : {}), ...(s.cats ? { cats: one(s.cats) } : {}) })),
  };
  return changed ? next : chart;
}

/* ---------- reading XML ---------- */

const local = (n: XNode) => n.name.replace(/^.*:/, "");
const nodes = (n: XNode | undefined) => (n?.children ?? []).filter((c): c is XNode => typeof c !== "string");
const kids = (n: XNode | undefined, name: string) => nodes(n).filter((c) => local(c) === name);
const kid = (n: XNode | undefined, ...path: string[]): XNode | undefined => path.reduce<XNode | undefined>((x, name) => kids(x, name)[0], n);
const textIn = (n: XNode | undefined): string => (n?.children ?? []).map((c) => (typeof c === "string" ? c : textIn(c))).join("");
const val = (n: XNode | undefined) => n?.attrs.val;
const on = (n: XNode | undefined) => !!n && val(n) !== "0" && val(n) !== "false";
const tidyText = (s: string) => s.replace(/[\0-\x1f\x7f]+/g, " ").trim().slice(0, MAX_TITLE) || undefined;
/** Leaves out what isn't there. */
const some = <T extends object>(o: T): T => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined && v !== false && v !== "")) as T;

/* ---------- XLSX ---------- */

export interface ChartSource {
  /** Names of the file's sheets, in small letters. */
  sheets: ReadonlySet<string>;
  /** The colours of the file's theme, in its own order. */
  theme: string[];
}

export const SCHEME = ["dk1", "lt1", "dk2", "lt2", "accent1", "accent2", "accent3", "accent4", "accent5", "accent6", "hlink", "folHlink"];
const ALIAS: Record<string, string> = table({ tx1: "dk1", bg1: "lt1", tx2: "dk2", bg2: "lt2" });

/** A drawing's fill: a colour, "none", or undefined where it is automatic or of another kind. */
function fillOf(parent: XNode | undefined, theme: string[]): string | undefined {
  if (kid(parent, "noFill")) return "none";
  const c = nodes(kid(parent, "solidFill"))[0];
  if (!c) return undefined;
  const base = local(c) === "srgbClr" ? val(c) : local(c) === "schemeClr" ? theme[SCHEME.indexOf(ALIAS[val(c) ?? ""] ?? val(c) ?? "")] : c.attrs.lastClr;
  if (!base || !/^[0-9a-f]{6}$/i.test(base)) return undefined;
  // Lighter and darker shades: the lightness is multiplied and added to, the same as mixing with white or black.
  const share = (name: string, other: number) => (kid(c, name) ? Math.min(1, Math.max(0, Number(val(kid(c, name))) / 100_000)) : other);
  const [mod, off] = [share("lumMod", 1), share("lumOff", 0)];
  return [0, 2, 4]
    .map((i) =>
      Math.round(Math.min(255, parseInt(base.slice(i, i + 2), 16) * mod + 255 * off))
        .toString(16)
        .padStart(2, "0"),
    )
    .join("")
    .toUpperCase();
}

const GROUPS: Record<string, ChartKind> = table({ barChart: "column", bar3DChart: "column", lineChart: "line", line3DChart: "line", areaChart: "area", area3DChart: "area", pieChart: "pie", pie3DChart: "pie", ofPieChart: "pie", doughnutChart: "doughnut", scatterChart: "scatter" });

/** A chart part's chart, or null for kinds that can't be shown (radar, stock, surface, bubble and mixed others). */
export function readXlsxChart(doc: XNode, src: ChartSource): SheetChart | null {
  const space = kid(doc, "chartSpace") ?? (local(doc) === "chartSpace" ? doc : undefined);
  const chart = kid(space, "chart");
  const plot = kid(chart, "plotArea");
  const groups = nodes(plot).filter((n) => /Chart$/.test(local(n)));
  if (!chart || !groups.length) return null;
  const kindOf = (g: XNode): ChartKind | undefined => (GROUPS[local(g)] === "column" && val(kid(g, "barDir")) === "bar" ? "bar" : GROUPS[local(g)]);
  const kinds = groups.map(kindOf);
  if (kinds.includes(undefined)) return null;
  const others = new Set(kinds.filter((k) => k !== "line"));
  if (others.size > 1 || (others.size && kinds.includes("line") && !others.has("column") && !others.has("area"))) return null;
  const type = [...others][0] ?? "line";
  const base = groups[kinds.indexOf(type)]!;

  /** Cells of this file, else the values the file last had for them. */
  const ref = (n: XNode | undefined, labels = false): string | undefined => {
    const f = textIn(kid(nodes(n)[0], "f")).trim();
    const at = f ? chartRange(`=${f}`) : null;
    if (at && src.sheets.has(at.sheet.toLowerCase())) return `=${f}`;
    const holder = nodes(n)[0];
    const cache = /Lit$/.test(holder ? local(holder) : "") ? holder : nodes(holder).find((x) => /Cache$/.test(local(x)));
    const points = local(cache ?? { name: "", attrs: {}, children: [] }) === "multiLvlStrCache" ? kids(kid(cache, "lvl"), "pt") : kids(cache, "pt");
    if (!points.length) return undefined;
    const numeric = /^num/.test(local(cache!));
    // Dates under the values are shown as the file formats them.
    const code = labels && numeric ? textIn(kid(cache, "formatCode")) : "";
    const list: (string | number | null)[] = [];
    for (const p of points) {
      const i = Number(p.attrs.idx);
      if (!Number.isInteger(i) || i < 0 || i >= MAX_OWN) continue;
      const v = textIn(kid(p, "v"));
      const x = numeric && v !== "" && Number.isFinite(Number(v)) ? Number(v) : (tidyText(v) ?? null);
      list[i] = typeof x === "number" && code && isDateCode(code) ? (formatNumber(x, code, "en")?.text ?? x) : x;
    }
    return ownValues(Array.from(list, (v) => v ?? null));
  };
  const nameOf = (tx: XNode | undefined): string | undefined => {
    if (kid(tx, "rich")) return tidyText(kids(kid(tx, "rich"), "p").map(textIn).join(" "));
    if (kid(tx, "v")) return tidyText(textIn(kid(tx, "v")));
    const f = ref(tx);
    const own = readOwn(f);
    return own ? tidyText(String(own[0] ?? "")) : f;
  };

  const axesOf = (g: XNode) => kids(g, "axId").map(val);
  const home = axesOf(base);
  const series: (ChartSeries & { order: number })[] = [];
  let labels: SheetChart["labels"];
  for (const [i, g] of groups.entries()) {
    const second = !isRound(type) && type !== "scatter" && !!home.length && !!axesOf(g).length && !axesOf(g).some((id) => home.includes(id));
    const line = kinds[i] === "line";
    for (const ser of kids(g, "ser")) {
      const values = ref(kid(ser, type === "scatter" ? "yVal" : "val"));
      for (const l of [kid(ser, "dLbls"), kid(g, "dLbls")]) labels ??= on(kid(l, "showPercent")) ? "percent" : on(kid(l, "showVal")) ? "value" : undefined;
      if (!values || series.length >= MAX_SERIES) continue;
      const sp = kid(ser, "spPr");
      const marker = kid(ser, "marker", "spPr");
      const color = line ? fillOf(kid(sp, "ln"), src.theme) : type === "scatter" ? (fillOf(marker, src.theme) ?? fillOf(kid(sp, "ln"), src.theme)) : fillOf(sp, src.theme);
      const points: (string | null)[] = [];
      if (isRound(type))
        for (const p of kids(ser, "dPt")) {
          const k = Number(val(kid(p, "idx")));
          const c = fillOf(kid(p, "spPr"), src.theme);
          if (c && Number.isInteger(k) && k >= 0 && k < MAX_OWN) points[k] = c;
        }
      const s: ChartSeries = some({ values, name: nameOf(kid(ser, "tx")), cats: ref(kid(ser, type === "scatter" ? "xVal" : "cat"), type !== "scatter"), color: isRound(type) || (type === "scatter" && color === "none") ? undefined : color, points: points.length ? Array.from(points, (x) => x ?? null) : undefined, line: line && type !== "line" ? (true as const) : undefined, second: second ? (true as const) : undefined });
      series.push({ ...s, order: Number(val(kid(ser, "order"))) || 0 });
    }
  }
  if (!series.length) return null;
  series.sort((a, b) => a.order - b.order);

  const axes = nodes(plot).filter((n) => /Ax$/.test(local(n)));
  const axis = (id: string | undefined) => axes.find((a) => id !== undefined && val(kid(a, "axId")) === id);
  const mine = home.map(axis).filter((a): a is XNode => !!a);
  const [xAxis, yAxis] = type === "scatter" ? [mine[0], mine[1]] : [mine.find((a) => local(a) !== "valAx"), mine.find((a) => local(a) === "valAx")];
  const end = (name: string) => {
    const v = Number(val(kid(yAxis, "scaling", name)) ?? NaN);
    return Number.isFinite(v) ? v : undefined;
  };
  const code = kid(yAxis, "numFmt")?.attrs;
  const grouping = val(kid(base, "grouping"));
  const title = kid(chart, "title");
  const legend = kid(chart, "legend");
  const joined = type === "scatter" && kids(base, "ser").some((s) => fillOf(kid(s, "spPr", "ln"), src.theme) !== "none" && val(kid(base, "scatterStyle")) !== "marker");
  return some<SheetChart>({
    type,
    series: series.map((x) => {
      const s: ChartSeries & { order?: number } = { ...x };
      delete s.order;
      return s;
    }),
    stack: grouping === "stacked" ? "stacked" : grouping === "percentStacked" ? "percent" : undefined,
    // A title without text of its own shows the name of the only series.
    title: title ? (nameOf(kid(title, "tx")) ?? (series.length === 1 ? series[0]!.name : undefined)) : undefined,
    xTitle: nameOf(kid(xAxis, "title", "tx")),
    yTitle: nameOf(kid(yAxis, "title", "tx")),
    legend: legend ? ((["r", "b", "t", "l"] as const).find((p) => p === val(kid(legend, "legendPos"))) ?? "r") : undefined,
    labels,
    min: end("min"),
    max: end("max"),
    format: code && !on({ name: "", children: [], attrs: { val: code.sourceLinked ?? "0" } }) && code.formatCode !== "General" ? code.formatCode?.slice(0, 200) : undefined,
    reverse: val(kid(xAxis, "scaling", "orientation")) === "maxMin" && type !== "scatter" ? true : undefined,
    joined: joined || undefined,
  });
}

export interface ChartPartOptions {
  /** The values behind a formula, to keep a copy of in the chart: as numbers for what is drawn, as text for names and categories. */
  valuesOf?: (src: string, kind: "str" | "num") => (string | number)[] | null;
  /** The relationship of the workbook the chart's cells are in, where it isn't the one around it. */
  workbook?: string;
}

/** The chart part of an XLSX file, or of a PPTX file with a workbook of its own. */
export function xlsxChartXml(chart: SheetChart, esc: (s: string) => string, o: ChartPartOptions = {}): string {
  const { type } = chart;
  const v = (name: string, value: string | number) => `<c:${name} val="${value}"/>`;
  const cells = (kind: "str" | "num", src: string) => {
    const own = readOwn(src);
    const points = (list: (string | number)[]) => `${kind === "num" ? "<c:formatCode>General</c:formatCode>" : ""}${v("ptCount", list.length)}${list.map((x, i) => (x === "" || (kind === "num" && typeof x !== "number") ? "" : `<c:pt idx="${i}"><c:v>${esc(String(x))}</c:v></c:pt>`)).join("")}`;
    if (own) return `<c:${kind}Lit>${points(own)}</c:${kind}Lit>`;
    const copy = o.valuesOf?.(src, kind);
    return `<c:${kind}Ref><c:f>${esc(src.slice(1))}</c:f>${copy ? `<c:${kind}Cache>${points(copy)}</c:${kind}Cache>` : ""}</c:${kind}Ref>`;
  };
  const isRef = (s: string) => /^=.*(!|#REF!)/.test(s) && (!!chartRange(s) || /#REF!/.test(s));
  const words = (s: string, size?: number) => `<c:tx>${isRef(s) ? cells("str", s) : `<c:rich><a:bodyPr/><a:p><a:pPr><a:defRPr${size ? ` sz="${size}"` : ""}/></a:pPr><a:r><a:rPr lang="en"${size ? ` sz="${size}"` : ""}/><a:t>${esc(s)}</a:t></a:r></a:p></c:rich>`}</c:tx>`;
  const title = (s: string | undefined, size?: number) => (s ? `<c:title>${words(s, size)}<c:overlay val="0"/></c:title>` : "");
  const fill = (c: string) => (c === "none" ? "<a:noFill/>" : `<a:solidFill><a:srgbClr val="${c}"/></a:solidFill>`);
  const ln = (c: string) => `<a:ln w="28575" cap="rnd">${fill(c)}<a:round/></a:ln>`;
  const labels = chart.labels ? `<c:dLbls>${v("showLegendKey", 0)}${v("showVal", chart.labels === "value" ? 1 : 0)}${v("showCatName", 0)}${v("showSerName", 0)}${v("showPercent", chart.labels === "percent" ? 1 : 0)}${v("showBubbleSize", 0)}</c:dLbls>` : "";
  const ser = (s: ChartSeries, kind: ChartKind) => {
    const i = chart.series.indexOf(s);
    const c = seriesColor(s, i);
    const name = s.name ? `<c:tx>${isRef(s.name) ? cells("str", s.name) : `<c:v>${esc(s.name)}</c:v>`}</c:tx>` : "";
    const mark = `<c:marker>${v("symbol", "circle")}${v("size", 5)}<c:spPr>${fill(c)}<a:ln>${fill(c)}</a:ln></c:spPr></c:marker>`;
    const look =
      kind === "line"
        ? `<c:spPr>${ln(c)}</c:spPr>${c === "none" ? `<c:marker>${v("symbol", "none")}</c:marker>` : mark}`
        : kind === "scatter"
          ? `<c:spPr>${ln(chart.joined ? c : "none")}</c:spPr>${mark}`
          : isRound(kind)
            ? pointColors(s).map((p, k) => `<c:dPt>${v("idx", k)}${v("bubble3D", 0)}<c:spPr>${fill(p)}</c:spPr></c:dPt>`).join("")
            : `<c:spPr>${fill(c)}</c:spPr>${kind === "area" ? "" : v("invertIfNegative", 0)}`;
    const data = kind === "scatter" ? `${s.cats ? `<c:xVal>${cells("num", s.cats)}</c:xVal>` : ""}<c:yVal>${cells("num", s.values)}</c:yVal>${v("smooth", 0)}` : `${s.cats ? `<c:cat>${cells("str", s.cats)}</c:cat>` : ""}<c:val>${cells("num", s.values)}</c:val>${kind === "line" ? v("smooth", 0) : ""}`;
    return `<c:ser>${v("idx", i)}${v("order", i)}${name}${look}${labels}${data}</c:ser>`;
  };
  const group = (kind: ChartKind, list: ChartSeries[], ids: [number, number]) => {
    if (!list.length) return "";
    const all = list.map((s) => ser(s, kind)).join("");
    const grouping = v("grouping", chart.stack && kind === type ? (chart.stack === "percent" ? "percentStacked" : "stacked") : kind === "column" || kind === "bar" ? "clustered" : "standard");
    const at = v("axId", ids[0]) + v("axId", ids[1]);
    if (kind === "pie") return `<c:pieChart>${v("varyColors", 1)}${all}${v("firstSliceAng", 0)}</c:pieChart>`;
    if (kind === "doughnut") return `<c:doughnutChart>${v("varyColors", 1)}${all}${v("firstSliceAng", 0)}${v("holeSize", 55)}</c:doughnutChart>`;
    if (kind === "scatter") return `<c:scatterChart>${v("scatterStyle", "lineMarker")}${v("varyColors", 0)}${all}${at}</c:scatterChart>`;
    if (kind === "line") return `<c:lineChart>${grouping}${v("varyColors", 0)}${all}${v("marker", 1)}${at}</c:lineChart>`;
    if (kind === "area") return `<c:areaChart>${grouping}${v("varyColors", 0)}${all}${at}</c:areaChart>`;
    return `<c:barChart>${v("barDir", kind === "bar" ? "bar" : "col")}${grouping}${v("varyColors", 0)}${all}${v("gapWidth", 60)}${chart.stack ? v("overlap", 100) : ""}${at}</c:barChart>`;
  };
  const flat = type === "bar";
  const axis = (kind: "catAx" | "valAx", id: number, cross: number, pos: string, a: { title?: string; grid?: boolean; hidden?: boolean; far?: boolean; reverse?: boolean; min?: number; max?: number; format?: string; between?: string }) =>
    `<c:${kind}>${v("axId", id)}<c:scaling>${v("orientation", a.reverse ? "maxMin" : "minMax")}${a.max !== undefined ? v("max", a.max) : ""}${a.min !== undefined ? v("min", a.min) : ""}</c:scaling>${v("delete", a.hidden ? 1 : 0)}${v("axPos", pos)}` +
    `${a.grid ? '<c:majorGridlines><c:spPr><a:ln w="9525"><a:solidFill><a:srgbClr val="D9D9D9"/></a:solidFill></a:ln></c:spPr></c:majorGridlines>' : ""}${title(a.title)}<c:numFmt formatCode="${esc(a.format ?? "General")}" sourceLinked="${a.format ? 0 : 1}"/>${v("majorTickMark", "out")}${v("minorTickMark", "none")}${v("tickLblPos", "low")}${v("crossAx", cross)}${v("crosses", a.far ? "max" : "autoZero")}` +
    `${kind === "catAx" ? v("auto", 1) + v("lblOffset", 100) : v("crossBetween", a.between ?? "between")}</c:${kind}>`;
  const ends = { min: chart.min, max: chart.max, format: chart.format };
  const seconds = chart.series.some((s) => s.second);
  const axes = isRound(type)
    ? ""
    : type === "scatter"
      ? axis("valAx", 1, 2, "b", { title: chart.xTitle, between: "midCat" }) + axis("valAx", 2, 1, "l", { title: chart.yTitle, grid: true, between: "midCat", ...ends })
      : axis("catAx", 1, 2, flat ? "l" : "b", { title: chart.xTitle, reverse: chart.reverse }) +
        axis("valAx", 2, 1, flat ? "b" : "l", { title: chart.yTitle, grid: true, ...ends }) +
        (seconds ? axis("catAx", 3, 4, flat ? "l" : "b", { hidden: true, reverse: chart.reverse }) + axis("valAx", 4, 3, flat ? "t" : "r", { far: true }) : "");
  const part = (line: boolean, second: boolean) => chart.series.filter((s) => !!s.line === line && !!s.second === second);
  const plots = group(type, part(false, false), [1, 2]) + group("line", part(true, false), [1, 2]) + group(type, part(false, true), [3, 4]) + group("line", part(true, true), [3, 4]);
  return (
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
    `${v("roundedCorners", 0)}<c:chart>${title(chart.title, 1400)}${v("autoTitleDeleted", chart.title ? 0 : 1)}<c:plotArea><c:layout/>${plots}${axes}</c:plotArea>${chart.legend ? `<c:legend>${v("legendPos", chart.legend)}${v("overlay", 0)}</c:legend>` : ""}${v("plotVisOnly", 1)}${v("dispBlanksAs", "gap")}</c:chart>${o.workbook ? `<c:externalData r:id="${o.workbook}">${v("autoUpdate", 0)}</c:externalData>` : ""}</c:chartSpace>`
  );
}

/* ---------- ODS ---------- */

const CLASSES: Record<string, ChartKind> = table({ bar: "column", line: "line", area: "area", circle: "pie", ring: "doughnut", scatter: "scatter" });
const POSITIONS = { start: "l", end: "r", top: "t", bottom: "b" } as const;

/** Cells as chart objects give them ("$Data.$B$2:.$B$9"), as a formula. */
function fromAddress(address: string | undefined, sheets: ReadonlySet<string>): string | undefined {
  if (!address) return undefined;
  const m = /^\s*(\$?(?:'(?:[^']|'')*'|[^\s'.:]+))\.(\$?[A-Z]+\$?\d+)(?::(?:\$?(?:'(?:[^']|'')*'|[^\s'.:]*))\.?(\$?[A-Z]+\$?\d+))?\s*$/i.exec(address);
  if (!m) return undefined;
  const f = fromOdf(`of:=[${m[1]}.${m[2]}${m[3] ? `:.${m[3]}` : ""}]`);
  const at = chartRange(f);
  return at && sheets.has(at.sheet.toLowerCase()) ? f : undefined;
}
const toAddress = (src: string | undefined): string | undefined => {
  if (!chartRange(src)) return undefined;
  // The second corner names the sheet again, as LibreOffice writes it.
  const m = /^of:=\[(.*?\.)(\$?[A-Z]+\$?\d+)(?::\.(\$?[A-Z]+\$?\d+))?\]$/.exec(toOdf(src!));
  return m ? `${m[1]}${m[2]}${m[3] ? `:${m[1]}${m[3]}` : ""}` : undefined;
};

/** The values of the table a chart object brings with it, by the name of the table. */
export function odfChartTable(doc: XNode): { name: string; at: (src: string) => (string | number | null)[] } | null {
  const table = kid(doc, "document-content", "body", "chart", "chart", "table");
  if (!table) return null;
  const rows: (string | number | null)[][] = [];
  const inside = (n: XNode, name: string): XNode[] => nodes(n).flatMap((c) => (local(c) === name ? [c] : /^table-(header-)?(rows|columns)$|^table-row-group$/.test(local(c)) ? inside(c, name) : []));
  for (const r of inside(table, "table-row")) {
    if (rows.length > MAX_OWN) break;
    const line: (string | number | null)[] = [];
    for (const c of nodes(r).filter((x) => /table-cell$/.test(local(x)))) {
      const n = c.attrs["office:value"] !== undefined ? Number(c.attrs["office:value"]) : NaN;
      const v = Number.isFinite(n) ? n : (tidyText(kids(c, "p").map(textIn).join(" ")) ?? null);
      for (let k = Math.min(MAX_SERIES * 2, Number(c.attrs["table:number-columns-repeated"]) || 1); k > 0 && line.length <= MAX_SERIES * 2; k--) line.push(v);
    }
    rows.push(line);
  }
  return {
    name: table.attrs["table:name"] ?? "local-table",
    at: (src) => {
      const a = chartRange(src);
      if (!a) return [];
      return rows.slice(a.top, a.bottom + 1).flatMap((line, r) => Array.from({ length: Math.min(a.right, MAX_SERIES * 2) - a.left + 1 }, (_, i) => (r >= 0 ? (line[a.left + i] ?? null) : null)));
    },
  };
}

/** A chart object's chart, or null. */
export function readOdfChart(doc: XNode, sheets: ReadonlySet<string>): SheetChart | null {
  const content = kid(doc, "document-content");
  const chart = kid(content, "body", "chart", "chart");
  const plot = kid(chart, "plot-area");
  const kindOf = (name: string | undefined) => CLASSES[name?.replace(/^.*:/, "") ?? ""];
  const main = kindOf(chart?.attrs["chart:class"]);
  if (!chart || !plot || !main) return null;
  const styles = new Map(kids(kid(content, "automatic-styles"), "style").map((s) => [s.attrs["style:name"] ?? "", s]));
  const props = (n: XNode | undefined, kind: "chart" | "graphic") => kid(styles.get(n?.attrs["chart:style-name"] ?? ""), `${kind}-properties`)?.attrs ?? {};
  const p = props(plot, "chart");
  const type: ChartKind = main === "column" && p["chart:vertical"] === "true" ? "bar" : main;
  const axes = kids(plot, "axis");
  const [xAxis, yAxis] = [axes.find((a) => a.attrs["chart:dimension"] === "x"), axes.find((a) => a.attrs["chart:dimension"] === "y")];
  const cats = fromAddress(kid(xAxis, "categories")?.attrs["table:cell-range-address"], sheets);
  const words = (n: XNode | undefined) => {
    const t = kid(n, "title");
    return t && (fromAddress(t.attrs["table:cell-range"], sheets) ?? tidyText(kids(t, "p").map(textIn).join(" ")));
  };
  const hex = (s: string | undefined) => (/^#[0-9a-f]{6}$/i.test(s ?? "") ? s!.slice(1).toUpperCase() : undefined);
  let xs: string | undefined;
  let labels: SheetChart["labels"];
  const series: ChartSeries[] = [];
  for (const s of kids(plot, "series")) {
    if (series.length >= MAX_SERIES) break;
    const values = fromAddress(s.attrs["chart:values-cell-range-address"], sheets);
    xs = fromAddress(kid(s, "domain")?.attrs["table:cell-range-address"], sheets) ?? xs;
    const kind = kindOf(s.attrs["chart:class"]) ?? main;
    if (kind !== main && (kind !== "line" || (main !== "column" && main !== "area"))) return null;
    if (!values) continue;
    const [look, shown] = [props(s, "graphic"), props(s, "chart")];
    const label = shown["chart:data-label-number"] ?? p["chart:data-label-number"];
    if (label === "value" || label === "percentage") labels ??= label === "value" ? "value" : "percent";
    const line = kind === "line" || main === "scatter";
    const own = line ? (look["draw:stroke"] === "none" && main !== "scatter" ? "none" : (hex(look["svg:stroke-color"]) ?? hex(look["draw:fill-color"]))) : look["draw:fill"] === "none" ? "none" : hex(look["draw:fill-color"]);
    const points = isRound(type)
      ? kids(s, "data-point")
          .slice(0, MAX_OWN)
          .flatMap((d) => Array<string | null>(Math.min(MAX_OWN, Math.max(1, Number(d.attrs["chart:repeated"]) || 1))).fill(hex(props(d, "graphic")["draw:fill-color"]) ?? null))
          .slice(0, MAX_OWN)
      : [];
    series.push(some({ values, name: fromAddress(s.attrs["chart:label-cell-address"], sheets), cats: main === "scatter" ? xs : cats, color: isRound(type) ? undefined : own, points: points.some(Boolean) ? points : undefined, line: kind !== main ? (true as const) : undefined, second: s.attrs["chart:attached-axis"] === "secondary-y" ? (true as const) : undefined }));
  }
  if (!series.length) return null;
  const y = props(yAxis, "chart");
  const end = (name: string) => (y[name] !== undefined && Number.isFinite(Number(y[name])) ? Number(y[name]) : undefined);
  const legend = kid(chart, "legend");
  return some<SheetChart>({
    type,
    series,
    stack: p["chart:percentage"] === "true" ? "percent" : p["chart:stacked"] === "true" ? "stacked" : undefined,
    title: words(chart),
    xTitle: words(xAxis),
    yTitle: words(yAxis),
    legend: legend ? (POSITIONS[(legend.attrs["chart:legend-position"] ?? "end") as keyof typeof POSITIONS] ?? "r") : undefined,
    labels,
    min: end("chart:minimum"),
    max: end("chart:maximum"),
    reverse: props(xAxis, "chart")["chart:reverse-direction"] === "true" && main !== "scatter" ? true : undefined,
    joined: main === "scatter" && kids(plot, "series").some((s) => props(s, "graphic")["draw:stroke"] === "solid") ? true : undefined,
  });
}

/** The cells a chart shows, for the frame that holds it. */
export const chartAddresses = (chart: SheetChart): string => [...new Set(chart.series.flatMap((s) => [s.values, s.name, s.cats].flatMap((f) => toAddress(f) ?? [])))].join(" ");

/** The content of a chart object in an ODS file; `text` gives what a title that points at a cell shows. Series that don't point at cells can't be held. */
export function odfChartXml(chart: SheetChart, width: number, height: number, esc: (s: string) => string, text: (src: string) => string, table?: { name: string; rows: (string | number)[][] }): string {
  const { type } = chart;
  const main = { column: "bar", bar: "bar", line: "line", area: "area", pie: "circle", doughnut: "ring", scatter: "scatter" }[type];
  const styles: string[] = [];
  const style = (chartProps: string, graphic = "") => {
    styles.push(`<style:style style:name="ch${styles.length + 1}" style:family="chart">${chartProps ? `<style:chart-properties ${chartProps}/>` : ""}${graphic ? `<style:graphic-properties ${graphic}/>` : ""}</style:style>`);
    return `chart:style-name="ch${styles.length}"`;
  };
  const label = chart.labels ? ` chart:data-label-number="${chart.labels === "percent" ? "percentage" : "value"}"` : "";
  const title = (s: string | undefined) => (s ? `<chart:title><text:p>${esc(chartRange(s) ? text(s) : s)}</text:p></chart:title>` : "");
  const cats = chart.series.map((s) => toAddress(s.cats)).find(Boolean);
  const series = chart.series
    .map((s, i) => {
      const values = toAddress(s.values);
      if (!values) return "";
      const c = seriesColor(s, i);
      const [line, name, x] = [type === "line" || !!s.line, toAddress(s.name), type === "scatter" ? (toAddress(s.cats) ?? cats) : undefined];
      const look = line
        ? c === "none"
          ? 'draw:stroke="none"'
          : `draw:stroke="solid" svg:stroke-width="0.03in" svg:stroke-color="#${c}" draw:fill-color="#${c}"`
        : type === "scatter"
          ? `draw:stroke="${chart.joined ? "solid" : "none"}" svg:stroke-color="#${c}" draw:fill-color="#${c}"`
          : c === "none"
            ? 'draw:stroke="none" draw:fill="none"'
            : `draw:stroke="none" draw:fill="solid" draw:fill-color="#${c}"`;
      const own = style(`${line || type === "scatter" ? (c === "none" ? 'chart:symbol-type="none"' : 'chart:symbol-type="automatic"') : 'chart:symbol-type="none"'}${label}`, look);
      const points = isRound(type) ? pointColors(s).map((p) => `<chart:data-point ${style("", p === "none" ? 'draw:fill="none"' : `draw:fill="solid" draw:fill-color="#${p}"`)}/>`).join("") : "";
      return `<chart:series ${own} chart:values-cell-range-address="${esc(values)}"${name ? ` chart:label-cell-address="${esc(name)}"` : ""} chart:class="chart:${s.line ? "line" : main}"${s.second ? ' chart:attached-axis="secondary-y"' : ""}>${x ? `<chart:domain table:cell-range-address="${esc(x)}"/>` : ""}${points}</chart:series>`;
    })
    .join("");
  const plot = style(`chart:vertical="${type === "bar"}" chart:stacked="${chart.stack === "stacked"}" chart:percentage="${chart.stack === "percent"}" chart:include-hidden-cells="false"`);
  const xLook = style(`chart:display-label="true" chart:reverse-direction="${!!chart.reverse}"`);
  const yLook = style(`chart:display-label="true"${chart.min !== undefined ? ` chart:minimum="${chart.min}"` : ""}${chart.max !== undefined ? ` chart:maximum="${chart.max}"` : ""}`);
  const grid = style("", 'draw:stroke="solid" svg:stroke-color="#d9d9d9"');
  const legend = chart.legend ? `<chart:legend chart:legend-position="${{ l: "start", r: "end", t: "top", b: "bottom" }[chart.legend]}"/>` : "";
  const inch = (n: number) => `${(n / 96).toFixed(4)}in`;
  // A chart outside a spreadsheet brings its values with it.
  const cell = (v: string | number) => (v === "" ? "<table:table-cell/>" : typeof v === "number" ? `<table:table-cell office:value-type="float" office:value="${v}"><text:p>${v}</text:p></table:table-cell>` : `<table:table-cell office:value-type="string"><text:p>${esc(v)}</text:p></table:table-cell>`);
  const row = (r: (string | number)[]) => `<table:table-row>${r.map(cell).join("")}</table:table-row>`;
  const own = table
    ? `<table:table table:name="${esc(table.name)}"><table:table-header-columns><table:table-column/></table:table-header-columns><table:table-columns><table:table-column table:number-columns-repeated="${Math.max(1, (table.rows[0]?.length ?? 1) - 1)}"/></table:table-columns><table:table-header-rows>${row(table.rows[0] ?? [])}</table:table-header-rows><table:table-rows>${table.rows.slice(1).map(row).join("")}</table:table-rows></table:table>`
    : "";
  const NS = ["office", "style", "text", "table", "chart", "drawing:draw"].map((x) => `xmlns:${x.split(":").pop()}="urn:oasis:names:tc:opendocument:xmlns:${x.split(":")[0]}:1.0"`).join(" ");
  return (
    `<?xml version="1.0" encoding="UTF-8"?>\n<office:document-content ${NS} xmlns:svg="urn:oasis:names:tc:opendocument:xmlns:svg-compatible:1.0" xmlns:xlink="http://www.w3.org/1999/xlink" office:version="1.3">` +
    `<office:automatic-styles>${styles.join("")}</office:automatic-styles><office:body><office:chart><chart:chart svg:width="${inch(width)}" svg:height="${inch(height)}" xlink:href="${table ? "." : ".."}" xlink:type="simple" chart:class="chart:${main}">${title(chart.title)}${legend}` +
    `<chart:plot-area ${plot}><chart:axis chart:dimension="x" chart:name="primary-x" ${xLook}>${title(chart.xTitle)}${cats && type !== "scatter" ? `<chart:categories table:cell-range-address="${esc(cats)}"/>` : ""}</chart:axis>` +
    `<chart:axis chart:dimension="y" chart:name="primary-y" ${yLook}>${title(chart.yTitle)}<chart:grid chart:class="major" ${grid}/></chart:axis>${chart.series.some((s) => s.second) ? '<chart:axis chart:dimension="y" chart:name="secondary-y"/>' : ""}${series}</chart:plot-area>${own}</chart:chart></office:chart></office:body></office:document-content>`
  );
}
