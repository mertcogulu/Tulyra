/**
 * Read Word 97–2003 documents (.doc and .dot, MS-DOC) into the document model of the DOCX reader:
 * the main text from the piece table, character and paragraph properties from the formatted disk
 * pages, the style sheet and piece modifiers, headings, lists, tables (nested too), hyperlink
 * fields, and PNG and JPEG pictures, inline or floating. The first section's header and footer
 * (running-text.ts), footnotes and endnotes (notes.ts) are read as text, and so are text boxes, after the paragraph they belong to; comments come with their writers; hidden text and deleted tracked
 * changes are dropped, as Word shows them with "No markup". Own code.
 */
import { tableRows, type FileCell } from "./table-grid";
import { imageInfo } from "./docx-writer";
import { pictureSize } from "./picture-size";
import { ownColor, ownHighlight, WORD_PALETTE } from "./text-color";
import { tidyFont } from "./text-font";
import { halfPoints, liftBody, liftBodySize } from "./text-size";
import { ToolError } from "@/lib/validation/errors";
import { readCfb } from "./cfb";
import { sameFormat, type Block, type DocxDocument, type DocxMedia, type Paragraph, type Run, type Table } from "./docx";
import { commentRun, MAX_DOC_NOTE, noteRun } from "./notes";
import { joinLines, lineOf, pageField, rowLine, tidyRunning, type Part, type RunningLine, type RunningText } from "./running-text";
import { tidyPage, twips, type PageSetup } from "./page-setup";

/** A Word 6 or Word 95 file: the older binary format before Word 97, which this reader doesn't read. */
export class OldWordError extends Error {}

export interface DocDocument extends DocxDocument {
  info: {
    /** Pictures in formats other than PNG and JPEG (metafiles, bitmaps), left out. */
    skippedImages: number;
    /** Word 97 = 193; later versions write higher numbers. */
    nFib: number;
  };
}

const u16 = (b: Uint8Array, i: number) => b[i] | (b[i + 1] << 8);
const u32 = (b: Uint8Array, i: number) => (b[i] | (b[i + 1] << 8) | (b[i + 2] << 16) | (b[i + 3] << 24)) >>> 0;
const i16 = (b: Uint8Array, i: number) => (u16(b, i) << 16) >> 16;
const i32 = (b: Uint8Array, i: number) => u32(b, i) | 0;
function need(b: Uint8Array, end: number) {
  if (end > b.length || end < 0) throw new ToolError("corrupt", { detail: "doc structure out of bounds" });
}

const CP1252 = (() => {
  const bytes = new Uint8Array(256).map((_, i) => i);
  return Array.from(new TextDecoder("windows-1252").decode(bytes));
})();
const utf16 = (b: Uint8Array, at: number, chars: number) => {
  let s = "";
  for (let k = 0; k < chars; k++) s += String.fromCharCode(u16(b, at + k * 2));
  return s;
};

/* ---------- property modifiers (sprms) ---------- */

/** Calls fn for every property modifier in a grpprl, with its operand's position and length. */
function eachSprm(g: Uint8Array, fn: (sprm: number, at: number, len: number) => void) {
  let i = 0;
  while (i + 2 <= g.length) {
    const sprm = u16(g, i);
    i += 2;
    let len: number;
    switch (sprm >> 13) {
      case 0:
      case 1:
        len = 1;
        break;
      case 2:
      case 4:
      case 5:
        len = 2;
        break;
      case 3:
        len = 4;
        break;
      case 7:
        len = 3;
        break;
      default:
        if (i >= g.length) return;
        if (sprm === 0xd608 || sprm === 0xd606) {
          // Table definitions count their size in two bytes, plus one.
          if (i + 2 > g.length) return;
          len = u16(g, i) + 1;
        } else if (sprm === 0xc615 && g[i] === 255) {
          // Tab changes too long for a one-byte size: deleted, then added tab stops.
          let j = i + 1;
          j += 1 + (g[j] ?? 0) * 4;
          j += 1 + (g[j] ?? 0) * 3;
          len = j - i;
        } else len = 1 + g[i];
    }
    if (i + len > g.length) return;
    fn(sprm, i, len);
    i += len;
  }
}

interface CharProps {
  bold: boolean;
  italic: boolean;
  underline: boolean;
  strike: boolean;
  sup: boolean;
  sub: boolean;
  vanish: boolean;
  /** Size in half points, font number, and colours ("" for the automatic one or none); unset where nothing gives them. */
  hps?: number;
  ftc?: number;
  color?: string;
  highlight?: string;
  shade?: string;
}
const FLAGS = ["bold", "italic", "underline", "strike", "sup", "sub", "vanish"] as const;
const PLAIN: CharProps = { bold: false, italic: false, underline: false, strike: false, sup: false, sub: false, vanish: false };
/** A toggle: off, on, as the style, or the opposite of the style. */
const toggle = (op: number, base: boolean) => (op === 0 ? false : op === 1 ? true : op === 0x81 ? !base : base);

/** A COLORREF (red, green, blue, automatic) as hex; "" for the automatic colour. */
const colorRef = (g: Uint8Array, at: number) => (g[at + 3] === 0xff ? "" : [...g.subarray(at, at + 3)].map((v) => v.toString(16).padStart(2, "0")).join("").toUpperCase());
/** The colour behind text with a shading pattern: its fill, or its front colour when the pattern is solid. */
const shading = (front: string, back: string, pattern: number) => (pattern === 1 ? front || "000000" : pattern === 0xffff ? "" : back);

/** Applies character modifiers to `p`, resolving toggles against `base` (the style's values). */
function applyChar(p: CharProps, g: Uint8Array, base: CharProps) {
  eachSprm(g, (sprm, at, len) => {
    const op = g[at];
    if (sprm === 0x0835) p.bold = toggle(op, base.bold);
    else if (sprm === 0x0836) p.italic = toggle(op, base.italic);
    else if (sprm === 0x0837) p.strike = toggle(op, base.strike);
    else if (sprm === 0x2a53) p.strike = op !== 0 || p.strike;
    else if (sprm === 0x083c) p.vanish = toggle(op, base.vanish);
    else if (sprm === 0x2a3e) p.underline = op !== 0;
    else if (sprm === 0x2a48) {
      p.sup = op === 1;
      p.sub = op === 2;
    } else if (sprm === 0x4a43) p.hps = u16(g, at);
    else if (sprm === 0x4a4f) p.ftc = u16(g, at);
    else if (sprm === 0x2a42) p.color = WORD_PALETTE[op - 1] ?? "";
    else if (sprm === 0x6870) p.color = colorRef(g, at);
    else if (sprm === 0x2a0c) p.highlight = WORD_PALETTE[op - 1] ?? "";
    else if (sprm === 0x4866) {
      const shd = u16(g, at);
      p.shade = shading(WORD_PALETTE[(shd & 31) - 1] ?? "", WORD_PALETTE[((shd >> 5) & 31) - 1] ?? "", shd >> 10);
    } else if (sprm === 0xca71 && len >= 11) p.shade = shading(colorRef(g, at + 1), colorRef(g, at + 5), u16(g, at + 9));
  });
}

