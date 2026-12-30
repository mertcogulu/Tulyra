/** ZIP compression methods beyond stored and Deflate, which 7-Zip and WinZip offer: Deflate64, BZip2 and LZMA. */
import { decodeBzip2 } from "./bzip2";
import { inflate64 } from "./deflate64";
import { decodeLzma } from "./lzma";

export const isExtraMethod = (method: number) => method === 9 || method === 12 || method === 14;

/** Unpacks an entry of such a method to exactly `size` bytes; throws when it is damaged. */
export function decodeExtraMethod(method: number, raw: Uint8Array, size: number): Uint8Array {
  if (method === 9) return inflate64(raw, size);
  if (method === 12) return decodeBzip2(raw, size);
  // LZMA: the encoder's version, the size of the properties, the properties and the stream.
  const props = raw.length > 4 ? raw[2]! | (raw[3]! << 8) : 0;
  if (props < 5 || 4 + props > raw.length) throw new Error("corrupt: lzma properties");
  return decodeLzma(raw.subarray(4 + props), raw.subarray(4, 4 + props), size);
}
