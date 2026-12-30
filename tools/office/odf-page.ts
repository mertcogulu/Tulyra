/** Print settings of sheets in ODS files: page styles, print ranges and header rows and columns. Own code. */
import type { MergedRange } from "./merges";
import { rangeRef } from "./merges";
import { targetRanges } from "./odf-conditional";
import { lengthPoints, PAPERS, paperOf, type PaperName } from "./page-setup";
import { tidySheetPage, type SheetPage } from "./sheet-page";
import { elements, find, type XNode } from "./xml";

const MAX_AREAS = 100;
const inches = (points: number) => Math.round((points / 72) * 1000) / 1000;

/** The page styles of a file's styles.xml, by the name of their master page. */
export function odfPages(styles: XNode | undefined): Map<string, SheetPage> {
  const out = new Map<string, SheetPage>();
  const [auto, masters] = [styles && find(styles, "office:automatic-styles"), styles && find(styles, "office:master-styles")];
  if (!auto || !masters) return out;
  const layouts = new Map(elements(auto).filter((x) => x.name === "style:page-layout").map((x) => [x.attrs["style:name"] ?? "", x]));
  for (const master of elements(masters)) {
    const layout = master.name === "style:master-page" ? layouts.get(master.attrs["style:page-layout-name"] ?? "") : undefined;
    const a = layout && find(layout, "style:page-layout-properties")?.attrs;
    if (!a) continue;
    const page: SheetPage = {};
    const [width, height] = [lengthPoints(a["fo:page-width"]), lengthPoints(a["fo:page-height"])];
    const turned = a["style:print-orientation"];
    if (width && height) {
      const known = paperOf({ width, height, top: 0, right: 0, bottom: 0, left: 0 });
      if (known) page.paper = known.paper;
    }
    if (turned === "landscape" || turned === "portrait") page.landscape = turned === "landscape";
    else if (width && height) page.landscape = width > height;
    // A header or footer that is shown takes its room between the margin and the cells.
    const room = (kind: "header" | "footer") => {
      if (!elements(master).some((x) => x.name === `style:${kind}` && x.attrs["style:display"] !== "false")) return 0;
      const style = elements(layout).find((x) => x.name === `style:${kind}-style`);
      const p = style && find(style, "style:header-footer-properties")?.attrs;
      return p ? (lengthPoints(p["svg:height"] ?? p["fo:min-height"]) ?? 0) + (lengthPoints(p[kind === "header" ? "fo:margin-bottom" : "fo:margin-top"]) ?? 0) : 0;
    };
    const side = (k: string) => lengthPoints(a[`fo:margin-${k}`] ?? a["fo:margin"]);
    const [left, right, top, bottom] = [side("left"), side("right"), side("top"), side("bottom")];
    if (left !== undefined && right !== undefined && top !== undefined && bottom !== undefined) {
      const [head, foot] = [room("header"), room("footer")];
      const margins = { left: inches(left), right: inches(right), top: inches(top + head), bottom: inches(bottom + foot), header: head ? inches(top) : 0.3, footer: foot ? inches(bottom) : 0.3 };
      if (Object.values(margins).every((n) => n >= 0 && n <= 10)) page.margins = margins;
    }
    if ((a["style:print"] ?? "").split(/\s+/).includes("grid")) page.gridLines = true;
    const scale = /^(\d{2,3})(?:\.\d+)?%$/.exec(a["style:scale-to"] ?? "");
    const pages = (k: string) => Math.min(32_767, Math.trunc(Number(a[`style:scale-to-${k}`] ?? a[`loext:scale-to-${k}`] ?? 0)) || 0);
    const [wide, tall] = [pages("X"), pages("Y")];
    if (wide > 0 || tall > 0) page.fit = { wide: Math.max(0, wide), tall: Math.max(0, tall) };
    else if (scale && Number(scale[1]) >= 10 && Number(scale[1]) <= 400 && scale[1] !== "100") page.scale = Number(scale[1]);
    out.set(master.attrs["style:name"] ?? "", page);
  }
  return out;
}

/** The first run of lines inside header groups, first and last. */
export function headerLines(table: XNode, axis: "row" | "column"): [number, number] | undefined {
  let at = 0;
  let found: [number, number] | undefined;
  const walk = (x: XNode, header: boolean) => {
    for (const c of elements(x)) {
      if (c.name === `table:table-${axis}`) {
        const count = Math.max(1, Math.trunc(Number(c.attrs[`table:number-${axis}s-repeated`] ?? 1)) || 1);
        if (header && !found) found = [at, at + count - 1];
        else if (header && found![1] === at - 1) found![1] = at + count - 1;
        at += count;
      } else if (c.name === `table:table-header-${axis}s`) walk(c, true);
      else if (c.name === `table:table-${axis}-group` || c.name === `table:table-${axis}s`) walk(c, header);
    }
  };
  walk(table, false);
  return found && found[1] < (axis === "row" ? 1_048_576 : 16_384) ? found : undefined;
}

/** A sheet's print settings: its page style's, and what its table says. */
export function readOdfPage(table: XNode, style: SheetPage | undefined): SheetPage | undefined {
  const page: SheetPage = { ...style };
  const ranges = table.attrs["table:print-ranges"];
  const areas = ranges ? targetRanges(ranges.replace(/\$/g, "")) : [];
  if (areas.length && areas.length <= MAX_AREAS) page.areas = areas;
  const [rows, cols] = [headerLines(table, "row"), headerLines(table, "column")];
  if (rows) page.titleRows = rows;
  if (cols) page.titleCols = cols;
  return tidySheetPage(page);
}

/** The attribute naming the cells a sheet prints. */
export function printRangesXml(areas: MergedRange[] | undefined, sheet: string, esc: (s: string) => string): string {
  const place = `'${sheet.replace(/'/g, "''")}'.`;
  return areas?.length ? ` table:print-ranges="${esc(areas.map((m) => rangeRef(m).split(":").map((c) => place + c).join(":")).join(" "))}"` : "";
}

/** The properties of a sheet's page layout; "" when it has none to say. */
export function pageLayoutXml(p: SheetPage): string {
  const cm = (inch: number) => `${Math.round(inch * 2540) / 1000}cm`;
  const size = p.paper ? PAPERS[p.paper as PaperName].map((n) => cm(n / 72)) : null;
  if (p.landscape) size?.reverse();
  return (
    (size ? ` fo:page-width="${size[0]}" fo:page-height="${size[1]}"` : "") +
    (p.landscape === undefined ? "" : ` style:print-orientation="${p.landscape ? "landscape" : "portrait"}"`) +
    (p.margins ? (["top", "bottom", "left", "right"] as const).map((k) => ` fo:margin-${k}="${cm(p.margins![k])}"`).join("") : "") +
    (p.gridLines ? ' style:print="objects charts drawings grid"' : "") +
    (p.fit && (p.fit.wide || p.fit.tall) ? ` style:scale-to-X="${p.fit.wide}" style:scale-to-Y="${p.fit.tall}"` : p.scale ? ` style:scale-to="${p.scale}%"` : "")
  );
}

/** Lines with those from `from` to `to` in a header group. */
export function withHeaderLines(lines: string[], range: [number, number] | undefined, axis: "row" | "column"): string {
  if (!range || range[1] >= lines.length) return lines.join("");
  const [from, to] = range;
  const tag = `table:table-header-${axis}s`;
  return `${lines.slice(0, from).join("")}<${tag}>${lines.slice(from, to + 1).join("")}</${tag}>${lines.slice(to + 1).join("")}`;
}