interface ParaProps {
  jc: number;
  inTable: boolean;
  ttp: boolean;
  /** Table depth when the file states it (Word 2000 and later), else -1. */
  itap: number;
  innerCell: boolean;
  innerTtp: boolean;
  ilvl: number;
  ilfo: number;
  outLvl: number;
  /** "Page break before" (sprmPFPageBreakBefore). */
  pageBreakBefore: boolean;
  /** The row's table definition (on a row's last paragraph): its grpprl and operand position. */
  tdef?: { g: Uint8Array; at: number };
}
const BODY: ParaProps = { jc: 0, inTable: false, ttp: false, itap: -1, innerCell: false, innerTtp: false, ilvl: 0, ilfo: 0, outLvl: 9, pageBreakBefore: false };

function applyPara(p: ParaProps, g: Uint8Array) {
  eachSprm(g, (sprm, at) => {
    switch (sprm) {
      case 0x2403:
      case 0x2461:
        p.jc = g[at];
        break;
      case 0x2416:
        p.inTable = g[at] !== 0;
        break;
      case 0x2417:
        p.ttp = g[at] !== 0;
        break;
      case 0x6649:
        p.itap = i32(g, at);
        break;
      case 0x664a:
        p.itap = Math.max(0, (p.itap < 0 ? (p.inTable ? 1 : 0) : p.itap) + i32(g, at));
        break;
      case 0x244b:
        p.innerCell = g[at] !== 0;
        break;
      case 0x244c:
        p.innerTtp = g[at] !== 0;
        break;
      case 0x260a:
        p.ilvl = g[at];
        break;
      case 0x460b:
        p.ilfo = i16(g, at);
        break;
      case 0x2407:
        p.pageBreakBefore = g[at] !== 0;
        break;
      case 0x2640:
        p.outLvl = g[at];
        break;
      case 0xd608:
        p.tdef = { g, at };
        break;
      default:
    }
  });
}

/* ---------- style sheet ---------- */

interface Style {
  sti: number;
  stk: number;
  base: number;
  name: string;
  papx?: Uint8Array;
  chpx?: Uint8Array;
}

function readStyles(t: Uint8Array, fc: number, lcb: number): Style[] {
  const styles: Style[] = [];
  if (!lcb) return styles;
  const end = Math.min(t.length, fc + lcb);
  need(t, fc + 6);
  const cbStshi = u16(t, fc);
  const cstd = u16(t, fc + 2);
  const cbBase = u16(t, fc + 4);
  let p = fc + 2 + cbStshi;
  for (let k = 0; k < cstd && p + 2 <= end; k++) {
    const cb = u16(t, p);
    p += 2;
    if (cb >= cbBase && cb >= 10 && p + cb <= end) {
      const s = t.subarray(p, p + cb);
      const style: Style = { sti: u16(s, 0) & 0xfff, stk: u16(s, 2) & 0xf, base: u16(s, 2) >> 4, name: "" };
      let q = cbBase;
      if (q + 2 <= s.length) {
        const cch = Math.min(u16(s, q), (s.length - q - 2) >> 1);
        style.name = utf16(s, q + 2, cch);
        q += 2 + cch * 2 + 2;
      }
      const upx = () => {
        if (q & 1) q++;
        if (q + 2 > s.length) return new Uint8Array(0);
        const n = Math.min(u16(s, q), s.length - q - 2);
        const g = s.subarray(q + 2, q + 2 + n);
        q += 2 + n;
        return g;
      };
      if (style.stk === 1) {
        style.papx = upx().subarray(2);
        style.chpx = upx();
      } else if (style.stk === 2) style.chpx = upx();
      else if (style.stk === 3) {
        upx();
        style.papx = upx().subarray(2);
        style.chpx = upx();
      } else if (style.stk === 4) style.papx = upx().subarray(2);
      styles[k] = style;
    }
    p += cb;
  }
  return styles;
}

/** The document's font names by number (SttbfFfn): each entry a length, 39 bytes about the font, and its name. */
function readFonts(t: Uint8Array, fc: number, lcb: number): string[] {
  const names: string[] = [];
  const end = fc + lcb;
  if (lcb < 4 || end > t.length) return names;
  let p = fc + 4;
  for (let k = u16(t, fc); k > 0 && p < end; k--) {
    const next = Math.min(end, p + 1 + t[p]!);
    let name = "";
    for (let q = p + 40; q + 2 <= next && u16(t, q); q += 2) name += String.fromCharCode(u16(t, q));
    names.push(name);
    p = next;
  }
  return names;
}

/* ---------- lists ---------- */

/** Number format (nfc) of a list paragraph: 0x17 is a bullet, 0xff no number, -1 unknown. */
function readLists(t: Uint8Array, lst: [number, number], lfo: [number, number]): (ilfo: number, ilvl: number) => number {
  const levels = new Map<number, number[]>();
  const lsids: number[] = [];
  try {
    if (lst[1] >= 2) {
      const count = i16(t, lst[0]);
      const head: { lsid: number; simple: boolean }[] = [];
      for (let k = 0; k < count; k++) {
        const at = lst[0] + 2 + k * 28;
        need(t, at + 28);
        head.push({ lsid: i32(t, at), simple: (t[at + 26] & 1) === 1 });
      }
      // The levels follow the list headers, nine per list (one for a simple list).
      let p = lst[0] + 2 + count * 28;
      for (const h of head) {
        const nfcs: number[] = [];
        for (let l = 0; l < (h.simple ? 1 : 9); l++) {
          need(t, p + 28);
          nfcs.push(t[p + 4]);
          p += 28 + t[p + 25] + t[p + 24];
          need(t, p + 2);
          p += 2 + u16(t, p) * 2;
        }
        levels.set(h.lsid, nfcs);
      }
    }
    if (lfo[1] >= 4) {
      const count = i32(t, lfo[0]);
      for (let k = 0; k < count; k++) {
        need(t, lfo[0] + 4 + k * 16 + 4);
        lsids.push(i32(t, lfo[0] + 4 + k * 16));
      }
    }
  } catch {
    // Damaged list tables: list paragraphs become plain paragraphs below.
  }
  return (ilfo, ilvl) => {
    const nfcs = levels.get(lsids[ilfo - 1]);
    if (!nfcs) return -1;
    return nfcs[nfcs.length === 1 ? 0 : Math.min(8, ilvl)] ?? -1;
  };
}

/* ---------- pictures ---------- */

/** PNG or JPEG bytes of an Office Art picture record (a blip), or null for other formats. */
function blipImage(b: Uint8Array, at: number, end: number): { bytes: Uint8Array; ext: "png" | "jpeg" } | null {
  if (at + 8 > end) return null;
  const inst = u16(b, at) >> 4;
  const type = u16(b, at + 2);
  const bodyEnd = Math.min(end, at + 8 + u32(b, at + 4));
  let start: number;
  let ext: "png" | "jpeg";
  if (type === 0xf01d || type === 0xf02a) {
    start = at + 8 + (inst === 0x46b || inst === 0x6e3 ? 32 : 16) + 1;
    ext = "jpeg";
  } else if (type === 0xf01e) {
    start = at + 8 + (inst === 0x6e1 ? 32 : 16) + 1;
    ext = "png";
  } else return null;
  if (start >= bodyEnd) return null;
  const bytes = b.slice(start, bodyEnd);
  const ok = ext === "png" ? bytes[0] === 0x89 && bytes[1] === 0x50 : bytes[0] === 0xff && bytes[1] === 0xd8;
  return ok ? { bytes, ext } : null;
}

