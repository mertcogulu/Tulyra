/**
 * Pictures on sheets: PNG, JPEG and GIF files, and charts (see sheet-charts.ts), that stand at a cell, read from and written
 * to the drawings of XLSX files and the frames of ODS files. Shapes and other kinds of pictures aren't read. Own code.
 */
import { lengthPoints } from "./page-setup";
import { pictureFormat } from "./pptx";
import { chartAddresses, type SheetChart } from "./sheet-charts";
import type { XNode } from "./xml";

export interface SheetPicture {
  /** The cell its top-left corner is in, and how far from that cell's corner, in pixels (96 to the inch). */
  row: number;
  col: number;
  dx: number;
  dy: number;
  width: number;
  height: number;
  /** The file's bytes; the same object where a file is used more than once. */
  bytes: Uint8Array;
  /** A chart in place of a file (`bytes` is NO_FILE). */
  chart?: SheetChart;
  alt?: string;
  /** Shares of the picture cut off at the left, top, right and bottom. */
  crop?: [number, number, number, number];
  /** Degrees turned clockwise. */
  turn?: number;
}

/** The bytes of a chart. */
export const NO_FILE = new Uint8Array(0);
export const MAX_PICTURES = 500;
/** All the pictures of a file together. */
export const MAX_PICTURE_BYTES = 150 * 1024 * 1024;
export const MIN_SIDE = 8;
export const MAX_SIDE = 4000;
const MAX_ALT = 1000;
const EMU = 9525;

const side = (n: number) => Math.round(Math.min(MAX_SIDE, Math.max(MIN_SIDE, n)) * 100) / 100;
const offset = (n: number) => (Number.isFinite(n) ? Math.round(Math.max(0, n) * 100) / 100 : 0);

/** A picture with a place and size that can be shown, or null. */
export function tidyPicture(p: SheetPicture): SheetPicture | null {
  if ((!p.chart && !pictureFormat(p.bytes)) || !(p.width > 0) || !(p.height > 0) || !Number.isInteger(p.row) || !Number.isInteger(p.col) || p.row < 0 || p.col < 0 || p.row >= 1_048_576 || p.col >= 16_384) return null;
  const out: SheetPicture = { row: p.row, col: p.col, dx: offset(p.dx), dy: offset(p.dy), width: side(p.width), height: side(p.height), bytes: p.bytes };
  if (p.chart) out.chart = p.chart;
  // Control characters can't stand in the files.
  const alt = p.alt
    ?.replace(/[\0-\x1f\x7f]+/g, " ")
    .trim()
    .slice(0, MAX_ALT);
  if (alt) out.alt = alt;
  const crop = p.crop?.map((x) => (Number.isFinite(x) ? Math.round(Math.min(0.99, Math.max(0, x)) * 100_000) / 100_000 : 0)) as SheetPicture["crop"];
  if (crop?.some(Boolean) && crop[0] + crop[2] < 0.99 && crop[1] + crop[3] < 0.99) out.crop = crop;
  const turn = Math.round((((p.turn ?? 0) % 360) + 360) % 360);
  if (turn && turn < 360) out.turn = turn;
  return out;
}

/** Collects a file's pictures up to the limits; each file in it is read once. */
export function pictureShelf(read: (path: string) => Uint8Array | null, sizeOf: (path: string) => number) {
  const files = new Map<string, Uint8Array | null>();
  let [count, size] = [0, 0];
  return (path: string | SheetChart, place: Omit<SheetPicture, "bytes">): SheetPicture | null => {
    if (count >= MAX_PICTURES) return null;
    if (typeof path !== "string") {
      const p = tidyPicture({ ...place, bytes: NO_FILE, chart: path });
      if (p) count++;
      return p;
    }
    let bytes = files.get(path);
    if (bytes === undefined) {
      bytes = null;
      // The size the file gives counts before unpacking, and also for what turns out not to be a picture.
      const unpacked = sizeOf(path);
      if (size + unpacked <= MAX_PICTURE_BYTES) {
        size += unpacked;
        try {
          bytes = read(path);
        } catch {
          // A damaged picture doesn't keep the rest of the file from opening.
        }
      }
      if (bytes && !pictureFormat(bytes)) bytes = null;
      files.set(path, bytes);
    }
    const p = bytes && tidyPicture({ ...place, bytes });
    if (p) count++;
    return p || null;
  };
}
/** All the charts of a file together, unpacked. */
const MAX_CHART_BYTES = 50 * 1024 * 1024;

