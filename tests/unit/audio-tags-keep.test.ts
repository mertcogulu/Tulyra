import { describe, expect, it } from "vitest";
import { encodeWav } from "@/tools/audio/audio";
import { readTags, writeTags } from "@/tools/audio/tags";

const enc = new TextEncoder();
const cat = (...p: (Uint8Array | number[] | string)[]) => Uint8Array.from(p.flatMap((x) => (typeof x === "string" ? [...enc.encode(x)] : [...x])));
const be = (n: number) => [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
const le = (n: number) => be(n).reverse();
const ss = (n: number) => [(n >>> 21) & 127, (n >>> 14) & 127, (n >>> 7) & 127, n & 127];
const AUDIO = [0xff, 0xfb, 0x90, 0x64, ...new Array<number>(200).fill(1)];
type Frame = { id: string; body: Uint8Array; flags?: number; size?: number[] };
const id3 = (version: 3 | 4, frames: Frame[]) => {
  const body = cat(...frames.map((f) => cat(f.id, f.size ?? (version === 4 ? ss(f.body.length) : be(f.body.length)), [0, f.flags ?? 0], f.body)));
  return cat("ID3", [version, 0, 0], ss(body.length), body, AUDIO);
};
const pic = (type: number, data: number[]) => cat([0], "image/png", [0, type, 0], data);
const text = (b: Uint8Array) => new TextDecoder("latin1").decode(b);

describe("MP3: editing one field keeps the rest", () => {
  it("finds the front cover behind another picture and keeps that one", () => {
    const b = id3(3, [{ id: "APIC", body: pic(4, [1, 1]) }, { id: "APIC", body: pic(3, [2, 2]) }]);
    const t = readTags("mp3", b);
    expect([...t.cover!.data]).toEqual([2, 2]);
    const out = writeTags("mp3", b, { ...t.values, title: "x" }, t.cover);
    expect([...readTags("mp3", out).cover!.data]).toEqual([2, 2]);
    expect(text(out).split("APIC").length).toBe(3);
  });

  it("replaces or removes a cover of another kind", () => {
    const b = id3(3, [{ id: "APIC", body: pic(0, [1, 1]) }]);
    const t = readTags("mp3", b);
    expect([...t.cover!.data]).toEqual([1, 1]);
    expect(text(writeTags("mp3", b, t.values, { mime: "image/png", data: Uint8Array.of(9) })).split("APIC").length).toBe(2);
    expect(readTags("mp3", writeTags("mp3", b, t.values, null)).cover).toBeNull();
  });

  it("doesn't show the notes of iTunes as the comment, and keeps them", () => {
    const b = id3(3, [{ id: "COMM", body: cat([0], "eng", "iTunSMPB", [0], " 0000 0840") }, { id: "COMM", body: cat([0], "eng", [0], "Hi") }]);
    const t = readTags("mp3", b);
    expect(t.values.comment).toBe("Hi");
    const out = writeTags("mp3", b, { ...t.values, comment: "New" }, null);
    expect(readTags("mp3", out).values.comment).toBe("New");
    expect(text(out)).toContain("iTunSMPB\0 0000 0840");
    expect(readTags("mp3", id3(3, [{ id: "COMM", body: cat([0], "eng", "iTunNORM", [0], " 00") }])).values.comment).toBe("");
  });

  it("keeps several artists of a 2.4 tag unless the artist is changed", () => {
    const b = id3(4, [{ id: "TPE1", body: cat([3], "A\0B") }]);
    const t = readTags("mp3", b);
    expect(t.values.artist).toBe("A");
    expect(text(writeTags("mp3", b, { ...t.values, title: "x" }, null))).toContain("A\0B");
    expect(text(writeTags("mp3", b, { ...t.values, artist: "C" }, null))).not.toContain("\0B");
  });

  it("reads 2.4 frames with a length in front, and the plain sizes of old iTunes", () => {
    const long = "y".repeat(300);
    const b = id3(4, [{ id: "TIT2", body: cat(ss(5), [3], "Song"), flags: 1 }, { id: "TXXX", body: cat(ss(6), [3], "k\0val"), flags: 1 }, { id: "TALB", body: cat([3], long), size: be(301) }, { id: "TPE1", body: cat([3], "Me") }]);
    const t = readTags("mp3", b);
    expect(t.values).toMatchObject({ title: "Song", album: long, artist: "Me" });
    const out = writeTags("mp3", b, { ...t.values, title: "New" }, null);
    expect(readTags("mp3", out).values).toMatchObject({ title: "New", album: long, artist: "Me" });
    expect(text(out)).toContain("TXXX\0\0\0\x06\0\0\x03k\0val");
  });

  it("keeps other frames of an unsynchronised tag", () => {
    const frame = cat("TXXX", be(4), [0, 0], [0, 0x6b, 0, 0xff]);
    const body = cat(frame, [0], "TIT2", be(2), [0, 0, 0], "a");
    const b = cat("ID3", [3, 0, 0x80], ss(body.length), body, AUDIO);
    const out = writeTags("mp3", b, { ...readTags("mp3", b).values, artist: "z" }, null);
    expect(text(out)).toContain("TXXX\0\0\0\x04\0\0\0k\0ÿ");
    expect(readTags("mp3", out).values).toMatchObject({ title: "a", artist: "z" });
  });
});

describe("FLAC and WAV: editing one field keeps the rest", () => {
  const flac = (comments: string[], pictures: [number, number][]) => {
    const list = cat(le(0), le(comments.length), ...comments.map((c) => cat(le(enc.encode(c).length), c)));
    const pics = pictures.map(([type, v]) => cat(be(type), be(9), "image/png", be(0), be(0), be(0), be(0), be(0), be(1), [v]));
    const all: [number, Uint8Array][] = [[0, new Uint8Array(34)], ...pics.map((p): [number, Uint8Array] => [6, p]), [4, list]];
    return cat("fLaC", ...all.map(([type, d], i) => cat([(i === all.length - 1 ? 128 : 0) | type, 0, d.length >> 8, d.length & 255], d)), [0xff, 0xf8, 1, 2]);
  };

  it("keeps several artists unless the artist is changed", () => {
    const b = flac(["ARTIST=A", "artist=B", "YEAR=1999"], []);
    const t = readTags("flac", b);
    const out = text(writeTags("flac", b, { ...t.values, title: "x" }, null));
    for (const c of ["ARTIST=A", "artist=B", "YEAR=1999", "TITLE=x"]) expect(out).toContain(c);
    const changed = text(writeTags("flac", b, { ...t.values, artist: "C", year: "" }, null));
    expect(changed).toContain("ARTIST=C");
    for (const c of ["ARTIST=A", "artist=B", "YEAR="]) expect(changed).not.toContain(c);
  });

  it("replaces a cover of another kind instead of adding a second one", () => {
    const b = flac([], [[0, 5]]);
    const t = readTags("flac", b);
    expect([...t.cover!.data]).toEqual([5]);
    expect(text(writeTags("flac", b, t.values, { mime: "image/png", data: Uint8Array.of(9) })).split("image/png").length).toBe(2);
    expect(readTags("flac", writeTags("flac", b, t.values, null)).cover).toBeNull();
    expect([...readTags("flac", flac([], [[4, 1], [3, 2]])).cover!.data]).toEqual([2]);
  });

  it("puts tags in the right place in a WAV that ends without its padding byte or has a wrong size", () => {
    const w = encodeWav({ sampleRate: 8000, channels: [Float32Array.of(0.1, 0.2, 0.3)] }, "pcm24");
    const values = { ...readTags("wav", w).values, title: "Odd", track: "3" };
    const cut = w.slice(0, w.length - 1);
    const wrong = w.slice();
    new DataView(wrong.buffer).setUint32(40, 0xffffffff, true);
    for (const b of [w, cut, wrong]) expect(readTags("wav", writeTags("wav", b, values, null)).values).toMatchObject({ title: "Odd", track: "3" });
  });
});
