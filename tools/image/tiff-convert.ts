/**
 * TIFF to PNG, page by page: shared by the worker and by the page itself where workers are
 * unavailable. Reduced-size previews are listed but not converted.
 */
import { encodePng, pngColourFor, type PngColour } from "./png-write";
import { COMPRESSIONS, decodePage, readTiff, TiffError, type Rgba, type TiffPage } from "./tiff";

const ICC_TAG = 34675;

/**
 * The page's colour profile, for its PNG: without it, colours of an Adobe RGB picture look dull. Only profiles for RGB or grey pixels,
 * as others (CMYK, Lab) are converted already, and none that says sRGB, which is what pictures without one are taken for.
 */
export function pageProfile(page: TiffPage): { icc: Uint8Array; space: "rgb" | "grey" } | null {
  const raw = page.tags.get(ICC_TAG);
  if (!raw || raw.length < 132) return null;
  const icc = Uint8Array.from(raw);
  const v = new DataView(icc.buffer);
  const ascii = (o: number) => String.fromCharCode(...icc.subarray(o, o + 4));
  if (ascii(36) !== "acsp" || v.getUint32(0) !== icc.length) return null;
  const space = ascii(16) === "RGB " ? "rgb" : ascii(16) === "GRAY" ? "grey" : null;
  if (!space || (space === "grey" ? page.photometric > 1 : page.photometric !== 2 && page.photometric !== 3 && page.photometric !== 6)) return null;
  // The description, as 8-bit (version 2) or 16-bit text (version 4).
  let name = "";
  for (let i = 0; i < Math.min(v.getUint32(128), 100) && 132 + i * 12 + 12 <= icc.length; i++) {
    if (ascii(132 + i * 12) !== "desc") continue;
    const at = v.getUint32(136 + i * 12);
    name = String.fromCharCode(...icc.subarray(at, at + Math.min(v.getUint32(140 + i * 12), 400)).filter((c) => c >= 32 && c < 127));
  }
  if (/sRGB/i.test(name)) return null;
  // Old Adobe profiles have the rendering intent (0 to 3) in the wrong byte order, and PNG readers refuse the whole profile for it.
  if (v.getUint32(64) > 3) v.setUint32(64, 0);
  return { icc, space };
}

export interface TiffPageResult {
  index: number;
  width: number;
  height: number;
  bits: number;
  samples: number;
  /** Compression number and, where read, its name. */
  compression: number;
  compressionName: string | null;
  dpi: number | null;
  /** A reduced-size copy (preview) of another page: listed, not converted. */
  reduced: boolean;
  png?: ArrayBuffer;
  /** Pixel size after the Orientation tag. */
  outWidth?: number;
  outHeight?: number;
  colour?: PngColour;
  /** Why the page couldn't be converted: "unsupported: …", "corrupt: …" or "out_of_memory". */
  error?: string;
}

export interface TiffConversion {
  big: boolean;
  littleEndian: boolean;
  pages: TiffPageResult[];
}

/** JPEG-compressed strips and tiles are decoded by the browser's own JPEG decoder. */
export async function decodeJpeg(jpeg: Uint8Array): Promise<Rgba> {
  const bitmap = await createImageBitmap(new Blob([jpeg as Uint8Array<ArrayBuffer>], { type: "image/jpeg" }));
  const canvas = typeof OffscreenCanvas !== "undefined" ? new OffscreenCanvas(bitmap.width, bitmap.height) : Object.assign(document.createElement("canvas"), { width: bitmap.width, height: bitmap.height });
  const ctx = canvas.getContext("2d") as OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D;
  ctx.drawImage(bitmap, 0, 0);
  bitmap.close();
  return { width: canvas.width, height: canvas.height, data: ctx.getImageData(0, 0, canvas.width, canvas.height).data };
}

/** Converts every full-size page; `progress` is told after each one. */
export async function convertTiff(bytes: Uint8Array, progress: (done: number, total: number) => void = () => {}): Promise<TiffConversion> {
  const file = readTiff(bytes);
  const pages: TiffPageResult[] = [];
  const total = file.pages.filter((x) => !x.reduced).length;
  let done = 0;
  for (const [index, page] of file.pages.entries()) {
    const info: TiffPageResult = {
      index,
      width: page.width,
      height: page.height,
      bits: page.bits,
      samples: page.samples,
      compression: page.compression,
      compressionName: COMPRESSIONS[page.compression] ?? null,
      dpi: page.dpi,
      reduced: page.reduced,
    };
    pages.push(info);
    if (page.reduced) continue;
    try {
      const img = await decodePage(bytes, file, page, decodeJpeg);
      const profile = pageProfile(page);
      let colour = pngColourFor(img.data);
      // An RGB profile needs RGB pixels, even when all of them are grey.
      if (profile?.space === "rgb" && colour !== "rgb" && colour !== "rgba") colour = colour === "grey-alpha" ? "rgba" : "rgb";
      const icc = profile && (profile.space === "rgb") === (colour === "rgb" || colour === "rgba") ? profile.icc : null;
      const png = encodePng(img.data, img.width, img.height, { dpi: page.dpi, colour, icc });
      Object.assign(info, { png: png.buffer.slice(png.byteOffset, png.byteOffset + png.byteLength) as ArrayBuffer, outWidth: img.width, outHeight: img.height, colour });
    } catch (e) {
      if (e instanceof TiffError) info.error = e.message;
      else if (e instanceof RangeError) info.error = "out_of_memory";
      else info.error = "corrupt";
    }
    progress(++done, total);
  }
  return { big: file.big, littleEndian: file.littleEndian, pages };
}