/** Reads a file's charts up to the limits, each part once however often it is used; damaged ones are left out. */
export function chartShelf(read: (path: string) => Uint8Array | null, sizeOf: (path: string) => number, parse: (bytes: Uint8Array) => SheetChart | null) {
  const charts = new Map<string, SheetChart | null>();
  let size = 0;
  return (path: string): SheetChart | null => {
    let chart = charts.get(path);
    if (chart === undefined) {
      chart = null;
      const unpacked = sizeOf(path);
      if (charts.size < MAX_PICTURES && size + unpacked <= MAX_CHART_BYTES) {
        // Counted before unpacking, and also when that fails.
        size += unpacked;
        try {
          const bytes = read(path);
          if (bytes) chart = parse(bytes);
        } catch {
          // A damaged chart doesn't keep the rest of the file from opening.
        }
        charts.set(path, chart);
      }
    }
    return chart;
  };
}

export type PictureShelf = ReturnType<typeof pictureShelf>;

/** The cell a place on the sheet is in, by the sizes of its columns and rows. */
export function cellAtPlace(x: number, y: number, colPx: (c: number) => number, rowPx: (r: number) => number): { row: number; col: number; dx: number; dy: number } {
  const walk = (left: number, size: (i: number) => number, last: number): [number, number] => {
    let i = 0;
    while (i < last && left >= size(i)) left -= size(i++);
    return [i, left];
  };
  const [[col, dx], [row, dy]] = [walk(Math.max(0, x), colPx, 16_383), walk(Math.max(0, y), rowPx, 1_048_575)];
  return { row, col, dx, dy };
}

/** Pictures after rows or columns were inserted (count above 0) or deleted: they move with their cell, and those of deleted cells to what comes in their place. */
export function movePictures(list: SheetPicture[] | undefined, axis: "row" | "col", at: number, count: number): SheetPicture[] | undefined {
  const last = axis === "row" ? 1_048_575 : 16_383;
  const [key, off] = axis === "row" ? (["row", "dy"] as const) : (["col", "dx"] as const);
  return list?.map((p) => {
    if (p[key] < at) return p;
    if (count > 0) return { ...p, [key]: Math.min(last, p[key] + count) };
    return p[key] >= at - count ? { ...p, [key]: p[key] + count } : { ...p, [key]: at, [off]: 0 };
  });
}

/* ---------- XLSX ---------- */

const local = (n: XNode) => n.name.replace(/^.*:/, "");
const kids = (n: XNode | undefined, name: string) => (n?.children ?? []).filter((c): c is XNode => typeof c !== "string" && local(c) === name);
const kid = (n: XNode | undefined, ...path: string[]): XNode | undefined => path.reduce<XNode | undefined>((x, name) => kids(x, name)[0], n);
const number = (n: XNode | undefined) => Number(n?.children.filter((x) => typeof x === "string").join("") ?? NaN);

