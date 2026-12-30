/**
 * Read the content of a Word document (DOCX): paragraphs with headings, lists,
 * bold/italic/underline/strike, links, line breaks, tables and images, from
 * word/document.xml with its styles, numbering and relationships. Converts to
 * plain text or clean semantic HTML, and lists the embedded media. Own code.
 * Headers and footers are read as text (running-text.ts), and so are footnotes
 * and endnotes and comments (notes.ts); the text of text boxes follows its paragraph. Deleted tracked changes are dropped and
 * insertions kept, as Word shows them with "No markup".
 */
import { table } from "@/lib/table";
import { append } from "@/lib/lists";
import { wordEquation } from "./equations";
import { spanHtml, tableGrid, tableRows, tidySpan, type FileCell } from "./table-grid";
import { CHART_SIZE, chartUri } from "./chart-own";
import { readXlsxChart, SCHEME, type SheetChart } from "./sheet-charts";
import { chartShelf } from "./sheet-pictures";
import { ownSizes, pictureSize, sizeOfAttrs, type PictureSize } from "./picture-size";
import { ToolError } from "@/lib/validation/errors";
import { extractEntry, listZip, type ZipEntry } from "@/tools/archive/zip-reader";
import { commentRun, noteRun, numberNotes, notesOf, type DocNote } from "./notes";
import { tidyPage, twips, type PageSetup } from "./page-setup";
import { joinLines, lineOf, pageField, rowLine, tidyRunning, type Part, type RunningLine, type RunningText, type TabStop } from "./running-text";
import { hexColor, WORD_HIGHLIGHT } from "./text-color";
import { rFontsFamily } from "./text-font";
import { halfPoints, liftBody, liftBodySize } from "./text-size";
import { elements, escapeHtml, find, findAll, parseXml, type XNode } from "./xml";

export interface Run {
  text: string;
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  strike?: boolean;
  sup?: boolean;
  sub?: boolean;
  href?: string;
  /** Monospace (code) text; set by writers, not read from DOCX. */
  mono?: boolean;
  /** Text colour, six hex digits ("C00000"); none for the automatic colour. */
  color?: string;
  /** Highlight (shading behind the text), six hex digits. */
  highlight?: string;
  /** Size in points, when it isn't the document's own size (DocxDocument.size, or the size chosen when saving). See text-size.ts. */
  size?: number;
  /** Font family, when it isn't the document's own font (DocxDocument.font, or the font chosen when saving). See text-font.ts. */
  font?: string;
  /** Embedded image (path in the package) instead of text, with the size it is shown at when that isn't its own (see picture-size.ts). */
  image?: { path: string; alt: string; width?: number; height?: number; /** A chart with values of its own in place of a file (`path` is empty). */ chart?: SheetChart };
  /** A footnote or endnote whose number stands here, instead of text. See notes.ts. */
  note?: DocNote;
}
export interface Paragraph {
  type: "p";
  /** 1–6 for headings, 0 for body text. */
  heading: number;
  list?: { ordered: boolean; level: number; numId: string };
  align?: "center" | "right" | "justify";
  /** Block quote or preformatted code paragraph; set by writers, not read from DOCX. */
  quote?: boolean;
  code?: boolean;
  /** Starts on a new page: a page break comes before it (never in table cells). */
  pageBreak?: boolean;
  runs: Run[];
}
export interface Table {
  type: "table";
  /** Cells with the columns they take up, and the rows when more than one (`down`); the rows below leave such a cell out, as in HTML. */
  rows: { cells: { blocks: Block[]; span: number; down?: number }[] }[];
  /** Starts on a new page, as a paragraph's pageBreak. */
  pageBreak?: boolean;
}
export type Block = Paragraph | Table;

const FORMAT_KEYS = ["bold", "italic", "underline", "strike", "sup", "sub", "href", "mono", "color", "highlight", "size", "font"] as const;
/** Whether a text run has exactly the given formatting (so new text can join it). */
export function sameFormat(run: Run, f: Omit<Run, "text" | "image" | "note">): boolean {
  return !run.image && !run.note && FORMAT_KEYS.every((k) => (run[k] || undefined) === (f[k] || undefined));
}

/** A DOCX run's colour (w:color) and highlight (w:highlight, or else shading), from its own properties (not tracked changes). */
function runColors(pr: XNode): { color?: string; highlight?: string } {
  const own = (name: string) => elements(pr).find((c) => c.name === name);
  const out: { color?: string; highlight?: string } = {};
  const color = hexColor(own("w:color")?.attrs["w:val"]);
  if (color) out.color = color;
  const named = WORD_HIGHLIGHT[own("w:highlight")?.attrs["w:val"] ?? ""];
  const shd = own("w:shd");
  const shading = shd && shd.attrs["w:val"] !== "nil" ? hexColor(shd.attrs["w:fill"]) : null;
  if (named ?? shading) out.highlight = (named ?? shading)!;
  return out;
}

/** A DOCX run's own size (w:sz, in half points), not a tracked change's. */
function runSize(pr: XNode): { size?: number } {
  const size = halfPoints(elements(pr).find((c) => c.name === "w:sz")?.attrs["w:val"]);
  return size ? { size } : {};
}

/** A DOCX run's own font (w:rFonts, theme fonts resolved), not a tracked change's. */
function runFont(pr: XNode, theme: { major?: string; minor?: string }): { font?: string } {
  const font = rFontsFamily(elements(pr).find((c) => c.name === "w:rFonts")?.attrs, theme);
  return font ? { font } : {};
}

export interface DocxMedia {
  path: string;
  name: string;
  size: number;
  mime: string;
}

export interface DocxDocument {
  title: string;
  blocks: Block[];
  media: DocxMedia[];
  /** Read a package part (e.g. an image) by path. */
  read: (path: string) => Uint8Array | null;
  /** Pictures a reader found but could not include (unsupported formats). */
  skippedImages?: number;
  /** The size most of the text has, in points, when the reader found one; runs in it carry no size. */
  size?: number;
  /** The font most of the text has, when the reader found one; runs in it carry no font. */
  font?: string;
  /** The paper and margins, when the file gives them (its first section's). */
  page?: PageSetup;
  /** The header and footer as text, when the file has any (its first section's). */
  running?: RunningText;
}

