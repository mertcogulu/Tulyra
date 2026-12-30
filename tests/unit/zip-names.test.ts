import { strToU8, zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { decodeUnflaggedName, extractEntry, listZip } from "@/tools/archive/zip-reader";

/** A ZIP as Finder writes it: UTF-8 names without the flag for them. */
function finderZip(name: string) {
  const zip = zipSync({ [name]: strToU8("içerik") });
  const v = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  for (let i = 0; i + 10 < zip.length; i++) {
    const at = v.getUint32(i, true) === 0x04034b50 ? i + 6 : v.getUint32(i, true) === 0x02014b50 ? i + 8 : 0;
    if (at) v.setUint16(at, v.getUint16(at, true) & ~0x800, true);
  }
  return zip;
}

describe("ZIP names without the UTF-8 flag", () => {
  it.each(["klasör/boş ğüşİ.txt", "отчёт.txt", "你好.txt", "bos\u0327.txt", "plain.txt"])("reads %s from a Mac's archive", (name) => {
    const zip = finderZip(name);
    const [entry] = listZip(zip).entries;
    expect(entry!.path).toBe(name);
    expect(new TextDecoder().decode(extractEntry(zip, entry!))).toBe("içerik");
  });

  it("keeps old DOS names", () => {
    expect(decodeUnflaggedName(new Uint8Array([0x81, 0x62, 0x65, 0x72]))).toBe("über");
    expect(decodeUnflaggedName(new Uint8Array([0x43, 0x61, 0x66, 0x82]))).toBe("Café");
  });
});