/** The picture of a file block (FBSE) record body: embedded, or stored in the delay stream. */
function fbseImage(b: Uint8Array, body: number, end: number, delay: Uint8Array | null): { bytes: Uint8Array; ext: "png" | "jpeg" } | null | undefined {
  if (body + 36 > end) return undefined;
  const blip = body + 36 + b[body + 33];
  if (blip + 8 <= end) return blipImage(b, blip, end);
  const fo = u32(b, body + 28);
  if (delay && u32(b, body + 20) && fo + 8 <= delay.length) return blipImage(delay, fo, delay.length);
  return undefined;
}

/** An inline picture: a PICF header in the Data stream followed by the shape and its picture. */
function inlinePicture(data: Uint8Array | null, fc: number): { bytes: Uint8Array; ext: "png" | "jpeg" } | null {
  if (!data || fc + 8 > data.length) return null;
  const lcb = i32(data, fc);
  const cbHeader = u16(data, fc + 4);
  const mm = i16(data, fc + 6);
  const end = Math.min(data.length, fc + lcb);
  let p = fc + cbHeader;
  if (mm !== 0x64 && mm !== 0x66) return null;
  if (mm === 0x66) p += 1 + (data[p] ?? 0);
  while (p + 8 <= end) {
    const type = u16(data, p + 2);
    const len = u32(data, p + 4);
    if (type === 0xf007) return fbseImage(data, p + 8, Math.min(end, p + 8 + len), null) ?? null;
    if (type >= 0xf018 && type <= 0xf117) return blipImage(data, p, end);
    p += 8 + len;
  }
  return null;
}

/** The size an inline picture is shown at, in twips: its size and scale in the PICF header. */
function inlineSize(data: Uint8Array | null, fc: number): [number, number] | undefined {
  if (!data || fc < 0 || fc + 36 > data.length || u16(data, fc + 4) < 36) return undefined;
  const side = (k: number) => (u16(data, fc + 28 + k * 2) * u16(data, fc + 32 + k * 2)) / 1000;
  return [side(0), side(1)];
}

/** Floating pictures: shape id → picture, from the drawing data (Office Art) in the table stream. */
function floatingPictures(t: Uint8Array, fc: number, lcb: number, wd: Uint8Array): Map<number, { bytes: Uint8Array; ext: "png" | "jpeg" } | null> {
  const out = new Map<number, { bytes: Uint8Array; ext: "png" | "jpeg" } | null>();
  if (!lcb) return out;
  const end = Math.min(t.length, fc + lcb);
  const store: number[] = [];
  const pib = new Map<number, number>();
  const walk = (from: number, to: number, depth: number, spid: { v: number }) => {
    let p = from;
    while (p + 8 <= to && depth < 16) {
      const ver = t[p] & 0xf;
      const type = u16(t, p + 2);
      const len = u32(t, p + 4);
      const bodyEnd = Math.min(to, p + 8 + len);
      if (type === 0xf001) {
        let q = p + 8;
        while (q + 8 <= bodyEnd) {
          store.push(q);
          q += 8 + u32(t, q + 4);
        }
      } else if (ver === 0xf) {
        walk(p + 8, bodyEnd, depth + 1, type === 0xf004 ? { v: 0 } : spid);
      } else if (type === 0xf00a && p + 12 <= bodyEnd) spid.v = u32(t, p + 8);
      else if (type === 0xf00b) {
        const count = u16(t, p) >> 4;
        for (let k = 0; k < count && p + 8 + k * 6 + 6 <= bodyEnd; k++) {
          const opid = u16(t, p + 8 + k * 6) & 0x3fff;
          if (opid === 0x0104 && spid.v) pib.set(spid.v, u32(t, p + 8 + k * 6 + 2));
        }
      }
      p = p + 8 + len;
      // The drawings that follow the drawing group each start with a one-byte label.
      if (depth === 0 && p < to && type !== 0xf002 && t[p] <= 1 && u16(t, p + 3) === 0xf002) p += 1;
      else if (depth === 0 && type === 0xf002 && p < to) p += 1;
    }
  };
  walk(fc, end, 0, { v: 0 });
  for (const [spid, index] of pib) {
    const rec = store[index - 1];
    if (rec === undefined) continue;
    const type = u16(t, rec + 2);
    const recEnd = Math.min(end, rec + 8 + u32(t, rec + 4));
    const img = type === 0xf007 ? fbseImage(t, rec + 8, recEnd, wd) : blipImage(t, rec, recEnd);
    out.set(spid, img ?? null);
  }
  return out;
}

/* ---------- document summary ---------- */

export function summaryTitle(s: Uint8Array | null): string {
  if (!s) return "";
  try {
    if (u16(s, 0) !== 0xfffe || u32(s, 24) < 1) return "";
    const off = u32(s, 44);
    const count = u32(s, off + 4);
    let codepage = 1252;
    let at = -1;
    for (let k = 0; k < count && k < 256; k++) {
      const id = u32(s, off + 8 + k * 8);
      const po = off + u32(s, off + 12 + k * 8);
      if (id === 1) codepage = u16(s, po + 4);
      if (id === 2) at = po;
    }
    if (at < 0) return "";
    const type = u32(s, at);
    const n = u32(s, at + 4);
    need(s, at + 8 + (type === 0x1f ? n * 2 : n));
    if (type === 0x1f) return utf16(s, at + 8, n).replace(/\0+$/, "").trim();
    if (type !== 0x1e) return "";
    const bytes = s.subarray(at + 8, at + 8 + n);
    const label = codepage === 1200 ? "utf-16le" : codepage === 65001 ? "utf-8" : `windows-${codepage}`;
    let text: string;
    try {
      text = new TextDecoder(label).decode(bytes);
    } catch {
      text = new TextDecoder("windows-1252").decode(bytes);
    }
    return text.replace(/\0+$/, "").trim();
  } catch {
    return "";
  }
}

/** The link target of a HYPERLINK field code; links to places in the document have none. */
function hyperlinkOf(code: string): string | undefined {
  const m = /^\s*HYPERLINK\s+([\s\S]*)$/i.exec(code);
  if (!m) return undefined;
  const first = /"([^"]*)"|(\S+)/.exec(m[1]);
  const target = first ? (first[1] ?? first[2] ?? "") : "";
  if (!first || (first[2] ?? "").startsWith("\\")) return undefined;
  return /^(https?:|mailto:)/i.test(target) ? target : undefined;
}

/* ---------- the reader ---------- */

interface Fkp {
  start: number;
  end: number;
  g: Uint8Array;
  istd: number;
}

