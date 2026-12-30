import { describe, expect, it } from "vitest";
import { rectangular } from "@/tools/data/csv";
import { transpose } from "@/tools/data/csv-ops";
import { csvToHtml, missingReport, profileTable } from "@/tools/data/inspect";
import { diffLines, unifiedPatch } from "@/tools/diff/diff";
import { sentences } from "@/tools/text/counters";
import { bytesReader } from "@/tools/video/container";
import { mkvToMp4 } from "@/tools/video/remux/cross";
import { demuxIso } from "@/tools/video/remux/iso-demux";
import { concat, demuxMkv, el, floatEl, strEl, uintEl } from "@/tools/video/remux/mkv";
import { muxMatroska, type OutFrame } from "@/tools/video/remux/mkv-write";

/** More items than one call may have arguments (about 125,000 in Chromium). */
const N = 200_000;
const table = Array.from({ length: N }, (_, i) => (i === 7 ? ["7"] : [String(i), i % 2 ? "x" : ""]));

describe("very long lists", () => {
  it("tables of 200,000 rows are read whole", () => {
    expect(rectangular(table)[7]).toEqual(["7", ""]);
    expect(missingReport(["a", "b"], table, false).incompleteCount).toBe(N / 2 + 1);
    expect(profileTable(["a", "b"], table)[0]).toMatchObject({ type: "integer", minLength: 1, maxLength: 6 });
    expect(csvToHtml(table, { header: false, caption: "", className: "", styled: false, document: false }).split("\n")).toHaveLength(N + 4);
    expect(transpose(table)[0]).toHaveLength(N);
  });

  it("texts of 200,000 lines are compared and split", () => {
    const text = table.map((r) => r[0]).join("\n");
    const o = { ignoreCase: false, whitespace: "exact" } as const;
    expect(unifiedPatch(diffLines("", text, o), "a", "b").split("\n")).toHaveLength(N + 5);
    const both = unifiedPatch(diffLines("x\n" + text, "y\n" + text.replaceAll("\n", "!\n"), o), "a", "b").split("\n");
    expect(both[3]).toBe("-x");
    expect(both.findIndex((l) => l.startsWith("+") && !l.startsWith("+++"))).toBeGreaterThan(N - 5);
    expect(sentences(text)).toHaveLength(N);
  });

  it("spaces at the end of a line are dropped in one pass", () => {
    const t = performance.now();
    const o = { ignoreCase: false, whitespace: "trailing" } as const;
    expect(diffLines(" ".repeat(200_000) + "x \t", " ".repeat(200_000) + "x", o).rows[0]!.kind).toBe("equal");
    expect(performance.now() - t).toBeLessThan(1500);
  });

  it("a film of an hour and a half goes from MKV to MP4", async () => {
    const frames = (ms: number, every: number, size: number): OutFrame[] =>
      Array.from({ length: Math.floor(5_400_000 / ms) }, (_, i) => ({ time: i * ms, dts: (i * ms) / 1000, key: i % every === 0, duration: ms, data: new Uint8Array(size) }));
    const head = concat(new TextEncoder().encode("OpusHead"), [1, 2, 0x38, 1, 0x80, 0xbb, 0, 0, 0, 0, 0]);
    const picture = el(0xae, concat(uintEl(0xd7, 1), uintEl(0x73c5, 1), uintEl(0x83, 1), strEl(0x86, "V_VP9"), el(0xe0, concat(uintEl(0xb0, 64), uintEl(0xba, 36)))));
    const sound = el(0xae, concat(uintEl(0xd7, 2), uintEl(0x73c5, 2), uintEl(0x83, 2), strEl(0x86, "A_OPUS"), el(0x63a2, head), el(0xe1, concat(floatEl(0xb5, 48000), uintEl(0x9f, 2)))));
    const tracks = [
      { number: 1, video: true, entry: picture, frames: frames(40, 50, 12) },
      { number: 2, video: false, entry: sound, frames: frames(20, 1, 3) },
    ];
    const mkv = new Uint8Array(await muxMatroska(null, tracks, { doc: "matroska" }).arrayBuffer());
    const read = bytesReader(mkv);
    const { blob, left } = await mkvToMp4(new Blob([mkv]), read, await demuxMkv(read, mkv.length), true);
    expect(left).toEqual([]);
    const mp4 = new Uint8Array(await blob.arrayBuffer());
    expect((await demuxIso(bytesReader(mp4), mp4.length)).tracks).toHaveLength(2);
  }, 60_000);
});
