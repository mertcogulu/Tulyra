import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { extractEntry, listZip } from "@/tools/archive/zip-reader";
import { readPcmWav } from "@/tools/audio/wav-pcm";
import { readHeif } from "@/tools/image/heic/heif";
import { decodeGif } from "@/tools/image/gif";
import { decodePage, readTiff, type TiffFile } from "@/tools/image/tiff";
import { zlibSync } from "fflate";
import { readXls, writeXls } from "@/tools/office/xls";
import { readForm } from "@/tools/pdf/forms/engine";
import { splitPdf } from "@/tools/pdf/page-ops/engine";
import { bytesReader } from "@/tools/video/container";
import { demuxIso } from "@/tools/video/remux/iso-demux";

const file = (name: string) => new Uint8Array(readFileSync(new URL(`../fixtures/${name}`, import.meta.url)));
/** Offsets of a four-letter name in the bytes. */
const places = (b: Uint8Array, name: string) => {
  const out: number[] = [];
  for (let i = 0; i + 4 <= b.length; i++) if (String.fromCharCode(b[i]!, b[i + 1]!, b[i + 2]!, b[i + 3]!) === name) out.push(i);
  return out;
};

describe("files that claim more entries than they hold", () => {
  it("HEIF lists end with their boxes", () => {
    const start = performance.now();
    for (const [name, at] of [["ipma", 8], ["iloc", 10], ["auxl", 6]] as const) {
      const b = file("photo-alpha.heic");
      const p = places(b, name)[0]!;
      b.fill(0xff, p + at, p + at + (name === "ipma" ? 4 : 2));
      try {
        readHeif(b);
      } catch (e) {
        expect((e as Error).constructor.name).toBe("HeifError");
      }
    }
    expect(performance.now() - start).toBeLessThan(1000);
  });

  it("MP4 tables end with their boxes, and fragments with the file", async () => {
    const start = performance.now();
    for (const name of ["clip-gop.mp4", "clip-h264-aac.mov", "clip-recorded.mp4"])
      for (const type of ["stts", "stsz", "stsc", "stco", "ctts", "stss", "elst", "trun"]) {
        const b = file(`video/${name}`);
        for (const p of places(b, type)) new DataView(b.buffer).setUint32(p + (type === "stsz" ? 12 : 8), 0xfffffff0);
        try {
          await demuxIso(bytesReader(b), b.length);
        } catch (e) {
          expect((e as Error).constructor.name).toBe("RemuxError");
        }
      }
    expect(performance.now() - start).toBeLessThan(3000);
  });

  it("a fragment with one size for all samples doesn't run past the file", async () => {
    const b = file("video/clip-recorded.mp4");
    const whole = await demuxIso(bytesReader(b), b.length);
    const v = new DataView(b.buffer);
    for (const p of places(b, "trun")) {
      v.setUint32(p + 4, 1);
      v.setUint32(p + 8, 0xfffffff0);
    }
    const damaged = await demuxIso(bytesReader(b), b.length);
    for (const t of damaged.tracks) expect(t.samples.count).toBeLessThan(b.length);
    expect(whole.tracks.length).toBeGreaterThan(0);
  });

  it("TIFF pages with thousands of samples per pixel are refused, not tried", async () => {
    const b = file("tiff/rgb-deflate-strips.tif");
    const f = readTiff(b);
    await expect(decodePage(b, f, { ...f.pages[0]!, samples: 65407 })).rejects.toThrow("samples per pixel");
  });

  it("WAV blocks smaller than their samples are read by the samples' size", () => {
    const b = new Uint8Array(44 + 8);
    const v = new DataView(b.buffer);
    b.set(new TextEncoder().encode("RIFF....WAVEfmt "));
    v.setUint32(16, 16, true);
    v.setUint16(20, 1, true);
    v.setUint16(22, 2, true);
    v.setUint32(24, 8000, true);
    v.setUint16(32, 1, true);
    v.setUint16(34, 16, true);
    b.set(new TextEncoder().encode("data"), 36);
    v.setUint32(40, 8, true);
    expect(readPcmWav(b).channels.map((c) => c.length)).toEqual([2, 2]);
  });

  it("one short cell record doesn't cost the whole XLS file", () => {
    const b = writeXls([{ name: "A", rows: [["1.5", "x"], ["2.25", "y"]] }] as never, { types: true, header: false });
    const number = b.findIndex((c, i) => c === 0x03 && b[i + 1] === 0x02 && b[i + 2] === 14 && b[i + 3] === 0);
    if (number > 0) {
      b[number + 2] = 8;
      // The rest of the record becomes one that is skipped.
      b.set([0xee, 0x0e, 2, 0], number + 4 + 8);
    }
    expect(number).toBeGreaterThan(0);
    expect(() => readXls(b)).not.toThrow();
  });

  it("a ZIP entry in front of the file is a damaged archive", () => {
    const b = file("archive.zip");
    const e = listZip(b).entries[0]!;
    expect(() => extractEntry(b, { ...e, offset: -4 })).toThrow("corrupt_archive");
  });
});

