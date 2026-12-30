import { describe, expect, it } from "vitest";
import { decodeBytes, readText, textEncoding } from "@/lib/text-encoding";
import { decodeUnflaggedName } from "@/tools/archive/zip-reader";
import { decodeText } from "@/tools/text/read-text-file";
import { parseSubtitles } from "@/tools/video/transcode/subtitles";

/** Bytes written as Latin-1 characters. */
const raw = (s: string) => Uint8Array.from(s, (c) => c.charCodeAt(0));
const encode = (name: string, text: string) => {
  const table = new TextDecoder(name).decode(Uint8Array.from({ length: 256 }, (_, i) => i));
  return Uint8Array.from(text, (c) => table.indexOf(c));
};

describe("text files in older encodings", () => {
  it("reads what Excel saves in Turkey and in Russia", () => {
    const tr = "Şehir;Nüfus\nIğdır;203.594\nMuğla;1.066.736\nÇankırı;205.501";
    expect(decodeText(encode("windows-1254", tr))).toEqual({ ok: true, text: tr });
    const ru = "Город;Население\nМосква;13 104 177\nОрёл;290 000";
    for (const name of ["windows-1251", "koi8-r", "ibm866"]) expect(decodeBytes(encode(name, ru)), name).toBe(ru);
    expect(decodeBytes(encode("windows-1254", "Café à la crème, Straße, señora"))).toBe("Café à la crème, Straße, señora");
  });

  it("keeps UTF-8, with a mark and with a few damaged characters, and UTF-16", () => {
    const utf8 = new TextEncoder().encode("ığüşöç Привет 😀");
    expect(textEncoding(utf8)).toBe("utf-8");
    expect(decodeBytes(Uint8Array.of(0xef, 0xbb, 0xbf, ...utf8))).toBe("ığüşöç Привет 😀");
    expect(decodeBytes(Uint8Array.of(...utf8, 0xff))).toBe("ığüşöç Привет 😀\ufffd");
    expect(decodeText(raw("\xff\xfea\0\x31\x01"))).toEqual({ ok: true, text: "aı" });
    expect(decodeText(raw("\xfe\xff\0a\x01\x31"))).toEqual({ ok: true, text: "aı" });
    expect(decodeText(raw("a\0b"))).toEqual({ ok: false, reason: "not_text" });
    expect(decodeBytes(new Uint8Array())).toBe("");
  });

  it("reads Turkish subtitles", async () => {
    const srt = "1\r\n00:00:01,000 --> 00:00:02,000\r\nGünaydın, nasılsın?";
    expect(parseSubtitles(await readText(new Blob([encode("windows-1254", srt)])))[0]!.text).toBe("Günaydın, nasılsın?");
  });
});

describe("names in ZIP files without a stated encoding", () => {
  it("reads the DOS names of Turkish and Russian computers", () => {
    expect(decodeUnflaggedName(raw("Foto\xa7raflar/\x98stanbul \xd6al\x8d\x9fma.txt".replace("\xd6", "\x80")))).toBe("Fotoğraflar/İstanbul Çalışma.txt");
    expect(decodeUnflaggedName(raw("sat\x8d\x9f.xls"))).toBe("satış.xls");
    expect(decodeUnflaggedName(encode("ibm866", "Отчёт за май.doc"))).toBe("Отчёт за май.doc");
  });
  it("leaves other names as they were", () => {
    expect(decodeUnflaggedName(raw("r\x82sum\x82.txt"))).toBe("résumé.txt");
    expect(decodeUnflaggedName(raw("Luned\x8d.txt"))).toBe("Lunedì.txt");
    expect(decodeUnflaggedName(raw("piso 3\xa7.txt"))).toBe("piso 3º.txt");
    expect(decodeUnflaggedName(raw("\xb0\xb1\xb2.txt"))).toBe("░▒▓.txt");
    expect(decodeUnflaggedName(new TextEncoder().encode("ığ.txt"))).toBe("ığ.txt");
  });
});
