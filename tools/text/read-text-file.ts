/**
 * Read a text file the user opened, locally: UTF-8, UTF-16 when the file starts
 * with a byte-order mark, or an older encoding (see lib/text-encoding.ts). Binary
 * files (with NUL bytes, such as a PDF or an image) are refused instead of
 * showing garbage.
 */
import { decodeBytes, textEncoding } from "@/lib/text-encoding";

export const TEXT_FILE_LIMIT = 10 * 1024 * 1024;

export type TextFileResult = { ok: true; text: string } | { ok: false; reason: "too_large" | "not_text" };

export function decodeText(bytes: Uint8Array): TextFileResult {
  if (!textEncoding(bytes.subarray(0, 2)).startsWith("utf-16") && bytes.subarray(0, 8192).includes(0)) return { ok: false, reason: "not_text" };
  return { ok: true, text: decodeBytes(bytes) };
}

export async function readTextFile(file: Blob): Promise<TextFileResult> {
  if (file.size > TEXT_FILE_LIMIT) return { ok: false, reason: "too_large" };
  return decodeText(new Uint8Array(await file.arrayBuffer()));
}