const MIME: Record<string, string> = table({ png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", bmp: "image/bmp", tif: "image/tiff", tiff: "image/tiff", svg: "image/svg+xml", webp: "image/webp", emf: "image/emf", wmf: "image/wmf", wdp: "image/vnd.ms-photo" });
export const mimeOf = (path: string) => MIME[path.split(".").pop()!.toLowerCase()] ?? "application/octet-stream";

const utf8 = new TextDecoder();
/** A page break inside a paragraph while it is read (form feed: XML text can't hold it). */
const PAGE_MARK = "\f";
const on = (n: XNode | undefined) => !!n && !["0", "false", "off", "none"].includes(n.attrs["w:val"] ?? "");

/** Whether properties say that a row or a paragraph's mark was deleted, or moved away, with changes tracked. */
const isDeleted = (pr: XNode | undefined): boolean => !!pr && elements(pr).some((x) => x.name === "w:del" || x.name === "w:moveFrom");

/** The rows of a table, or the cells of a row, those in content controls included. */
const partsOf = (n: XNode, name: string): XNode[] =>
  elements(n).flatMap((c) => (c.name === name ? [c] : c.name === "w:sdt" || c.name === "w:sdtContent" || c.name === "w:customXml" || c.name === "w:ins" || c.name === "w:moveTo" ? partsOf(c, name) : []));

/** The contents of the text boxes in a drawing, in order. Word saves a box twice, for newer and older programs: the first is taken. */
function textBoxes(drawing: XNode, out: XNode[] = []): XNode[] {
  // The version for older programs comes last, and is only looked at when the others hold no box.
  const before = out.length;
  for (const c of elements(drawing)) {
    if (c.name === "w:txbxContent") out.push(c);
    else if (c.name !== "mc:Fallback" || out.length === before) textBoxes(c, out);
  }
  return out;
}

/** A drawing without what its text boxes hold, so that a picture in a box isn't taken for the drawing's own. */
const withoutBoxes = (n: XNode): XNode => ({ ...n, children: n.children.filter((c) => typeof c === "string" || c.name !== "w:txbxContent").map((c) => (typeof c === "string" ? c : withoutBoxes(c))) });

/** A colour of the document's theme, or nothing. */
function themeColor(theme: XNode | null, name: string): string {
  const of = theme && find(theme, `a:${name}`);
  const hex = of ? (find(of, "a:srgbClr")?.attrs.val ?? find(of, "a:sysClr")?.attrs.lastClr ?? "") : "";
  return /^[0-9a-f]{6}$/i.test(hex) ? hex.toUpperCase() : "";
}

/** The size a drawing shows its one picture at; undefined in groups and for shapes filled with a picture. */
function shownSize(drawing: XNode, own: PictureSize | null): PictureSize | undefined {
  if (["wpg:wgp", "wpc:wpc", "wps:wsp", "v:group"].some((name) => find(drawing, name))) return undefined;
  const extent = find(drawing, "wp:extent");
  if (extent) {
    // Cropped pictures are shown whole here, at the scale they had.
    const crop = find(drawing, "a:srcRect")?.attrs ?? {};
    const left = (a: string, b: string) => Math.max(0.05, 1 - ((Number(crop[a]) || 0) + (Number(crop[b]) || 0)) / 100_000);
    return pictureSize(Number(extent.attrs.cx) / 9525 / left("l", "r"), Number(extent.attrs.cy) / 9525 / left("t", "b"), own);
  }
  const shape = find(drawing, "v:shape") ?? find(drawing, "v:rect");
  const image = find(drawing, "v:imagedata")?.attrs ?? {};
  return shape && !Object.keys(image).some((k) => k.startsWith("crop")) ? sizeOfAttrs({ style: shape.attrs.style }, own) : undefined;
}

/** Resolve a relationship target relative to the part's folder. */
function resolve(base: string, target: string) {
  if (target.startsWith("/")) return target.slice(1);
  const parts = base.split("/").slice(0, -1);
  for (const seg of target.split("/")) {
    if (seg === "..") parts.pop();
    else if (seg && seg !== ".") parts.push(seg);
  }
  return parts.join("/");
}

export function readDocx(data: Uint8Array): DocxDocument {
  let entries: ZipEntry[];
  try {
    entries = listZip(data, { maxEntries: 20_000 }).entries;
  } catch {
    throw new ToolError("wrong_format");
  }
  const byName = new Map(entries.map((e) => [e.path.toLowerCase(), e]));
  const read = (path: string) => {
    const e = byName.get(path.toLowerCase());
    if (!e || e.dir) return null;
    if (e.encrypted) throw new ToolError("encrypted");
    return extractEntry(data, e);
  };
  const xml = (path: string) => {
    const b = read(path);
    return b ? parseXml(utf8.decode(b)) : null;
  };
  // The main part is named in the package relationships; usually word/document.xml.
  const pkgRels = xml("_rels/.rels");
  const mainRel = pkgRels && find(pkgRels, "Relationships") ? elements(find(pkgRels, "Relationships")!).find((r) => (r.attrs.Type ?? "").endsWith("/officeDocument")) : undefined;
  const main = mainRel ? resolve("", mainRel.attrs.Target ?? "") : "word/document.xml";
  const doc = xml(main);
  const body = doc && find(doc, "w:body");
  if (!body) throw new ToolError("wrong_format");

  const relsXml = xml(resolve(main, `_rels/${main.split("/").pop()}.rels`));
  const rels = new Map<string, { target: string; external: boolean; type?: string }>();
  for (const r of relsXml ? elements(find(relsXml, "Relationships") ?? relsXml) : []) rels.set(r.attrs.Id ?? "", { target: r.attrs.Target ?? "", external: r.attrs.TargetMode === "External", type: r.attrs.Type });

  // Styles: which paragraph styles are headings (by name or outline level), following basedOn, and
  // the text size of each paragraph style, of the default one and of the document (10 points when
  // none is given, as in Word).
  const headingOf = new Map<string, number>();
  const sizeOf = new Map<string, number | undefined>();
  const fontOf = new Map<string, string | undefined>();
  const breaksBefore = new Set<string>();
  // Styles whose text is hidden ("Hidden" in Word's font settings).
  const hiddenStyles = new Set<string>();
  let defaultStyle: string | undefined;
  let defaultSize = 10;
  let defaultFont: string | undefined;
  // The theme's fonts, which styles and runs may name instead of a font (Word's own defaults do).
  const themeRel = relsXml ? elements(find(relsXml, "Relationships") ?? relsXml).find((r) => (r.attrs.Type ?? "").endsWith("/theme")) : undefined;
  const themeXml = themeRel ? xml(resolve(main, themeRel.attrs.Target ?? "")) : null;
  const themeFont = (kind: string) => {
    const f = themeXml && find(themeXml, kind);
    return (f && find(f, "a:latin")?.attrs.typeface) || undefined;
  };
  const theme = { major: themeFont("a:majorFont"), minor: themeFont("a:minorFont") };
  const stylesXml = xml(resolve(main, "styles.xml"));
  const styles = new Map<string, XNode>();
  if (stylesXml) {
    const root = find(stylesXml, "w:styles") ?? stylesXml;
    for (const s of elements(root)) {
      if (s.name !== "w:style") continue;
      styles.set(s.attrs["w:styleId"] ?? "", s);
      if (s.attrs["w:type"] === "paragraph" && ["1", "true", "on"].includes(s.attrs["w:default"] ?? "")) defaultStyle ??= s.attrs["w:styleId"];
    }
    const defaults = find(root, "w:rPrDefault");
    defaultSize = halfPoints((defaults && find(defaults, "w:sz"))?.attrs["w:val"]) ?? defaultSize;
    defaultFont = rFontsFamily((defaults && find(defaults, "w:rFonts"))?.attrs, theme);
    const styleFont = (id: string, seen = 0): string | undefined => {
      const s = styles.get(id);
      if (!s || seen > 10) return undefined;
      const rPr = elements(s).find((c) => c.name === "w:rPr");
      const own = rPr && rFontsFamily(elements(rPr).find((c) => c.name === "w:rFonts")?.attrs, theme);
      if (own) return own;
      const based = find(s, "w:basedOn")?.attrs["w:val"];
      return based ? styleFont(based, seen + 1) : undefined;
    };
    const styleSize = (id: string, seen = 0): number | undefined => {
      const s = styles.get(id);
      if (!s || seen > 10) return undefined;
      const rPr = elements(s).find((c) => c.name === "w:rPr");
      const own = rPr && halfPoints(elements(rPr).find((c) => c.name === "w:sz")?.attrs["w:val"]);
      if (own) return own;
      const based = find(s, "w:basedOn")?.attrs["w:val"];
      return based ? styleSize(based, seen + 1) : undefined;
    };
    for (const id of styles.keys()) {
      sizeOf.set(id, styleSize(id));
      fontOf.set(id, styleFont(id));
    }
    const level = (id: string, seen = 0): number => {
      const s = styles.get(id);
      if (!s || seen > 10) return 0;
      const name = (find(s, "w:name")?.attrs["w:val"] ?? "").toLowerCase();
      const m = /^heading\s*([1-9])$/.exec(name);
      if (m) return Math.min(6, Number(m[1]));
      if (name === "title") return 1;
      const ol = find(s, "w:outlineLvl")?.attrs["w:val"];
      if (ol !== undefined && Number(ol) < 9) return Math.min(6, Number(ol) + 1);
      const based = find(s, "w:basedOn")?.attrs["w:val"];
      return based ? level(based, seen + 1) : 0;
    };
    for (const id of styles.keys()) headingOf.set(id, level(id));
    // Styles that start every paragraph in them on a new page ("Page break before").
    const breakBefore = (id: string, seen = 0): boolean | undefined => {
      const s = styles.get(id);
      if (!s || seen > 10) return undefined;
      const pPr = elements(s).find((c) => c.name === "w:pPr");
      const own = pPr && elements(pPr).find((c) => c.name === "w:pageBreakBefore");
      if (own) return on(own);
      const based = find(s, "w:basedOn")?.attrs["w:val"];
      return based ? breakBefore(based, seen + 1) : undefined;
    };
    for (const id of styles.keys()) if (breakBefore(id)) breaksBefore.add(id);
    const styleHides = (id: string, seen = 0): boolean => {
      const s = styles.get(id);
      if (!s || seen > 10) return false;
      const rPr = elements(s).find((c) => c.name === "w:rPr");
      const own = rPr && elements(rPr).find((c) => c.name === "w:vanish");
      if (own) return on(own);
      const based = find(s, "w:basedOn")?.attrs["w:val"];
      return based ? styleHides(based, seen + 1) : false;
    };
    for (const id of styles.keys()) if (styleHides(id)) hiddenStyles.add(id);
  }

  // Numbering: numId → abstract list → format per level.
  const numFormat = new Map<string, string[]>();
  const numXml = xml(resolve(main, "numbering.xml"));
  if (numXml) {
    const root = find(numXml, "w:numbering") ?? numXml;
    const abstract = new Map<string, string[]>();
    for (const a of elements(root)) {
      if (a.name !== "w:abstractNum") continue;
      const fmts: string[] = [];
      for (const l of elements(a)) if (l.name === "w:lvl") fmts[Number(l.attrs["w:ilvl"] ?? 0)] = find(l, "w:numFmt")?.attrs["w:val"] ?? "bullet";
      abstract.set(a.attrs["w:abstractNumId"] ?? "", fmts);
    }
    for (const nm of elements(root)) if (nm.name === "w:num") numFormat.set(nm.attrs["w:numId"] ?? "", abstract.get(find(nm, "w:abstractNumId")?.attrs["w:val"] ?? "") ?? []);
  }

  // Footnotes and endnotes by their ids (separators, which have a type of their own, left out).
  const footnotes = new Map<string, string>();
  const endnotes = new Map<string, string>();
  const comments = new Map<string, Run>();
  const ownSize = ownSizes(read);
  const chartAt = chartShelf(
    read,
    (path) => byName.get(path.toLowerCase())?.size ?? 0,
    (bytes) => readXlsxChart(parseXml(utf8.decode(bytes)), { sheets: new Set(), theme: SCHEME.map((name) => themeColor(themeXml, name)) }),
  );
  const chartOf = (id: string | undefined) => {
    const rel = id ? rels.get(id) : undefined;
    return rel && !rel.external ? chartAt(resolve(main, rel.target)) : null;
  };
  // The text boxes met in the paragraph being read: their text follows it.
  let boxed: XNode[] = [];
  // Whether the style of the paragraph being read hides its text.
  let hiddenPara = false;
  /** Whether a run is hidden: by its own setting, or by one of its two styles (both together show it, as in Word). */
  const isHidden = (pr: XNode | undefined): boolean => {
    const own = pr && elements(pr).find((x) => x.name === "w:vanish");
    if (own) return on(own);
    const styled = pr && elements(pr).find((x) => x.name === "w:rStyle")?.attrs["w:val"];
    return hiddenPara !== (!!styled && hiddenStyles.has(styled));
  };
  const runsOf = (node: XNode, out: Run[], href?: string) => {
    for (const c of elements(node)) {
      switch (c.name) {
        case "w:r": {
          const pr = elements(c).find((x) => x.name === "w:rPr");
          if (isHidden(pr)) break;
          const fmt = pr
            ? { bold: on(find(pr, "w:b")), italic: on(find(pr, "w:i")), underline: !!find(pr, "w:u") && find(pr, "w:u")!.attrs["w:val"] !== "none", strike: on(find(pr, "w:strike")) || on(find(pr, "w:dstrike")), sup: find(pr, "w:vertAlign")?.attrs["w:val"] === "superscript", sub: find(pr, "w:vertAlign")?.attrs["w:val"] === "subscript", ...runColors(pr), ...runSize(pr), ...runFont(pr, theme) }
            : {};
          for (let r of elements(c)) {
            if (r.name === "w:footnoteReference" || r.name === "w:endnoteReference") {
              const end = r.name === "w:endnoteReference";
              const note = noteRun((end ? endnotes : footnotes).get(r.attrs["w:id"] ?? "") ?? "", end);
              if (!note) continue;
              out.push(note);
              // A mark of the writer's own follows in the same run: notes are numbered here instead.
              if (["1", "true", "on"].includes(r.attrs["w:customMarkFollows"] ?? "")) break;
              continue;
            }
            if (r.name === "w:commentReference") {
              const comment = comments.get(r.attrs["w:id"] ?? "");
              if (comment) out.push({ ...comment });
              continue;
            }
            let text = "";
            if (r.name === "w:t") text = r.children.filter((x) => typeof x === "string").join("");
            else if (r.name === "w:tab" || r.name === "w:ptab") text = "\t";
            else if (r.name === "w:br" || r.name === "w:cr") text = r.attrs["w:type"] === "page" ? PAGE_MARK : "\n";
            else if (r.name === "w:noBreakHyphen") text = "‑";
            else if (r.name === "w:softHyphen") text = "\u00ad";
            else if (r.name === "w:sym") text = String.fromCharCode(parseInt(r.attrs["w:char"] ?? "20", 16) & 0xfff);
            else if (r.name === "w:drawing" || r.name === "w:pict" || r.name === "mc:AlternateContent") {
              const texts = textBoxes(r);
              if (texts.length) {
                boxed.push(...texts);
                r = withoutBoxes(r);
              }
              const chart = chartOf(find(r, "c:chart")?.attrs["r:id"]);
              if (chart) {
                const about = find(r, "wp:docPr")?.attrs;
                const extent = find(r, "wp:extent")?.attrs;
                out.push({ text: "", image: { path: "", alt: about?.descr ?? about?.title ?? "", ...(pictureSize(Number(extent?.cx) / 9525, Number(extent?.cy) / 9525, null) ?? CHART_SIZE), chart } });
                continue;
              }
              const blip = find(r, "a:blip");
              const id = blip?.attrs["r:embed"] ?? find(r, "v:imagedata")?.attrs["r:id"];
              const rel = id ? rels.get(id) : undefined;
              if (rel && !rel.external) {
                const path = resolve(main, rel.target);
                out.push({ text: "", image: { path, alt: find(r, "wp:docPr")?.attrs.descr ?? find(r, "wp:docPr")?.attrs.title ?? "", ...shownSize(r, ownSize(path)) } });
              }
              continue;
            }
            if (text) out.push({ text, ...fmt, href });
          }
          break;
        }
        case "w:hyperlink": {
          const rel = c.attrs["r:id"] ? rels.get(c.attrs["r:id"]) : undefined;
          const link = rel?.external && /^(https?:|mailto:)/i.test(rel.target) ? rel.target : undefined;
          runsOf(c, out, link ?? href);
          break;
        }
        case "w:ins":
        case "w:moveTo":
        case "w:smartTag":
        case "w:fldSimple":
        case "w:customXml":
        case "w:dir":
        case "w:bdo":
          runsOf(c, out, href);
          break;
        case "m:oMath":
        case "m:oMathPara":
          for (const r of wordEquation(c)) out.push(href ? { ...r, href } : r);
          break;
        case "w:sdt":
          runsOf(find(c, "w:sdtContent") ?? c, out, href);
          break;
        default:
      }
    }
    return out;
  };

  for (const [kind, notes] of [["footnote", footnotes], ["endnote", endnotes]] as const) {
    const rel = [...rels.values()].find((r) => !r.external && r.type?.endsWith(`/${kind}s`));
    const doc = xml(rel ? resolve(main, rel.target) : resolve(main, `${kind}s.xml`));
    const read = new Map<string, string>();
    for (const n of doc ? elements(find(doc, `w:${kind}s`) ?? doc) : []) {
      if (n.name !== `w:${kind}` || (n.attrs["w:type"] ?? "normal") !== "normal") continue;
      read.set(n.attrs["w:id"] ?? "", findAll(n, "w:p").map((p) => runsOf(p, []).map((r) => (r.text === PAGE_MARK ? "\n" : r.text)).join("")).join("\n"));
    }
    // Set once all are read, so a note that refers to a note can't hold one.
    for (const [id, text] of read) notes.set(id, text);
  }

  {
    const rel = [...rels.values()].find((r) => !r.external && r.type?.endsWith("/comments"));
    const doc = xml(rel ? resolve(main, rel.target) : resolve(main, "comments.xml"));
    const read = new Map<string, Run>();
    for (const c of doc ? elements(find(doc, "w:comments") ?? doc) : []) {
      if (c.name !== "w:comment") continue;
      const run = commentRun(findAll(c, "w:p").map((p) => runsOf(p, []).map((r) => (r.text === PAGE_MARK ? "\n" : r.text)).join("")).join("\n"), c.attrs["w:author"], c.attrs["w:date"]);
      if (run) read.set(c.attrs["w:id"] ?? "", run);
    }
    for (const [id, run] of read) comments.set(id, run);
  }

  const paragraph = (p: XNode): Paragraph => {
    const pr = elements(p).find((x) => x.name === "w:pPr");
    const style = pr && find(pr, "w:pStyle")?.attrs["w:val"];
    let heading = style ? (headingOf.get(style) ?? 0) : 0;
    const ol = pr && find(pr, "w:outlineLvl")?.attrs["w:val"];
    if (!heading && ol !== undefined && Number(ol) < 9) heading = Math.min(6, Number(ol) + 1);
    const numPr = pr && find(pr, "w:numPr");
    const numId = numPr && find(numPr, "w:numId")?.attrs["w:val"];
    let list: Paragraph["list"];
    if (numId && numId !== "0" && !heading) {
      const level = Number(find(numPr!, "w:ilvl")?.attrs["w:val"] ?? 0);
      const fmt = numFormat.get(numId)?.[level] ?? "bullet";
      if (fmt !== "none") list = { ordered: fmt !== "bullet", level: Math.min(8, level), numId };
    }
    const jc = pr && find(pr, "w:jc")?.attrs["w:val"];
    const align = jc === "center" ? "center" : jc === "right" || jc === "end" ? "right" : jc === "both" || jc === "distribute" ? "justify" : undefined;
    hiddenPara = hiddenStyles.has(style ?? defaultStyle ?? "");
    const runs = runsOf(p, []);
    hiddenPara = false;
    // Text without a size or font of its own has its paragraph style's (headings keep their heading style's).
    if (!heading) {
      const size = (style ? sizeOf.get(style) : undefined) ?? (defaultStyle ? sizeOf.get(defaultStyle) : undefined) ?? defaultSize;
      const font = (style ? fontOf.get(style) : undefined) ?? (defaultStyle ? fontOf.get(defaultStyle) : undefined) ?? defaultFont;
      for (const r of runs) {
        if (r.image || r.note) continue;
        if (r.size === undefined) r.size = size;
        if (r.font === undefined && font) r.font = font;
      }
    }
    return { type: "p", heading, list, align, runs };
  };

  // Sections: the paragraph that ends one, and whether the next starts on a new page (its own
  // sectPr's type, the next one in the document; a new page when it gives none, as in Word).
  const sectionEnds: XNode[] = [];
  (function sections(n: XNode) {
    for (const c of elements(n)) {
      if (c.name === "w:p") {
        const pPr = elements(c).find((x) => x.name === "w:pPr");
        if (pPr && elements(pPr).some((x) => x.name === "w:sectPr")) sectionEnds.push(c);
      } else if (c.name === "w:sdt" || c.name === "w:sdtContent" || c.name === "w:customXml" || c.name === "w:ins") sections(c);
    }
  })(body);
  const sectPrs = [...sectionEnds.map((p) => elements(elements(p).find((x) => x.name === "w:pPr")!).find((x) => x.name === "w:sectPr")!), ...elements(body).filter((x) => x.name === "w:sectPr")];
  const newPageAfter = new Set<XNode>();
  sectionEnds.forEach((p, k) => {
    const next = sectPrs[k + 1];
    const type = next ? (elements(next).find((x) => x.name === "w:type")?.attrs["w:val"] ?? "nextPage") : "continuous";
    if (type === "nextPage" || type === "oddPage" || type === "evenPage") newPageAfter.add(p);
  });

  // Page breaks: a block after one starts a new page. Breaks in table cells are left out, and so is
  // "page break before" on the first paragraph (Word starts no empty page for it).
  let pending = false;
  let started = false;
  const place = (out: Block[], b: Block, cell: boolean, breakBefore = false) => {
    if (!cell) {
      if (pending || breakBefore) b.pageBreak = true;
      pending = false;
      started = true;
    }
    out.push(b);
  };
  const placeParagraph = (c: XNode, out: Block[], cell: boolean) => {
    const outer = boxed;
    boxed = [];
    const para = paragraph(c);
    const texts = boxed.flatMap((b) => {
      const inside = blocksOf(b, [], true);
      return inside.some((x) => x.type === "table" || x.runs.some((r) => r.image || r.note || r.text.trim())) ? inside : [];
    });
    boxed = outer;
    const pr = elements(c).find((x) => x.name === "w:pPr");
    const own = pr && elements(pr).find((x) => x.name === "w:pageBreakBefore");
    // A paragraph with nothing to show whose mark is hidden or deleted as well isn't there; one that ends a section stays.
    const mark = pr && elements(pr).find((x) => x.name === "w:rPr");
    if (!para.runs.length && !texts.length && !newPageAfter.has(c)) {
      hiddenPara = hiddenStyles.has((pr && find(pr, "w:pStyle")?.attrs["w:val"]) || defaultStyle || "");
      const gone = isDeleted(mark) || isHidden(mark);
      hiddenPara = false;
      if (gone) return;
    }
    const style = pr && find(pr, "w:pStyle")?.attrs["w:val"];
    const before = started && (own ? on(own) : !!style && breaksBefore.has(style));
    const marks = para.runs.filter((r) => r.text === PAGE_MARK).length;
    if (!marks || cell) {
      para.runs = para.runs.filter((r) => r.text !== PAGE_MARK);
      // A paragraph that only holds text boxes gives way to their text.
      const alone = texts.length > 0 && !para.list && !para.runs.some((r) => r.image || r.note || r.text.trim());
      if (!alone) place(out, para, cell, before);
      texts.forEach((b, k) => place(out, b, cell, alone && k === 0 && before));
    } else {
      // Text before the first break stays; each later part starts a new page. An empty part between
      // two breaks is an empty page; a break at the end starts the page of the next block.
      const parts: Run[][] = [[]];
      for (const r of para.runs) {
        if (r.text === PAGE_MARK) parts.push([]);
        else parts[parts.length - 1]!.push(r);
      }
      parts.forEach((runs, k) => {
        const q: Paragraph = { ...para, runs };
        if (k === 0) {
          if (runs.length) place(out, q, cell, before);
          else if (before) pending = true;
          // Boxes before the first break stay on its page, as on a cover.
          for (const b of texts) place(out, b, cell);
        } else if (runs.length || k < parts.length - 1) place(out, q, cell, true);
        else pending = true;
      });
    }
    if (!cell && newPageAfter.has(c)) pending = true;
  };

  const blocksOf = (node: XNode, out: Block[] = [], cell = false): Block[] => {
    for (const c of elements(node)) {
      if (c.name === "w:p") placeParagraph(c, out, cell);
      else if (c.name === "w:tbl") {
        const rows = partsOf(c, "w:tr").filter((tr) => !isDeleted(elements(tr).find((x) => x.name === "w:trPr"))).map((tr) =>
          partsOf(tr, "w:tc").map((tc): FileCell => {
            const pr = elements(tc).find((x) => x.name === "w:tcPr");
            const of = (name: string) => (pr ? elements(pr).find((x) => x.name === name) : undefined);
            const merge = of("w:vMerge");
            return { blocks: blocksOf(tc, [], true), span: tidySpan(of("w:gridSpan")?.attrs["w:val"]), below: !!merge && merge.attrs["w:val"] !== "restart" };
          }),
        );
        place(out, { type: "table", rows: tableRows(rows) }, cell);
      } else if (c.name === "w:sdt") blocksOf(find(c, "w:sdtContent") ?? c, out, cell);
      else if (c.name === "w:customXml" || c.name === "w:ins") blocksOf(c, out, cell);
    }
    return out;
  };

  const coreXml = xml("docProps/core.xml");
  const title = coreXml ? (find(coreXml, "dc:title")?.children.join("") ?? "").trim() : "";
  const media = entries
    .filter((e) => !e.dir && /^word\/media\//i.test(e.path))
    .map((e) => ({ path: e.path, name: e.path.split("/").pop()!, size: e.size, mime: mimeOf(e.path) }));
  const blocks = blocksOf(body);
  // A break with nothing after it starts an empty last page.
  if (pending) blocks.push({ type: "p", heading: 0, runs: [], pageBreak: true });
  const size = liftBodySize(blocks);
  const font = liftBody(blocks, "font");
  // The first section's paper and margins (a landscape page given portrait sizes is turned).
  const first = sectPrs[0];
  const pgSz = first && elements(first).find((x) => x.name === "w:pgSz");
  const pgMar = first && elements(first).find((x) => x.name === "w:pgMar");
  let [w, h] = [twips(pgSz?.attrs["w:w"]), twips(pgSz?.attrs["w:h"])];
  if (pgSz?.attrs["w:orient"] === "landscape" && w !== undefined && h !== undefined && w < h) [w, h] = [h, w];
  const page = tidyPage({ width: w, height: h, top: twips(pgMar?.attrs["w:top"]), right: twips(pgMar?.attrs["w:right"]), bottom: twips(pgMar?.attrs["w:bottom"]), left: twips(pgMar?.attrs["w:left"]) });
  const running = first ? docxRunning(first, styles, (id) => (id && rels.get(id) && !rels.get(id)!.external ? xml(resolve(main, rels.get(id)!.target)) : null)) : undefined;
  return { title, blocks, media, read, ...(size ? { size } : {}), ...(font ? { font } : {}), ...(page ? { page } : {}), ...(running ? { running } : {}) };
}

/** A section's header and footer (those of ordinary pages) as text; page numbers are found by their fields. */
function docxRunning(sect: XNode, styles: Map<string, XNode>, part: (relId: string | undefined) => XNode | null): RunningText | undefined {
  // Tab stops by position; a "clear" takes out the style's.
  const addStops = (pPr: XNode | undefined, stops: Map<number, Part>) => {
    const tabs = pPr && elements(pPr).find((x) => x.name === "w:tabs");
    for (const t of tabs ? elements(tabs) : []) {
      const at = Number(t.attrs["w:pos"]);
      const v = t.attrs["w:val"];
      if (v === "clear") stops.delete(at);
      else if (v !== "bar") stops.set(at, v === "center" ? "center" : v === "right" || v === "end" ? "right" : "left");
    }
  };
  /** What a paragraph's style gives, its base styles' first. */
  const fromStyle = (id: string | undefined, stops: Map<number, Part>, seen = 0): string | undefined => {
    const s = id ? styles.get(id) : undefined;
    if (!s || seen > 10) return undefined;
    const base = fromStyle(find(s, "w:basedOn")?.attrs["w:val"], stops, seen + 1);
    const pPr = elements(s).find((x) => x.name === "w:pPr");
    addStops(pPr, stops);
    return (pPr && find(pPr, "w:jc")?.attrs["w:val"]) ?? base;
  };
  const textOf = (p: XNode): string => {
    let out = "";
    // Fields being read: their code, then their result, which a page number's stands in for.
    const fields: { instr: string; result: boolean; hide: boolean }[] = [];
    const hidden = () => fields.some((f) => !f.result || f.hide);
    const walk = (n: XNode) => {
      for (const c of elements(n)) {
        if (c.name === "w:r") {
          const pr = find(c, "w:rPr");
          if (pr && on(find(pr, "w:vanish"))) continue;
          for (const r of elements(c)) {
            const f = fields[fields.length - 1];
            if (r.name === "w:fldChar") {
              const type = r.attrs["w:fldCharType"];
              if (type === "begin") fields.push({ instr: "", result: false, hide: false });
              else if (f && (type === "separate" || type === "end")) {
                if (!f.result) {
                  const token = pageField(f.instr);
                  f.result = true;
                  if (token) {
                    if (!hidden()) out += token;
                    f.hide = true;
                  }
                }
                if (type === "end") fields.pop();
              }
            } else if (r.name === "w:instrText") {
              if (f && !f.result) f.instr += r.children.filter((x) => typeof x === "string").join("");
            } else if (hidden()) continue;
            else if (r.name === "w:t") out += r.children.filter((x) => typeof x === "string").join("");
            else if (r.name === "w:tab") out += "\t";
            else if (r.name === "w:ptab") out += `\u0001${(r.attrs["w:alignment"] ?? "left")[0]}`;
            else if (r.name === "w:br" || r.name === "w:cr") out += " ";
            else if (r.name === "w:noBreakHyphen") out += "‑";
            else if (r.name === "w:pgNum") out += "{page}";
          }
        } else if (c.name === "w:fldSimple") {
          const token = pageField(c.attrs["w:instr"] ?? "");
          if (!token) walk(c);
          else if (!hidden()) out += token;
        } else if (c.name === "w:sdt") walk(find(c, "w:sdtContent") ?? c);
        else if (c.name === "w:hyperlink" || c.name === "w:ins" || c.name === "w:moveTo" || c.name === "w:smartTag" || c.name === "w:customXml") walk(c);
      }
    };
    walk(p);
    return out;
  };
  const linesOf = (node: XNode): RunningLine => {
    const lines: RunningLine[] = [];
    for (const c of elements(node)) {
      if (c.name === "w:p") {
        const pPr = elements(c).find((x) => x.name === "w:pPr");
        const stops = new Map<number, Part>();
        const styled = fromStyle(pPr && find(pPr, "w:pStyle")?.attrs["w:val"], stops);
        addStops(pPr, stops);
        const jc = (pPr && elements(pPr).find((x) => x.name === "w:jc")?.attrs["w:val"]) ?? styled;
        lines.push(lineOf([{ text: textOf(c), align: jc === "end" ? "right" : jc, stops: [...stops].map(([at, kind]): TabStop => ({ at, kind })) }]));
      } else if (c.name === "w:tbl") {
        for (const tr of elements(c)) if (tr.name === "w:tr") lines.push(rowLine(elements(tr).filter((x) => x.name === "w:tc").map(linesOf)));
      } else if (c.name === "w:sdt") lines.push(linesOf(find(c, "w:sdtContent") ?? c));
      else if (c.name === "w:customXml" || c.name === "w:ins") lines.push(linesOf(c));
    }
    return joinLines(lines);
  };
  const own = elements(sect);
  const line = (kind: "header" | "footer") => {
    const ref = own.find((x) => x.name === `w:${kind}Reference` && (x.attrs["w:type"] ?? "default") === "default");
    const doc = part(ref?.attrs["r:id"]);
    const root = doc && find(doc, kind === "header" ? "w:hdr" : "w:ftr");
    return root ? linesOf(root) : undefined;
  };
  return tidyRunning({ header: line("header"), footer: line("footer"), skipFirst: on(own.find((x) => x.name === "w:titlePg")) });
}

/* ---------- plain text ---------- */

const runText = (runs: Run[]) => runs.map((r) => r.text).join("");

export interface TextOptions {
  /** "• " and "1. " in front of list items. */
  listMarkers: boolean;
  /** Footnotes and endnotes as [1] in the text, with their texts at the end; left out without it. */
  notes?: boolean;
}

export function docxToText(doc: DocxDocument, o: TextOptions = { listMarkers: true }): string {
  const lines: string[] = [];
  const notes = o.notes ? numberNotes(notesOf(doc.blocks).filter((n) => !n.comment)) : [];
  let note = 0;
  const runText = (runs: Run[]) => runs.map((r) => (r.note && !r.note.comment && notes.length ? `[${notes[note++]!.label}]` : r.text)).join("");
  const counters = new Map<string, number[]>();
  const walk = (blocks: Block[], inTable = false) => {
    for (const b of blocks) {
      if (b.type === "p") {
        let prefix = "";
        if (b.list && o.listMarkers) {
          const c = counters.get(b.list.numId) ?? [];
          c[b.list.level] = (c[b.list.level] ?? 0) + 1;
          c.length = b.list.level + 1;
          counters.set(b.list.numId, c);
          prefix = "  ".repeat(b.list.level) + (b.list.ordered ? `${c[b.list.level]}. ` : "• ");
        }
        lines.push(prefix + runText(b.runs));
      } else {
        for (const row of tableGrid(b.rows).rows) lines.push(row.filter((s) => s.cell).map(({ cell, below }) => (below ? [] : cell!.blocks).map((x) => (x.type === "p" ? runText(x.runs) : "")).join(" ").replace(/[\t\n]+/g, " ").trim()).join("\t"));
        if (!inTable) lines.push("");
      }
    }
  };
  walk(doc.blocks);
  if (notes.length) append(lines, ["", ...notes.map((n) => `[${n.label}] ${n.text}`)]);
  return lines.join("\n").replace(/\n{3,}/g, "\n\n").trim() + "\n";
}

/* ---------- HTML ---------- */

export interface HtmlOptions {
  /** Embed images as data URIs (one self-contained file); otherwise they are left out. */
  images: boolean;
  lang?: string;
}

const BROWSER_IMAGES = new Set(["image/png", "image/jpeg", "image/gif", "image/bmp", "image/webp", "image/svg+xml"]);

function base64(b: Uint8Array) {
  let s = "";
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
  return btoa(s);
}

export function docxToHtml(doc: DocxDocument, o: HtmlOptions): string {
  const imageCache = new Map<string, string | null>();
  const imageSrc = (path: string) => {
    if (!imageCache.has(path)) {
      const mime = mimeOf(path);
      // SVG could carry scripts; only raster formats browsers display are embedded.
      const bytes = BROWSER_IMAGES.has(mime) && mime !== "image/svg+xml" ? doc.read(path) : null;
      imageCache.set(path, bytes ? `data:${mime};base64,${base64(bytes)}` : null);
    }
    return imageCache.get(path)!;
  };
  const inline = (runs: Run[]) => {
    let html = "";
    for (const r of runs) {
      if (r.note) continue;
      if (r.image) {
        const { chart, width = CHART_SIZE.width, height = CHART_SIZE.height } = r.image;
        const src = !o.images ? null : chart ? chartUri(chart, width, height, o.lang ?? "en") : imageSrc(r.image.path);
        if (src) html += `<img src="${src}" alt="${escapeHtml(r.image.alt)}"${r.image.width && r.image.height ? ` width="${Math.round(r.image.width)}" height="${Math.round(r.image.height)}"` : ""}>`;
        continue;
      }
      let t = escapeHtml(r.text).replace(/\n/g, "<br>").replace(/\t/g, "&emsp;");
      if (r.sup) t = `<sup>${t}</sup>`;
      if (r.sub) t = `<sub>${t}</sub>`;
      if (r.strike) t = `<s>${t}</s>`;
      if (r.underline && !r.href) t = `<u>${t}</u>`;
      if (r.italic) t = `<em>${t}</em>`;
      if (r.bold) t = `<strong>${t}</strong>`;
      // Sizes are left out: the page is for the web, to be styled there.
      if (r.color || r.highlight) t = `<span style="${[r.color && `color: #${r.color}`, r.highlight && `background-color: #${r.highlight}`].filter(Boolean).join("; ")}">${t}</span>`;
      if (r.href) t = `<a href="${escapeHtml(r.href)}">${t}</a>`;
      html += t;
    }
    // Merge adjacent identical tags left by run boundaries.
    return html.replace(/<\/(strong|em|u|s|sup|sub)><\1>/g, "");
  };
  const out: string[] = [];
  const render = (blocks: Block[]) => {
    // Open lists, innermost last. A deeper item nests inside the current <li>.
    const open: { ordered: boolean; level: number }[] = [];
    // A whole list (with its nested lists) is built on one line.
    const emit = (html: string) => {
      if (open.length) out[out.length - 1] += html;
      else out.push(html);
    };
    const close = () => {
      const o = open[open.length - 1]!;
      out[out.length - 1] += o.ordered ? "</li></ol>" : "</li></ul>";
      open.pop();
    };
    const closeTo = (level: number) => {
      while (open.length && open[open.length - 1]!.level >= level) close();
    };
    for (const b of blocks) {
      if (b.type === "p" && b.list) {
        const { ordered, level } = b.list;
        while (open.length && open[open.length - 1]!.level > level) close();
        const last = open[open.length - 1];
        if (last && last.level === level && last.ordered === ordered) emit("</li><li>");
        else {
          if (last && last.level === level) close();
          emit(ordered ? "<ol><li>" : "<ul><li>");
          open.push({ ordered, level });
        }
        emit(inline(b.runs));
        continue;
      }
      closeTo(0);
      // A block that starts a new page starts one when the page is printed.
      const pageBreak = b.pageBreak ? "break-before:page" : "";
      if (b.type === "p") {
        const content = inline(b.runs);
        const css = [b.align && `text-align:${b.align}`, pageBreak].filter(Boolean).join(";");
        const style = css ? ` style="${css}"` : "";
        if (b.heading) out.push(`<h${b.heading}${style}>${content}</h${b.heading}>`);
        else out.push(content.trim() ? `<p${style}>${content}</p>` : pageBreak ? `<div style="${pageBreak}"></div>` : "");
      } else {
        out.push(pageBreak ? `<table style="${pageBreak}">` : "<table>");
        for (const row of b.rows) {
          out.push("<tr>");
          for (const cell of row.cells) {
            out.push(`<td${spanHtml(cell)}>`);
            render(cell.blocks);
            out.push("</td>");
          }
          out.push("</tr>");
        }
        out.push("</table>");
      }
    }
    closeTo(0);
  };
  render(doc.blocks);
  const firstHeading = doc.blocks.find((b): b is Paragraph => b.type === "p" && b.heading > 0);
  const title = doc.title || (firstHeading ? runText(firstHeading.runs) : "") || "Document";
  return `<!DOCTYPE html>
<html${o.lang ? ` lang="${escapeHtml(o.lang)}"` : ""}>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<style>
body{font-family:system-ui,-apple-system,"Segoe UI",sans-serif;line-height:1.6;max-width:46rem;margin:2rem auto;padding:0 1rem;color:#1f2937}
img{max-width:100%;height:auto}table{border-collapse:collapse;margin:1rem 0}td{border:1px solid #d1d5db;padding:.35rem .6rem;vertical-align:top}td p{margin:0}
</style>
</head>
<body>
${out.filter(Boolean).join("\n")}
</body>
</html>
`;
}

/** Statistics for the page: paragraphs, words, tables and images. */
export function docxStats(doc: DocxDocument) {
  let paragraphs = 0;
  let tables = 0;
  let images = 0;
  let text = "";
  const walk = (blocks: Block[]) => {
    for (const b of blocks) {
      if (b.type === "p") {
        if (b.runs.some((r) => r.text.trim())) paragraphs++;
        images += b.runs.filter((r) => r.image).length;
        text += `${runText(b.runs)} `;
      } else {
        tables++;
        for (const row of b.rows) for (const cell of row.cells) walk(cell.blocks);
      }
    }
  };
  walk(doc.blocks);
  return { paragraphs, tables, images, words: (text.match(/[\p{L}\p{N}]+(?:['’\-][\p{L}\p{N}]+)*/gu) ?? []).length };
}