/** The pictures of a sheet's drawing; `target` gives the path of a relationship's file. */
export function readXlsxPictures(doc: XNode, target: (id: string) => string | undefined, shelf: PictureShelf, colPx: (c: number) => number, rowPx: (r: number) => number, chartAt: (path: string) => SheetChart | null = () => null): SheetPicture[] | undefined {
  const out: SheetPicture[] = [];
  const root = kid(doc, "wsDr") ?? (local(doc) === "wsDr" ? doc : undefined);
  for (const anchor of (root?.children ?? []).filter((c): c is XNode => typeof c !== "string" && /(^|:)(twoCell|oneCell|absolute)Anchor$/.test(c.name))) {
    const pic = kid(anchor, "pic");
    const blip = kid(pic, "blipFill", "blip");
    const id = Object.entries(blip?.attrs ?? {}).find(([k]) => /(^|:)embed$/.test(k))?.[1];
    const graphic = kid(anchor, "graphicFrame");
    const chartId = Object.entries(kid(graphic, "graphic", "graphicData", "chart")?.attrs ?? {}).find(([k]) => /(^|:)id$/.test(k))?.[1];
    const chartPath = chartId && target(chartId);
    const path = chartPath ? chartAt(chartPath) : id && target(id);
    if (!path) continue;
    const point = (name: string) => {
      const p = kid(anchor, name);
      return p && { col: number(kid(p, "col")), row: number(kid(p, "row")), dx: (number(kid(p, "colOff")) || 0) / EMU, dy: (number(kid(p, "rowOff")) || 0) / EMU };
    };
    const from = point("from");
    const to = point("to");
    const pos = kid(anchor, "pos")?.attrs;
    const at = from ?? (pos ? cellAtPlace(Number(pos.x) / EMU || 0, Number(pos.y) / EMU || 0, colPx, rowPx) : null);
    if (!at) continue;
    const frame = kid(pic, "spPr", "xfrm");
    const ext = kid(anchor, "ext")?.attrs ?? kid(frame, "ext")?.attrs;
    let [width, height] = [Number(ext?.cx) / EMU, Number(ext?.cy) / EMU];
    if (!(width > 0 && height > 0) && to && to.col - at.col < 1000 && to.row - at.row < 10_000) {
      // Without a size of its own, it reaches from one cell to the other.
      const span = (a: number, b: number, size: (i: number) => number) => Array.from({ length: Math.max(0, b - a) }, (_, i) => size(a + i)).reduce((x, y) => x + y, 0);
      [width, height] = [span(at.col, to.col, colPx) + to.dx - at.dx, span(at.row, to.row, rowPx) + to.dy - at.dy];
    }
    const rect = kid(pic, "blipFill", "srcRect")?.attrs ?? {};
    const cut = (k: string) => (/%$/.test(rect[k] ?? "") ? parseFloat(rect[k]!) / 100 : (Number(rect[k]) || 0) / 100_000);
    const p = shelf(path, { ...at, width, height, alt: (kid(pic, "nvPicPr", "cNvPr") ?? kid(graphic, "nvGraphicFramePr", "cNvPr"))?.attrs.descr, crop: [cut("l"), cut("t"), cut("r"), cut("b")], turn: (Number(frame?.attrs.rot) || 0) / 60_000 });
    if (p) out.push(p);
  }
  return out.length ? out : undefined;
}

/** A sheet's drawing with its pictures, whose files the relationships `id` gives name. */
export function xlsxDrawingXml(list: SheetPicture[], id: (p: SheetPicture) => string, esc: (s: string) => string): string {
  const emu = (px: number) => Math.round(px * EMU);
  const one = (p: SheetPicture, i: number) => {
    const size = `cx="${emu(p.width)}" cy="${emu(p.height)}"`;
    const rect = p.crop ? `<a:srcRect${["l", "t", "r", "b"].map((k, n) => (p.crop![n] ? ` ${k}="${Math.round(p.crop![n]! * 100_000)}"` : "")).join("")}/>` : "";
    const place = `<xdr:oneCellAnchor><xdr:from><xdr:col>${p.col}</xdr:col><xdr:colOff>${emu(p.dx)}</xdr:colOff><xdr:row>${p.row}</xdr:row><xdr:rowOff>${emu(p.dy)}</xdr:rowOff></xdr:from><xdr:ext ${size}/>`;
    if (p.chart)
      return `${place}<xdr:graphicFrame macro=""><xdr:nvGraphicFramePr><xdr:cNvPr id="${i + 2}" name="Chart ${i + 1}"${p.alt ? ` descr="${esc(p.alt)}"` : ""}/><xdr:cNvGraphicFramePr/></xdr:nvGraphicFramePr><xdr:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/></xdr:xfrm><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" r:id="${id(p)}"/></a:graphicData></a:graphic></xdr:graphicFrame><xdr:clientData/></xdr:oneCellAnchor>`;
    return (
      place +
      `<xdr:pic><xdr:nvPicPr><xdr:cNvPr id="${i + 2}" name="Picture ${i + 1}"${p.alt ? ` descr="${esc(p.alt)}"` : ""}/><xdr:cNvPicPr><a:picLocks noChangeAspect="1"/></xdr:cNvPicPr></xdr:nvPicPr>` +
      `<xdr:blipFill><a:blip r:embed="${id(p)}"/>${rect}<a:stretch><a:fillRect/></a:stretch></xdr:blipFill>` +
      `<xdr:spPr><a:xfrm${p.turn ? ` rot="${p.turn * 60_000}"` : ""}><a:off x="0" y="0"/><a:ext ${size}/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></xdr:spPr></xdr:pic><xdr:clientData/></xdr:oneCellAnchor>`
    );
  };
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">${list.map(one).join("")}</xdr:wsDr>`;
}

