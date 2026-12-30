import { unzlibSync } from "fflate";
import { describe, expect, it } from "vitest";
import { convertTiff } from "@/tools/image/tiff-convert";
import { readRtf } from "@/tools/office/rtf";

/** A colour profile with only a description, as version 2 stores it. */
function profile(space: string, name: string, intent = 0): Uint8Array {
  const b = new Uint8Array(132 + 12 + 12 + name.length + 1);
  const v = new DataView(b.buffer);
  const put = (o: number, s: string) => [...s].forEach((c, i) => (b[o + i] = c.charCodeAt(0)));
  v.setUint32(0, b.length);
  put(12, "mntr");
  put(16, space);
  put(20, "XYZ ");
  put(36, "acsp");
  v.setUint32(64, intent);
  v.setUint32(128, 1);
  put(132, "desc");
  v.setUint32(136, 144);
  v.setUint32(140, b.length - 144);
  put(144, "desc");
  v.setUint32(152, name.length + 1);
  put(156, name);
  return b;
}

/** An uncompressed 2×1 TIFF, little-endian, 8 bits per channel. */
function tiff(photometric: number, pixels: number[], icc: Uint8Array): Uint8Array {
  const samples = pixels.length / 2;
  const tags: [number, number, number, number][] = [
    [256, 3, 1, 2], [257, 3, 1, 1], [258, 3, 1, 8], [259, 3, 1, 1], [262, 3, 1, photometric],
    [273, 4, 1, 0], [277, 3, 1, samples], [278, 3, 1, 1], [279, 4, 1, pixels.length], [34675, 7, icc.length, 0],
  ];
  const data = 8 + 2 + tags.length * 12 + 4;
  tags[5]![3] = data;
  tags[9]![3] = data + pixels.length;
  const b = new Uint8Array(data + pixels.length + icc.length);
  const v = new DataView(b.buffer);
  b.set([0x49, 0x49, 42, 0, 8]);
  v.setUint16(8, tags.length, true);
  tags.forEach(([tag, type, n, value], i) => {
    v.setUint16(10 + i * 12, tag, true);
    v.setUint16(12 + i * 12, type, true);
    v.setUint32(14 + i * 12, n, true);
    v.setUint32(18 + i * 12, value, true);
  });
  b.set(pixels, data);
  b.set(icc, data + pixels.length);
  return b;
}

async function chunks(file: Uint8Array) {
  const page = (await convertTiff(file)).pages[0]!;
  expect(page.error).toBeUndefined();
  const png = new Uint8Array(page.png!);
  const v = new DataView(png.buffer);
  const out = new Map<string, Uint8Array>();
  for (let i = 8; i < png.length; i += 12 + v.getUint32(i)) out.set(String.fromCharCode(...png.subarray(i + 4, i + 8)), png.subarray(i + 8, i + 8 + v.getUint32(i)));
  const iccp = out.get("iCCP");
  return { names: [...out.keys()], type: out.get("IHDR")![9], icc: iccp ? unzlibSync(iccp.subarray(iccp.indexOf(0) + 2)) : null };
}

const RED = [200, 10, 20, 90, 100, 110];

describe("colour profiles of TIFF pictures", () => {
  it("keeps an RGB profile, before the pixels", async () => {
    const icc = profile("RGB ", "Adobe RGB (1998)");
    const r = await chunks(tiff(2, RED, icc));
    expect(r.icc).toEqual(icc);
    expect(r.names).toEqual(["IHDR", "iCCP", "IDAT", "IEND"]);
  });

  it("stores grey pixels as RGB when the profile is for RGB", async () => {
    const r = await chunks(tiff(2, [9, 9, 9, 80, 80, 80], profile("RGB ", "Apple RGB")));
    expect(r.type).toBe(2);
    expect(r.icc).not.toBeNull();
  });

  it("keeps a grey profile with grey pixels", async () => {
    const r = await chunks(tiff(1, [9, 80], profile("GRAY", "Dot Gain 20%")));
    expect(r.type).toBe(0);
    expect(r.icc).not.toBeNull();
  });

  it("repairs a rendering intent that readers refuse", async () => {
    expect((await chunks(tiff(2, RED, profile("RGB ", "Apple RGB", 0x01000000)))).icc).toEqual(profile("RGB ", "Apple RGB", 0));
  });

  it("leaves out sRGB, damaged profiles and those of another kind", async () => {
    for (const icc of [profile("RGB ", "sRGB IEC61966-2.1"), profile("RGB ", "Adobe RGB").fill(0, 36, 40), profile("CMYK", "Coated"), profile("GRAY", "Gray"), new Uint8Array(140)]) {
      expect((await chunks(tiff(2, RED, icc))).icc).toBeNull();
    }
  });
});

describe("RTF with bytes outside ASCII", () => {
  const text = (body: (string | number[])[]) => {
    const bytes = body.flatMap((x) => (typeof x === "string" ? [...new TextEncoder().encode(x)] : x));
    return readRtf(Uint8Array.from(bytes)).blocks.map((b) => (b.type === "p" ? b.runs.map((r) => r.text).join("") : "")).join("|");
  };
  const HEAD = "{\\rtf1\\ansi\\ansicpg1254 ";

  it("reads UTF-8 written straight into the file", () => {
    expect(text([HEAD, "Güneş ध्यान\\'fe}"])).toBe("Güneş ध्यानş");
  });

  it("still reads code page bytes, plain or as \\'hh", () => {
    expect(text([HEAD, "G", [0xfc], "ne", [0xfe], " \\'fc\\'fe}"])).toBe("Güneş üş");
    // Written as \'hh the bytes are code page text, even when they would be valid UTF-8.
    expect(text([HEAD, "\\'c3\\'bc}"])).toBe("Ã¼");
  });
});
