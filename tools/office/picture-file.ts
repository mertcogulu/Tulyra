/** Pictures the user picks for a document, slide or sheet: PNG, JPEG and GIF files as they are, others redrawn as PNG. Own code. */
import { pictureFormat } from "./pptx";

export const MAX_PICTURE = 20 * 1024 * 1024;

/** A picture's bytes with its size in pixels, or null for a file the browser can't show. */
export async function pictureOf(file: Blob): Promise<{ bytes: Uint8Array; ext: string; w: number; h: number } | null> {
  try {
    const bitmap = await createImageBitmap(file);
    const { width: w, height: h } = bitmap;
    let bytes = new Uint8Array(await file.arrayBuffer());
    let ext: string | null = pictureFormat(bytes);
    if (!ext) {
      const canvas = document.createElement("canvas");
      canvas.width = w;
      canvas.height = h;
      canvas.getContext("2d")!.drawImage(bitmap, 0, 0);
      const png = await new Promise<Blob | null>((res) => canvas.toBlob(res, "image/png"));
      if (!png) return null;
      bytes = new Uint8Array(await png.arrayBuffer());
      ext = "png";
    }
    bitmap.close();
    return { bytes, ext, w, h };
  } catch {
    return null;
  }
}