/* ---------- ODS ---------- */

const px = (length: string | undefined) => ((lengthPoints(length) ?? 0) * 96) / 72;

/** The pictures among the drawings of a cell or a sheet, with their places from its corner. */
export function readOdfPictures(parent: XNode, shelf: PictureShelf, place: (x: number, y: number) => { row: number; col: number; dx: number; dy: number }, chartAt: (path: string) => SheetChart | null = () => null): SheetPicture[] {
  return kids(parent, "frame").flatMap((frame) => {
    const a = frame.attrs;
    // Among several files for one picture (a drawing and a PNG of it), the first that can be shown.
    const links = (name: string) => kids(frame, name).flatMap((x) => x.attrs["xlink:href"]?.replace(/^\.\//, "").replace(/\/$/, "") ?? []).filter((x) => x && !/^([a-z]+:|\/|\.\.)/i.test(x));
    const charts = links("object").flatMap((x) => chartAt(x) ?? []);
    const all = charts.length ? charts : links("image");
    const alt = ["desc", "title"].map((k) => kid(frame, k)?.children.filter((x) => typeof x === "string").join("")).find(Boolean);
    for (const path of all) {
      const p = shelf(path, { ...place(px(a["svg:x"]), px(a["svg:y"])), width: px(a["svg:width"]), height: px(a["svg:height"]), alt });
      if (p) return [p];
    }
    return [];
  });
}

/** A picture's frame in its cell. The format cuts pictures by their printed size, so a cut one is written whole, at the same scale. */
export function odfPictureXml(p: SheetPicture, name: string, path: string, esc: (s: string) => string): string {
  const inch = (n: number) => `${(n / 96).toFixed(4)}in`;
  if (p.chart)
    return `<draw:frame draw:name="${esc(name)}" svg:width="${inch(p.width)}" svg:height="${inch(p.height)}" svg:x="${inch(p.dx)}" svg:y="${inch(p.dy)}"><draw:object draw:notify-on-update-of-ranges="${esc(chartAddresses(p.chart))}" xlink:href="./${esc(path)}" xlink:type="simple" xlink:show="embed" xlink:actuate="onLoad"/>${p.alt ? `<svg:desc>${esc(p.alt)}</svg:desc>` : ""}</draw:frame>`;
  const [l, t, r, b] = p.crop ?? [0, 0, 0, 0];
  return (
    `<draw:frame draw:name="${esc(name)}" svg:width="${inch(p.width / (1 - l - r))}" svg:height="${inch(p.height / (1 - t - b))}" svg:x="${inch(p.dx)}" svg:y="${inch(p.dy)}">` +
    `<draw:image xlink:href="${esc(path)}" xlink:type="simple" xlink:show="embed" xlink:actuate="onLoad"/>${p.alt ? `<svg:desc>${esc(p.alt)}</svg:desc>` : ""}</draw:frame>`
  );
}

/** The files a workbook's pictures need, each once: their names by their bytes. */
export function pictureFiles(sheets: { pictures?: SheetPicture[] }[]): Map<Uint8Array, string> {
  const files = new Map<Uint8Array, string>();
  for (const s of sheets) for (const p of s.pictures ?? []) if (!p.chart && !files.has(p.bytes)) files.set(p.bytes, `image${files.size + 1}.${{ png: "png", jpg: "jpeg", gif: "gif" }[pictureFormat(p.bytes) ?? "png"]}`);
  return files;
}

/** How a picture is drawn in a box of its size: the image's own place in the box, in shares of it. */
export function cropBox(p: SheetPicture): { left: number; top: number; width: number; height: number } {
  const [l, t, r, b] = p.crop ?? [0, 0, 0, 0];
  const [w, h] = [1 / (1 - l - r), 1 / (1 - t - b)];
  return { left: -l * w, top: -t * h, width: w, height: h };
}
