/**
 * The size pictures in documents are shown at, in pixels of 1/96 inch. A picture without one is shown a pixel of its own for
 * each of these. Own code.
 */
import { imageInfo } from "./docx-writer";

export interface PictureSize {
  width: number;
  height: number;
}

/** Larger than any paper. */
const MAX_SIZE = 20_000;
const PX: Record<string, number> = { px: 1, pt: 96 / 72, pc: 16, in: 96, cm: 96 / 2.54, mm: 96 / 25.4 };
const round = (v: number) => Math.round(v * 100) / 100;

/** A length with a unit in pixels, one without a unit only where that means pixels; undefined for others. */
export function lengthPx(v: string | undefined, bare = false): number | undefined {
  const m = /^\s*(\d{1,9}(?:\.\d{1,9})?|\.\d{1,9})\s*(px|pt|pc|in|cm|mm)?\s*$/i.exec(v ?? "");
  if (!m || (!m[2] && !bare)) return undefined;
  return Number(m[1]) * PX[(m[2] ?? "px").toLowerCase()]!;
}

/**
 * The size to keep for a picture shown `width` × `height`; one length alone goes by the picture's own proportions. Undefined
 * when neither is given, for sizes that make no sense, and for the size the picture has anyway.
 */
export function pictureSize(width: number | undefined, height: number | undefined, own: PictureSize | null | undefined): PictureSize | undefined {
  const ok = (v: number | undefined): v is number => v !== undefined && Number.isFinite(v) && v >= 1;
  const ratio = own && own.width > 0 && own.height > 0 ? own.height / own.width : undefined;
  let [w, h] = [width, height];
  if (!ok(w) && ok(h) && ratio) w = h / ratio;
  if (!ok(h) && ok(w) && ratio) h = w * ratio;
  if (!ok(w) || !ok(h)) return undefined;
  const by = Math.min(1, MAX_SIZE / Math.max(w, h));
  const size = { width: Math.max(1, round(w * by)), height: Math.max(1, round(h * by)) };
  return own && Math.abs(size.width - own.width) < 0.5 && Math.abs(size.height - own.height) < 0.5 ? undefined : size;
}

/** The own size of pictures by their path, each looked up once. */
export function ownSizes(read: (path: string) => Uint8Array | null) {
  const known = new Map<string, PictureSize | null>();
  return (path: string): PictureSize | null => {
    let own = known.get(path);
    if (own === undefined) {
      let info: PictureSize | null = null;
      try {
        const bytes = read(path);
        info = bytes && imageInfo(bytes);
      } catch {
        // A damaged picture is left out later.
      }
      own = info && { width: info.width, height: info.height };
      known.set(path, own);
    }
    return own;
  };
}

/** The size a picture is saved at: its size, or its own, made smaller where it is wider than the text. */
export function savedSize(size: Partial<PictureSize>, own: PictureSize, max: number): PictureSize {
  const { width, height } = size.width && size.height ? { width: size.width, height: size.height } : own;
  return width > max ? { width: max, height: (height * max) / width } : { width, height };
}

/** The attributes that show a picture at its size, also where the page makes it narrower. */
export const sizeHtml = (p: Partial<PictureSize>): string => (p.width && p.height ? ` width="${round(p.width)}" height="${round(p.height)}" style="aspect-ratio: ${round(p.width)} / ${round(p.height)}"` : "");

/** The size an <img> asks for in its style or attributes. */
export function sizeOfAttrs(attrs: Record<string, string | undefined>, own: PictureSize | null | undefined): PictureSize | undefined {
  const css = (name: string) => lengthPx(new RegExp(`(?:^|;)\\s*${name}\\s*:\\s*([^;!]+)`, "i").exec(attrs.style ?? "")?.[1]);
  return pictureSize(css("width") ?? lengthPx(attrs.width, true), css("height") ?? lengthPx(attrs.height, true), own);
}