export function readDoc(data: Uint8Array): DocDocument {
  const cfb = readCfb(data);
  if (cfb.entries.some((e) => e.path === "EncryptedPackage")) throw new ToolError("encrypted");
  const wd = cfb.read("WordDocument");
  if (!wd || wd.length < 34 || u16(wd, 0) !== 0xa5ec) throw new ToolError("wrong_format", { detail: "no Word document stream" });
  const nFib = u16(wd, 2);
  if (nFib < 0xc0) throw new OldWordError("Word 6 or Word 95 document");
  const flags = u16(wd, 0x0a);
  if (flags & 0x0100 || flags & 0x8000) throw new ToolError("encrypted");
  const table = cfb.read(flags & 0x0200 ? "1Table" : "0Table");
  if (!table) throw new ToolError("corrupt", { detail: "no table stream" });
  const dataStream = cfb.read("Data");

  // FIB: the fixed part, then counted arrays of 16-bit words, 32-bit values and offset/size pairs.
  const csw = u16(wd, 32);
  const lwAt = 34 + csw * 2 + 2;
  need(wd, lwAt);
  const cslw = u16(wd, lwAt - 2);
  need(wd, lwAt + cslw * 4 + 2);
  const ccpText = i32(wd, lwAt + 3 * 4);
  const ccpFtn = i32(wd, lwAt + 4 * 4);
  const pairsAt = lwAt + cslw * 4 + 2;
  const pairCount = u16(wd, pairsAt - 2);
  const pair = (k: number): [number, number] => {
    if (k >= pairCount || pairsAt + k * 8 + 8 > wd.length) return [0, 0];
    return [u32(wd, pairsAt + k * 8), u32(wd, pairsAt + k * 8 + 4)];
  };

  // Piece table (in the Clx): which byte ranges of the document stream hold which characters.
  const [fcClx, lcbClx] = pair(33);
  need(table, fcClx + lcbClx);
  const prcs: Uint8Array[] = [];
  let p = fcClx;
  while (p < fcClx + lcbClx && table[p] === 1) {
    const cb = i16(table, p + 1);
    need(table, p + 3 + cb);
    prcs.push(table.subarray(p + 3, p + 3 + cb));
    p += 3 + cb;
  }
  if (table[p] !== 2) throw new ToolError("corrupt", { detail: "no piece table" });
  const lcbPcd = u32(table, p + 1);
  need(table, p + 5 + lcbPcd);
  const plc = table.subarray(p + 5, p + 5 + lcbPcd);
  const pieceCount = Math.floor((lcbPcd - 4) / 12);
  const pieces: { cp: number; cpEnd: number; fc: number; compressed: boolean; prm: Uint8Array | null }[] = [];
  for (let k = 0; k < pieceCount; k++) {
    const raw = u32(plc, (pieceCount + 1) * 4 + k * 8 + 2);
    const prm = u16(plc, (pieceCount + 1) * 4 + k * 8 + 6);
    const compressed = (raw & 0x40000000) !== 0;
    const fc = compressed ? (raw & 0x3fffffff) / 2 : raw & 0x3fffffff;
    pieces.push({ cp: i32(plc, k * 4), cpEnd: i32(plc, k * 4 + 4), fc, compressed, prm: prm & 1 ? (prcs[prm >> 1] ?? null) : null });
  }

  // Formatted disk pages: byte ranges of the document stream and their properties.
  const fkps = (k: number, para: boolean): Fkp[] => {
    const [fc, lcb] = pair(k);
    const out: Fkp[] = [];
    if (lcb < 4) return out;
    need(table, fc + lcb);
    const n = Math.floor((lcb - 4) / 8);
    for (let j = 0; j < n; j++) {
      const pn = u32(table, fc + (n + 1) * 4 + j * 4) & 0x3fffff;
      if (pn * 512 + 512 > wd.length) continue;
      const page = wd.subarray(pn * 512, pn * 512 + 512);
      const crun = page[511];
      for (let r = 0; r < crun && (crun + 1) * 4 + r * (para ? 13 : 1) < 511; r++) {
        const start = u32(page, r * 4);
        const end = u32(page, r * 4 + 4);
        const off = page[(crun + 1) * 4 + r * (para ? 13 : 1)] * 2;
        let g: Uint8Array = new Uint8Array(0);
        let istd = 0;
        if (off && off < 511) {
          if (para) {
            let cb = page[off];
            let at = off + 1;
            if (cb === 0) {
              cb = page[off + 1] * 2;
              at = off + 2;
            } else cb = cb * 2 - 1;
            const grp = page.subarray(at, Math.min(511, at + cb));
            istd = grp.length >= 2 ? u16(grp, 0) : 0;
            g = grp.subarray(2);
          } else g = page.subarray(off + 1, Math.min(511, off + 1 + page[off]));
        }
        out.push({ start, end, g, istd });
      }
    }
    return out.sort((a, b) => a.start - b.start);
  };
  const chpxs = fkps(12, false);
  const papxs = fkps(13, true);
  const find = (list: Fkp[], fc: number) => {
    let lo = 0;
    let hi = list.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (list[mid].end <= fc) lo = mid + 1;
      else if (list[mid].start > fc) hi = mid - 1;
      else return list[mid];
    }
    return undefined;
  };

  // Styles, resolved along their base styles.
  const styles = readStyles(table, ...pair(1));
  // Fonts by number; the one for text that names none is in the style sheet's header, and its size is 10 points.
  const fonts = readFonts(table, ...pair(15)).map(tidyFont);
  const [fcStsh, lcbStsh] = pair(1);
  const defaultFtc = lcbStsh >= 16 && fcStsh + lcbStsh <= table.length ? u16(table, fcStsh + 14) : 0;
  const charCache = new Map<number, CharProps>();
  const styleChar = (istd: number, depth = 0): CharProps => {
    const cached = charCache.get(istd);
    if (cached) return cached;
    const s = styles[istd];
    if (!s || depth > 10) return PLAIN;
    const base = s.base < 0xffe && s.base !== istd ? styleChar(s.base, depth + 1) : PLAIN;
    const props = { ...base };
    if (s.chpx) applyChar(props, s.chpx, base);
    charCache.set(istd, props);
    return props;
  };
  const paraCache = new Map<number, ParaProps>();
  const stylePara = (istd: number, depth = 0): ParaProps => {
    const cached = paraCache.get(istd);
    if (cached) return cached;
    const s = styles[istd];
    if (!s || depth > 10) return BODY;
    const props = { ...(s.base < 0xffe && s.base !== istd ? stylePara(s.base, depth + 1) : BODY), tdef: undefined };
    if (s.papx) applyPara(props, s.papx);
    paraCache.set(istd, props);
    return props;
  };
  const headingCache = new Map<number, number>();
  const headingOf = (istd: number, depth = 0): number => {
    const cached = headingCache.get(istd);
    if (cached !== undefined) return cached;
    const s = styles[istd];
    if (!s || depth > 10) return 0;
    const m = /^heading\s*([1-9])$/i.exec(s.name);
    let level = 0;
    if (s.sti >= 1 && s.sti <= 9) level = s.sti;
    else if (m) level = Number(m[1]);
    else if (s.name.toLowerCase() === "title") level = 1;
    else {
      const own = { ...BODY };
      if (s.papx) applyPara(own, s.papx);
      if (own.outLvl < 9) level = own.outLvl + 1;
      else if (s.base < 0xffe && s.base !== istd) level = headingOf(s.base, depth + 1);
    }
    level = Math.min(6, level);
    headingCache.set(istd, level);
    return level;
  };
  const listFormat = readLists(table, pair(73), pair(74));

  // Pictures.
  const media: DocxMedia[] = [];
  const files = new Map<string, Uint8Array>();
  let skippedImages = 0;
  const addImage = (img: { bytes: Uint8Array; ext: "png" | "jpeg" }, shown: [number, number] | undefined): Run => {
    const name = `image${media.length + 1}.${img.ext === "jpeg" ? "jpg" : "png"}`;
    const path = `word/media/${name}`;
    media.push({ path, name, size: img.bytes.length, mime: img.ext === "png" ? "image/png" : "image/jpeg" });
    files.set(path, img.bytes);
    // Sizes in twips, twentieths of a point.
    return { text: "", image: { path, alt: "", ...(shown && pictureSize(shown[0] / 15, shown[1] / 15, imageInfo(img.bytes))) } };
  };
  let floating: Map<number, { bytes: Uint8Array; ext: "png" | "jpeg" } | null> | null = null;
  let anchors: Map<number, number> | null = null;
  const boxes = new Map<number, [number, number]>();
  /** The number of the shape tied to a character, once `floatingAt` has read them. */
  const shapeAt = (cp: number) => anchors?.get(cp);
  const tiedShapes = () => anchors?.values() ?? [];
  const floatingAt = (cp: number) => {
    if (!anchors) {
      anchors = new Map();
      const [fc, lcb] = pair(40);
      if (lcb >= 4 && fc + lcb <= table.length) {
        const n = Math.floor((lcb - 4) / 30);
        for (let k = 0; k < n; k++) {
          const at = fc + (n + 1) * 4 + k * 26;
          anchors.set(i32(table, fc + k * 4), i32(table, at));
          boxes.set(i32(table, fc + k * 4), [i32(table, at + 12) - i32(table, at + 4), i32(table, at + 16) - i32(table, at + 8)]);
        }
      }
      floating = floatingPictures(table, ...pair(50), wd);
    }
    const spid = anchors.get(cp);
    return spid === undefined ? undefined : floating!.get(spid);
  };

  /**
   * A character's properties from its paragraph's style, its character style, its own properties and
   * its piece's. The main text and the stories outside it both use this, so that hidden and deleted
   * text is left out of both alike.
   */
  const charLook = (paraIstd: number, own: Uint8Array | undefined, prm: Uint8Array | null) => {
    const base = styleChar(paraIstd);
    const props = { ...base };
    let spec = false;
    let del = false;
    let pic = -1;
    let symbol = -1;
    let charStyle = -1;
    const scan = (g: Uint8Array) =>
      eachSprm(g, (sprm, at) => {
        if (sprm === 0x0855) spec = g[at] !== 0;
        else if (sprm === 0x0800) del = g[at] !== 0;
        else if (sprm === 0x0802) del = del || g[at] !== 0;
        else if (sprm === 0x6a03) pic = u32(g, at);
        else if (sprm === 0x6a09) symbol = u16(g, at + 2);
        else if (sprm === 0x4a30) charStyle = u16(g, at);
      });
    if (own) scan(own);
    if (prm) scan(prm);
    if (charStyle > 0 && charStyle !== 10 && styles[charStyle]?.stk === 2) Object.assign(props, styleChar(charStyle));
    if (own) applyChar(props, own, base);
    if (prm) applyChar(props, prm, base);
    return { props, base, spec, del, pic, symbol };
  };

  // The pieces in the text's order, for finding a story's first one; a damaged file's others are left out.
  const ordered: typeof pieces = [];
  for (const piece of pieces) if (piece.cp >= (ordered[ordered.length - 1]?.cpEnd ?? 0) && piece.cpEnd > piece.cp) ordered.push(piece);

  /**
   * The text of each paragraph (or table cell) of a story outside the main text, with its mark's
   * character, its place in the stream and its piece's properties. Fields give their results; with
   * `pages`, page numbers give what they stand for ({page}, {pages}). Reading stops after `limit`
   * characters of text.
   */
  const storyParagraphs = (from: number, to: number, pages: boolean, end: (text: string, mark: number, at: number, prm: Uint8Array | null) => void, limit = Infinity) => {
    let text = "";
    let count = 0;
    const open: { code: string; result: boolean; page: boolean }[] = [];
    let lo = 0;
    for (let hi = ordered.length; lo < hi; ) {
      const mid = (lo + hi) >> 1;
      if (ordered[mid]!.cpEnd <= from) lo = mid + 1;
      else hi = mid;
    }
    for (let k = lo; k < ordered.length && ordered[k]!.cp < to && count < limit; k++) {
      const piece = ordered[k]!;
      const width = piece.compressed ? 1 : 2;
      // Where the properties last looked up end, and whether they hide the text.
      let until = -1;
      let out = false;
      const [first, last] = [Math.max(from, piece.cp), Math.min(to, piece.cpEnd)];
      if (first < last) need(wd, piece.fc + (last - piece.cp) * width);
      for (let c = first; c < last && count < limit; c++) {
        const at = piece.fc + (c - piece.cp) * width;
        const code = piece.compressed ? wd[at]! : u16(wd, at);
        if (code === 0x0d || code === 0x07) {
          end(text, code, at, piece.prm);
          count += text.length + 1;
          text = "";
          continue;
        }
        if (at >= until) {
          const chpx = find(chpxs, at);
          const papx = find(papxs, at);
          const look = charLook(papx?.istd ?? 0, chpx?.g, piece.prm);
          out = look.props.vanish || look.del;
          until = Math.min(chpx?.end ?? at + width, papx?.end ?? at + width);
        }
        const field = open[open.length - 1];
        if (code === 0x13) open.push({ code: "", result: false, page: false });
        else if (code === 0x14 || code === 0x15) {
          if (field && !field.result) {
            const token = pages ? pageField(field.code) : null;
            field.result = true;
            if (token && !out && !open.some((f) => !f.result || f.page)) text += token;
            field.page = token !== null;
          }
          if (code === 0x15) open.pop();
        } else if (field && !field.result) field.code += String.fromCharCode(code);
        else if (!open.some((f) => !f.result || f.page)) {
          if (out) continue;
          if (count + text.length >= limit) break;
          if (code === 0x09) text += "\t";
          else if (code === 0x0b) text += pages ? " " : "\n";
          else if (code === 0x1e) text += "\u2011";
          else if (code >= 0x20) text += piece.compressed ? CP1252[code] : String.fromCharCode(code);
        }
      }
    }
    if (text) end(text, 0x0d, -1, null);
  };

  // Footnotes and endnotes: where their numbers stand in the text (PlcffndRef, PlcfendRef), and their
  // texts, stories of their own after the main text (PlcffndTxt, PlcfendTxt give where each starts).
  const notes = new Map<number, Run | null>();
  const readNotes = (refPair: number, textPair: number, story: number, length: number, end: boolean) => {
    const [fcRef, lcbRef] = pair(refPair);
    const [fcTxt, lcbTxt] = pair(textPair);
    if (lcbRef < 10 || lcbTxt < 8 || fcRef + lcbRef > table.length || fcTxt + lcbTxt > table.length) return;
    const count = Math.min(Math.floor((lcbRef - 4) / 6), Math.floor(lcbTxt / 4) - 1);
    let past = 0;
    for (let k = 0; k < count; k++) {
      const lines: string[] = [];
      // Each note's text follows the one before it, inside the story; a damaged file may say otherwise.
      const [from, to] = [i32(table, fcTxt + k * 4), i32(table, fcTxt + k * 4 + 4)];
      if (from < past || to < from || to > length) return;
      past = to;
      if (from === to) continue;
      storyParagraphs(story + from, story + to, false, (text) => lines.push(text), MAX_DOC_NOTE);
      notes.set(i32(table, fcRef + k * 4), noteRun(lines.join("\n"), end));
    }
  };
  readNotes(2, 3, ccpText, ccpFtn, false);
  // Before the endnotes come the footnotes, the headers and the comments.
  readNotes(46, 47, ccpText + ccpFtn + i32(wd, lwAt + 5 * 4) + i32(wd, lwAt + 7 * 4), i32(wd, lwAt + 8 * 4), true);

  // Comments, a story after the headers: PlcfandRef gives their places, each with the number of its writer (at 20 of 30 bytes)
  // among the names one after another in GrpXstAtnOwners.
  {
    const [fcRef, lcbRef] = pair(4);
    const [fcTxt, lcbTxt] = pair(5);
    const [fcBy, lcbBy] = pair(36);
    const names: string[] = [];
    for (let at = fcBy; fcBy + lcbBy <= table.length && at + 2 <= fcBy + lcbBy; ) {
      const n = u16(table, at);
      if (at + 2 + n * 2 > fcBy + lcbBy) break;
      names.push(String.fromCharCode(...Array.from({ length: Math.min(n, 200) }, (_, k) => u16(table, at + 2 + k * 2))));
      at += 2 + n * 2;
    }
    if (lcbRef >= 38 && lcbTxt >= 8 && fcRef + lcbRef <= table.length && fcTxt + lcbTxt <= table.length) {
      const story = [3, 4, 5, 6].reduce((sum, k) => sum + i32(wd, lwAt + k * 4), 0);
      const length = i32(wd, lwAt + 7 * 4);
      const count = Math.min(Math.floor((lcbRef - 4) / 34), Math.floor(lcbTxt / 4) - 1);
      let past = 0;
      for (let k = 0; k < count; k++) {
        const [from, to] = [i32(table, fcTxt + k * 4), i32(table, fcTxt + k * 4 + 4)];
        if (from < past || to < from || to > length) break;
        past = to;
        const lines: string[] = [];
        if (from < to) storyParagraphs(story + from, story + to, false, (text) => lines.push(text), MAX_DOC_NOTE);
        notes.set(i32(table, fcRef + k * 4), commentRun(lines.join("\n"), names[u16(table, fcRef + (count + 1) * 4 + k * 30 + 20)]));
      }
    }
  }
  // Text boxes: their texts are a story after the endnotes, and PlcftxbxTxt gives where each starts and the shape it is in
  // (FTXBXS, 22 bytes: the shape's number is at 14; one no longer in use is marked at 8). Read as paragraphs of plain text.
  const boxTexts = new Map<number, Block[]>();
  {
    const [fc, lcb] = pair(56);
    const story = [3, 4, 5, 6, 7, 8].reduce((sum, k) => sum + i32(wd, lwAt + k * 4), 0);
    const length = i32(wd, lwAt + 9 * 4);
    const count = lcb >= 4 && fc + lcb <= table.length ? Math.floor((lcb - 4) / 26) : 0;
    let past = 0;
    for (let k = 0; k < count; k++) {
      const [from, to] = [i32(table, fc + k * 4), i32(table, fc + k * 4 + 4)];
      if (from < past || to < from || to > length) break;
      past = to;
      const at = fc + (count + 1) * 4 + k * 22;
      if (from === to || u16(table, at + 8)) continue;
      const lines: string[] = [];
      storyParagraphs(story + from, story + to, false, (text) => lines.push(text));
      while (lines.length && !lines[lines.length - 1]!.trim()) lines.pop();
      const spid = i32(table, at + 14);
      if (lines.length) boxTexts.set(spid, [...(boxTexts.get(spid) ?? []), ...lines.map((text): Block => ({ type: "p", heading: 0, runs: text ? [{ text }] : [] }))]);
    }
  }
  // The boxes met in the paragraph being read: their text follows it.
  let boxed: Block[] = [];
  // Whether hidden or deleted text holds a shape without a text of its own, which may be a group with boxes in it.
  let hiddenShape = false;

  // Walk the main text: paragraphs into blocks, tables by their depth.
  const body: Block[] = [];
  // Sections (PlcfSed): where each starts, and whether it starts on a new page (sprmSBkc in its
  // SEPX; a new page when the file says nothing, as in Word).
  // The first section's paper and margins become the document's (Word's defaults where its SEPX
  // gives none: Letter, 1.25-inch margins left and right, 1 inch top and bottom).
  const sectionStarts = new Map<number, boolean>();
  let page: PageSetup | undefined;
  let skipFirst = false;
  const [fcSed, lcbSed] = pair(6);
  if (lcbSed >= 20 && fcSed + lcbSed <= table.length) {
    const count = Math.floor((lcbSed - 4) / 16);
    for (let k = 0; k < count; k++) {
      const fcSepx = u32(table, fcSed + (count + 1) * 4 + k * 12 + 2);
      let bkc = 2;
      const sep = { xaPage: 12240, yaPage: 15840, dxaLeft: 1800, dxaRight: 1800, dyaTop: 1440, dyaBottom: 1440 };
      if (fcSepx !== 0xffffffff && fcSepx + 2 <= wd.length) {
        const g = wd.subarray(fcSepx + 2, Math.min(wd.length, fcSepx + 2 + u16(wd, fcSepx)));
        eachSprm(g, (sprm, at) => {
          if (sprm === 0x3009) bkc = g[at] ?? 2;
          else if (sprm === 0x300a && k === 0) skipFirst = g[at] !== 0;
          else if (sprm === 0xb01f) sep.xaPage = u16(g, at);
          else if (sprm === 0xb020) sep.yaPage = u16(g, at);
          else if (sprm === 0xb021) sep.dxaLeft = u16(g, at);
          else if (sprm === 0xb022) sep.dxaRight = u16(g, at);
          else if (sprm === 0x9023) sep.dyaTop = i16(g, at);
          else if (sprm === 0x9024) sep.dyaBottom = i16(g, at);
        });
      }
      if (k === 0) page = tidyPage({ width: twips(sep.xaPage), height: twips(sep.yaPage), top: twips(sep.dyaTop), right: twips(sep.dxaRight), bottom: twips(sep.dyaBottom), left: twips(sep.dxaLeft) });
      else sectionStarts.set(u32(table, fcSed + k * 4), bkc >= 2);
    }
  }
  // Page breaks: a block after one starts a new page. Breaks in tables are left out, and so is
  // "page break before" on the first paragraph (Word starts no empty page for it).
  let pending = false;
  const place = (b: Block, breakBefore = false) => {
    if (stack.length) return;
    if (pending || (breakBefore && body.length)) b.pageBreak = true;
    pending = false;
  };
  interface Level {
    rows: FileCell[][];
    cells: FileCell[];
    blocks: Block[];
  }
  const stack: Level[] = [];
  const container = () => (stack.length ? stack[stack.length - 1].blocks : body);
  const closeTable = () => {
    const level = stack.pop()!;
    if (level.blocks.length) level.cells.push({ blocks: level.blocks, span: 1 });
    if (level.cells.length) level.rows.push(level.cells);
    const rows = tableRows(level.rows);
    if (rows.length) {
      const t: Table = { type: "table", rows };
      place(t);
      container().push(t);
    }
  };
  const endRow = (level: Level, props: ParaProps) => {
    let cells = level.cells;
    if (props.tdef) {
      // Horizontally merged cells (older files): later cells of a merge join the first one. The sides of cells come first in
      // the definition; bits 5 and 6 of a cell's flags tell that it continues the one above (1) or starts such a merge (3).
      const { g, at } = props.tdef;
      const count = g[at + 2];
      const tcAt = at + 3 + (count + 1) * 2;
      const merged: typeof cells = [];
      cells.forEach((cell, k) => {
        const tc = tcAt + k * 20;
        const flags = tc + 2 <= at + u16(g, at) + 1 && tc + 2 <= g.length ? u16(g, tc) : 0;
        const horz = flags & 3;
        const side = at + 3 + k * 2;
        if (k < count && side + 4 <= g.length) cell.sides = [i16(g, side), i16(g, side + 2)];
        cell.below = ((flags >> 5) & 3) === 1;
        const last = merged[merged.length - 1];
        if (horz >= 2 && last) {
          last.span++;
          if (last.sides && cell.sides) last.sides = [last.sides[0], cell.sides[1]];
          else last.sides = undefined;
          last.blocks.push(...cell.blocks.filter((b) => b.type === "table" || b.runs.length));
        } else merged.push(cell);
      });
      cells = merged;
    }
    if (cells.length) level.rows.push(cells);
    level.cells = [];
    level.blocks = [];
  };

  let runs: Run[] = [];
  const fields: { result: boolean; code: string; href?: string }[] = [];
  let hidden = false;
  let href: string | undefined;
  const fieldState = () => {
    hidden = fields.some((f) => !f.result);
    href = undefined;
    for (let k = fields.length - 1; k >= 0 && !href; k--) href = fields[k].href;
  };

  const endParagraph = (fc: number, mark: number, prm: Uint8Array | null, newPage = false) => {
    const fkp = find(papxs, fc);
    const istd = fkp?.istd ?? 0;
    const props: ParaProps = { ...stylePara(istd), tdef: undefined };
    if (fkp) applyPara(props, fkp.g);
    if (prm) applyPara(props, prm);
    const depth = props.itap >= 0 ? props.itap : props.inTable ? 1 : 0;
    const paraRuns = runs;
    const texts = boxed;
    runs = [];
    boxed = [];
    while (stack.length > depth) closeTable();
    while (stack.length < depth) stack.push({ rows: [], cells: [], blocks: [] });
    if (depth > 0) {
      const level = stack[depth - 1];
      const rowEnd = depth === 1 ? props.ttp : props.innerTtp;
      if (rowEnd) return endRow(level, props);
    }
    if (mark === 0x0c && !paraRuns.length) {
      for (const b of texts) {
        place(b);
        container().push(b);
      }
      if (newPage && !depth) pending = true;
      return;
    }
    let heading = headingOf(istd);
    if (!heading && props.outLvl < 9) heading = Math.min(6, props.outLvl + 1);
    let list: Paragraph["list"];
    if (props.ilfo > 0 && props.ilfo < 0x7ff && !heading) {
      const nfc = listFormat(props.ilfo, props.ilvl);
      if (nfc !== 0xff) list = { ordered: nfc !== 0x17 && nfc !== -1, level: Math.min(8, props.ilvl), numId: String(props.ilfo) };
    }
    const align = props.jc === 1 ? "center" : props.jc === 2 ? "right" : props.jc === 3 || props.jc === 4 ? "justify" : undefined;
    const para: Paragraph = { type: "p", heading, list, align, runs: paraRuns };
    // A paragraph that only holds text boxes gives way to their text.
    (texts.length && !list && !paraRuns.length ? texts : [para, ...texts]).forEach((b, k) => {
      place(b, k === 0 && props.pageBreakBefore);
      container().push(b);
    });
    if (newPage && !depth) pending = true;
    if (depth > 0) {
      const level = stack[depth - 1];
      const cellEnd = depth === 1 ? mark === 0x07 : props.innerCell;
      if (cellEnd) {
        level.cells.push({ blocks: level.blocks, span: 1 });
        level.blocks = [];
      }
    }
  };

  const addText = (text: string, fmt: Omit<Run, "text">) => {
    const last = runs[runs.length - 1];
    if (last && sameFormat(last, fmt)) last.text += text;
    else runs.push({ text, ...fmt });
  };

  for (const piece of pieces) {
    const from = Math.max(0, piece.cp);
    const to = Math.min(ccpText, piece.cpEnd);
    if (from >= to) continue;
    const width = piece.compressed ? 1 : 2;
    const fcFrom = piece.fc + (from - piece.cp) * width;
    need(wd, fcFrom + (to - from) * width);
    let k = from;
    while (k < to) {
      const fc = fcFrom + (k - from) * width;
      const chpx = find(chpxs, fc);
      // The paragraph's style decides what the run's toggles are relative to.
      const papx = find(papxs, fc);
      // Characters up to the end of this property run, paragraph or piece.
      const stopFc = Math.min(chpx ? chpx.end : fc + width, papx ? papx.end : Infinity);
      const end = Math.max(k + 1, Math.min(to, from + Math.ceil((stopFc - fcFrom) / width)));
      const paraIstd = papx?.istd ?? 0;
      const { props, base, spec, del, pic, symbol } = charLook(papx?.istd ?? 0, chpx?.g, piece.prm);
      // A heading's look comes from its style; body text keeps its style's bold, italics and so on.
      const plain = headingOf(paraIstd) > 0 ? diff(props, base) : props;
      const fmt: Omit<Run, "text"> = {};
      if (plain.bold) fmt.bold = true;
      if (plain.italic) fmt.italic = true;
      if (plain.underline) fmt.underline = true;
      if (plain.strike) fmt.strike = true;
      if (plain.sup) fmt.sup = true;
      if (plain.sub) fmt.sub = true;
      const inHeading = headingOf(paraIstd) > 0;
      /** What the text has; in a heading, only what its style doesn't give. */
      const given = <K extends "hps" | "ftc" | "color">(key: K) => (inHeading && props[key] === base[key] ? undefined : props[key]);
      const size = halfPoints(given("hps") ?? (inHeading ? undefined : 20));
      if (size) fmt.size = size;
      const font = fonts[given("ftc") ?? (inHeading ? -1 : defaultFtc)];
      if (font) fmt.font = font;
      const behind = ownHighlight(props.highlight || props.shade);
      if (behind) fmt.highlight = behind;
      const color = given("color");
      let text = "";
      const flush = () => {
        const own = ownColor(color, behind, !!href);
        if (text) addText(text, { ...fmt, ...(own ? { color: own } : {}), ...(href ? { href } : {}) });
        text = "";
      };
      for (let c = k; c < end; c++) {
        const at = fcFrom + (c - from) * width;
        const code = piece.compressed ? wd[at] : u16(wd, at);
        if (code === 0x0d || code === 0x07 || code === 0x0c) {
          flush();
          // 0x0c is a page break, or a section's end when the next section starts after it.
          endParagraph(at, code, piece.prm, code === 0x0c && (sectionStarts.get(c + 1) ?? true));
          continue;
        }
        if (code === 0x13 || code === 0x14 || code === 0x15) {
          flush();
          if (code === 0x13) fields.push({ result: false, code: "" });
          else if (code === 0x14 && fields.length) {
            const f = fields[fields.length - 1];
            f.result = true;
            f.href = hyperlinkOf(f.code);
          } else if (code === 0x15) fields.pop();
          fieldState();
          continue;
        }
        if (hidden) {
          if (fields.length) fields[fields.length - 1].code += piece.compressed ? CP1252[code] : String.fromCharCode(code);
          continue;
        }
        if (props.vanish || del) {
          // A box tied to text that isn't shown isn't shown either.
          if (code === 0x08 && spec) {
            floatingAt(c);
            const spid = shapeAt(c);
            if (spid !== undefined && !boxTexts.delete(spid)) hiddenShape = true;
          }
          continue;
        }
        if (notes.has(c)) {
          // A mark of the writer's own (another character than 0x02) becomes a number too.
          const note = notes.get(c);
          flush();
          if (note) runs.push({ ...note });
          continue;
        }
        if (spec && (code === 0x01 || code === 0x08)) {
          flush();
          const img = code === 0x01 ? (pic >= 0 ? inlinePicture(dataStream, pic) : null) : floatingAt(c);
          const spid = code === 0x08 ? shapeAt(c) : undefined;
          if (spid !== undefined && boxTexts.has(spid)) {
            boxed.push(...boxTexts.get(spid)!);
            boxTexts.delete(spid);
          }
          const shown = code === 0x01 ? inlineSize(dataStream, pic) : boxes.get(c);
          if (img) runs.push(href ? { ...addImage(img, shown), href } : addImage(img, shown));
          else if (code === 0x01 || img === null) skippedImages++;
          continue;
        }
        if (spec && symbol >= 0) {
          text += String.fromCharCode(symbol & 0xfff);
          continue;
        }
        if (code === 0x09) text += "\t";
        else if (code === 0x0b) text += "\n";
        else if (code === 0x1e) text += "\u2011";
        else if (code === 0x1f) text += "\u00ad";
        else if (code < 0x20) continue;
        else text += piece.compressed ? CP1252[code] : String.fromCharCode(code);
      }
      flush();
      k = end;
    }
  }
  if (runs.length || boxed.length) endParagraph(-1, 0x0d, null);
  while (stack.length) closeTable();
  // Boxes inside groups of shapes aren't tied to a place in the text: theirs comes last.
  // Left out when they may belong to a hidden group, and when their own place is in text that isn't shown (a field's code).
  floatingAt(-1);
  const placed = new Set(tiedShapes());
  if (!hiddenShape) for (const [spid, texts] of boxTexts) if (!placed.has(spid)) body.push(...texts);

  // The first section's header and footer. They are stories of the header document, which follows the
  // text and the footnotes: six separators of notes, then for each section the even pages' header, the
  // odd (ordinary) pages', the two footers likewise, and the first page's own.
  const [fcHdd, lcbHdd] = pair(11);
  const story = (k: number): RunningLine | undefined => {
    if ((k + 2) * 4 > lcbHdd || fcHdd + lcbHdd > table.length) return undefined;
    const first = ccpText + ccpFtn;
    return storyLine(first + i32(table, fcHdd + k * 4), first + i32(table, fcHdd + k * 4 + 4));
  };
  /** Tab stops a paragraph's properties add and take away (sprmPChgTabsPapx and sprmPChgTabs). */
  const addTabs = (stops: Map<number, Part>, g: Uint8Array) =>
    eachSprm(g, (sprm, at, len) => {
      if (sprm !== 0xc60d && sprm !== 0xc615) return;
      let i = at + 1;
      const gone = g[i++] ?? 0;
      for (let k = 0; k < gone; k++) stops.delete(i16(g, i + k * 2));
      i += gone * (sprm === 0xc615 ? 4 : 2);
      const added = g[i++] ?? 0;
      if (i + added * 3 > at + len) return;
      for (let k = 0; k < added; k++) {
        const jc = g[i + added * 2 + k]! & 7;
        if (jc !== 4) stops.set(i16(g, i + k * 2), jc === 1 ? "center" : jc === 2 ? "right" : "left");
      }
    });
  const styleTabs = (stops: Map<number, Part>, istd: number, depth = 0) => {
    const s = styles[istd];
    if (!s || depth > 10) return;
    if (s.base < 0xffe && s.base !== istd) styleTabs(stops, s.base, depth + 1);
    if (s.papx) addTabs(stops, s.papx);
  };
  const storyLine = (from: number, to: number): RunningLine => {
    const lines: RunningLine[] = [];
    let cells: RunningLine[] = [];
    let cellLines: RunningLine[] = [];
    storyParagraphs(from, to, true, (text, code, at, prm) => {
      const papx = find(papxs, at);
      const props: ParaProps = { ...stylePara(papx?.istd ?? 0) };
      const stops = new Map<number, Part>();
      styleTabs(stops, papx?.istd ?? 0);
      for (const g of [papx?.g, prm])
        if (g) {
          applyPara(props, g);
          addTabs(stops, g);
        }
      if (props.ttp) {
        if (cells.length) lines.push(rowLine(cells));
        cells = [];
        cellLines = [];
        return;
      }
      const line = lineOf([{ text, align: props.jc === 1 ? "center" : props.jc === 2 ? "right" : undefined, stops: [...stops].map(([pos, kind]) => ({ at: pos, kind })) }]);
      if (code === 0x07) {
        cells.push(joinLines([...cellLines, line]));
        cellLines = [];
      } else if (props.inTable) cellLines.push(line);
      else lines.push(line);
    });
    return joinLines(lines);
  };
  const running: RunningText | undefined = tidyRunning({ header: story(7), footer: story(9), skipFirst });
  const size = liftBodySize(body);
  const font = liftBody(body, "font");

  return {
    title: summaryTitle(cfb.read("\u0005SummaryInformation")),
    blocks: body,
    media,
    read: (path) => files.get(path) ?? null,
    skippedImages,
    info: { skippedImages, nFib },
    ...(size ? { size } : {}),
    ...(font ? { font } : {}),
    ...(page ? { page } : {}),
    ...(running ? { running } : {}),
  };
}

/** The character properties that differ from the style's (direct formatting only). */
function diff(props: CharProps, base: CharProps): CharProps {
  const out = { ...PLAIN };
  for (const key of FLAGS) out[key] = props[key] && !base[key];
  return out;
}
