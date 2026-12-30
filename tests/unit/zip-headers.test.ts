import { describe, expect, it } from "vitest";
import { createEncryptedZip } from "@/tools/archive/zip-crypto";
import { createZip } from "@/tools/archive/zip-writer";
import { zipFiles } from "@/tools/pdf/shared/zip";

const PATH = "klasör/ğüşİ 你好.txt";
const TEXT = new TextEncoder().encode("Merhaba dünya\n".repeat(50));

/** The headers of every entry, in the archive's directory and before its data. */
function headers(zip: Uint8Array) {
  const v = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  const end = zip.length - 22;
  expect(v.getUint32(end, true)).toBe(0x06054b50);
  let at = v.getUint32(end + 16, true);
  return Array.from({ length: v.getUint16(end + 10, true) }, () => {
    expect(v.getUint32(at, true)).toBe(0x02014b50);
    const local = v.getUint32(at + 42, true);
    expect(v.getUint32(local, true)).toBe(0x04034b50);
    const entry = {
      system: zip[at + 5],
      mode: v.getUint32(at + 38, true) >>> 16,
      flags: v.getUint16(at + 8, true),
      localFlags: v.getUint16(local + 6, true),
      method: v.getUint16(at + 10, true),
      localMethod: v.getUint16(local + 8, true),
    };
    at += 46 + v.getUint16(at + 28, true) + v.getUint16(at + 30, true) + v.getUint16(at + 32, true);
    return entry;
  });
}

const plain = async (level: "store" | "normal") => {
  const inputs = [PATH, "boş.txt", "plain.txt", "foto.jpg"].map((path, i) => ({ path, file: new Blob(i === 1 ? [] : [TEXT]), lastModified: 1.7e12 }));
  return new Uint8Array(await (await createZip(inputs, level)).arrayBuffer());
};

describe("ZIP headers other programs rely on", () => {
  it.each(["store", "normal"] as const)("says the same before the data and in the directory (%s)", async (level) => {
    const list = headers(await plain(level));
    expect(list).toHaveLength(4);
    for (const h of list) {
      expect(h.flags).toBe(h.localFlags);
      expect(h.flags & 8).toBe(8); // sizes follow the data
      expect(h.method).toBe(h.localMethod);
    }
    expect(list.map((h) => h.flags & 0x800)).toEqual([0x800, 0x800, 0, 0]); // UTF-8 names
  });

  it("marks entries as ordinary Unix files, so unzip reads UTF-8 names", async () => {
    const entry = [{ path: PATH, data: TEXT, lastModified: 1.7e12 }];
    const archives = [
      await plain("normal"),
      await createEncryptedZip(entry, "test", { encryption: "zipcrypto", level: 6 }),
      await createEncryptedZip(entry, "test", { encryption: "aes256", level: 6 }),
      zipFiles([{ name: "ğüş.pdf", bytes: TEXT }]),
    ];
    for (const zip of archives)
      for (const h of headers(zip)) {
        expect(h.system).toBe(3);
        expect(h.mode).toBe(0o100644);
        expect(h.flags).toBe(h.localFlags);
      }
  });
});
