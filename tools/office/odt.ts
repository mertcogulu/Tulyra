/**
 * Read and write OpenDocument text (ODT, ISO/IEC 26300) through the same
 * document model as the DOCX reader and writer: headings, paragraphs with
 * alignment, run formatting, links, nested bulleted and numbered lists,
 * tables with column spans and embedded images. Own code; fflate and the
 * project's ZIP reader handle the package.
 */
import { mathmlEquation } from "./equations";
import { tableGrid, tidyRows, tidySpan } from "./table-grid";
import { CHART_SIZE, chartTable, odfOwnCharts } from "./chart-own";
import { odfChartXml } from "./sheet-charts";
import { lengthPx, ownSizes, pictureSize, savedSize } from "./picture-size";
import { zipSync } from "fflate";
import { ToolError } from "@/lib/validation/errors";
import { extractEntry, listZip, type ZipEntry } from "@/tools/archive/zip-reader";
import { imageInfo } from "./docx-writer";
import { mimeOf, sameFormat, type Block, type DocxDocument, type DocxMedia, type Paragraph, type Run, type Table } from "./docx";
import { blocksNoteText, commentRun, noteRun, roman } from "./notes";
import { lengthPoints, textWidth, tidyPage, type PageSetup } from "./page-setup";
import { edgeOf, joinLines, lineOf, rowLine, segments, tabsOf, tidyRunning, type RunningLine, type RunningText, type TabStop } from "./running-text";
import { cssColor } from "./text-color";
import { tidyFont } from "./text-font";
import { lengthPt, liftBody, liftBodySize } from "./text-size";
import { elements, find, parseXml, textOf, type XNode } from "./xml";

const utf8 = new TextDecoder();
const ODT_MIME = "application/vnd.oasis.opendocument.text";
type Format = Omit<Run, "text" | "image" | "note">;

interface StyleInfo {
  parent?: string;
  fmt: Format;
  align?: Paragraph["align"];
  listStyle?: string;
  /** fo:break-before and fo:break-after: a new page (true), or explicitly none (false). */
  breakBefore?: boolean;
  breakAfter?: boolean;
  /** Names a page style (style:master-page-name), which starts a new page. Not inherited. */
  master?: boolean;
  masterName?: string;
  /** Hides its text (text:display). */
  hidden?: boolean;
}

/** Whether a break property starts a new page ("page", or ODF 1.3's "even-page" and "odd-page"). */
const pageBreakOf = (v: string | undefined) => (v === undefined ? undefined : /page$/.test(v));

/** Whether a style hides its text; undefined when it doesn't say (or leaves it to a condition). */
const hiddenBy = (display: string | undefined) => (display === "none" ? true : display === "true" ? false : undefined);

/** A style's text properties; `faces` gives the family of each declared font face. */
function textProps(n: XNode | undefined, faces?: Map<string, string>): Format {
  const f: Format = {};
  if (!n) return f;
  const a = n.attrs;
  if (a["fo:font-weight"] && /^(bold|[6-9]00)$/.test(a["fo:font-weight"])) f.bold = true;
  if (a["fo:font-style"] === "italic" || a["fo:font-style"] === "oblique") f.italic = true;
  if (a["style:text-underline-style"] && a["style:text-underline-style"] !== "none") f.underline = true;
  if (a["style:text-line-through-style"] && a["style:text-line-through-style"] !== "none") f.strike = true;
  const pos = a["style:text-position"] ?? "";
  if (/^super|^\d*\.?\d+%/.test(pos) && !pos.startsWith("0%") && !pos.startsWith("0 ")) f.sup = true;
  else if (/^sub|^-/.test(pos)) f.sub = true;
  const faceName = a["style:font-name"];
  const family = tidyFont(faceName !== undefined ? (faces?.get(faceName) ?? faceName) : a["fo:font-family"]);
  const font = `${faceName ?? a["fo:font-family"] ?? ""} ${family ?? ""}`.toLowerCase();
  if (/courier|mono|consolas|menlo/.test(font)) f.mono = true;
  else if (family) f.font = family;
  // A font colour that follows the background (style:use-window-font-color) is the automatic one.
  const color = a["style:use-window-font-color"] === "true" ? null : cssColor(a["fo:color"]);
  if (color) f.color = color;
  const highlight = cssColor(a["fo:background-color"]);
  if (highlight) f.highlight = highlight;
  // Sizes in points or other absolute lengths; percentages of the parent style's size aren't read.
  const size = lengthPt(a["fo:font-size"]);
  if (size) f.size = size;
  return f;
}

function alignOf(n: XNode | undefined): Paragraph["align"] {
  const a = n?.attrs["fo:text-align"];
  return a === "center" ? "center" : a === "end" || a === "right" ? "right" : a === "justify" ? "justify" : undefined;
}