describe("limits hold for a whole file", () => {
  it("the tracks of an MP4 share the bytes of the file", async () => {
    const b = file("video/clip-h264-aac.mp4");
    const v = new DataView(b.buffer);
    for (const p of places(b, "stsz")) {
      v.setUint32(p + 8, 1);
      v.setUint32(p + 12, 0xfffffff0);
    }
    for (const p of places(b, "stsc")) v.setUint32(p + 16, 0xfffffff0);
    let samples = 0;
    try {
      for (const t of (await demuxIso(bytesReader(b), b.length)).tracks) samples += t.samples.count;
    } catch (e) {
      expect((e as Error).constructor.name).toBe("RemuxError");
    }
    expect(samples).toBeLessThanOrEqual(b.length);
  });

  it("a GIF frame far larger than its picture is refused", () => {
    const b = Uint8Array.from([71, 73, 70, 56, 57, 97, 4, 0, 4, 0, 0x80, 0, 0, 0, 0, 0, 255, 0, 0, 0x2c, 0, 0, 0, 0, 255, 255, 255, 255, 0, 2, 2, 0x84, 0x51, 0, 0x3b]);
    expect(() => decodeGif(b, () => {})).toThrow("frame too large");
    b.fill(255, 6, 10);
    expect(() => decodeGif(b, () => {})).toThrow("picture too large");
  });

  it("tracks with the same number keep their own samples", async () => {
    const b = file("video/clip-h264-aac.mp4");
    const before = (await demuxIso(bytesReader(b), b.length)).tracks.map((t) => t.samples.count);
    for (const p of places(b, "tkhd")) new DataView(b.buffer).setUint32(p + 16, 1);
    const after = await demuxIso(bytesReader(b), b.length);
    expect(after.tracks.map((t) => t.id)).toEqual([1, 1]);
    expect(after.tracks.map((t) => t.samples.count)).toEqual(before);
  });

  it("PDF pages and form fields that are their own ancestors make a damaged file", async () => {
    const pdf = (body: string) => new TextEncoder().encode(`%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R/AcroForm 5 0 R>>endobj\n${body}\ntrailer<</Root 1 0 R/Size 9>>\n%%EOF`);
    const page = "2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj 3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 9 9]>>endobj";
    await expect(splitPdf(pdf(page.replace("/Count 1", "/Count 1/Parent 2 0 R")), [[0]])).rejects.toThrow("page tree loop");
    await expect(readForm(pdf(`${page} 5 0 obj<</Fields[8 0 R]>>endobj 8 0 obj<</Kids[8 0 R]/T(a)>>endobj`))).rejects.toThrow("form field loop");
    await expect(readForm(pdf(`${page} 5 0 obj<</Fields[8 0 R]>>endobj 8 0 obj<</FT/Tx/Parent 8 0 R/T(a)>>endobj`))).rejects.toThrow("form field loop");
  });

  it("a TIFF with a size that is no whole number is corrupt, and a Deflate strip is unpacked only as far as the page needs", async () => {
    const strip = zlibSync(new Uint8Array(50_000_000).fill(7), { level: 1 });
    const page = (over: object) => ({ width: 4, height: 2, bits: 8, samples: 1, photometric: 1, compression: 8, tags: new Map([[273, [0]], [279, [strip.length]], [258, [8]], [262, [1]]]), ...over }) as unknown as TiffFile["pages"][number];
    const f = { littleEndian: true, pages: [] } as unknown as TiffFile;
    expect([...(await decodePage(strip, f, page({}))).data]).toEqual(Array.from({ length: 8 }, () => [7, 7, 7, 255]).flat());
    await expect(decodePage(strip, f, page({ width: 4.5 }))).rejects.toThrow("size");
    await expect(decodePage(strip.subarray(0, 3), f, page({ tags: new Map([[273, [0]], [279, [3]], [262, [1]]]) }))).rejects.toThrow("deflate");
  });

  it("uncompressed TIFF pages have no predictor, and reading leaves the file as it was", async () => {
    const raw = Uint8Array.from([10, 20, 30, 40]);
    const page = { width: 4, height: 1, bits: 8, samples: 1, photometric: 1, compression: 1, tags: new Map([[273, [0]], [279, [4]], [258, [8]], [262, [1]], [317, [2]]]) } as unknown as TiffFile["pages"][number];
    const out = await decodePage(raw, { littleEndian: true, pages: [] } as unknown as TiffFile, page);
    expect([out.data[0], out.data[4], out.data[8], out.data[12]]).toEqual([10, 20, 30, 40]);
    expect([...raw]).toEqual([10, 20, 30, 40]);
  });

  it("TIFF tiles larger than any page are refused", async () => {
    const b = file("tiff/rgb-lzw-tiles.tif");
    const f = readTiff(b);
    const p = f.pages[0]!;
    const tags = new Map(p.tags).set(322, [60000]).set(323, [60000]);
    await expect(decodePage(b, f, { ...p, tags })).rejects.toThrow("too_large");
  });
});