export function readOdt(data: Uint8Array): DocxDocument {
  let entries: ZipEntry[];
  try {
    entries = listZip(data, { maxEntries: 20_000 }).entries;
  } catch {
    throw new ToolError("wrong_format");
  }
  const byName = new Map(entries.map((e) => [e.path, e]));
  const read = (path: string) => {
    const e = byName.get(path.replace(/^\.\//, ""));
    if (!e || e.dir) return null;
    if (e.encrypted) throw new ToolError("encrypted");
    return extractEntry(data, e);
  };
  const manifest = read("META-INF/manifest.xml");
  if (manifest && /encryption-data/.test(utf8.decode(manifest))) throw new ToolError("encrypted");
  const mime = read("mimetype");
  if (mime && !utf8.decode(mime).trim().startsWith(ODT_MIME)) throw new ToolError("wrong_format");
  const contentBytes = read("content.xml");
  const content = contentBytes ? parseXml(utf8.decode(contentBytes)) : null;
  const officeText = content && find(content, "office:text");
  if (!officeText) throw new ToolError("wrong_format");
  const stylesBytes = read("styles.xml");
  const stylesDoc = stylesBytes ? parseXml(utf8.decode(stylesBytes)) : null;

  // Font faces: the family each declared face stands for.
  const faces = new Map<string, string>();
  for (const root of [stylesDoc, content]) {
    const decls = root && find(root, "office:font-face-decls");
    for (const f of decls ? elements(decls) : []) if (f.name === "style:font-face" && f.attrs["style:name"]) faces.set(f.attrs["style:name"], f.attrs["svg:font-family"] ?? f.attrs["style:name"]);
  }

  // Paragraph/text styles and list styles from styles.xml and content.xml.
  const styles = new Map<string, StyleInfo>();
  const listKinds = new Map<string, Map<number, boolean>>();
  /** Picture styles that show a part of the picture. */
  const cropped = new Set<string>();
  const ownSize = ownSizes(read);
  const chartOf = odfOwnCharts(read, (path) => byName.get(path)?.size ?? 0);
  // Equations are objects of their own; what is read of them in all is limited.
  let equationBytes = 20 * 1024 * 1024;
  const equationOf = (object: XNode | undefined): Run[] | null => {
    if (!object) return null;
    const inside = mathmlEquation(object);
    if (inside) return inside;
    const path = `${(object.attrs["xlink:href"] ?? "").replace(/^\.\//, "").replace(/\/$/, "")}/content.xml`;
    const size = byName.get(path)?.size ?? 0;
    if (!size || size > 2 * 1024 * 1024 || size > equationBytes) return null;
    equationBytes -= size;
    const bytes = read(path);
    try {
      return bytes && mathmlEquation(parseXml(utf8.decode(bytes)));
    } catch {
      return null;
    }
  };
  const collect = (root: XNode | null) => {
    if (!root) return;
    for (const group of ["office:styles", "office:automatic-styles"]) {
      const g = find(root, group);
      if (!g) continue;
      for (const s of elements(g)) {
        if (s.name === "style:style") {
          if (/[1-9]/.test(find(s, "style:graphic-properties")?.attrs["fo:clip"] ?? "")) cropped.add(s.attrs["style:name"] ?? "");
          const breaks = find(s, "style:paragraph-properties") ?? find(s, "style:table-properties");
          styles.set(s.attrs["style:name"] ?? "", {
            parent: s.attrs["style:parent-style-name"],
            fmt: textProps(find(s, "style:text-properties"), faces),
            align: alignOf(find(s, "style:paragraph-properties")),
            listStyle: s.attrs["style:list-style-name"],
            breakBefore: pageBreakOf(breaks?.attrs["fo:break-before"]),
            breakAfter: pageBreakOf(breaks?.attrs["fo:break-after"]),
            master: !!s.attrs["style:master-page-name"],
            masterName: s.attrs["style:master-page-name"] || undefined,
            hidden: hiddenBy(find(s, "style:text-properties")?.attrs["text:display"]),
          });
        } else if (s.name === "text:list-style") {
          const levels = new Map<number, boolean>();
          for (const l of elements(s)) levels.set(Number(l.attrs["text:level"] ?? "1"), l.name === "text:list-level-style-number");
          listKinds.set(s.attrs["style:name"] ?? "", levels);
        }
      }
    }
  };
  collect(stylesDoc);
  collect(content);
  // The size of text in paragraphs whose styles give none (12 points when the file says nothing, as in LibreOffice).
  const defaults = stylesDoc && elements(find(stylesDoc, "office:styles") ?? stylesDoc).find((s) => s.name === "style:default-style" && s.attrs["style:family"] === "paragraph");
  const defaultProps = defaults ? find(defaults, "style:text-properties") : undefined;
  const defaultSize = lengthPt(defaultProps?.attrs["fo:font-size"]) ?? 12;
  const defaultFont = textProps(defaultProps, faces).font;
  const resolved = new Map<string, StyleInfo>();
  const style = (name: string | undefined, depth = 0): StyleInfo => {
    if (!name || depth > 20) return { fmt: {} };
    const hit = resolved.get(name);
    if (hit) return hit;
    const s = styles.get(name);
    if (!s) return { fmt: {} };
    const p = style(s.parent, depth + 1);
    const r: StyleInfo = { fmt: { ...p.fmt, ...s.fmt }, align: s.align ?? p.align, listStyle: s.listStyle ?? p.listStyle, breakBefore: s.breakBefore ?? p.breakBefore, breakAfter: s.breakAfter ?? p.breakAfter, master: s.master, hidden: s.hidden ?? p.hidden };
    resolved.set(name, r);
    return r;
  };

  const media = new Map<string, DocxMedia>();
  let listCounter = 0;
  // Page breaks, from paragraph and table styles: a block after one starts a new page. Breaks in
  // table cells are left out, and so is one before the first block (LibreOffice names the first
  // paragraph's page style, and starts no empty page for it).
  let pending = false;
  let started = false;
  let cellDepth = 0;
  const placed = (b: Block, st: StyleInfo) => {
    if (cellDepth) return;
    if (pending || (started && (st.breakBefore || st.master))) b.pageBreak = true;
    pending = !!st.breakAfter;
    started = true;
  };

  const convert = (container: XNode, listCtx?: { style?: string; level: number; numId: string }): Block[] => {
    const blocks: Block[] = [];
    const paragraph = (n: XNode, heading: number, list?: Paragraph["list"]) => {
      const st = style(n.attrs["text:style-name"]);
      // Hidden by its style, or by a field in it whose condition held when the file was saved.
      if (st.hidden || elements(n).some((c) => c.name === "text:hidden-paragraph" && c.attrs["text:is-hidden"] === "true")) return;
      const p: Paragraph = { type: "p", heading, runs: [] };
      if (list) p.list = list;
      if (st.align) p.align = st.align;
      const after: Block[] = [];
      const push = (text: string, f: Format) => {
        if (!text) return;
        const last = p.runs[p.runs.length - 1];
        if (last && sameFormat(last, f)) last.text += text;
        else p.runs.push({ text, ...f });
      };
      const inline = (x: XNode | string, f: Format) => {
        if (typeof x === "string") {
          // ODF collapses white space in paragraphs; text:s, text:tab and text:line-break carry it.
          push(x.replace(/[ \t\r\n]+/g, " "), f);
          return;
        }
        switch (x.name) {
          case "text:s":
            push(" ".repeat(Math.min(1000, Math.max(1, Number(x.attrs["text:c"] ?? "1") || 1))), f);
            return;
          case "text:tab":
            push("\t", f);
            return;
          case "text:line-break":
            push("\n", f);
            return;
          case "text:span": {
            const st = style(x.attrs["text:style-name"]);
            if (st.hidden) return;
            const g = { ...f, ...st.fmt };
            for (const c of x.children) inline(c, g);
            return;
          }
          case "text:hidden-text":
            if (x.attrs["text:is-hidden"] !== "true") push(textOf(x), f);
            return;
          case "text:a": {
            const href = (x.attrs["xlink:href"] ?? "").trim();
            const g: Format = /^(https?:|mailto:)/i.test(href) ? { ...f, href } : f;
            for (const c of x.children) inline(c, g);
            return;
          }
          case "text:note": {
            // The note's paragraphs, read apart from the page breaks of the text around it.
            const body = find(x, "text:note-body");
            const saved = [pending, started, cellDepth] as const;
            cellDepth++;
            const note = body && noteRun(blocksNoteText(convert(body)), x.attrs["text:note-class"] === "endnote");
            [pending, started, cellDepth] = saved;
            if (note) p.runs.push(note);
            return;
          }
          case "draw:frame": {
            // Only a direct child: a caption frame holds its image inside a nested text box.
            const chart = chartOf(elements(x).find((c) => c.name === "draw:object"));
            if (chart) {
              const about = elements(x).find((c) => c.name === "svg:title") ?? elements(x).find((c) => c.name === "svg:desc");
              p.runs.push({ text: "", image: { path: "", alt: about ? textOf(about).trim() : "", ...(pictureSize(lengthPx(x.attrs["svg:width"]), lengthPx(x.attrs["svg:height"]), null) ?? CHART_SIZE), chart } });
              return;
            }
            const equation = equationOf(elements(x).find((c) => c.name === "draw:object"));
            if (equation?.length) {
              for (const r of equation) p.runs.push({ ...f, ...r });
              return;
            }
            const img = elements(x).find((c) => c.name === "draw:image");
            const href = img?.attrs["xlink:href"] ?? "";
            if (img && href && !/^[a-z]+:/i.test(href)) {
              const path = href.replace(/^\.\//, "");
              const bytes = read(path);
              if (bytes) {
                if (!media.has(path)) media.set(path, { path, name: path.split("/").pop()!, size: bytes.length, mime: mimeOf(path) });
                const title = elements(x).find((c) => c.name === "svg:title") ?? elements(x).find((c) => c.name === "svg:desc");
                const alt = title ? textOf(title).trim() : "";
                const [width, height] = ["svg:width", "svg:height"].map((k) => lengthPx(x.attrs[k]));
                // Cropped pictures are shown whole here, as wide as the part was.
                p.runs.push({ text: "", image: { path, alt, ...pictureSize(width, cropped.has(x.attrs["draw:style-name"] ?? "") ? undefined : height, ownSize(path)) } });
              }
              return;
            }
            const box = elements(x).find((c) => c.name === "draw:text-box");
            if (box) after.push(...convert(box));
            return;
          }
          case "office:annotation": {
            const saved = [pending, started, cellDepth] as const;
            cellDepth++;
            const text = blocksNoteText(convert({ ...x, children: elements(x).filter((c) => c.name.startsWith("text:")) }));
            [pending, started, cellDepth] = saved;
            const about = (name: string) => elements(x).find((c) => c.name === name);
            const [by, on] = [about("dc:creator"), about("dc:date")];
            const comment = commentRun(text, by && textOf(by), on && textOf(on).trim());
            if (comment) p.runs.push(comment);
            return;
          }
          case "office:annotation-end":
          case "text:tracked-changes":
          case "text:soft-page-break":
          case "text:bookmark":
          case "text:bookmark-start":
          case "text:bookmark-end":
          case "text:reference-mark":
          case "text:reference-mark-start":
          case "text:reference-mark-end":
          case "text:change":
          case "text:change-start":
          case "text:change-end":
            return;
          case "draw:custom-shape":
          case "draw:rect":
          case "draw:ellipse":
          case "draw:circle":
          case "draw:polygon":
          case "draw:polyline":
          case "draw:regular-polygon":
          case "draw:path":
          case "draw:line":
          case "draw:connector":
          case "draw:caption":
            // Text in a shape follows the paragraph, as that of frames.
            after.push(...convert(x));
            return;
          default:
            for (const c of x.children) inline(c, f);
        }
      };
      const base = heading ? {} : st.fmt;
      for (const c of n.children) inline(c, base);
      // Trim the collapsed spaces at the edges (explicit text:s spaces count as content).
      const first = p.runs[0];
      if (first && !first.image && n.children[0] !== undefined && typeof n.children[0] === "string") first.text = first.text.replace(/^ /, "");
      const lastChild = n.children[n.children.length - 1];
      const last = p.runs[p.runs.length - 1];
      if (last && !last.image && typeof lastChild === "string") last.text = last.text.replace(/ $/, "");
      p.runs = p.runs.filter((r) => r.image || r.note || r.text);
      if (p.runs.length || list) {
        placed(p, st);
        blocks.push(p);
      } else if (!cellDepth && started && (st.breakBefore || st.master || st.breakAfter)) pending = true;
      blocks.push(...after);
    };

    for (const n of elements(container)) {
      switch (n.name) {
        case "text:h":
          paragraph(n, Math.min(6, Math.max(1, Number(n.attrs["text:outline-level"] ?? "1") || 1)));
          break;
        case "text:p":
          paragraph(n, 0, listCtx ? { ordered: listKinds.get(listCtx.style ?? "")?.get(listCtx.level + 1) ?? false, level: listCtx.level, numId: listCtx.numId } : undefined);
          break;
        case "text:list": {
          const own = n.attrs["text:style-name"];
          const level = listCtx ? listCtx.level + 1 : 0;
          const ctx = { style: own ?? listCtx?.style, level, numId: listCtx && !own ? listCtx.numId : `odt${++listCounter}` };
          for (const item of elements(n)) {
            if (item.name !== "text:list-item" && item.name !== "text:list-header") continue;
            // The first paragraph is the item; later paragraphs continue it without a marker.
            let firstDone = false;
            for (const c of elements(item)) {
              if (c.name === "text:list") blocks.push(...convert({ name: "x", attrs: {}, children: [c] }, ctx));
              else if (c.name === "text:p" || c.name === "text:h") {
                if (!firstDone && item.name === "text:list-item") {
                  // A paragraph style may name the list style instead of the list.
                  const st = ctx.style ?? style(c.attrs["text:style-name"]).listStyle;
                  blocks.push(...convert({ name: "x", attrs: {}, children: [{ ...c, name: "text:p" }] }, { ...ctx, style: st }));
                  firstDone = true;
                } else blocks.push(...convert({ name: "x", attrs: {}, children: [c] }));
              } else blocks.push(...convert({ name: "x", attrs: {}, children: [c] }, ctx));
            }
          }
          break;
        }
        case "table:table": {
          const table: Table = { type: "table", rows: [] };
          const rows: XNode[] = [];
          const gather = (x: XNode) => {
            for (const c of elements(x)) {
              if (c.name === "table:table-row") {
                const rep = Math.min(100, Math.max(1, Number(c.attrs["table:number-rows-repeated"] ?? "1") || 1));
                for (let i = 0; i < rep; i++) rows.push(c);
              } else if (c.name === "table:table-header-rows" || c.name === "table:table-rows" || c.name === "table:table-row-group") gather(c);
            }
          };
          gather(n);
          for (const r of rows) {
            const cells: Table["rows"][number]["cells"] = [];
            for (const c of elements(r)) {
              if (c.name !== "table:table-cell") continue;
              const rep = Math.min(100, Math.max(1, Number(c.attrs["table:number-columns-repeated"] ?? "1") || 1));
              const span = tidySpan(c.attrs["table:number-columns-spanned"]);
              const down = Math.min(rows.length, Math.floor(Number(c.attrs["table:number-rows-spanned"])) || 1);
              cellDepth++;
              for (let i = 0; i < rep; i++) cells.push({ blocks: convert(c), span, ...(down > 1 ? { down } : {}) });
              cellDepth--;
            }
            // Drop trailing empty repeated cells that only fill the sheet width.
            while (cells.length > 1 && cells[cells.length - 1]!.blocks.length === 0 && !cells[cells.length - 1]!.down) cells.pop();
            table.rows.push({ cells });
          }
          while (table.rows.length && table.rows[table.rows.length - 1]!.cells.every((c) => c.blocks.length === 0)) table.rows.pop();
          table.rows = tidyRows(table.rows);
          if (table.rows.length) {
            placed(table, style(n.attrs["table:style-name"]));
            blocks.push(table);
          }
          break;
        }
        case "text:section":
          // Hidden always, or by a condition that held when the file was saved.
          if (n.attrs["text:display"] === "none" || n.attrs["text:is-hidden"] === "true") break;
          blocks.push(...convert(n, listCtx));
          break;
        case "text:table-of-content-source":
        case "text:alphabetical-index-source":
        case "text:sequence-decls":
        case "text:variable-decls":
        case "text:user-field-decls":
        case "office:forms":
        case "text:tracked-changes":
        case "office:annotation":
          break;
        default:
          // Sections, indexes and other containers.
          blocks.push(...convert(n, listCtx));
      }
    }
    return blocks;
  };

  const blocks = convert(officeText);
  const size = liftBodySize(blocks, defaultSize);
  const font = liftBody(blocks, "font", defaultFont);
  const metaBytes = read("meta.xml");
  const meta = metaBytes ? parseXml(utf8.decode(metaBytes)) : null;
  let title = meta ? textOf(find(meta, "dc:title") ?? { name: "", attrs: {}, children: [] }).trim() : "";
  if (!title) {
    const h = blocks.find((b): b is Paragraph => b.type === "p" && b.heading > 0);
    title = h ? h.runs.map((r) => r.text).join("").trim() : "";
  }
  const { page, running } = odtPage(stylesDoc, officeText, (name) => styles.get(name ?? "")?.masterName);
  return { title, blocks, media: [...media.values()], read, ...(size ? { size } : {}), ...(font ? { font } : {}), ...(page ? { page } : {}), ...(running ? { running } : {}) };
}

/**
 * The paper and margins of an ODT: the page layout of the first paragraph's page style (LibreOffice
 * names it there), else of "Standard", else of the first page style. The header and footer come from it
 * too, or from the page style after it when it is one for the first page only.
 */
function odtPage(stylesDoc: XNode | null, text: XNode, masterOf: (style: string | undefined) => string | undefined): { page?: PageSetup; running?: RunningText } {
  if (!stylesDoc) return {};
  const layouts = new Map<string, XNode>();
  for (const group of ["office:automatic-styles", "office:styles"]) {
    const g = find(stylesDoc, group);
    for (const l of g ? elements(g) : []) if (l.name === "style:page-layout") layouts.set(l.attrs["style:name"] ?? "", l);
  }
  const mastersNode = find(stylesDoc, "office:master-styles");
  const masters = mastersNode ? elements(mastersNode).filter((m) => m.name === "style:master-page") : [];
  const firstPara = (function first(n: XNode): XNode | undefined {
    for (const c of elements(n)) {
      if (c.name === "text:p" || c.name === "text:h") return c;
      if (c.name === "table:table" || c.name === "text:list" || c.name === "text:section") {
        const f = first(c);
        if (f) return f;
      }
    }
    return undefined;
  })(text);
  const named = masterOf(firstPara?.attrs["text:style-name"]);
  const master = masters.find((m) => m.attrs["style:name"] === named) ?? masters.find((m) => m.attrs["style:name"] === "Standard") ?? masters[0];
  const layout = master ? layouts.get(master.attrs["style:page-layout-name"] ?? "") : undefined;
  const props = layout ? find(layout, "style:page-layout-properties") : undefined;
  const byStyle = (name: string | undefined) => masters.find((m) => m.attrs["style:name"] === name);
  const next = master ? byStyle(master.attrs["style:next-style-name"]) : undefined;
  const running = master && odtRunning(stylesDoc, next && next !== master ? next : master, next !== undefined && next !== master);
  if (!props) return running ? { running } : {};
  const a = props.attrs;
  const side = (k: string) => lengthPoints(a[`fo:margin-${k}`] ?? a["fo:margin"]);
  let [width, height] = [lengthPoints(a["fo:page-width"]), lengthPoints(a["fo:page-height"])];
  if (a["style:print-orientation"] === "landscape" && width !== undefined && height !== undefined && width < height) [width, height] = [height, width];
  // A header or footer takes its room between the paper's margin and the text.
  const shown = (kind: "header" | "footer") => !!master && elements(master).some((x) => x.name === `style:${kind}` && x.attrs["style:display"] !== "false");
  const taken = (kind: "header" | "footer") => {
    const style = layout && elements(layout).find((x) => x.name === `style:${kind}-style`);
    const p = style ? find(style, "style:header-footer-properties")?.attrs : undefined;
    if (!p || !shown(kind)) return 0;
    const height = lengthPoints(p["svg:height"] ?? p["fo:min-height"]) ?? 0;
    return Math.max(height, MIN_LINE) + (lengthPoints(p[kind === "header" ? "fo:margin-bottom" : "fo:margin-top"]) ?? 0);
  };
  const page = tidyPage({ width, height, top: (side("top") ?? 0) + taken("header"), right: side("right"), bottom: (side("bottom") ?? 0) + taken("footer"), left: side("left") });
  return { ...(page ? { page } : {}), ...(running ? { running } : {}) };
}

/** The height of a header or footer of one line, in points, when the file gives less. */
const MIN_LINE = 14;

/** A page style's header and footer as text. */
function odtRunning(stylesDoc: XNode, master: XNode, afterFirst: boolean): RunningText | undefined {
  const styles = new Map<string, XNode>();
  for (const group of ["office:styles", "office:automatic-styles"]) {
    const g = find(stylesDoc, group);
    for (const s of g ? elements(g) : []) if (s.name === "style:style" && s.attrs["style:family"] === "paragraph") styles.set(s.attrs["style:name"] ?? "", s);
  }
  const fromStyle = (name: string | undefined, seen = 0): { align?: string; stops?: TabStop[] } => {
    const s = name ? styles.get(name) : undefined;
    if (!s || seen > 10) return {};
    const base = fromStyle(s.attrs["style:parent-style-name"], seen + 1);
    const p = elements(s).find((x) => x.name === "style:paragraph-properties");
    const tabs = p && elements(p).find((x) => x.name === "style:tab-stops");
    const stops = tabs
      ? elements(tabs).map((t): TabStop => ({ at: lengthPoints(t.attrs["style:position"]) ?? 0, kind: t.attrs["style:type"] === "center" ? "center" : t.attrs["style:type"] === "right" ? "right" : "left" }))
      : base.stops;
    return { align: alignOf(p) ?? base.align, stops };
  };
  const textOf = (n: XNode): string =>
    n.children
      .map((c) => {
        if (typeof c === "string") return c.replace(/\s+/g, " ");
        if (c.name === "text:page-number") return "{page}";
        if (c.name === "text:page-count") return "{pages}";
        if (c.name === "text:tab") return "\t";
        if (c.name === "text:s" || c.name === "text:line-break") return " ";
        return c.name.startsWith("draw:") || c.name === "text:note" || c.name.startsWith("office:annotation") ? "" : textOf(c);
      })
      .join("");
  const linesOf = (node: XNode): RunningLine =>
    joinLines(
      elements(node).map((c) => {
        if (c.name === "text:p" || c.name === "text:h") {
          const { align, stops } = fromStyle(c.attrs["text:style-name"]);
          return lineOf([{ text: textOf(c), align, stops: stops ?? [] }]);
        }
        if (c.name === "table:table-row") return rowLine(elements(c).filter((x) => x.name === "table:table-cell").map(linesOf));
        return c.name.startsWith("table:") || c.name.startsWith("text:") ? linesOf(c) : {};
      }),
    );
  const own = elements(master);
  const line = (kind: "header" | "footer") => {
    const n = own.find((x) => x.name === `style:${kind}` && x.attrs["style:display"] !== "false");
    return n && linesOf(n);
  };
  const firstOf = own.some((x) => /^(style|loext):(header|footer)-first$/.test(x.name));
  return tidyRunning({ header: line("header"), footer: line("footer"), skipFirst: afterFirst || firstOf });
}

// ---------------------------------------------------------------- writer

export interface WriteOdtOptions {
  font: string;
  size: number;
  title?: string;
  /** BCP 47 language, e.g. "tr-TR". */
  lang?: string;
  /** Paper and margins; A4 with 2 cm margins when none is given. */
  page?: PageSetup;
  /** The header and footer, page numbers included. */
  running?: RunningText;
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const clean = (s: string) => s.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, "");
/** A4 with 2 cm margins (LibreOffice's own), when no page is given. */
const ODT_PAGE: PageSetup = { width: 595.3, height: 841.9, top: 56.69, right: 56.69, bottom: 56.69, left: 56.69 };
/** Points as centimetres, to 0.1 mm ("21cm", "29.7cm"). */
const cm = (pt: number) => `${Math.round((pt / 72) * 254) / 100}cm`;

/** Styles of footnotes and endnotes and of their numbers in the text. */
const NOTE_STYLES = ["Footnote", "Endnote"]
  .map((n) => `<style:style style:name="${n}" style:family="paragraph" style:parent-style-name="Standard" style:class="extra"><style:paragraph-properties fo:margin-left="0.6cm" fo:text-indent="-0.6cm" fo:margin-bottom="0cm"/><style:text-properties fo:font-size="10pt" style:font-size-asian="10pt" style:font-size-complex="10pt"/></style:style><style:style style:name="${n}_20_anchor" style:display-name="${n} anchor" style:family="text"><style:text-properties style:text-position="super 58%"/></style:style>`)
  .join("");
const NOTE_SETTINGS =
  '<text:notes-configuration text:note-class="footnote" text:citation-body-style-name="Footnote_20_anchor" style:num-format="1" text:start-value="0" text:footnotes-position="page" text:start-numbering-at="document"/>' +
  '<text:notes-configuration text:note-class="endnote" text:citation-body-style-name="Endnote_20_anchor" style:num-format="i" text:start-value="0"/>';

/** Encode text for ODF: runs of spaces, tabs and line breaks need elements. */
export function odfText(s: string) {
  let out = "";
  const parts = clean(s).split(/(\t|\n| {2,})/);
  parts.forEach((part, i) => {
    if (part === "\t") out += "<text:tab/>";
    else if (part === "\n") out += "<text:line-break/>";
    else if (/^ {2,}$/.test(part)) out += `<text:s text:c="${part.length}"/>`;
    else if (part) {
      let t = esc(part);
      // A leading space (at the start of a run after a break) would be collapsed.
      if (t.startsWith(" ") && (i === 0 || parts[i - 1] === "\n" || parts[i - 1] === "\t")) t = `<text:s/>${t.slice(1)}`;
      out += t;
    }
  });
  return out;
}

export function writeOdt(blocks: Block[], media: Map<string, Uint8Array>, o: WriteOdtOptions): Uint8Array {
  const page = o.page ?? ODT_PAGE;
  // Pictures are scaled down to the text width, and tables span it.
  const MAX_WIDTH_CM = Math.round((textWidth(page) / 72) * 254) / 100;
  const textStyles = new Map<string, string>();
  const usedFonts = new Set<string>();
  const paraStyles = new Map<string, string>();
  const pictures = new Map<string, { name: string; width: number; height: number; mime: string } | null>();
  const files: Record<string, Uint8Array> = {};
  let tableN = 0;
  let frameN = 0;
  let footN = 0;
  let endN = 0;

  const textStyle = (r: Format) => {
    const props =
      (r.bold ? ' fo:font-weight="bold" style:font-weight-asian="bold" style:font-weight-complex="bold"' : "") +
      (r.italic ? ' fo:font-style="italic" style:font-style-asian="italic" style:font-style-complex="italic"' : "") +
      (r.underline && !r.href ? ' style:text-underline-style="solid" style:text-underline-width="auto" style:text-underline-color="font-color"' : "") +
      (r.strike ? ' style:text-line-through-style="solid"' : "") +
      (r.sup ? ' style:text-position="super 58%"' : r.sub ? ' style:text-position="sub 58%"' : "") +
      (r.mono ? ' style:font-name="Courier New"' : r.font ? ` style:font-name="${esc(r.font)}"` : "") +
      (r.color ? ` fo:color="#${r.color.toLowerCase()}"` : "") +
      (r.highlight ? ` fo:background-color="#${r.highlight.toLowerCase()}"` : "") +
      (r.size ? ` fo:font-size="${r.size}pt" style:font-size-asian="${r.size}pt" style:font-size-complex="${r.size}pt"` : "");
    if (!props) return "";
    if (r.font && !r.mono) usedFonts.add(r.font);
    let name = textStyles.get(props);
    if (!name) {
      name = `T${textStyles.size + 1}`;
      textStyles.set(props, name);
    }
    return name;
  };
  const paraStyle = (parent: string, align: Paragraph["align"], pageBreak?: boolean) => {
    if (!align && !pageBreak) return parent;
    const key = `${parent}|${align ?? ""}|${pageBreak ? "page" : ""}`;
    let name = paraStyles.get(key);
    if (!name) {
      name = `P${paraStyles.size + 1}`;
      paraStyles.set(key, name);
    }
    return name;
  };
  const charts: string[] = [];
  const picture = (path: string) => {
    if (!pictures.has(path)) {
      const bytes = media.get(path);
      const info = bytes ? imageInfo(bytes) : null;
      if (!bytes || !info) pictures.set(path, null);
      else {
        const name = `Pictures/image${pictures.size + 1}.${info.ext}`;
        files[name] = bytes;
        pictures.set(path, { name, width: info.width, height: info.height, mime: info.mime });
      }
    }
    return pictures.get(path)!;
  };

  const runs = (list: Run[]) => {
    let out = "";
    let i = 0;
    const one = (r: Run) => {
      if (r.note?.comment) {
        const { author, date } = r.note.comment;
        const paras = clean(r.note.text).split("\n").map((t) => `<text:p>${odfText(t)}</text:p>`);
        return `<office:annotation>${author ? `<dc:creator>${esc(clean(author))}</dc:creator>` : ""}${date ? `<dc:date>${esc(date)}</dc:date>` : ""}${paras.join("")}</office:annotation>`;
      }
      if (r.note) {
        const kind = r.note.end ? "endnote" : "footnote";
        const n = r.note.end ? ++endN : ++footN;
        const paras = clean(r.note.text).split("\n").map((t) => `<text:p text:style-name="${r.note!.end ? "Endnote" : "Footnote"}">${odfText(t)}</text:p>`);
        return `<text:note text:id="${r.note.end ? "edn" : "ftn"}${n}" text:note-class="${kind}"><text:note-citation>${r.note.end ? roman(n) : n}</text:note-citation><text:note-body>${paras.join("")}</text:note-body></text:note>`;
      }
      if (r.image?.chart) {
        const table = chartTable(r.image.chart, "local-table");
        const shown = savedSize(r.image, CHART_SIZE, (MAX_WIDTH_CM * 96) / 2.54);
        const n = charts.push(odfChartXml(table.chart, shown.width, shown.height, (v) => esc(clean(v)), () => "", table));
        const [w, h] = [shown.width, shown.height].map((px) => `${((px * 2.54) / 96).toFixed(3)}cm`);
        const alt = clean(r.image.alt).trim();
        return `<draw:frame draw:style-name="fr1" draw:name="Chart${n}" text:anchor-type="as-char" svg:width="${w}" svg:height="${h}" draw:z-index="0"><draw:object xlink:href="./Object ${n}" xlink:type="simple" xlink:show="embed" xlink:actuate="onLoad"/>${alt ? `<svg:title>${esc(alt)}</svg:title>` : ""}</draw:frame>`;
      }
      if (r.image) {
        const pic = picture(r.image.path);
        if (!pic) return "";
        frameN++;
        const shown = savedSize(r.image, pic, (MAX_WIDTH_CM * 96) / 2.54);
        const inCm = (px: number) => `${((px * 2.54) / 96).toFixed(3)}cm`;
        const alt = clean(r.image.alt).trim();
        return `<draw:frame draw:style-name="fr1" draw:name="Image${frameN}" text:anchor-type="as-char" svg:width="${inCm(shown.width)}" svg:height="${inCm(shown.height)}" draw:z-index="0"><draw:image xlink:href="${pic.name}" xlink:type="simple" xlink:show="embed" xlink:actuate="onLoad" draw:mime-type="${pic.mime}"/>${alt ? `<svg:title>${esc(alt)}</svg:title>` : ""}</draw:frame>`;
      }
      const t = odfText(r.text);
      if (!t) return "";
      const s = textStyle(r);
      return s ? `<text:span text:style-name="${s}">${t}</text:span>` : t;
    };
    while (i < list.length) {
      const href = list[i]!.href;
      if (href) {
        let inner = "";
        while (i < list.length && list[i]!.href === href) inner += one(list[i++]!);
        out += `<text:a xlink:type="simple" xlink:href="${esc(href)}" text:style-name="Internet_20_link" text:visited-style-name="Visited_20_Internet_20_Link">${inner}</text:a>`;
      } else out += one(list[i++]!);
    }
    return out;
  };

  const paragraph = (p: Paragraph, inTable = false) => {
    if (p.heading) {
      const lvl = Math.min(6, p.heading);
      return `<text:h text:style-name="${paraStyle(`Heading_20_${lvl}`, p.align, p.pageBreak && !inTable)}" text:outline-level="${lvl}">${runs(p.runs)}</text:h>`;
    }
    const parent = p.code ? "Preformatted_20_Text" : p.quote ? "Quotations" : inTable ? "Table_20_Contents" : p.list ? "List_20_Paragraph" : "Standard";
    return `<text:p text:style-name="${paraStyle(parent, p.align, p.pageBreak && !inTable)}">${runs(p.runs)}</text:p>`;
  };

  /** Nested lists from a flat run of list paragraphs (level 0 = outermost). */
  const list = (items: Paragraph[], start: number, level: number): [string, number] => {
    const first = items[start]!;
    let out = `<text:list text:style-name="${first.list!.ordered ? "LN" : "LB"}">`;
    let i = start;
    while (i < items.length && items[i]!.list!.level >= level) {
      const cur = items[i]!;
      if (cur.list!.level === level) {
        // A new list with the same level but another numId ends this one.
        if (i > start && cur.list!.numId !== first.list!.numId && level === 0) break;
        out += `<text:list-item>${paragraph(cur)}`;
        i++;
      } else out += "<text:list-item>";
      if (i < items.length && items[i]!.list!.level > level) {
        const [inner, next] = list(items, i, level + 1);
        out += inner;
        i = next;
      }
      out += "</text:list-item>";
    }
    return [`${out}</text:list>`, i];
  };

  const blocksXml = (bs: Block[], inTable = false): string => {
    let out = "";
    let i = 0;
    while (i < bs.length) {
      const b = bs[i]!;
      if (b.type === "p" && b.list && !inTable) {
        const items: Paragraph[] = [];
        while (i < bs.length && bs[i]!.type === "p" && (bs[i] as Paragraph).list) items.push(bs[i++] as Paragraph);
        // Normalise levels so the first item starts at 0.
        const min = Math.min(...items.map((p) => p.list!.level));
        const norm = items.map((p) => ({ ...p, list: { ...p.list!, level: p.list!.level - min } }));
        let k = 0;
        while (k < norm.length) {
          const [xml, next] = list(norm, k, 0);
          out += xml;
          k = next > k ? next : k + 1;
        }
        continue;
      }
      if (b.type === "p") out += paragraph(b, inTable);
      else {
        const { cols, rows } = tableGrid(b.rows);
        if (cols) {
          tableN++;
          out += `<table:table table:name="Table${tableN}" table:style-name="${b.pageBreak && !inTable ? "TblBreak" : "Tbl"}"><table:table-column table:style-name="TblCol" table:number-columns-repeated="${cols}"/>`;
          for (const slots of rows) {
            out += "<table:table-row>";
            for (const { cell, below, span } of slots) {
              if (below) {
                out += "<table:covered-table-cell/>".repeat(span);
                continue;
              }
              const inner = cell ? blocksXml(cell.blocks, true) : "";
              const down = cell?.down ?? 1;
              out += `<table:table-cell table:style-name="TblCell" office:value-type="string"${span > 1 || down > 1 ? ` table:number-columns-spanned="${span}" table:number-rows-spanned="${down}"` : ""}>${inner || '<text:p text:style-name="Table_20_Contents"/>'}</table:table-cell>`;
              out += "<table:covered-table-cell/>".repeat(span - 1);
            }
            out += "</table:table-row>";
          }
          out += "</table:table>";
        }
      }
      i++;
    }
    return out;
  };

  const body = blocksXml(blocks) || '<text:p text:style-name="Standard"/>';
  const [language, country] = (o.lang ?? "en-US").split("-");
  const lang = ` fo:language="${esc(language ?? "en")}"${country ? ` fo:country="${esc(country)}"` : ""}`;
  const font = esc(o.font);
  const NS =
    'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:draw="urn:oasis:names:tc:opendocument:xmlns:drawing:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0" xmlns:xlink="http://www.w3.org/1999/xlink" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:meta="urn:oasis:names:tc:opendocument:xmlns:meta:1.0" xmlns:svg="urn:oasis:names:tc:opendocument:xmlns:svg-compatible:1.0" office:version="1.3"';
  const fonts = `<office:font-face-decls><style:font-face style:name="${font}" svg:font-family="'${font}'"/><style:font-face style:name="Courier New" svg:font-family="'Courier New'" style:font-family-generic="modern" style:font-pitch="fixed"/>${[...usedFonts]
    .filter((f) => f !== o.font && f !== "Courier New")
    .map((f) => `<style:font-face style:name="${esc(f)}" svg:font-family="'${esc(f)}'"/>`)
    .join("")}</office:font-face-decls>`;
  const listLevels = (ordered: boolean) =>
    Array.from({ length: 10 }, (_, l) => {
      const props = `<style:list-level-properties text:list-level-position-and-space-mode="label-alignment"><style:list-level-label-alignment text:label-followed-by="listtab" text:list-tab-stop-position="${(0.635 * (l + 2)).toFixed(3)}cm" fo:text-indent="-0.635cm" fo:margin-left="${(0.635 * (l + 2)).toFixed(3)}cm"/></style:list-level-properties>`;
      return ordered
        ? `<text:list-level-style-number text:level="${l + 1}" style:num-suffix="." style:num-format="${["1", "a", "i"][l % 3]}">${props}</text:list-level-style-number>`
        : `<text:list-level-style-bullet text:level="${l + 1}" text:bullet-char="${["•", "◦", "▪"][l % 3]}">${props}</text:list-level-style-bullet>`;
    }).join("");
  const automatic =
    [...textStyles].map(([props, name]) => `<style:style style:name="${name}" style:family="text"><style:text-properties${props}/></style:style>`).join("") +
    [...paraStyles].map(([key, name]) => {
      const [parent, align, brk] = key.split("|");
      return `<style:style style:name="${name}" style:family="paragraph" style:parent-style-name="${parent}"><style:paragraph-properties${align ? ` fo:text-align="${align === "right" ? "end" : align}"` : ""}${brk ? ' fo:break-before="page"' : ""}/></style:style>`;
    }).join("") +
    `<style:style style:name="Tbl" style:family="table"><style:table-properties style:width="${MAX_WIDTH_CM}cm" table:align="margins" fo:margin-bottom="0.21cm"/></style:style><style:style style:name="TblBreak" style:family="table"><style:table-properties style:width="${MAX_WIDTH_CM}cm" table:align="margins" fo:margin-bottom="0.21cm" fo:break-before="page"/></style:style><style:style style:name="TblCol" style:family="table-column"/><style:style style:name="TblCell" style:family="table-cell"><style:table-cell-properties fo:padding="0.097cm" fo:border="0.5pt solid #a6a6a6"/></style:style>` +
    '<style:style style:name="fr1" style:family="graphic" style:parent-style-name="Graphics"><style:graphic-properties style:vertical-pos="top" style:vertical-rel="baseline"/></style:style>' +
    `<text:list-style style:name="LB">${listLevels(false)}</text:list-style><text:list-style style:name="LN">${listLevels(true)}</text:list-style>`;
  const content = `<?xml version="1.0" encoding="UTF-8"?>
<office:document-content ${NS}>${fonts}<office:automatic-styles>${automatic}</office:automatic-styles><office:body><office:text>${body}</office:text></office:body></office:document-content>`;
  const half = (n: number) => `${n}pt`;
  const HEADING_PT = [20, 16, 14, 13, 12, o.size];
  // Header and footer: a line each, its middle and right parts at tab stops, in the room of the margin
  // so that the text starts where it does without them. A first page without them has empty ones.
  const running = tidyRunning(o.running);
  const roomOf = (margin: number, has: boolean) => {
    const gap = Math.min(6, margin / 6);
    const edge = has ? Math.max(0, Math.min(edgeOf(margin), margin - MIN_LINE - gap)) : margin;
    return { edge, gap, height: margin - edge - gap, has };
  };
  const top = roomOf(page.top, !!running?.header);
  const bottom = roomOf(page.bottom, !!running?.footer);
  const roomXml = (kind: "header" | "footer", r: typeof top) =>
    `<style:${kind}-style>${r.has ? `<style:header-footer-properties fo:min-height="${cm(r.height)}" fo:margin-${kind === "header" ? "bottom" : "top"}="${cm(r.gap)}"/>` : ""}</style:${kind}-style>`;
  const tabs = tabsOf(page);
  const lineStyle = running
    ? `<style:style style:name="Running" style:family="paragraph" style:parent-style-name="Standard"><style:paragraph-properties fo:margin-top="0cm" fo:margin-bottom="0cm"><style:tab-stops><style:tab-stop style:position="${cm(tabs.center)}" style:type="center"/><style:tab-stop style:position="${cm(tabs.right)}" style:type="right"/></style:tab-stops></style:paragraph-properties></style:style>`
    : "";
  const lineXml = (kind: "header" | "footer") => {
    const line = running?.[kind];
    if (!line) return "";
    const part = (t = "") => segments(t).map((s) => (s === "{page}" ? '<text:page-number text:select-page="current">1</text:page-number>' : s === "{pages}" ? "<text:page-count>1</text:page-count>" : odfText(s).replace(/ $/, "<text:s/>"))).join("");
    const text = part(line.left) + (line.center || line.right ? `<text:tab/>${part(line.center)}` : "") + (line.right ? `<text:tab/>${part(line.right)}` : "");
    return `<style:${kind}><text:p text:style-name="Running">${text}</text:p></style:${kind}>${running.skipFirst ? `<style:${kind}-first><text:p text:style-name="Running"/></style:${kind}-first>` : ""}`;
  };
  const styles = `<?xml version="1.0" encoding="UTF-8"?>
<office:document-styles ${NS}>${fonts}<office:styles><style:default-style style:family="paragraph"><style:paragraph-properties fo:margin-top="0cm" fo:margin-bottom="0.282cm" fo:line-height="108%"/><style:text-properties style:font-name="${font}" fo:font-size="${half(o.size)}" style:font-name-asian="${font}" style:font-size-asian="${half(o.size)}" style:font-name-complex="${font}" style:font-size-complex="${half(o.size)}"${lang}/></style:default-style><style:style style:name="Standard" style:family="paragraph" style:class="text"/><style:style style:name="Heading" style:family="paragraph" style:parent-style-name="Standard" style:next-style-name="Standard" style:class="text"><style:paragraph-properties fo:margin-top="0.423cm" fo:margin-bottom="0.212cm" fo:keep-with-next="always"/><style:text-properties fo:font-weight="bold" style:font-weight-asian="bold" style:font-weight-complex="bold"/></style:style>${HEADING_PT.map(
    (pt, i) =>
      `<style:style style:name="Heading_20_${i + 1}" style:display-name="Heading ${i + 1}" style:family="paragraph" style:parent-style-name="Heading" style:next-style-name="Standard" style:default-outline-level="${i + 1}" style:class="text"><style:text-properties fo:font-size="${pt}pt" style:font-size-asian="${pt}pt" style:font-size-complex="${pt}pt"${i >= 4 ? ' fo:font-style="italic"' : ""}/></style:style>`,
  ).join(
    "",
  )}${footN || endN ? NOTE_STYLES : ""}<style:style style:name="List_20_Paragraph" style:display-name="List Paragraph" style:family="paragraph" style:parent-style-name="Standard" style:class="list"/><style:style style:name="Quotations" style:family="paragraph" style:parent-style-name="Standard" style:class="html"><style:paragraph-properties fo:margin-left="1cm" fo:margin-right="1cm"/><style:text-properties fo:font-style="italic" fo:color="#404040"/></style:style><style:style style:name="Preformatted_20_Text" style:display-name="Preformatted Text" style:family="paragraph" style:parent-style-name="Standard" style:class="html"><style:paragraph-properties fo:margin-top="0cm" fo:margin-bottom="0cm"/><style:text-properties style:font-name="Courier New" fo:font-size="10pt"/></style:style><style:style style:name="Table_20_Contents" style:display-name="Table Contents" style:family="paragraph" style:parent-style-name="Standard" style:class="extra"><style:paragraph-properties fo:margin-bottom="0cm"/></style:style><style:style style:name="Internet_20_link" style:display-name="Internet link" style:family="text"><style:text-properties fo:color="#0563c1" style:text-underline-style="solid" style:text-underline-width="auto" style:text-underline-color="font-color"/></style:style><style:style style:name="Visited_20_Internet_20_Link" style:display-name="Visited Internet Link" style:family="text"><style:text-properties fo:color="#954f72" style:text-underline-style="solid" style:text-underline-width="auto" style:text-underline-color="font-color"/></style:style><style:style style:name="Graphics" style:family="graphic"><style:graphic-properties text:anchor-type="as-char" svg:y="0cm" style:wrap="none" style:vertical-pos="top" style:vertical-rel="baseline"/></style:style>${footN || endN ? NOTE_SETTINGS : ""}</office:styles><office:automatic-styles><style:page-layout style:name="pm1"><style:page-layout-properties fo:page-width="${cm(page.width)}" fo:page-height="${cm(page.height)}" style:print-orientation="${page.width > page.height ? "landscape" : "portrait"}" fo:margin-top="${cm(top.edge)}" fo:margin-bottom="${cm(bottom.edge)}" fo:margin-left="${cm(page.left)}" fo:margin-right="${cm(page.right)}"/>${roomXml("header", top)}${roomXml("footer", bottom)}</style:page-layout>${lineStyle}</office:automatic-styles><office:master-styles><style:master-page style:name="Standard" style:page-layout-name="pm1">${lineXml("header")}${lineXml("footer")}</style:master-page></office:master-styles></office:document-styles>`;
  const meta = `<?xml version="1.0" encoding="UTF-8"?>
<office:document-meta ${NS}><office:meta><meta:generator>Tulyra</meta:generator>${o.title ? `<dc:title>${esc(clean(o.title))}</dc:title>` : ""}</office:meta></office:document-meta>`;
  const manifest = `<?xml version="1.0" encoding="UTF-8"?>
<manifest:manifest xmlns:manifest="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0" manifest:version="1.3"><manifest:file-entry manifest:full-path="/" manifest:version="1.3" manifest:media-type="${ODT_MIME}"/><manifest:file-entry manifest:full-path="content.xml" manifest:media-type="text/xml"/><manifest:file-entry manifest:full-path="styles.xml" manifest:media-type="text/xml"/><manifest:file-entry manifest:full-path="meta.xml" manifest:media-type="text/xml"/>${[...pictures.values()]
    .filter((p): p is NonNullable<typeof p> => !!p)
    .map((p) => `<manifest:file-entry manifest:full-path="${p.name}" manifest:media-type="${p.mime}"/>`)
    .join("")}${charts.map((_, i) => `<manifest:file-entry manifest:full-path="Object ${i + 1}/" manifest:version="1.3" manifest:media-type="application/vnd.oasis.opendocument.chart"/><manifest:file-entry manifest:full-path="Object ${i + 1}/content.xml" manifest:media-type="text/xml"/>`).join("")}</manifest:manifest>`;
  const enc = new TextEncoder();
  const mtime = new Date(2020, 0, 1);
  // The mimetype entry must come first and be stored uncompressed.
  const entries: Record<string, [Uint8Array, { mtime: Date; level?: 0 }]> = { mimetype: [enc.encode(ODT_MIME), { mtime, level: 0 }] };
  entries["META-INF/manifest.xml"] = [enc.encode(manifest), { mtime }];
  charts.forEach((chart, i) => (entries[`Object ${i + 1}/content.xml`] = [enc.encode(chart), { mtime }]));
  entries["content.xml"] = [enc.encode(content), { mtime }];
  entries["styles.xml"] = [enc.encode(styles), { mtime }];
  entries["meta.xml"] = [enc.encode(meta), { mtime }];
  for (const [k, v] of Object.entries(files)) entries[k] = [v, { mtime, level: 0 }];
  return zipSync(entries, { level: 6 });
}

/** Image bytes by path from a read document, for the writers. */
export function mediaMap(doc: DocxDocument): Map<string, Uint8Array> {
  const map = new Map<string, Uint8Array>();
  const walk = (bs: Block[]) => {
    for (const b of bs) {
      if (b.type === "table") for (const r of b.rows) for (const c of r.cells) walk(c.blocks);
      else
        for (const r of b.runs)
          if (r.image && !map.has(r.image.path)) {
            const bytes = doc.read(r.image.path);
            if (bytes) map.set(r.image.path, bytes);
          }
    }
  };
  walk(doc.blocks);
  return map;
}
